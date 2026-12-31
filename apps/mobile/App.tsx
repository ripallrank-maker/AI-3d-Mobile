import { useRef, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Geometry } from '@ai3d/shared';
import { useWorkspace } from './src/useWorkspace';
import { Viewer, type ViewerHandle } from './src/Viewer';

// The hosted web build is served by the very server it should talk to.
const DEFAULT_SERVER =
  process.env.EXPO_PUBLIC_SERVER_URL ?? (Platform.OS === 'web' && !__DEV__ ? window.location.origin : '');

type Sheet = 'objects' | 'history' | 'connect' | null;

const SHAPES: Record<Geometry['type'], string> = {
  box: 'Hộp', sphere: 'Cầu', cylinder: 'Trụ', cone: 'Nón', torus: 'Vòng xuyến',
  plane: 'Mặt phẳng', extrude: 'Khối đùn', lathe: 'Khối tròn xoay', mesh: 'Lưới',
};

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const { workspace, doc, activity, link, aiActive, create } = useWorkspace();
  const insets = useSafeAreaInsets();
  const viewer = useRef<ViewerHandle>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = doc.objects.find((o) => o.id === selectedId);
  const toggle = (s: Sheet) => setSheet((now) => (now === s ? null : s));

  const status = aiActive
    ? { color: '#5fd38d', label: 'AI đang dựng' }
    : link === 'online' ? { color: '#8fa3bf', label: 'Chế độ xem' }
    : link === 'connecting' || link === 'loading' ? { color: '#e8b84a', label: 'Đang kết nối…' }
    : { color: '#77808f', label: link === 'none' ? 'Chế độ xem · chưa kết nối' : 'Chế độ xem · ngoại tuyến' };

  return (
    <View style={styles.root}>
      <Viewer ref={viewer} doc={doc} selectedId={selected?.id ?? null} onSelect={setSelectedId} />

      <View style={[styles.top, { top: insets.top + 12 }]} pointerEvents="box-none">
        <View style={styles.pill} accessibilityLiveRegion="polite">
          <View style={[styles.dot, { backgroundColor: status.color }]} />
          <Text style={styles.pillText}>{status.label}</Text>
        </View>
        <Button label="Kết nối AI" active={sheet === 'connect'} onPress={() => toggle('connect')} />
      </View>

      {doc.objects.length === 0 && sheet === null && link !== 'loading' && (
        <View style={styles.empty} pointerEvents="none">
          <Text style={styles.emptyTitle}>Cảnh đang trống</Text>
          <Text style={styles.emptyText}>
            {workspace ? 'Hãy nói với AI của bạn: “Tạo một cái bàn gỗ 4 chân”.' : 'Bấm “Kết nối AI” để AI bắt đầu dựng hình.'}
          </Text>
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.bottom}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        pointerEvents="box-none"
      >
        {selected && sheet === null && (
          <View style={styles.selection}>
            <View style={styles.swatchRow}>
              <View style={[styles.swatch, { backgroundColor: selected.material.color }]} />
              <Text style={styles.rowTitle} numberOfLines={1}>{selected.name}</Text>
            </View>
            <Text style={styles.muted}>
              {SHAPES[selected.geometry.type]} · vị trí {selected.position.map((v) => +v.toFixed(2)).join(' ; ')}
            </Text>
          </View>
        )}

        {sheet && (
          <View style={styles.sheet}>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetBody}>
              {sheet === 'objects' && (
                <>
                  <Text style={styles.sheetTitle}>Vật thể ({doc.objects.length})</Text>
                  {doc.objects.map((o) => (
                    <Pressable
                      key={o.id}
                      accessibilityRole="button"
                      style={[styles.row, o.id === selectedId && styles.rowActive]}
                      onPress={() => { setSelectedId(o.id); setSheet(null); }}
                    >
                      <View style={[styles.swatch, { backgroundColor: o.material.color }]} />
                      <Text style={[styles.rowTitle, !o.visible && styles.muted]} numberOfLines={1}>{o.name}</Text>
                      <Text style={styles.muted}>{o.visible ? SHAPES[o.geometry.type] : 'Đang ẩn'}</Text>
                    </Pressable>
                  ))}
                  {!doc.objects.length && <Text style={styles.muted}>Chưa có vật thể nào.</Text>}
                </>
              )}
              {sheet === 'history' && (
                <>
                  <Text style={styles.sheetTitle}>AI đã làm gì</Text>
                  {[...activity].reverse().map((a, i) => (
                    <View key={`${a.at}-${i}`} style={styles.row}>
                      <Text style={styles.rowTitle}>{a.summary}</Text>
                      <Text style={styles.muted}>{new Date(a.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</Text>
                    </View>
                  ))}
                  {!activity.length && <Text style={styles.muted}>Chưa có thay đổi nào.</Text>}
                </>
              )}
              {sheet === 'connect' && <Connect workspace={workspace} create={create} />}
            </ScrollView>
          </View>
        )}

        <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>
          <Button label="Khung nhìn" onPress={() => viewer.current?.resetCamera()} />
          <Button label="Vật thể" active={sheet === 'objects'} onPress={() => toggle('objects')} />
          <Button label="Lịch sử" active={sheet === 'history'} onPress={() => toggle('history')} />
          <Button
            label="Tải GLB"
            disabled={link !== 'online' || !doc.objects.length}
            onPress={() => workspace && void Linking.openURL(`${workspace.server}/api/scene.glb?token=${workspace.viewToken}`)}
          />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

function Connect({ workspace, create }: Pick<ReturnType<typeof useWorkspace>, 'workspace' | 'create'>) {
  const [address, setAddress] = useState(workspace?.server ?? DEFAULT_SERVER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const url = workspace && `${workspace.server}/mcp/${workspace.editToken}`;

  const submit = async () => {
    // A new workspace replaces the tokens of the old one, which cannot be recovered.
    if (workspace && !confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    try {
      await create(address);
      setConfirming(false);
      setCopied(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Text style={styles.sheetTitle}>Kết nối AI</Text>
      {url && (
        <View style={styles.block}>
          <Text style={styles.body}>
            Thêm địa chỉ này vào AI của bạn làm MCP server từ xa (trong Claude: trang Connectors trên web, thêm custom connector, không cần đăng nhập).
          </Text>
          <Text style={styles.code} selectable numberOfLines={3}>{url}</Text>
          <Button
            label={copied ? 'Đã chép' : 'Chép địa chỉ MCP'}
            primary
            onPress={() => void Clipboard.setStringAsync(url).then(() => setCopied(true))}
          />
          <Text style={styles.muted}>Ai có địa chỉ này đều sửa được cảnh. Đừng chia sẻ công khai.</Text>
          {!url.startsWith('https://') && (
            <Text style={styles.warn}>AI chạy trên cloud chỉ gọi được địa chỉ https công khai. Địa chỉ này chỉ dùng được với AI chạy trong mạng của bạn.</Text>
          )}
        </View>
      )}
      <View style={styles.block}>
        <Text style={styles.body}>{workspace ? 'Tạo không gian khác' : 'Địa chỉ server AI 3D'}</Text>
        <TextInput
          style={styles.input}
          value={address}
          onChangeText={setAddress}
          placeholder="https://server-cua-ban"
          placeholderTextColor="#77808f"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          accessibilityLabel="Địa chỉ server"
        />
        {confirming && <Text style={styles.warn}>Bạn sẽ mất quyền mở cảnh hiện tại. Hãy tải GLB trước nếu cần giữ.</Text>}
        {error && <Text style={styles.warn}>{error}</Text>}
        <Button
          label={busy ? 'Đang tạo…' : confirming ? 'Vẫn tạo mới' : 'Tạo không gian'}
          primary={!workspace}
          disabled={busy || !address.trim()}
          onPress={() => void submit()}
        />
      </View>
    </>
  );
}

function Button(p: { label: string; onPress(): void; active?: boolean; primary?: boolean; disabled?: boolean }) {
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
const styles = StyleSheet.create({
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
  swatchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  swatch: { width: 16, height: 16, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: '#ffffff55' },
  button: { minHeight: 44, paddingHorizontal: 10, borderRadius: 12, backgroundColor: PANEL, alignItems: 'center', justifyContent: 'center' },
  buttonActive: { backgroundColor: '#3a4050' },
  buttonPrimary: { backgroundColor: '#ff9d3d' },
  buttonText: { color: '#e6e9ef', fontSize: 14, fontWeight: '500' },
});
