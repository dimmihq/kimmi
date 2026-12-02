import { KimmiProvider } from '@dimmi/kimmi-react-native';
import { KimmiScreens } from '@dimmi/kimmi-react-native/expo-router';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useDemo } from '@/demo';
import { kimmiOptions } from '@/kimmi';

export default function RootLayout() {
  useDemo();
  return (
    <KimmiProvider options={kimmiOptions}>
      {/* Names each screen in the recording by its route. */}
      <KimmiScreens />
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerTintColor: '#2f5d4a', contentStyle: { backgroundColor: '#f8f6f1' } }}>
        <Stack.Screen name="index" options={{ title: 'Fernhill Goods' }} />
        <Stack.Screen name="product/[id]" options={{ title: 'Product' }} />
        <Stack.Screen name="checkout" options={{ title: 'Checkout' }} />
        <Stack.Screen name="account" options={{ title: 'Account' }} />
      </Stack>
    </KimmiProvider>
  );
}
