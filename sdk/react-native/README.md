<p align="center">
  <a href="https://github.com/dimmihq/kimmi">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dimmihq/kimmi/main/.github/assets/kimmi-logo-dark.svg">
      <img alt="kimmi" src="https://raw.githubusercontent.com/dimmihq/kimmi/main/.github/assets/kimmi-logo-light.svg" width="260">
    </picture>
  </a>
</p>

<h3 align="center">kimmi for iOS and Android apps</h3>

<p align="center">
  Session replay for React Native: screenshots masked on the device,<br>
  with the touches, screens, console lines, requests and errors around them.
</p>

<p align="center">
  <a href="https://github.com/dimmihq/kimmi/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/dimmihq/kimmi?label=release&style=for-the-badge&labelColor=002C22&color=00BC7D"></a>
  <a href="https://github.com/dimmihq/kimmi/tree/main/sdk/react-native"><img alt="React Native iOS and Android" src="https://img.shields.io/badge/React%20Native-iOS%20%26%20Android-00BC7D?style=for-the-badge&labelColor=002C22"></a>
  <a href="https://github.com/dimmihq/kimmi/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-00BC7D?style=for-the-badge&labelColor=002C22"></a>
</p>

<p align="center">
  <a href="https://github.com/dimmihq/kimmi">kimmi</a> ·
  <a href="https://github.com/dimmihq/kimmi#run-it">Run it</a> ·
  <a href="https://github.com/dimmihq/kimmi#packages">All packages</a> ·
  <a href="https://github.com/dimmihq/kimmi/blob/main/docs/contract.md">API and protocol</a> ·
  <a href="https://github.com/dimmihq/kimmi/issues/new">Report a bug</a>
</p>

<p align="center">
  If kimmi looks useful to you, <a href="https://github.com/dimmihq/kimmi">give it a star</a>. It helps other teams find the project.
</p>

## About

Session replay for React Native apps with [kimmi](https://github.com/dimmihq/kimmi), on iOS and Android. An app has no DOM to record, so a recording is a run of screenshots, masked on the device before they are sent, with the touches, screens, console lines, requests and errors around them.

```bash
npm install @dimmi/kimmi-react-native
```

It has native code. With Expo it needs a development build (`npx expo prebuild`, `npx expo run:ios`, or an EAS build): Expo Go cannot load it, and there the SDK records nothing and says so once in the console. No config plugin is needed. Without Expo, `pod install` picks it up on iOS and Gradle on Android. iOS 13.4 or later. On Android frames need Android 8 (API 26); on anything older the SDK loads and records none.

Create a project with the platform `react-native` in your kimmi and use its public key.

## Start

Wrap the app once:

```tsx
import { KimmiProvider } from '@dimmi/kimmi-react-native';

export default function App() {
  return (
    <KimmiProvider options={{ key: 'km_pub_...', host: 'https://kimmi.example.com' }}>
      <Navigation />
    </KimmiProvider>
  );
}
```

`options` takes what `kimmi.init` takes in the browser, under the same names (`key`, `host`, `release`, `scrub`), and two of its own:

| Option | |
|---|---|
| `scale` | How large a frame is next to the screen in points, `0.1` to `1` (default `1`). Half the scale is about a third of the bytes. |
| `quality` | Image quality of a frame, `0.1` to `1` (default `0.3`). |

The provider adds one view that fills its parent. It watches touches go by and takes none away from the app.

## Screens

Expo Router, once in the root layout, inside the provider:

```tsx
import { KimmiScreens } from '@dimmi/kimmi-react-native/expo-router';

<KimmiScreens />
```

React Navigation:

```tsx
import { navigationTracker } from '@dimmi/kimmi-react-native';

const navigation = useNavigationContainerRef();
<NavigationContainer ref={navigation} {...navigationTracker(navigation)}>
```

Anything else: `kimmi.screen('Checkout')`.

## The same calls as in the browser

```tsx
import kimmi, { useKimmi, useSessionId, useSessionUrl, useIdentify } from '@dimmi/kimmi-react-native';

kimmi.identify('user-42', { email: 'ada@example.com', name: 'Ada' });
kimmi.track('purchase', { plan: 'pro', value: 49 });
kimmi.stop();
kimmi.start();
kimmi.optIn();
kimmi.optOut();
kimmi.getSessionId();
kimmi.getSessionUrl(); // opens the recording in your dashboard
```

`<KimmiProvider user={{ id, traits }}>` identifies the signed-in user, as in `@dimmi/kimmi-react`.

## Privacy

Masking is painted on the device, in native code, before a frame is encoded. What is masked never leaves the phone.

- **Text inputs** are masked by default (`maskAllInputs`). A password field is masked whatever the project says.
- **Text** and **images** are masked when the project turns on `maskAllText` and `blockMedia`.
- **Web views, video and camera previews** are always masked.
- **Your own views:** wrap them.

```tsx
import { Mask, Unmask } from '@dimmi/kimmi-react-native';

<Mask><Text>{balance}</Text></Mask>      // always painted over
<Unmask><Text>Free delivery</Text></Unmask>  // shown even when all text is masked; an input inside stays masked
```

A frame is dropped, never sent unmasked, when masking fails, while a screen transition is under way, or when a view to mask moved while the frame was taken. The recording then holds the frame before it a little longer.

Console lines, request URLs and errors are scrubbed by the rules the browser SDK uses: tokens, passwords, card numbers, and by default email addresses and phone numbers. Request and response bodies are never recorded. `scrub` adds your own pass.

Consent (`requireConsent`), sampling and session length are settings of the project, as for a site.

## What it records, and what it costs

- A frame at most once a second, and only when the screen changed. A screen that stays the same is looked at less often, down to every 8 seconds, until a touch.
- Nothing while the app is in the background.
- Offline, batches wait on the device (at most 20 MB, oldest dropped first) and are sent in order when the server answers again.

Screenshots are heavier than a page's DOM. Measured on the example app at `scale` 1 and `quality` 0.3, walking the shop with a new screen about every three seconds:

| | iOS | Android |
|---|---|---|
| Device | iPhone 17 simulator, 402 by 874 points | Pixel 8 emulator, 411 by 914 dp |
| Stored on the server | about 170 KB a minute | about 136 KB a minute |
| Frames | 19 a minute, 18 KB each as JPEG | 25 a minute, 7 KB each as WebP |

A screen that changes every second would send 60 frames a minute: about 0.5 MB a minute on iOS and 0.3 MB on Android by the same ratios, which is an estimate, not a measurement. A screen nobody touches sends nothing. Set the project's retention with that in mind, and lower `scale` first if it is too much.

## Not recorded

- The keyboard, system alerts and other windows the system draws.
- A view under an open modal is still painted over if it is one to mask, so a dark box can show through a sheet.
- React Native's legacy architecture below 0.74 is not supported.

## License

MIT

<br>

<p align="center">
  <a href="https://github.com/dimmihq/kimmi#run-it"><b>Run it</b></a> ·
  <a href="https://github.com/dimmihq/kimmi#record-a-site"><b>Record a site</b></a> ·
  <a href="https://github.com/dimmihq/kimmi/blob/main/docs/contract.md">API and protocol</a> ·
  <a href="https://github.com/dimmihq/kimmi/issues/new">Report a bug</a> ·
  <a href="https://github.com/dimmihq/dimmi">dimmi</a>
</p>
