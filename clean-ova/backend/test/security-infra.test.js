import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { tokenFor } from '../src/middleware/auth.js';

process.env.JWT_SECRET ||= 'unit-test-secret-0123456789abcdefghijklmnop';
const security = await import('../src/middleware/security.js');
const limits = await import('../src/middleware/rateLimit.js');
const { validateEnv, parseTrustProxy, parseOrigins, corsOptions, uploadsGuard, errorHandler, createDbGate, isDbUnavailableError } = security;

const strong = 'f3a9c1d7e5b2084a6c9e1f3b5d7a9c0e2f4a6b8c';
const liveBase = {
  LIVE_MODE: 'true', JWT_SECRET: strong, DB_HOST: 'db', DB_USER: 'u', DB_NAME: 'n', DB_PASSWORD: 'p',
  CORS_ORIGINS: 'https://admin.example.com', PAYMENT_PROVIDER: 'razorpay',
  RAZORPAY_KEY_ID: 'rzp_live_x', RAZORPAY_KEY_SECRET: 'k', RAZORPAY_WEBHOOK_SECRET: 'whsec-0123456789abcdef'
};

async function serve(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

test('validateEnv accepts a complete live config', () => {
  assert.deepEqual(validateEnv(liveBase).errors, []);
});

test('validateEnv rejects weak JWT secret, wildcard CORS, missing webhook secret and sandbox payments in live mode', () => {
  assert.ok(validateEnv({ ...liveBase, JWT_SECRET: 'short' }).errors.some(e => e.includes('JWT_SECRET')));
  assert.ok(validateEnv({ ...liveBase, JWT_SECRET: 'replace-with-a-long-random-secret' }).errors.length);
  assert.ok(validateEnv({ ...liveBase, JWT_SECRET: 'a'.repeat(40) }).errors.length, 'low-entropy secret');
  assert.ok(validateEnv({ ...liveBase, CORS_ORIGINS: '*' }).errors.some(e => e.includes('CORS')));
  assert.ok(validateEnv({ ...liveBase, RAZORPAY_WEBHOOK_SECRET: '' }).errors.some(e => e.includes('RAZORPAY_WEBHOOK_SECRET')));
  assert.ok(validateEnv({ ...liveBase, PAYMENT_PROVIDER: 'direct_upi', PAYMENT_MODE: 'sandbox' }).errors.length);
  assert.ok(validateEnv({ ...liveBase, RATE_LIMIT_DISABLED: 'true' }).errors.length);
  assert.ok(validateEnv({ ...liveBase, DB_PASSWORD: '' }).errors.length);
});

test('validateEnv lets live mode start without Razorpay keys only when payments are switched off', () => {
  const noKeys = { ...liveBase, RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '' };
  assert.ok(validateEnv(noKeys).errors.some(e => e.includes('RAZORPAY_KEY_ID')));
  const off = validateEnv({ ...noKeys, PAYMENTS_ENABLED: 'false' });
  assert.deepEqual(off.errors, []);
  assert.ok(off.warnings.some(w => w.includes('PAYMENTS_ENABLED=false')));
});

test('validateEnv only warns about a weak secret in development', () => {
  const result = validateEnv({ JWT_SECRET: 'dev', DB_HOST: 'h', DB_USER: 'u', DB_NAME: 'n' });
  assert.equal(result.errors.length, 0);
  assert.equal(result.warnings.length, 1);
});

test('trust proxy parsing: 1 hop in live by default, "true" refused, "false" disables', () => {
  assert.equal(parseTrustProxy(undefined, true), 1);
  assert.equal(parseTrustProxy(undefined, false), false);
  assert.equal(parseTrustProxy('false', true), false);
  assert.equal(parseTrustProxy('2', true), 2);
  assert.equal(parseTrustProxy('loopback', false), 'loopback');
  assert.throws(() => parseTrustProxy('true', true));
});

test('CORS allow-list: exact origins only, CORS_ORIGINS wins over CLIENT_ORIGINS', () => {
  assert.deepEqual(parseOrigins({ CORS_ORIGINS: 'https://a.com/, https://b.com', CLIENT_ORIGINS: 'https://c.com' }), ['https://a.com', 'https://b.com']);
  assert.deepEqual(parseOrigins({ LIVE_MODE: 'true' }), []);
  const { origin } = corsOptions(['https://a.com']);
  const check = value => new Promise(resolve => origin(value, (_, allowed) => resolve(allowed)));
  return Promise.all([
    check('https://a.com').then(v => assert.equal(v, true)),
    check('https://evil.com').then(v => assert.equal(v, false)),
    check(undefined).then(v => assert.equal(v, true))
  ]);
});

test('uploads guard serves only plain image paths', async () => {
  const app = express();
  app.use('/uploads', uploadsGuard, (req, res) => res.json({ served: req.path }));
  await serve(app, async base => {
    assert.equal((await fetch(`${base}/uploads/bookings/1/before/abc.jpg`)).status, 200);
    for (const path of ['/uploads/..%2F..%2F.env', '/uploads/x.html', '/uploads/x.svg', '/uploads/.env', '/uploads/', '/uploads/a%00.jpg']) {
      assert.equal((await fetch(`${base}${path}`)).status, 404, path);
    }
    const ok = await fetch(`${base}/uploads/a.png`);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(`${base}/uploads/a.png`, { method: 'POST' })).status, 405);
  });
});

test('error handler hides 5xx details and stacks in live mode, maps DB outages to 503', async () => {
  let dbDown = 0;
  const app = express();
  app.get('/boom', () => { throw new Error('secret internals at /srv/app.js:12'); });
  app.get('/bad', () => { throw Object.assign(new Error('Bad input'), { status: 400 }); });
  app.get('/db', () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', fatal: true }); });
  app.use(errorHandler({ liveMode: true, onDbError: () => { dbDown += 1; }, log: () => {} }));
  await serve(app, async base => {
    const boom = await fetch(`${base}/boom`);
    assert.equal(boom.status, 500);
    const text = await boom.text();
    assert.ok(!text.includes('secret') && !text.includes('.js'));
    assert.deepEqual(await (await fetch(`${base}/bad`)).json(), { error: 'Bad input' });
    const db = await fetch(`${base}/db`);
    assert.equal(db.status, 503);
    assert.equal(db.headers.get('retry-after'), '5');
    assert.equal(dbDown, 1);
  });
});

test('DB gate fails fast during the cool-down window, then lets traffic through', () => {
  let now = 1000;
  const gate = createDbGate({ coolDownMs: 3000, now: () => now });
  const run = () => {
    let status = 200;
    const res = { set() {}, status(code) { status = code; return { json() {} }; } };
    gate.middleware({}, res, () => {});
    return status;
  };
  assert.equal(run(), 200);
  gate.markDown();
  assert.equal(run(), 503);
  now += 3001;
  assert.equal(run(), 200);
  assert.ok(isDbUnavailableError({ message: 'Queue limit reached.' }));
  assert.ok(!isDbUnavailableError({ code: 'ER_DUP_ENTRY' }));
  // A slow Razorpay / Firebase call has the same network codes but is not a database outage.
  assert.ok(!isDbUnavailableError({ code: 'ETIMEDOUT', message: 'Razorpay request timed out' }));
  assert.ok(!isDbUnavailableError({ code: 'ECONNRESET' }));
  assert.ok(isDbUnavailableError({ code: 'ETIMEDOUT', fatal: true }));
  assert.ok(isDbUnavailableError({ code: 'ER_CON_COUNT_ERROR' }));
});

test('rate-limit keys: IPv6 collapsed to /64, verified JWT keyed by account, forged JWT falls back to IP', () => {
  assert.equal(limits.ipKey('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(limits.ipKey('2001:db8:1:2:ffff:1:2:3'), '2001:db8:1:2::/64');
  assert.equal(limits.ipKey('::ffff:10.0.0.1'), '10.0.0.1');
  const token = tokenFor({ role: 'customer', id: 42 }, '1h');
  assert.equal(limits.clientKey({ headers: { authorization: `Bearer ${token}` }, ip: '1.1.1.1' }), 'customer:42');
  const forged = jwt.sign({ role: 'customer', id: 43 }, 'not-the-secret', { issuer: 'clean-ova-api', audience: 'clean-ova-apps' });
  assert.equal(limits.clientKey({ headers: { authorization: `Bearer ${forged}` }, ip: '1.1.1.1' }), 'ip:1.1.1.1');
  assert.equal(limits.perInstance(1200, 2), 600);
  assert.equal(limits.perInstance(1, 4), 1);
});

test('with trust proxy = 1, a spoofed X-Forwarded-For cannot dodge the limiter', async () => {
  const app = express();
  app.set('trust proxy', 1);
  // Simulates the reverse proxy: it overwrites X-Forwarded-For with the real address.
  app.use((req, _res, next) => { req.headers['x-forwarded-for'] = '203.0.113.9'; next(); });
  app.use(limits.createLimiter({ max: 3 }));
  app.get('/', (_, res) => res.json({ ok: true }));
  await serve(app, async base => {
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await fetch(base, { headers: { 'X-Forwarded-For': `10.0.0.${i}` } })).status);
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
  });
});

test('authenticated users get their own bucket behind a shared NAT address', async () => {
  const app = express();
  app.use(limits.createLimiter({ max: 2, anonymousMax: 1 }));
  app.get('/', (_, res) => res.json({ ok: true }));
  const a = tokenFor({ role: 'customer', id: 1 }, '1h');
  const b = tokenFor({ role: 'customer', id: 2 }, '1h');
  await serve(app, async base => {
    const get = token => fetch(base, token ? { headers: { Authorization: `Bearer ${token}` } } : {}).then(r => r.status);
    assert.deepEqual([await get(a), await get(a), await get(a)], [200, 200, 429]);
    assert.deepEqual([await get(b), await get(b)], [200, 200]);
    assert.deepEqual([await get(), await get()], [200, 429]);
  });
});
