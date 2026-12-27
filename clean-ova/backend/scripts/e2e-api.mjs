// End-to-end API test: one car owner and three washers go through every real flow,
// happy paths and failure cases, against a running local API.
//
// Needs: the Firebase Auth + Firestore emulators, MySQL with the clean_ova_loadtest database
// (DB_NAME=clean_ova_loadtest npm run migrate), and the API started with sandbox payments:
//   DB_NAME=clean_ova_loadtest FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 \
//   PAYMENT_PROVIDER=direct_upi PAYMENT_MODE=sandbox BANK_WEBHOOK_SECRET=<secret> UPI_MERCHANT_VPA=cleanova@sandbox \
//   ADMIN_EMAILS=test.owner@example.com PORT=5055 node src/server.js
// Run:
//   DB_NAME=clean_ova_loadtest BANK_WEBHOOK_SECRET=<same secret> node scripts/e2e-api.mjs --api http://127.0.0.1:5055/api
//
// It refuses to run against anything except localhost and the clean_ova_loadtest database.
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { tokenFor } from '../src/middleware/auth.js';
import { signHmac } from '../src/payments/upi.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const API = arg('api', 'http://127.0.0.1:5055/api');
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const ADMIN_EMAIL = arg('admin', 'test.owner@example.com');
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(API)) throw new Error('e2e-api only runs against a local API.');
if (process.env.DB_NAME !== 'clean_ova_loadtest') throw new Error('Set DB_NAME=clean_ova_loadtest. This script writes test data.');
if (!process.env.BANK_WEBHOOK_SECRET) throw new Error('Set BANK_WEBHOOK_SECRET to the value the API was started with.');

const db = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: 'clean_ova_loadtest' });
const RUN = Date.now().toString(36).toUpperCase();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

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

/** A Google sign-in on the Firebase Auth emulator; returns a Firebase ID token. */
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

const admin = tokenFor({ role: 'admin', email: ADMIN_EMAIL, id: 1 }, '1h');
const istDate = days => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
const day = istDate(3 + (Date.now() % 20)); // a quiet future day, so runs rarely collide
const SLOT = '10:00';
const uniqPhone = n => `9${String(Date.now() + n).slice(-9)}`;
// A real (tiny) JPEG: the API checks the file's bytes, not its name.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');

// 1. Seed data
{
  const [[area]] = await db.query("SELECT area_name,is_active FROM service_areas WHERE pincode='560067'");
  check('seed: pincode 560067 Kadugodi is active', Boolean(area?.is_active) && /kadugodi/i.test(area.area_name), area?.area_name);
  const [prices] = await db.query('SELECT car_type,service_type,price FROM pricing');
  const price = (car, service) => Number(prices.find(p => p.car_type === car && p.service_type === service)?.price);
  check('seed: prices for hatchback, sedan and suv', ['hatchback', 'sedan', 'suv'].every(car => price(car, 'normal') > 0 && price(car, 'deep') > 0));
}

// 2. Car owner sign-in (Google through Firebase)
const ownerEmail = `e2e.owner.${RUN.toLowerCase()}@example.com`;
let ownerToken;
{
  const bad = await call('POST', '/auth/verify-phone-token', { body: { firebase_id_token: 'not-a-real-firebase-token-0000000000' } });
  check('sign-in: a fake Firebase token is rejected', bad.status === 401 || bad.status === 422, `${bad.status}`);
  const res = await call('POST', '/auth/verify-phone-token', { body: { firebase_id_token: await googleIdToken(`e2e-owner-${RUN}`, ownerEmail, 'E2E Owner') } });
  ownerToken = res.data?.token;
  check('sign-in: car owner Google sign-in gives a session', res.status === 200 && Boolean(ownerToken) && res.data.role === 'customer', `${res.status}`);
  const [[user]] = await db.query('SELECT id,email,google_uid FROM users WHERE email=?', [ownerEmail]);
  check('sign-in: user row created with Google id and no phone needed', Boolean(user?.google_uid));
  const noToken = await call('GET', '/payments/history');
  check('sign-in: a request without a session is refused', noToken.status === 401, `${noToken.status}`);
  const notAdmin = await call('GET', '/admin/bookings', { token: ownerToken });
  check('sign-in: a car owner cannot open admin pages', notAdmin.status === 403, `${notAdmin.status}`);
}

// 3. Pincode, prices
{
  const yes = await call('POST', '/check-pincode', { body: { pincode: '560067' } });
  check('pincode: 560067 is served', yes.status === 200 && yes.data.available === true, yes.data.area_name);
  const no = await call('POST', '/check-pincode', { body: { pincode: '999999' } });
  check('pincode: 999999 is not served', no.status === 200 && no.data.available === false);
  const bad = await call('POST', '/check-pincode', { body: { pincode: '12ab' } });
  check('pincode: a malformed pincode is rejected', bad.status === 422, `${bad.status}`);
  const sedan = await call('GET', '/get-pricing?car_type=sedan');
  const rows = Array.isArray(sedan.data) ? sedan.data : [];
  const [[normal], [deep]] = await Promise.all(['normal', 'deep'].map(s => db.query('SELECT price FROM pricing WHERE car_type=? AND service_type=?', ['sedan', s]).then(r => r[0])));
  check('pricing: sedan prices match the database', sedan.status === 200 && rows.length === 2 && rows.every(r => r.car_type === 'sedan')
    && Number(rows.find(r => r.service_type === 'normal')?.price) === Number(normal.price) && Number(rows.find(r => r.service_type === 'deep')?.price) === Number(deep.price),
    `normal ₹${Number(normal.price)}, deep ₹${Number(deep.price)}`);
  const injected = await call('GET', '/get-pricing?car_type=lorry');
  check('pricing: an unknown car type is rejected', injected.status === 422, `${injected.status}`);
}

// 4. Three washers: two approved and active, one approved then deactivated, plus a pending one.
async function makeWasher(label, { approve = true, deactivate = false } = {}) {
  const email = `e2e.${label}.${RUN.toLowerCase()}@example.com`;
  const idToken = await googleIdToken(`e2e-${label}-${RUN}`, email, `E2E ${label}`);
  const reg = await call('POST', '/staff/register', { body: { firebase_id_token: idToken, name: `E2E ${label}`, phone: `+91${uniqPhone(label.length * 7)}`, email, area: 'Whitefield', vehicle: 'bike' } });
  const id = Number(reg.data?.staff?.id);
  if (approve) await call('POST', '/admin/staff/status', { token: admin, body: { staff_id: id, status: 'active' } });
  if (deactivate) await call('POST', '/admin/staff/status', { token: admin, body: { staff_id: id, status: 'inactive' } });
  const login = await call('POST', '/auth/firebase', { body: { firebase_id_token: idToken, app_role: 'staff' } });
  return { id, email, reg, login, token: login.data?.token };
}
const w1 = await makeWasher('washer1');
const w2 = await makeWasher('washer2');
const inactive = await makeWasher('inactive', { deactivate: true });
const pending = await makeWasher('pending', { approve: false });
check('washer: Google registration accepted', w1.reg.status === 201 && w2.reg.status === 201, `${w1.reg.status}`);
check('washer: approved, active washer signs in', w1.login.status === 200 && Boolean(w1.token), `${w1.login.status}`);
check('washer: deactivated washer is refused', inactive.login.status === 403, `${inactive.login.status} ${inactive.login.data?.error || ''}`);
check('washer: washer waiting for approval is refused', pending.login.status === 403 && /pending/i.test(pending.login.data?.error), `${pending.login.status}`);
{
  const asAdmin = await call('GET', '/admin/bookings', { token: w1.token });
  check('washer: a washer cannot open admin pages', asAdmin.status === 403, `${asAdmin.status}`);
}

// 5. Slots and coupon
// Plates need letters in the series (KA 51 QX 1234), so build the series from random letters.
const letters = () => Array.from({ length: 2 }, () => 'ABCDEFGHJKLMNPRSTUVWXYZ'[Math.floor(Math.random() * 23)]).join('');
const digits = () => String(1000 + Math.floor(Math.random() * 9000));
const plateA = `KA 51 ${letters()} ${digits()}`;
const plateB = `KA 52 ${letters()} ${digits()}`;
const booking = plate => ({ car_type: 'sedan', car_model: 'Honda City', registration_plate: plate, service_type: 'normal', pincode: '560067', address: '12 E2E Test Road, Whitefield', contact_phone: '9876543210', latitude: 12.99, longitude: 77.75, booking_date: day, time_slot: SLOT });
{
  const slot = await call('POST', '/check-slot-availability', { token: ownerToken, body: { date: day, time_slot: SLOT, pincode: '560067', registration_plate: plateA } });
  check('slots: a free slot shows capacity', slot.status === 200 && slot.data.available === true && slot.data.remaining >= 2, `remaining ${slot.data.remaining}`);
  const odd = await call('POST', '/check-slot-availability', { token: ownerToken, body: { date: day, time_slot: '10:07', pincode: '560067', registration_plate: plateA } });
  check('slots: a slot not on the half hour is rejected', odd.status === 422, `${odd.status}`);
  const code = `E2E${RUN}`.slice(0, 20);
  const created = await call('POST', '/admin/coupons', { token: admin, body: { code, discount_type: 'percentage', discount_percent: 10, is_active: true } });
  check('coupon: owner creates a 10% coupon', created.status === 201 || created.status === 200, `${created.status} ${created.data?.error || ''}`);
  const good = await call('POST', '/coupons/validate', { token: ownerToken, body: { ...booking(plateA), coupon_code: code } });
  const s = good.data?.summary || {};
  check('coupon: 10% off is applied on the bill', good.status === 200 && good.data.valid === true && s.discountPaise === Math.round(s.serviceAmountPaise / 10), `₹${s.serviceAmountPaise / 100} − ₹${s.discountPaise / 100}`);
  const wrong = await call('POST', '/coupons/validate', { token: ownerToken, body: { ...booking(plateA), coupon_code: 'NOSUCHCODE' } });
  check('coupon: an unknown code gives no discount', wrong.data?.valid !== true && !(wrong.data?.summary?.discountPaise > 0), `${wrong.status}`);
}

// 6. Payment: create, double tap, webhook signatures, verify
async function payFor(plate, label) {
  const key = `e2e-${RUN}-${label}`;
  const created = await call('POST', '/payments/create', { token: ownerToken, body: booking(plate), headers: { 'Idempotency-Key': key } });
  const again = await call('POST', '/payments/create', { token: ownerToken, body: booking(plate), headers: { 'Idempotency-Key': key } });
  return { created, again };
}
const sendWebhook = (payment, secret) => {
  const event = JSON.stringify({ id: `evt-${payment.id}-${secret.length}`, merchantTransactionId: payment.merchantTransactionId, status: 'SUCCESS', amountInPaise: Number(payment.amountInPaise), currency: 'INR', bankTransactionId: `bank-${payment.id}` });
  return call('POST', '/payments/webhooks/sandbox', { raw: event, headers: { 'Content-Type': 'application/json', 'x-cleanova-sandbox-signature': signHmac(event, secret) } });
};
const payA = await payFor(plateA, 'A');
check('payment: payment created with a held booking', payA.created.status === 201 && Boolean(payA.created.data?.id), `${payA.created.status} ${payA.created.data?.error || ''}`);
check('payment: a double tap returns the same payment', payA.again.data?.id === payA.created.data?.id);
const [[heldA]] = await db.query('SELECT b.id,b.payment_status,b.booking_state,b.start_otp FROM bookings b WHERE b.registration_plate=?', [plateA]);
check('payment: booking is reserved and unpaid before the bank confirms', heldA?.payment_status === 'pending' && heldA?.booking_state === 'reserved');
check('payment: booking has a 4-digit start code', /^\d{4}$/.test(heldA?.start_otp || ''));
{
  const sameCar = await call('POST', '/payments/create', { token: ownerToken, body: booking(plateA), headers: { 'Idempotency-Key': `e2e-${RUN}-A2` } });
  check('payment: the same car cannot be booked twice for one slot', sameCar.status === 409, `${sameCar.status}`);
  const forged = await sendWebhook(payA.created.data, 'wrong-secret-wrong-secret-0000');
  check('payment: a webhook with a bad signature is refused', forged.status === 401 || forged.status === 400, `${forged.status}`);
  const [[still]] = await db.query('SELECT payment_status FROM bookings WHERE id=?', [heldA.id]);
  check('payment: a forged webhook does not mark the booking paid', still.payment_status === 'pending');
  const real = await sendWebhook(payA.created.data, process.env.BANK_WEBHOOK_SECRET);
  check('payment: a correctly signed webhook is accepted', real.status === 200, `${real.status}`);
  const verified = await call('POST', `/payments/${encodeURIComponent(payA.created.data.id)}/verify`, { token: ownerToken });
  check('payment: verify reports SUCCESS', verified.status === 200 && verified.data.status === 'SUCCESS', verified.data?.status);
  const [[paid]] = await db.query('SELECT payment_status,booking_state FROM bookings WHERE id=?', [heldA.id]);
  check('payment: booking is now paid and confirmed', paid.payment_status === 'paid' && paid.booking_state === 'confirmed');
  const stranger = await call('POST', '/auth/verify-phone-token', { body: { firebase_id_token: await googleIdToken(`e2e-stranger-${RUN}`, `e2e.stranger.${RUN.toLowerCase()}@example.com`, 'Stranger') } });
  const peek = await call('GET', `/payments/${encodeURIComponent(payA.created.data.id)}`, { token: stranger.data.token });
  check("payment: another customer cannot read this payment", peek.status === 404 || peek.status === 403, `${peek.status}`);
}
const payB = await payFor(plateB, 'B');
await sendWebhook(payB.created.data, process.env.BANK_WEBHOOK_SECRET);
const [[bookingB]] = await db.query('SELECT id,payment_status FROM bookings WHERE registration_plate=?', [plateB]);
check('payment: second car paid for the same slot', bookingB?.payment_status === 'paid');

// 7. Owner assigns washers: double-booking shield
{
  const a = await call('POST', '/admin/assign-staff', { token: admin, body: { booking_id: heldA.id, staff_id: w1.id } });
  check('assign: washer 1 → booking A at 10:00', a.status === 200, `${a.status} ${a.data?.error || ''}`);
  const clash = await call('POST', '/admin/assign-staff', { token: admin, body: { booking_id: bookingB.id, staff_id: w1.id } });
  check('assign: washer 1 → booking B at the same 10:00 is refused with 409', clash.status === 409, `${clash.status} ${clash.data?.error || ''}`);
  const off = await call('POST', '/admin/assign-staff', { token: admin, body: { booking_id: bookingB.id, staff_id: inactive.id } });
  check('assign: a deactivated washer cannot be assigned', off.status === 422, `${off.status}`);
  const b = await call('POST', '/admin/assign-staff', { token: admin, body: { booking_id: bookingB.id, staff_id: w2.id } });
  check('assign: washer 2 → booking B works', b.status === 200, `${b.status}`);
  const list = await call('GET', '/admin/bookings', { token: admin });
  const rows = Array.isArray(list.data) ? list.data : list.data?.bookings || [];
  check('admin: bookings list shows booking A with washer 1', rows.some(r => Number(r.id) === Number(heldA.id) && Number(r.staff_id) === w1.id));
}

// 8. Washer job: start code, photos, complete
{
  const jobs = await call('GET', '/staff/jobs?status=upcoming', { token: w1.token });
  const job = (Array.isArray(jobs.data) ? jobs.data : []).find(j => Number(j.id) === Number(heldA.id));
  check('job: washer 1 sees booking A in Upcoming', jobs.status === 200 && Boolean(job), `${jobs.status}`);
  check('job: the job list never shows the start code', job && !Object.keys(job).some(k => /otp/i.test(k) && job[k]));
  check('job: washer sees the customer contact number', job && /9876543210/.test(String(job.contact_phone || job.customer_phone || '')));
  const other = await call('GET', '/staff/jobs?status=upcoming', { token: w2.token });
  check("job: washer 2 does not see washer 1's job", !(Array.isArray(other.data) ? other.data : []).some(j => Number(j.id) === Number(heldA.id)));
  const wrongCode = heldA.start_otp === '0000' ? '1111' : '0000';
  const wrong = await call('POST', '/staff/verify-otp', { token: w1.token, body: { booking_id: heldA.id, entered_otp: wrongCode } });
  check('start code: a wrong code is refused with 400', wrong.status === 400, `${wrong.status} ${wrong.data?.error || ''}`);
  const thief = await call('POST', '/staff/verify-otp', { token: w2.token, body: { booking_id: heldA.id, entered_otp: heldA.start_otp } });
  check("start code: another washer cannot start this job", thief.status === 404 || thief.status === 403, `${thief.status}`);
  const right = await call('POST', '/staff/verify-otp', { token: w1.token, body: { booking_id: heldA.id, entered_otp: heldA.start_otp } });
  check('start code: the right code starts the wash', right.status === 200, `${right.status} ${right.data?.error || ''}`);
  const [[started]] = await db.query('SELECT job_status,otp_verified_at FROM bookings WHERE id=?', [heldA.id]);
  check('start code: job is in_progress with the time recorded', started.job_status === 'in_progress' && Boolean(started.otp_verified_at));
  const replay = await call('POST', '/staff/verify-otp', { token: w1.token, body: { booking_id: heldA.id, entered_otp: heldA.start_otp } });
  check('start code: the code cannot be used again', replay.status >= 400, `${replay.status}`);

  const early = await call('POST', '/staff/complete-job', { token: w1.token, body: { booking_id: heldA.id } });
  check('complete: refused before photos are uploaded', early.status >= 400, `${early.status}`);
  const photos = phase => { const form = new FormData(); form.append('booking_id', String(heldA.id)); form.append('phase', phase); for (let i = 0; i < 4; i += 1) form.append('photos', new Blob([JPEG], { type: 'image/jpeg' }), `${phase}-${i}.jpg`); return form; };
  const fake = new FormData(); fake.append('booking_id', String(heldA.id)); fake.append('phase', 'before'); fake.append('photos', new Blob([Buffer.from('not an image at all')], { type: 'image/jpeg' }), 'fake.jpg');
  const notImage = await call('POST', '/staff/upload-photos', { token: w1.token, body: fake });
  check('photos: a file that is not really an image is refused', notImage.status === 422 || notImage.status === 400, `${notImage.status}`);
  const before = await call('POST', '/staff/upload-photos', { token: w1.token, body: photos('before') });
  check('photos: 4 before photos uploaded (multipart)', before.status === 200, `${before.status} ${before.data?.error || ''}`);
  const after = await call('POST', '/staff/upload-photos', { token: w1.token, body: photos('after') });
  check('photos: 4 after photos uploaded', after.status === 200, `${after.status}`);
  const [[stored]] = await db.query('SELECT before_photos,after_photos FROM bookings WHERE id=?', [heldA.id]);
  const urls = [...(stored.before_photos || []), ...(stored.after_photos || [])].map(String);
  check('photos: database holds 8 photo URLs, not image data', urls.length === 8 && urls.every(u => /^(https?:\/\/|\/uploads\/)/.test(u) && !u.startsWith('data:') && u.length < 500), urls[0]);
  const done = await call('POST', '/staff/complete-job', { token: w1.token, body: { booking_id: heldA.id, staff_remarks: 'E2E wash done' } });
  check('complete: job completed (push notice runs without error)', done.status === 200, `${done.status} ${done.data?.error || ''}`);
  const [[final]] = await db.query('SELECT job_status,staff_remarks FROM bookings WHERE id=?', [heldA.id]);
  check('complete: database shows completed with remarks', final.job_status === 'completed' && final.staff_remarks === 'E2E wash done');
  const history = await call('GET', '/payments/history', { token: ownerToken });
  const mine = (Array.isArray(history.data) ? history.data : []).find(p => p.id === payA.created.data.id);
  check('customer: My bookings shows the wash as completed', mine?.jobStatus === 'completed', mine?.jobStatus);
}

await db.end();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? `; failed: ${failed.map(f => f.name).join(' | ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
