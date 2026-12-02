import { expect, request, test, type APIRequestContext } from '@playwright/test';
import { KEY, KIMMI, NEXT_KEY, NEXT_PORT, SHOP_PORT } from './playwright.config';

// @dimmi/kimmi-react in the two examples against a running kimmi: the provider starts one recording under
// Strict Mode and the App Router, the hooks follow the session, and the link they hand out opens the
// recording in the dashboard.

const SHOP = `http://localhost:${SHOP_PORT}`;
const SITE = `http://localhost:${NEXT_PORT}`;
const run = Date.now().toString(36);

interface Recording {
  id: string;
  pages: number;
  visitor: { externalId?: string; email?: string; name?: string } | null;
}

let api: APIRequestContext;
const projects: Record<string, string> = {};

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: KIMMI });
  const login = await api.post('/api/v1/auth/login', { data: { email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD } });
  expect(login.status(), 'DEV_ACCOUNT_EMAIL and DEV_ACCOUNT_PASSWORD come from the repository .env').toBe(200);
  for (const project of (await (await api.get('/api/v1/projects')).json()) as { id: string; publicKey: string }[]) projects[project.publicKey] = project.id;
});

test.afterAll(async () => {
  await api?.dispose();
});

const recording = async (key: string, id: string) => {
  const response = await api.get(`/api/v1/projects/${projects[key]}/recordings/${id}`);
  return response.status() === 200 ? ((await response.json()) as Recording) : null;
};

test('the React example: one session under Strict Mode, paused and resumed, opened from its link', async ({ page, browser, browserName }) => {
  const email = `react-${browserName}-${run}@example.com`;
  const configs: string[] = [];
  page.on('request', (req) => req.url().includes('/i/v1/config') && configs.push(req.url()));

  await page.goto(`${SHOP}/`);
  const link = page.getByTestId('session-link');
  await expect(link, 'useSessionUrl() renders once the recording starts').toBeVisible();
  const id = (await link.getAttribute('data-session'))!;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(await link.getAttribute('href')).toBe(`${KIMMI}/r/${id}`);
  expect(configs, 'Strict Mode runs the effect twice; kimmi starts once').toHaveLength(1);

  // A session is kept once it has lasted two seconds (the project's minimum): stay that long before moving on.
  await page.waitForTimeout(2600);
  await page.getByTestId('product-oak-tray').click();
  await page.getByTestId('add-to-cart').click();

  // stop() and start() through useKimmi(): the hooks follow, and the session carries on.
  await page.goto(`${SHOP}/privacy-lab`);
  await expect(link).toHaveAttribute('data-session', id);
  await page.getByTestId('pause').click();
  await expect(page.getByTestId('session-off')).toBeVisible();
  await page.getByTestId('resume').click();
  await expect(link).toHaveAttribute('data-session', id);

  await page.goto(`${SHOP}/login`);
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill('correct horse');
  await page.getByTestId('login-submit').click();
  await page.waitForTimeout(2600);
  await page.goto('about:blank');

  await expect.poll(async () => (await recording(KEY, id))?.visitor?.email, { timeout: 20_000 }).toBe(email);
  expect((await recording(KEY, id))!.pages).toBeGreaterThanOrEqual(3);

  // The link, opened by a signed-in member: it finds the project and the player plays.
  const context = await browser.newContext({ storageState: await api.storageState() });
  const dashboard = await context.newPage();
  await dashboard.goto(`${KIMMI}/r/${id}`);
  await expect(dashboard).toHaveURL(`${KIMMI}/projects/${projects[KEY]}/recordings/${id}`);
  await expect(dashboard.locator('.replayer-wrapper iframe')).toBeAttached({ timeout: 20_000 });
  await dashboard.goto(`${KIMMI}/r/00000000-0000-7000-8000-000000000000`);
  await expect(dashboard.getByText('Recording not found')).toBeVisible();
  await context.close();
});

test('the Next.js example: the provider in a server layout, navigation and identify through useKimmi', async ({ page, browserName }) => {
  const email = `next-${browserName}-${run}@example.com`;
  const configs: string[] = [];
  const batches: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/i/v1/config')) configs.push(req.url());
    if (req.url().includes('/i/v1/batch')) batches.push(req.url());
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(`${SITE}/`);
  await page.getByTestId('nav-pricing').click();
  await expect(page.getByRole('heading', { name: 'Pricing' })).toBeVisible();
  await page.getByTestId('nav-signup').click();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForTimeout(2600);
  const id = await page.evaluate(() => JSON.parse(sessionStorage.getItem('kimmi.session') ?? '{}').id as string);
  await page.goto('about:blank');

  expect(errors, 'no hydration or runtime error').toEqual([]);
  expect(configs, 'kimmi starts once across client-side navigations').toHaveLength(1);
  expect(batches.length).toBeGreaterThan(0);
  await expect.poll(async () => (await recording(NEXT_KEY, id))?.visitor?.email, { timeout: 20_000 }).toBe(email);
  expect((await recording(NEXT_KEY, id))!.pages).toBeGreaterThanOrEqual(3);
});
