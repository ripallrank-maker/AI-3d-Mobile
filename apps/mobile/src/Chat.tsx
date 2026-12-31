import { useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import type { Activity, ChatMessage } from '@ai3d/shared';
import type { Photo } from './photos';
import { Thumbs } from './Scan';
import { Button, styles } from './ui';

interface ChatProps {
  messages: ChatMessage[];
  /** The latest change, shown while the AI is still working. */
  progress?: Activity;
  error: string | null;
  apiKey: string | null;
  setApiKey(key: string | null): Promise<void>;
  onClose(): void;
  /** Reports where the panel starts, so that the scene can move out from behind it. */
  onTop(y: number): void;
}

export function Chat({ messages, progress, error, apiKey, setApiKey, onClose, onTop }: ChatProps) {
  const list = useRef<ScrollViewInstance>(null);
  const started = messages.at(-1)?.at ?? 0;
  return (
    <View style={styles.chat} onLayout={(e) => onTop(e.nativeEvent.layout.y)}>
      <View style={styles.chatHead}>
        <Text style={styles.sheetTitle}>Chat với AI</Text>
        <View style={styles.swatchRow}>
          {apiKey && <TextButton label="Xoá key" onPress={() => void setApiKey(null)} />}
          <TextButton label="Đóng" onPress={onClose} />
        </View>
      </View>
      <ScrollView
        ref={list}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.chatBody}
        onContentSizeChange={() => apiKey && list.current?.scrollToEnd({ animated: false })}
      >
        {!apiKey && <KeyForm save={setApiKey} />}
        {apiKey && !messages.length && <Text style={styles.muted}>Bạn muốn dựng gì? AI sẽ sửa thẳng vào cảnh phía trên.</Text>}
        {messages.map((m) =>
          m.role === 'user' ? (
            <View key={m.id} style={styles.mine}>
              <Text style={styles.message} selectable>{m.text}</Text>
              {!!m.photos && <Text style={styles.muted}>Kèm {m.photos} ảnh</Text>}
            </View>
          ) : (
            <View key={m.id} style={styles.theirs} accessibilityLiveRegion="polite">
              {!!m.text && <Text style={m.state === 'error' ? styles.warn : styles.message} selectable>{m.text}</Text>}
              {m.state === 'running' && (
                <Text style={styles.muted}>{progress && progress.at >= started ? `${progress.summary}…` : 'Đang suy nghĩ…'}</Text>
              )}
              {m.state === 'stopped' && <Text style={styles.muted}>Đã dừng</Text>}
            </View>
          ),
        )}
        {error && <Text style={styles.warn}>{error}</Text>}
      </ScrollView>
    </View>
  );
}

function KeyForm({ save }: { save(key: string): Promise<void> }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => save(value.trim()).catch(() => setError('Không lưu được key trên máy này.'));
  return (
    <View style={styles.block}>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={setValue}
        placeholder="Dán API key Claude (sk-ant-…)"
        placeholderTextColor="#77808f"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel="API key"
        onSubmitEditing={() => value.trim() && void submit()}
      />
      <Button label="Lưu key" primary disabled={!value.trim()} onPress={() => void submit()} />
      {error && <Text style={styles.warn}>{error}</Text>}
      <Text style={styles.body}>
        Chat trong app cần API key của Claude. Key này tính tiền riêng theo lượng dùng, không nằm trong gói Claude Pro hay Max.
      </Text>
      <TextButton label="Lấy key tại platform.claude.com" onPress={() => void Linking.openURL('https://platform.claude.com/settings/keys')} />
      <Text style={styles.muted}>
        {Platform.OS === 'web' ? 'Key được lưu trong trình duyệt này.' : 'Key được lưu trong kho bảo mật của máy.'} Mỗi tin nhắn gửi key qua server của bạn tới Claude; server không lưu key.
      </Text>
    </View>
  );
}

export const REBUILD = 'Dựng lại cảnh trong các ảnh này thành model 3D.';

interface ComposerProps {
  running: boolean;
  photos: Photo[];
  setPhotos(photos: Photo[]): void;
  onFocus(): void;
  onSend(text: string): Promise<boolean>;
  onStop(): void;
}

export function Composer({ running, photos, setPhotos, onFocus, onSend, onStop }: ComposerProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const submit = async () => {
    const message = text.trim() || (photos.length ? REBUILD : '');
    if (!message || sending || running) return;
    setSending(true);
    try {
      if (await onSend(message)) setText('');
    } finally {
      setSending(false);
    }
  };
  return (
    <View>
      {!!photos.length && <View style={styles.attached}><Thumbs photos={photos} setPhotos={setPhotos} /></View>}
      <View style={styles.composer}>
        <TextInput
          style={[styles.input, styles.composerInput]}
          value={text}
          onChangeText={setText}
          onFocus={onFocus}
          placeholder="Nhắn cho AI…"
          placeholderTextColor="#9aa3b2"
          multiline
          rows={1}
          maxLength={8000}
          accessibilityLabel="Tin nhắn cho AI"
        />
        {running
          ? <Button label="Dừng" onPress={onStop} />
          : <Button label="Gửi" primary disabled={sending || (!text.trim() && !photos.length)} onPress={() => void submit()} />}
      </View>
    </View>
  );
}

function TextButton({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.textButton}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}
