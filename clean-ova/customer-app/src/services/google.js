import Constants, { ExecutionEnvironment } from 'expo-constants';
import { GoogleAuthProvider, getIdToken, signInWithCredential } from 'firebase/auth';
import { auth, AUTH_EMULATOR } from './firebase';

// Expo Go does not contain the native Google Sign-In module; importing it there crashes the app.
// Load it only in a real build (EAS / dev client); Expo Go explains how to get the installed app instead.
export const GoogleSignin = (() => {
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null;
  try {
    const { GoogleSignin: module } = require('@react-native-google-signin/google-signin');
    module.configure({ webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID });
    return module;
  } catch { return null; }
})();

/** True when this build can sign in with Google (installed app, or the local test emulator). */
export const googleAvailable = Boolean(GoogleSignin || AUTH_EMULATOR);

/** Development only: made-up Google accounts the local Firebase Auth emulator accepts. Empty in store builds. */
const EMULATOR_ACCOUNTS = {
  customer: { sub: 'emulator-customer-1', email: 'test.customer@example.com', email_verified: true, name: 'Test Customer' },
  partner: { sub: 'emulator-washer-1', email: 'test.washer@example.com', email_verified: true, name: 'Test Washer' }
};

/**
 * Shows Google's account picker and signs that account in to Firebase.
 * Returns { idToken, name, email } for the server, or null if the person cancelled.
 * `who` only picks the test account on the emulator ('customer' or 'partner').
 */
export async function signInWithGoogle(who = 'customer') {
  let credential;
  if (AUTH_EMULATOR) {
    credential = GoogleAuthProvider.credential(JSON.stringify(EMULATOR_ACCOUNTS[who] || EMULATOR_ACCOUNTS.customer));
  } else {
    if (!GoogleSignin) throw Object.assign(new Error('Google sign-in needs the installed Clean Ova app. Expo Go cannot show the Google account picker.'), { code: 'GOOGLE_UNAVAILABLE' });
    await GoogleSignin.hasPlayServices();
    // Always show the account picker, so a phone with two Google accounts can choose.
    try { await GoogleSignin.signOut(); } catch {}
    const response = await GoogleSignin.signIn();
    if (response?.type === 'cancelled' || !response?.data?.idToken) return null;
    credential = GoogleAuthProvider.credential(response.data.idToken);
  }
  const signed = await signInWithCredential(auth, credential);
  return { idToken: await getIdToken(signed.user, true), name: signed.user.displayName || '', email: signed.user.email || '' };
}

/** A fresh Firebase ID token for the account already signed in (tokens last one hour). */
export const currentIdToken = async () => (auth.currentUser ? getIdToken(auth.currentUser, true) : '');

export async function signOutGoogle() {
  try { await GoogleSignin?.signOut(); } catch {}
  await auth.signOut().catch(() => {});
}

export const isCancelled = error => /cancel/i.test(String(error?.code || error?.message));
