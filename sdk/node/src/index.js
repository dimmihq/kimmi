// @dimmi/kimmi-node: what a backend says to kimmi. No dependencies; Node 18 or later.

const MAX_BATCH = 500;

export class KimmiError extends Error {
  /** @param {string} message @param {number} status @param {unknown} body */
  constructor(message, status, body) {
    super(message);
    this.name = 'KimmiError';
    this.status = status;
    this.body = body;
  }
}

export class Kimmi {
  /**
   * @param {{ host: string, token: string, project: string, flushAt?: number, flushInterval?: number,
   *           fetch?: typeof fetch, onError?: (error: unknown) => void }} options
   */
  constructor(options) {
    const { host, token, project } = options || {};
    if (!host || !token || !project) throw new Error('kimmi: host, token and project are required');
    this.base = `${String(host).replace(/\/+$/, '')}/api/v1/projects/${encodeURIComponent(project)}`;
    this.token = token;
    this.flushAt = Math.min(Math.max(options.flushAt ?? 20, 1), MAX_BATCH);
    this.flushInterval = options.flushInterval ?? 2000;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.onError = options.onError ?? (() => undefined);
    /** @type {object[]} */
    this.queue = [];
    this.timer = null;
    /** @type {Promise<void>} */
    this.sending = Promise.resolve();
  }

  /** @param {string} path @param {RequestInit} init */
  async request(path, init) {
    const response = await this.fetch(this.base + path, {
      ...init,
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
   * Queues an event. It is sent with the next flush: after `flushInterval` ms, or once `flushAt` wait.
   * Say who did it with `userId` (the id the site gives to `kimmi.identify`), or with the browser's
   * `anonymousId` or `visitId` (`kimmi.getAnonymousId()`, `kimmi.getVisitId()`).
   * @param {{ name: string, userId?: string, anonymousId?: string, visitId?: string,
   *           props?: Record<string, unknown>, value?: number, timestamp?: number | Date, path?: string }} event
   */
  track(event) {
    if (!event || !event.name || !(event.userId || event.anonymousId || event.visitId)) {
      this.onError(new Error('kimmi: an event needs a name and a userId, anonymousId or visitId'));
      return;
    }
    const at = event.timestamp instanceof Date ? event.timestamp.getTime() : (event.timestamp ?? Date.now());
    this.queue.push({ ...event, timestamp: at });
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

export default Kimmi;
