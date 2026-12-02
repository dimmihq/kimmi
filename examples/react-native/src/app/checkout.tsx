import { useKimmi } from '@dimmi/kimmi-react-native';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput } from 'react-native';

import { demo } from '@/demo';
import { Button, styles } from '@/ui';

// Every field here is masked in the recording: text inputs are painted over on the device.
export default function Checkout() {
  const { identify, track } = useKimmi();
  const [email, setEmail] = useState('');
  const [card, setCard] = useState('');
  const [password, setPassword] = useState('');
  const pay = () => {
    if (email) identify(email, { email, plan: 'member' });
    console.warn('Paying with card', card, 'for', email, 'account FH-204417');
    track('purchase', { value: 54 });
    router.replace('/account');
  };
  // The walkthrough (src/demo.ts) fills the form and pays through these.
  useEffect(() => {
    demo.fill = (field, value) => ({ email: setEmail, card: setCard, password: setPassword })[field](value);
    demo.pay = pay;
    return () => {
      demo.fill = null;
      demo.pay = null;
    };
  });
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>Checkout</Text>
      <Text style={styles.muted}>Email</Text>
      <TextInput style={styles.input} testID="email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" placeholder="you@example.com" />
      <Text style={styles.muted}>Card number</Text>
      <TextInput style={styles.input} testID="card" value={card} onChangeText={setCard} keyboardType="number-pad" placeholder="4242 4242 4242 4242" />
      <Text style={styles.muted}>Account password</Text>
      <TextInput style={styles.input} testID="password" value={password} onChangeText={setPassword} secureTextEntry placeholder="Password" />
      <Button testID="pay" onPress={pay}>
        Pay £54.00
      </Button>
    </ScrollView>
  );
}
