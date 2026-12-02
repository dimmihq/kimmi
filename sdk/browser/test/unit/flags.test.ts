import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hit } from '../../src/types';

vi.mock('rrweb', () => ({ record: Object.assign(() => () => undefined, { addCustomEvent: () => undefined, takeFullSnapshot: () => undefined }) }));

const { Kimmi } = await import('../../src/client');

interface Server {
  asked: Array<Record<string, unknown>>;
  hits: Hit[];
  answer: Record<string, boolean | string>;
}

function mockServer(remote: Record<string, unknown>): Server {
  const server: Server = { asked: [], hits: [], answer: { 'new-checkout': true, pricing: 'annual', off: false } };
  window.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/i/v1/config')) return new Response(JSON.stringify(remote), { status: 200 });
    if (url.includes('/i/v1/flags')) {
      server.asked.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return new Response(JSON.stringify({ flags: server.answer }), { status: 200 });
    }
    if (url.includes('/i/v1/hit')) server.hits.push(JSON.parse(init!.body as string) as Hit);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  return server;
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    recording: true,
    sampleRate: 0,
    privacy: { requireConsent: false },
    capture: { minDurationMs: 0, idleTimeoutMs: 600_000, maxLengthMs: 3_600_000 },
    analytics: { enabled: true, cookieless: false, autoEvents: false, heatmaps: false },
    feedback: { button: 'hidden' },
    flags: true,
    ...overrides,
  };
}

async function start(remote: Record<string, unknown>) {
  const server = mockServer(remote);
  const client = new Kimmi();
  client.init({ key: 'km_pub_test', host: 'http://kimmi.test' });
  await vi.advanceTimersByTimeAsync(0);
  return { server, client };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('feature flags', () => {
  it('asks the server who gets what and answers from it', async () => {
    const { server, client } = await start(config());
    expect(server.asked).toHaveLength(1);
    expect(server.asked[0]!.anonymousId).toBe(localStorage.getItem('kimmi.anonymousId'));
    expect(client.flag('new-checkout')).toBe(true);
    expect(client.flag('pricing')).toBe('annual');
    expect(client.flag('off')).toBe(false);
    expect(client.flag('unknown')).toBe(false);
    expect(client.flags()).toEqual(server.answer);
    expect(JSON.parse(localStorage.getItem('kimmi.flags')!)).toEqual(server.answer);
  });

  it('tracks the first read of a flag, once', async () => {
    const { server, client } = await start(config());
    client.flag('pricing');
    client.flag('pricing');
    client.flag('new-checkout');
    await vi.advanceTimersByTimeAsync(3000);
    const seen = server.hits.flatMap((hit) => hit.events).filter((e) => e.n === '$flag');
    expect(seen.map((e) => e.d)).toEqual([
      { flag: 'pricing', variant: 'annual' },
      { flag: 'new-checkout', variant: 'true' },
    ]);
  });

  it('asks again with the identity, and tells listeners', async () => {
    const { server, client } = await start(config());
    const heard: unknown[] = [];
    const off = client.onFlags((flags) => heard.push(flags));
    expect(heard).toHaveLength(1);
    server.answer = { 'new-checkout': false };
    client.identify('user-42', { email: 'ada@acme.dev', plan: 'pro' });
    await vi.advanceTimersByTimeAsync(0);
    expect(server.asked[1]).toMatchObject({ id: 'user-42', traits: { email: 'ada@acme.dev', plan: 'pro' } });
    expect(heard[1]).toEqual({ 'new-checkout': false });
    expect(client.flag('new-checkout')).toBe(false);
    off();
    client.identify('user-43');
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toHaveLength(2);
  });

  it('answers from the last visit until the server has', async () => {
    localStorage.setItem('kimmi.flags', JSON.stringify({ pricing: 'monthly' }));
    const server = mockServer(config());
    const client = new Kimmi();
    client.init({ key: 'km_pub_test', host: 'http://kimmi.test' });
    expect(client.flag('pricing')).toBe('monthly');
    await vi.advanceTimersByTimeAsync(0);
    expect(client.flag('pricing')).toBe('annual');
    expect(server.asked).toHaveLength(1);
  });

  it('stays quiet for a project without flags', async () => {
    const { server, client } = await start(config({ flags: false }));
    expect(server.asked).toHaveLength(0);
    expect(client.flag('pricing')).toBe(false);
  });

  it('keeps nothing in the browser before consent', async () => {
    const { server, client } = await start(config({ privacy: { requireConsent: true } }));
    expect(server.asked[0]!.anonymousId).toBe('');
    expect(localStorage.getItem('kimmi.anonymousId')).toBeNull();
    expect(localStorage.getItem('kimmi.flags')).toBeNull();
    expect(client.getAnonymousId()).toBeNull();
    expect(client.flag('new-checkout')).toBe(true);
    client.optIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.asked[1]!.anonymousId).toBe(localStorage.getItem('kimmi.anonymousId'));
    expect(client.getAnonymousId()).toBe(localStorage.getItem('kimmi.anonymousId'));
  });

  it('names the visit for a backend', async () => {
    const { client } = await start(config());
    expect(client.getVisitId()).toMatch(/^[0-9a-f-]{36}$/);
  });
});
