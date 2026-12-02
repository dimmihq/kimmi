import { gzipSync, strToU8 } from 'fflate';
import { normalizeConfig } from './shared/config';
import { scrubPayload, scrubProps, type ScrubOptions } from './shared/scrub';
import type { CustomEventPayloads, Identity, RemoteConfig, Traits } from './shared/types';
import { Transport, type QueueStore } from './transport';

/**
 * The recorder, with the device behind `Host`: this file knows the protocol (docs/contract.md,
 * "Recordings of a native app") and nothing about React Native, so it runs in a plain test.
 */

export interface InitOptions {
  /** Project public key, `km_pub_...`. */
  key: string;
  /** Base URL of the kimmi server, for example `https://kimmi.example.com`. */
  host: string;
  /** Release or version of the app, shown on recordings. Defaults to the app's own version. */
  release?: string;
  /** Your own scrubbing, run after the built-in rules on console, network and error text. It must not throw. */
  scrub?: (text: string) => string;
  /** How large a frame is next to the screen in points, 0.1 to 1 (1). Smaller frames cost less to store. */
  scale?: number;
  /** Image quality of a frame, 0.1 to 1 (0.3). */
  quality?: number;
}

export interface Frame {
  /** The image, base64. */
  data: string;
  /** The window, in points. */
  w: number;
  h: number;
  format: 'jpeg' | 'webp';
}

export interface CaptureOptions {
  scale: number;
  quality: number;
  maskAllText: boolean;
  maskAllInputs: boolean;
  blockMedia: boolean;
  /** Send the frame even when the screen has not changed: the first of a session. */
  force: boolean;
}

export interface DeviceInfo {
  platform: 'ios' | 'android';
  model: string;
  osVersion: string;
  tablet: boolean;
  appName: string;
  appVersion: string;
  bundleId: string;
  language: string;
  timezone: string;
  /** The window, in points. */
  width: number;
  height: number;
}

/** What the recorder needs from the device. */
export interface Host {
  info(): Promise<DeviceInfo>;
  /**
   * The screen, masked. `'unchanged'` when it is the frame sent last; `null` when no frame may be sent:
   * masking failed, a transition is under way, or the masked views moved while it was taken.
   */
  capture(options: CaptureOptions): Promise<Frame | 'unchanged' | null>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string | null): Promise<void>;
  /** `count` bytes from the device's secure random source: session and visitor ids are made of them. */
  random(count: number): Promise<Uint8Array>;
  /** Where batches wait while the server cannot be reached; null keeps them in memory only. */
  queue: QueueStore | null;
  fetch: typeof fetch;
}

export const SDK_VERSION = '0.1.0';
const KEYS = { anonymous: 'kimmi.anonymousId', identity: 'kimmi.identity', consent: 'kimmi.consent', session: 'kimmi.session' };
const TICK_MS = 1000;
/** Batches go out this often, and when the app leaves the foreground. */
const FLUSH_TICKS = 5;
/** After this many unchanged frames in a row the screen is looked at less often, down to every 8 s. */
const BACKOFF_AFTER = 3;
const MAX_SKIP = 8;
const TAP_PX = 12;
const TAP_MS = 600;
/** A frame is base64 in JSON: a batch is cut before it nears the server's 5 MiB limit. */
const MAX_BATCH_CHARS = 3_000_000;
/** Random bytes asked from the device at a time: enough for a hundred ids. */
const POOL_BYTES = 1024;

interface Session {
  id: string;
  seq: number;
  startedAt: number;
  lastActivity: number;
}

interface Recorded {
  type: number;
  timestamp: number;
  data: unknown;
}

/** A UUID version 7: the time, then ten of `random`'s bytes, which must come from the device's secure source. */
export function uuidv7(now: number, random: Uint8Array): string {
  const bytes = new Uint8Array(16);
  bytes.set(random.subarray(0, 10), 6);
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** `text` without the slashes at its end. A loop, not a pattern: a pattern can be made to crawl by a long run of slashes. */
export function trimSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 47) end--;
  return text.slice(0, end);
}

/** Whether a session falls inside the project's sample: the same answer every time for one id. */
export function sampled(id: string, rate: number): boolean {
  if (rate >= 100) return true;
  if (rate <= 0) return false;
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % 100 < rate;
}

/** `[uint32 BE metadata length][metadata JSON][gzip of the events JSON array]`, as the browser SDK sends. */
export function envelope(meta: unknown, json: string): Uint8Array {
  const head = strToU8(JSON.stringify(meta));
  const body = gzipSync(strToU8(json));
  const out = new Uint8Array(4 + head.length + body.length);
  new DataView(out.buffer).setUint32(0, head.length, false);
  out.set(head, 4);
  out.set(body, 4 + head.length);
  return out;
}

export class Kimmi {
  private options: InitOptions | null = null;
  private config: RemoteConfig | null = null;
  private device: DeviceInfo | null = null;
  private transport: Transport | null = null;
  private session: Session | null = null;
  private anonymousId = '';
  private identity: Identity | undefined;
  private consent: string | null = null;
  private running = false;
  private halted = false;
  private active = true;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticks = 0;
  private capturing = false;
  private unchanged = 0;
  private skip = 0;
  private force = true;
  private events: Recorded[] = [];
  private chars = 0;
  private screenName = '';
  private screenPath = '/';
  private paths = new Set<string>();
  private counts = { clicks: 0, errors: 0, pageviews: 0 };
  private activeFrom = 0;
  private activeMs = 0;
  private down: { x: number; y: number; t: number } | null = null;
  private lastMove = 0;
  private hits: Array<Record<string, unknown>> = [];
  private early: Array<() => void> | null = [];
  private listeners = new Set<(sessionId: string | null) => void>();
  private announced: string | null = null;
  /** Random bytes waiting to become ids, asked from the device ahead of time so an id can be made at once. */
  private pool: Uint8Array = new Uint8Array(0);
  private drawn = 0;
  private filling = false;

  constructor(private readonly host: Host) {}

  /** Starts recording for the project behind `key`. Calling it again does nothing. */
  init(options: InitOptions): void {
    if (this.options || !options?.key || !options.host) return;
    this.options = { ...options, host: trimSlashes(options.host) };
    void this.boot().catch(() => {
      this.early = null;
    });
  }

  private async boot(): Promise<void> {
    const options = this.options!;
    const [pool, device, anonymous, identity, consent, session] = await Promise.all([
      this.host.random(POOL_BYTES),
      this.host.info(),
      this.host.getItem(KEYS.anonymous),
      this.host.getItem(KEYS.identity),
      this.host.getItem(KEYS.consent),
      this.host.getItem(KEYS.session),
    ]);
    this.pool = pool;
    this.device = device;
    this.anonymousId = anonymous ?? this.id(Date.now()) ?? '';
    if (!this.anonymousId) throw new Error('no random source');
    if (!anonymous) void this.host.setItem(KEYS.anonymous, this.anonymousId);
    this.identity ??= parse<Identity>(identity) ?? undefined;
    this.consent = consent;
    this.session = parse<Session>(session);

    this.transport = new Transport({
      url: `${options.host}/i/v1/batch?key=${encodeURIComponent(options.key)}`,
      headers: { 'User-Agent': this.userAgent(), 'Content-Type': 'application/octet-stream' },
      fetch: this.host.fetch,
      store: this.host.queue,
      onRefused: () => this.halt(),
    });
    // What an earlier run could not send goes out first.
    await this.transport.restore();

    this.config = await this.fetchConfig();
    const early = this.early ?? [];
    this.early = null;
    this.begin();
    for (const call of early) call();
  }

  /** A new id from the pool, or null when the pool is empty. The pool is topped up as it empties. */
  private id(now: number): string | null {
    const left = this.pool.length - this.drawn;
    if (left < POOL_BYTES / 4 && !this.filling) {
      this.filling = true;
      void this.host
        .random(POOL_BYTES)
        .then((bytes) => {
          this.pool = bytes;
          this.drawn = 0;
        })
        .catch(() => undefined)
        .finally(() => {
          this.filling = false;
        });
    }
    if (left < 10) return null;
    const id = uuidv7(now, this.pool.subarray(this.drawn, this.drawn + 10));
    this.drawn += 10;
    return id;
  }

  /** The project's settings. Without a network at launch it is asked again, at longer intervals. */
  private async fetchConfig(): Promise<RemoteConfig> {
    const { host, key } = this.options!;
    for (let wait = 2000; ; wait = Math.min(wait * 2, 60_000)) {
      try {
        const response = await this.host.fetch(`${host}/i/v1/config?key=${encodeURIComponent(key)}`, {
          headers: { 'User-Agent': this.userAgent() },
        });
        if (response.ok) return normalizeConfig(await response.json());
        // An answer that is not a yes (an unknown key, a refused app): nothing is recorded.
        if (response.status < 500 && response.status !== 429) return normalizeConfig({ recording: false });
      } catch {
        // offline: wait and ask again
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  private userAgent(): string {
    const d = this.device;
    if (!d) return `kimmi-react-native/${SDK_VERSION}`;
    const clean = (text: string) => text.replace(/[^\w.,\- ]/g, '').trim() || 'unknown';
    const system =
      d.platform === 'ios'
        ? `${d.tablet ? 'iPad' : 'iPhone'}; iOS ${clean(d.osVersion)}; ${clean(d.model)}`
        : `Android ${clean(d.osVersion)}; ${d.tablet ? 'Tablet' : 'Mobile'}; ${clean(d.model)}`;
    return `kimmi-react-native/${SDK_VERSION} (${system}) ${clean(d.appName).replace(/ /g, '')}/${clean(d.appVersion)}`;
  }

  private scrubbing(): ScrubOptions {
    const privacy = this.config?.privacy;
    return { emails: privacy?.scrubEmails ?? true, phones: privacy?.scrubPhones ?? true, custom: this.options?.scrub };
  }

  private url(path = this.screenPath): string {
    return `app://${this.device?.bundleId || 'app'}${path}`;
  }

  /** Records again after `stop()`, under the same rules as the first start. Before `init` it does nothing. */
  start(): void {
    if (!this.config) return;
    this.begin();
  }

  private begin(): void {
    const config = this.config;
    if (!config?.recording || this.running || this.halted || !this.device) return;
    if (this.consent === 'denied') return;
    if (config.privacy.requireConsent && this.consent !== 'granted') return;

    const now = Date.now();
    const limits = config.capture;
    const stored = this.session;
    const expired = !stored || now - stored.lastActivity > limits.idleTimeoutMs || now - stored.startedAt >= limits.maxLengthMs;
    if (expired) {
      const id = this.id(now);
      // No random bytes at hand: nothing starts now, and the next call finds the pool filled again.
      if (!id) return;
      this.session = { id, seq: 0, startedAt: now, lastActivity: now };
    }
    if (!sampled(this.session!.id, config.sampleRate)) return;

    this.running = true;
    this.open(now);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.announce();
  }

  /** The head of a session, or of what follows a stop: the window's size, then the screen it is on. */
  private open(now: number): void {
    const device = this.device!;
    this.force = true;
    this.unchanged = 0;
    this.skip = 0;
    this.activeFrom = this.active ? now : 0;
    this.push({ type: 4, timestamp: now, data: { href: this.url(), width: device.width, height: device.height } });
    if (this.screenName) this.custom('screen', { name: this.screenName, path: this.screenPath }, now);
    void this.frame();
  }

  /** Stops recording after sending what is buffered. */
  stop(): void {
    this.shutdown(true);
  }

  /** Records consent, remembered on the device: recording starts if the project requires consent. */
  optIn(): void {
    this.consent = 'granted';
    void this.host.setItem(KEYS.consent, 'granted');
    this.begin();
  }

  /** Withdraws consent: stops recording and drops anything not yet sent. Remembered on the device. */
  optOut(): void {
    this.consent = 'denied';
    void this.host.setItem(KEYS.consent, 'denied');
    this.shutdown(false);
  }

  private halt(): void {
    this.halted = true;
    this.shutdown(false);
  }

  private shutdown(send: boolean): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.running && send) this.flush(true);
    else {
      this.events = [];
      this.chars = 0;
      if (!send) this.transport?.clear();
    }
    this.running = false;
    this.announce();
  }

  /** Attaches a user to this visitor and every later session. */
  identify(id: string, traits: Traits = {}): void {
    if (!id) return;
    const { email, name, ...rest } = traits;
    this.identity = {
      id,
      ...(typeof email === 'string' ? { email } : {}),
      ...(typeof name === 'string' ? { name } : {}),
      traits: rest,
    };
    void this.host.setItem(KEYS.identity, JSON.stringify(this.identity));
    this.whenReady(() => this.custom('identify', { id, ...(this.identity!.email ? { email: this.identity!.email } : {}), ...(this.identity!.name ? { name: this.identity!.name } : {}) }));
  }

  /** Sends a custom event. Props named like a secret are redacted, and props over 1 KB are dropped. */
  track(name: string, props?: Record<string, unknown>): void {
    if (!name) return;
    const at = Date.now();
    this.whenReady(() => {
      const clean = scrubProps(props, this.scrubbing()) ?? {};
      this.custom('track', { name, props: clean }, at);
      const value = typeof clean.value === 'number' ? clean.value : typeof clean.revenue === 'number' ? clean.revenue : undefined;
      this.hit({ t: at, k: 'track', p: this.screenPath, n: name, ...(value === undefined ? {} : { v: value }), ...(Object.keys(clean).length ? { d: clean } : {}) });
    });
  }

  /** Says which screen the app is on. The navigation helpers call it; call it yourself for anything else. */
  screen(name: string, path?: string): void {
    if (!name && !path) return;
    const next = path || `/${name}`;
    if (next === this.screenPath && name === this.screenName) return;
    this.screenName = name || next;
    this.screenPath = next;
    const at = Date.now();
    if (this.early) {
      // Before the settings are in: the session opens on this screen by itself (see `open`); only its hit waits.
      this.early.push(() => this.hit({ t: at, k: 'page', p: next, l: this.screenName }));
      return;
    }
    this.whenReady(() => {
      this.custom('screen', { name: this.screenName, path: next }, at);
      this.hit({ t: at, k: 'page', p: next, l: this.screenName });
      // A new screen is worth a frame of its own, without waiting for the next tick.
      this.wake();
    });
  }

  /** A touch on the app, in points. `KimmiProvider` reports them. */
  touch(x: number, y: number, phase: 'start' | 'move' | 'end'): void {
    if (!this.running) return;
    const at = Date.now();
    if (phase === 'move') {
      if (at - this.lastMove < 100) return;
      this.lastMove = at;
    }
    this.custom('touch', { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, phase }, at);
    if (this.session) this.session.lastActivity = at;
    if (phase === 'start') this.down = { x, y, t: at };
    else if (phase === 'end') {
      if (this.down && at - this.down.t <= TAP_MS && Math.hypot(x - this.down.x, y - this.down.y) <= TAP_PX) this.counts.clicks++;
      this.down = null;
    }
    this.wake();
  }

  /** The app went to the background or came back. */
  appState(state: 'active' | 'background' | 'inactive'): void {
    const at = Date.now();
    const was = this.active;
    this.active = state === 'active';
    if (!this.running) {
      // Coming back after a long time away may start a session that could not start before.
      if (this.active && !was) {
        this.transport?.retry();
        this.begin();
      }
      return;
    }
    if (was && !this.active) {
      if (this.activeFrom) this.activeMs += at - this.activeFrom;
      this.activeFrom = 0;
      this.custom('app-state', { state }, at);
      this.flush(true);
      return;
    }
    if (!was && this.active) {
      this.transport?.retry();
      const limits = this.config!.capture;
      const session = this.session!;
      if (at - session.lastActivity > limits.idleTimeoutMs || at - session.startedAt >= limits.maxLengthMs) {
        this.rotate(at);
        return;
      }
      this.activeFrom = at;
      this.custom('app-state', { state }, at);
      this.wake();
    }
  }

  /** A line the app wrote to the console. */
  console(level: CustomEventPayloads['console']['level'], text: string): void {
    if (!this.running || !this.config?.capture.console) return;
    this.custom('console', scrubPayload('console', { level, text: text.slice(0, 2000), source: '' }, this.scrubbing()));
  }

  /** A request the app made. */
  network(request: CustomEventPayloads['network']): void {
    if (!this.running || !this.config?.capture.network) return;
    if (this.options && request.url.startsWith(this.options.host)) return;
    this.custom('network', scrubPayload('network', request, this.scrubbing()));
  }

  /** An error nothing caught. */
  error(message: string, stack = ''): void {
    if (!this.running) return;
    this.counts.errors++;
    this.custom('error', scrubPayload('error', { message: message.slice(0, 1000), source: '', stack: stack.slice(0, 4000) }, this.scrubbing()));
    this.flush(false);
  }

  /** The id of the session being recorded, or null when nothing is recorded. */
  getSessionId(): string | null {
    return this.running && this.session ? this.session.id : null;
  }

  /** Where the session being recorded opens in the dashboard, or null when nothing is recorded. */
  getSessionUrl(): string | null {
    const id = this.getSessionId();
    return id && this.options ? `${this.options.host}/r/${id}` : null;
  }

  /** Calls `listener` whenever the recorded session starts, ends or is replaced. Returns how to stop listening. */
  onSessionChange(listener: (sessionId: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What the device took to mask a frame, for `capture`. */
  private captureOptions(): CaptureOptions {
    const privacy = this.config!.privacy;
    const clamp = (value: number | undefined, fallback: number) => Math.min(1, Math.max(0.1, typeof value === 'number' ? value : fallback));
    return {
      scale: clamp(this.options?.scale, 1),
      quality: clamp(this.options?.quality, 0.3),
      maskAllText: privacy.maskAllText,
      maskAllInputs: privacy.maskAllInputs,
      blockMedia: privacy.blockMedia,
      force: this.force,
    };
  }

  private announce(): void {
    const id = this.getSessionId();
    if (id === this.announced) return;
    this.announced = id;
    for (const listener of [...this.listeners]) {
      try {
        listener(id);
      } catch {
        // a listener's own failure is not the recorder's
      }
    }
  }

  /** Runs now, or once the project's settings are in: an identify or a screen named at launch is not lost. */
  private whenReady(call: () => void): void {
    if (this.early) {
      if (this.early.length < 200) this.early.push(call);
      return;
    }
    call();
  }

  private custom(tag: string, payload: unknown, at = Date.now()): void {
    if (!this.running) return;
    if (tag === 'screen') {
      this.counts.pageviews++;
      this.paths.add((payload as { path: string }).path);
    }
    this.push({ type: 5, timestamp: at, data: { tag, payload } });
  }

  private push(event: Recorded): void {
    this.events.push(event);
    // Only a frame is large enough to matter.
    const frame = (event.data as { payload?: { data?: string } }).payload?.data;
    this.chars += typeof frame === 'string' ? frame.length + 200 : 300;
    if (this.chars > MAX_BATCH_CHARS) this.flush(false);
  }

  /** Looks at the screen soon instead of at the next tick: something just happened on it. */
  private wake(): void {
    this.unchanged = 0;
    this.skip = 0;
  }

  private tick(): void {
    if (!this.running) return;
    this.ticks++;
    const now = Date.now();
    const session = this.session!;
    if (now - session.startedAt >= this.config!.capture.maxLengthMs) this.rotate(now);
    else if (this.active) {
      if (this.skip > 0) this.skip--;
      else void this.frame();
    }
    if (this.ticks % FLUSH_TICKS === 0) this.flush(false);
  }

  private async frame(): Promise<void> {
    if (this.capturing || !this.running || !this.active) return;
    this.capturing = true;
    const session = this.session;
    try {
      const frame = await this.host.capture(this.captureOptions());
      // The session it was taken for may have ended while the screen was read.
      if (!this.running || this.session !== session) return;
      if (frame === null) return;
      if (frame === 'unchanged') {
        this.unchanged++;
        if (this.unchanged >= BACKOFF_AFTER) this.skip = Math.min(MAX_SKIP - 1, 2 ** (this.unchanged - BACKOFF_AFTER + 1) - 1);
        return;
      }
      this.unchanged = 0;
      this.force = false;
      this.custom('frame', frame);
    } catch {
      // A frame that could not be taken is a frame not sent.
    } finally {
      this.capturing = false;
    }
  }

  /** Ends the current session and starts a new one. */
  private rotate(at: number): void {
    this.flush(true);
    const id = this.id(at);
    if (!id) {
      this.shutdown(false);
      return;
    }
    this.session = { id, seq: 0, startedAt: at, lastActivity: at };
    if (!sampled(this.session.id, this.config!.sampleRate)) {
      this.shutdown(false);
      return;
    }
    this.open(at);
    this.announce();
  }

  private flush(now: boolean): void {
    const session = this.session;
    const config = this.config;
    const transport = this.transport;
    if (!session || !config || !transport || !this.device) return;
    this.sendHits();
    if (!this.events.length) return;
    if (Date.now() - session.startedAt < config.capture.minDurationMs) return;

    const events = this.events;
    this.events = [];
    this.chars = 0;
    const at = Date.now();
    if (this.activeFrom) {
      this.activeMs += at - this.activeFrom;
      this.activeFrom = at;
    }
    const device = this.device;
    const meta = {
      v: 1,
      platform: device.platform,
      sessionId: session.id,
      windowId: session.id,
      seq: session.seq,
      anonymousId: this.anonymousId,
      ...(this.identity ? { identity: this.identity } : {}),
      startedAt: session.startedAt,
      firstTs: events[0]!.timestamp,
      lastTs: events[events.length - 1]!.timestamp,
      url: this.url(),
      path: this.screenPath,
      referrer: '',
      viewport: { w: device.width, h: device.height },
      language: device.language,
      timezone: device.timezone,
      release: this.options!.release ?? device.appVersion,
      counts: {
        events: events.length,
        clicks: this.counts.clicks,
        keypresses: 0,
        rageClicks: 0,
        deadClicks: 0,
        errors: this.counts.errors,
        pageviews: this.counts.pageviews,
        activeMs: Math.round(this.activeMs),
      },
      paths: [...this.paths],
    };
    this.counts = { clicks: 0, errors: 0, pageviews: 0 };
    this.paths = new Set();
    this.activeMs = 0;
    const name = `${session.id}.${String(session.seq).padStart(6, '0')}`;
    session.seq++;
    session.lastActivity = Math.max(session.lastActivity, meta.lastTs);
    void this.host.setItem(KEYS.session, JSON.stringify(session));
    try {
      transport.enqueue(name, envelope(meta, JSON.stringify(events)), now);
    } catch {
      // a batch that cannot be encoded is dropped; the next one stands on its own
    }
  }

  private hit(event: Record<string, unknown>): void {
    if (!this.config?.analytics?.enabled || this.consent === 'denied') return;
    this.hits.push(event);
    if (this.hits.length >= 100) this.sendHits();
  }

  /** Analytics travel apart from the recording, as small JSON (`POST /i/v1/hit`). */
  private sendHits(): void {
    const device = this.device;
    const session = this.session;
    if (!this.hits.length || !device || !session || !this.options) return;
    const events = this.hits.splice(0, 200);
    const body = JSON.stringify({
      v: 1,
      visitId: session.id,
      anonymousId: this.anonymousId,
      startedAt: session.startedAt,
      url: this.url(),
      landing: this.url('/'),
      referrer: '',
      viewport: { w: device.width, h: device.height },
      language: device.language,
      timezone: device.timezone,
      release: this.options.release ?? device.appVersion,
      events,
    });
    void this.host
      .fetch(`${this.options.host}/i/v1/hit?key=${encodeURIComponent(this.options.key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'User-Agent': this.userAgent() },
        body,
      })
      .catch(() => undefined);
  }
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as T;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
