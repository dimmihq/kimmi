import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installLinking, LINK_HEADERS, parseLinkRequests } from '../../src/capture';
import type { RemoteConfig } from '../../src/types';

vi.mock('rrweb', () => ({ record: Object.assign(() => () => undefined, { addCustomEvent: () => undefined, takeFullSnapshot: () => undefined }) }));

const { Kimmi } = await import('../../src/client');

const ids = { [LINK_HEADERS.session]: 's1', [LINK_HEADERS.visit]: 'v1', [LINK_HEADERS.anonymous]: 'a1' };

/** What the page's fetch was called with, as header name to value. */
function sent(mock: ReturnType<typeof vi.fn>, call = 0): Record<string, string> {
  const [input, init] = mock.mock.calls[call] as [RequestInfo | URL, RequestInit | undefined];
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  return Object.fromEntries([...headers.entries()]);
}

describe('linkRequests', () => {
  const nativeFetch = window.fetch;
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  let fetchMock: ReturnType<typeof vi.fn>;
  let undo: (() => void) | null = null;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    window.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    undo?.();
    undo = null;
    window.fetch = nativeFetch;
    XMLHttpRequest.prototype.open = nativeOpen;
    XMLHttpRequest.prototype.send = nativeSend;
  });

  it('adds the three headers to a same-origin fetch, relative or absolute, and keeps the page’s own', async () => {
    undo = installLinking({ origins: [], headers: () => ids });
    await fetch('/api/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await fetch(new URL('/api/a', location.href));
    await fetch(new Request(`${location.origin}/api/b`, { headers: { 'x-own': '1' } }));
    expect(sent(fetchMock, 0)).toEqual({ 'content-type': 'application/json', 'x-kimmi-session': 's1', 'x-kimmi-visit': 'v1', 'x-kimmi-anonymous': 'a1' });
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('POST');
    expect(sent(fetchMock, 1)).toEqual({ 'x-kimmi-session': 's1', 'x-kimmi-visit': 'v1', 'x-kimmi-anonymous': 'a1' });
    expect(sent(fetchMock, 2)).toMatchObject({ 'x-own': '1', 'x-kimmi-session': 's1' });
  });

  it('never adds them to another origin, and passes that call through untouched', async () => {
    undo = installLinking({ origins: ['https://api.shop.test/v1'], headers: () => ids });
    const init = { headers: { 'x-own': '1' } };
    await fetch('https://other.test/collect', init);
    await fetch('https://api.shop.test.evil.test/x');
    await fetch('//cdn.test/file.js');
    expect(fetchMock.mock.calls[0]).toEqual(['https://other.test/collect', init]);
    expect(fetchMock.mock.calls[1]).toEqual(['https://api.shop.test.evil.test/x', undefined]);
    expect(fetchMock.mock.calls[2]).toEqual(['//cdn.test/file.js', undefined]);
    // A listed origin gets them, whatever path the entry was written with.
    await fetch('https://api.shop.test/orders');
    expect(sent(fetchMock, 3)).toMatchObject({ 'x-kimmi-visit': 'v1' });
  });

  it('leaves out an id there is none of, and changes nothing when there is none at all', async () => {
    let now: Record<string, string | null> = { [LINK_HEADERS.session]: null, [LINK_HEADERS.visit]: 'v1', [LINK_HEADERS.anonymous]: '' };
    undo = installLinking({ origins: [], headers: () => now });
    await fetch('/a');
    expect(sent(fetchMock, 0)).toEqual({ 'x-kimmi-visit': 'v1' });
    now = {};
    await fetch('/b');
    expect(fetchMock.mock.calls[1]).toEqual(['/b', undefined]);
  });

  it('adds them to a same-origin XHR and to no other', () => {
    const send = vi.fn();
    XMLHttpRequest.prototype.send = send;
    XMLHttpRequest.prototype.open = vi.fn();
    const set = vi.spyOn(XMLHttpRequest.prototype, 'setRequestHeader').mockImplementation(() => undefined);
    undo = installLinking({ origins: [], headers: () => ids });
    const own = new XMLHttpRequest();
    own.open('POST', '/api/order');
    own.send('body');
    expect(set.mock.calls).toEqual([
      ['x-kimmi-session', 's1'],
      ['x-kimmi-visit', 'v1'],
      ['x-kimmi-anonymous', 'a1'],
    ]);
    expect(send).toHaveBeenCalledWith('body');
    set.mockClear();
    const other = new XMLHttpRequest();
    other.open('GET', 'https://other.test/x');
    other.send();
    expect(set).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
    set.mockRestore();
  });

  it('gives fetch and XHR back when undone', () => {
    const before = window.fetch;
    const stop = installLinking({ origins: [], headers: () => ids });
    expect(window.fetch).not.toBe(before);
    stop();
    expect(window.fetch).toBe(before);
    expect(XMLHttpRequest.prototype.send).toBe(nativeSend);
  });

  it('reads data-link-requests', () => {
    expect(parseLinkRequests(undefined)).toBe(false);
    expect(parseLinkRequests('false')).toBe(false);
    expect(parseLinkRequests('')).toBe(true);
    expect(parseLinkRequests('true')).toBe(true);
    expect(parseLinkRequests('https://api.shop.test, https://pay.shop.test')).toEqual({ origins: ['https://api.shop.test', 'https://pay.shop.test'] });
  });

  describe('in the client', () => {
    const config = (analytics: boolean, recording = true) =>
      ({
        recording,
        sampleRate: 100,
        privacy: { requireConsent: false },
        capture: { minDurationMs: 0, idleTimeoutMs: 60_000, maxLengthMs: 3_600_000, network: false, urlRules: [] },
        analytics: { enabled: analytics, cookieless: false, autoEvents: false, heatmaps: false },
        feedback: {},
        flags: false,
      }) as unknown as RemoteConfig;
    let client: InstanceType<typeof Kimmi>;

    async function start(options: object, remote: RemoteConfig) {
      fetchMock.mockImplementation(async (url: unknown) => new Response(String(url).includes('/i/v1/config') ? JSON.stringify(remote) : '{}', { status: 200 }));
      client = new Kimmi();
      client.init({ key: 'km_pub_test', host: 'http://kimmi.test', ...options });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      fetchMock.mockClear();
    }

    afterEach(() => client?.stop());

    it('is off unless asked for', async () => {
      await start({}, config(false));
      expect(client.getSessionId()).not.toBeNull();
      await window.fetch('/api/order');
      expect(sent(fetchMock)).toEqual({});
    });

    it('sends the session, the visit and the anonymous id of a recorded visit, and none to kimmi itself', async () => {
      await start({ linkRequests: true }, config(false));
      const id = client.getSessionId()!;
      await window.fetch('/api/order');
      expect(sent(fetchMock)).toEqual({ 'x-kimmi-session': id, 'x-kimmi-visit': id, 'x-kimmi-anonymous': client.getAnonymousId()! });
      await window.fetch('http://kimmi.test/api/v1/projects');
      expect(sent(fetchMock, 1)).toEqual({});
      // The SDK's own requests use the fetch from before the patch: nothing of kimmi's carries them.
      client.stop();
      for (const call of fetchMock.mock.calls.slice(2)) expect(new Headers((call[1] as RequestInit | undefined)?.headers).has('x-kimmi-session')).toBe(false);
    });

    it('works with nothing recorded: the visit analytics counts, and no session header', async () => {
      await start({ linkRequests: { origins: ['https://api.shop.test'] } }, config(true, true));
      client.stop();
      fetchMock.mockClear();
      await window.fetch('https://api.shop.test/orders');
      expect(sent(fetchMock)).toEqual({ 'x-kimmi-anonymous': client.getAnonymousId()! });
      client.start();
      const visit = client.getVisitId()!;
      fetchMock.mockClear();
      await window.fetch('https://api.shop.test/orders');
      expect(sent(fetchMock)).toMatchObject({ 'x-kimmi-visit': visit });
    });
  });
});
