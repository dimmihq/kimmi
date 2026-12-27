<p align="center">
  <a href="https://github.com/dimmihq/kimmi">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/kimmi-logo-dark.svg">
      <img alt="kimmi" src=".github/assets/kimmi-logo-light.svg" width="260">
    </picture>
  </a>
</p>

<h3 align="center">Open source session replay and analytics in one binary</h3>

<p align="center">
  See what your visitors saw, and how many of them: recordings, traffic, funnels, heatmaps and errors,<br>
  with masking done in the browser. MIT licensed, on your own server, with SQLite or PostgreSQL.
</p>

<p align="center">
  <a href="https://github.com/dimmihq/kimmi/actions/workflows/main.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/dimmihq/kimmi/main.yml?branch=main&label=tests&style=for-the-badge&labelColor=002C22&color=00BC7D"></a>
  <a href="https://github.com/dimmihq/kimmi/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/dimmihq/kimmi?label=release&style=for-the-badge&labelColor=002C22&color=00BC7D"></a>
  <a href="https://github.com/dimmihq/kimmi/pkgs/container/kimmi"><img alt="Docker image" src="https://img.shields.io/badge/ghcr.io-dimmihq%2Fkimmi-00BC7D?style=for-the-badge&logo=docker&logoColor=00D492&labelColor=002C22"></a>
  <a href="https://github.com/dimmihq/kimmi/commits/main"><img alt="Commit activity" src="https://img.shields.io/github/commit-activity/m/dimmihq/kimmi?label=commits&style=for-the-badge&labelColor=002C22&color=00BC7D"></a>
</p>

<p align="center">
  <a href="#run-it">Run it</a> ·
  <a href="#record-a-site">Record a site</a> ·
  <a href="#configure">Configure</a> ·
  <a href="docs/contract.md">API and protocol</a> ·
  <a href="https://github.com/dimmihq/kimmi/issues/new">Report a bug</a>
</p>

<br>

<p align="center">
  <img alt="The kimmi player: a recorded shop session with its activity list, a rage click and an error marked on the timeline" src=".github/assets/hero.png" width="100%">
</p>

<p align="center">
  If kimmi looks useful to you, <a href="https://github.com/dimmihq/kimmi">give it a star</a>. It helps other teams find the project.
</p>

## What it does

- **Replay:** every session as the page the visitor saw, with console, network, rage clicks and errors on the timeline. Live too.
- **Analytics:** visitors, sources, campaigns, goals, funnels and heatmaps. Every number opens the recordings behind it.
- **Errors and performance:** errors grouped by kind with a recording of each, stacks mapped back to your source, failing requests, and web vitals per page.
- **Product data:** events from the browser and from your backend, split by any property, with CSV exports. Feature flags with rollouts, targeting and variants, decided on your server.
- **Privacy:** masking and scrubbing happen in the browser. Cookieless counting, consent and retention are settings.
- **One binary:** server, worker and dashboard in 21 MB of Go. SQLite and a folder, or PostgreSQL and S3. MIT, nothing held back.

## How fast

| | |
| --- | --- |
| Events ingested | 26,000 a second |
| Recording batches accepted | 1,625 a second, 3.1 ms at p95 |
| A 30-day analytics page over 3.75 million events | 18 ms |
| Memory with all of that loaded | 31 MB |

One Apple M3 Max laptop, kimmi and PostgreSQL in Docker, 250,000 visits. Analytics narrowed to one source reads the visits themselves: about 0.6 seconds at that size. Measure your own with `make demo` and `make loadtest`.

## Run it

One container, SQLite and local disk:

```bash
docker run -p 8700:8700 -v kimmi:/data \
  -e KIMMI_SECRET=$(openssl rand -hex 32) \
  ghcr.io/dimmihq/kimmi
```

Open <http://localhost:8700>, create the first account and a project.

With PostgreSQL and S3-compatible storage:

```bash
git clone https://github.com/dimmihq/kimmi && cd kimmi
cp .env.example .env        # set KIMMI_SECRET to `openssl rand -hex 32`
docker compose up --build
```

Or download the binary from the [latest release](https://github.com/dimmihq/kimmi/releases/latest):

```bash
KIMMI_SECRET=$(openssl rand -hex 32) ./kimmi serve
```

## Record a site

Your server hosts the recorder. Add one tag:

```html
<script src="https://kimmi.example.com/kimmi.js" data-key="km_pub_..." defer></script>
```

Optionally name the visitor, track an event, or take feedback:

```js
kimmi.identify('user-42', { email: 'ada@example.com', name: 'Ada' });
kimmi.track('signup', { plan: 'pro', value: 49 });
kimmi.feedback('The coupon box does nothing');
```

Ask for a feature flag, and send what only your backend knows:

```js
if (kimmi.flag('new-checkout')) showNewCheckout();
```

```js
import { Kimmi } from '@dimmi/kimmi-node';

const kimmi = new Kimmi({ host: 'https://kimmi.example.com', token: 'km_sec_...', project: '<project id>' });
kimmi.track({ userId: 'user-42', name: 'subscription_paid', props: { plan: 'pro' }, value: 49 });
```

Upload a build's source maps so error stacks read as your code:

```bash
npx -p @dimmi/kimmi-node kimmi-sourcemaps upload ./dist --release v1.4.0
```

Analytics is off until you turn it on in the project's settings.

## Packages

| Package | For |
| --- | --- |
| [`@dimmi/kimmi-browser`](sdk/browser) | Any site. The script tag above is the same recorder |
| [`@dimmi/kimmi-react`](sdk/react) | React and Next.js: a provider and hooks |
| [`@dimmi/kimmi-react-native`](sdk/react-native) | iOS and Android apps: masked screenshots taken on the device |
| [`@dimmi/kimmi-node`](sdk/node) | A backend: its events and errors tied to the session a request came from |

Each takes the same `key` and `host` and has the same `identify` and `track`. Working examples are in [`examples`](examples).

## Configure

Everything is an environment variable.

| Variable | Default | |
| --- | --- | --- |
| `KIMMI_SECRET` | required | Signs login cookies, 32 or more characters |
| `KIMMI_PUBLIC_URL` | `http://localhost:8700` | Used in snippets and invite links |
| `KIMMI_DATABASE_URL` | `sqlite://./data/kimmi.db` | `sqlite://path` or `postgres://...` |
| `KIMMI_STORAGE` | `local` | `local` or `s3` |
| `KIMMI_ROLES` | `all` | `ingest`, `api`, `worker`: run them on separate nodes to scale |
| `KIMMI_SIGNUPS` | `open` | `closed` makes it invitation only |
| `KIMMI_TRUSTED_PROXIES` | none | Your reverse proxy's addresses, so kimmi sees the visitor's |

Countries come from the browser's time zone. For better, turn on address lookup under Settings, Instance: the server then downloads [DB-IP](https://db-ip.com)'s free database for itself (8 MB for countries), and no address is stored.

The full list, the data model, the ingest protocol and the API are in [`docs/contract.md`](docs/contract.md).

## Develop

```bash
make deps      # PostgreSQL and SeaweedFS in Docker
make dev       # server on :8700 against them
make dev-web   # dashboard with hot reload on :5210
make test
make demo      # a seeded demo with months of data
pnpm --filter @kimmi/site dev   # the landing page on :5230
```

Issues and pull requests are welcome. kimmi is built by the team behind [dimmi](https://github.com/dimmihq/dimmi), the open customer support platform, which records its own dashboard with it.

## License

[MIT](LICENSE)

<br>

<p align="center">
  <a href="https://github.com/dimmihq/kimmi#run-it"><b>Run it</b></a> ·
  <a href="https://github.com/dimmihq/kimmi#record-a-site"><b>Record a site</b></a> ·
  <a href="https://github.com/dimmihq/kimmi/blob/main/docs/contract.md">API and protocol</a> ·
  <a href="https://github.com/dimmihq/kimmi/issues/new">Report a bug</a> ·
  <a href="https://github.com/dimmihq/dimmi">dimmi</a>
</p>
