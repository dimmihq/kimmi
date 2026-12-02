import { Kimmi } from './client';
import type { FeedbackOptions, FlagValue, InitOptions, Traits } from './types';
import { safe } from './util';

let instance: Kimmi | null = null;

function client(): Kimmi | null {
  if (typeof window === 'undefined') return null;
  instance ??= new Kimmi();
  return instance;
}

/** Starts recording for the project behind `key`. Calling it again does nothing. */
export const init = safe((options: InitOptions): void => client()?.init(options));

/** Attaches a user to this visitor and every later session. */
export const identify = safe((id: string, traits?: Traits): void => client()?.identify(id, traits));

/** Records consent: recording starts if the project requires consent. Remembered in localStorage. */
export const optIn = safe((): void => client()?.optIn());

/** Withdraws consent: stops recording and drops anything not yet sent. Remembered in localStorage. */
export const optOut = safe((): void => client()?.optOut());

/** Stops recording on this page after sending what is buffered. */
export const stop = safe((): void => client()?.stop());

/** Sends a custom analytics event. Props named like a secret are redacted, and props over 1 KB are dropped. */
export const track = safe((name: string, props?: Record<string, unknown>): void => client()?.track(name, props));

/** Sends a visitor's feedback to the dashboard. Does nothing while analytics is off. */
export const feedback = safe((text: string, options?: FeedbackOptions): void => client()?.feedback(text, options));

/** Loads the feedback button and shows it. */
export const showFeedback = safe((): void => client()?.showFeedback());

/**
 * What a feature flag is for this visitor: `false`, `true`, or the key of the variant they are in.
 * Until the server has answered it is the last answer this browser got, or `false`.
 */
export function flag(key: string): FlagValue {
  try {
    return client()?.flag(key) ?? false;
  } catch {
    return false;
  }
}

/** Every flag of the project for this visitor. */
export function flags(): Record<string, FlagValue> {
  try {
    return client()?.flags() ?? {};
  } catch {
    return {};
  }
}

/** Calls `listener` whenever the server has answered about this visitor's flags. Returns the way to stop. */
export function onFlags(listener: (flags: Record<string, FlagValue>) => void): () => void {
  try {
    return client()?.onFlags(listener) ?? (() => undefined);
  } catch {
    return () => undefined;
  }
}

/** The id of the visit under way, for a backend to attach its own events to; null when nothing is counted. */
export function getVisitId(): string | null {
  try {
    return client()?.getVisitId() ?? null;
  } catch {
    return null;
  }
}

/** The id this browser is known by; null where none may be kept (no consent yet, or a cookieless project). */
export function getAnonymousId(): string | null {
  try {
    return client()?.getAnonymousId() ?? null;
  } catch {
    return null;
  }
}

/** Records again after `stop()`, under the same rules as the first start. Before `init` it does nothing. */
export const start = safe((): void => client()?.start());

/** The id of the session being recorded, or null when nothing is recorded. */
export function getSessionId(): string | null {
  try {
    return client()?.getSessionId() ?? null;
  } catch {
    return null;
  }
}

/** Where the session being recorded opens in the dashboard, or null when nothing is recorded. */
export function getSessionUrl(): string | null {
  try {
    return client()?.getSessionUrl() ?? null;
  } catch {
    return null;
  }
}

/**
 * Calls `listener` with the session id whenever recording starts, stops or moves to a new session.
 * Returns how to stop listening. On a server it never calls.
 */
export function onSessionChange(listener: (sessionId: string | null) => void): () => void {
  try {
    return client()?.onSessionChange(listener) ?? (() => {});
  } catch {
    return () => {};
  }
}

export interface KimmiApi {
  init(options: InitOptions): void;
  identify(id: string, traits?: Traits): void;
  optIn(): void;
  optOut(): void;
  stop(): void;
  start(): void;
  getSessionId(): string | null;
  getVisitId(): string | null;
  getAnonymousId(): string | null;
  flag(key: string): FlagValue;
  flags(): Record<string, FlagValue>;
  onFlags(listener: (flags: Record<string, FlagValue>) => void): () => void;
  getSessionUrl(): string | null;
  onSessionChange(listener: (sessionId: string | null) => void): () => void;
  track(name: string, props?: Record<string, unknown>): void;
  feedback(text: string, options?: FeedbackOptions): void;
  showFeedback(): void;
}

const kimmi: KimmiApi = {
  init,
  identify,
  optIn,
  optOut,
  stop,
  start,
  getSessionId,
  getVisitId,
  getAnonymousId,
  flag,
  flags,
  onFlags,
  getSessionUrl,
  onSessionChange,
  track,
  feedback,
  showFeedback,
};

export default kimmi;
export type {
  AnalyticsConfig,
  BatchCounts,
  BatchMeta,
  CaptureConfig,
  CustomEventPayloads,
  CustomTag,
  FeedbackConfig,
  FeedbackOptions,
  FlagValue,
  Hit,
  HitEvent,
  Identity,
  InitOptions,
  PrivacyConfig,
  RemoteConfig,
  Traits,
  UrlRule,
  UrlRuleType,
} from './types';
