import { router } from 'expo-router';
import { useEffect } from 'react';

/**
 * EXPO_PUBLIC_KIMMI_DEMO=1 makes the app use itself: it walks the shop, fills the checkout, opens the
 * account, asks for stock and throws an error, with a pause between steps. kimmi's own checks run it
 * to get the same session every time; `loop` keeps it going, to measure what a minute of use weighs.
 */
export const DEMO = process.env.EXPO_PUBLIC_KIMMI_DEMO ?? '';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the screens do when the walkthrough reaches them. */
export const demo = {
  /** Called by the checkout with its own setters. */
  fill: null as null | ((field: 'email' | 'card' | 'password', value: string) => void),
  pay: null as null | (() => void),
  stock: null as null | (() => Promise<void>),
};

async function type(field: 'email' | 'card' | 'password', value: string) {
  for (let i = 1; i <= value.length; i++) {
    demo.fill?.(field, value.slice(0, i));
    await wait(120);
  }
}

async function walk() {
  await wait(4000);
  router.push('/product/oak-tray');
  await wait(3000);
  router.push('/checkout');
  await wait(2500);
  await type('email', 'ada@example.com');
  await type('card', '4242 4242 4242 4242');
  await type('password', 'correct horse');
  await wait(1500);
  demo.pay?.();
  await wait(3500);
  await demo.stock?.();
  await wait(3000);
}

export function useDemo() {
  useEffect(() => {
    if (!DEMO) return;
    let stopped = false;
    void (async () => {
      do {
        await walk();
        if (DEMO === 'loop') {
          router.dismissAll();
          router.replace('/');
        }
      } while (DEMO === 'loop' && !stopped);
      if (!stopped) {
        // An error nothing catches, as the last thing the session sees.
        setTimeout(() => {
          throw new Error('Gift card balance service is unavailable');
        }, 0);
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);
}
