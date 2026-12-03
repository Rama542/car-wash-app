import { admin, firebaseConfigured } from '../config/firebase.js';

const FCM_TIMEOUT_MS = 10000;

/** Sends a push notification. Never throws for a bad token and never waits longer than 10 s. */
export async function notify(token, body) {
  if (!firebaseConfigured || !token) return;
  let timer;
  try {
    await Promise.race([
      admin.messaging().send({ token, notification: { title: 'Clean Ova', body } }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('FCM send timed out')), FCM_TIMEOUT_MS); })
    ]);
  } catch (error) {
    // Stale or invalid device tokens are routine; log the code only, never the token.
    console.error('Push notification failed:', error.code || error.message);
  } finally {
    clearTimeout(timer);
  }
}
