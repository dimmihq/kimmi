/**
 * Sends batches one at a time, in the order they were made, and keeps the ones the server could not
 * be reached for: in `store` (files on the device) across launches, in memory otherwise.
 */

export interface QueueStore {
  /** Saves a batch under `name`, base64. */
  write(name: string, base64: string): Promise<void>;
  read(name: string): Promise<string | null>;
  remove(name: string): Promise<void>;
  /** Every saved batch with its size in bytes. */
  list(): Promise<Array<{ name: string; size: number }>>;
}

interface Item {
  name: string;
  body: Uint8Array | null;
  size: number;
  saved: boolean;
}

export interface TransportOptions {
  url: string;
  headers: Record<string, string>;
  fetch: typeof fetch;
  store: QueueStore | null;
  /** The server refused the project (403): nothing more is sent. */
  onRefused: () => void;
  /** Most bytes kept waiting; the oldest batches go first (20 MB). */
  maxBytes?: number;
  retryBaseMs?: number;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += ALPHABET[a >> 2]! + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? '=' : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? '=' : ALPHABET[c & 63]!;
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => ALPHABET.indexOf(clean[i + k] ?? 'A'));
    out[o++] = (a! << 2) | (b! >> 4);
    if (i + 2 < clean.length) out[o++] = ((b! & 15) << 4) | (c! >> 2);
    if (i + 3 < clean.length) out[o++] = ((c! & 3) << 6) | d!;
  }
  return out.subarray(0, o);
}

export class Transport {
  private queue: Item[] = [];
  private pumping = false;
  private refused = false;
  private retryNow: (() => void) | null = null;
  private readonly maxBytes: number;
  private readonly retryBaseMs: number;

  constructor(private readonly options: TransportOptions) {
    this.maxBytes = options.maxBytes ?? 20 * 1024 * 1024;
    this.retryBaseMs = options.retryBaseMs ?? 2000;
  }

  /** Queues what an earlier launch saved and could not send. Names sort in the order they were made. */
  async restore(): Promise<void> {
    if (!this.options.store) return;
    try {
      const saved = await this.options.store.list();
      saved.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      this.queue.unshift(...saved.map((file) => ({ name: file.name, body: null, size: file.size, saved: true })));
      this.trim();
      void this.pump();
    } catch {
      // nothing saved, or nowhere to look
    }
  }

  /** `now` asks for it to be saved at once: the app is leaving the foreground and may not come back. */
  enqueue(name: string, body: Uint8Array, _now = false): void {
    if (this.refused) return;
    const item: Item = { name, body, size: body.length, saved: false };
    this.queue.push(item);
    this.trim();
    const store = this.options.store;
    if (store) {
      void store
        .write(name, toBase64(body))
        .then(() => {
          item.saved = true;
          // Sent, or dropped for room, while it was being written.
          if (!this.queue.includes(item)) void store.remove(name).catch(() => undefined);
        })
        .catch(() => undefined);
    }
    void this.pump();
  }

  /** Forgets everything waiting, on the device too. */
  clear(): void {
    const dropped = this.queue.splice(0);
    for (const item of dropped) this.forget(item);
  }

  /** How many batches wait. */
  get pending(): number {
    return this.queue.length;
  }

  private forget(item: Item): void {
    if (item.saved) void this.options.store?.remove(item.name).catch(() => undefined);
  }

  /** Makes room by dropping the oldest batches, never the one being sent. */
  private trim(): void {
    let total = this.queue.reduce((sum, item) => sum + item.size, 0);
    while (total > this.maxBytes && this.queue.length > 1) {
      const index = this.pumping ? 1 : 0;
      const [dropped] = this.queue.splice(index, 1);
      if (!dropped) break;
      total -= dropped.size;
      this.forget(dropped);
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    let attempts = 0;
    try {
      while (!this.refused) {
        const item = this.queue[0];
        if (!item) break;
        if (!item.body) {
          const saved = await this.options.store?.read(item.name).catch(() => null);
          if (!saved) {
            this.queue.shift();
            this.forget(item);
            continue;
          }
          item.body = fromBase64(saved);
        }
        let status = 0;
        try {
          status = (await this.options.fetch(this.options.url, { method: 'POST', headers: this.options.headers, body: item.body as unknown as BodyInit })).status;
        } catch {
          status = 0;
        }
        if (status === 403) {
          this.refused = true;
          this.clear();
          this.options.onRefused();
          break;
        }
        // Accepted, or a batch the server will never take (malformed, too large): either way it is done.
        if ((status >= 200 && status < 300) || status === 400 || status === 413) {
          if (this.queue[0] === item) this.queue.shift();
          this.forget(item);
          attempts = 0;
          continue;
        }
        // Offline, a busy server or a rate limit: the batch waits and is tried again, at longer intervals.
        attempts++;
        const wait = Math.min(this.retryBaseMs * 2 ** Math.min(attempts - 1, 5), 60_000);
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            this.retryNow = null;
            resolve();
          };
          const timer = setTimeout(done, wait);
          // The app coming back to the front is a good moment to try again (see `retry`).
          this.retryNow = done;
        });
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Tries the waiting batch again now, without sitting out the rest of its wait. */
  retry(): void {
    this.retryNow?.();
    void this.pump();
  }
}
