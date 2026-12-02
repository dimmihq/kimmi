import assert from 'node:assert/strict';
import { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { HEADERS, Kimmi, withKimmi } from '../src/index.js';

function server(status = 202) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ accepted: 1 }), { status });
  };
  return { calls, fetch, events: () => calls.flatMap((call) => call.body.events) };
}

function client(s, errors = []) {
  return new Kimmi({ host: 'https://kimmi.test/', token: 'km_sec_x', project: 'p1', fetch: s.fetch, flushInterval: 0, onError: (e) => errors.push(e) });
}

const sent = { 'x-kimmi-session': 'sess-1', 'x-kimmi-visit': 'sess-1', 'x-kimmi-anonymous': 'anon-1' };
const context = { sessionId: 'sess-1', visitId: 'sess-1', anonymousId: 'anon-1', sessionUrl: 'https://kimmi.test/r/sess-1' };

test('HEADERS are the names the browser SDK sends', () => {
  assert.deepEqual({ ...HEADERS }, { session: 'x-kimmi-session', visit: 'x-kimmi-visit', anonymous: 'x-kimmi-anonymous' });
});

test('fromRequest reads a Node request, a Fetch Request, Headers and a plain object', () => {
  const kimmi = client(server());
  const node = new IncomingMessage(null);
  node.headers = { ...sent, host: 'shop.test' };
  assert.deepEqual(kimmi.fromRequest(node), context);
  assert.deepEqual(kimmi.fromRequest(new Request('https://shop.test/api/order', { method: 'POST', headers: sent })), context);
  assert.deepEqual(kimmi.fromRequest(new Headers(sent)), context);
  assert.deepEqual(kimmi.fromRequest({ headers: sent }), context);
  assert.deepEqual(kimmi.fromRequest(sent), context);
  // Names in any case, and a header that came twice.
  assert.deepEqual(kimmi.fromRequest({ headers: { 'X-Kimmi-Session': ['sess-1', 'other'], 'X-Kimmi-Anonymous': 'anon-1' } }), context);
});

test('fromRequest gives nulls when the request says nothing, and the visit alone when nothing is recorded', () => {
  const kimmi = client(server());
  const none = { sessionId: null, visitId: null, anonymousId: null, sessionUrl: null };
  assert.deepEqual(kimmi.fromRequest({ headers: {} }), none);
  assert.deepEqual(kimmi.fromRequest(new Request('https://shop.test/')), none);
  assert.deepEqual(kimmi.fromRequest(undefined), none);
  assert.deepEqual(kimmi.fromRequest(null), none);
  assert.deepEqual(kimmi.fromRequest({ headers: { 'x-kimmi-visit': 'visit-9' } }), { ...none, visitId: 'visit-9' });
});

test('fromRequest drops a header the SDK could not have sent', () => {
  const kimmi = client(server());
  const got = kimmi.fromRequest({ headers: { 'x-kimmi-session': '../../admin?x=1', 'x-kimmi-visit': 'v'.repeat(65), 'x-kimmi-anonymous': 'a b' } });
  assert.deepEqual(got, { sessionId: null, visitId: null, anonymousId: null, sessionUrl: null });
});

test('track takes the context as it is and sends only what the server reads', async () => {
  const s = server();
  const kimmi = client(s);
  kimmi.track({ ...kimmi.fromRequest({ headers: sent }), name: 'order_paid', props: { plan: 'pro' }, value: 49, timestamp: 7 });
  await kimmi.flush();
  assert.deepEqual(s.events(), [{ name: 'order_paid', anonymousId: 'anon-1', visitId: 'sess-1', props: { plan: 'pro' }, value: 49, timestamp: 7 }]);
});

test('track uses the session as the visit when only the session is known', async () => {
  const s = server();
  const kimmi = client(s);
  kimmi.track({ sessionId: 'sess-2', visitId: null, anonymousId: null, sessionUrl: null, name: 'paid' });
  await kimmi.flush();
  assert.equal(s.events()[0].visitId, 'sess-2');
  assert.equal('anonymousId' in s.events()[0], false);
});

test('forRequest binds track(name, props) and captureError to the request', async () => {
  const s = server();
  const kimmi = client(s);
  const bound = kimmi.forRequest(new Request('https://shop.test/api/order', { headers: sent }));
  assert.equal(bound.sessionUrl, 'https://kimmi.test/r/sess-1');
  assert.equal(bound.visitId, 'sess-1');
  bound.track('order_paid', { value: 49 });
  bound.track('order_seen');
  bound.captureError(new TypeError('card declined'), { order: 'o-1' });
  await kimmi.flush();
  const [paid, seen, failed] = s.events();
  assert.deepEqual({ ...paid, timestamp: 0 }, { name: 'order_paid', anonymousId: 'anon-1', visitId: 'sess-1', props: { value: 49 }, timestamp: 0 });
  assert.equal('props' in seen, false);
  assert.equal(failed.name, 'server_error');
  assert.equal(failed.visitId, 'sess-1');
  assert.equal(failed.props.order, 'o-1');
});

test('forRequest with a userId keeps the event of a request that carried no headers', async () => {
  const s = server();
  const errors = [];
  const kimmi = client(s, errors);
  kimmi.forRequest({ headers: {} }, { userId: 'user-42' }).track('renewed');
  kimmi.forRequest({ headers: {} }).track('lost');
  await kimmi.flush();
  assert.deepEqual(s.events().map((e) => [e.name, e.userId]), [['renewed', 'user-42']]);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /linkRequests/);
});

test('captureError sends server_error with the message, the name and the first lines of the stack', async () => {
  const s = server();
  const kimmi = client(s);
  const error = new RangeError('x'.repeat(900));
  error.stack = ['RangeError: boom', ...Array.from({ length: 30 }, (_, i) => `    at frame${i} (/srv/app/${'d'.repeat(400)}.js:${i}:1)`)].join('\n');
  kimmi.captureError(error, { ...context, path: '/checkout', props: { route: 'POST /api/order' } });
  kimmi.captureError('a string', { userId: 'user-1' });
  kimmi.captureError(Object.assign(new Error('no stack'), { stack: undefined }), { visitId: 'v1' });
  await kimmi.flush();
  const [first, second, third] = s.events();
  assert.equal(first.name, 'server_error');
  assert.equal(first.visitId, 'sess-1');
  assert.equal(first.anonymousId, 'anon-1');
  assert.equal(first.path, '/checkout');
  assert.deepEqual(Object.keys(first.props), ['message', 'name', 'stack', 'route']);
  assert.equal(first.props.message.length, 500);
  assert.equal(first.props.name, 'RangeError');
  const lines = first.props.stack.split('\n');
  assert.equal(lines.length, 6);
  assert.equal(lines[0], 'RangeError: boom');
  assert.ok(lines.every((line) => line.length <= 200));
  assert.ok(Buffer.byteLength(JSON.stringify(first.props)) < 4096);
  assert.deepEqual(second.props, { message: 'a string', name: 'string', stack: '' });
  assert.deepEqual(third.props, { message: 'no stack', name: 'Error', stack: '' });
});

test('captureError without anyone to tie it to goes to onError', async () => {
  const s = server();
  const errors = [];
  const kimmi = client(s, errors);
  kimmi.captureError(new Error('boom'));
  await kimmi.flush();
  assert.equal(s.calls.length, 0);
  assert.equal(errors.length, 1);
});

test('express() sets req.kimmi and calls next', async () => {
  const s = server();
  const kimmi = client(s);
  const req = { headers: sent };
  let called = 0;
  kimmi.express()(req, {}, (...args) => {
    called++;
    assert.equal(args.length, 0);
  });
  assert.equal(called, 1);
  assert.equal(req.kimmi.sessionId, 'sess-1');
  req.kimmi.track('order_paid', { value: 5 });
  // What req.kimmi holds can be spread into track too.
  kimmi.track({ ...req.kimmi, userId: 'user-1', name: 'order_checked' });
  await kimmi.flush();
  assert.deepEqual(s.events().map((e) => [e.name, e.visitId, e.userId]), [['order_paid', 'sess-1', undefined], ['order_checked', 'sess-1', 'user-1']]);
  assert.deepEqual(Object.keys(s.events()[1]).sort(), ['anonymousId', 'name', 'timestamp', 'userId', 'visitId']);
});

test('fastify registers unencapsulated and sets request.kimmi on every request', async () => {
  const s = server();
  const kimmi = client(s);
  const hooks = {};
  const decorated = {};
  const instance = { decorateRequest: (name, value) => (decorated[name] = value), addHook: (name, hook) => (hooks[name] = hook) };
  let done = 0;
  kimmi.fastify(instance, {}, () => done++);
  assert.equal(done, 1);
  assert.deepEqual(decorated, { kimmi: null });
  assert.equal(kimmi.fastify[Symbol.for('skip-override')], true);
  const request = { headers: sent };
  let next = 0;
  hooks.onRequest(request, {}, () => next++);
  assert.equal(next, 1);
  request.kimmi.track('order_paid');
  await kimmi.flush();
  assert.equal(s.events()[0].visitId, 'sess-1');
});

test('withKimmi hands the handler the context after its own arguments and returns its answer', async () => {
  const s = server();
  const kimmi = client(s);
  const POST = withKimmi(kimmi, async (request, route, ctx) => {
    ctx.track('order_paid', { id: route.params.id });
    return Response.json({ url: ctx.sessionUrl, method: request.method });
  });
  const response = await POST(new Request('https://shop.test/api/order/7', { method: 'POST', headers: sent }), { params: { id: '7' } });
  assert.deepEqual(await response.json(), { url: 'https://kimmi.test/r/sess-1', method: 'POST' });
  const plain = withKimmi(kimmi, (request, ctx) => ctx.visitId);
  assert.equal(await plain(new Request('https://shop.test/', { headers: sent })), 'sess-1');
  // Next.js passes its route argument to every handler: the context stays the handler's last parameter.
  assert.equal(await plain(new Request('https://shop.test/', { headers: sent }), { params: {} }), 'sess-1');
  const three = withKimmi(kimmi, (request, route, ctx) => [route, ctx.visitId]);
  assert.deepEqual(await three(new Request('https://shop.test/', { headers: sent })), [undefined, 'sess-1']);
  await kimmi.flush();
  assert.deepEqual(s.events()[0].props, { id: '7' });
});

test('withKimmi sends what the handler throws and throws it again, but not a Next.js redirect', async () => {
  const s = server();
  const kimmi = client(s);
  const boom = new Error('boom');
  const failing = withKimmi(kimmi, async () => {
    throw boom;
  });
  await assert.rejects(failing(new Request('https://shop.test/', { headers: sent })), (error) => error === boom);
  const redirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' });
  const redirecting = withKimmi(kimmi, () => {
    throw redirect;
  });
  await assert.rejects(redirecting(new Request('https://shop.test/', { headers: sent })), (error) => error === redirect);
  await kimmi.flush();
  assert.deepEqual(s.events().map((e) => [e.name, e.props.message, e.visitId]), [['server_error', 'boom', 'sess-1']]);
});

test('an event the server would refuse is left out, so the rest of its batch is kept', async () => {
  const s = server();
  const errors = [];
  const kimmi = client(s, errors);
  const circular = {};
  circular.self = circular;
  kimmi.track({ userId: 'u', name: 'before' });
  kimmi.track({ userId: 'u', name: 'big', props: { blob: 'x'.repeat(5000) } });
  kimmi.track({ userId: 'u', name: 'n'.repeat(201) });
  kimmi.track({ visitId: 'v'.repeat(65), name: 'long_visit' });
  kimmi.track({ userId: 'u', name: 'circular', props: circular });
  kimmi.track({ userId: 'u', name: '   ' });
  kimmi.track({ userId: 'u', name: 'after', props: { blob: 'x'.repeat(4000) } });
  await kimmi.flush();
  assert.deepEqual(s.events().map((e) => e.name), ['before', 'after']);
  assert.equal(errors.length, 5);
});

test('a request to kimmi that never answers is given up on', async () => {
  const errors = [];
  const hanging = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const kimmi = new Kimmi({ host: 'https://kimmi.test', token: 't', project: 'p1', fetch: hanging, flushInterval: 0, timeout: 20, onError: (e) => errors.push(e) });
  kimmi.track({ userId: 'u', name: 'paid' });
  await kimmi.flush();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].name, 'TimeoutError');
});
