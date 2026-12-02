import { Platform } from 'react-native';

// The Android emulator reaches the machine it runs on at 10.0.2.2; the iOS simulator at localhost.
const local = Platform.OS === 'android' ? 'http://10.0.2.2:8700' : 'http://localhost:8700';

export const kimmiOptions = {
  key: process.env.EXPO_PUBLIC_KIMMI_KEY ?? '',
  host: process.env.EXPO_PUBLIC_KIMMI_HOST ?? local,
  // Fernhill account numbers are personal: scrubbed from console, network and error text on top of the built-in rules.
  scrub: (text: string) => text.replace(/\bFH-\d{6}\b/g, '[account]'),
};

export const products = [
  { id: 'oak-tray', name: 'Oak serving tray', price: 54, color: '#b98f5f', blurb: 'Solid white oak with routed handles.' },
  { id: 'linen-throw', name: 'Linen throw', price: 89, color: '#c9c2b2', blurb: 'Stonewashed linen, woven in Lithuania.' },
  { id: 'stoneware-mug', name: 'Stoneware mug', price: 18, color: '#6f7f86', blurb: 'Hand thrown, glazed inside only.' },
  { id: 'wool-slippers', name: 'Wool slippers', price: 42, color: '#8a6f5a', blurb: 'Felted wool with a suede sole.' },
];
