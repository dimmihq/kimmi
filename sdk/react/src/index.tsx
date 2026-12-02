import kimmi, { type FeedbackOptions, type InitOptions, type KimmiApi, type Traits } from '@dimmi/kimmi-browser';
import { type ReactNode, useEffect, useSyncExternalStore } from 'react';

/** Who is using the app: what `kimmi.identify` takes. */
export interface KimmiUser {
  id: string;
  traits?: Traits;
}

export interface KimmiProviderProps {
  /** What `kimmi.init` takes, under the same names: `key`, `host`, `release`, `scrub`. */
  options: InitOptions;
  /** The signed-in user. Identified once known and again when it changes; leave out for anonymous visitors. */
  user?: KimmiUser | null;
  /** Start nothing, as in tests or a preview build. Turning it off later starts kimmi. */
  disabled?: boolean;
  children?: ReactNode;
}

/**
 * Starts kimmi for the app beneath it. Render it once, near the root:
 *
 *   <KimmiProvider options={{ key: 'km_pub_...', host: 'https://kimmi.example.com' }}>
 *
 * The options are an object because React keeps `key` for itself. The provider renders its children
 * and nothing else, never starts on the server, and is safe under Strict Mode and when rendered more
 * than once: kimmi starts one time per page.
 */
export function KimmiProvider({ options, user, disabled = false, children }: KimmiProviderProps) {
  const { key, host, release, scrub } = options;
  // Started while rendering, not in an effect: children's effects run before their parent's, so a
  // request a child makes as it mounts would be missed. A second call does nothing, which makes this
  // safe to repeat (Strict Mode, a re-render, a second provider). `scrub` is read at the first start.
  // Nothing is stopped on unmount: the recording belongs to the page, not to this component.
  if (typeof window !== 'undefined' && !disabled && key && host) {
    kimmi.init({ key, host, ...(release ? { release } : {}), ...(scrub ? { scrub } : {}) });
  }

  const id = user?.id;
  const traits = user?.traits ? JSON.stringify(user.traits) : '';
  useEffect(() => {
    if (disabled || !id) return;
    kimmi.identify(id, traits ? (JSON.parse(traits) as Traits) : undefined);
  }, [disabled, id, traits]);

  return <>{children}</>;
}

/** What `useKimmi()` gives a component. Every call is safe on the server and before kimmi has started. */
export interface KimmiHandle {
  identify(id: string, traits?: Traits): void;
  track(name: string, props?: Record<string, unknown>): void;
  /** Records again after `stop()`. */
  start(): void;
  /** Stops recording on this page after sending what is buffered. */
  stop(): void;
  optIn(): void;
  optOut(): void;
  feedback(text: string, options?: FeedbackOptions): void;
  showFeedback(): void;
  getSessionId(): string | null;
  getSessionUrl(): string | null;
}

const handle: KimmiHandle = {
  identify: kimmi.identify,
  track: kimmi.track,
  start: kimmi.start,
  stop: kimmi.stop,
  optIn: kimmi.optIn,
  optOut: kimmi.optOut,
  feedback: kimmi.feedback,
  showFeedback: kimmi.showFeedback,
  getSessionId: kimmi.getSessionId,
  getSessionUrl: kimmi.getSessionUrl,
};

/**
 * kimmi's calls for a component: `const { track, identify } = useKimmi()`. The same object on every
 * render, so it is safe in dependency lists.
 */
export function useKimmi(): KimmiHandle {
  return handle;
}

const noSession = () => null;

/** The id of the session being recorded, or null: before kimmi starts, after `stop()`, and on the server. */
export function useSessionId(): string | null {
  return useSyncExternalStore(kimmi.onSessionChange, kimmi.getSessionId, noSession);
}

/** Where the session being recorded opens in the dashboard, or null. Put it on a support ticket or an error report. */
export function useSessionUrl(): string | null {
  return useSyncExternalStore(kimmi.onSessionChange, kimmi.getSessionUrl, noSession);
}

/** Identifies the user once `id` is known, and again when it or the traits change. */
export function useIdentify(id: string | null | undefined, traits?: Traits): void {
  const serialized = traits ? JSON.stringify(traits) : '';
  useEffect(() => {
    if (!id) return;
    kimmi.identify(id, serialized ? (JSON.parse(serialized) as Traits) : undefined);
  }, [id, serialized]);
}

export type { FeedbackOptions, InitOptions, KimmiApi, Traits };
