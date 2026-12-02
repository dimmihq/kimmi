// @dimmi/kimmi-node: what a backend says to kimmi. No dependencies; Node 18 or later.

const MAX_BATCH = 500;
// What the server takes: past these it refuses the whole batch, so such an event never joins one.
const MAX_NAME = 200;
const MAX_PROPS_BYTES = 4096;
const MAX_ID = { userId: 200, anonymousId: 128, visitId: 64 };
const STACK_LINES = 6;

/** The request headers `@dimmi/kimmi-browser` adds with `linkRequests`. */
export const HEADERS = Object.freeze({ session: 'x-kimmi-session', visit: 'x-kimmi-visit', anonymous: 'x-kimmi-anonymous' });

/** @param {unknown} source @param {string} name @param {number} max @returns {string | null} */
function header(source, name, max) {
  if (!source || typeof source !== 'object') return null;
  let value;
  if (typeof source.get === 'function') value = source.get(name);
  else {
    value = source[name];
    if (value === undefined) {
      const key = Object.keys(source).find((k) => k.toLowerCase() === name);
      if (key !== undefined) value = source[key];
    }
  }
  if (Array.isArray(value)) value = value[0];
  // The browser sends ids made of these characters only; anything else did not come from the SDK.
  return typeof value === 'string' && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;
}

/** @param {string} text @param {number} max */
const cut = (text, max) => (text.length > max ? text.slice(0, max) : text);

export class KimmiError extends Error {
  /** @param {string} message @param {number} status @param {unknown} body */
  constructor(message, status, body) {
    super(message);
    this.name = 'KimmiError';
    this.status = status;
    this.body = body;
  }
}

/** `text` without the slashes at its end. A loop, not a pattern: a pattern can be made to crawl by a long run of slashes. */
function trimSlashes(text) {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 47) end--;
  return text.slice(0, end);
}

export class Kimmi {
  /**
   * @param {{ host: string, token: string, project: string, flushAt?: number, flushInterval?: number,
   *           timeout?: number, fetch?: typeof fetch, onError?: (error: unknown) => void }} options
   */
  constructor(options) {
    const { host, token, project } = options || {};
    if (!host || !token || !project) throw new Error('kimmi: host, token and project are required');
    this.host = trimSlashes(String(host));
    this.base = `${this.host}/api/v1/projects/${encodeURIComponent(project)}`;
    this.token = token;
    this.timeout = options.timeout ?? 10_000;
    this.flushAt = Math.min(Math.max(options.flushAt ?? 20, 1), MAX_BATCH);
    this.flushInterval = options.flushInterval ?? 2000;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.onError = options.onError ?? (() => undefined);
    /** @type {object[]} */
    this.queue = [];
    this.timer = null;
    /** @type {Promise<void>} */
    this.sending = Promise.resolve();
    /**
     * A Fastify plugin: `app.register(kimmi.fastify)` puts the context on `request.kimmi`.
     * It is not encapsulated, so every route registered after it has it.
     */
    this.fastify = Object.assign(
      (instance, _options, done) => {
        instance.decorateRequest('kimmi', null);
        instance.addHook('onRequest', (request, _reply, next) => {
          request.kimmi = this.forRequest(request);
          next();
        });
        done();
      },
      { [Symbol.for('skip-override')]: true, [Symbol.for('fastify.display-name')]: 'kimmi' },
    );
  }

  /** @param {string} path @param {RequestInit} init */
  async request(path, init) {
    const response = await this.fetch(this.base + path, {
      ...init,
      ...(this.timeout > 0 ? { signal: AbortSignal.timeout(this.timeout) } : {}),
      headers: { Authorization: `Bearer ${this.token}`, ...(init.headers || {}) },
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    if (!response.ok) {
      throw new KimmiError(body?.error?.message || `kimmi answered ${response.status}`, response.status, body);
    }
    return body;
  }

  /**
   * Which session, visit and browser a request came from, read from the headers the browser SDK adds
   * with `linkRequests`. Takes a Node request, a Fetch `Request`, or anything with `headers` (an object
   * or `Headers`). Every field is null when the request carried none.
   * The headers come from the browser: they say where an event belongs, not who is signed in.
   * @param {unknown} request
   */
  fromRequest(request) {
    const headers = request && typeof request === 'object' && 'headers' in request ? request.headers : request;
    const sessionId = header(headers, HEADERS.session, MAX_ID.visitId);
    return {
      sessionId,
      // While a recording runs the visit has its id.
      visitId: header(headers, HEADERS.visit, MAX_ID.visitId) ?? sessionId,
      anonymousId: header(headers, HEADERS.anonymous, MAX_ID.anonymousId),
      sessionUrl: sessionId ? `${this.host}/r/${sessionId}` : null,
    };
  }

  /**
   * The context of one request with `track` and `captureError` bound to it:
   * `kimmi.forRequest(req).track('order_paid', { value: 49 })`.
   * `who.userId` names the signed-in user, so the event is kept when the request carried no headers.
   * @param {unknown} request @param {{ userId?: string }} [who]
   */
  forRequest(request, who = {}) {
    const context = { ...this.fromRequest(request), ...(who.userId ? { userId: who.userId } : {}) };
    return {
      ...context,
      /** @param {string} name @param {Record<string, unknown>} [props] */
      track: (name, props) => this.track({ ...context, name, ...(props ? { props } : {}) }),
      /** @param {unknown} error @param {Record<string, unknown>} [props] */
      captureError: (error, props) => this.captureError(error, { ...context, ...(props ? { props } : {}) }),
    };
  }

  /** Express (and Connect) middleware: `app.use(kimmi.express())` puts the context on `req.kimmi`. */
  express() {
    return (req, _res, next) => {
      req.kimmi = this.forRequest(req);
      next();
    };
  }

  /**
   * Sends an error as an event named `server_error`, tied to the request's session when `context` is
   * `kimmi.fromRequest(req)`. Its props are `message` (500 characters), `name` and `stack` (the first
   * 6 lines, 200 characters each), then yours from `context.props`. Nothing else is read from the
   * error, and nothing is scrubbed: keep secrets out of error messages.
   * @param {unknown} error
   * @param {{ sessionId?: string | null, visitId?: string | null, anonymousId?: string | null, userId?: string,
   *           path?: string, props?: Record<string, unknown> }} [context]
   */
  captureError(error, context = {}) {
    const known = error instanceof Error;
    const stack = known && typeof error.stack === 'string' ? error.stack : '';
    this.track({
      ...context,
      name: 'server_error',
      props: {
        message: cut(known ? error.message : String(error), 500),
        name: known ? cut(String(error.name), 100) : typeof error,
        stack: stack.split('\n').slice(0, STACK_LINES).map((line) => cut(line.trimEnd(), 200)).join('\n'),
        ...(context.props || {}),
      },
    });
  }

  /**
   * Queues an event. It is sent with the next flush: after `flushInterval` ms, or once `flushAt` wait.
   * Say who did it with what `kimmi.fromRequest(req)` gives (spread it in), with `userId` (the id the
   * site gives to `kimmi.identify`), or with the browser's `anonymousId` or `visitId`.
   * @param {{ name: string, userId?: string, anonymousId?: string | null, visitId?: string | null,
   *           sessionId?: string | null, sessionUrl?: string | null,
   *           props?: Record<string, unknown>, value?: number, timestamp?: number | Date, path?: string }} event
   */
  track(event) {
    const name = typeof event?.name === 'string' ? event.name.trim() : '';
    const visitId = event?.visitId || event?.sessionId || undefined;
    const { userId, props, value, path } = event || {};
    const anonymousId = event?.anonymousId || undefined;
    if (!name || !(userId || anonymousId || visitId)) {
      this.onError(
        new Error(
          'kimmi: an event needs a name and a userId, anonymousId or visitId. A request without the x-kimmi headers gives none: turn on linkRequests in the browser SDK, or pass a userId',
        ),
      );
      return;
    }
    const ids = { userId, anonymousId, visitId };
    const long = name.length > MAX_NAME || Object.keys(MAX_ID).some((key) => String(ids[key] ?? '').length > MAX_ID[key]);
    let json;
    try {
      json = props === undefined ? undefined : JSON.stringify(props);
    } catch {
      json = null;
    }
    if (long || json === null || (json !== undefined && Buffer.byteLength(json) > MAX_PROPS_BYTES)) {
      this.onError(new Error(`kimmi: "${cut(name, 60)}" was not sent: a name takes 200 characters, props 4 KB of JSON, userId 200, anonymousId 128 and visitId 64 characters`));
      return;
    }
    const at = event.timestamp instanceof Date ? event.timestamp.getTime() : (event.timestamp ?? Date.now());
    // Only what the server reads goes out: a context spread into the event brings more.
    this.queue.push({
      name,
      ...(userId ? { userId: String(userId) } : {}),
      ...(anonymousId ? { anonymousId } : {}),
      ...(visitId ? { visitId } : {}),
      ...(json !== undefined ? { props } : {}),
      ...(typeof value === 'number' ? { value } : {}),
      ...(path ? { path } : {}),
      timestamp: at,
    });
    if (this.queue.length >= this.flushAt) void this.flush();
    else if (!this.timer && this.flushInterval > 0) {
      this.timer = setTimeout(() => void this.flush(), this.flushInterval);
      // A waiting flush never keeps a finished script alive; shutdown() sends what is left.
      this.timer.unref?.();
    }
  }

  /** Sends what is queued. Resolves when the server has it; failures go to `onError`. */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const events = this.queue;
    this.queue = [];
    if (events.length === 0) return this.sending;
    this.sending = this.sending.then(async () => {
      for (let i = 0; i < events.length; i += MAX_BATCH) {
        try {
          await this.request('/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ events: events.slice(i, i + MAX_BATCH) }),
          });
        } catch (error) {
          this.onError(error);
        }
      }
    });
    return this.sending;
  }

  /** Sends what is queued; call it before the process exits. */
  shutdown() {
    return this.flush();
  }

  /**
   * Every flag of the project for one person: `false`, `true`, or the key of their variant.
   * Give the same `id` and traits the site gives to `kimmi.identify`, so both get the same answer.
   * @param {{ id?: string, traits?: Record<string, unknown> }} [who]
   * @returns {Promise<Record<string, boolean | string>>}
   */
  async flags(who = {}) {
    const answer = await this.request('/flags/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: who.id ?? '', traits: who.traits ?? {} }),
    });
    return answer?.flags ?? {};
  }

  /**
   * One flag for one person; `false` when the flag does not exist.
   * @param {string} key @param {{ id?: string, traits?: Record<string, unknown> }} [who]
   */
  async flag(key, who) {
    return (await this.flags(who))[key] ?? false;
  }

  /**
   * Stores the source map of one JavaScript file, so error stacks read as the code you wrote.
   * `name` is the file's path as stack traces show it, for example `assets/app-4f2a.js`.
   * @param {{ name: string, release?: string, map: string | Uint8Array }} upload
   */
  uploadSourceMap({ name, release = '', map }) {
    const query = new URLSearchParams({ name, release });
    return this.request(`/sourcemaps?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: map });
  }
}

/**
 * Wraps a Fetch-style handler (a Next.js route handler, a Bun or Deno handler): the request's context
 * is the handler's last parameter, after the ones the framework fills, and an error the handler
 * throws is sent with `captureError` and thrown again.
 *
 *   export const POST = withKimmi(kimmi, async (request, context) => { context.track('order_paid'); ... });
 *   export const GET = withKimmi(kimmi, async (request, { params }, context) => { ... });
 *
 * @param {Kimmi} kimmi @param {(...args: any[]) => unknown} handler
 */
export function withKimmi(kimmi, handler) {
  return async (...args) => {
    const context = kimmi.forRequest(args[0]);
    // The handler says where the context goes by how many parameters it names: a framework that
    // passes more than the handler takes (Next.js always passes two) never pushes it out of place.
    const own = handler.length > 1 ? Array.from({ length: handler.length - 1 }, (_, i) => args[i]) : args;
    try {
      return await handler(...own, context);
    } catch (error) {
      // Next.js throws to redirect and to answer 404: those are not errors.
      if (!(typeof error?.digest === 'string' && error.digest.startsWith('NEXT_'))) context.captureError(error);
      throw error;
    }
  };
}

export default Kimmi;
