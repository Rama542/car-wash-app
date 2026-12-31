// Security regression test: tries the attacks the API must refuse, against a running local API.
// Same setup as scripts/e2e-api.mjs (Firebase emulators, clean_ova_loadtest, sandbox payments):
//   DB_NAME=clean_ova_loadtest BANK_WEBHOOK_SECRET=<secret> node scripts/security-e2e.mjs --api http://127.0.0.1:5055/api
//
// The last section exhausts the sign-in rate limit for your IP for 15 minutes, so run it only
// against the test API, never the one your phone is using.
import 'dotenv/config';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { tokenFor } from '../src/middleware/auth.js';
import { signHmac } from '../src/payments/upi.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const API = arg('api', 'http://127.0.0.1:5055/api');
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const ADMIN_EMAIL = arg('admin', 'test.owner@example.com');
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(API)) throw new Error('security-e2e only runs against a local API.');
if (process.env.DB_NAME !== 'clean_ova_loadtest') throw new Error('Set DB_NAME=clean_ova_loadtest. This script writes test data.');
if (!process.env.BANK_WEBHOOK_SECRET) throw new Error('Set BANK_WEBHOOK_SECRET to the value the API was started with.');

const db = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: 'clean_ova_loadtest' });
const RUN = `S${Date.now().toString(36).toUpperCase()}`;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const refused = status => status >= 400 && status < 500;
const noLeak = data => !/(\bat \w+ \(|node_modules|[A-Z]:\\|\/app\/src|ER_[A-Z_]+|SELECT |INSERT |sqlMessage)/.test(JSON.stringify(data ?? ''));

async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const isForm = body instanceof FormData;
  const response = await fetch(API + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !isForm && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: raw ?? (isForm ? body : body ? JSON.stringify(body) : undefined)
  });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}

async function googleIdToken(sub, email, name) {
  const idToken = JSON.stringify({ sub, email, email_verified: true, name });
  const response = await fetch(`http://${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=e2e`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true })
  });
  const data = await response.json();
  if (!data.idToken) throw new Error(`Auth emulator sign-in failed: ${JSON.stringify(data).slice(0, 200)}`);
  return data.idToken;
}
const customer = async label => {
  const email = `sec.${label}.${RUN.toLowerCase()}@example.com`;
  const res = await call('POST', '/auth/verify-phone-token', { body: { firebase_id_token: await googleIdToken(`sec-${label}-${RUN}`, email, `Sec ${label}`) } });
  if (!res.data?.token) throw new Error(`customer sign-in failed: ${res.status}`);
  return res.data.token;
};

const admin = tokenFor({ role: 'admin', email: ADMIN_EMAIL, id: 1 }, '1h');
const istDate = days => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
const day = istDate(25 + (Date.now() % 10));
const SLOT = '11:30';
const letters = () => Array.from({ length: 2 }, () => 'ABCDEFGHJKLMNPRSTUVWXYZ'[Math.floor(Math.random() * 23)]).join('');
const plate = () => `KA 53 ${letters()} ${1000 + Math.floor(Math.random() * 9000)}`;
const booking = registration_plate => ({ car_type: 'sedan', car_model: 'Honda City', registration_plate, service_type: 'normal', pincode: '560067', address: '7 Security Test Road, Whitefield', contact_phone: '9876543210', latitude: 12.99, longitude: 77.75, booking_date: day, time_slot: SLOT });
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');

// Setup: two customers, two washers, one paid booking owned by customer A and assigned to washer 1.
const tokenA = await customer('a');
const tokenB = await customer('b');
async function washer(label) {
  const email = `sec.${label}.${RUN.toLowerCase()}@example.com`;
  const idToken = await googleIdToken(`sec-${label}-${RUN}`, email, `Sec ${label}`);
  const reg = await call('POST', '/staff/register', { body: { firebase_id_token: idToken, name: `Sec ${label}`, phone: `+919${String(Date.now() + label.length * 13).slice(-9)}`, email, area: 'Whitefield', vehicle: 'bike' } });
  await call('POST', '/admin/staff/status', { token: admin, body: { staff_id: reg.data.staff.id, status: 'active' } });
  const login = await call('POST', '/auth/firebase', { body: { firebase_id_token: idToken, app_role: 'staff' } });
  return { id: reg.data.staff.id, token: login.data.token };
}
const w1 = await washer('washer1');
const w2 = await washer('washer22');
const plateA = plate();
const created = await call('POST', '/payments/create', { token: tokenA, body: booking(plateA), headers: { 'Idempotency-Key': `sec-${RUN}` } });
const payment = created.data;
const event = JSON.stringify({ id: `evt-sec-${payment.id}`, merchantTransactionId: payment.merchantTransactionId, status: 'SUCCESS', amountInPaise: Number(payment.amountInPaise), currency: 'INR', bankTransactionId: `bank-sec-${payment.id}` });
await call('POST', '/payments/webhooks/sandbox', { raw: event, headers: { 'Content-Type': 'application/json', 'x-cleanova-sandbox-signature': signHmac(event, process.env.BANK_WEBHOOK_SECRET) } });
const [[bookingA]] = await db.query('SELECT id,start_otp,payment_status FROM bookings WHERE registration_plate=?', [plateA]);
const assigned = await call('POST', '/admin/assign-staff', { token: admin, body: { booking_id: bookingA.id, staff_id: w1.id } });
check('setup: paid booking for customer A assigned to washer 1', created.status === 201 && bookingA?.payment_status === 'paid' && assigned.status === 200, `${created.status}/${bookingA?.payment_status}/${assigned.status}`);

// 1. IDOR: nobody reaches someone else's data
{
  const ref = encodeURIComponent(payment.id);
  for (const [method, path] of [['GET', `/payments/${ref}`], ['GET', `/payments/${ref}/receipt`], ['GET', `/payments/${ref}/qr`], ['POST', `/payments/${ref}/verify`], ['POST', `/payments/${ref}/launch`]]) {
    const res = await call(method, path, { token: tokenB, body: method === 'POST' ? {} : undefined });
    check(`IDOR: customer B cannot ${method} ${path.replace(ref, ':id')} of customer A`, res.status === 404 || res.status === 403, `${res.status}`);
  }
  const history = await call('GET', '/payments/history', { token: tokenB });
  check("IDOR: customer B's history does not list customer A's booking", history.status === 200 && !JSON.stringify(history.data).includes(plateA));
  const jobs2 = await call('GET', '/staff/jobs?status=upcoming', { token: w2.token });
  check("IDOR: washer 2 does not see washer 1's job", jobs2.status === 200 && !JSON.stringify(jobs2.data).includes(plateA));
  const otp2 = await call('POST', '/staff/verify-otp', { token: w2.token, body: { booking_id: bookingA.id, entered_otp: bookingA.start_otp } });
  check("IDOR: washer 2 cannot start washer 1's job even with the right code", otp2.status === 404 || otp2.status === 403, `${otp2.status}`);
  const jobs1 = await call('GET', '/staff/jobs?status=upcoming', { token: w1.token });
  const job = (Array.isArray(jobs1.data) ? jobs1.data : jobs1.data?.jobs || []).find(j => Number(j.id) === Number(bookingA.id));
  check('IDOR: the assigned washer sees the job but not its start code', Boolean(job) && !JSON.stringify(job).includes(`"${bookingA.start_otp}"`) && !('start_otp' in job), job ? Object.keys(job).length + ' fields' : 'job missing');
  const done2 = await call('POST', '/staff/complete-job', { token: w2.token, body: { booking_id: bookingA.id } });
  check("IDOR: washer 2 cannot complete washer 1's job", refused(done2.status), `${done2.status}`);
  const form = new FormData();
  form.append('booking_id', String(bookingA.id)); form.append('phase', 'before');
  form.append('photos', new Blob([JPEG], { type: 'image/jpeg' }), 'a.jpg');
  const up2 = await call('POST', '/staff/upload-photos', { token: w2.token, body: form });
  check("IDOR: washer 2 cannot upload photos to washer 1's job", refused(up2.status), `${up2.status}`);
}

// 2. Admin lock
{
  const none = await call('GET', '/admin/bookings');
  check('admin: no token → 401', none.status === 401, `${none.status}`);
  const asCustomer = await call('GET', '/admin/bookings', { token: tokenA });
  check('admin: customer token → 403', asCustomer.status === 403, `${asCustomer.status}`);
  const asWasher = await call('GET', '/admin/bookings', { token: w1.token });
  check('admin: washer token → 403', asWasher.status === 403, `${asWasher.status}`);
  const forged = jwt.sign({ role: 'admin', email: ADMIN_EMAIL, id: 1 }, 'not-the-server-secret-not-the-server-secret', { expiresIn: '1h' });
  const asForged = await call('GET', '/admin/bookings', { token: forged });
  check('admin: token signed with a wrong secret → 401', asForged.status === 401, `${asForged.status}`);
  const notListed = tokenFor({ role: 'admin', email: 'someone.else@example.com', id: 1 }, '1h');
  const asOutsider = await call('GET', '/admin/bookings', { token: notListed });
  check('admin: validly signed admin token for an email not in ADMIN_EMAILS → refused', refused(asOutsider.status), `${asOutsider.status}`);
  const noneAlg = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ role: 'admin', email: ADMIN_EMAIL, id: 1 })).toString('base64url')}.`;
  const asNone = await call('GET', '/admin/bookings', { token: noneAlg });
  check('admin: unsigned "alg:none" token → 401', asNone.status === 401, `${asNone.status}`);
  const staffLogin = await call('POST', '/auth/firebase', { body: { firebase_id_token: await googleIdToken(`sec-adm-${RUN}`, `sec.notadmin.${RUN.toLowerCase()}@example.com`, 'Not Admin'), app_role: 'admin' } });
  check('admin: Google sign-in as admin with an unlisted email is refused', staffLogin.status === 403, `${staffLogin.status}`);
}

// 3. SQL injection payloads are treated as data
{
  const sqli = "560067' OR '1'='1";
  const pin = await call('POST', '/check-pincode', { body: { pincode: sqli } });
  check('SQLi: pincode payload rejected by validation', pin.status === 422 || pin.status === 400, `${pin.status}`);
  const coupon = await call('POST', '/coupons/validate', { token: tokenA, body: { ...booking(plate()), coupon_code: "' OR '1'='1" } });
  check('SQLi: coupon payload gives no discount and no server error', coupon.status < 500 && !(coupon.data?.summary?.discountPaise > 0) && noLeak(coupon.data), `${coupon.status}`);
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM coupons');
  const search = await call('GET', `/admin/coupons?q=${encodeURIComponent("x' OR 1=1 -- ")}&envelope=1`, { token: admin });
  check('SQLi: coupon search payload matches nothing instead of everything', search.status === 200 && (total === 0 || search.data.total < total), `${search.data?.total}/${total}`);
  const wild = await call('GET', `/admin/coupons?q=${encodeURIComponent('%')}&envelope=1`, { token: admin });
  check('SQLi: a "%" search is a literal, not a wildcard', wild.status === 200 && (total === 0 || wild.data.total < total), `${wild.data?.total}/${total}`);
  const plateSqli = await call('POST', '/check-slot-availability', { token: tokenA, body: { date: day, time_slot: SLOT, pincode: '560067', registration_plate: "KA01AB1234'; DROP TABLE bookings;--" } });
  check('SQLi: plate payload rejected', refused(plateSqli.status), `${plateSqli.status}`);
  const [[still]] = await db.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema='clean_ova_loadtest' AND table_name='bookings'");
  check('SQLi: bookings table still exists', Number(still.n) === 1);
}

// 4. Bad input is refused on the server
{
  const bad = async (label, patch) => {
    const res = await call('POST', '/coupons/validate', { token: tokenA, body: { ...booking(plate()), ...patch } });
    check(`input: ${label} → 4xx`, refused(res.status) && noLeak(res.data), `${res.status}`);
  };
  await bad('5,000-character address', { address: 'A'.repeat(5000) });
  await bad('impossible date 2026-13-45', { booking_date: '2026-13-45' });
  await bad('date in the past', { booking_date: '2020-01-01' });
  await bad('unknown car type', { car_type: 'lorry' });
  await bad('unknown service type', { service_type: 'gold' });
  await bad('latitude out of range', { latitude: 999 });
  await bad('phone with letters', { contact_phone: '98765abcde' });
  await bad('slot not on the half hour', { time_slot: '10:07' });
  await bad('pincode outside the service area', { pincode: '999999' });
  const negative = await call('POST', '/admin/pricing', { token: admin, body: { car_type: 'sedan', service_type: 'normal', price: -50 } });
  check('input: negative price → 4xx', refused(negative.status) && negative.status !== 404, `${negative.status}`);
  const [[price]] = await db.query("SELECT price FROM pricing WHERE car_type='sedan' AND service_type='normal'");
  check('input: sedan price unchanged after the bad update', Number(price.price) > 0, String(price.price));
  const notImage = new FormData();
  notImage.append('booking_id', String(bookingA.id)); notImage.append('phase', 'before');
  notImage.append('photos', new Blob([Buffer.from('<?php echo "hi"; ?>')], { type: 'image/jpeg' }), 'evil.jpg');
  const up = await call('POST', '/staff/upload-photos', { token: w1.token, body: notImage });
  check('input: a non-image named .jpg is refused', refused(up.status), `${up.status}`);
  const badJson = await call('POST', '/coupons/validate', { token: tokenA, raw: '{"oops":', headers: { 'Content-Type': 'application/json' } });
  check('input: broken JSON → 400 with a plain message', badJson.status === 400 && noLeak(badJson.data), `${badJson.status} ${badJson.data?.error || ''}`);
  const huge = await call('POST', '/coupons/validate', { token: tokenA, raw: JSON.stringify({ address: 'x'.repeat(200_000) }), headers: { 'Content-Type': 'application/json' } });
  check('input: 200 KB body → 413', huge.status === 413 && noLeak(huge.data), `${huge.status}`);
  const remarks = await call('POST', '/staff/complete-job', { token: w1.token, body: { booking_id: bookingA.id, staff_remarks: 'r'.repeat(5000) } });
  check('input: 5,000-character washer remarks → 4xx', refused(remarks.status), `${remarks.status}`);
}

// 5. Webhooks and start codes
{
  const forged = JSON.stringify({ id: `evt-forged-${RUN}`, merchantTransactionId: payment.merchantTransactionId, status: 'SUCCESS', amountInPaise: 1, currency: 'INR' });
  const res = await call('POST', '/payments/webhooks/sandbox', { raw: forged, headers: { 'Content-Type': 'application/json', 'x-cleanova-sandbox-signature': '0'.repeat(64) } });
  check('webhook: wrong signature refused', res.status === 401 || res.status === 400, `${res.status}`);
  const unsigned = await call('POST', '/payments/webhooks/sandbox', { raw: forged, headers: { 'Content-Type': 'application/json' } });
  check('webhook: missing signature refused', unsigned.status === 401 || unsigned.status === 400, `${unsigned.status}`);
  const wrong = bookingA.start_otp === '0000' ? '1111' : '0000';
  let last;
  for (let i = 0; i < 6; i++) last = await call('POST', '/staff/verify-otp', { token: w1.token, body: { booking_id: bookingA.id, entered_otp: wrong } });
  check('start code: repeated wrong codes lock the job (429)', last.status === 429, `${last.status}`);
  const right = await call('POST', '/staff/verify-otp', { token: w1.token, body: { booking_id: bookingA.id, entered_otp: bookingA.start_otp } });
  check('start code: even the right code is refused while locked', right.status === 429, `${right.status}`);
}

// 6. Errors never leak internals
{
  const unknown = await call('GET', '/no-such-route');
  check('errors: unknown route → 404 without internals', unknown.status === 404 && noLeak(unknown.data), `${unknown.status}`);
  const health = await fetch(API.replace(/\/api$/, '') + '/health');
  check('headers: x-powered-by hidden, nosniff and frame protection set', !health.headers.get('x-powered-by') && health.headers.get('x-content-type-options') === 'nosniff' && Boolean(health.headers.get('x-frame-options') || /frame-ancestors/.test(health.headers.get('content-security-policy') || '')));
  const cors = await fetch(API + '/get-pricing?car_type=sedan', { headers: { Origin: 'https://evil.example.com' } });
  check('CORS: an unknown website is not allowed', cors.headers.get('access-control-allow-origin') !== 'https://evil.example.com' && cors.headers.get('access-control-allow-origin') !== '*', cors.headers.get('access-control-allow-origin') || 'no header');
}

// 7. Rate limit (last: this blocks sign-in from this IP for 15 minutes on the test API)
{
  let limited = null;
  for (let i = 0; i < 80 && !limited; i++) {
    const res = await call('POST', '/auth/verify-phone-token', { body: { firebase_id_token: `bot-${i}-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` } });
    if (res.status === 429) limited = i + 1;
  }
  check('rate limit: a bot hammering sign-in gets 429', Boolean(limited), limited ? `after ${limited} tries` : 'never limited');
}

await db.end();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} security checks passed`);
if (failed.length) { console.log('Failed:'); failed.forEach(r => console.log(`  - ${r.name}`)); process.exitCode = 1; }
