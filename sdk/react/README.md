# @dimmi/kimmi-react

React bindings for [kimmi](https://github.com/dimmihq/kimmi), self-hosted session replay and analytics: one provider and a few hooks over [`@dimmi/kimmi-browser`](../browser). React 18 or later.

```bash
npm install @dimmi/kimmi-react
```

## Start

Render the provider once, near the root:

```tsx
import { KimmiProvider } from '@dimmi/kimmi-react';

root.render(
  <KimmiProvider options={{ key: 'km_pub_...', host: 'https://kimmi.example.com' }}>
    <App />
  </KimmiProvider>,
);
```

`options` takes what `kimmi.init` takes, under the same names: `key`, `host`, `release`, `scrub`, `linkRequests`. It is an object because React keeps `key` for itself.

The provider renders its children and nothing else. kimmi starts once per page, however often the provider renders: Strict Mode, a re-render and a second provider are all safe. It never starts on the server, and it does not stop when the provider unmounts.

### Next.js

The package is a client module, so a server layout can use it as it is:

```tsx
// app/layout.tsx
import { KimmiProvider } from '@dimmi/kimmi-react';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <KimmiProvider options={{ key: process.env.NEXT_PUBLIC_KIMMI_KEY!, host: process.env.NEXT_PUBLIC_KIMMI_HOST! }} />
        {children}
      </body>
    </html>
  );
}
```

Leave `scrub` out there: a function cannot cross from a server component. To use it, put the provider in a file of your own that starts with `'use client'`.

Navigations through `next/link` and React Router are recorded without any code.

## Say who it is

Pass the signed-in user to the provider. It is identified once known, and again when it changes:

```tsx
<KimmiProvider options={options} user={user ? { id: user.id, traits: { email: user.email, plan: user.plan } } : null}>
```

Or from the component that knows:

```tsx
useIdentify(user?.id, { email: user?.email });
```

## Hooks

| Hook | Gives |
|---|---|
| `useKimmi()` | `identify`, `track`, `start`, `stop`, `optIn`, `optOut`, `feedback`, `showFeedback`, `getSessionId`, `getSessionUrl`. The same object on every render. |
| `useSessionId()` | The id of the session being recorded, or `null`. Follows starts, stops and new sessions. |
| `useSessionUrl()` | Where that session opens in your dashboard, or `null`. |
| `useIdentify(id, traits?)` | Identifies once `id` is known, and again when it or the traits change. |

```tsx
function BuyButton({ plan }: { plan: string }) {
  const { track } = useKimmi();
  return <button onClick={() => track('purchase', { plan, value: 49 })}>Buy</button>;
}

function SupportForm() {
  const recording = useSessionUrl();
  return <input type="hidden" name="recording" value={recording ?? ''} />;
}
```

Every call is safe on the server and before kimmi has started: there it does nothing, and the hooks return `null`.

`disabled` on the provider starts nothing, as in tests or a preview build.

## Privacy

Masking, consent and what is captured are settings of the project, read from your kimmi server. In markup, `data-private` or the `kimmi-mask` class masks an element's text and `kimmi-block` leaves it out. See [`@dimmi/kimmi-browser`](../browser/README.md).

## License

MIT
