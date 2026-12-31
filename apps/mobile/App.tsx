import { useEffect, useRef, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Geometry } from '@ai3d/shared';
import { Chat, Composer, REBUILD } from './src/Chat';
import type { Photo } from './src/photos';
import { Scan } from './src/Scan';
import { useApiKey } from './src/useApiKey';
import { useWorkspace } from './src/useWorkspace';
import { Button, styles } from './src/ui';
import { Viewer, type ViewerHandle } from './src/Viewer';

// The hosted web build is served by the very server it should talk to.
const DEFAULT_SERVER =
  process.env.EXPO_PUBLIC_SERVER_URL ?? (Platform.OS === 'web' && !__DEV__ ? window.location.origin : '');

type Sheet = 'objects' | 'history' | 'connect' | 'chat' | 'scan' | null;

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
  const { workspace, doc, activity, chat, link, aiActive, create, send, addScan, stop } = useWorkspace();
  const [apiKey, setApiKey] = useApiKey();
  const insets = useSafeAreaInsets();
  const viewer = useRef<ViewerHandle>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = doc.objects.find((o) => o.id === selectedId);
  const { height: windowHeight } = useWindowDimensions();
  const typing = useKeyboardShown();
  /** Top edge of the chat panel, in window coordinates. */
  const [chatTop, setChatTop] = useState<number | null>(null);
  const covered = sheet === 'chat' && chatTop !== null ? Math.max(0, windowHeight - chatTop) : 0;
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const toggle = (s: Sheet) => setSheet((now) => (now === s ? null : s));
  const running = link === 'online' && chat.at(-1)?.state === 'running';

  /** A workspace to send to. Without one, shows where to make it. */
  const ready = async () => {
    // First use on a page that knows its server: no need to set anything up by hand.
    const target = workspace ?? (DEFAULT_SERVER ? await create(DEFAULT_SERVER) : null);
    if (target && link !== 'gone') return target;
    setSheet('connect');
    return null;
  };

  /** Returns whether the message was accepted, so that the input keeps a rejected one. */
  const say = async (text: string) => {
    setSheet('chat');
    setChatError(null);
    if (!apiKey) return false;
    try {
      const target = await ready();
      if (!target) return false;
      await send(target, text, apiKey, photos.map((p) => p.data));
      setPhotos([]);
      return true;
    } catch (e) {
      setChatError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  const status = aiActive
    ? { color: '#5fd38d', label: 'AI đang dựng' }
    : link === 'online' ? { color: '#8fa3bf', label: 'Chế độ xem' }
    : link === 'connecting' || link === 'loading' ? { color: '#e8b84a', label: 'Đang kết nối…' }
    : { color: '#77808f', label: link === 'none' ? 'Chế độ xem' : link === 'gone' ? 'Không gian đã mất' : 'Chế độ xem · ngoại tuyến' };

  return (
    <View style={styles.root}>
      <Viewer ref={viewer} doc={doc} selectedId={selected?.id ?? null} covered={covered} onSelect={setSelectedId} />

      <View style={[styles.top, { top: insets.top + 12 }]} pointerEvents="box-none">
        <View style={styles.pill} accessibilityLiveRegion="polite">
          <View style={[styles.dot, { backgroundColor: status.color }]} />
          <Text style={styles.pillText}>{status.label}</Text>
        </View>
        <View style={styles.swatchRow}>
          <Button label="Scan" active={sheet === 'scan'} onPress={() => toggle('scan')} />
          <Button label="Kết nối AI" active={sheet === 'connect'} onPress={() => toggle('connect')} />
        </View>
      </View>

      {doc.objects.length === 0 && sheet === null && link !== 'loading' && (
        <View style={styles.empty} pointerEvents="none">
          <Text style={styles.emptyTitle}>Cảnh đang trống</Text>
          <Text style={styles.emptyText}>
            Nhắn cho AI bên dưới, ví dụ “Tạo một cái bàn gỗ 4 chân”. Hoặc bấm “Kết nối AI” để dùng AI của bạn qua MCP.
          </Text>
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.bottom}
        behavior="padding"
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

        {sheet === 'chat' && (
          <Chat
            messages={chat}
            progress={running ? activity.at(-1) : undefined}
            error={chatError}
            apiKey={apiKey}
            setApiKey={setApiKey}
            onClose={() => setSheet(null)}
            onTop={(y) => setChatTop(styles.bottom.top + y)}
          />
        )}

        {sheet && sheet !== 'chat' && (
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
              {sheet === 'scan' && (
                <Scan
                  photos={photos}
                  setPhotos={setPhotos}
                  onRebuild={() => void say(REBUILD)}
                  onMesh={async (json) => {
                    const target = await ready();
                    if (!target) throw new Error('Hãy tạo không gian trước rồi quét lại.');
                    await addScan(target, json);
                    setSheet(null);
                    viewer.current?.resetCamera();
                  }}
                />
              )}
              {sheet === 'connect' && <Connect workspace={workspace} gone={link === 'gone'} create={create} />}
            </ScrollView>
          </View>
        )}

        <Composer
          running={running}
          photos={sheet === 'scan' ? [] : photos}
          setPhotos={setPhotos}
          onFocus={() => setSheet('chat')}
          onSend={say}
          onStop={() => workspace && stop(workspace)}
        />
        {/* The keyboard leaves little room, and none of these are needed while typing. */}
        <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }, typing && { display: 'none' }]}>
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

function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const subs = [
      Keyboard.addListener('keyboardDidShow', () => setShown(true)),
      Keyboard.addListener('keyboardDidHide', () => setShown(false)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);
  return shown;
}

function Connect({ workspace, gone, create }: Pick<ReturnType<typeof useWorkspace>, 'workspace' | 'create'> & { gone: boolean }) {
  const [address, setAddress] = useState(workspace?.server ?? DEFAULT_SERVER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const url = workspace && !gone && `${workspace.server}/mcp/${workspace.editToken}`;

  const submit = async () => {
    // A new workspace replaces the tokens of the old one, which cannot be recovered.
    if (workspace && !gone && !confirming) return setConfirming(true);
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
      {gone && (
        <Text style={styles.warn}>
          Server không còn giữ cảnh này (gói miễn phí xoá dữ liệu khi ngủ). Bạn vẫn xem được bản lưu trên máy. Tạo không gian mới để dựng tiếp.
        </Text>
      )}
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
        <Text style={styles.body}>{workspace && !gone ? 'Tạo không gian khác' : 'Địa chỉ server AI 3D'}</Text>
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
          primary={!workspace || gone}
          disabled={busy || !address.trim()}
          onPress={() => void submit()}
        />
      </View>
    </>
  );
}
