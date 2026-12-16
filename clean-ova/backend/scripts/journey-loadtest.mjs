// Full-journey load test: N customers sign in at the same moment, then each one
// checks the area, prices, a slot and a coupon, creates a payment, gets it
// confirmed by a signed (sandbox) webhook, and opens their bookings. Washers and
// the owner dashboard poll at the same time. Afterwards the database is checked
// for double bookings and lost payments.
//
// Local only. It needs:
//   - the Firebase Auth emulator (real Firebase ID tokens for test phone numbers)
//   - an API started against a throwaway database with the emulator, e.g.
//     See LAUNCH.md section 10 for the exact commands. Never point this at production.
//
// Usage: node scripts/journey-loadtest.mjs --users 500 --washers 40
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { signHmac } from '../src/payments/upi.js';
import { tokenFor } from '../src/middleware/auth.js';

const arg = (name, fallback) => { const index = process.argv.indexOf(`--${name}`); return index > -1 ? process.argv[index + 1] : fallback; };
const USERS = Number(arg('users', 100));
const WASHERS = Number(arg('washers', 40));
const API = arg('api', 'http://127.0.0.1:5064/api');
const EMULATOR = arg('emulator', process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099');
const PROJECT = arg('project', process.env.FIREBASE_PROJECT_ID || 'demo-cleanova');
const RUN = arg('run', String(Date.now() % 100000).padStart(5, '0')); // keeps phone numbers unique per run
if (!/^(127\.0\.0\.1|localhost)(:|\/|$)/.test(new URL(API).host)) throw new Error('Refusing to load-test a non-local API');
if (!/clean_ova_loadtest/.test(process.env.DB_NAME || '')) throw new Error('DB_NAME must be the throwaway clean_ova_loadtest database');

// Plate letters differ per run, so a rerun never collides with an earlier run's bookings.
const SERIES = String.fromCharCode(65 + (Number(RUN) % 26), 65 + (Math.floor(Number(RUN) / 26) % 26), 65 + (Math.floor(Number(RUN) / 676) % 26));
const ALL_SLOTS = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '14:00', '14:30', '15:00', '15:30', '16:00'];
const PINCODE = '560067';
const istDate = days => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);

/* ------------------------------ measurement ------------------------------ */

const stats = new Map();
function record(step, ms, status) {
  const entry = stats.get(step) || { latencies: [], statuses: {} };
  entry.latencies.push(ms);
  entry.statuses[status] = (entry.statuses[status] || 0) + 1;
  stats.set(step, entry);
}
const failures = [];
async function request(step, method, path, { token, body, headers = {}, raw } = {}) {
  const started = performance.now();
  let status = 'ERR';
  try {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal: AbortSignal.timeout(30000)
    });
    status = response.status;
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (status >= 400) failures.push({ step, status, error: data?.error });
    return { status, data };
  } catch (error) {
    failures.push({ step, status: 'ERR', error: error.cause?.code || error.message });
    return { status: 'ERR', data: null };
  } finally { record(step, performance.now() - started, status); }
}
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
function report(title, seconds) {
  console.log(`\n== ${title} (${seconds.toFixed(1)} s)`);
  console.log('step'.padEnd(22), 'count'.padStart(6), 'p50 ms'.padStart(8), 'p95 ms'.padStart(8), 'max ms'.padStart(8), ' statuses');
  for (const [step, { latencies, statuses }] of stats) {
    const sorted = [...latencies].sort((a, b) => a - b);
    console.log(step.padEnd(22), String(sorted.length).padStart(6), pct(sorted, 50).toFixed(0).padStart(8), pct(sorted, 95).toFixed(0).padStart(8), sorted.at(-1).toFixed(0).padStart(8), ' ', JSON.stringify(statuses));
  }
  stats.clear();
}

/* ------------------------------ Firebase emulator sign-in ------------------------------ */

const emu = `http://${EMULATOR}`;
async function emulatorIdToken(phoneNumber) {
  const send = await fetch(`${emu}/identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=fake-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phoneNumber, recaptchaToken: 'emulator' })
  }).then(r => r.json());
  if (!send.sessionInfo) throw new Error(`emulator sendVerificationCode failed: ${JSON.stringify(send)}`);
  return send.sessionInfo;
}
async function signInAll(phones) {
  const sessions = [];
  for (let index = 0; index < phones.length; index += 50) sessions.push(...await Promise.all(phones.slice(index, index + 50).map(emulatorIdToken)));
  const { verificationCodes = [] } = await fetch(`${emu}/emulator/v1/projects/${PROJECT}/verificationCodes`).then(r => r.json());
  const codeFor = new Map(verificationCodes.map(item => [item.sessionInfo, item.code]));
  const tokens = [];
  for (let index = 0; index < sessions.length; index += 50) {
    tokens.push(...await Promise.all(sessions.slice(index, index + 50).map(async sessionInfo => {
      const result = await fetch(`${emu}/identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=fake-key`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionInfo, code: codeFor.get(sessionInfo) })
      }).then(r => r.json());
      if (!result.idToken) throw new Error(`emulator sign-in failed: ${JSON.stringify(result)}`);
      return result.idToken;
    })));
  }
  return tokens;
}

/* ------------------------------ run ------------------------------ */

const db = await mysql.createPool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, connectionLimit: 5 });
const phone = (prefix, index) => `+91${prefix}${RUN}${String(index).padStart(4, '0')}`; // 1 + 5 + 4 = 10 digits

console.log(`Load test: ${USERS} customers, ${WASHERS} washers, run ${RUN}, API ${API}`);

// 1. Washers register through the API; the owner approves them (directly in the test database).
const washerPhones = Array.from({ length: WASHERS }, (_, index) => phone('8', index));
const washerIdTokens = await signInAll(washerPhones);
let started = performance.now();
await Promise.all(washerIdTokens.map((idToken, index) => request('washer register', 'POST', '/staff/register', {
  body: { firebase_id_token: idToken, name: `Load Washer ${RUN}-${index}`, phone: washerPhones[index], email: `washer${RUN}${index}@loadtest.invalid`, area: 'Whitefield', vehicle: 'bike' }
})));
await db.execute(`UPDATE staff SET status='active', approval_status='approved' WHERE name LIKE ?`, [`Load Washer ${RUN}-%`]);
const washerLogins = await Promise.all(washerIdTokens.map(idToken => request('washer sign-in', 'POST', '/auth/firebase', { body: { firebase_id_token: idToken, app_role: 'staff' } })));
const washerTokens = washerLogins.map(result => result.data?.token).filter(Boolean);
report(`${WASHERS} washers register and sign in`, (performance.now() - started) / 1000);

// 2. All customers sign in at the same moment.
const customerPhones = Array.from({ length: USERS }, (_, index) => phone('9', index));
const customerIdTokens = await signInAll(customerPhones);
started = performance.now();
const logins = await Promise.all(customerIdTokens.map(idToken => request('customer sign-in', 'POST', '/auth/verify-phone-token', { body: { firebase_id_token: idToken } })));
report(`${USERS} customers sign in at once`, (performance.now() - started) / 1000);
const tokens = logins.map(result => result.data?.token);

// 3. Every customer books and pays at the same time, while washers and the owner poll.
const webhookSecret = process.env.BANK_WEBHOOK_SECRET;
const adminToken = tokenFor({ role: 'admin', email: (process.env.ADMIN_EMAILS || '').split(',')[0].trim() }, '1h');
let journeysDone = false;
async function journey(token, index) {
  if (!token) return;
  const date = istDate(1 + (index % 7));
  const time_slot = ALL_SLOTS[index % ALL_SLOTS.length];
  const plate = `KA ${String(1 + (index % 50)).padStart(2, '0')} ${SERIES} ${String(1000 + index).slice(-4)}`;
  const booking = { car_type: ['hatchback', 'sedan', 'suv'][index % 3], car_model: ['Maruti Suzuki Swift', 'Honda City', 'Hyundai Creta'][index % 3], registration_plate: plate, service_type: index % 2 ? 'deep' : 'normal', pincode: PINCODE, address: `${index} Load Test Road, Whitefield`, contact_phone: `9${String(700000000 + index).padStart(9, '0')}`, latitude: 12.99, longitude: 77.75, booking_date: date, time_slot };
  await request('get pricing', 'GET', '/get-pricing', { token });
  await request('check pincode', 'POST', '/check-pincode', { token, body: { pincode: PINCODE } });
  await request('check slot', 'POST', '/check-slot-availability', { token, body: { date, time_slot, pincode: PINCODE, registration_plate: plate } });
  await request('price bill', 'POST', '/coupons/validate', { token, body: booking });
  const key = `loadtest-${RUN}-${index}-${Math.random().toString(36).slice(2)}`;
  const created = await request('create payment', 'POST', '/payments/create', { token, body: booking, headers: { 'Idempotency-Key': key } });
  if (!created.data?.id) return;
  // A double tap on "Pay" must return the same payment, never a second one.
  const again = await request('create (double tap)', 'POST', '/payments/create', { token, body: booking, headers: { 'Idempotency-Key': key } });
  if (again.data?.id && again.data.id !== created.data.id) failures.push({ step: 'create (double tap)', status: 'DUPLICATE', error: 'second payment created' });
  const event = JSON.stringify({ id: `evt-${key}`, merchantTransactionId: created.data.merchantTransactionId, status: 'SUCCESS', amountInPaise: Number(created.data.amountInPaise), currency: 'INR', bankTransactionId: `bank-${key}` });
  await request('payment webhook', 'POST', '/payments/webhooks/sandbox', { raw: event, headers: { 'Content-Type': 'application/json', 'x-cleanova-sandbox-signature': signHmac(event, webhookSecret) } });
  const verified = await request('verify payment', 'POST', `/payments/${encodeURIComponent(created.data.id)}/verify`, { token });
  if (verified.data && verified.data.status !== 'SUCCESS') failures.push({ step: 'verify payment', status: verified.data.status, error: 'payment not confirmed after webhook' });
  await request('booking history', 'GET', '/payments/history', { token });
}
async function poller(step, path, token) { while (!journeysDone) { await request(step, 'GET', path, { token }); await new Promise(resolve => setTimeout(resolve, 500)); } }
started = performance.now();
const pollers = [
  ...washerTokens.slice(0, 20).map(token => poller('washer job list', '/staff/jobs?status=upcoming', token)),
  poller('owner bookings', '/admin/bookings?limit=500', adminToken),
  poller('owner payments', '/admin/payments', adminToken)
];
await Promise.all(tokens.map(journey));
journeysDone = true;
await Promise.all(pollers);
report(`${USERS} customers book and pay at once`, (performance.now() - started) / 1000);

// 4. Correctness checks in the database.
const [[{ doubleBooked }]] = await db.query(`
  SELECT COUNT(*) AS doubleBooked FROM bookings a JOIN bookings b
    ON a.id < b.id AND a.plate_compact = b.plate_compact AND a.booking_date = b.booking_date AND a.time_slot = b.time_slot
  WHERE a.job_status <> 'cancelled' AND b.job_status <> 'cancelled'`);
const [[{ overCapacity }]] = await db.query(`
  SELECT COUNT(*) AS overCapacity FROM (SELECT booking_date, time_slot, pincode, COUNT(*) n FROM bookings WHERE booking_state='confirmed' GROUP BY 1,2,3) s
  WHERE s.n > (SELECT COUNT(*) FROM staff WHERE status='active')`);
const [[{ paidNotConfirmed }]] = await db.query(`
  SELECT COUNT(*) AS paidNotConfirmed FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.payment_status='SUCCESS' AND b.booking_state <> 'confirmed'`);
const [[{ paid }]] = await db.query(`SELECT COUNT(*) AS paid FROM payments WHERE payment_status='SUCCESS'`);
// Washers call the number the customer typed for each booking.
const [[{ noContact }]] = await db.query(`SELECT COUNT(*) AS noContact FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE b.address LIKE '% Load Test Road, Whitefield' AND p.created_at > NOW() - INTERVAL 10 MINUTE AND (b.contact_phone IS NULL OR b.contact_phone NOT LIKE '+91__________')`);
await db.end();

const byError = new Map();
for (const failure of failures) { const key = `${failure.step} ${failure.status} ${failure.error || ''}`; byError.set(key, (byError.get(key) || 0) + 1); }
console.log('\n== Checks');
console.log(`customers signed in:            ${tokens.filter(Boolean).length}/${USERS}`);
console.log(`paid bookings in database:      ${paid}`);
console.log(`vehicles double-booked:         ${doubleBooked}`);
console.log(`slots over washer capacity:     ${overCapacity}`);
console.log(`paid but booking not confirmed: ${paidNotConfirmed}`);
console.log(`bookings without contact number: ${noContact}`);
console.log(`failed requests:                ${failures.length}`);
for (const [key, count] of byError) console.log(`  ${count} x ${key}`);
process.exit(failures.length || doubleBooked || overCapacity || paidNotConfirmed || noContact ? 1 : 0);
