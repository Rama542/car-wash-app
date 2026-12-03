import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

// The backend session token lives in the OS keystore (expo-secure-store works in Expo Go and builds).
// Older versions kept it in plain-text AsyncStorage under the same key; it is moved once, then deleted.
export async function loadToken(key) {
  try {
    const saved = await SecureStore.getItemAsync(key);
    if (saved) return saved;
  } catch {}
  try {
    const legacy = await AsyncStorage.getItem(key);
    if (!legacy) return null;
    try { await SecureStore.setItemAsync(key, legacy); await AsyncStorage.removeItem(key); } catch {}
    return legacy;
  } catch { return null; }
}

export async function saveToken(key, token) {
  await SecureStore.setItemAsync(key, String(token));
  await AsyncStorage.removeItem(key).catch(() => {});
}

export async function clearToken(key) {
  await Promise.allSettled([SecureStore.deleteItemAsync(key), AsyncStorage.removeItem(key)]);
}
