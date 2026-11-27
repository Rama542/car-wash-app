import { db } from '../config/db.js';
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
  expirePaymentIfNeeded,
  findPayment,
  findPaymentForCustomer,
  paymentResponse,
  reconcileOpenPayments,
  requestProviderRefund,
  writePaymentAudit
} from '../payments/paymentService.js';
import { assertVehicleSlotAvailable } from '../services/vehicleBookingGuard.js';
import { bookingInterval } from '../utils/vehicleBooking.js';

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

async function quoteForBooking(connection, input, userId, lockCoupon = false) {
  const [[area]] = await connection.execute(
    `SELECT id FROM service_areas WHERE pincode=? AND is_active=1${lockCoupon ? ' FOR UPDATE' : ''}`,
    [input.pincode]
  );
  if (!area) throw new PaymentRequestError('Service is unavailable for this pincode');

  const [[rate]] = await connection.execute('SELECT price FROM pricing WHERE car_type=? AND service_type=?', [input.car_type, input.service_type]);
  if (!rate) throw new PaymentRequestError('Pricing is unavailable for this vehicle and service');

  const serviceAmountPaise = rupeesToPaise(rate.price);
  let coupon = null;
  let discountPaise = 0;
  const couponCode = input.coupon_code?.trim().toUpperCase();
  if (couponCode) {
    const [rows] = await connection.execute(
      `SELECT * FROM coupons WHERE code=?${lockCoupon ? ' FOR UPDATE' : ''}`,
      [couponCode]
    );
    coupon = rows[0];
    if (!coupon || !coupon.is_active) throw new PaymentRequestError('This coupon is not active');
    const now = Date.now();
    if ((coupon.valid_from && new Date(coupon.valid_from).getTime() > now) || (coupon.valid_until && new Date(coupon.valid_until).getTime() < now)) {
      throw new PaymentRequestError('This coupon has expired');
    }
    if (coupon.applicable_service_type && coupon.applicable_service_type !== input.service_type) {
      throw new PaymentRequestError('This coupon does not apply to the selected service');
    }
    if (serviceAmountPaise < Number(coupon.min_order_paise)) throw new PaymentRequestError('The order value is below the coupon minimum');

    const [[totalRedemptions]] = await connection.execute('SELECT COUNT(*) AS count FROM coupon_redemptions WHERE coupon_id=?', [coupon.id]);
    const [[customerRedemptions]] = await connection.execute('SELECT COUNT(*) AS count FROM coupon_redemptions WHERE coupon_id=? AND user_id=?', [coupon.id, userId]);
    if (coupon.usage_limit !== null && Number(totalRedemptions.count) >= Number(coupon.usage_limit)) throw new PaymentRequestError('This coupon has reached its usage limit');
    if (coupon.per_user_limit !== null && Number(customerRedemptions.count) >= Number(coupon.per_user_limit)) throw new PaymentRequestError('You have already used this coupon');
    if (coupon.first_booking_only) {
      const [[paidBookings]] = await connection.execute(`SELECT COUNT(*) AS count FROM bookings WHERE user_id=? AND payment_status='paid'`, [userId]);
      if (Number(paidBookings.count) > 0) throw new PaymentRequestError('This coupon is only available on your first booking');
    }
    discountPaise = discountForCoupon(coupon, serviceAmountPaise);
  }

  return {
    coupon,
    totals: calculateOrderTotals({
      serviceAmountPaise,
      discountPaise,
      additionalChargesPaise: configuredAdditionalChargesPaise(),
      taxRateBps: configuredTaxRateBps()
    })
  };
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
  if (!key || key.length < 12 || key.length > 128) {
    throw new PaymentRequestError('A valid Idempotency-Key header is required');
  }
  return key;
}

export async function createPayment(req, res, next) {
  let connection;
  try {
    const idempotencyKey = requireIdempotencyKey(req);
    const provider = getPaymentProvider();
    // Fails before a booking reservation is created if no valid merchant setup exists.
    await provider.createPayment({});

    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[existing]] = await connection.execute(
      `SELECT payment_reference FROM payments WHERE user_id=? AND idempotency_key=? FOR UPDATE`,
      [req.user.id, idempotencyKey]
    );
    if (existing) {
      await connection.commit();
      const payment = await findPaymentForCustomer(existing.payment_reference, req.user.id);
      return res.json(paymentResponse(payment));
    }

    const quote = await quoteForBooking(connection, req.body, req.user.id, true);
    const vehicle = await assertVehicleSlotAvailable(connection, req.body, { expectedUserId: req.user.id });
    if (!(await slotHasCapacity(connection, req.body))) throw new PaymentRequestError('That slot was just booked. Please choose another time.', 409);

    const expiresAt = new Date(Date.now() + paymentExpiryMinutes() * 60 * 1000);
    const bookingCode = code();
    const paymentRef = paymentReference();
    const merchantTransactionId = paymentRef;
    const interval = bookingInterval(req.body);
    const [bookingInsert] = await connection.execute(
      `INSERT INTO bookings(booking_code,user_id,car_type,car_model,registration_plate,service_type,pincode,address,customer_lat,customer_lng,booking_date,time_slot,starts_at,ends_at,total_amount,payment_status,booking_state,payment_hold_until,job_status,start_otp)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending','reserved',?,'assigned',?)`,
      [
        bookingCode, req.user.id, req.body.car_type, req.body.car_model, vehicle.plate,
        req.body.service_type, req.body.pincode, req.body.address,
        req.body.latitude ?? null, req.body.longitude ?? null, req.body.booking_date, req.body.time_slot,
        interval.start, interval.end, quote.totals.payableAmountPaise / 100, expiresAt,
        String(Math.floor(1000 + Math.random() * 9000))
      ]
    );
    const intent = await provider.generatePaymentIntent({
      merchantTransactionId,
      amountInPaise: quote.totals.payableAmountPaise,
      bookingCode,
      expiresAt
    });
    const [paymentInsert] = await connection.execute(
      `INSERT INTO payments(payment_reference,booking_id,user_id,coupon_id,provider,merchant_transaction_id,idempotency_key,amount_in_paise,service_amount_paise,discount_paise,additional_charges_paise,tax_paise,currency,payment_method,payment_status,provider_status,upi_intent_uri,expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'upi_intent','PENDING',?,?,?)`,
      [
        paymentRef, bookingInsert.insertId, req.user.id, quote.coupon?.id || null, provider.id, merchantTransactionId,
        idempotencyKey, quote.totals.payableAmountPaise, quote.totals.serviceAmountPaise, quote.totals.discountPaise,
        quote.totals.additionalChargesPaise, quote.totals.taxPaise, 'INR', 'SANDBOX_INTENT_CREATED', intent.intentUri, expiresAt
      ]
    );
    await connection.execute(
      `INSERT INTO payment_attempts(payment_id,attempt_reference,launch_method,attempt_status) VALUES(?,?,?,'CREATED')`,
      [paymentInsert.insertId, attemptReference(), 'upi_intent']
    );
    await writePaymentAudit(connection, paymentInsert.insertId, 'customer', req.user.id, 'payment_created', {
      bookingCode,
      mode: provider.mode,
      couponCode: quote.coupon?.code || null
    });
    await connection.commit();
    const payment = await findPaymentForCustomer(paymentRef, req.user.id);
    return res.status(201).json(paymentResponse(payment));
  } catch (error) {
    if (connection) await connection.rollback();
    return next(error);
  } finally {
    connection?.release();
  }
}

export async function getPayment(req, res, next) {
  try {
    await expirePaymentIfNeeded(req.params.id);
    const payment = await findPaymentForCustomer(req.params.id, req.user.id);
    if (!payment) return res.status(404).json({ error: 'Payment was not found' });
    return res.json(paymentResponse(payment));
  } catch (error) { return next(error); }
}

export async function paymentQr(req, res, next) {
  try {
    await expirePaymentIfNeeded(req.params.id);
    const payment = await findPaymentForCustomer(req.params.id, req.user.id);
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
    await expirePaymentIfNeeded(req.params.id);
    const owned = await findPaymentForCustomer(req.params.id, req.user.id);
    if (!owned) return res.status(404).json({ error: 'Payment was not found' });
    if (['SUCCESS', 'FAILED', 'EXPIRED', 'REFUND_PENDING', 'REFUNDED'].includes(owned.payment_status)) return res.json(paymentResponse(owned));
    await db.execute(`UPDATE payments SET payment_status='VERIFYING' WHERE id=? AND payment_status IN ('CREATED','PENDING')`, [owned.id]);
    const payment = await findPayment(req.params.id);
    const provider = getPaymentProvider();
    const result = await provider.verifyPayment({ payment });
    const updated = await applyProviderResult({ paymentReference: req.params.id, result, source: 'customer_verify' });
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
         b.customer_lat, b.customer_lng, b.booking_state, b.payment_hold_until, b.payment_status AS booking_payment_status, u.fcm_token, c.code AS coupon_code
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
    const event = await provider.handleWebhook({ rawBody: req.body, headers: req.headers });
    eventId = event.eventId;
    const payment = await findPayment(event.merchantTransactionId);
    if (!payment) return res.status(404).json({ error: 'Payment reference was not found' });
    try {
      await db.execute(
        `INSERT INTO payment_webhook_events(provider,provider_event_id,payment_id,signature_valid,payload)
         VALUES(?,?,?,?,?)`,
        [provider.id, event.eventId, payment.id, true, JSON.stringify(event)]
      );
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return res.json({ received: true, duplicate: true });
      throw error;
    }
    const updated = await applyProviderResult({ paymentReference: event.merchantTransactionId, result: event, source: 'webhook' });
    await db.execute(`UPDATE payment_webhook_events SET processed_at=UTC_TIMESTAMP() WHERE provider=? AND provider_event_id=?`, [provider.id, event.eventId]);
    return res.json({ received: true, payment: paymentResponse(updated) });
  } catch (error) {
    if (eventId) await db.execute(`UPDATE payment_webhook_events SET processing_error=? WHERE provider=? AND provider_event_id=?`, [error.message.slice(0, 255), req.params.provider, eventId]).catch(() => {});
    return next(error);
  }
}

export async function adminPayments(req, res, next) {
  try {
    const where = ['1=1'];
    const params = [];
    if (req.query.status) { where.push('p.payment_status=?'); params.push(req.query.status); }
    if (req.query.query) { where.push('(p.payment_reference LIKE ? OR b.booking_code LIKE ? OR u.phone LIKE ?)'); params.push(`%${req.query.query}%`, `%${req.query.query}%`, `%${req.query.query}%`); }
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

export async function adminCoupons(req, res, next) {
  try {
    const [rows] = await db.execute(`SELECT * FROM coupons ORDER BY created_at DESC LIMIT 250`);
    return res.json(rows);
  } catch (error) { return next(error); }
}

export async function saveAdminCoupon(req, res, next) {
  try {
    const data = req.body;
    const payload = [
      data.code.trim().toUpperCase(), data.discount_type, data.discount_value_paise ?? null, data.discount_percent_bps ?? null,
      data.max_discount_paise ?? null, data.min_order_paise ?? 0, Boolean(data.first_booking_only), data.usage_limit ?? null,
      data.per_user_limit ?? null, data.applicable_service_type ?? null, data.is_active ?? true, data.valid_from ?? null, data.valid_until ?? null
    ];
    if (data.discount_type === 'fixed' && !data.discount_value_paise) throw new PaymentRequestError('Fixed coupons require discount_value_paise');
    if (data.discount_type === 'percentage' && !data.discount_percent_bps) throw new PaymentRequestError('Percentage coupons require discount_percent_bps');
    if (req.params.id) {
      const [result] = await db.execute(
        `UPDATE coupons SET code=?,discount_type=?,discount_value_paise=?,discount_percent_bps=?,max_discount_paise=?,min_order_paise=?,first_booking_only=?,usage_limit=?,per_user_limit=?,applicable_service_type=?,is_active=?,valid_from=?,valid_until=? WHERE id=?`,
        [...payload, req.params.id]
      );
      if (!result.affectedRows) return res.status(404).json({ error: 'Coupon was not found' });
      return res.json({ success: true, id: Number(req.params.id) });
    }
    const [result] = await db.execute(
      `INSERT INTO coupons(code,discount_type,discount_value_paise,discount_percent_bps,max_discount_paise,min_order_paise,first_booking_only,usage_limit,per_user_limit,applicable_service_type,is_active,valid_from,valid_until)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      payload
    );
    return res.status(201).json({ success: true, id: result.insertId });
  } catch (error) { return next(error); }
}

const csvValue = value => `"${String(value ?? '').replaceAll('"', '""')}"`;

export async function exportAdminPayments(req, res, next) {
  try {
    const [rows] = await db.execute(`
      SELECT p.payment_reference,p.merchant_transaction_id,p.provider,p.payment_status,p.provider_status,p.amount_in_paise,p.bank_charge_paise,
             p.currency,p.created_at,p.verified_at,b.booking_code,u.name,u.phone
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
