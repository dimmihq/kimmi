# @dimmi/kimmi-node

What a backend says to [kimmi](https://github.com/dimmihq/kimmi): events the browser never sees, feature flags, and source map uploads. No dependencies; Node 18 or later.

```bash
npm install @dimmi/kimmi-node
```

```js
import { Kimmi } from '@dimmi/kimmi-node';

const kimmi = new Kimmi({
  host: 'https://kimmi.example.com',
  token: process.env.KIMMI_TOKEN, // an API token with write access
  project: process.env.KIMMI_PROJECT, // the project's id
});
```

## Events

```js
kimmi.track({ userId: 'user-42', name: 'subscription_paid', props: { plan: 'pro' }, value: 49 });
```

Say who did it one of three ways:

- `userId`: the id your site gives to `kimmi.identify`.
- `anonymousId`: from `kimmi.getAnonymousId()` in the browser.
- `visitId`: from `kimmi.getVisitId()` in the browser.

An event joins the visit that person is in, so a funnel can end on something only your backend knows. With nobody on the site (a renewal at night) it is counted as an event and stays out of the traffic numbers.

Events are queued and sent every 2 seconds, or as soon as 20 wait. `track` never throws; failures go to `onError`. Call `await kimmi.shutdown()` before the process exits.

## Feature flags

```js
const flags = await kimmi.flags({ id: user.id, traits: { email: user.email, plan: user.plan } });
if (flags['new-checkout']) { /* ... */ }

const variant = await kimmi.flag('pricing', { id: user.id }); // false, true, or the variant's key
```

Give the same id and traits your site gives to `kimmi.identify`: the browser and the backend then get the same answer.

## Source maps

After a build, upload its maps so error stacks read as the code you wrote:

```bash
KIMMI_HOST=https://kimmi.example.com KIMMI_TOKEN=km_sec_... KIMMI_PROJECT=<project id> \
  npx -p @dimmi/kimmi-node kimmi-sourcemaps upload ./dist --release v1.4.0
```

Pass the same release to `kimmi.init({ release })`. A map is matched to a stack frame by the end of the file's path; `--prefix assets/` puts a folder in front when your build output and your URLs differ. Or from code:

```js
await kimmi.uploadSourceMap({ name: 'assets/app-4f2a.js', release: 'v1.4.0', map: fs.readFileSync('dist/assets/app-4f2a.js.map') });
```

## License

MIT
