# Express example

A page recorded by the browser SDK and a backend that says what happened on its side. `Pay` tracks `order_paid` from the server; `Pay with a broken card` throws, and the error is sent as `server_error`. Both land on the visit the browser is recording.

```bash
pnpm install
KIMMI_HOST=http://localhost:8700 KIMMI_KEY=km_pub_... KIMMI_TOKEN=km_sec_... KIMMI_PROJECT=<project id> \
  pnpm --filter @kimmi/example-node-express start
```

Open http://localhost:5240. The project needs analytics turned on, and the token needs write access.

- `server.js` holds everything: the page, `app.use(kimmi.express())`, the two routes and the error handler.
- The script tag's `data-link-requests` is what makes the browser send `x-kimmi-session`, `x-kimmi-visit` and `x-kimmi-anonymous` with its requests to this server.
- `Ask another origin` calls the same server as `127.0.0.1`: it answers with the `x-kimmi` headers it got, which is none.
