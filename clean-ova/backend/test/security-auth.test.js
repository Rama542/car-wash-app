import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readdir } from 'node:fs/promises';
import jwt from 'jsonwebtoken';

// Configure a throwaway Firebase Admin app (no network: verifyIdToken is stubbed below)
// and a temp upload dir before any app module is loaded.
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
process.env.FIREBASE_PROJECT_ID = 'unit-test';
process.env.FIREBASE_CLIENT_EMAIL = 'unit@unit-test.iam.gserviceaccount.com';
process.env.FIREBASE_PRIVATE_KEY = privateKey;
process.env.JWT_SECRET = 'unit-test-secret-that-is-long-enough-1234567890';
process.env.ADMIN_EMAILS = 'owner@example.com';
process.env.UPLOAD_DIR = await mkdtemp(path.join(os.tmpdir(), 'cleanova-upload-'));
for (const key of ['CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'R2_PUBLIC_DOMAIN']) delete process.env[key];

const { db } = await import('../src/config/db.js');
const { admin } = await import('../src/config/firebase.js');
const auth = await import('../src/middleware/auth.js');
const { validate, idParam, idParams } = await import('../src/middleware/validate.js');
const { firebaseLogin } = await import('../src/controllers/authController.js');
const staff = await import('../src/controllers/staffController.js');
const { sniffImageType, storePhoto } = await import('../src/services/photoStorage.js');
const { constantTimeEqual, startOtpLockMinutes } = await import('../src/utils/otp.js');
const { safePhone } = await import('../src/services/washerRegistry.js');

after(async () => { await admin.app().delete().catch(() => {}); await db.end().catch(() => {}); });

// ---- helpers --------------------------------------------------------------
let firebaseCalls = [];
let decodedToken = null;
admin.auth().verifyIdToken = async (token, checkRevoked) => {
  firebaseCalls.push({ token, checkRevoked });
  if (!decodedToken) throw new Error('bad token');
  return decodedToken;
};

/** Replaces db.execute with a responder: (sql, params) => result. Records every call. */
function mockDb(responder) {
  const calls = [];
  const execute = async (sql, params) => { calls.push({ sql, params }); return responder(sql, params); };
  db.execute = execute;
  db.getConnection = async () => ({
    execute,
    beginTransaction: async () => calls.push({ sql: 'BEGIN' }),
    commit: async () => calls.push({ sql: 'COMMIT' }),
    rollback: async () => calls.push({ sql: 'ROLLBACK' }),
    release: () => {}
  });
  return calls;
}

function run(handler, req) {
  return new Promise(resolve => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); return this; }
    };
    Promise.resolve(handler(req, res, error => resolve(error ? { status: Number(error.status) || 500, error } : { status: 'next', req }))).catch(error => resolve({ status: 500, error }));
  });
}

const bearer = token => ({ headers: { authorization: `Bearer ${token}` } });
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);

// ---- JWT ------------------------------------------------------------------
test('tokens are HS256 with our issuer and audience', () => {
  const decoded = jwt.decode(auth.tokenFor({ role: 'customer', id: 1 }, '1h'), { complete: true });
  assert.equal(decoded.header.alg, 'HS256');
  assert.equal(decoded.payload.iss, auth.JWT_ISSUER);
  assert.equal(decoded.payload.aud, auth.JWT_AUDIENCE);
});

test('forged, foreign, expired and alg-confused tokens are rejected', async () => {
  mockDb(() => [[{ id: 1 }]]);
  auth.clearAuthCache();
  const secret = process.env.JWT_SECRET;
  const opts = { issuer: auth.JWT_ISSUER, audience: auth.JWT_AUDIENCE };
  const cases = [
    jwt.sign({ role: 'admin', email: 'owner@example.com' }, secret), // legacy/foreign: no iss/aud
    jwt.sign({ role: 'customer', id: 1 }, secret, { ...opts, algorithm: 'HS512' }),
    jwt.sign({ role: 'customer', id: 1 }, 'some-other-secret-0000000000000000000', opts),
    jwt.sign({ role: 'customer', id: 1, exp: Math.floor(Date.now() / 1000) - 3600 }, secret, opts),
    jwt.sign({ role: 'superuser', id: 1 }, secret, opts),
    jwt.sign({ role: 'customer', id: '1 OR 1=1' }, secret, opts),
    `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ role: 'admin', email: 'owner@example.com', iss: auth.JWT_ISSUER, aud: auth.JWT_AUDIENCE })).toString('base64url')}.`
  ];
  for (const token of cases) assert.equal((await run(auth.requireAuth(), bearer(token))).status, 401, token);
  assert.equal((await run(auth.requireAuth(), { headers: { authorization: 'Basic abc' } })).status, 401);
  assert.equal((await run(auth.requireAuth(), { headers: {} })).status, 401);
});

test('a customer token cannot reach staff or admin routes', async () => {
  mockDb(() => [[{ id: 7 }]]);
  auth.clearAuthCache();
  const token = auth.tokenFor({ role: 'customer', id: 7 }, '1h');
  assert.equal((await run(auth.requireAuth('staff'), bearer(token))).status, 403);
  assert.equal((await run(auth.requireAuth('admin'), bearer(token))).status, 403);
  const ok = await run(auth.requireAuth('customer'), bearer(token));
  assert.equal(ok.status, 'next');
  assert.deepEqual(ok.req.user, { role: 'customer', id: 7 });
});

test('suspended, merged, pending or deleted washers lose access immediately', async () => {
  const token = auth.tokenFor({ role: 'staff', id: 3, email: 'w@example.com' }, '7d');
  for (const row of [{ status: 'inactive', approval_status: 'suspended' }, { status: 'active', approval_status: 'suspended' }, { status: 'inactive', approval_status: 'merged' }, { status: 'inactive', approval_status: 'pending' }, undefined]) {
    auth.clearAuthCache();
    mockDb(() => [[row]]);
    assert.equal((await run(auth.requireAuth('staff'), bearer(token))).status, 401, JSON.stringify(row));
  }
  auth.clearAuthCache();
  mockDb(() => [[{ status: 'active', approval_status: 'approved' }]]);
  assert.equal((await run(auth.requireAuth('staff'), bearer(token))).status, 'next');
});

test('an admin removed from ADMIN_EMAILS loses access; a database outage is 503 not logout', async () => {
  const token = auth.tokenFor({ role: 'admin', email: 'owner@example.com' }, '8h');
  assert.equal((await run(auth.requireAuth('admin'), bearer(token))).status, 'next');
  process.env.ADMIN_EMAILS = 'someone-else@example.com';
  assert.equal((await run(auth.requireAuth('admin'), bearer(token))).status, 401);
  process.env.ADMIN_EMAILS = 'owner@example.com';

  auth.clearAuthCache();
  mockDb(() => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', fatal: true }); });
  const down = await run(auth.requireAuth('customer'), bearer(auth.tokenFor({ role: 'customer', id: 9 }, '1h')));
  assert.equal(down.status, 503);
  assert.doesNotMatch(down.body.error, /ECONNREFUSED/);
});

// ---- Firebase login -------------------------------------------------------
test('admin login requires a Firebase-verified email and checks revocation', async () => {
  firebaseCalls = [];
  decodedToken = { uid: 'attacker', email: 'owner@example.com', email_verified: false };
  const denied = await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'admin' } });
  assert.equal(denied.status, 403);
  assert.equal(firebaseCalls[0].checkRevoked, true);

  decodedToken = { uid: 'owner', email: 'Owner@Example.com', email_verified: true };
  const ok = await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'admin' } });
  assert.equal(ok.status, 200);
  assert.equal(jwt.decode(ok.body.token).email, 'owner@example.com');

  decodedToken = null;
  assert.equal((await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'admin' } })).status, 401);
});

test('an unverified email cannot take over a washer or customer account', async () => {
  decodedToken = { uid: 'attacker', email: 'victim@example.com', email_verified: false };
  const calls = mockDb(sql => (/FROM staff WHERE email/.test(sql) ? [[{ id: 1, status: 'active', approval_status: 'approved' }]] : [[]]));
  assert.equal((await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'staff' } })).status, 403);
  assert.equal(calls.some(call => /FROM staff WHERE email/.test(call.sql)), false);

  const customerCalls = mockDb(sql => (/^INSERT/.test(sql) ? [{ insertId: 50 }] : [[{ id: 50, name: null, email: null, phone: null }]]));
  const res = await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'customer' } });
  assert.equal(res.status, 200);
  const lookup = customerCalls.find(call => /FROM users WHERE google_uid/.test(call.sql));
  assert.equal(lookup.params[1], null, 'unverified email must not be used to match a customer');
});

test('suspended washers cannot sign in and the login profile omits internal columns', async () => {
  decodedToken = { uid: 'w1', phone_number: '+919999900001' };
  mockDb(() => [[{ id: 4, firebase_uid: 'w1', status: 'active', approval_status: 'suspended' }]]);
  assert.equal((await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'staff' } })).status, 403);

  mockDb(() => [[{ id: 4, name: 'W', email: 'w@example.com', phone: '9999900001', firebase_uid: 'w1', status: 'active', approval_status: 'approved', current_location_lat: 1 }]]);
  const ok = await run(firebaseLogin, { body: { firebase_id_token: 'x'.repeat(30), app_role: 'staff' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.profile.name, 'W');
  assert.equal('firebase_uid' in ok.body.profile, false);
  assert.equal('current_location_lat' in ok.body.profile, false);
});

// ---- Washer registration --------------------------------------------------
test('washer registration cannot claim a phone other than the signed-in one', async () => {
  decodedToken = { uid: 'w2', phone_number: '+919999900002' };
  mockDb(() => [[]]);
  const res = await run(staff.registerWasher, { body: { firebase_id_token: 'x'.repeat(30), name: 'Ravi', phone: '9999900003', email: 'r@example.com' } });
  assert.equal(res.status, 422);
});

test('re-registering an existing washer does not reset them to pending', async () => {
  decodedToken = { uid: 'w3', phone_number: '+919999900004' };
  const calls = mockDb(() => [[{ id: 8, approval_status: 'approved', status: 'active' }]]);
  const res = await run(staff.registerWasher, { body: { firebase_id_token: 'x'.repeat(30), name: 'Ravi', phone: '9999900004', email: 'ravi@example.com' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.alreadyRegistered, true);
  assert.equal(calls.some(call => call.sql === 'BEGIN'), false, 'must return before touching Firestore or opening a transaction');
});

// ---- Start OTP ------------------------------------------------------------
test('start OTP lock is per booking, escalates and is never reset by an expired lock', async () => {
  assert.equal(startOtpLockMinutes(4), 0);
  assert.equal(startOtpLockMinutes(5), 10);
  assert.equal(startOtpLockMinutes(10), 60);
  assert.equal(constantTimeEqual('1234', '1234'), true);
  assert.equal(constantTimeEqual('1234', null), false);

  const booking = { id: 11, start_otp: '4821', otp_failed_attempts: 9, otp_locked_until: new Date(Date.now() - 1000), job_status: 'assigned', booking_state: 'confirmed', payment_status: 'PAID' };
  const calls = mockDb(sql => (/FOR UPDATE/.test(sql) ? [[booking]] : [{ affectedRows: 1 }]));
  const res = await run(staff.verifyStartOtp, { user: { id: 2 }, body: { booking_id: 11, entered_otp: '0000' } });
  assert.equal(res.status, 429);
  const update = calls.find(call => /otp_failed_attempts=\?/.test(call.sql));
  assert.equal(update.params[0], 10);
  assert.ok(update.params[1].getTime() > Date.now() + 59 * 60 * 1000);
  assert.deepEqual(calls.find(call => /FOR UPDATE/.test(call.sql)).params, [11, 2], 'booking must be scoped to the signed-in washer');
});

test('a wrong start code is a 400, so the app does not sign the washer out', async () => {
  const booking = { id: 12, start_otp: '4821', otp_failed_attempts: 0, otp_locked_until: null, job_status: 'assigned', booking_state: 'confirmed', payment_status: 'PAID' };
  mockDb(sql => (/FOR UPDATE/.test(sql) ? [[booking]] : [{ affectedRows: 1 }]));
  const res = await run(staff.verifyStartOtp, { user: { id: 2 }, body: { booking_id: 12, entered_otp: '0000' } });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /attempt\(s\) left/);
});

test('a washer cannot start another washer\'s job', async () => {
  mockDb(() => [[]]);
  const res = await run(staff.verifyStartOtp, { user: { id: 2 }, body: { booking_id: 99, entered_otp: '1234' } });
  assert.equal(res.status, 404);
});

// ---- Photos ---------------------------------------------------------------
test('photo type is sniffed from bytes, not the client header', () => {
  assert.equal(sniffImageType(JPEG), 'image/jpeg');
  assert.equal(sniffImageType(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)])), 'image/png');
  assert.equal(sniffImageType(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.alloc(200)])), 'image/webp');
  assert.equal(sniffImageType(Buffer.concat([Buffer.from('\0\0\0\x18ftypheic'), Buffer.alloc(200)])), 'image/heic');
  assert.equal(sniffImageType(Buffer.concat([Buffer.from('<html><script>alert(1)</script>'), Buffer.alloc(200)])), null);
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff])), null, 'too small to be a photo');
});

test('upload rejects spoofed files, other washers\' jobs and photo floods', async () => {
  const html = { mimetype: 'image/jpeg', buffer: Buffer.concat([Buffer.from('<svg onload=alert(1)>'), Buffer.alloc(200)]) };
  mockDb(() => [[{ id: 5, photo_count: 0 }]]);
  assert.equal((await run(staff.uploadPhotos, { user: { id: 2 }, body: { booking_id: '5', phase: 'before' }, files: [html] })).status, 422);
  assert.equal((await run(staff.uploadPhotos, { user: { id: 2 }, body: { booking_id: '5 OR 1=1', phase: 'before' }, files: [{ buffer: JPEG }] })).status, 422);
  assert.equal((await run(staff.uploadPhotos, { user: { id: 2 }, body: { booking_id: '5', phase: 'before_photos=NULL,x' }, files: [{ buffer: JPEG }] })).status, 422);

  const calls = mockDb(() => [[]]);
  assert.equal((await run(staff.uploadPhotos, { user: { id: 2 }, body: { booking_id: '5', phase: 'before' }, files: [{ buffer: JPEG }] })).status, 404);
  assert.deepEqual(calls[0].params, [5, 2]);

  mockDb(() => [[{ id: 5 }]]);
  const nine = Array.from({ length: staff.MAX_PHOTOS_PER_PHASE + 1 }, () => ({ buffer: JPEG }));
  assert.equal((await run(staff.uploadPhotos, { user: { id: 2 }, body: { booking_id: '5', phase: 'after' }, files: nine })).status, 422);
});

test('a retried upload replaces the phase photos instead of appending duplicates', async () => {
  const calls = mockDb(sql => (/^UPDATE/.test(sql) ? [{ affectedRows: 1 }] : [[{ id: 5 }]]));
  const res = await run(staff.uploadPhotos, { user: { id: 2 }, body: { booking_id: '5', phase: 'before' }, files: [{ buffer: JPEG }] });
  assert.equal(res.status, 200);
  const update = calls.find(call => /^UPDATE/.test(call.sql));
  assert.doesNotMatch(update.sql, /JSON_MERGE/);
  assert.ok(update.sql.includes('before_photos=CAST(? AS JSON)'));
  assert.ok(update.sql.includes("staff_id=? AND job_status='in_progress'"));
});

test('a job cannot be completed without four before and four after photos; a retry is idempotent', async () => {
  mockDb(sql => (/^UPDATE/.test(sql) ? [{ affectedRows: 0 }] : [[{ job_status: 'in_progress', before_count: 4, after_count: 2 }]]));
  assert.equal((await run(staff.complete, { user: { id: 2 }, body: { booking_id: 5 } })).status, 422);
  mockDb(sql => (/^UPDATE/.test(sql) ? [{ affectedRows: 0 }] : [[{ job_status: 'completed' }]]));
  const again = await run(staff.complete, { user: { id: 2 }, body: { booking_id: 5 } });
  assert.equal(again.status, 200);
  assert.equal(again.body.success, true);
  const calls = mockDb(sql => (/^UPDATE/.test(sql) ? [{ affectedRows: 0 }] : [[]]));
  assert.equal((await run(staff.complete, { user: { id: 3 }, body: { booking_id: 5 } })).status, 400);
  assert.deepEqual(calls[0].params.slice(1, 5), [5, 3, staff.MIN_PHOTOS_PER_PHASE, staff.MIN_PHOTOS_PER_PHASE]);
});

test('stored photos use a random name and the sniffed extension, never the upload filename', async () => {
  await assert.rejects(storePhoto({ bookingId: '../../etc', phase: 'before', file: { buffer: JPEG } }), /Invalid booking/);
  await assert.rejects(storePhoto({ bookingId: 5, phase: '../x', file: { buffer: JPEG } }), /Invalid photo phase/);
  const url = await storePhoto({ bookingId: 6, phase: 'before', file: { buffer: JPEG, mimetype: 'text/html', originalname: '../../evil.html' } });
  assert.match(url, /\/uploads\/bookings\/6\/before\/[0-9a-f]{32}\.jpg$/);
  const stored = await readdir(path.join(process.env.UPLOAD_DIR, 'bookings', '6', 'before'));
  assert.equal(stored.length, 1);
});

// ---- Location & validation ------------------------------------------------
test('washer location writes are throttled per washer', async () => {
  const calls = mockDb(() => [{ affectedRows: 1 }]);
  const req = { user: { id: 77 }, body: { latitude: 12.9, longitude: 77.6 } };
  assert.deepEqual((await run(staff.updateLocation, req)).body, { success: true });
  assert.equal((await run(staff.updateLocation, req)).body.throttled, true);
  assert.equal(calls.length, 1);
});

test('validate strips unknown keys and checks params/query; ids must be clean integers', async () => {
  const { z } = await import('zod');
  const body = await run(validate(z.object({ booking_id: idParam })), { body: { booking_id: '12', staff_id: 1, role: 'admin' } });
  assert.deepEqual(body.req.body, { booking_id: 12 });
  for (const bad of ['', null, '1e3', '0x10', '1.5', '-1', '0', true]) {
    assert.equal(idParam.safeParse(bad).success, false, String(bad));
  }
  assert.equal((await run(validate(idParams, 'params'), { params: { id: 'abc' } })).status, 422);
  const query = await run(validate(z.object({ status: z.enum(['upcoming']).optional() }), 'query'), { query: { status: 'upcoming', extra: '1' } });
  assert.deepEqual(query.req.query, { status: 'upcoming' });
});

test('Firestore phone ids cannot contain path segments', () => {
  assert.equal(safePhone('9999900001'), '9999900001');
  assert.equal(safePhone('99/../../users/x'), '');
  assert.equal(safePhone(''), '');
});

test('photo upload route maps multer limits to clean 4xx errors', async () => {
  const express = (await import('express')).default;
  const routes = (await import('../src/routes/staffRoutes.js')).default;
  auth.clearAuthCache();
  mockDb(() => [[{ status: 'active', approval_status: 'approved' }]]);
  const app = express().use(express.json()).use('/api/staff', routes);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/staff`;
    const headers = { authorization: `Bearer ${auth.tokenFor({ role: 'staff', id: 3 }, '1h')}` };
    const form = new FormData();
    form.append('booking_id', '5');
    form.append('phase', 'before');
    for (let i = 0; i < 9; i += 1) form.append('photos', new Blob([JPEG], { type: 'image/jpeg' }), `p${i}.jpg`);
    const tooMany = await fetch(`${base}/upload-photos`, { method: 'POST', headers, body: form });
    assert.equal(tooMany.status, 422);

    const nullIsland = await fetch(`${base}/location`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ latitude: null, longitude: null }) });
    assert.equal(nullIsland.status, 422);
    const badQuery = await fetch(`${base}/jobs?status=all`, { headers });
    assert.equal(badQuery.status, 422);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
