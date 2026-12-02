import { type ReactNode, useEffect, useSyncExternalStore } from 'react';
import { View, type GestureResponderEvent, type ViewProps } from 'react-native';
import * as kimmi from './client';
import type { InitOptions } from './core';
import type { Traits } from './shared/types';

/** Who is using the app: what `kimmi.identify` takes. */
export interface KimmiUser {
  id: string;
  traits?: Traits;
}

export interface KimmiProviderProps {
  /** What `kimmi.init` takes, under the same names: `key`, `host`, `release`, `scrub`, `scale`, `quality`. */
  options: InitOptions;
  /** The signed-in user. Identified once known and again when it changes. */
  user?: KimmiUser | null;
  /** Start nothing, as in tests. */
  disabled?: boolean;
  children?: ReactNode;
}

const report = (phase: 'start' | 'move' | 'end') => (event: GestureResponderEvent) => {
  const touch = event.nativeEvent;
  kimmi.touch(touch.pageX, touch.pageY, phase);
};
const onStart = report('start');
const onMove = report('move');
const onEnd = report('end');

/**
 * Starts kimmi for the app beneath it and reports the touches on it. Render it once, around the app:
 *
 *   <KimmiProvider options={{ key: 'km_pub_...', host: 'https://kimmi.example.com' }}>
 *
 * kimmi starts once however often this renders, and does not stop when it unmounts. The view it adds
 * fills its parent and takes no touch away from the app: it only watches them go by.
 */
export function KimmiProvider({ options, user, disabled = false, children }: KimmiProviderProps) {
  if (!disabled) kimmi.init(options);

  const id = user?.id;
  const traits = user?.traits ? JSON.stringify(user.traits) : '';
  useEffect(() => {
    if (disabled || !id) return;
    kimmi.identify(id, traits ? (JSON.parse(traits) as Traits) : undefined);
  }, [disabled, id, traits]);

  return (
    <View style={{ flex: 1 }} onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd} onTouchCancel={onEnd}>
      {children}
    </View>
  );
}

/**
 * Everything inside is painted over in the recording, on the device, before a frame is encoded:
 * `<Mask><Text>{balance}</Text></Mask>`. It lays out as a plain view.
 */
export function Mask(props: ViewProps) {
  return <View {...props} nativeID="kimmi-mask" collapsable={false} />;
}

/**
 * Shows text and images inside it again where the project masks all of them. Text inputs stay masked.
 */
export function Unmask(props: ViewProps) {
  return <View {...props} nativeID="kimmi-unmask" collapsable={false} />;
}

/** What `useKimmi()` gives a component. Every call is safe before kimmi has started. */
export interface KimmiHandle {
  identify(id: string, traits?: Traits): void;
  track(name: string, props?: Record<string, unknown>): void;
  screen(name: string, path?: string): void;
  start(): void;
  stop(): void;
  optIn(): void;
  optOut(): void;
  getSessionId(): string | null;
  getSessionUrl(): string | null;
}

const handle: KimmiHandle = {
  identify: kimmi.identify,
  track: kimmi.track,
  screen: kimmi.screen,
  start: kimmi.start,
  stop: kimmi.stop,
  optIn: kimmi.optIn,
  optOut: kimmi.optOut,
  getSessionId: kimmi.getSessionId,
  getSessionUrl: kimmi.getSessionUrl,
};

/** kimmi's calls for a component. The same object on every render. */
export function useKimmi(): KimmiHandle {
  return handle;
}

const none = () => null;

/** The id of the session being recorded, or null. */
export function useSessionId(): string | null {
  return useSyncExternalStore(kimmi.onSessionChange, kimmi.getSessionId, none);
}

/** Where the session being recorded opens in the dashboard, or null. */
export function useSessionUrl(): string | null {
  return useSyncExternalStore(kimmi.onSessionChange, kimmi.getSessionUrl, none);
}

/** Identifies the user once `id` is known, and again when it or the traits change. */
export function useIdentify(id: string | null | undefined, traits?: Traits): void {
  const serialized = traits ? JSON.stringify(traits) : '';
  useEffect(() => {
    if (!id) return;
    kimmi.identify(id, serialized ? (JSON.parse(serialized) as Traits) : undefined);
  }, [id, serialized]);
}

/**
 * Screen names from React Navigation: spread it on the container.
 *
 *   const navigation = useNavigationContainerRef();
 *   <NavigationContainer ref={navigation} {...navigationTracker(navigation)}>
 */
export function navigationTracker(ref: { getCurrentRoute(): { name: string } | undefined }) {
  const report = () => {
    const route = ref.getCurrentRoute();
    if (route?.name) kimmi.screen(route.name);
  };
  return { onReady: report, onStateChange: report };
}
