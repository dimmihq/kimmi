// An Express backend whose events and errors land on the session the browser is recording.
//   KIMMI_HOST=http://localhost:8700 KIMMI_KEY=km_pub_... KIMMI_TOKEN=km_sec_... KIMMI_PROJECT=<id> node server.js
import express from 'express';
import { Kimmi } from '@dimmi/kimmi-node';

const { KIMMI_HOST = 'http://localhost:8700', KIMMI_KEY, KIMMI_TOKEN, KIMMI_PROJECT, PORT = '5240' } = process.env;
if (!KIMMI_KEY || !KIMMI_TOKEN || !KIMMI_PROJECT) {
  console.error('Set KIMMI_KEY (the public key), KIMMI_TOKEN (an API token with write access) and KIMMI_PROJECT (the project id).');
  process.exit(1);
}

const kimmi = new Kimmi({
  host: KIMMI_HOST,
  token: KIMMI_TOKEN,
  project: KIMMI_PROJECT,
  onError: (error) => console.error('kimmi:', error.message),
});

const app = express();
// Every request gets req.kimmi: the session, visit and browser it came from, with track and captureError.
app.use(kimmi.express());

// data-link-requests makes the browser SDK add the x-kimmi headers to this page's own requests.
const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Oak tray</title>
    <script src="${KIMMI_HOST}/kimmi.js" data-key="${KIMMI_KEY}" data-link-requests defer></script>
  </head>
  <body style="font: 16px/1.5 system-ui; max-width: 32rem; margin: 3rem auto; padding: 0 1rem">
    <h1>Oak tray</h1>
    <p>49 EUR</p>
    <button data-testid="pay">Pay</button>
    <button data-testid="fail">Pay with a broken card</button>
    <button data-testid="elsewhere">Ask another origin</button>
    <p data-testid="session">Not recording yet.</p>
    <pre data-testid="answer"></pre>
    <script>
      const answer = document.querySelector('[data-testid=answer]');
      const show = async (response) => (answer.textContent = response.status + ' ' + JSON.stringify(await response.json(), null, 2));
      document.querySelector('[data-testid=pay]').onclick = () => fetch('/api/order', { method: 'POST' }).then(show);
      document.querySelector('[data-testid=fail]').onclick = () => fetch('/api/refund', { method: 'POST' }).then(show);
      // The same server under another name is another origin: it gets no x-kimmi header.
      const other = location.origin.replace('localhost', '127.0.0.1');
      document.querySelector('[data-testid=elsewhere]').onclick = () => fetch(other + '/api/headers').then(show);
      window.addEventListener('DOMContentLoaded', () => {
        const session = document.querySelector('[data-testid=session]');
        const render = (id) => {
          if (id) session.dataset.session = id;
          else delete session.dataset.session;
          session.textContent = id ? 'Recording ' + kimmi.getSessionUrl() : 'Not recording.';
        };
        kimmi.onSessionChange(render);
        render(kimmi.getSessionId());
      });
    </script>
  </body>
</html>`;

app.get('/', (_req, res) => res.type('html').send(page));

app.post('/api/order', (req, res) => {
  req.kimmi.track('order_paid', { plan: 'pro', value: 49 });
  res.json({ paid: true, visitId: req.kimmi.visitId, sessionUrl: req.kimmi.sessionUrl });
});

app.post('/api/refund', () => {
  throw new Error('The card processor did not answer');
});

// Answers with the x-kimmi headers it was sent, to any origin.
app.get('/api/headers', (req, res) => {
  const sent = Object.fromEntries(Object.entries(req.headers).filter(([name]) => name.startsWith('x-kimmi-')));
  res.set('Access-Control-Allow-Origin', '*').json(sent);
});

// Express hands every thrown error here: it is sent as server_error, tied to the same session.
app.use((error, req, res, _next) => {
  req.kimmi.captureError(error, { route: `${req.method} ${req.path}` });
  res.status(500).json({ error: error.message, sessionUrl: req.kimmi.sessionUrl });
});

const server = app.listen(Number(PORT), () => console.log(`http://localhost:${PORT}`));

// Events wait up to 2 seconds before they are sent: send what is left before leaving.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    kimmi.shutdown().finally(() => process.exit(0));
  });
}
