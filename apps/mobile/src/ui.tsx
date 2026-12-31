import { Platform, Pressable, StyleSheet, Text } from 'react-native';

export function Button(p: { label: string; onPress(): void; active?: boolean; primary?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!p.disabled, selected: !!p.active }}
      disabled={p.disabled}
      onPress={p.onPress}
      style={({ pressed }) => [
        styles.button,
        p.active && styles.buttonActive,
        p.primary && styles.buttonPrimary,
        (pressed || p.disabled) && { opacity: 0.5 },
      ]}
    >
      <Text style={[styles.buttonText, p.primary && { color: '#1b1207' }]} numberOfLines={1}>{p.label}</Text>
    </Pressable>
  );
}

const PANEL = 'rgba(28,31,39,0.94)';
export const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1b1e25', overflow: 'hidden' },
  top: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: PANEL, borderRadius: 22, paddingHorizontal: 14, minHeight: 44, flexShrink: 1 },
  pillText: { color: '#e6e9ef', fontSize: 14, flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  empty: { position: 'absolute', top: '22%', left: 32, right: 32, alignItems: 'center', gap: 6 },
  emptyTitle: { color: '#e6e9ef', fontSize: 20, fontWeight: '600' },
  emptyText: { color: '#aab2c0', fontSize: 15, lineHeight: 22, textAlign: 'center' },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, top: 80, justifyContent: 'flex-end' },
  bar: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  selection: { marginHorizontal: 12, padding: 14, borderRadius: 14, backgroundColor: PANEL, gap: 4 },
  sheet: { marginHorizontal: 12, borderRadius: 14, backgroundColor: PANEL, maxHeight: '70%', flexShrink: 1 },
  sheetBody: { padding: 16, gap: 8 },
  sheetTitle: { color: '#e6e9ef', fontSize: 17, fontWeight: '600', marginBottom: 4 },
  block: { gap: 10, marginBottom: 12 },
  body: { color: '#cdd3dd', fontSize: 14, lineHeight: 20 },
  code: { color: '#ffc58a', fontSize: 12, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), backgroundColor: '#14161b', padding: 10, borderRadius: 8 },
  input: { color: '#e6e9ef', fontSize: 16, backgroundColor: '#14161b', borderRadius: 10, paddingHorizontal: 12, minHeight: 44 },
  warn: { color: '#ffb4a8', fontSize: 13, lineHeight: 19 },
  muted: { color: '#9aa3b2', fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 8, borderRadius: 8 },
  rowActive: { backgroundColor: '#3a4050' },
  rowTitle: { color: '#e6e9ef', fontSize: 15, flex: 1 },
  rowTitleText: { color: '#e6e9ef', fontSize: 15, fontWeight: '600' },
  thumbs: { flexGrow: 0, flexShrink: 0 },
  thumb: { width: 60, height: 60, borderRadius: 8, backgroundColor: '#14161b' },
  thumbX: { position: 'absolute', top: 3, right: 3, width: 20, height: 20, borderRadius: 10, overflow: 'hidden', textAlign: 'center', lineHeight: 20, fontSize: 15, color: '#fff', backgroundColor: 'rgba(0,0,0,0.65)' },
  attached: { paddingHorizontal: 12, paddingTop: 8 },
  swatchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  swatch: { width: 16, height: 16, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: '#ffffff55' },
  chat: { marginHorizontal: 12, borderRadius: 14, backgroundColor: PANEL, height: '46%', minHeight: 180, flexShrink: 1 },
  chatHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingLeft: 16, paddingRight: 6 },
  link: { color: '#ffc58a', fontSize: 14 },
  textButton: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' },
  chatBody: { paddingHorizontal: 16, paddingBottom: 16, gap: 10 },
  mine: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: '#3a4050', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8 },
  theirs: { alignSelf: 'flex-start', maxWidth: '95%', gap: 4 },
  message: { color: '#e6e9ef', fontSize: 15, lineHeight: 21 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  composerInput: { flex: 1, minWidth: 0, maxHeight: 110, backgroundColor: '#2a2f3a', borderWidth: 1, borderColor: '#454c5c', paddingTop: 11, paddingBottom: 11, textAlignVertical: 'center' },
  button: { minHeight: 44, paddingHorizontal: 10, borderRadius: 12, backgroundColor: PANEL, alignItems: 'center', justifyContent: 'center' },
  buttonActive: { backgroundColor: '#3a4050' },
  buttonPrimary: { backgroundColor: '#ff9d3d' },
  buttonText: { color: '#e6e9ef', fontSize: 14, fontWeight: '500' },
});
