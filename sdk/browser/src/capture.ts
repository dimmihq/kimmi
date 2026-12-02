import type { CustomEventPayloads } from './types';
import { truncate } from './util';

export const BODY_LIMIT = 10 * 1024;
const CONSOLE_LIMIT = 2000;

export interface CaptureSink {
  console(payload: CustomEventPayloads['console']): void;
  network(payload: CustomEventPayloads['network']): void;
  error(payload: CustomEventPayloads['error']): void;
  navigate(): void;
  /** A request started: used by dead-click detection. */
  request(): void;
  isOwnUrl(url: string): boolean;
}

export interface CaptureOptions {
  /** Read on every request: the project setting arrives after the patches are installed. */
  bodies: () => boolean;
}

type Teardown = () => void;

function formatArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  if (typeof arg === 'object' && arg !== null) {
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

/** `file:line:col` of whoever called the patched function. */
function callerSource(): string {
  const lines = (new Error().stack ?? '').split('\n').filter((line) => /\d+:\d+/.test(line));
  const frame = lines[2] ?? lines[lines.length - 1] ?? '';
  const match = /((?:https?|file):\/\/[^\s)]+:\d+:\d+)/.exec(frame);
  return match?.[1] ?? '';
}

function absoluteUrl(url: string): string {
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
}

function patch<T extends object, K extends keyof T>(target: T, key: K, wrap: (original: T[K]) => T[K]): Teardown {
  const original = target[key];
  const wrapped = wrap(original);
  target[key] = wrapped;
  return () => {
    if (target[key] === wrapped) target[key] = original;
  };
}

function captureConsole(sink: CaptureSink): Teardown[] {
  const levels = ['log', 'info', 'warn', 'error'] as const;
  let reporting = false;
  return levels.map((level) =>
    patch(console, level, (original) => (...args: unknown[]) => {
      original.apply(console, args);
      if (reporting) return;
      reporting = true;
      try {
        sink.console({ level, text: truncate(args.map(formatArg).join(' '), CONSOLE_LIMIT), source: callerSource() });
      } catch {
        // never let reporting break the host's logging
      } finally {
        reporting = false;
      }
    }),
  );
}

function isTextual(contentType: string | null): boolean {
  return !contentType || /json|text|xml|javascript|x-www-form-urlencoded/.test(contentType);
}

function captureFetch(sink: CaptureSink, captureBodies: () => boolean): Teardown {
  return patch(window, 'fetch', (original) =>
    function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const response = original.call(window, input, init);
      try {
        const request = input instanceof Request ? input : null;
        const url = absoluteUrl(request ? request.url : input instanceof URL ? input.href : String(input));
        if (sink.isOwnUrl(url)) return response;
        const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
        const bodies = captureBodies();
        const requestBody = bodies && typeof init?.body === 'string' ? truncate(init.body, BODY_LIMIT) : undefined;
        const started = performance.now();
        sink.request();
        const report = (status: number, size: number, responseBody?: string) =>
          sink.network({
            method,
            url,
            status,
            ms: Math.round(performance.now() - started),
            size,
            kind: 'fetch',
            ...(requestBody !== undefined ? { requestBody } : {}),
            ...(responseBody !== undefined ? { responseBody } : {}),
          });
        response.then(
          (res) => {
            const length = Number(res.headers.get('content-length') ?? 0) || 0;
            if (!bodies || !isTextual(res.headers.get('content-type'))) return report(res.status, length);
            return res
              .clone()
              .text()
              .then(
                (text) => report(res.status, length || text.length, truncate(text, BODY_LIMIT)),
                () => report(res.status, length),
              );
          },
          () => report(0, 0),
        ).catch(() => undefined);
      } catch {
        // reporting is best effort
      }
      return response;
    } as typeof fetch,
  );
}

function captureXhr(sink: CaptureSink, captureBodies: () => boolean): Teardown[] {
  const proto = XMLHttpRequest.prototype;
  const requests = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  const unpatchOpen = patch(proto, 'open', (original) =>
    function (this: XMLHttpRequest, ...args: unknown[]) {
      try {
        requests.set(this, { method: String(args[0]).toUpperCase(), url: absoluteUrl(String(args[1])) });
      } catch {
        // ignore
      }
      return (original as (...a: unknown[]) => void).apply(this, args);
    } as typeof proto.open,
  );
  const unpatchSend = patch(proto, 'send', (original) =>
    function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      try {
        const info = requests.get(this);
        if (info && !sink.isOwnUrl(info.url)) {
          const started = performance.now();
          const bodies = captureBodies();
          const requestBody = bodies && typeof body === 'string' ? truncate(body, BODY_LIMIT) : undefined;
          sink.request();
          this.addEventListener('loadend', () => {
            try {
              const textual = this.responseType === '' || this.responseType === 'text';
              const text = textual ? this.responseText : '';
              const length = Number(this.getResponseHeader('content-length') ?? 0) || text.length;
              sink.network({
                method: info.method,
                url: info.url,
                status: this.status,
                ms: Math.round(performance.now() - started),
                size: length,
                kind: 'xhr',
                ...(requestBody !== undefined ? { requestBody } : {}),
                ...(bodies && textual ? { responseBody: truncate(text, BODY_LIMIT) } : {}),
              });
            } catch {
              // ignore
            }
          });
        }
      } catch {
        // ignore
      }
      return original.call(this, body);
    },
  );
  return [unpatchOpen, unpatchSend];
}

function captureErrors(sink: CaptureSink): Teardown {
  const onError = (event: ErrorEvent) => {
    if (!event.message && !event.error) return;
    const error = event.error as Error | undefined;
    sink.error({
      message: truncate(event.message || String(error), CONSOLE_LIMIT),
      source: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : '',
      stack: truncate(error?.stack ?? '', BODY_LIMIT),
    });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    sink.error({
      message: truncate(reason instanceof Error ? reason.message : formatArg(reason), CONSOLE_LIMIT),
      source: 'unhandledrejection',
      stack: truncate(reason instanceof Error ? (reason.stack ?? '') : '', BODY_LIMIT),
    });
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

function captureHistory(sink: CaptureSink): Teardown[] {
  const wrap = (key: 'pushState' | 'replaceState') =>
    patch(history, key, (original) =>
      function (this: History, ...args: Parameters<History['pushState']>) {
        const result = original.apply(this, args);
        try {
          sink.navigate();
        } catch {
          // ignore
        }
        return result;
      },
    );
  const onChange = () => sink.navigate();
  window.addEventListener('popstate', onChange);
  window.addEventListener('hashchange', onChange);
  return [
    wrap('pushState'),
    wrap('replaceState'),
    () => {
      window.removeEventListener('popstate', onChange);
      window.removeEventListener('hashchange', onChange);
    },
  ];
}

/** The request headers that tell a backend which session, visit and browser a request came from. */
export const LINK_HEADERS = { session: 'x-kimmi-session', visit: 'x-kimmi-visit', anonymous: 'x-kimmi-anonymous' } as const;

export interface LinkOptions {
  /** Origins that get the headers besides the page's own, as `https://api.example.com`. */
  origins: string[];
  /** Read on every request: header name to value. Empty values are left out. */
  headers: () => Record<string, string | null | undefined>;
}

/**
 * Reads the script tag's `data-link-requests`: there with no value (or "true") means the page's own
 * origin, a list of origins (spaces or commas between them) adds those, and "false" or no attribute is off.
 */
export function parseLinkRequests(value: string | undefined): boolean | { origins: string[] } {
  if (value === undefined || value.trim() === 'false') return false;
  const list = value.split(/[\s,]+/).filter((origin) => origin && origin !== 'true');
  return list.length > 0 ? { origins: list } : true;
}

function origins(list: string[]): Set<string> {
  const out = new Set<string>();
  for (const entry of list) {
    try {
      const origin = new URL(entry).origin;
      if (origin !== 'null') out.add(origin);
    } catch {
      // not a URL: it matches nothing
    }
  }
  return out;
}

/**
 * Adds the link headers to the page's fetch and XHR requests: to its own origin and the listed ones,
 * never to another. Apart from the capture patches, so it works while nothing is recorded or counted.
 */
export function installLinking(options: LinkOptions): Teardown {
  const allowed = origins(options.origins);
  const wanted = (url: string): Array<[string, string]> => {
    const origin = new URL(url, location.href).origin;
    if (origin !== location.origin && !allowed.has(origin)) return [];
    return Object.entries(options.headers()).filter((entry): entry is [string, string] => !!entry[1]);
  };
  const teardowns: Teardown[] = [];
  if (typeof window.fetch === 'function') {
    teardowns.push(
      patch(window, 'fetch', (original) =>
        function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
          let next = init;
          try {
            const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
            const add = wanted(request ? request.url : input instanceof URL ? input.href : String(input));
            if (add.length > 0) {
              // What the request would have sent: `init.headers` replaces a Request's own.
              const headers = new Headers(init?.headers ?? request?.headers);
              for (const [name, value] of add) headers.set(name, value);
              next = { ...init, headers };
            }
          } catch {
            // the request goes out as the page made it
          }
          return original.call(window, input, next);
        } as typeof fetch,
      ),
    );
  }
  if (typeof XMLHttpRequest !== 'undefined') {
    const proto = XMLHttpRequest.prototype;
    const urls = new WeakMap<XMLHttpRequest, string>();
    teardowns.push(
      patch(proto, 'open', (original) =>
        function (this: XMLHttpRequest, ...args: unknown[]) {
          try {
            urls.set(this, String(args[1]));
          } catch {
            // ignore
          }
          return (original as (...a: unknown[]) => void).apply(this, args);
        } as typeof proto.open,
      ),
      patch(proto, 'send', (original) =>
        function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
          try {
            const url = urls.get(this);
            if (url !== undefined) for (const [name, value] of wanted(url)) this.setRequestHeader(name, value);
          } catch {
            // ignore
          }
          return original.call(this, body);
        },
      ),
    );
  }
  return all(teardowns);
}

function all(teardowns: Teardown[]): Teardown {
  return () => {
    for (const teardown of teardowns) teardown();
  };
}

/** Patches the page's console. Apart from the rest: only the recorder wants console output. */
export function installConsole(sink: CaptureSink): Teardown {
  return all(captureConsole(sink));
}

/** Patches the page's fetch, XHR, History API and error handlers. Returns a function that undoes it. */
export function installCapture(sink: CaptureSink, options: CaptureOptions): Teardown {
  const teardowns: Teardown[] = [captureErrors(sink), ...captureHistory(sink)];
  if (typeof window.fetch === 'function') teardowns.push(captureFetch(sink, options.bodies));
  if (typeof XMLHttpRequest !== 'undefined') teardowns.push(...captureXhr(sink, options.bodies));
  return all(teardowns);
}
