import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { SceneDoc } from '@ai3d/shared';

export interface Workspace {
  server: string;
  editToken: string;
  viewToken: string;
}

const KEY = 'ai3d.workspace';
const SCENE = 'ai3d.scene';
// The tokens belong in the keychain; browsers do not have one.
const vault = Platform.OS === 'web'
  ? { get: () => AsyncStorage.getItem(KEY), set: (v: string) => AsyncStorage.setItem(KEY, v) }
  : { get: () => SecureStore.getItemAsync(KEY), set: (v: string) => SecureStore.setItemAsync(KEY, v) };

const parse = <T,>(s: string | null): T | null => (s ? (JSON.parse(s) as T) : null);

export const loadWorkspace = async () => parse<Workspace>(await vault.get());
export const saveWorkspace = (w: Workspace) => vault.set(JSON.stringify(w));

/** Only a convenience for offline viewing, so failing to read or write it is fine. */
export const loadScene = async () => parse<SceneDoc>(await AsyncStorage.getItem(SCENE).catch(() => null));
export const saveScene = (d: SceneDoc) => AsyncStorage.setItem(SCENE, JSON.stringify(d)).catch(() => {});
