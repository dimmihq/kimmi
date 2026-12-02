import { AppState, NativeModules, Platform } from 'react-native';
import { Kimmi, type CaptureOptions, type DeviceInfo, type Frame, type Host, type InitOptions } from './core';
import type { Traits } from './shared/types';
import { fromBase64 } from './transport';

/**
 * The one recorder of the app, bound to the device: the native module takes and masks the frames, and
 * this file wires the app's state, console, requests and uncaught errors to the recorder.
 */

interface NativeKimmi {
  info(): Promise<DeviceInfo>;
  capture(options: CaptureOptions): Promise<Frame | 'unchanged' | null>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string | null): Promise<void>;
  queueWrite(name: string, base64: string): Promise<void>;
  queueRead(name: string): Promise<string | null>;
  queueRemove(name: string): Promise<void>;
  queueList(): Promise<Array<{ name: string; size: number }>>;
  /** `count` bytes from the system's secure random source, base64. */
  random(count: number): Promise<string>;
}

const native = (NativeModules as { KimmiReactNative?: NativeKimmi }).KimmiReactNative ?? null;

/** False where the native half is missing: Expo Go, or a build made before the package was installed. */
export const available = native !== null;

const memory = new Map<string, string>();
// The fetch from before it is watched (see `wire`): the recorder's own requests are not the app's.
const plainFetch = globalThis.fetch;
const fetchFn: typeof fetch = (...args) => plainFetch(...args);

const host: Host = {
  info: () =>
    native
      ? native.info()
      : Promise.resolve({
          platform: Platform.OS === 'android' ? 'android' : 'ios',
          model: 'unknown',
          osVersion: String(Platform.Version),
          tablet: false,
          appName: 'app',
          appVersion: '0',
          bundleId: 'app',
          language: 'en',
          timezone: 'UTC',
          width: 0,
          height: 0,
        }),
  capture: (options) => (native ? native.capture(options) : Promise.resolve(null)),
  getItem: (key) => (native ? native.getItem(key) : Promise.resolve(memory.get(key) ?? null)),
  setItem: async (key, value) => {
    if (native) return native.setItem(key, value);
    if (value === null) memory.delete(key);
    else memory.set(key, value);
  },
  queue: native
    ? { write: native.queueWrite, read: native.queueRead, remove: native.queueRemove, list: native.queueList }
    : null,
  random: (count) => (native ? native.random(count).then(fromBase64) : Promise.reject(new Error('no random source'))),
  fetch: fetchFn,
};

const recorder = new Kimmi(host);
let wired = false;
let warned = false;

const quiet =
  <A extends unknown[]>(fn: (...args: A) => void) =>
  (...args: A): void => {
    try {
      fn(...args);
    } catch {
      // never break the app that is being recorded
    }
  };

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function wire(): void {
  if (wired) return;
  wired = true;

  AppState.addEventListener('change', (state) => {
    if (state === 'active' || state === 'background' || state === 'inactive') recorder.appState(state);
  });

  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level];
    console[level] = (...args: unknown[]) => {
      original.apply(console, args);
      quiet(() => recorder.console(level, args.map(text).join(' ')))();
    };
  }

  // Requests are seen where they are made. React Native's own fetch is built on XMLHttpRequest;
  // Expo replaces it with one that is not, so both are watched and a request is reported once.
  let insideFetch = false;
  const original = globalThis.fetch;
  if (typeof original === 'function') {
    globalThis.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      const at = Date.now();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ((input as { url?: string })?.url ?? '');
      const method = String(init?.method ?? (input as { method?: string })?.method ?? 'GET').toUpperCase();
      const report = (status: number, size: number) =>
        quiet(() => recorder.network({ method, url, status, ms: Date.now() - at, size, kind: 'fetch' }))();
      insideFetch = true;
      let result: Promise<Response>;
      try {
        result = (original as (input: unknown, init?: RequestInit) => Promise<Response>).call(this, input, init);
      } finally {
        insideFetch = false;
      }
      result.then(
        (response) => report(response.status, Number(response.headers?.get?.('content-length')) || 0),
        () => report(0, 0),
      );
      return result;
    } as typeof fetch;
  }
  const Xhr = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
  if (Xhr) {
    const open = Xhr.prototype.open;
    const send = Xhr.prototype.send;
    const started = new WeakMap<XMLHttpRequest, { method: string; url: string; at: number }>();
    Xhr.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      // A fetch built on XMLHttpRequest is reported once, as the fetch it is.
      if (!insideFetch) started.set(this, { method: String(method).toUpperCase(), url: String(url), at: 0 });
      return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof Xhr.prototype.open;
    Xhr.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      const request = started.get(this);
      if (request) {
        request.at = Date.now();
        this.addEventListener(
          'loadend',
          quiet(() => {
            const size = Number(this.getResponseHeader?.('content-length')) || 0;
            recorder.network({ method: request.method, url: request.url, status: this.status, ms: Date.now() - request.at, size, kind: 'xhr' });
          }),
        );
      }
      return send.call(this, body);
    };
  }

  const errors = (globalThis as { ErrorUtils?: { getGlobalHandler(): (error: unknown, fatal?: boolean) => void; setGlobalHandler(handler: (error: unknown, fatal?: boolean) => void): void } }).ErrorUtils;
  if (errors) {
    const previous = errors.getGlobalHandler();
    errors.setGlobalHandler((error, fatal) => {
      quiet(() => {
        const known = error instanceof Error ? error : new Error(text(error));
        recorder.error(`${known.name}: ${known.message}`, known.stack ?? '');
      })();
      previous(error, fatal);
    });
  }
}

/** Starts recording for the project behind `key`. Calling it again does nothing. */
export const init = quiet((options: InitOptions): void => {
  if (!native && !warned) {
    warned = true;
    console.warn('kimmi: the native module is missing, so nothing is recorded. It needs a development build: Expo Go cannot load it.');
  }
  if (!native) return;
  wire();
  recorder.init(options);
});

/** Attaches a user to this visitor and every later session. */
export const identify = quiet((id: string, traits?: Traits): void => recorder.identify(id, traits));
/** Sends a custom event. */
export const track = quiet((name: string, props?: Record<string, unknown>): void => recorder.track(name, props));
/** Says which screen the app is on. The navigation helpers call it. */
export const screen = quiet((name: string, path?: string): void => recorder.screen(name, path));
/** Records again after `stop()`. */
export const start = quiet((): void => recorder.start());
/** Stops recording after sending what is buffered. */
export const stop = quiet((): void => recorder.stop());
export const optIn = quiet((): void => recorder.optIn());
export const optOut = quiet((): void => recorder.optOut());
/** A touch on the app, in points. `KimmiProvider` reports them. */
export const touch = quiet((x: number, y: number, phase: 'start' | 'move' | 'end'): void => recorder.touch(x, y, phase));

export const getSessionId = (): string | null => recorder.getSessionId();
export const getSessionUrl = (): string | null => recorder.getSessionUrl();
export const onSessionChange = (listener: (sessionId: string | null) => void): (() => void) => recorder.onSessionChange(listener);
