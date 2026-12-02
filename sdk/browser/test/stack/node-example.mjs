// Starts examples/node-express against the running kimmi for node.spec.ts.
//   node node-example.mjs <port> <project name>
// It signs in as the dev account, finds or creates the project the spec reads, turns its analytics on
// (backend events need them), makes a write token for this run, and hands all of it to the example.
const KIMMI = process.env.KIMMI_URL ?? 'http://localhost:8700';
const [port, name] = process.argv.slice(2);

let cookie = '';
async function api(method, path, body) {
  const response = await fetch(`${KIMMI}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  cookie ||= (response.headers.getSetCookie()[0] ?? '').split(';')[0];
  return response.json();
}

await api('POST', '/auth/login', { email: process.env.DEV_ACCOUNT_EMAIL, password: process.env.DEV_ACCOUNT_PASSWORD });
const project =
  (await api('GET', '/projects')).find((known) => known.name === name) ??
  (await api('POST', '/projects', { name, origin: `http://localhost:${port}`, platform: 'script' }));
await api('PATCH', `/projects/${project.id}/settings`, { analytics: { enabled: true } });
const { secret } = await api('POST', '/tokens', { name: 'stack test backend', access: 'write', expiresInDays: 1 });

// An ingest node reads a project's settings again within 5 seconds: the page must not load before that.
for (let tries = 0; tries < 40; tries++) {
  const config = await (await fetch(`${KIMMI}/i/v1/config?key=${project.publicKey}`, { headers: { Origin: `http://localhost:${port}` } })).json();
  if (config.analytics?.enabled) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}

Object.assign(process.env, { KIMMI_HOST: KIMMI, KIMMI_KEY: project.publicKey, KIMMI_PROJECT: project.id, KIMMI_TOKEN: secret, PORT: port });
await import('../../../../examples/node-express/server.js');
