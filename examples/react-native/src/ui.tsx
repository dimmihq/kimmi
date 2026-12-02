import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

export function Button({ children, onPress, testID, quiet }: { children: ReactNode; onPress: () => void; testID?: string; quiet?: boolean }) {
  return (
    <Pressable onPress={onPress} testID={testID} style={({ pressed }) => [styles.button, quiet && styles.quiet, pressed && styles.pressed]}>
      <Text style={[styles.label, quiet && styles.quietLabel]}>{children}</Text>
    </Pressable>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8f6f1' },
  content: { padding: 20, gap: 16 },
  title: { fontSize: 26, fontWeight: '700', color: '#1f2a24' },
  text: { fontSize: 16, lineHeight: 23, color: '#3b4640' },
  muted: { fontSize: 14, color: '#6d766f' },
  card: { backgroundColor: '#fff', borderRadius: 14, padding: 16, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: '#d9d5cb' },
  swatch: { height: 120, borderRadius: 10 },
  input: { borderWidth: 1, borderColor: '#cfcabd', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16, backgroundColor: '#fff' },
  button: { backgroundColor: '#2f5d4a', borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
  quiet: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#2f5d4a' },
  pressed: { opacity: 0.7 },
  label: { color: '#fff', fontSize: 16, fontWeight: '600' },
  quietLabel: { color: '#2f5d4a' },
});
