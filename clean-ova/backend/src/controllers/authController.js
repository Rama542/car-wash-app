import { db } from '../config/db.js';
import { admin, firebaseConfigured } from '../config/firebase.js';
import { tokenFor } from '../middleware/auth.js';
import { normalizePhone } from '../utils/washer.js';

const adminEmails = () => new Set((process.env.ADMIN_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
const forbidden = message => Object.assign(new Error(message), { status: 403 });

export async function firebaseLogin(req, res, next) {
  try {
    if (!firebaseConfigured) return res.status(503).json({ error: 'Firebase Admin is not configured' });
    const { firebase_id_token, app_role, fcm_token } = req.body;
    const decoded = await admin.auth().verifyIdToken(firebase_id_token);
    const email = String(decoded.email || '').toLowerCase();

    if (app_role === 'admin') {
      if (!adminEmails().has(email)) throw forbidden('This account is not an admin');
      return res.json({ token: tokenFor({ role: 'admin', email }, '8h'), role: 'admin' });
    }

    if (app_role === 'staff') {
      let [[staff]] = await db.execute('SELECT * FROM staff WHERE firebase_uid=?', [decoded.uid]);
      if (!staff && email) [[staff]] = await db.execute('SELECT * FROM staff WHERE email=?', [email]);
      if (!staff) throw forbidden('No washer account is linked to this sign-in. Register as a washer first.');
      if (staff.approval_status === 'merged') throw forbidden('This washer account has been merged into another account.');
      if (staff.approval_status === 'pending' || staff.status !== 'active') throw forbidden('Your washer registration is pending owner approval.');
      return res.json({ token: tokenFor({ role: 'staff', id: staff.id, email: staff.email }, '7d'), role: 'staff', profile: staff });
    }

    const phone = normalizePhone(decoded.phone_number) ? `+91${normalizePhone(decoded.phone_number)}` : (decoded.phone_number || null);
    let [[user]] = await db.execute(
      'SELECT * FROM users WHERE google_uid=? OR (email IS NOT NULL AND email=?) OR (phone IS NOT NULL AND phone=?) ORDER BY (google_uid=?) DESC LIMIT 1',
      [decoded.uid, email || null, phone, decoded.uid]
    );
    if (user) {
      await db.execute(
        'UPDATE users SET name=COALESCE(?,name),email=COALESCE(?,email),phone=COALESCE(?,phone),google_uid=?,is_phone_verified=?,fcm_token=COALESCE(?,fcm_token) WHERE id=?',
        [decoded.name || null, email || null, phone, decoded.uid, Boolean(phone), fcm_token || null, user.id]
      );
      [[user]] = await db.execute('SELECT * FROM users WHERE id=?', [user.id]);
    } else {
      const [result] = await db.execute(
        'INSERT INTO users(name,email,phone,google_uid,is_phone_verified,fcm_token) VALUES(?,?,?,?,?,?)',
        [decoded.name || null, email || null, phone, decoded.uid, Boolean(phone), fcm_token || null]
      );
      [[user]] = await db.execute('SELECT * FROM users WHERE id=?', [result.insertId]);
    }
    res.json({
      token: tokenFor({ role: 'customer', id: user.id }, '15d'),
      role: 'customer',
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone },
      is_new_user: !user.name
    });
  } catch (error) { next(error); }
}

export async function verifyPhoneToken(req, res, next) {
  req.body = { ...req.body, app_role: 'customer' };
  return firebaseLogin(req, res, next);
}
