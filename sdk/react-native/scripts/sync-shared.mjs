// The scrubbing rules and the project settings are the browser SDK's own files, copied here so an app
// is scrubbed exactly as a page is: node scripts/sync-shared.mjs. A test fails when a copy has drifted.
import { readFileSync, writeFileSync } from 'node:fs';

export const SHARED = ['scrub.ts', 'config.ts', 'types.ts'];
const from = new URL('../../browser/src/', import.meta.url);
const to = new URL('../src/shared/', import.meta.url);
export const banner = (name) => `// Copied from sdk/browser/src/${name} by scripts/sync-shared.mjs. Do not edit here.\n`;

if (process.argv[1] === new URL(import.meta.url).pathname) {
  for (const name of SHARED) writeFileSync(new URL(name, to), banner(name) + readFileSync(new URL(name, from), 'utf8'));
}
