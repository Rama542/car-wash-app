import { db } from '../config/db.js';
import { admin, firebaseConfigured } from '../config/firebase.js';
import { adminEmails, tokenFor } from '../middleware/auth.js';
import { normalizePhone } from '../utils/washer.js';
import { deleteCustomerAccount, deleteStaffAccount } from '../services/accountDeletion.js';

const forbidden = message => Object.assign(new Error(message), { status: 403 });
const INVALID_SIGN_IN = 'Your sign-in has expired or is invalid. Please sign in again.';

/**
 * Verifies a Firebase ID token, rejecting revoked tokens and disabled accounts.
 * Returns the decoded token or null.
 */
export async function verifyFirebaseToken(idToken) {
  try { return await admin.auth().verifyIdToken(idToken, true); }
  catch { return null; }
}

/**
 * Only an email Firebase has verified proves mailbox ownership. Anyone can create a
 * Firebase email/password account for someone else's address, so an unverified email
 * must never be used to find an admin, washer or customer account.
 */
export const verifiedEmail = decoded => (decoded?.email && decoded.email_verified === true ? String(decoded.email).trim().toLowerCase() : '');

/** Firebase only sets phone_number after an SMS-verified phone sign-in. */
export const verifiedPhone = decoded => {
  const normalized = normalizePhone(decoded?.phone_number);
  return normalized ? `+91${normalized}` : null;
};

// Only the columns the apps use; never echo firebase_uid, GPS, merge bookkeeping, etc.
const staffProfile = staff => ({
  id: staff.id, name: staff.name, email: staff.email, phone: staff.phone,
  status: staff.status, approval_status: staff.approval_status, area: staff.area ?? null, vehicle: staff.vehicle
});

export async function firebaseLogin(req, res, next) {
  try {
    if (!firebaseConfigured) return res.status(503).json({ error: 'Firebase Admin is not configured' });
    const { firebase_id_token, app_role, fcm_token } = req.body;
    const decoded = await verifyFirebaseToken(firebase_id_token);
    if (!decoded?.uid) return res.status(401).json({ error: INVALID_SIGN_IN });
    const email = verifiedEmail(decoded);

    if (app_role === 'admin') {
      if (!email || !adminEmails().has(email)) throw forbidden('This account is not an admin');
      return res.json({ token: tokenFor({ role: 'admin', email }, '8h'), role: 'admin' });
    }

    if (app_role === 'staff') {
      let [[staff]] = await db.execute('SELECT * FROM staff WHERE firebase_uid=?', [decoded.uid]);
      if (!staff && email) {
        [[staff]] = await db.execute('SELECT * FROM staff WHERE email=?', [email]);
        // A washer row already bound to another Firebase account cannot be claimed by email alone.
        if (staff?.firebase_uid && staff.firebase_uid !== decoded.uid) staff = undefined;
      }
      if (!staff) throw forbidden('No washer account is linked to this sign-in. Register as a washer first.');
      if (staff.approval_status === 'merged') throw forbidden('This washer account has been merged into another account.');
      if (staff.approval_status === 'suspended') throw forbidden('This washer account is suspended. Contact the owner.');
      if (staff.approval_status !== 'approved' || staff.status !== 'active') throw forbidden('Your washer registration is pending owner approval.');
      return res.json({ token: tokenFor({ role: 'staff', id: Number(staff.id), email: staff.email }, '7d'), role: 'staff', profile: staffProfile(staff) });
    }

    const phone = verifiedPhone(decoded);
    let [[user]] = await db.execute(
      'SELECT * FROM users WHERE google_uid=? OR (email IS NOT NULL AND email=?) OR (phone IS NOT NULL AND phone=?) ORDER BY (google_uid=?) DESC LIMIT 1',
      [decoded.uid, email || null, phone, decoded.uid]
    );
    const name = typeof decoded.name === 'string' ? decoded.name.trim().slice(0, 120) || null : null;
    try {
      if (user) {
        await db.execute(
          'UPDATE users SET name=COALESCE(?,name),email=COALESCE(?,email),phone=COALESCE(?,phone),google_uid=?,is_phone_verified=(is_phone_verified OR ?),fcm_token=COALESCE(?,fcm_token) WHERE id=?',
          [name, email || null, phone, decoded.uid, Boolean(phone), fcm_token || null, user.id]
        );
        [[user]] = await db.execute('SELECT * FROM users WHERE id=?', [user.id]);
      } else {
        const [result] = await db.execute(
          'INSERT INTO users(name,email,phone,google_uid,is_phone_verified,fcm_token) VALUES(?,?,?,?,?,?)',
          [name, email || null, phone, decoded.uid, Boolean(phone), fcm_token || null]
        );
        [[user]] = await db.execute('SELECT * FROM users WHERE id=?', [result.insertId]);
      }
    } catch (error) {
      if (error?.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'This phone number or email is already linked to another account.' });
      throw error;
    }
    res.json({
      token: tokenFor({ role: 'customer', id: Number(user.id) }, '15d'),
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

/** DELETE /api/auth/account: the signed-in customer or washer deletes their own account. */
export async function deleteAccount(req, res, next) {
  try {
    const { role, id } = req.user;
    const result = role === 'staff' ? await deleteStaffAccount(id) : await deleteCustomerAccount(id);
    res.json({ deleted: true, already_deleted: !result.deleted });
  } catch (error) {
    if (error?.code === 'ACCOUNT_DELETE_BLOCKED') return res.status(409).json({ error: error.message, code: error.code });
    next(error);
  }
}
