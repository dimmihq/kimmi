export type FlagValue = boolean | string;

export interface KimmiOptions {
  /** Where kimmi runs, for example `https://kimmi.example.com`. The same `host` the browser SDK takes. */
  host: string;
  /** An API token with write access, `km_sec_...`. */
  token: string;
  /** The project's id, from its settings. */
  project: string;
  /** Send as soon as this many events wait (20). */
  flushAt?: number;
  /** Send at the latest this many ms after an event was queued (2000). 0 sends only on `flush()`. */
  flushInterval?: number;
  /** Give up on a request to kimmi after this many ms (10000). 0 waits for ever. */
  timeout?: number;
  fetch?: typeof fetch;
  /** Told about events that were not sent. Nothing is thrown from `track` or `captureError`. */
  onError?: (error: unknown) => void;
}

/** The request headers `@dimmi/kimmi-browser` adds with `linkRequests`. */
export const HEADERS: Readonly<{ session: 'x-kimmi-session'; visit: 'x-kimmi-visit'; anonymous: 'x-kimmi-anonymous' }>;

/** Which session, visit and browser a request came from. Every field is null when the request said nothing. */
export interface RequestContext {
  /** The recording under way in the browser. */
  sessionId: string | null;
  /** The visit under way: the recording's id while one runs. */
  visitId: string | null;
  /** The id the browser is known by. */
  anonymousId: string | null;
  /** `{host}/r/{sessionId}`: opens the recording in the dashboard. */
  sessionUrl: string | null;
}

/** A context with `track` and `captureError` bound to it: what `req.kimmi` is. */
export interface BoundContext extends RequestContext {
  userId?: string;
  /** As in the browser. A `value` or `revenue` number in `props` is summed in reports. */
  track(name: string, props?: Record<string, unknown>): void;
  /** Sends the error as `server_error`; `props` are added to `message`, `name` and `stack`. */
  captureError(error: unknown, props?: Record<string, unknown>): void;
}

export interface ServerEvent {
  /** At most 200 characters. */
  name: string;
  /** The id the site gives to `kimmi.identify`. */
  userId?: string;
  /** From the request (`fromRequest`), or `kimmi.getAnonymousId()` in the browser. */
  anonymousId?: string | null;
  /** From the request (`fromRequest`), or `kimmi.getVisitId()` in the browser. */
  visitId?: string | null;
  /** From `fromRequest`: stands in for `visitId` when there is none. */
  sessionId?: string | null;
  /** From `fromRequest`: accepted so a context can be spread in, never sent. */
  sessionUrl?: string | null;
  /** At most 4 KB as JSON. */
  props?: Record<string, unknown>;
  /** Summed in reports. A `value` or `revenue` number in `props` works too. */
  value?: number;
  /** Older than a day, or over a minute ahead, counts as now. */
  timestamp?: number | Date;
  /** The page it belongs to; `/` when left out. */
  path?: string;
}

/** Who an error belongs to, and what to send with it. */
export interface ErrorContext {
  sessionId?: string | null;
  visitId?: string | null;
  anonymousId?: string | null;
  sessionUrl?: string | null;
  userId?: string;
  path?: string;
  /** Added to `message`, `name` and `stack`. */
  props?: Record<string, unknown>;
}

export interface Who {
  /** The id the site gives to `kimmi.identify`, or the visitor's `anonymousId` for someone not signed in. */
  id?: string;
  traits?: Record<string, unknown>;
}

/** Anything `fromRequest` reads: a Node request, a Fetch `Request`, `Headers`, or a plain object of headers. */
export type RequestLike =
  | { headers: Headers | Record<string, string | string[] | undefined> }
  | Headers
  | Record<string, string | string[] | undefined>;

export interface SourceMap {
  id: string;
  release: string;
  name: string;
  sizeBytes: number;
  createdAt: number;
}

export class KimmiError extends Error {
  constructor(message: string, status: number, body: unknown);
  status: number;
  body: unknown;
}

export class Kimmi {
  constructor(options: KimmiOptions);
  /** `options.host` without a trailing slash. */
  readonly host: string;
  fromRequest(request: RequestLike): RequestContext;
  forRequest(request: RequestLike, who?: { userId?: string }): BoundContext;
  /** Express and Connect middleware: sets `req.kimmi` to a `BoundContext`. */
  express(): (req: any, res: any, next: (error?: unknown) => void) => void;
  /** A Fastify plugin: `app.register(kimmi.fastify)` sets `request.kimmi` to a `BoundContext`. */
  readonly fastify: (instance: any, options: unknown, done: (error?: Error) => void) => void;
  track(event: ServerEvent): void;
  captureError(error: unknown, context?: ErrorContext): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
  flags(who?: Who): Promise<Record<string, FlagValue>>;
  flag(key: string, who?: Who): Promise<FlagValue>;
  uploadSourceMap(upload: { name: string; release?: string; map: string | Uint8Array }): Promise<SourceMap>;
}

/**
 * Wraps a Fetch-style handler: the request's context is its last parameter, after the ones the framework
 * fills, and an error it throws is sent with `captureError` and thrown again. With three parameters,
 * write the last one as `context: BoundContext`: TypeScript does not work it out there.
 */
export function withKimmi<Req, Result>(
  kimmi: Kimmi,
  handler: (request: Req, context: BoundContext) => Result,
): (request: Req, ...rest: unknown[]) => Promise<Awaited<Result>>;
export function withKimmi<Req, Route, Result>(
  kimmi: Kimmi,
  handler: (request: Req, route: Route, context: BoundContext) => Result,
): (request: Req, route: Route, ...rest: unknown[]) => Promise<Awaited<Result>>;

export default Kimmi;
