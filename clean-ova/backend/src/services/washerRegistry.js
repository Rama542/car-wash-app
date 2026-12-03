import { admin, firebaseConfigured } from '../config/firebase.js';
import { washerDocId } from '../utils/washer.js';

const store = () => (firebaseConfigured ? admin.firestore() : null);
const stamp = () => admin.firestore.FieldValue.serverTimestamp();
// Firestore document ids built from phones must be plain digits, never a path like "a/b".
export const safePhone = value => (/^\d{6,15}$/.test(String(value || '')) ? String(value) : '');
const conflict = message => Object.assign(new Error(message), { status: 409, code: 'duplicate-phone' });

export async function reserveWasherInFirestore({ uid, name, phone, email, area, vehicle, status }) {
  const db = store();
  if (!db) return { skipped: true };
  if (!safePhone(phone) || washerDocId(uid) === 'w_') throw Object.assign(new Error('Invalid washer phone or account'), { status: 422 });
  const wid = washerDocId(uid);
  const claimRef = db.doc(`washerPhones/${phone}`);
  const washerRef = db.doc(`washers/${wid}`);
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async tx => {
    const [claim, washer] = await Promise.all([tx.get(claimRef), tx.get(washerRef)]);
    if (claim.exists && String(claim.data().washerId || '') !== wid) throw conflict('This mobile number is already registered to another washer.');
    if (washer.exists && String(washer.data().phone || '') !== phone) throw conflict('This account is already registered with a different mobile number.');
    tx.set(claimRef, { phone, washerId: wid, firebaseUid: uid, ownerId: uid, createdAt: stamp() }, { merge: true });
    tx.set(washerRef, {
      name, phone, email: email || '', area: area || '', vehicle: vehicle || 'bike',
      status: status || 'pending', online: false, firebaseUid: uid, updatedAt: stamp()
    }, { merge: true });
    tx.set(userRef, { name, phone, email: email || '', role: 'washer', updatedAt: stamp() }, { merge: true });
  });
  return { reserved: true, washerId: wid };
}

export async function releaseWasherInFirestore({ uid, phone }) {
  const db = store();
  if (!db || !uid || !safePhone(phone)) return { skipped: true };
  const wid = washerDocId(uid);
  const claimRef = db.doc(`washerPhones/${phone}`);
  await db.runTransaction(async tx => {
    const claim = await tx.get(claimRef);
    if (claim.exists && String(claim.data().washerId || '') === wid) tx.delete(claimRef);
    tx.delete(db.doc(`washers/${wid}`));
  });
  return { released: true };
}

export async function setWasherStatusInFirestore({ uid, status, online }) {
  const db = store();
  if (!db || !uid) return { skipped: true };
  const patch = { status, updatedAt: stamp() };
  if (typeof online === 'boolean') patch.online = online;
  await db.doc(`washers/${washerDocId(uid)}`).set(patch, { merge: true });
  return { updated: true };
}

export async function reserveWasherPhonesInFirestore(claims) {
  const db = store();
  if (!db || !claims?.length) return { skipped: true };
  const batch = db.batch();
  for (const item of claims) {
    if (!safePhone(item.phone) || !/^w_[A-Za-z0-9_-]+$/.test(String(item.washerId || ''))) continue;
    batch.set(db.doc(`washerPhones/${item.phone}`), {
      phone: item.phone,
      washerId: item.washerId,
      firebaseUid: item.firebaseUid || null,
      ownerId: item.ownerId || item.firebaseUid || null,
      createdAt: stamp()
    }, { merge: true });
  }
  await batch.commit();
  return { reserved: claims.length };
}

export async function mergeWasherInFirestore({ fromUid, intoUid }) {
  const db = store();
  if (!db || !fromUid || !intoUid || fromUid === intoUid) return { skipped: true };
  const fromId = washerDocId(fromUid);
  const intoId = washerDocId(intoUid);
  const moving = await db.collection('bookings').where('washerId', '==', fromId).limit(450).get();
  const batch = db.batch();
  moving.docs.forEach(doc => batch.update(doc.ref, { washerId: intoId, updatedAt: stamp() }));
  const fromRef = db.doc(`washers/${fromId}`);
  const from = await fromRef.get();
  if (from.exists) {
    const fromPhone = safePhone(from.data().phone);
    const claimRef = fromPhone ? db.doc(`washerPhones/${fromPhone}`) : null;
    const claim = claimRef ? await claimRef.get() : null;
    if (claim?.exists && String(claim.data().washerId || '') === fromId) {
      batch.update(claimRef, { washerId: intoId, firebaseUid: intoUid, ownerId: intoUid, updatedAt: stamp() });
    }
    batch.delete(fromRef);
  }
  batch.set(db.doc(`users/${intoUid}`), { role: 'washer', updatedAt: stamp() }, { merge: true });
  await batch.commit();
  return { bookingsMoved: moving.size };
}
