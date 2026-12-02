import { gunzipSync, strFromU8 } from 'fflate';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Kimmi, sampled, trimSlashes, uuidv7, type CaptureOptions, type DeviceInfo, type Frame, type Host } from '../src/core';
import { fromBase64, toBase64 } from '../src/transport';
import { banner, SHARED } from '../scripts/sync-shared.mjs';

const device: DeviceInfo = {
  platform: 'ios',
  model: 'iPhone15,2',
  osVersion: '18.5',
  tablet: false,
  appName: 'Fernhill Goods',
  appVersion: '1.4.0',
  bundleId: 'dev.fernhill.shop',
  language: 'en-GB',
  timezone: 'Europe/London',
  width: 390,
  height: 844,
};

interface Batch {
  meta: Record<string, any>;
  events: Array<{ type: number; timestamp: number; data: any }>;
  headers: Record<string, string>;
}

function decode(body: Uint8Array): Omit<Batch, 'headers'> {
  const length = new DataView(body.buffer, body.byteOffset).getUint32(0, false);
  return {
    meta: JSON.parse(strFromU8(body.subarray(4, 4 + length))),
    events: JSON.parse(strFromU8(gunzipSync(body.subarray(4 + length)))),
  };
}

function world(config: Record<string, unknown> = {}) {
  const batches: Batch[] = [];
  const hits: any[] = [];
  const files = new Map<string, string>();
  const items = new Map<string, string>();
  const captures: CaptureOptions[] = [];
  const state = {
    online: true,
    batchStatus: 204,
    next: undefined as Frame | "unchanged" | null | undefined,
    frames: 0,
  };
  const host: Host = {
    info: async () => device,
    capture: async (options) => {
      captures.push({ ...options });
      if (state.next !== undefined) return state.next;
      state.frames++;
      return { data: `FRAME${state.frames}`, w: 390, h: 844, format: 'jpeg' };
    },
    random: async (count) => crypto.getRandomValues(new Uint8Array(count)),
    getItem: async (key) => items.get(key) ?? null,
    setItem: async (key, value) => {
      if (value === null) items.delete(key);
      else items.set(key, value);
    },
    queue: {
      write: async (name, base64) => void files.set(name, base64),
      read: async (name) => files.get(name) ?? null,
      remove: async (name) => void files.delete(name),
      list: async () => [...files].map(([name, value]) => ({ name, size: value.length })),
    },
    fetch: (async (url: string, init?: RequestInit) => {
      if (!state.online) throw new Error('offline');
      if (url.includes('/i/v1/config')) {
        return new Response(JSON.stringify({ recording: true, capture: { minDurationMs: 0 }, ...config }), { status: 200 });
      }
      if (url.includes('/i/v1/batch')) {
        if (state.batchStatus >= 200 && state.batchStatus < 300) {
          batches.push({ ...decode(init!.body as unknown as Uint8Array), headers: init!.headers as Record<string, string> });
        }
        return new Response(null, { status: state.batchStatus });
      }
      if (url.includes('/i/v1/hit')) hits.push(JSON.parse(String(init!.body)));
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  };
  return { host, batches, hits, files, items, captures, state };
}

const options = { key: 'km_pub_test', host: 'http://kimmi.test/' };
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const tags = (batch: Batch) => batch.events.map((event) => (event.type === 5 ? event.data.tag : event.type));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a session', () => {
  it('opens with the window, the screen and a frame, in batches numbered from 0', async () => {
    const w = world();
    const kimmi = new Kimmi(w.host);
    const seen: Array<string | null> = [];
    kimmi.onSessionChange((id) => seen.push(id));
    kimmi.screen('Home', '/');
    kimmi.identify('user-7', { email: 'ada@example.com', name: 'Ada', plan: 'pro' });
    kimmi.init(options);
    await settle();
    const id = kimmi.getSessionId()!;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(kimmi.getSessionUrl()).toBe(`http://kimmi.test/r/${id}`);
    expect(seen).toEqual([id]);

    kimmi.touch(100, 200, 'start');
    kimmi.touch(101, 201, 'end');
    kimmi.screen('Checkout', '/checkout');
    await settle(5000);

    const [first] = w.batches;
    expect(first!.meta).toMatchObject({
      v: 1,
      platform: 'ios',
      sessionId: id,
      seq: 0,
      url: 'app://dev.fernhill.shop/checkout',
      path: '/checkout',
      viewport: { w: 390, h: 844 },
      release: '1.4.0',
      identity: { id: 'user-7', email: 'ada@example.com', name: 'Ada', traits: { plan: 'pro' } },
    });
    expect(first!.meta.counts).toMatchObject({ clicks: 1, pageviews: 2, events: first!.events.length });
    expect(first!.meta.paths).toEqual(['/', '/checkout']);
    expect(tags(first!).slice(0, 2)).toEqual([4, 'screen']);
    expect(tags(first!).filter((tag) => tag === 'frame').length).toBeGreaterThanOrEqual(4);
    expect(first!.events[0]!.data).toEqual({ href: 'app://dev.fernhill.shop/', width: 390, height: 844 });
    expect(tags(first!)).toEqual(expect.arrayContaining(['identify', 'touch', 'screen', 'frame']));
    expect(first!.headers['User-Agent']).toBe('kimmi-react-native/0.1.0 (iPhone; iOS 18.5; iPhone15,2) FernhillGoods/1.4.0');

    await settle(5000);
    expect(w.batches.map((batch) => batch.meta.seq)).toEqual([0, 1]);
    kimmi.stop();
  });

  it('asks the device to mask as the project says, and forces only the first frame', async () => {
    const w = world({ privacy: { maskAllText: true, maskAllInputs: true, blockMedia: true } });
    const kimmi = new Kimmi(w.host);
    kimmi.init({ ...options, scale: 0.5, quality: 5 });
    await settle(1100);
    expect(w.captures[0]).toEqual({ scale: 0.5, quality: 1, maskAllText: true, maskAllInputs: true, blockMedia: true, force: true });
    expect(w.captures[1]!.force).toBe(false);
    kimmi.stop();
  });

  it('sends no frame the device refused, and looks less often at a screen that does not change', async () => {
    const w = world();
    const kimmi = new Kimmi(w.host);
    w.state.next = null;
    kimmi.init(options);
    await settle(5000);
    expect(w.batches.flatMap(tags)).not.toContain('frame');
    expect(w.captures.every((capture) => capture.force), 'still waiting for a first frame').toBe(true);

    w.state.next = 'unchanged';
    const before = w.captures.length;
    await settle(30_000);
    expect(w.captures.length - before).toBeLessThan(12);
    // A touch brings it back to once a second.
    kimmi.touch(1, 1, 'start');
    const woken = w.captures.length;
    await settle(2000);
    expect(w.captures.length - woken).toBe(2);
    kimmi.stop();
  });

  it('records nothing when the project is off, sampled out, or waiting for consent', async () => {
    for (const config of [{ recording: false }, { sampleRate: 0 }, { privacy: { requireConsent: true } }]) {
      const w = world(config);
      const kimmi = new Kimmi(w.host);
      kimmi.init(options);
      await settle(6000);
      expect(kimmi.getSessionId()).toBeNull();
      expect(w.batches).toEqual([]);
      expect(w.captures).toEqual([]);
    }
    const w = world({ privacy: { requireConsent: true } });
    const kimmi = new Kimmi(w.host);
    kimmi.init(options);
    await settle();
    kimmi.optIn();
    await settle(5000);
    expect(w.batches).toHaveLength(1);
    kimmi.optOut();
    expect(kimmi.getSessionId()).toBeNull();
    expect(w.items.get('kimmi.consent')).toBe('denied');
  });

  it('stops and starts again in the same session', async () => {
    const w = world();
    const kimmi = new Kimmi(w.host);
    kimmi.init(options);
    await settle(1000);
    const id = kimmi.getSessionId();
    kimmi.stop();
    expect(kimmi.getSessionId()).toBeNull();
    kimmi.start();
    expect(kimmi.getSessionId()).toBe(id);
    await settle(5000);
    expect(w.batches.map((batch) => batch.meta.seq)).toEqual([0, 1]);
    expect(tags(w.batches[1]!)[0]).toBe(4);
    kimmi.stop();
  });

  it('flushes when the app goes to the background and starts a new session after a long time away', async () => {
    const w = world({ capture: { minDurationMs: 0, idleTimeoutMs: 60_000, maxLengthMs: 3_600_000 } });
    const kimmi = new Kimmi(w.host);
    kimmi.init(options);
    await settle(1500);
    const first = kimmi.getSessionId();
    kimmi.appState('background');
    await settle();
    expect(tags(w.batches[0]!)).toContain('app-state');
    const captured = w.captures.length;
    await settle(120_000);
    expect(w.captures.length, 'no frames in the background').toBe(captured);
    kimmi.appState('active');
    await settle(5000);
    expect(kimmi.getSessionId()).not.toBe(first);
    expect(w.batches.at(-1)!.meta).toMatchObject({ sessionId: kimmi.getSessionId(), seq: 0 });
    kimmi.stop();
  });
});

describe('what is written around the frames', () => {
  it('scrubs console, network and error text by the shared rules, and leaves out requests to kimmi itself', async () => {
    const w = world();
    const kimmi = new Kimmi(w.host);
    kimmi.init({ ...options, scrub: (text) => text.replace(/FH-\d{6}/g, '[account]') });
    await settle();
    kimmi.console('warn', 'card 4242 4242 4242 4242 for ada@example.com on FH-123456');
    kimmi.network({ method: 'GET', url: 'https://api.fernhill.dev/me?token=abc123secret', status: 200, ms: 12, size: 3, kind: 'xhr' });
    kimmi.network({ method: 'POST', url: 'http://kimmi.test/i/v1/batch?key=km_pub_test', status: 204, ms: 1, size: 0, kind: 'xhr' });
    kimmi.error('TypeError: password=hunter2 is wrong', 'at pay (app.js:1:1)');
    await settle(5000);
    const sent = JSON.stringify(w.batches.flatMap((batch) => batch.events));
    for (const secret of ['4242 4242 4242 4242', 'ada@example.com', 'FH-123456', 'abc123secret', 'hunter2', '/i/v1/batch']) {
      expect(sent).not.toContain(secret);
    }
    expect(sent).toContain('[account]');
    expect(w.batches.reduce((sum, batch) => sum + batch.meta.counts.errors, 0)).toBe(1);
    kimmi.stop();
  });

  it('sends screens and tracked events as analytics hits when the project counts them', async () => {
    const w = world({ analytics: { enabled: true } });
    const kimmi = new Kimmi(w.host);
    kimmi.init(options);
    await settle();
    kimmi.screen('Checkout', '/checkout');
    kimmi.track('purchase', { value: 49, password: 'hunter2' });
    await settle(5000);
    expect(w.hits).toHaveLength(1);
    expect(w.hits[0]).toMatchObject({ v: 1, visitId: kimmi.getSessionId(), url: 'app://dev.fernhill.shop/checkout' });
    expect(w.hits[0].events.map((event: any) => [event.k, event.p, event.n ?? event.l])).toEqual([
      ['page', '/checkout', 'Checkout'],
      ['track', '/checkout', 'purchase'],
    ]);
    expect(w.hits[0].events[1]).toMatchObject({ v: 49 });
    expect(JSON.stringify(w.hits)).not.toContain('hunter2');
    kimmi.stop();
  });
});

describe('without the server', () => {
  it('keeps batches on the device and sends them in order when it answers again', async () => {
    const w = world();
    const kimmi = new Kimmi(w.host);
    kimmi.init(options);
    await settle();
    w.state.online = false;
    await settle(16_000);
    expect(w.batches).toEqual([]);
    expect(w.files.size).toBeGreaterThanOrEqual(3);
    w.state.online = true;
    kimmi.appState('background');
    kimmi.appState('active');
    await settle(70_000);
    expect(w.batches.map((batch) => batch.meta.seq)).toEqual(w.batches.map((_, index) => index));
    expect(w.batches.length).toBeGreaterThanOrEqual(3);
    kimmi.stop();
    await settle(1000);
    expect(w.files.size).toBe(0);
  });

  it('sends what an earlier launch left behind before anything new', async () => {
    const w = world();
    const first = new Kimmi(w.host);
    first.init(options);
    await settle();
    w.state.online = false;
    await settle(6000);
    const left = w.files.size;
    expect(left).toBeGreaterThan(0);
    // The app is killed and opened again, online.
    w.state.online = true;
    const second = new Kimmi(w.host);
    second.init(options);
    await settle(6000);
    expect(w.batches[0]!.meta.seq).toBe(0);
    expect(w.batches.length).toBeGreaterThan(left);
    second.stop();
    first.stop();
  });

  it('stops for good when the server refuses the project', async () => {
    const w = world();
    const kimmi = new Kimmi(w.host);
    w.state.batchStatus = 403;
    kimmi.init(options);
    await settle(6000);
    expect(kimmi.getSessionId()).toBeNull();
    kimmi.start();
    expect(kimmi.getSessionId()).toBeNull();
    expect(w.files.size).toBe(0);
  });
});

describe('helpers', () => {
  it('base64 round-trips every length', () => {
    for (let length = 0; length < 70; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) % 256);
      expect([...fromBase64(toBase64(bytes))]).toEqual([...bytes]);
    }
    expect(toBase64(new TextEncoder().encode('kimmi'))).toBe('a2ltbWk=');
  });

  it('makes ids from the bytes it is given, and trims slashes without a pattern', () => {
    const id = uuidv7(1_796_000_000_000, Uint8Array.from({ length: 10 }, (_, i) => i + 1));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id.endsWith('8304-05060708090a')).toBe(true);
    expect(uuidv7(1_796_000_000_000, new Uint8Array(10))).not.toBe(id);
    expect(trimSlashes('http://kimmi.test///')).toBe('http://kimmi.test');
    expect(trimSlashes('/'.repeat(200_000))).toBe('');
  });

  it('samples a session the same way every time', () => {
    expect(sampled('abc', 100)).toBe(true);
    expect(sampled('abc', 0)).toBe(false);
    const kept = Array.from({ length: 2000 }, (_, i) => sampled(`session-${i}`, 30)).filter(Boolean).length;
    expect(kept).toBeGreaterThan(450);
    expect(kept).toBeLessThan(750);
    expect(sampled('session-1', 30)).toBe(sampled('session-1', 30));
  });

  it('carries the scrubbing rules and settings of the browser SDK unchanged', () => {
    for (const name of SHARED) {
      const copy = readFileSync(new URL(`../src/shared/${name}`, import.meta.url), 'utf8');
      const source = readFileSync(new URL(`../../browser/src/${name}`, import.meta.url), 'utf8');
      expect(copy, `${name} has drifted: run pnpm --filter @dimmi/kimmi-react-native sync`).toBe(banner(name) + source);
    }
  });
});
