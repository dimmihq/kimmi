import * as client from './client';

export { available, getSessionId, getSessionUrl, identify, init, onSessionChange, optIn, optOut, screen, start, stop, track } from './client';
export { KimmiProvider, Mask, Unmask, navigationTracker, useIdentify, useKimmi, useSessionId, useSessionUrl } from './react';
export type { KimmiHandle, KimmiProviderProps, KimmiUser } from './react';
export type { InitOptions } from './core';
export type { Traits } from './shared/types';

const kimmi = {
  init: client.init,
  identify: client.identify,
  track: client.track,
  screen: client.screen,
  start: client.start,
  stop: client.stop,
  optIn: client.optIn,
  optOut: client.optOut,
  getSessionId: client.getSessionId,
  getSessionUrl: client.getSessionUrl,
  onSessionChange: client.onSessionChange,
};

export default kimmi;
