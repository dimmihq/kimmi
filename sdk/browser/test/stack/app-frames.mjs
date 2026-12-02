// For a recording of a native app (examples/react-native): saves the newest recording's frames as image
// files, to look at what was masked, and prints its other events.
//   node --env-file=../../.env test/stack/app-frames.mjs <out dir>     (KIMMI_URL when not localhost:8700)
import { mkdirSync, writeFileSync } from 'node:fs';
const out = process.argv[2];
const base = (process.env.KIMMI_URL ?? 'http://localhost:8700') + '/api/v1';
const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD }) });
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const get = async (p) => (await fetch(base + p, { headers: { cookie } })).json();
const app = (await get('/projects')).find((p) => p.platform === 'react-native');
const [r] = (await get(`/projects/${app.id}/recordings?limit=1`)).items;
const ev = await get(`/projects/${app.id}/recordings/${r.id}/events`);
mkdirSync(out, { recursive: true });
let n = 0, bytes = 0, screen = '';
const lines = [];
for (const e of ev.events) {
  if (e.type !== 5) continue;
  const { tag, payload } = e.data;
  if (tag === 'screen') screen = payload.path;
  if (tag === 'frame') { const b = Buffer.from(payload.data, 'base64'); bytes += b.length; writeFileSync(`${out}/${String(n).padStart(3, '0')}${screen.replace(/\W+/g, '_')}.${payload.format === 'webp' ? 'webp' : 'jpg'}`, b); n++; }
  else if (tag !== 'touch') lines.push(`${tag} ${JSON.stringify(payload).slice(0, 170)}`);
}
console.log(r.id, 'pages', r.pages, 'clicks', r.clicks, 'errors', r.errors, 'dur', r.durationMs, 'stored bytes', r.sizeBytes, 'visitor', r.visitor?.email);
console.log('frames', n, 'jpeg bytes', bytes, 'avg', Math.round(bytes / n));
console.log(lines.join('\n'));
