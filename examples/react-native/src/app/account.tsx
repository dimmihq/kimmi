import { Mask, useKimmi, useSessionUrl } from '@dimmi/kimmi-react-native';
import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { demo } from '@/demo';
import { kimmiOptions } from '@/kimmi';
import { Button, styles } from '@/ui';

export default function Account() {
  const { stop, start } = useKimmi();
  const recording = useSessionUrl();
  const [status, setStatus] = useState('');
  const checkStock = async () => {
    // A request the app makes: recorded with its status and timing, never its body.
    const url = `${kimmiOptions.host.replace('localhost', '127.0.0.1')}/healthz?token=sk_example_4f2a9c`;
    const response = await fetch(url).catch(() => null);
    setStatus(response ? `Stock service answered ${response.status}` : 'Stock service is unreachable');
  };
  useEffect(() => {
    demo.stock = checkStock;
    return () => {
      demo.stock = null;
    };
  });
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
      <Text style={styles.title}>Your account</Text>
      <View style={styles.card}>
        <Text style={styles.muted}>Visible in the recording</Text>
        <Text style={styles.text} testID="visible-text">
          Member since 2021
        </Text>
      </View>
      {/* Painted over on the device before a frame is encoded. */}
      <Mask style={styles.card} testID="masked-card">
        <Text style={styles.muted}>Gift card balance</Text>
        <Text style={styles.title}>£1,284.50</Text>
        <Text style={styles.text}>Ada Lovelace · 12 Analytical Row</Text>
      </Mask>
      <Button quiet testID="request" onPress={checkStock}>
        Check stock
      </Button>
      {status ? <Text style={styles.text}>{status}</Text> : null}
      <Button quiet testID="pause" onPress={stop}>
        Pause recording
      </Button>
      <Button quiet testID="resume" onPress={start}>
        Resume recording
      </Button>
      <Button
        quiet
        testID="trigger-error"
        onPress={() => {
          setTimeout(() => {
            throw new Error('Gift card balance service is unavailable');
          }, 0);
        }}
      >
        Trigger an error
      </Button>
      <Text style={styles.muted} testID="session-url">
        {recording ?? 'Not recording'}
      </Text>
    </ScrollView>
  );
}
