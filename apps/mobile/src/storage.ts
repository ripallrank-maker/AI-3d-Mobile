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
const API_KEY = 'ai3d.apiKey';
const SCENE = 'ai3d.scene';
// The tokens belong in the keychain; browsers do not have one.
const vault = Platform.OS === 'web'
  ? { get: AsyncStorage.getItem, set: AsyncStorage.setItem, remove: AsyncStorage.removeItem }
  : {
      get: (k: string) => SecureStore.getItemAsync(k),
      set: (k: string, v: string) => SecureStore.setItemAsync(k, v),
      remove: (k: string) => SecureStore.deleteItemAsync(k),
    };

const parse = <T,>(s: string | null): T | null => (s ? (JSON.parse(s) as T) : null);

export const loadWorkspace = async () => parse<Workspace>(await vault.get(KEY));
export const saveWorkspace = (w: Workspace) => vault.set(KEY, JSON.stringify(w));

export const loadApiKey = () => vault.get(API_KEY);
export const saveApiKey = (key: string | null) => (key ? vault.set(API_KEY, key) : vault.remove(API_KEY));

/** Only a convenience for offline viewing, so failing to read or write it is fine. */
export const loadScene = async () => parse<SceneDoc>(await AsyncStorage.getItem(SCENE).catch(() => null));
export const saveScene = (d: SceneDoc) => AsyncStorage.setItem(SCENE, JSON.stringify(d)).catch(() => {});
