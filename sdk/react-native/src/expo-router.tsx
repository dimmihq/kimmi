import { usePathname } from 'expo-router';
import { useEffect } from 'react';
import { screen } from './client';

/**
 * Screen names from Expo Router: render it once in the root layout, inside `KimmiProvider`.
 * The path is the screen's name: `/products/oak-tray`.
 */
export function KimmiScreens() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname) screen(pathname, pathname);
  }, [pathname]);
  return null;
}
