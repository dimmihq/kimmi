export type FlagValue = boolean | string;

export interface KimmiOptions {
  /** Where kimmi runs, for example `https://kimmi.example.com`. */
  host: string;
  /** An API token with write access, `km_sec_...`. */
  token: string;
  /** The project's id, from its settings. */
  project: string;
  /** Send as soon as this many events wait (20). */
  flushAt?: number;
  /** Send at the latest this many ms after an event was queued (2000). */
  flushInterval?: number;
  fetch?: typeof fetch;
  /** Told about events that could not be sent. Nothing is thrown from `track`. */
  onError?: (error: unknown) => void;
}

export interface ServerEvent {
  name: string;
  /** The id the site gives to `kimmi.identify`. */
  userId?: string;
  /** From `kimmi.getAnonymousId()` in the browser. */
  anonymousId?: string;
  /** From `kimmi.getVisitId()` in the browser. */
  visitId?: string;
  props?: Record<string, unknown>;
  /** Summed in reports. A `value` or `revenue` number in `props` works too. */
  value?: number;
  timestamp?: number | Date;
  path?: string;
}

export interface Who {
  id?: string;
  traits?: Record<string, unknown>;
}

export class KimmiError extends Error {
  status: number;
  body: unknown;
}

export class Kimmi {
  constructor(options: KimmiOptions);
  track(event: ServerEvent): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
  flags(who?: Who): Promise<Record<string, FlagValue>>;
  flag(key: string, who?: Who): Promise<FlagValue>;
  uploadSourceMap(upload: { name: string; release?: string; map: string | Uint8Array }): Promise<{
    id: string;
    release: string;
    name: string;
    sizeBytes: number;
    createdAt: number;
  }>;
}

export default Kimmi;
