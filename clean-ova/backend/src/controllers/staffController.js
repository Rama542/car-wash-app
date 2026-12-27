import { db } from '../config/db.js';
import { firebaseConfigured } from '../config/firebase.js';
import { notify } from '../utils/fcm.js';
import { normalizePhone } from '../utils/washer.js';
import { constantTimeEqual, START_OTP_ATTEMPT_LIMIT, startOtpLockMinutes, validStartOtp } from '../utils/otp.js';
import { STAFF_JOBS_CONFIRMED, STAFF_JOBS_SELECT } from '../utils/staffJobs.js';
import { sniffImageType, storePhoto } from '../services/photoStorage.js';
import { releaseWasherInFirestore, reserveWasherInFirestore } from '../services/washerRegistry.js';
import { verifiedEmail, verifyFirebaseToken } from './authController.js';

const conflict = message => Object.assign(new Error(message), { status: 409 });
const unprocessable = message => Object.assign(new Error(message), { status: 422 });

// Each upload replaces that phase's photos (so a retried request never duplicates them),
// and a job needs at least MIN_PHOTOS_PER_PHASE before and after photos to be completed.
export const MAX_PHOTOS_PER_PHASE = 8;
export const MIN_PHOTOS_PER_PHASE = 4;
// A washer's GPS is written at most this often; extra pings are acknowledged but dropped.
export const LOCATION_MIN_INTERVAL_MS = 5000;
const lastLocationWrite = new Map();

export async function jobs(req, res, next) {
  try {
    const wanted = { upcoming: 'assigned', in_progress: 'in_progress', completed: 'completed' }[req.query.status] || 'assigned';
    const order = wanted === 'completed' ? 'b.booking_date DESC,b.time_slot DESC LIMIT 100' : 'b.booking_date,b.time_slot';
    const [rows] = await db.execute(`${STAFF_JOBS_SELECT} WHERE b.staff_id=? AND b.job_status=? AND ${STAFF_JOBS_CONFIRMED} ORDER BY ${order}`, [req.user.id, wanted]);
    res.json(rows);
  } catch (error) { next(error); }
}

export async function profile(req, res, next) {
  try {
    const [[row]] = await db.execute('SELECT id,name,email,phone,status,approval_status,area,vehicle FROM staff WHERE id=?', [req.user.id]);
    if (!row) return res.status(404).json({ error: 'Staff account not found' });
    res.json(row);
  } catch (error) { next(error); }
}

export async function registerWasher(req, res, next) {
  let connection;
  let firestoreReserved = false;
  let registration = null;
  try {
    if (!firebaseConfigured) return res.status(503).json({ error: 'Firebase Admin is not configured on the server.' });
    const decoded = await verifyFirebaseToken(req.body.firebase_id_token);
    if (!decoded?.uid) throw Object.assign(new Error('Your sign-in has expired or is invalid. Please sign in again.'), { status: 401 });

    // A phone number Firebase verified by SMS wins; a typed number may not differ from it,
    // so nobody can squat another washer's mobile number.
    const signedInPhone = normalizePhone(decoded.phone_number);
    const typedPhone = normalizePhone(req.body.phone);
    if (signedInPhone && typedPhone && signedInPhone !== typedPhone) throw unprocessable('Use the same mobile number you signed in with.');
    const phone = signedInPhone || typedPhone;
    if (!phone) throw unprocessable('Enter a valid 10-digit Indian mobile number.');

    const signedInEmail = verifiedEmail(decoded);
    const typedEmail = String(req.body.email || '').trim().toLowerCase();
    if (signedInEmail && typedEmail && signedInEmail !== typedEmail) throw unprocessable('Use the same email you signed in with.');
    const email = signedInEmail || typedEmail || String(decoded.email || '').trim().toLowerCase();
    if (!email || email.length > 190 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw unprocessable('A valid email is required for your washer account.');
    const name = String(req.body.name || decoded.name || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 120) throw unprocessable('Enter your full name.');
    const area = String(req.body.area || '').trim().slice(0, 100);
    const vehicle = ['scooter', 'bike', 'bicycle'].includes(req.body.vehicle) ? req.body.vehicle : 'bike';
    registration = { uid: decoded.uid, phone };

    // Re-registering must not touch Firestore: that would reset an approved washer to "pending".
    const [[existing]] = await db.execute('SELECT id,name,email,phone,status,approval_status FROM staff WHERE firebase_uid=?', [decoded.uid]);
    if (existing) return res.json({ success: true, alreadyRegistered: true, staff: existing });

    await reserveWasherInFirestore({ uid: decoded.uid, name, phone, email, area, vehicle, status: 'pending' });
    firestoreReserved = true;

    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[byUid]] = await connection.execute('SELECT id,name,email,phone,status,approval_status FROM staff WHERE firebase_uid=?', [decoded.uid]);
    if (byUid) {
      await connection.commit();
      firestoreReserved = false;
      return res.json({ success: true, alreadyRegistered: true, staff: byUid });
    }
    const [[claim]] = await connection.execute('SELECT staff_id FROM washer_phone_claims WHERE phone=?', [phone]);
    if (claim && claim.staff_id) throw conflict('This mobile number is already registered to another washer.');
    const [[byEmail]] = await connection.execute('SELECT id FROM staff WHERE email=?', [email]);
    if (byEmail) throw conflict('This email is already registered to another washer.');

    await connection.execute('INSERT INTO washer_phone_claims(phone,firebase_uid,created_by,note) VALUES(?,?,?,?)', [phone, decoded.uid, email, 'washer registration']);
    const [result] = await connection.execute(
      'INSERT INTO staff(name,email,phone,firebase_uid,status,approval_status,area,vehicle) VALUES(?,?,?,?,?,?,?,?)',
      [name, email, phone, decoded.uid, 'inactive', 'pending', area || null, vehicle]
    );
    await connection.execute('UPDATE washer_phone_claims SET staff_id=? WHERE phone=?', [result.insertId, phone]);
    await connection.commit();
    res.status(201).json({
      success: true,
      staff: { id: result.insertId, name, email, phone, area: area || null, vehicle, status: 'inactive', approval_status: 'pending' }
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (firestoreReserved && registration) await releaseWasherInFirestore(registration).catch(() => {});
    if (error?.code === 'ER_DUP_ENTRY') return next(conflict('This mobile number or email is already registered to another washer.'));
    next(error);
  } finally {
    connection?.release();
  }
}

export async function updateLocation(req, res, next) {
  try {
    const now = Date.now();
    const last = lastLocationWrite.get(req.user.id) || 0;
    if (now - last < LOCATION_MIN_INTERVAL_MS) return res.json({ success: true, throttled: true });
    if (lastLocationWrite.size > 10000) lastLocationWrite.clear();
    lastLocationWrite.set(req.user.id, now);
    await db.execute('UPDATE staff SET current_location_lat=?,current_location_lng=? WHERE id=?', [req.body.latitude, req.body.longitude, req.user.id]);
    res.json({ success: true });
  } catch (error) { next(error); }
}

export async function verifyStartOtp(req, res, next) {
  let connection;
  try {
    const entered = String(req.body.entered_otp || '').trim();
    if (!validStartOtp(entered)) return res.status(422).json({ error: 'Enter the 4-digit OTP shown by the customer.' });

    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[booking]] = await connection.execute(
      'SELECT id,start_otp,otp_failed_attempts,otp_locked_until,job_status,booking_state,payment_status FROM bookings WHERE id=? AND staff_id=? FOR UPDATE',
      [req.body.booking_id, req.user.id]
    );
    if (!booking) {
      await connection.rollback();
      return res.status(404).json({ error: 'This job is not assigned to you.' });
    }
    if (booking.otp_locked_until && new Date(booking.otp_locked_until).getTime() > Date.now()) {
      await connection.rollback();
      const minutes = Math.max(1, Math.ceil((new Date(booking.otp_locked_until).getTime() - Date.now()) / 60000));
      return res.status(429).json({ error: `Too many incorrect OTPs. Try again after ${minutes} minute(s).`, attemptsLeft: 0 });
    }
    if (booking.job_status !== 'assigned') {
      await connection.rollback();
      return res.status(409).json({ error: 'This job is not waiting to start.' });
    }
    if (booking.booking_state !== 'confirmed' || !['PAID', 'SUCCESS'].includes(String(booking.payment_status || '').toUpperCase())) {
      await connection.rollback();
      return res.status(409).json({ error: 'Payment for this job is not verified yet.' });
    }

    if (!constantTimeEqual(entered, booking.start_otp)) {
      // The counter is per booking and only a correct OTP resets it; it never resets when a lock expires.
      const attempts = Number(booking.otp_failed_attempts || 0) + 1;
      const lockMinutes = startOtpLockMinutes(attempts);
      const lockedUntil = lockMinutes ? new Date(Date.now() + lockMinutes * 60 * 1000) : null;
      await connection.execute('UPDATE bookings SET otp_failed_attempts=?,otp_locked_until=? WHERE id=?', [attempts, lockedUntil, booking.id]);
      await connection.commit();
      // 400, not 401: the app treats 401 as an ended session and would sign the washer out.
      return res.status(lockedUntil ? 429 : 400).json({
        error: lockedUntil
          ? `Too many incorrect OTPs. Try again after ${lockMinutes} minutes.`
          : `Incorrect OTP. ${START_OTP_ATTEMPT_LIMIT - attempts} attempt(s) left.`,
        attemptsLeft: Math.max(0, START_OTP_ATTEMPT_LIMIT - attempts)
      });
    }

    await connection.execute(
      "UPDATE bookings SET job_status='in_progress',otp_verified_at=NOW(),otp_failed_attempts=0,otp_locked_until=NULL WHERE id=?",
      [booking.id]
    );
    await connection.commit();
    res.json({ success: true, job_status: 'in_progress' });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    connection?.release();
  }
}

export async function uploadPhotos(req, res, next) {
  try {
    const { phase } = req.body;
    const bookingId = /^\d{1,15}$/.test(String(req.body.booking_id ?? '')) ? Number(req.body.booking_id) : 0;
    if (!bookingId || !['before', 'after'].includes(phase) || !req.files?.length) return res.status(422).json({ error: 'phase and at least one photo required' });
    // Trust the file's bytes, not the client's Content-Type or filename.
    if (req.files.some(file => !sniffImageType(file.buffer))) return res.status(422).json({ error: 'Only photos can be uploaded.' });
    const column = phase === 'before' ? 'before_photos' : 'after_photos';
    const [[booking]] = await db.execute(
      "SELECT id FROM bookings WHERE id=? AND staff_id=? AND job_status='in_progress'",
      [bookingId, req.user.id]
    );
    if (!booking) return res.status(404).json({ error: 'Start the job with the customer OTP before uploading photos.' });
    if (req.files.length > MAX_PHOTOS_PER_PHASE) {
      return res.status(422).json({ error: `Upload at most ${MAX_PHOTOS_PER_PHASE} ${phase} photos.` });
    }
    const urls = [];
    for (const file of req.files) urls.push(await storePhoto({ bookingId, phase, file }));
    const [updated] = await db.execute(`UPDATE bookings SET ${column}=CAST(? AS JSON) WHERE id=? AND staff_id=? AND job_status='in_progress'`, [JSON.stringify(urls), bookingId, req.user.id]);
    if (!updated.affectedRows) return res.status(409).json({ error: 'This job is no longer in progress.' });
    res.json({ urls });
  } catch (error) { next(error); }
}

export async function complete(req, res, next) {
  try {
    const [result] = await db.execute("UPDATE bookings SET job_status='completed',staff_remarks=? WHERE id=? AND staff_id=? AND job_status='in_progress' AND COALESCE(JSON_LENGTH(before_photos),0)>=? AND COALESCE(JSON_LENGTH(after_photos),0)>=?",
      [req.body.staff_remarks || null, req.body.booking_id, req.user.id, MIN_PHOTOS_PER_PHASE, MIN_PHOTOS_PER_PHASE]
    );
    if (!result.affectedRows) {
      const [[job]] = await db.execute('SELECT job_status, COALESCE(JSON_LENGTH(before_photos),0) AS before_count, COALESCE(JSON_LENGTH(after_photos),0) AS after_count FROM bookings WHERE id=? AND staff_id=?', [req.body.booking_id, req.user.id]);
      if (job?.job_status === 'completed') return res.json({ success: true, alreadyCompleted: true });
      if (job?.job_status === 'in_progress') return res.status(422).json({ error: `Upload at least ${MIN_PHOTOS_PER_PHASE} before and ${MIN_PHOTOS_PER_PHASE} after photos to complete the job.` });
      return res.status(400).json({ error: 'Job cannot be completed' });
    }
    const [[row]] = await db.execute('SELECT u.fcm_token FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.id=?', [req.body.booking_id]);
    notify(row?.fcm_token, 'Your car wash is complete! Check before/after pictures.').catch(console.error);
    res.json({ success: true });
  } catch (error) { next(error); }
}
