// For a recording of a native app: what the newest recording gains over a stretch of time, from the server.
//   node --env-file=../../.env test/stack/app-size.mjs <seconds>
const base = (process.env.KIMMI_URL ?? 'http://localhost:8700') + '/api/v1';
const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD }) });
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const get = async (p) => (await fetch(base + p, { headers: { cookie } })).json();
const app = (await get('/projects')).find((p) => p.platform === 'react-native');
const read = async () => {
  const [r] = (await get(`/projects/${app.id}/recordings?limit=1`)).items;
  const ev = await get(`/projects/${app.id}/recordings/${r.id}/events`);
  const frames = ev.events.filter((e) => e.type === 5 && e.data.tag === 'frame');
  return { id: r.id, bytes: r.sizeBytes, lastAt: r.lastAt, frames: frames.length, image: frames.reduce((s, e) => s + Math.floor(e.data.payload.data.length * 0.75), 0) };
};
const a = await read();
await new Promise((r) => setTimeout(r, Number(process.argv[2]) * 1000));
const b = await read();
const minutes = (b.lastAt - a.lastAt) / 60000;
console.log(JSON.stringify({ session: b.id, minutes: +minutes.toFixed(2), storedBytes: b.bytes - a.bytes, frames: b.frames - a.frames, imageBytes: b.image - a.image,
  storedKBPerMinute: Math.round((b.bytes - a.bytes) / minutes / 1024), framesPerMinute: +((b.frames - a.frames) / minutes).toFixed(1), avgFrameKB: +((b.image - a.image) / (b.frames - a.frames) / 1024).toFixed(1) }));
