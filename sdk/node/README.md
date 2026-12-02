# @dimmi/kimmi-node

Sends what only your backend knows to [kimmi](https://github.com/dimmihq/kimmi), tied to the session the browser is in: an order that was paid, an error a route threw. Next to the recording you then see what the server did.

It does not record anything. Recording happens in the browser with [`@dimmi/kimmi-browser`](../browser) or [`@dimmi/kimmi-react`](../react). This package also has no `identify`: tell kimmi who the user is from the browser.

It also evaluates feature flags and uploads source maps. No dependencies; Node 18 or later.

```bash
npm install @dimmi/kimmi-node
```

```js
import { Kimmi } from '@dimmi/kimmi-node';

const kimmi = new Kimmi({
  host: 'https://kimmi.example.com', // the same host the browser SDK takes
  token: process.env.KIMMI_TOKEN, // an API token with write access
  project: process.env.KIMMI_PROJECT, // the project's id
});
```

The project needs analytics turned on. While it is off the server refuses backend events with a 403.

## Link a request to its session

1. In the browser, turn `linkRequests` on:

```js
kimmi.init({ key: 'km_pub_...', host: 'https://kimmi.example.com', linkRequests: true });
```

Requests to your own origin now carry `x-kimmi-session`, `x-kimmi-visit` and `x-kimmi-anonymous`. For an API on another origin, list it: `linkRequests: { origins: ['https://api.example.com'] }`, and allow the three headers in its CORS answer.

2. On the backend, read them and track:

```js
const context = kimmi.fromRequest(req);
// { sessionId, visitId, anonymousId, sessionUrl }, each null when the request did not say

kimmi.track({ ...context, name: 'order_paid', props: { plan: 'pro' }, value: 49 });

// or bound to the request, with the browser SDK's track(name, props):
kimmi.forRequest(req).track('order_paid', { plan: 'pro', value: 49 });
```

`req` is a Node request, a Fetch `Request`, `Headers`, or a plain object of headers. `sessionUrl` is `{host}/r/{sessionId}`: it opens the recording in your dashboard, so put it in your logs or on a support ticket.

The event is stored on the visit the browser is in. In the dashboard it is counted under Events, and the recordings list can be filtered to the sessions that have it.

The headers come from the browser, so anyone can send them. They say where an event belongs. They do not say who is signed in.

## Helpers

Express:

```js
app.use(kimmi.express());

app.post('/api/order', (req, res) => {
  req.kimmi.track('order_paid', { value: 49 });
  res.json({ ok: true });
});

// last, after the routes
app.use((error, req, res, next) => {
  req.kimmi.captureError(error);
  next(error);
});
```

Fastify:

```js
await app.register(kimmi.fastify);

app.post('/api/order', async (request) => {
  request.kimmi.track('order_paid', { value: 49 });
  return { ok: true };
});
```

Next.js route handlers, and any handler that takes a Fetch `Request`:

```js
import { withKimmi } from '@dimmi/kimmi-node';

export const POST = withKimmi(kimmi, async (request, context) => {
  context.track('order_paid', { value: 49 });
  return Response.json({ ok: true });
});

// with route params: the context is always the last parameter
export const GET = withKimmi(kimmi, async (request, { params }, context) => Response.json({ replay: context.sessionUrl }));
```

`withKimmi` also sends an error the handler throws, then throws it again. In TypeScript, write the three-parameter form's last parameter as `context: BoundContext`.

`req.kimmi`, `request.kimmi` and `context` are the same thing: what `fromRequest` gives, plus `track(name, props)` and `captureError(error, props)`.

## Errors

```js
try {
  await charge(order);
} catch (error) {
  kimmi.captureError(error, kimmi.fromRequest(req));
  throw error;
}
```

This sends an event named `server_error`. Exactly this is sent, and nothing is scrubbed, so keep secrets out of error messages:

| Prop | What |
|---|---|
| `message` | `error.message`, cut to 500 characters. For a thrown value that is not an `Error`, the value as a string. |
| `name` | `error.name`, for example `TypeError`. |
| `stack` | The first 6 lines of `error.stack`, 200 characters each. They hold file paths of your server. |
| yours | Whatever you pass: `captureError(error, { ...context, props: { route: 'POST /api/order' } })`, or `req.kimmi.captureError(error, { route })`. |

It is stored as a tracked event. It is not listed on the Errors page, which groups errors from the browser.

## Events without a request

A cron job or a webhook has no browser request. Name the person instead:

```js
kimmi.track({ userId: 'user-42', name: 'subscription_renewed', value: 49 });
```

- `userId`: the id your site gives to `kimmi.identify` in the browser.
- `anonymousId`, `visitId`: what `fromRequest` reads, or `kimmi.getAnonymousId()` and `kimmi.getVisitId()` in the browser.

With a `visitId` the event joins that visit. Without one it joins the visit that person had in the last 30 minutes. With nobody on the site it is counted as an event and stays out of the traffic numbers.

To keep an event when a request carries no headers (an ad blocker, `linkRequests` off), give the signed-in user: `kimmi.forRequest(req, { userId: user.id })`.

## Sending

- Events are queued and sent every 2 seconds, or as soon as 20 wait (`flushInterval`, `flushAt`).
- `track` and `captureError` never throw. What could not be sent goes to `onError`.
- An event needs someone to belong to. One with no `userId`, `anonymousId` or `visitId` is not sent.
- Limits: a name of 200 characters, props of 4 KB as JSON. An event over them is not sent, because the server would refuse its whole batch.
- A batch that fails is not sent again. A request to kimmi is given up on after 10 seconds (`timeout`).
- Call `await kimmi.shutdown()` before the process exits, or the last 2 seconds of events are lost.

## Feature flags

```js
const flags = await kimmi.flags({ id: user.id, traits: { email: user.email, plan: user.plan } });
if (flags['new-checkout']) { /* ... */ }

const variant = await kimmi.flag('pricing', { id: user.id }); // false, true, or the variant's key
```

Give the same id and traits your site gives to `kimmi.identify`: the browser and the backend then get the same answer. For a visitor who is not signed in, give their anonymous id: `kimmi.flags({ id: kimmi.fromRequest(req).anonymousId })`.

Each call is one request to kimmi. Unlike `track`, these two throw when it fails: a `KimmiError` with the `status` when kimmi answered with an error.

## Source maps

After a build, upload its maps so error stacks from the browser read as the code you wrote:

```bash
KIMMI_HOST=https://kimmi.example.com KIMMI_TOKEN=km_sec_... KIMMI_PROJECT=<project id> \
  npx -p @dimmi/kimmi-node kimmi-sourcemaps upload ./dist --release v1.4.0
```

Pass the same release to `kimmi.init({ release })`. A map is matched to a stack frame by the end of the file's path; `--prefix assets/` puts a folder in front when your build output and your URLs differ. Or from code:

```js
await kimmi.uploadSourceMap({ name: 'assets/app-4f2a.js', release: 'v1.4.0', map: fs.readFileSync('dist/assets/app-4f2a.js.map') });
```

## Example

[`examples/node-express`](../../examples/node-express): a page, an Express server, a tracked order and a thrown error.

## License

MIT
