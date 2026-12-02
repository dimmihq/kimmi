# React Native example

An Expo app recorded with `@dimmi/kimmi-react-native`: a small shop with a checkout whose fields are masked.

It needs a development build, because the SDK has native code. Expo Go cannot run it.

```bash
npm run sdk          # packs ../../sdk/react-native, then installs everything, as npm would
EXPO_PUBLIC_KIMMI_KEY=km_pub_... npx expo run:ios      # or run:android
```

Create a project with the platform `react-native` in your kimmi first and use its public key. The app talks to `http://localhost:8700` (the Android emulator to `http://10.0.2.2:8700`); set `EXPO_PUBLIC_KIMMI_HOST` for anything else.
