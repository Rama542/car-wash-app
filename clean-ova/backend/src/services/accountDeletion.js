import { db, beginReadCommitted } from '../config/db.js';
import { admin, firebaseConfigured } from '../config/firebase.js';
import { clearAuthCache } from '../middleware/auth.js';
import { deletePhotos } from './photoStorage.js';
import { releaseWasherInFirestore } from './washerRegistry.js';

/*
 * Account deletion, as Google Play and the App Store require.
 *
 * Removed: name, phone, email, sign-in links, push token, addresses, contact numbers, map
 * locations, number plates, job photos, and the Firebase sign-in account.
 * Kept, with no personal details: amounts, dates and booking codes of past
 * bookings and payments, which Indian tax law requires the business to keep.
 * Each users/staff row stays (emptied, marked deleted_at) so those records stay linked.
 *
 * Deletion is refused while a paid wash is still due or a payment is in
 * progress, so nobody loses money or a booked wash by accident.
 */

const blocked = message => Object.assign(new Error(message), { status: 409, code: 'ACCOUNT_DELETE_BLOCKED' });
const REMOVED_ADDRESS = '[deleted]';

const photoUrls = rows => rows.flatMap(row => [row.before_photos, row.after_photos])
  .map(value => (typeof value === 'string' ? safeJson(value) : value))
  .flatMap(value => (Array.isArray(value) ? value : []))
  .filter(url => typeof url === 'string');

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function deleteFirebaseUser(uid) {
  if (!uid || !firebaseConfigured) return;
  try { await admin.auth().deleteUser(uid); }
  catch (error) {
    // Already gone is fine; anything else is logged and the deletion still stands.
    if (error?.code !== 'auth/user-not-found') console.error('firebase user delete failed', error?.code || error?.message);
  }
}

export async function deleteCustomerAccount(userId) {
  const connection = await db.getConnection();
  let uid = null;
  let photos = [];
  try {
    await beginReadCommitted(connection);
    const [[user]] = await connection.execute('SELECT id,google_uid,deleted_at FROM users WHERE id=? FOR UPDATE', [userId]);
    if (!user || user.deleted_at) { await connection.rollback(); return { deleted: false }; }

    const [[due]] = await connection.execute(
      `SELECT booking_code FROM bookings
        WHERE user_id=? AND booking_state='confirmed' AND payment_status='paid' AND job_status IN ('assigned','in_progress')
        ORDER BY starts_at LIMIT 1`, [userId]);
    if (due) throw blocked(`You have a paid wash (${due.booking_code}) that is not finished yet. You can delete your account after it is done, or contact us to cancel it.`);
    const [[paying]] = await connection.execute(
      `SELECT p.id FROM payments p WHERE p.user_id=? AND p.payment_status IN ('CREATED','PENDING','LAUNCHED','PROCESSING') AND p.expires_at > NOW() LIMIT 1`, [userId]);
    if (paying) throw blocked('A payment is still in progress. Please try again in 15 minutes.');

    const [bookings] = await connection.execute('SELECT before_photos,after_photos FROM bookings WHERE user_id=?', [userId]);
    photos = photoUrls(bookings);

    // Unpaid slot holds are released so the slot frees up for others.
    await connection.execute(
      "UPDATE bookings SET booking_state='cancelled', job_status='cancelled', payment_hold_until=NULL WHERE user_id=? AND booking_state='reserved'", [userId]);
    await connection.execute(
      `UPDATE bookings SET address=?, contact_phone=NULL, customer_lat=NULL, customer_lng=NULL, registration_plate=NULL, car_model=NULL,
              start_otp=NULL, before_photos=NULL, after_photos=NULL, staff_remarks=NULL WHERE user_id=?`, [REMOVED_ADDRESS, userId]);
    // Provider callbacks can carry the payer's phone or email: keep only that they happened.
    await connection.execute(
      `UPDATE payment_webhook_events e JOIN payments p ON p.id=e.payment_id SET e.payload=JSON_OBJECT('redacted', TRUE) WHERE p.user_id=?`, [userId]);
    await connection.execute(
      `UPDATE payment_attempts a JOIN payments p ON p.id=a.payment_id SET a.return_payload=NULL WHERE p.user_id=?`, [userId]);
    await connection.execute(
      'UPDATE users SET name=NULL,email=NULL,phone=NULL,google_uid=NULL,fcm_token=NULL,is_phone_verified=FALSE,deleted_at=NOW() WHERE id=?', [userId]);
    await connection.commit();
    uid = user.google_uid;
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
  clearAuthCache('customer', userId);
  await deleteFirebaseUser(uid);
  await deletePhotos(photos);
  return { deleted: true };
}

export async function deleteStaffAccount(staffId) {
  const connection = await db.getConnection();
  let washer = null;
  try {
    await beginReadCommitted(connection);
    const [[row]] = await connection.execute('SELECT id,firebase_uid,phone,deleted_at FROM staff WHERE id=? FOR UPDATE', [staffId]);
    if (!row || row.deleted_at) { await connection.rollback(); return { deleted: false }; }
    const [[{ open }]] = await connection.execute(
      "SELECT COUNT(*) AS open FROM bookings WHERE staff_id=? AND booking_state<>'cancelled' AND job_status IN ('assigned','in_progress')", [staffId]);
    if (Number(open) > 0) throw blocked(`You still have ${open} job(s) assigned. Ask the owner to reassign them, then delete your account.`);

    await connection.execute('DELETE FROM washer_phone_claims WHERE staff_id=?', [staffId]);
    // email is NOT NULL UNIQUE and phone NOT NULL, so they get placeholders that identify no one.
    await connection.execute(
      `UPDATE staff SET name='Deleted washer', email=CONCAT('deleted-', id, '@deleted.invalid'), phone='', firebase_uid=NULL,
              area=NULL, current_location_lat=NULL, current_location_lng=NULL, status='inactive', approval_status='suspended',
              deleted_at=NOW() WHERE id=?`, [staffId]);
    await connection.commit();
    washer = row;
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
  clearAuthCache('staff', staffId);
  if (washer.firebase_uid) {
    await releaseWasherInFirestore({ uid: washer.firebase_uid, phone: washer.phone }).catch(error => console.error('firestore washer release failed', error?.code || error?.message));
    if (firebaseConfigured) await admin.firestore().doc(`users/${washer.firebase_uid}`).delete().catch(() => {});
  }
  await deleteFirebaseUser(washer.firebase_uid);
  return { deleted: true };
}
