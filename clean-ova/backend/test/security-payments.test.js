import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { db } from '../src/config/db.js';
import { quoteForBooking, sameBookingRequest, paymentWebhook, MIN_PAYABLE_PAISE } from '../src/controllers/paymentController.js';
import { applyProviderResult, couponUsage, requestProviderRefund } from '../src/payments/paymentService.js';
import { razorpayProvider } from '../src/payments/razorpayProvider.js';
import { lockSlotCapacity } from '../src/services/vehicleBookingGuard.js';
import { slotTimingError } from '../src/utils/vehicleBooking.js';

process.env.PAYMENT_MODE = 'sandbox';
process.env.PAYMENT_PROVIDER = 'direct_upi';
process.env.UPI_MERCHANT_VPA = 'merchant@bank';
process.env.BANK_WEBHOOK_SECRET = 'sec-test-secret';
delete process.env.PAYMENT_TAX_RATE_BPS;
delete process.env.PAYMENT_ADDITIONAL_CHARGES_PAISE;
// The pool's idle-connection timer would otherwise keep the test process alive.
after(() => db.end().catch(() => {}));

/** A connection whose answers come from `handler(sql, params)`; every call is recorded. */
function fakeConnection(handler) {
  const calls = [];
  return {
    calls,
    async execute(sql, params = []) {
      calls.push({ sql, params });
      const answer = await handler(sql, params);
      return answer === undefined ? [{ affectedRows: 1 }] : answer;
    },
    // Session settings such as the transaction isolation level; not recorded.
    async query() { return [{ affectedRows: 0 }]; },
    async beginTransaction() {},
    async commit() { calls.push({ sql: 'COMMIT' }); },
    async rollback() { calls.push({ sql: 'ROLLBACK' }); },
    release() {}
  };
}

/** Routes the shared pool (db.execute / db.getConnection) to one fake for the duration of a test. */
function useFakeDb(t, connection) {
  const original = { execute: db.execute, getConnection: db.getConnection };
  db.execute = (...args) => connection.execute(...args);
  db.getConnection = async () => connection;
  t.after(() => Object.assign(db, original));
}

const bookingBody = {
  car_type: 'sedan', car_model: 'Honda City', registration_plate: 'KA 03 MN 4521', service_type: 'normal',
  pincode: '560067', address: '12 Test Street, Bengaluru', booking_date: '2026-12-10', time_slot: '09:00'
};

function couponRow(overrides = {}) {
  return {
    id: 5, code: 'SAVE50', discount_type: 'fixed', discount_value_paise: 5000, discount_percent_bps: null, max_discount_paise: null,
    min_order_paise: 0, first_booking_only: 0, usage_limit: null, per_user_limit: null, applicable_service_type: null,
    is_active: 1, valid_from: null, valid_until: null, ...overrides
  };
}

function quoteDb({ coupon, redeemed = { total: 0, mine: 0 }, held = { total: 0, mine: 0 }, price = '349.00' }) {
  return fakeConnection(sql => {
    if (sql.includes('FROM service_areas')) return [[{ id: 1 }]];
    if (sql.includes('FROM pricing')) return [[{ price }]];
    if (sql.includes('FROM coupons')) return [coupon ? [coupon] : []];
    if (sql.includes('FROM coupon_redemptions')) return [[redeemed]];
    if (sql.includes('FROM payments')) return [[held]];
    if (sql.includes('vehicle_slot_locks') && sql.includes('SELECT')) return [[{ vehicle_key: 'k' }]];
    return undefined;
  });
}

// ---- Coupons -------------------------------------------------------------

test('coupon usage counts unpaid unexpired holds when asked, excluding the payment being confirmed', async () => {
  const connection = fakeConnection(sql => {
    if (sql.includes('FROM coupon_redemptions')) return [[{ total: 1, mine: 0 }]];
    if (sql.includes('FROM payments')) return [[{ total: 2, mine: 1 }]];
    return undefined;
  });
  assert.deepEqual(await couponUsage(connection, 5, 9), { total: 1, mine: 0 });
  assert.deepEqual(await couponUsage(connection, 5, 9, { includeHolds: true, excludePaymentId: 44 }), { total: 3, mine: 1 });
  const holdQuery = connection.calls.find(call => call.sql.includes('FROM payments'));
  assert.match(holdQuery.sql, /payment_status IN \('CREATED','PENDING','VERIFYING'\) AND expires_at>UTC_TIMESTAMP\(\)/);
  assert.deepEqual(holdQuery.params, [9, 5, 44]);
});

test('race: the last use of a coupon cannot be quoted twice while another checkout holds it', async () => {
  const coupon = couponRow({ usage_limit: 1 });
  const connection = quoteDb({ coupon, held: { total: 1, mine: 0 } });
  await assert.rejects(quoteForBooking(connection, { ...bookingBody, coupon_code: 'save50' }, 9, true), { status: 409, message: /fully claimed/ });
  assert.ok(connection.calls.some(call => /FROM coupons WHERE id=\? FOR UPDATE/.test(call.sql)), 'limited coupon row must be locked');
  assert.ok(!connection.calls.some(call => /service_areas.*FOR UPDATE/s.test(call.sql)), 'whole pincode must not be locked');
});

test('race: one customer cannot open parallel checkouts on a once-per-customer coupon', async () => {
  const coupon = couponRow({ per_user_limit: 1 });
  const connection = quoteDb({ coupon, held: { total: 1, mine: 1 } });
  await assert.rejects(quoteForBooking(connection, { ...bookingBody, coupon_code: 'SAVE50' }, 9, true), { status: 409, message: /unfinished payment/ });
  assert.ok(connection.calls.some(call => call.sql.includes('vehicle_slot_locks') && call.sql.includes('FOR UPDATE')), 'per-customer coupon key must be locked');
  const used = quoteDb({ coupon, redeemed: { total: 1, mine: 1 } });
  await assert.rejects(quoteForBooking(used, { ...bookingBody, coupon_code: 'SAVE50' }, 9, true), /already used/);
});

test('unknown, disabled and not-yet-started coupons all get the same answer', async () => {
  const future = new Date(Date.now() + 86_400_000);
  for (const coupon of [null, couponRow({ is_active: 0 }), couponRow({ valid_from: future })]) {
    await assert.rejects(quoteForBooking(quoteDb({ coupon }), { ...bookingBody, coupon_code: 'GUESS1' }, 9), { status: 422, message: 'This coupon is not active' });
  }
});

test('price comes only from the server; a 100% coupon cannot create a zero-rupee payment', async () => {
  const quote = await quoteForBooking(quoteDb({ coupon: null }), { ...bookingBody, amount_in_paise: 1, discount_paise: 34900, total_amount: 1 }, 9);
  assert.equal(quote.totals.payableAmountPaise, 34900);
  const free = couponRow({ discount_type: 'percentage', discount_value_paise: null, discount_percent_bps: 10000 });
  await assert.rejects(quoteForBooking(quoteDb({ coupon: free }), { ...bookingBody, coupon_code: 'SAVE50' }, 9), /below the minimum/);
  assert.equal(MIN_PAYABLE_PAISE, 100);
});

// ---- Booking input ----------------------------------------------------------

test('only 30-minute grid slots are bookable, so capacity cannot be bypassed with 09:07', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  assert.match(slotTimingError({ booking_date: '2026-12-03', time_slot: '09:07' }, now), /hour or half hour/);
  assert.equal(slotTimingError({ booking_date: '2026-12-03', time_slot: '09:30' }, now), null);
});

test('slot capacity is serialized per pincode/date/slot, not per pincode', async () => {
  const connection = fakeConnection(sql => (sql.includes('SELECT vehicle_key') ? [[{ vehicle_key: 'x' }]] : undefined));
  const a = await lockSlotCapacity(connection, { pincode: '560067', booking_date: '2026-12-10', time_slot: '09:00' });
  const b = await lockSlotCapacity(connection, { pincode: '560067', booking_date: new Date('2026-12-10T00:00:00Z'), time_slot: '09:00' });
  const c = await lockSlotCapacity(connection, { pincode: '560067', booking_date: '2026-12-10', time_slot: '09:30' });
  assert.equal(a, b, 'a DB Date and a request string lock the same slot');
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('an Idempotency-Key replay must describe the same booking', () => {
  const stored = {
    car_type: 'sedan', service_type: 'normal', pincode: '560067', booking_date: new Date('2026-12-10T00:00:00Z'),
    time_slot: '09:00', registration_plate: 'KA 03 MN 4521', coupon_code: null
  };
  assert.equal(sameBookingRequest(stored, { ...bookingBody, registration_plate: 'ka03mn4521' }), true);
  assert.equal(sameBookingRequest(stored, { ...bookingBody, time_slot: '10:00' }), false);
  assert.equal(sameBookingRequest(stored, { ...bookingBody, coupon_code: 'SAVE50' }), false);
  assert.equal(sameBookingRequest({ ...stored, coupon_code: 'SAVE50' }, { ...bookingBody, coupon_code: ' save50 ' }), true);
});

// ---- Payment confirmation ----------------------------------------------------

function paymentRow(overrides = {}) {
  return {
    id: 44, payment_reference: 'PAY-1', merchant_transaction_id: 'PAY-1', provider: 'sandbox', provider_order_id: null,
    booking_id: 70, user_id: 9, coupon_id: null, amount_in_paise: 34900, currency: 'INR', payment_status: 'PENDING',
    expires_at: new Date(Date.now() + 600_000), discount_paise: 0, registration_plate: 'KA 03 MN 4521',
    booking_date: new Date('2026-12-10T00:00:00Z'), time_slot: '09:00', pincode: '560067', service_type: 'normal',
    booking_code: 'BK-1', start_otp: '4321', fcm_token: null, ...overrides
  };
}

function paymentDb(payment, extra = () => undefined) {
  const state = { payment, refunds: [] };
  const connection = fakeConnection(async (sql, params) => {
    const custom = await extra(sql, params, state);
    if (custom !== undefined) return custom;
    if (sql.includes('FROM payments p')) return [[{ ...state.payment }]];
    if (sql.startsWith('UPDATE payments SET payment_status=')) {
      const match = sql.match(/payment_status='([A-Z_]+)'/);
      if (match) state.payment.payment_status = match[1];
      else state.payment.payment_status = params[0];
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('INSERT INTO refunds')) { state.refunds.push({ sql, params }); return [{ affectedRows: 1 }]; }
    if (sql.includes('UPDATE refunds')) return [{ affectedRows: 1 }];
    if (sql.includes('SELECT vehicle_key')) return [[{ vehicle_key: 'x' }]];
    if (sql.includes('SELECT user_id FROM bookings')) return [[]];
    if (sql.includes('FROM bookings b')) return [[]];
    if (sql.includes('COALESCE(SUM(amount_in_paise),0) AS total FROM refunds')) return [[{ total: 0 }]];
    if (sql.includes('FROM staff')) return [[{ count: 3 }]];
    if (sql.includes('COUNT(*) AS count FROM bookings')) return [[{ count: 0 }]];
    return undefined;
  });
  return { connection, state };
}

test('a replayed success for a partially refunded payment changes nothing', async t => {
  const { connection } = paymentDb(paymentRow({ payment_status: 'PARTIALLY_REFUNDED' }));
  useFakeDb(t, connection);
  await applyProviderResult({ paymentReference: 'PAY-1', result: { status: 'SUCCESS', amountInPaise: 34900, currency: 'INR' }, source: 'webhook' });
  assert.ok(!connection.calls.some(call => call.sql.startsWith('UPDATE')), 'no writes for a terminal payment');
});

test('provider results for a different Razorpay link or amount are rejected', async t => {
  const { connection } = paymentDb(paymentRow({ provider: 'razorpay', provider_order_id: 'plink_mine' }));
  useFakeDb(t, connection);
  await assert.rejects(applyProviderResult({ paymentReference: 'PAY-1', result: { status: 'SUCCESS', providerOrderId: 'plink_other', amountInPaise: 34900, currency: 'INR' } }), /order reference/);
  await assert.rejects(applyProviderResult({ paymentReference: 'PAY-1', result: { status: 'SUCCESS', providerOrderId: 'plink_mine', amountInPaise: 100, currency: 'INR' } }), /amount or currency/);
  await assert.rejects(applyProviderResult({ paymentReference: 'PAY-1', result: { status: 'SUCCESS', amountInPaise: 34900, currency: 'USD' } }), /amount or currency/);
});

test('a late payment whose coupon was taken is refunded automatically, keeping the provider payment id', async t => {
  const payment = paymentRow({ coupon_id: 5, discount_paise: 5000, amount_in_paise: 29900, expires_at: new Date(Date.now() - 60_000), payment_status: 'EXPIRED' });
  let claimed = 0;
  const { connection, state } = paymentDb(payment, (sql, params) => {
    if (sql.includes('FROM coupons WHERE id=? FOR UPDATE')) return [[couponRow({ usage_limit: 1 })]];
    if (sql.includes('FROM coupon_redemptions')) return [[{ total: 0, mine: 0 }]];
    if (sql.includes('FROM payments') && sql.includes('coupon_id=?')) return [[{ total: 1, mine: 0 }]]; // someone else holds it now
    if (sql.includes("SET refund_status='PROCESSING'")) { claimed += 1; return [{ affectedRows: claimed === 1 ? 1 : 0 }]; }
    if (sql.includes('FROM refunds r JOIN payments p')) return [[{ amount_in_paise: 29900, reason: 'x', payment_reference: 'PAY-1' }]];
    return undefined;
  });
  useFakeDb(t, connection);
  const result = { status: 'SUCCESS', amountInPaise: 29900, currency: 'INR', bankTransactionId: 'pay_123' };
  await applyProviderResult({ paymentReference: 'PAY-1', result, source: 'webhook' });
  assert.equal(state.payment.payment_status, 'REFUND_PENDING');
  assert.equal(state.refunds.length, 1);
  assert.match(state.refunds[0].sql, /'REFUND_REQUIRED'/);
  const resolution = connection.calls.find(call => call.sql.includes('bank_transaction_id=COALESCE'));
  assert.ok(resolution.params.includes('pay_123'), 'provider payment id must be stored so the refund can be sent');
  assert.ok(!connection.calls.some(call => call.sql.includes('INSERT INTO coupon_redemptions')));
  // The refund is sent after commit; wait for it while the fake DB is still installed.
  const sent = () => connection.calls.some(call => (call.params || []).includes('auto_refund_sent') || (call.params || []).includes('auto_refund_failed'));
  for (let i = 0; i < 200 && !sent(); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(claimed, 1, 'automatic refund is claimed exactly once');
  assert.ok(connection.calls.some(call => (call.params || []).includes('auto_refund_sent')));
});

test('a late payment re-opens the cancelled job only when the slot still has room', async t => {
  const { connection, state } = paymentDb(paymentRow({ payment_status: 'EXPIRED', expires_at: new Date(Date.now() - 60_000) }));
  useFakeDb(t, connection);
  await applyProviderResult({ paymentReference: 'PAY-1', result: { status: 'SUCCESS', amountInPaise: 34900, currency: 'INR' } });
  assert.equal(state.payment.payment_status, 'SUCCESS');
  const confirm = connection.calls.find(call => call.sql.startsWith('UPDATE bookings') && call.sql.includes("booking_state='confirmed'"));
  assert.match(confirm.sql, /job_status=IF\(job_status='cancelled','assigned',job_status\)/);
  assert.ok(connection.calls.some(call => call.sql.includes('SELECT vehicle_key') && call.params[0] && call.params[0].length === 64), 'slot lock taken before the late capacity check');
});

// ---- Refunds -----------------------------------------------------------------

test('refunds are claimed before the provider is called, so a second click cannot refund twice', async t => {
  const { connection, state } = paymentDb(paymentRow({ payment_status: 'SUCCESS' }));
  useFakeDb(t, connection);
  const first = await requestProviderRefund({ paymentReference: 'PAY-1', reason: 'customer request', adminEmail: 'owner@example.com' });
  assert.equal(first.status, 'REFUND_PENDING');
  assert.equal(state.payment.payment_status, 'REFUND_PENDING');
  await assert.rejects(requestProviderRefund({ paymentReference: 'PAY-1', reason: 'customer request', adminEmail: 'owner@example.com' }), /verified payment/);
  assert.equal(state.refunds.length, 1);
});

test('refund amount cannot exceed what is left after earlier refunds', async t => {
  const { connection } = paymentDb(paymentRow({ payment_status: 'PARTIALLY_REFUNDED' }), sql => {
    if (sql.includes('COALESCE(SUM(amount_in_paise),0) AS total FROM refunds')) return [[{ total: 30000 }]];
    return undefined;
  });
  useFakeDb(t, connection);
  await assert.rejects(requestProviderRefund({ paymentReference: 'PAY-1', amountInPaise: 5000, reason: 'customer request' }), /Refund amount is invalid/);
  await assert.rejects(requestProviderRefund({ paymentReference: 'PAY-1', amountInPaise: -5, reason: 'customer request' }), /Refund amount is invalid/);
  assert.ok(!connection.calls.some(call => call.sql.includes('INSERT INTO refunds')));
});

// ---- Webhooks ----------------------------------------------------------------

function fakeRes() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
const sign = body => crypto.createHmac('sha256', process.env.BANK_WEBHOOK_SECRET).update(body).digest('hex');

test('webhook refuses a body that was not captured raw instead of crashing', async () => {
  const res = fakeRes();
  let failure;
  await paymentWebhook({ params: { provider: 'sandbox' }, body: {}, headers: {} }, res, error => { failure = error; });
  assert.equal(failure, undefined);
  assert.equal(res.statusCode, 400);
});

test('webhook: a retried event that failed half-way is processed again; the reply never carries the start code', async t => {
  const body = JSON.stringify({ id: 'evt-1', merchantTransactionId: 'PAY-1', status: 'SUCCESS', amountInPaise: 34900, currency: 'INR' });
  const { connection, state } = paymentDb(paymentRow(), sql => {
    if (sql.includes('INSERT INTO payment_webhook_events')) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
    if (sql.includes('SELECT processed_at')) return [[{ processed_at: null }]];
    return undefined;
  });
  useFakeDb(t, connection);
  const res = fakeRes();
  let failure;
  await paymentWebhook({ params: { provider: 'sandbox' }, body: Buffer.from(body), headers: { 'x-cleanova-sandbox-signature': sign(body) } }, res, error => { failure = error; });
  assert.equal(failure, undefined);
  assert.equal(state.payment.payment_status, 'SUCCESS');
  assert.equal(res.body.payment.status, 'SUCCESS');
  assert.ok(!JSON.stringify(res.body).includes('4321'), 'start code must not be echoed');
});

test('webhook: a processed duplicate is a no-op', async t => {
  const body = JSON.stringify({ id: 'evt-1', merchantTransactionId: 'PAY-1', status: 'SUCCESS', amountInPaise: 34900, currency: 'INR' });
  const { connection } = paymentDb(paymentRow(), sql => {
    if (sql.includes('INSERT INTO payment_webhook_events')) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
    if (sql.includes('SELECT processed_at')) return [[{ processed_at: new Date() }]];
    return undefined;
  });
  useFakeDb(t, connection);
  const res = fakeRes();
  await paymentWebhook({ params: { provider: 'sandbox' }, body: Buffer.from(body), headers: { 'x-cleanova-sandbox-signature': sign(body) } }, res, assert.ifError);
  assert.deepEqual(res.body, { received: true, duplicate: true });
  assert.ok(!connection.calls.some(call => call.sql.startsWith('UPDATE payments')));
});

test('webhook: an event for a payment made with another provider is refused', async t => {
  const body = JSON.stringify({ id: 'evt-2', merchantTransactionId: 'PAY-1', status: 'SUCCESS', amountInPaise: 34900, currency: 'INR' });
  const { connection } = paymentDb(paymentRow({ provider: 'razorpay' }));
  useFakeDb(t, connection);
  const res = fakeRes();
  await paymentWebhook({ params: { provider: 'sandbox' }, body: Buffer.from(body), headers: { 'x-cleanova-sandbox-signature': sign(body) } }, res, assert.ifError);
  assert.equal(res.statusCode, 400);
});

test('Razorpay webhook results carry the link id so a paid event for another link is caught', async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp-webhook-secret';
  const body = JSON.stringify({ event: 'payment_link.paid', created_at: 1, payload: { payment_link: { entity: { id: 'plink_9', reference_id: 'PAY-1', amount_paid: 34900, currency: 'INR' } }, payment: { entity: { id: 'pay_9' } } } });
  const signature = crypto.createHmac('sha256', 'rzp-webhook-secret').update(body).digest('hex');
  const event = await razorpayProvider().handleWebhook({ rawBody: Buffer.from(body), headers: { 'x-razorpay-signature': signature } });
  assert.equal(event.providerOrderId, 'plink_9');
  // A signature over different bytes (re-serialized JSON) must fail.
  const reserialized = JSON.stringify(JSON.parse(body), null, 1);
  await assert.rejects(razorpayProvider().handleWebhook({ rawBody: Buffer.from(reserialized), headers: { 'x-razorpay-signature': signature } }), /signature/);
});

test('createPayment refuses with a clear message while PAYMENTS_ENABLED=false, before touching the database', async () => {
  const { createPayment } = await import('../src/controllers/paymentController.js');
  const before = process.env.PAYMENTS_ENABLED;
  process.env.PAYMENTS_ENABLED = 'false';
  try {
    let status, body;
    const res = { status(code) { status = code; return this; }, json(data) { body = data; return this; } };
    await createPayment({ body: {}, headers: {}, user: { id: 1, role: 'customer' } }, res, error => { throw error; });
    assert.equal(status, 503);
    assert.equal(body.code, 'PAYMENTS_DISABLED');
    assert.match(body.error, /nothing was charged/);
  } finally {
    if (before === undefined) delete process.env.PAYMENTS_ENABLED; else process.env.PAYMENTS_ENABLED = before;
  }
});
