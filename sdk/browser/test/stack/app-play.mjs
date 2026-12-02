// For a recording of a native app: opens it in the dashboard through its /r/ link, seeks, plays, and saves
// what the player shows as test-results/app-player.png.
//   node --env-file=../../.env test/stack/app-play.mjs <recording id> [seconds in]
import { chromium, request } from '@playwright/test';
const KIMMI = process.env.KIMMI_URL ?? 'http://localhost:8700';
const id = process.argv[2];
const api = await request.newContext({ baseURL: KIMMI });
await api.post('/api/v1/auth/login', { data: { email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD } });
const browser = await chromium.launch();
const context = await browser.newContext({ storageState: await api.storageState(), viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(KIMMI + '/r/' + id);
await page.waitForURL(/\/projects\/.+\/recordings\//);
const frame = page.frameLocator('.replayer-wrapper iframe');
await frame.locator('img').waitFor({ state: 'attached', timeout: 20000 });
const first = await frame.locator('img').getAttribute('src');
await page.screenshot({ path: 'test-results/app-player-start.png' });
// Seek into the checkout and play for a while.
await page.goto(page.url() + '?t=' + (process.argv[3] ?? 20));
await frame.locator('img').waitFor({ state: 'attached', timeout: 20000 });
await page.waitForTimeout(2500);
await page.mouse.click(645, 470);
await page.waitForTimeout(6000);
const later = await frame.locator('img').getAttribute('src');
const size = await frame.locator('img').evaluate((img) => ({ w: img.naturalWidth, h: img.naturalHeight, cw: img.clientWidth, ch: img.clientHeight }));
await page.screenshot({ path: 'test-results/app-player.png' });
const activity = await page.locator('body').innerText();
console.log(JSON.stringify({ url: page.url().replace(KIMMI, ''), firstIsImage: first?.startsWith('data:image/jpeg;base64,'), changedWhilePlaying: first !== later, size, errors,
  shows: ['/checkout', '/account', 'Tapped', 'add_to_cart', 'Gift card balance service', 'App'].filter((t) => activity.includes(t)) }));
await browser.close();
