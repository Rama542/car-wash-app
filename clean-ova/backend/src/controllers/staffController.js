import { db } from '../config/db.js';
import { admin, firebaseConfigured } from '../config/firebase.js';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { r2 } from '../config/r2.js';
import { notify } from '../utils/fcm.js';
import { normalizePhone } from '../utils/washer.js';
import { constantTimeEqual, START_OTP_ATTEMPT_LIMIT, START_OTP_LOCK_MINUTES, validStartOtp } from '../utils/otp.js';
import { STAFF_JOBS_SELECT } from '../utils/staffJobs.js';
import { releaseWasherInFirestore, reserveWasherInFirestore } from '../services/washerRegistry.js';

const conflict = message => Object.assign(new Error(message), { status: 409 });
const unprocessable = message => Object.assign(new Error(message), { status: 422 });

export async function jobs(req, res, next) {
  try {
    const wanted = { upcoming: 'assigned', in_progress: 'in_progress', completed: 'completed' }[req.query.status] || 'assigned';
    const [rows] = await db.execute(`${STAFF_JOBS_SELECT} WHERE b.staff_id=? AND b.job_status=? ORDER BY b.booking_date,time_slot`, [req.user.id, wanted]);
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
    const decoded = await admin.auth().verifyIdToken(req.body.firebase_id_token);
    const phone = normalizePhone(req.body.phone || decoded.phone_number);
    if (!phone) throw unprocessable('Enter a valid 10-digit Indian mobile number.');
    const email = String(req.body.email || decoded.email || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw unprocessable('A valid email is required for your washer account.');
    const name = String(req.body.name || decoded.name || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 120) throw unprocessable('Enter your full name.');
    const area = String(req.body.area || '').trim().slice(0, 100);
    const vehicle = ['scooter', 'bike', 'bicycle'].includes(req.body.vehicle) ? req.body.vehicle : 'bike';
    registration = { uid: decoded.uid, phone };

    await reserveWasherInFirestore({ uid: decoded.uid, name, phone, email, area, vehicle, status: 'pending' });
    firestoreReserved = true;

    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[byUid]] = await connection.execute('SELECT id,name,email,phone,status,approval_status FROM staff WHERE firebase_uid=?', [decoded.uid]);
    if (byUid) {
      await connection.commit();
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
    if (connection) await connection.rollback();
    if (firestoreReserved && registration) await releaseWasherInFirestore(registration).catch(() => {});
    next(error);
  } finally {
    connection?.release();
  }
}

export async function updateLocation(req, res, next) {
  try {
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
      return res.status(429).json({ error: 'Too many incorrect OTPs. Try again after 10 minutes.', attemptsLeft: 0 });
    }
    if (booking.job_status !== 'assigned') {
      await connection.rollback();
      return res.status(409).json({ error: 'This job is not waiting to start.' });
    }
    if (booking.booking_state !== 'confirmed' || !['paid', 'SUCCESS'].includes(String(booking.payment_status || '').toUpperCase())) {
      await connection.rollback();
      return res.status(409).json({ error: 'Payment for this job is not verified yet.' });
    }

    if (!constantTimeEqual(entered, booking.start_otp)) {
      const attempts = Number(booking.otp_failed_attempts || 0) + 1;
      const lockedUntil = attempts >= START_OTP_ATTEMPT_LIMIT ? new Date(Date.now() + START_OTP_LOCK_MINUTES * 60 * 1000) : null;
      await connection.execute('UPDATE bookings SET otp_failed_attempts=?,otp_locked_until=? WHERE id=?', [attempts, lockedUntil, booking.id]);
      await connection.commit();
      return res.status(lockedUntil ? 429 : 401).json({
        error: lockedUntil
          ? 'Too many incorrect OTPs. Try again after 10 minutes.'
          : `Incorrect OTP. ${START_OTP_ATTEMPT_LIMIT - attempts} attempt(s) left.`,
        attemptsLeft: Math.max(0, START_OTP_ATTEMPT_LIMIT - attempts)
      });
    }

    await connection.execute(
      'UPDATE bookings SET job_status="in_progress",otp_verified_at=NOW(),otp_failed_attempts=0,otp_locked_until=NULL WHERE id=?',
      [booking.id]
    );
    await connection.commit();
    res.json({ success: true, job_status: 'in_progress' });
  } catch (error) {
    if (connection) await connection.rollback();
    next(error);
  } finally {
    connection?.release();
  }
}

export async function uploadPhotos(req, res, next) {
  try {
    const { booking_id, phase } = req.body;
    if (!['before', 'after'].includes(phase) || !req.files?.length) return res.status(422).json({ error: 'phase and at least one photo required' });
    const [[booking]] = await db.execute('SELECT id FROM bookings WHERE id=? AND staff_id=?', [booking_id, req.user.id]);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    const urls = [];
    for (const file of req.files) {
      const key = `bookings/${booking_id}/${phase}/${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      await r2.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key, Body: file.buffer, ContentType: file.mimetype }));
      urls.push(`${process.env.R2_PUBLIC_DOMAIN.replace(/\/$/, '')}/${key}`);
    }
    await db.execute(`UPDATE bookings SET ${phase}_photos=JSON_MERGE_PRESERVE(COALESCE(${phase}_photos,JSON_ARRAY()),CAST(? AS JSON)) WHERE id=?`, [JSON.stringify(urls), booking_id]);
    res.json({ urls });
  } catch (error) { next(error); }
}

export async function complete(req, res, next) {
  try {
    const [result] = await db.execute('UPDATE bookings SET job_status="completed",staff_remarks=? WHERE id=? AND staff_id=? AND job_status="in_progress"', [req.body.staff_remarks || null, req.body.booking_id, req.user.id]);
    if (!result.affectedRows) return res.status(400).json({ error: 'Job cannot be completed' });
    const [[row]] = await db.execute('SELECT u.fcm_token FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.id=?', [req.body.booking_id]);
    notify(row?.fcm_token, 'Your car wash is complete! Check before/after pictures.').catch(console.error);
    res.json({ success: true });
  } catch (error) { next(error); }
}
