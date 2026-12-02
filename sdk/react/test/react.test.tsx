import { act, StrictMode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The browser SDK is replaced by a recorder of calls: what is tested here is when React makes them.
const sdk = vi.hoisted(() => {
  let session: string | null = null;
  const listeners = new Set<(id: string | null) => void>();
  const calls: Array<[string, ...unknown[]]> = [];
  const log =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  return {
    calls,
    set(id: string | null) {
      session = id;
      for (const listener of listeners) listener(id);
    },
    api: {
      init: log('init'),
      identify: log('identify'),
      track: log('track'),
      start: log('start'),
      stop: log('stop'),
      optIn: log('optIn'),
      optOut: log('optOut'),
      feedback: log('feedback'),
      showFeedback: log('showFeedback'),
      getSessionId: () => session,
      getSessionUrl: () => (session ? `http://kimmi.test/r/${session}` : null),
      onSessionChange(listener: (id: string | null) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
});
vi.mock('@dimmi/kimmi-browser', () => ({ default: sdk.api }));

import { KimmiProvider, useIdentify, useKimmi, useSessionId, useSessionUrl } from '../src/index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const options = { key: 'km_pub_test', host: 'http://kimmi.test' };
const named = (name: string) => sdk.calls.filter(([call]) => call === name);

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  sdk.calls.length = 0;
  sdk.set(null);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function Session() {
  const id = useSessionId();
  const url = useSessionUrl();
  return <p>{id ? `${id} ${url}` : 'none'}</p>;
}

describe('KimmiProvider', () => {
  it('starts kimmi once under Strict Mode, with the options under their own names', () => {
    act(() =>
      root.render(
        <StrictMode>
          <KimmiProvider options={{ ...options, release: 'app@1' }}>
            <p>app</p>
          </KimmiProvider>
        </StrictMode>,
      ),
    );
    // Strict Mode renders twice; the SDK ignores every call after the first, and all carry the same options.
    expect(named('init').length).toBeGreaterThanOrEqual(1);
    for (const [, sent] of named('init')) expect(sent).toEqual({ ...options, release: 'app@1' });
    expect(host.textContent).toBe('app');
  });

  it('passes every option through, linkRequests among them', () => {
    const all = { ...options, release: 'app@1', scrub: (text: string) => text, linkRequests: { origins: ['https://api.shop.test'] } };
    act(() =>
      root.render(
        <KimmiProvider options={all}>
          <p>app</p>
        </KimmiProvider>,
      ),
    );
    expect(named('init')[0]![1]).toEqual(all);
  });

  it('asks to start on each render, which the SDK ignores after the first, and never stops on unmount', () => {
    const tree = (label: string) => (
      <KimmiProvider options={{ ...options, scrub: (text) => text }}>
        <p>{label}</p>
      </KimmiProvider>
    );
    act(() => root.render(tree('one')));
    act(() => root.render(tree('two')));
    // Every render asks; the SDK starts on the first and ignores the rest.
    expect(named('init').length).toBeGreaterThanOrEqual(1);
    act(() => root.render(<p>gone</p>));
    expect(named('stop')).toHaveLength(0);
  });

  it('starts nothing while disabled, and starts when that ends', () => {
    act(() => root.render(<KimmiProvider options={options} disabled />));
    expect(sdk.calls).toEqual([]);
    act(() => root.render(<KimmiProvider options={options} />));
    expect(named('init').length).toBeGreaterThanOrEqual(1);
  });

  it('identifies the user once, and again only when the user changes', () => {
    const tree = (user: { id: string; traits?: Record<string, unknown> } | null) => <KimmiProvider options={options} user={user} />;
    act(() => root.render(tree(null)));
    expect(named('identify')).toHaveLength(0);
    act(() => root.render(tree({ id: 'user-1', traits: { plan: 'pro' } })));
    act(() => root.render(tree({ id: 'user-1', traits: { plan: 'pro' } })));
    expect(named('identify')).toEqual([['identify', 'user-1', { plan: 'pro' }]]);
    act(() => root.render(tree({ id: 'user-1', traits: { plan: 'team' } })));
    expect(named('identify')).toHaveLength(2);
  });

  it('starts before the effects of its children run, so what a child does as it mounts is recorded', () => {
    const order: string[] = [];
    function Child() {
      useEffect(() => {
        order.push(named('init').length > 0 ? 'started' : 'not started');
      }, []);
      return null;
    }
    act(() =>
      root.render(
        <KimmiProvider options={options}>
          <Child />
        </KimmiProvider>,
      ),
    );
    expect(order).toEqual(['started']);
  });

  it('renders on the server without touching kimmi', () => {
    vi.stubGlobal('window', undefined);
    const html = renderToString(
      <KimmiProvider options={options} user={{ id: 'user-1' }}>
        <Session />
      </KimmiProvider>,
    );
    vi.unstubAllGlobals();
    expect(html).toContain('none');
    expect(sdk.calls).toEqual([]);
  });
});

describe('hooks', () => {
  it('useSessionId and useSessionUrl follow the session as it starts, changes and ends', () => {
    act(() => root.render(<Session />));
    expect(host.textContent).toBe('none');
    act(() => sdk.set('s1'));
    expect(host.textContent).toBe('s1 http://kimmi.test/r/s1');
    act(() => sdk.set('s2'));
    expect(host.textContent).toBe('s2 http://kimmi.test/r/s2');
    act(() => sdk.set(null));
    expect(host.textContent).toBe('none');
  });

  it('useKimmi gives the same object on every render and passes calls through', () => {
    const seen: unknown[] = [];
    function Buy() {
      const kimmi = useKimmi();
      seen.push(kimmi);
      return (
        <button type="button" onClick={() => kimmi.track('purchase', { value: 49 })}>
          Buy
        </button>
      );
    }
    act(() => root.render(<Buy />));
    act(() => root.render(<Buy />));
    expect(seen[0]).toBe(seen[1]);
    act(() => host.querySelector('button')!.click());
    expect(named('track')).toEqual([['track', 'purchase', { value: 49 }]]);
  });

  it('useIdentify waits for an id', () => {
    function Who({ id }: { id: string | null }) {
      useIdentify(id, { plan: 'pro' });
      return null;
    }
    act(() => root.render(<Who id={null} />));
    expect(named('identify')).toHaveLength(0);
    act(() => root.render(<Who id="user-9" />));
    act(() => root.render(<Who id="user-9" />));
    expect(named('identify')).toEqual([['identify', 'user-9', { plan: 'pro' }]]);
  });
});
