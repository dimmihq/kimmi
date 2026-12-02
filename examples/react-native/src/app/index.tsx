import { useSessionId } from '@dimmi/kimmi-react-native';
import { Link } from 'expo-router';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { products } from '@/kimmi';
import { styles } from '@/ui';

export default function Shop() {
  const session = useSessionId();
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
      <Text style={styles.title}>New arrivals</Text>
      {products.map((product) => (
        <Link key={product.id} href={`/product/${product.id}`} asChild>
          <Pressable style={styles.card} testID={`product-${product.id}`}>
            <View style={[styles.swatch, { backgroundColor: product.color }]} />
            <Text style={[styles.text, { fontWeight: '600' }]}>{product.name}</Text>
            <Text style={styles.muted}>£{product.price}.00</Text>
          </Pressable>
        </Link>
      ))}
      <Link href="/account" style={[styles.text, { color: '#2f5d4a' }]} testID="account-link">
        Your account
      </Link>
      <Text style={styles.muted} testID="session">
        {session ? `Recording ${session}` : 'Not recording'}
      </Text>
    </ScrollView>
  );
}
