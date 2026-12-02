import { useKimmi } from '@dimmi/kimmi-react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';

import { products } from '@/kimmi';
import { Button, styles } from '@/ui';

export default function Product() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { track } = useKimmi();
  const product = products.find((item) => item.id === id) ?? products[0]!;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
      <View style={[styles.swatch, { height: 220, backgroundColor: product.color }]} />
      <Text style={styles.title}>{product.name}</Text>
      <Text style={styles.text}>£{product.price}.00</Text>
      <Text style={styles.text}>{product.blurb}</Text>
      <Button
        testID="add-to-cart"
        onPress={() => {
          console.log('Added to cart:', product.id);
          track('add_to_cart', { product: product.id, value: product.price });
          router.push('/checkout');
        }}
      >
        Add to cart
      </Button>
    </ScrollView>
  );
}
