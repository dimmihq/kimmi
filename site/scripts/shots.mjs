// Takes the product shots the site shows, from the seeded demo (`make demo`):
//   node --env-file=../.env scripts/shots.mjs
// Each is the dashboard at 1440 by 900 in the dark theme, at twice the density, saved as WebP.
import { mkdirSync } from 'node:fs';
import { chromium, request } from '@playwright/test';
import sharp from 'sharp';

const KIMMI = process.env.KIMMI_URL ?? 'http://localhost:8700';
const OUT = new URL('../src/assets/shots/', import.meta.url).pathname;
const RICH = `km_pub_${'de30'.repeat(4)}`;

const api = await request.newContext({ baseURL: KIMMI });
const login = await api.post('/api/v1/auth/login', {
  data: { email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD },
});
if (login.status() !== 200) throw new Error(`sign-in failed: ${login.status()}`);
const projects = await (await api.get('/api/v1/projects')).json();
const project = projects.find((p) => p.publicKey === RICH).id;
const get = async (path) => (await api.get(`/api/v1/projects/${project}${path}`)).json();
// A session a real browser recorded, the largest of the ones worth watching: the seeded ones replay unstyled.
const recording = (await get('/recordings?sort=score&limit=100')).items.sort((a, b) => b.sizeBytes - a.sizeBytes)[0].id;
const fingerprint = (await get('/errors?days=30'))[0].fingerprint;

const at = (path) => `${KIMMI}/projects/${project}${path}`;
const pages = [
  ['overview', at('?days=30'), 800],
  ['player', at(`/recordings/${recording}`), 7000, true],
  ['analytics', at('/analytics?days=30'), 800],
  ['funnels', at('/funnels?days=30'), 800],
  ['heatmap', at('/heatmaps?days=30&path=%2Fproducts%2Foak-tray'), 3500],
  ['error', at(`/errors/${fingerprint}?days=30`), 800],
  ['friction', at('/friction?days=30'), 800],
  ['performance', at('/performance?days=30'), 800],
  ['privacy', at('/settings/privacy'), 800],
];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  storageState: await api.storageState(),
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
await context.addInitScript(() => localStorage.setItem('kimmi.theme', 'dark'));
const page = await context.newPage();
for (const [name, url, settle, play] of pages) {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  // The player waits for its play button, in the middle of the stage.
  if (play) await page.mouse.click(645, 470);
  await page.waitForTimeout(settle);
  await sharp(await page.screenshot()).webp({ quality: 86 }).toFile(`${OUT}${name}.webp`);
  console.log(name);
}
await browser.close();
await api.dispose();
