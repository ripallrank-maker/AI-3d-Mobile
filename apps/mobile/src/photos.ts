import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

export const MAX_PHOTOS = 8;
/** Enough for the AI to see detail. More only makes the message slower and dearer. */
const LONG_SIDE = 1280;

export interface Photo {
  id: string;
  /** Base64 JPEG. */
  data: string;
}

async function shrink({ uri, width, height }: ImagePicker.ImagePickerAsset): Promise<Photo> {
  const context = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > LONG_SIDE) context.resize(width > height ? { width: LONG_SIDE } : { height: LONG_SIDE });
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.7, base64: true });
  if (!saved.base64) throw new Error('Không đọc được ảnh này.');
  return { id: `${Date.now()}-${Math.random()}`, data: saved.base64.replace(/^data:[^,]*,/, '') };
}

/** Throws with a message for the person. An empty list means that they changed their mind. */
export async function addPhotos(from: 'camera' | 'library', room: number): Promise<Photo[]> {
  if (from === 'camera') {
    const { granted } = await ImagePicker.requestCameraPermissionsAsync();
    if (!granted) throw new Error('App chưa được phép dùng camera. Bạn bật lại trong Cài đặt của máy.');
  }
  const picked = from === 'camera'
    ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'] })
    : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: room });
  const photos: Photo[] = [];
  // One at a time: several full-size photos at once can exhaust the memory of a phone.
  for (const asset of (picked.assets ?? []).slice(0, room)) photos.push(await shrink(asset));
  return photos;
}
