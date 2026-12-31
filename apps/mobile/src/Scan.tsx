import { useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { ArScan } from '../modules/ar-scan';
import { addPhotos, MAX_PHOTOS, type Photo } from './photos';
import { Button, styles } from './ui';

interface ScanProps {
  photos: Photo[];
  setPhotos(photos: Photo[]): void;
  /** Ask the AI to rebuild what the photos show. */
  onRebuild(): void;
  /** Put a measured mesh into the scene. Throws with a message for the person. */
  onMesh(json: string): Promise<void>;
}

export function Scan({ photos, setPhotos, onRebuild, onMesh }: ScanProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const room = MAX_PHOTOS - photos.length;

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const add = (from: 'camera' | 'library') =>
    void run('Đang xử lý ảnh…', async () => setPhotos([...photos, ...(await addPhotos(from, room))]));
  const measure = () =>
    void run('Đang thêm vào cảnh…', async () => {
      const mesh = await ArScan!.scan();
      if (mesh) await onMesh(mesh);
    });

  return (
    <>
      <Text style={styles.sheetTitle}>Scan cảnh</Text>
      {error && <Text style={styles.warn}>{error}</Text>}
      {busy && <Text style={styles.muted}>{busy}</Text>}
      <View style={styles.block}>
        <Text style={styles.rowTitleText}>Chụp ảnh, AI dựng lại</Text>
        <Text style={styles.body}>
          Chụp 3–{MAX_PHOTOS} ảnh từ nhiều phía. AI dựng thành từng vật thể riêng, sửa tiếp được. Kích thước là ước lượng.
        </Text>
        <Thumbs photos={photos} setPhotos={setPhotos} />
        <View style={styles.swatchRow}>
          <Button label="Chụp ảnh" primary={!photos.length} disabled={!!busy || !room} onPress={() => add('camera')} />
          <Button label="Chọn từ máy" active disabled={!!busy || !room} onPress={() => add('library')} />
        </View>
        {!!photos.length && <Button label={`Dựng lại từ ${photos.length} ảnh`} primary disabled={!!busy} onPress={onRebuild} />}
      </View>
      <View style={styles.block}>
        <Text style={styles.rowTitleText}>Quét bằng camera</Text>
        {ArScan ? (
          <>
            <Text style={styles.body}>
              Đi quanh cảnh, máy tự đo độ sâu và tạo một lưới 3D đúng kích thước thật. Bề mặt thô, là một khối liền. AI có thể dựa vào đó để dựng lại cho đẹp.
            </Text>
            <Button label="Bắt đầu quét" active disabled={!!busy} onPress={measure} />
            <Text style={styles.muted}>
              Chạy trên Google Play Services for AR (ARCore) của Google, theo chính sách quyền riêng tư của Google. Ảnh camera không rời khỏi máy; chỉ lưới 3D được gửi lên server của bạn.
            </Text>
          </>
        ) : (
          <Text style={styles.muted}>Chỉ có trong app Android, trên máy hỗ trợ ARCore đo độ sâu.</Text>
        )}
      </View>
    </>
  );
}

/** Tap a photo to take it out. */
export function Thumbs({ photos, setPhotos }: Pick<ScanProps, 'photos' | 'setPhotos'>) {
  if (!photos.length) return null;
  return (
    <ScrollView horizontal keyboardShouldPersistTaps="handled" style={styles.thumbs} contentContainerStyle={styles.swatchRow}>
      {photos.map((p, i) => (
        <Pressable
          key={p.id}
          accessibilityRole="button"
          accessibilityLabel={`Bỏ ảnh ${i + 1}`}
          onPress={() => setPhotos(photos.filter((o) => o !== p))}
        >
          <Image source={{ uri: `data:image/jpeg;base64,${p.data}` }} style={styles.thumb} />
          <Text style={styles.thumbX}>×</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
