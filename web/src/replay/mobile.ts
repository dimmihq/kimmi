import type { RawEvent } from './derive';

/**
 * A native app's recording is a run of screenshots (docs/contract.md, "Recordings of a native app").
 * rrweb plays documents, so the frames are turned into one: the first frame becomes a full snapshot of
 * a page holding a single image, each later frame a change of that image's source, and a touch a touch
 * on it. Everything else passes through, and a recording of a page comes back as it was given.
 *
 * The result only grows as `events` grows (a live recording), so the player can keep feeding the tail.
 */

const EVENT = { FullSnapshot: 2, Incremental: 3, Meta: 4, Custom: 5 } as const;
const SOURCE = { Mutation: 0, MouseInteraction: 2, TouchMove: 6 } as const;
const TOUCH = { Start: 7, End: 9 } as const;
const NODE = { Document: 0, DocumentType: 1, Element: 2 } as const;
/** The image's node id in the page built here. */
const IMAGE = 6;
/** A touch that ends this close to where it began, this soon, is a tap. */
const TAP_PX = 12;
const TAP_MS = 600;
/** A frame becomes a page of its own this often. */
const FRAMES_PER_PAGE = 60;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

const tagOf = (event: RawEvent) => (event.type === EVENT.Custom ? text(record(event.data).tag) : '');

/** True when the events are a native app's: they carry frames instead of a DOM. */
export function isMobile(events: readonly RawEvent[]): boolean {
  for (const event of events) {
    if (event.type === EVENT.FullSnapshot) return false;
    if (tagOf(event) === 'frame') return true;
  }
  return false;
}

function source(format: string, data: string) {
  return `data:image/${format === 'webp' ? 'webp' : 'jpeg'};base64,${data}`;
}

function page(src: string, width: number, height: number) {
  const element = (id: number, tagName: string, attributes: Record<string, string>, childNodes: unknown[] = []) => ({
    type: NODE.Element,
    id,
    tagName,
    attributes,
    childNodes,
  });
  return {
    type: NODE.Document,
    id: 1,
    childNodes: [
      { type: NODE.DocumentType, id: 2, name: 'html', publicId: '', systemId: '' },
      element(3, 'html', {}, [
        element(4, 'head', {}),
        element(5, 'body', { style: 'margin:0;overflow:hidden;background:#000' }, [
          element(IMAGE, 'img', {
            src,
            alt: '',
            draggable: 'false',
            style: `display:block;width:${width}px;height:${height}px`,
          }),
        ]),
      ]),
    ],
  };
}

/** The events as the player and the activity list take them. */
export function forPlayer(events: readonly RawEvent[]): readonly RawEvent[] {
  if (!isMobile(events)) return events;

  const out: RawEvent[] = [];
  let width = 0;
  let height = 0;
  let href = '';
  // rrweb takes a Meta event as the start of a page and waits for its full snapshot, and it seeks by
  // starting from the last one. So a frame is drawn as a page of its own (Meta, then full snapshot)
  // whenever the app says the window is new (a launch, a session picked up again), when the window
  // changes size, and every so often, so that a seek has little to play through.
  let fresh = true;
  let since = 0;
  let drawn = false;
  let down: { x: number; y: number; t: number } | null = null;

  for (const event of events) {
    const tag = tagOf(event);
    const payload = record(record(event.data).payload);
    const at = event.timestamp;

    if (event.type === EVENT.Meta) {
      const data = record(event.data);
      width = number(data.width) || width;
      height = number(data.height) || height;
      href = text(data.href) || href;
      fresh = true;
      continue;
    }

    if (tag === 'frame') {
      const w = number(payload.w);
      const h = number(payload.h);
      const src = source(text(payload.format), text(payload.data));
      if (fresh || w !== width || h !== height || since >= FRAMES_PER_PAGE) {
        width = w;
        height = h;
        fresh = false;
        since = 0;
        drawn = true;
        out.push({ type: EVENT.Meta, timestamp: at, data: { href, width: w, height: h } });
        out.push({ type: EVENT.FullSnapshot, timestamp: at, data: { node: page(src, w, h), initialOffset: { left: 0, top: 0 } } });
      } else {
        since++;
        out.push({
          type: EVENT.Incremental,
          timestamp: at,
          data: { source: SOURCE.Mutation, texts: [], attributes: [{ id: IMAGE, attributes: { src } }], removes: [], adds: [] },
        });
      }
      continue;
    }

    if (tag === 'touch') {
      // Before the first frame there is no image to touch.
      if (!drawn) continue;
      const x = number(payload.x);
      const y = number(payload.y);
      const phase = text(payload.phase);
      if (phase === 'move') {
        out.push({
          type: EVENT.Incremental,
          timestamp: at,
          data: { source: SOURCE.TouchMove, positions: [{ x, y, id: IMAGE, timeOffset: 0 }] },
        });
        continue;
      }
      const start = phase === 'start';
      out.push({
        type: EVENT.Incremental,
        timestamp: at,
        data: { source: SOURCE.MouseInteraction, type: start ? TOUCH.Start : TOUCH.End, id: IMAGE, x, y, pointerType: 2 },
      });
      if (start) down = { x, y, t: at };
      else {
        if (down && at - down.t <= TAP_MS && Math.hypot(x - down.x, y - down.y) <= TAP_PX) {
          out.push({ type: EVENT.Custom, timestamp: at, data: { tag: 'tap', payload: { x, y } } });
        }
        down = null;
      }
      continue;
    }

    if (tag === 'screen') {
      // The activity list and the address bar read navigations.
      const path = text(payload.path) || `/${text(payload.name)}`;
      out.push({
        type: EVENT.Custom,
        timestamp: at,
        data: { tag: 'navigate', payload: { href: path, path, title: text(payload.name) } },
      });
      continue;
    }

    out.push(event);
  }
  return out;
}
