import { beginReadCommitted, db } from '../config/db.js';
import { code } from '../utils/booking.js';
import { getPaymentProvider } from '../payments/provider.js';
import { calculateOrderTotals, rupeesToPaise } from '../payments/pricing.js';
import {
  attemptReference,
  paymentReference,
  PaymentVerificationError
} from '../payments/upi.js';
import {
  applyProviderResult,
  couponUsage,
  expirePaymentIfNeeded,
  findPayment,
  findPaymentForCustomer,
  paymentResponse,
  reconcileOpenPayments,
  requestProviderRefund,
  writePaymentAudit
} from '../payments/paymentService.js';
import { assertVehicleSlotAvailable, lockNamedResource, lockSlotCapacity } from '../services/vehicleBookingGuard.js';
import { formatPlate } from '../utils/carDetails.js';
import { bookingInterval, slotTimingError } from '../utils/vehicleBooking.js';
import { otp } from '../utils/booking.js';

class PaymentRequestError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

const configuredTaxRateBps = () => {
  const parsed = Number(process.env.PAYMENT_TAX_RATE_BPS || 0);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10000 ? parsed : 0;
};

const configuredAdditionalChargesPaise = () => {
  const parsed = Number(process.env.PAYMENT_ADDITIONAL_CHARGES_PAISE || 0);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
};

const paymentExpiryMinutes = () => {
  const parsed = Number(process.env.PAYMENT_EXPIRY_MINUTES || 15);
  return Number.isInteger(parsed) && parsed >= 5 && parsed <= 60 ? parsed : 15;
};

function discountForCoupon(coupon, serviceAmountPaise) {
  if (coupon.discount_type === 'fixed') return Math.min(Number(coupon.discount_value_paise), serviceAmountPaise);
  const percentageDiscount = Math.floor((serviceAmountPaise * Number(coupon.discount_percent_bps)) / 10000);
  return Math.min(percentageDiscount, coupon.max_discount_paise === null ? percentageDiscount : Number(coupon.max_discount_paise));
}

// Razorpay and UPI both refuse to collect less than Rs 1.
export const MIN_PAYABLE_PAISE = 100;

/**
 * Server-side price for a booking. Nothing price-related is read from the
 * client except the coupon code. With lockCoupon (payment creation) the coupon
 * is locked so its limits, including unpaid holds, are checked atomically:
 * coupons with a global usage_limit lock the coupon row; per-customer limits
 * lock only that customer's coupon key, so a popular unlimited promo code does
 * not serialize every checkout.
 */
export async function quoteForBooking(connection, input, userId, lockCoupon = false) {
  const [[area]] = await connection.execute('SELECT id FROM service_areas WHERE pincode=? AND is_active=1', [input.pincode]);
  if (!area) throw new PaymentRequestError('Service is unavailable for this pincode');

  const [[rate]] = await connection.execute('SELECT price FROM pricing WHERE car_type=? AND service_type=?', [input.car_type, input.service_type]);
  if (!rate) throw new PaymentRequestError('Pricing is unavailable for this vehicle and service');

  const serviceAmountPaise = rupeesToPaise(rate.price);
  let coupon = null;
  let discountPaise = 0;
  const couponCode = typeof input.coupon_code === 'string' ? input.coupon_code.trim().toUpperCase() : '';
  if (couponCode) {
    const [rows] = await connection.execute('SELECT * FROM coupons WHERE code=?', [couponCode]);
    coupon = rows[0];
    if (coupon && lockCoupon) {
      if (coupon.usage_limit !== null) {
        const [locked] = await connection.execute('SELECT * FROM coupons WHERE id=? FOR UPDATE', [coupon.id]);
        coupon = locked[0];
      } else if (coupon.per_user_limit !== null || coupon.first_booking_only) {
        await lockNamedResource(connection, `coupon|${coupon.id}|user|${userId}`);
      }
    }
    // Unknown, disabled and not-yet-started codes share one message so codes cannot be enumerated.
    const now = Date.now();
    if (!coupon || !coupon.is_active || (coupon.valid_from && new Date(coupon.valid_from).getTime() > now)) {
      throw new PaymentRequestError('This coupon is not active');
    }
    if (coupon.valid_until && new Date(coupon.valid_until).getTime() < now) {
      throw new PaymentRequestError('This coupon has expired');
    }
    if (coupon.applicable_service_type && coupon.applicable_service_type !== input.service_type) {
      throw new PaymentRequestError('This coupon does not apply to the selected service');
    }
    if (serviceAmountPaise < Number(coupon.min_order_paise)) throw new PaymentRequestError('The order value is below the coupon minimum');

    // Unpaid, unexpired payments carrying the coupon count as uses, so parallel
    // checkouts cannot all be quoted the last remaining discount.
    const redeemed = await couponUsage(connection, coupon.id, userId);
    const usage = await couponUsage(connection, coupon.id, userId, { includeHolds: true });
    if (coupon.usage_limit !== null && redeemed.total >= Number(coupon.usage_limit)) throw new PaymentRequestError('This coupon has reached its usage limit');
    if (coupon.per_user_limit !== null && redeemed.mine >= Number(coupon.per_user_limit)) throw new PaymentRequestError('You have already used this coupon');
    if (coupon.per_user_limit !== null && usage.mine >= Number(coupon.per_user_limit)) {
      throw new PaymentRequestError('This coupon is held by your unfinished payment. Complete that payment or try again after it expires.', 409);
    }
    if (coupon.usage_limit !== null && usage.total >= Number(coupon.usage_limit)) {
      throw new PaymentRequestError('This coupon is fully claimed right now. Please try again in a few minutes.', 409);
    }
    if (coupon.first_booking_only) {
      const [[paidBookings]] = await connection.execute(`SELECT COUNT(*) AS count FROM bookings WHERE user_id=? AND payment_status='paid'`, [userId]);
      if (Number(paidBookings.count) > 0) throw new PaymentRequestError('This coupon is only available on your first booking');
    }
    discountPaise = discountForCoupon(coupon, serviceAmountPaise);
  }

  const totals = calculateOrderTotals({
    serviceAmountPaise,
    discountPaise,
    additionalChargesPaise: configuredAdditionalChargesPaise(),
    taxRateBps: configuredTaxRateBps()
  });
  if (totals.payableAmountPaise < MIN_PAYABLE_PAISE) throw new PaymentRequestError('The order total is below the minimum online payment amount');
  return { coupon, totals };
}

async function slotHasCapacity(connection, input) {
  const [[staff]] = await connection.execute(`SELECT COUNT(*) AS count FROM staff WHERE status='active'`);
  const [[reserved]] = await connection.execute(
    `SELECT COUNT(*) AS count FROM bookings
     WHERE booking_date=? AND time_slot=? AND pincode=? AND job_status<>'cancelled'
       AND (booking_state='confirmed' OR (booking_state='reserved' AND payment_hold_until>UTC_TIMESTAMP()))`,
    [input.booking_date, input.time_slot, input.pincode]
  );
  return Number(staff.count) > Number(reserved.count);
}

function requireIdempotencyKey(req) {
  const key = req.get('Idempotency-Key');
  if (!key || key.length < 12 || key.length > 128 || !/^[\x21-\x7E]+$/.test(key)) {
    throw new PaymentRequestError('A valid Idempotency-Key header is required');
  }
  return key;
}

const dateOnly = value => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').slice(0, 10));

// A replayed Idempotency-Key must describe the same booking; otherwise the
// customer would silently get a payment for a different car, slot or coupon.
export function sameBookingRequest(payment, body) {
  const coupon = typeof body.coupon_code === 'string' && body.coupon_code.trim() ? body.coupon_code.trim().toUpperCase() : null;
  return payment.car_type === body.car_type
    && payment.service_type === body.service_type
    && String(payment.pincode) === String(body.pincode)
    && dateOnly(payment.booking_date) === body.booking_date
    && payment.time_slot === body.time_slot
    && payment.registration_plate === formatPlate(body.registration_plate)
    && (payment.coupon_code || null) === coupon;
}

const LOCK_CONTENTION = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
const LOCK_RETRIES = 3;
const IDEMPOTENCY_MISMATCH = 'This Idempotency-Key was already used for a different booking. Start a new payment.';

export async function createPayment(req, res, next) {
  // PAYMENTS_ENABLED=false: the app runs (sign-in, slots, prices) before payment keys exist.
  if (process.env.PAYMENTS_ENABLED === 'false') {
    return res.status(503).json({ error: 'Online payment is not switched on yet. Your booking was not made and nothing was charged. Please try again later.', code: 'PAYMENTS_DISABLED' });
  }
  let connection;
  try {
    const idempotencyKey = requireIdempotencyKey(req);
    const provider = getPaymentProvider();
    // Fails before a booking reservation is created if no valid merchant setup exists.
    await provider.createPayment({});

    connection = await db.getConnection();
    await beginReadCommitted(connection);
    const [[existing]] = await connection.execute(
      `SELECT payment_reference FROM payments WHERE user_id=? AND idempotency_key=? FOR UPDATE`,
      [req.user.id, idempotencyKey]
    );
    if (existing) {
      await connection.commit();
      const payment = await findPaymentForCustomer(existing.payment_reference, req.user.id, connection);
      if (!sameBookingRequest(payment, req.body)) throw new PaymentRequestError(IDEMPOTENCY_MISMATCH);
      return res.json(paymentResponse(payment));
    }

    const timingError = slotTimingError(req.body);
    if (timingError) throw new PaymentRequestError(timingError);
    const quote = await quoteForBooking(connection, req.body, req.user.id, true);
    const vehicle = await assertVehicleSlotAvailable(connection, req.body, { expectedUserId: req.user.id });
    // Lock order everywhere: coupon -> vehicle -> slot.
    await lockSlotCapacity(connection, req.body);
    if (!(await slotHasCapacity(connection, req.body))) throw new PaymentRequestError('That slot was just booked. Please choose another time.', 409);

    // Razorpay links live at least 16 minutes; the slot/coupon hold must not end before the link can still be paid.
    const holdMinutes = provider.id === 'razorpay' ? Math.max(paymentExpiryMinutes(), 17) : paymentExpiryMinutes();
    const expiresAt = new Date(Date.now() + holdMinutes * 60 * 1000);
    const bookingCode = code();
    const paymentRef = paymentReference();
    const merchantTransactionId = paymentRef;
    const interval = bookingInterval(req.body);
    const [bookingInsert] = await connection.execute(
      `INSERT INTO bookings(booking_code,user_id,car_type,car_model,registration_plate,service_type,pincode,address,contact_phone,customer_lat,customer_lng,booking_date,time_slot,starts_at,ends_at,total_amount,payment_status,booking_state,payment_hold_until,job_status,start_otp)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending','reserved',?,'assigned',?)`,
      [
        bookingCode, req.user.id, req.body.car_type, req.body.car_model, vehicle.plate,
        req.body.service_type, req.body.pincode, req.body.address,
        req.body.contact_phone ? `+91${req.body.contact_phone.slice(-10)}` : null,
        req.body.latitude ?? null, req.body.longitude ?? null, req.body.booking_date, req.body.time_slot,
        interval.start, interval.end, quote.totals.payableAmountPaise / 100, expiresAt, otp()
      ]
    );
    const [[customer]] = await connection.execute('SELECT name,email,phone FROM users WHERE id=?', [req.user.id]);
    const intent = await provider.generatePaymentIntent({
      merchantTransactionId,
      amountInPaise: quote.totals.payableAmountPaise,
      bookingCode,
      expiresAt,
      customer: customer || {}
    });
    const paymentMethod = intent.paymentMethod || 'upi_intent';
    const [paymentInsert] = await connection.execute(
      `INSERT INTO payments(payment_reference,booking_id,user_id,coupon_id,provider,merchant_transaction_id,provider_order_id,idempotency_key,amount_in_paise,service_amount_paise,discount_paise,additional_charges_paise,tax_paise,currency,payment_method,payment_status,provider_status,upi_intent_uri,expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING',?,?,?)`,
      [
        paymentRef, bookingInsert.insertId, req.user.id, quote.coupon?.id || null, provider.id, merchantTransactionId, intent.providerOrderId || null,
        idempotencyKey, quote.totals.payableAmountPaise, quote.totals.serviceAmountPaise, quote.totals.discountPaise,
        quote.totals.additionalChargesPaise, quote.totals.taxPaise, 'INR', paymentMethod, intent.providerStatus || 'SANDBOX_INTENT_CREATED', intent.intentUri, expiresAt
      ]
    );
    await connection.execute(
      `INSERT INTO payment_attempts(payment_id,attempt_reference,launch_method,attempt_status) VALUES(?,?,?,'CREATED')`,
      [paymentInsert.insertId, attemptReference(), paymentMethod]
    );
    await writePaymentAudit(connection, paymentInsert.insertId, 'customer', req.user.id, 'payment_created', {
      bookingCode,
      mode: provider.mode,
      couponCode: quote.coupon?.code || null
    });
    await connection.commit();
    // Read with the connection this request already holds: asking the pool for a second one
    // while holding the first deadlocked the whole pool under 100 simultaneous payments.
    const payment = await findPaymentForCustomer(paymentRef, req.user.id, connection);
    return res.status(201).json(paymentResponse(payment));
  } catch (error) {
    if (connection) {
      await connection.rollback().catch(() => {});
      connection.release(); // released before any pool lookup below (see the note after commit)
      connection = null;
    }
    if (error.code === 'ER_DUP_ENTRY' && /idempotency/i.test(error.message)) {
      // Two parallel requests with the same key: the loser returns the winner's payment.
      try {
        const [[existing]] = await db.execute('SELECT payment_reference FROM payments WHERE user_id=? AND idempotency_key=?', [req.user.id, req.get('Idempotency-Key')]);
        const payment = existing ? await findPaymentForCustomer(existing.payment_reference, req.user.id) : null;
        if (payment && sameBookingRequest(payment, req.body)) return res.json(paymentResponse(payment));
        return next(new PaymentRequestError(IDEMPOTENCY_MISMATCH));
      } catch (lookupError) { return next(lookupError); }
    }
    // A deadlock, or the (very rare) clash of a random booking code: nothing was saved, so retry.
    if (LOCK_CONTENTION.has(error.code) || (error.code === 'ER_DUP_ENTRY' && /booking_code/.test(error.message))) {
      // The transaction was rolled back, so it is safe to run again. Retry a few
      // times with a short random wait before asking the customer to try again.
      const attempt = (req.lockRetries || 0) + 1;
      if (attempt <= LOCK_RETRIES) {
        req.lockRetries = attempt;
        await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 75 * attempt));
        return createPayment(req, res, next);
      }
      return next(new PaymentRequestError('This slot is busy right now. Please try again.', 409));
    }
    return next(error);
  } finally {
    connection?.release();
  }
}

// Ownership is checked before anything locks or changes the payment row.
async function ownedPayment(req) {
  if (typeof req.params.id !== 'string' || req.params.id.length > 64) return null;
  if (!(await findPaymentForCustomer(req.params.id, req.user.id))) return null;
  await expirePaymentIfNeeded(req.params.id);
  return findPaymentForCustomer(req.params.id, req.user.id);
}

export async function getPayment(req, res, next) {
  try {
    const payment = await ownedPayment(req);
    if (!payment) return res.status(404).json({ error: 'Payment was not found' });
    return res.json(paymentResponse(payment));
  } catch (error) { return next(error); }
}

export async function paymentQr(req, res, next) {
  try {
    const payment = await ownedPayment(req);
    if (!payment) return res.status(404).json({ error: 'Payment was not found' });
    if (!payment.upi_intent_uri || !['CREATED', 'PENDING', 'VERIFYING'].includes(payment.payment_status)) {
      return res.status(409).json({ error: 'A QR code is not available for this payment status' });
    }
    const provider = getPaymentProvider();
    const qr = await provider.generateDynamicQR(payment);
    return res.json({ paymentReference: payment.payment_reference, ...qr });
  } catch (error) { return next(error); }
}

export async function markPaymentLaunched(req, res, next) {
  try {
    const payment = await findPaymentForCustomer(req.params.id, req.user.id);
    if (!payment) return res.status(404).json({ error: 'Payment was not found' });
    if (!['CREATED', 'PENDING', 'VERIFYING'].includes(payment.payment_status)) return res.status(409).json({ error: 'This payment cannot be launched' });
    await db.execute(`UPDATE payment_attempts SET launched_at=UTC_TIMESTAMP(), attempt_status='LAUNCHED', app_hint=? WHERE payment_id=? AND attempt_status='CREATED'`, [req.body.app_hint || 'generic_upi', payment.id]);
    await db.execute(`UPDATE payments SET payment_status='PENDING' WHERE id=? AND payment_status='CREATED'`, [payment.id]);
    return res.json({ success: true });
  } catch (error) { return next(error); }
}

export async function verifyPayment(req, res, next) {
  try {
    const owned = await ownedPayment(req);
    if (!owned) return res.status(404).json({ error: 'Payment was not found' });
    if (['SUCCESS', 'FAILED', 'EXPIRED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(owned.payment_status)) return res.json(paymentResponse(owned));
    await db.execute(`UPDATE payments SET payment_status='VERIFYING' WHERE id=? AND payment_status IN ('CREATED','PENDING')`, [owned.id]);
    const payment = await findPaymentForCustomer(req.params.id, req.user.id);
    const provider = getPaymentProvider();
    if (payment.provider !== provider.id) return res.json(paymentResponse(payment));
    // The provider is asked directly (by our stored link id); nothing from the app is trusted.
    const result = await provider.verifyPayment({ payment });
    const updated = await applyProviderResult({ paymentReference: payment.payment_reference, result, source: 'customer_verify' });
    return res.json(paymentResponse(updated));
  } catch (error) { return next(error); }
}

export async function paymentHistory(req, res, next) {
  try {
    const [rows] = await db.execute(`${PAYMENT_HISTORY_SELECT} WHERE p.user_id=? ORDER BY p.created_at DESC LIMIT 100`, [req.user.id]);
    return res.json(rows.map(paymentResponse));
  } catch (error) { return next(error); }
}

const PAYMENT_HISTORY_SELECT = `
  SELECT p.*, b.booking_code, b.car_type, b.car_model, b.registration_plate, b.service_type, b.address, b.pincode, b.booking_date, b.time_slot, b.start_otp,
         b.customer_lat, b.customer_lng, b.booking_state, b.staff_id, b.job_status, b.payment_hold_until, b.payment_status AS booking_payment_status, u.fcm_token, c.code AS coupon_code
  FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN users u ON u.id=p.user_id LEFT JOIN coupons c ON c.id=p.coupon_id
`;

export async function paymentReceipt(req, res, next) {
  try {
    const payment = await findPaymentForCustomer(req.params.id, req.user.id);
    if (!payment) return res.status(404).json({ error: 'Payment was not found' });
    if (payment.payment_status !== 'SUCCESS') return res.status(409).json({ error: 'A receipt is available only after verified payment' });
    return res.json(paymentResponse(payment).receipt);
  } catch (error) { return next(error); }
}

export async function validateCoupon(req, res, next) {
  try {
    // Same slot rule as paying, so the bill never prices a slot that cannot be booked.
    const timingError = slotTimingError(req.body);
    if (timingError) return res.status(422).json({ error: timingError });
    const quote = await quoteForBooking(db, req.body, req.user.id, false);
    return res.json({
      valid: Boolean(quote.coupon),
      coupon: quote.coupon ? { code: quote.coupon.code, discountType: quote.coupon.discount_type } : null,
      summary: quote.totals
    });
  } catch (error) { return next(error); }
}

export async function paymentWebhook(req, res, next) {
  let eventId;
  try {
    const provider = getPaymentProvider();
    if (provider.id !== req.params.provider) return res.status(404).json({ error: 'Unknown payment webhook provider' });
    // The HMAC must be computed over the exact bytes received; a body that was
    // not captured raw (wrong content type) is refused instead of crashing.
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Webhook body must be raw application/json' });
    const event = await provider.handleWebhook({ rawBody: req.body, headers: req.headers });
    if (!event) return res.json({ received: true, ignored: true });
    eventId = String(event.eventId).slice(0, 128);
    const payment = await findPayment(event.merchantTransactionId);
    if (!payment) return res.status(404).json({ error: 'Payment reference was not found' });
    if (payment.provider !== provider.id) return res.status(400).json({ error: 'Payment belongs to a different provider' });
    try {
      await db.execute(
        `INSERT INTO payment_webhook_events(provider,provider_event_id,payment_id,signature_valid,payload)
         VALUES(?,?,?,?,?)`,
        [provider.id, eventId, payment.id, true, JSON.stringify(event)]
      );
    } catch (error) {
      if (error.code !== 'ER_DUP_ENTRY') throw error;
      // A retry of an event that already took effect is a no-op. A retry of an event
      // that failed half-way is processed again (applyProviderResult is idempotent).
      const [[seen]] = await db.execute('SELECT processed_at FROM payment_webhook_events WHERE provider=? AND provider_event_id=?', [provider.id, eventId]);
      if (!seen || seen.processed_at) return res.json({ received: true, duplicate: true });
    }
    const updated = await applyProviderResult({ paymentReference: payment.payment_reference, result: event, source: 'webhook' });
    await db.execute(`UPDATE payment_webhook_events SET processed_at=UTC_TIMESTAMP(), processing_error=NULL WHERE provider=? AND provider_event_id=?`, [provider.id, eventId]);
    // Only what the provider needs: never the customer's address or start code.
    return res.json({ received: true, payment: { id: updated.payment_reference, status: updated.payment_status, amountInPaise: Number(updated.amount_in_paise) } });
  } catch (error) {
    if (eventId) await db.execute(`UPDATE payment_webhook_events SET processing_error=? WHERE provider=? AND provider_event_id=?`, [String(error.message).slice(0, 255), req.params.provider, eventId]).catch(() => {});
    return next(error);
  }
}

export async function adminPayments(req, res, next) {
  try {
    const where = ['1=1'];
    const params = [];
    // Express turns ?status[]=x into arrays; only plain strings reach SQL, and LIKE wildcards are escaped.
    const status = typeof req.query.status === 'string' ? req.query.status.slice(0, 32) : '';
    const search = typeof req.query.query === 'string' ? req.query.query.slice(0, 64).replace(/[\\%_]/g, '\\$&') : '';
    if (status) { where.push('p.payment_status=?'); params.push(status); }
    if (search) { where.push('(p.payment_reference LIKE ? OR b.booking_code LIKE ? OR COALESCE(b.contact_phone,u.phone) LIKE ?)'); params.push(`%${search}%`, `%${search}%`, `%${search}%`); }
    const [rows] = await db.execute(
      `${PAYMENT_HISTORY_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT 250`,
      params
    );
    return res.json(rows.map(paymentResponse));
  } catch (error) { return next(error); }
}

export async function adminPaymentSummary(req, res, next) {
  try {
    const [[summary]] = await db.execute(`
      SELECT COUNT(*) AS total_transactions,
        COALESCE(SUM(payment_status='SUCCESS'),0) AS successful_transactions,
        COALESCE(SUM(payment_status='FAILED'),0) AS failed_transactions,
        COALESCE(SUM(payment_status IN ('CREATED','PENDING','VERIFYING')),0) AS pending_transactions,
        COALESCE(SUM(payment_status IN ('REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED')),0) AS refunded_transactions,
        COALESCE(SUM(CASE WHEN payment_status='SUCCESS' THEN amount_in_paise ELSE 0 END),0) AS collected_paise,
        COALESCE(SUM(CASE WHEN payment_status='SUCCESS' AND DATE(verified_at)=UTC_DATE() THEN amount_in_paise ELSE 0 END),0) AS daily_collected_paise,
        COALESCE(SUM(CASE WHEN payment_status='SUCCESS' AND YEAR(verified_at)=YEAR(UTC_DATE()) AND MONTH(verified_at)=MONTH(UTC_DATE()) THEN amount_in_paise ELSE 0 END),0) AS monthly_collected_paise,
        COALESCE(SUM(bank_charge_paise),0) AS banking_charges_paise
      FROM payments
    `);
    const [[refunds]] = await db.execute(`SELECT COALESCE(SUM(amount_in_paise),0) AS refunds_paise FROM refunds WHERE refund_status IN ('REFUND_PENDING','REFUNDED','PARTIALLY_REFUNDED')`);
    const collected = Number(summary.collected_paise);
    const charges = Number(summary.banking_charges_paise);
    const refunded = Number(refunds.refunds_paise);
    return res.json({
      ...Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, Number(value)])),
      refunds_paise: refunded,
      net_revenue_paise: collected - charges - refunded
    });
  } catch (error) { return next(error); }
}

export async function adminRefund(req, res, next) {
  try {
    const result = await requestProviderRefund({
      paymentReference: req.params.id,
      amountInPaise: req.body.amount_in_paise,
      reason: req.body.reason,
      adminEmail: req.user.email
    });
    return res.status(202).json(result);
  } catch (error) { return next(error); }
}

export async function adminReconciliation(req, res, next) {
  try {
    if (req.query.run === 'true') await reconcileOpenPayments(20);
    const [rows] = await db.execute(`
      SELECT r.*,p.payment_reference FROM payment_reconciliation r
      JOIN payments p ON p.id=r.payment_id ORDER BY r.reconciled_at DESC LIMIT 250
    `);
    return res.json(rows);
  } catch (error) { return next(error); }
}

// Quote every cell and neutralise spreadsheet formulas (=, +, -, @, tab, CR) in customer-supplied text.
const csvValue = value => {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

export async function exportAdminPayments(req, res, next) {
  try {
    const [rows] = await db.execute(`
      SELECT p.payment_reference,p.merchant_transaction_id,p.provider,p.payment_status,p.provider_status,p.amount_in_paise,p.bank_charge_paise,
             p.currency,p.created_at,p.verified_at,b.booking_code,u.name,COALESCE(b.contact_phone,u.phone) AS phone
      FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN users u ON u.id=p.user_id
      ORDER BY p.created_at DESC LIMIT 5000
    `);
    const columns = ['payment_reference', 'merchant_transaction_id', 'provider', 'payment_status', 'provider_status', 'amount_in_paise', 'bank_charge_paise', 'currency', 'created_at', 'verified_at', 'booking_code', 'customer_name', 'customer_phone'];
    const body = [columns.join(','), ...rows.map(row => columns.map(column => csvValue(row[column === 'customer_name' ? 'name' : column === 'customer_phone' ? 'phone' : column])).join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="clean-ova-payments.csv"');
    return res.send(body);
  } catch (error) { return next(error); }
}
