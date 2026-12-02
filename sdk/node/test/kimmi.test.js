import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Kimmi, KimmiError } from '../src/index.js';

function server(answers = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
    const path = new URL(url).pathname.split('/projects/p1')[1];
    const answer = answers[path] ?? { status: 202, body: { accepted: 1 } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  return { calls, fetch };
}

const base = { host: 'https://kimmi.test/', token: 'km_sec_x', project: 'p1' };

test('track batches events and sends them with the token', async () => {
  const s = server();
  const kimmi = new Kimmi({ ...base, fetch: s.fetch, flushAt: 2, flushInterval: 0 });
  kimmi.track({ userId: 'user-1', name: 'paid', props: { plan: 'pro' }, value: 49 });
  assert.equal(s.calls.length, 0);
  kimmi.track({ visitId: 'v1', name: 'imported', timestamp: new Date(5) });
  await kimmi.flush();
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, 'https://kimmi.test/api/v1/projects/p1/events');
  assert.equal(s.calls[0].init.headers.Authorization, 'Bearer km_sec_x');
  assert.equal(s.calls[0].body.events.length, 2);
  assert.equal(s.calls[0].body.events[0].value, 49);
  assert.equal(s.calls[0].body.events[1].timestamp, 5);
});

test('an event nobody did is refused without throwing', async () => {
  const s = server();
  const errors = [];
  const kimmi = new Kimmi({ ...base, fetch: s.fetch, onError: (e) => errors.push(e) });
  kimmi.track({ name: 'paid' });
  await kimmi.shutdown();
  assert.equal(s.calls.length, 0);
  assert.equal(errors.length, 1);
});

test('a failed flush goes to onError', async () => {
  const s = server({ '/events': { status: 403, body: { error: { message: 'Analytics is off for this project' } } } });
  const errors = [];
  const kimmi = new Kimmi({ ...base, fetch: s.fetch, onError: (e) => errors.push(e) });
  kimmi.track({ userId: 'u', name: 'paid' });
  await kimmi.flush();
  assert.ok(errors[0] instanceof KimmiError);
  assert.equal(errors[0].status, 403);
  assert.equal(errors[0].message, 'Analytics is off for this project');
});

test('flags asks for one person', async () => {
  const s = server({ '/flags/evaluate': { status: 200, body: { flags: { beta: true, pricing: 'annual' } } } });
  const kimmi = new Kimmi({ ...base, fetch: s.fetch });
  assert.deepEqual(await kimmi.flags({ id: 'user-1', traits: { plan: 'pro' } }), { beta: true, pricing: 'annual' });
  assert.deepEqual(s.calls[0].body, { id: 'user-1', traits: { plan: 'pro' } });
  assert.equal(await kimmi.flag('pricing', { id: 'user-1' }), 'annual');
  assert.equal(await kimmi.flag('missing', { id: 'user-1' }), false);
});

test('uploadSourceMap names the file and the release', async () => {
  const s = server({ '/sourcemaps': { status: 201, body: { id: 'm1' } } });
  const kimmi = new Kimmi({ ...base, fetch: s.fetch });
  const out = await kimmi.uploadSourceMap({ name: 'assets/app.js', release: 'v1', map: '{"version":3}' });
  assert.equal(out.id, 'm1');
  assert.equal(s.calls[0].url, 'https://kimmi.test/api/v1/projects/p1/sourcemaps?name=assets%2Fapp.js&release=v1');
});
