import { expect, request, test, type APIRequestContext } from '@playwright/test';
import { KIMMI, NODE_PORT, NODE_PROJECT } from './playwright.config';

// @dimmi/kimmi-node in examples/node-express against a running kimmi: the browser SDK's linkRequests puts
// the session on the page's own requests, and what the backend tracks and the error it throws are stored
// on the visit the browser is recording.

const APP = `http://localhost:${NODE_PORT}`;

interface Row {
  time: string;
  kind: string;
  name: string;
  props: string;
  visit_id: string;
  visitor: string;
  device: string;
}

let api: APIRequestContext;
let project = '';

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: KIMMI });
  const login = await api.post('/api/v1/auth/login', { data: { email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD } });
  expect(login.status(), 'DEV_ACCOUNT_EMAIL and DEV_ACCOUNT_PASSWORD come from the repository .env').toBe(200);
  const projects = (await (await api.get('/api/v1/projects')).json()) as { id: string; name: string }[];
  project = projects.find((known) => known.name === NODE_PROJECT)!.id;
});

test.afterAll(async () => {
  await api?.dispose();
});

/** One CSV line into cells: quoted cells may hold commas and doubled quotes. */
function cells(line: string): string[] {
  const out: string[] = [];
  for (const match of line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)) {
    if (match.index === line.length && match[0] === '') break;
    out.push(match[1]!.startsWith('"') ? match[1]!.slice(1, -1).replaceAll('""', '"') : match[1]!);
  }
  return out;
}

/** The project's stored events of one visit, from the export the contract documents. */
async function events(visit: string): Promise<Row[]> {
  const csv = await (await api.get(`/api/v1/projects/${project}/export/events.csv?days=1`)).text();
  const [head, ...lines] = csv.trim().split('\n');
  const names = cells(head!);
  return lines
    .map((line) => Object.fromEntries(cells(line).map((cell, i) => [names[i]!, cell])) as unknown as Row)
    .filter((row) => row.visit_id === visit);
}

const recordingsWith = async (event: string) =>
  ((await (await api.get(`/api/v1/projects/${project}/recordings?event=${encodeURIComponent(event)}&limit=100`)).json()) as { items: { id: string }[] }).items.map((item) => item.id);

test('the Express example: a backend event and a backend error land on the session the browser records', async ({ page }) => {
  const sent: Record<string, Record<string, string>> = {};
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) void req.allHeaders().then((headers) => (sent[`${url.host}${url.pathname}`] = headers));
  });

  await page.goto(`${APP}/`);
  const session = page.getByTestId('session');
  await expect(session, 'the script tag starts a recording').toHaveAttribute('data-session', /^[0-9a-f-]{36}$/);
  const id = (await session.getAttribute('data-session'))!;
  const anonymous = await page.evaluate(() => (window as unknown as { kimmi: { getAnonymousId(): string | null } }).kimmi.getAnonymousId());
  expect(anonymous).toBeTruthy();

  // A session is kept once it has lasted two seconds, and by then the visit's first hit has been sent.
  await page.waitForTimeout(2600);

  // The backend tracks order_paid: it read the session from the request and answers with the recording's link.
  const answer = page.getByTestId('answer');
  await page.getByTestId('pay').click();
  await expect(answer).toContainText('"paid": true');
  expect(JSON.parse((await answer.textContent())!.replace(/^\d+ /, ''))).toEqual({ paid: true, visitId: id, sessionUrl: `${KIMMI}/r/${id}` });
  expect(sent[`localhost:${NODE_PORT}/api/order`]).toMatchObject({ 'x-kimmi-session': id, 'x-kimmi-visit': id, 'x-kimmi-anonymous': anonymous! });

  // A route that throws: the example's error handler sends it with captureError.
  await page.getByTestId('fail').click();
  await expect(answer).toContainText('500');
  await expect(answer).toContainText('The card processor did not answer');

  // Another origin (the same server under 127.0.0.1) says which x-kimmi headers reached it: none.
  await page.getByTestId('elsewhere').click();
  await expect(answer).toHaveText('200 {}');
  const elsewhere = sent[`127.0.0.1:${NODE_PORT}/api/headers`]!;
  expect(elsewhere, 'the browser made the cross-origin request').toBeTruthy();
  expect(Object.keys(elsewhere).filter((name) => name.startsWith('x-kimmi-'))).toEqual([]);
  // And the same route on the page's own origin gets all three.
  expect(await page.evaluate(() => fetch('/api/headers').then((response) => response.json()))).toEqual({
    'x-kimmi-session': id,
    'x-kimmi-visit': id,
    'x-kimmi-anonymous': anonymous,
  });
  // XHR carries them too.
  const xhr = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const request = new XMLHttpRequest();
        request.open('GET', '/api/headers');
        request.onload = () => resolve(request.responseText);
        request.send();
      }),
  );
  expect(JSON.parse(xhr)).toMatchObject({ 'x-kimmi-session': id, 'x-kimmi-visit': id });

  await page.waitForTimeout(2600);
  await page.goto('about:blank');

  // (a) The recording exists.
  await expect.poll(async () => (await api.get(`/api/v1/projects/${project}/recordings/${id}`)).status(), { timeout: 20_000 }).toBe(200);

  // (b) order_paid is stored on that visit, which is the recording's session, as that browser's.
  await expect.poll(async () => (await events(id)).map((row) => row.name), { timeout: 20_000 }).toEqual(expect.arrayContaining(['order_paid', 'server_error']));
  const stored = await events(id);
  const paid = stored.find((row) => row.name === 'order_paid')!;
  expect(paid).toMatchObject({ kind: 'track', visit_id: id, visitor: `a:${anonymous}`, value: '49' });
  expect(JSON.parse(paid.props)).toEqual({ plan: 'pro', value: 49 });
  // The visit stayed the browser's: a backend event does not turn it into a server's.
  expect(paid.device).toBe('Desktop');
  expect(stored.some((row) => row.kind === 'page'), 'the browser\'s own page view is on the same visit').toBe(true);

  // (c) server_error likewise, with the message, the name and the top of the stack.
  const failed = stored.find((row) => row.name === 'server_error')!;
  expect(failed).toMatchObject({ kind: 'track', visit_id: id, visitor: `a:${anonymous}` });
  const props = JSON.parse(failed.props) as { message: string; name: string; stack: string; route: string };
  expect(props).toMatchObject({ message: 'The card processor did not answer', name: 'Error', route: 'POST /api/refund' });
  expect(props.stack.split('\n')[0]).toBe('Error: The card processor did not answer');
  expect(props.stack).toContain('server.js');

  // Both find the recording from the recordings list, and both are counted as tracked events.
  await expect.poll(() => recordingsWith('track:order_paid'), { timeout: 20_000 }).toContain(id);
  expect(await recordingsWith('track:server_error')).toContain(id);
  const counted = (await (await api.get(`/api/v1/projects/${project}/events?days=1`)).json()) as { name: string; count: number }[];
  expect(counted.map((event) => event.name)).toEqual(expect.arrayContaining(['order_paid', 'server_error']));
});
