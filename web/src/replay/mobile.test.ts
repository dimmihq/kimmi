import { describe, expect, it } from 'vitest';
import { derive, type RawEvent } from './derive';
import { forPlayer, isMobile } from './mobile';

const custom = (timestamp: number, tag: string, payload: unknown): RawEvent => ({ type: 5, timestamp, data: { tag, payload } });
const frame = (timestamp: number, data: string, w = 390, h = 844) => custom(timestamp, 'frame', { w, h, format: 'jpeg', data });
const meta: RawEvent = { type: 4, timestamp: 1000, data: { href: 'app://dev.fernhill.shop/', width: 390, height: 844 } };

describe('a native app in the player', () => {
  it('leaves a recording of a page exactly as it is', () => {
    const page: RawEvent[] = [
      { type: 4, timestamp: 1, data: { href: 'https://a.dev/', width: 10, height: 10 } },
      { type: 2, timestamp: 2, data: { node: { type: 0, id: 1, childNodes: [] } } },
      custom(3, 'navigate', { href: 'https://a.dev/', path: '/', title: 'A' }),
    ];
    expect(isMobile(page)).toBe(false);
    expect(forPlayer(page)).toBe(page);
  });

  it('draws the first frame as a page with one image, and later frames as changes of its source', () => {
    const events = forPlayer([meta, frame(1100, 'AAAA'), frame(2100, 'BBBB')]);
    expect(events.map((event) => event.type)).toEqual([4, 2, 3]);
    const snapshot = JSON.stringify(events[1]!.data);
    expect(snapshot).toContain('data:image/jpeg;base64,AAAA');
    expect(snapshot).toContain('width:390px;height:844px');
    expect(events[2]!.data).toEqual({
      source: 0,
      texts: [],
      attributes: [{ id: 6, attributes: { src: 'data:image/jpeg;base64,BBBB' } }],
      removes: [],
      adds: [],
    });
    // The frames themselves are not passed on twice.
    expect(JSON.stringify(events)).not.toContain('"frame"');
  });

  it('starts a new page when the window changes size', () => {
    const events = forPlayer([meta, frame(1100, 'AAAA'), frame(2100, 'BBBB', 844, 390)]);
    expect(events.map((event) => event.type)).toEqual([4, 2, 4, 2]);
    expect(events[2]!.data).toMatchObject({ width: 844, height: 390 });
  });

  it('starts a new page when the app says its window is new, and every sixty frames', () => {
    // The app was opened again inside one session: rrweb waits for a full snapshot after a Meta event.
    const again = forPlayer([meta, frame(1100, 'AAAA'), frame(2100, 'BBBB'), { ...meta, timestamp: 9000 }, frame(9100, 'CCCC'), frame(9900, 'DDDD')]);
    expect(again.map((event) => event.type)).toEqual([4, 2, 3, 4, 2, 3]);
    expect(again[3]!.timestamp).toBe(9100);
    expect(JSON.stringify(again[4]!.data)).toContain('CCCC');

    const long = forPlayer([meta, ...Array.from({ length: 130 }, (_, i) => frame(1100 + i * 1000, `F${i}`))]);
    expect(long.filter((event) => event.type === 2)).toHaveLength(3);
    expect(long.filter((event) => event.type === 4)).toHaveLength(3);
  });

  it('turns touches into touches on the image, a short still one into a tap, and screens into navigations', () => {
    const events = forPlayer([
      meta,
      custom(1050, 'touch', { x: 1, y: 1, phase: 'start' }),
      frame(1100, 'AAAA'),
      custom(1200, 'screen', { name: 'Checkout', path: '/checkout' }),
      custom(1300, 'touch', { x: 100, y: 200, phase: 'start' }),
      custom(1380, 'touch', { x: 102, y: 203, phase: 'end' }),
      custom(2000, 'touch', { x: 100, y: 600, phase: 'start' }),
      custom(2100, 'touch', { x: 100, y: 400, phase: 'move' }),
      custom(2200, 'touch', { x: 100, y: 200, phase: 'end' }),
      custom(2300, 'app-state', { state: 'background' }),
    ]);
    const interactions = events.filter((event) => event.type === 3 && (event.data as { source: number }).source === 2);
    expect(interactions.map((event) => (event.data as { type: number }).type)).toEqual([7, 9, 7, 9]);
    expect(interactions[0]!.data).toMatchObject({ id: 6, x: 100, y: 200 });
    expect(events.filter((event) => (event.data as { source?: number }).source === 6)).toHaveLength(1);

    const derived = derive(events);
    expect(derived.activity.map((entry) => entry.label)).toEqual(['/checkout', 'Tapped', 'App went to the background']);
    expect(derived.viewport).toEqual({ width: 390, height: 844 });
  });

  it('gives the same beginning when more events arrive, so a live recording can be fed its tail', () => {
    const first = [meta, frame(1100, 'AAAA'), custom(1300, 'touch', { x: 5, y: 5, phase: 'start' })];
    const more = [...first, custom(1350, 'touch', { x: 5, y: 5, phase: 'end' }), frame(2100, 'BBBB')];
    const before = forPlayer(first);
    expect(forPlayer(more).slice(0, before.length)).toEqual(before);
  });
});
