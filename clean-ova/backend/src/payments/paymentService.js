import crypto from 'crypto';
import { beginReadCommitted, db } from '../config/db.js';
import { notify } from '../utils/fcm.js';
import { getPaymentProvider } from './provider.js';
import { OPEN_PAYMENT_STATUSES, PaymentVerificationError } from './upi.js';
import { assertVehicleSlotAvailable, lockSlotCapacity } from '../services/vehicleBookingGuard.js';

const PAYMENT_SELECT = `
  SELECT p.*, b.booking_code, b.car_type, b.car_model, b.registration_plate, b.service_type, b.address, b.pincode, b.booking_date, b.time_slot, b.start_otp,
         b.customer_lat, b.customer_lng, b.booking_state, b.staff_id, b.job_status, b.payment_hold_until, b.payment_status AS booking_payment_status, u.fcm_token,
         c.code AS coupon_code
  FROM payments p
  JOIN bookings b ON b.id=p.booking_id
  JOIN users u ON u.id=p.user_id
  LEFT JOIN coupons c ON c.id=p.coupon_id
`;

const isOpen = status => OPEN_PAYMENT_STATUSES.includes(status);
const refundReference = () => `REF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

export async function writePaymentAudit(connection, paymentId, actorType, actorId, action, details = {}) {
  await connection.execute(
    'INSERT INTO payment_audit_logs(payment_id,actor_type,actor_id,action,details) VALUES(?,?,?,?,?)',
    [paymentId || null, actorType, actorId ? String(actorId) : null, action, JSON.stringify(details)]
  );
}

export function paymentResponse(payment) {
  if (!payment) return null;
  const pending = isOpen(payment.payment_status);
  const hostedCheckout = payment.provider === 'razorpay';
  const mode = payment.provider === 'sandbox' ? 'sandbox'
    : hostedCheckout && !String(process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_') ? 'test' : 'production';
  return {
    id: payment.payment_reference,
    paymentReference: payment.payment_reference,
    merchantTransactionId: payment.merchant_transaction_id,
    provider: payment.provider,
    status: payment.payment_status,
    providerStatus: payment.provider_status,
    failureReason: payment.failure_reason,
    mode,
    expiresAt: payment.expires_at,
    verifiedAt: payment.verified_at,
    amountInPaise: Number(payment.amount_in_paise),
    currency: payment.currency,
    checkoutUrl: pending && hostedCheckout ? payment.upi_intent_uri : null,
    intentUri: pending && !hostedCheckout ? payment.upi_intent_uri : null,
    qrPayload: pending && !hostedCheckout ? payment.upi_intent_uri : null,
    booking: {
      code: payment.booking_code,
      vehicle: payment.car_type,
      carModel: payment.car_model,
      plate: payment.registration_plate,
      service: payment.service_type,
      address: payment.address,
      pincode: payment.pincode,
      date: payment.booking_date,
      time: payment.time_slot,
      state: payment.booking_state,
      startOtp: payment.payment_status === 'SUCCESS' ? payment.start_otp : null,
      latitude: payment.customer_lat,
      longitude: payment.customer_lng
    },
    summary: {
      serviceAmountPaise: Number(payment.service_amount_paise),
      discountPaise: Number(payment.discount_paise),
      additionalChargesPaise: Number(payment.additional_charges_paise),
      taxPaise: Number(payment.tax_paise),
      payableAmountPaise: Number(payment.amount_in_paise),
      couponCode: payment.coupon_code || null
    },
    staffAssigned: Boolean(payment.staff_id),
    jobStatus: payment.job_status || null,
    receipt: payment.payment_status === 'SUCCESS' ? {
      bookingCode: payment.booking_code,
      paymentReference: payment.payment_reference,
      merchantTransactionId: payment.merchant_transaction_id,
      bankTransactionId: payment.bank_transaction_id,
      upiTransactionId: payment.upi_transaction_id,
      rrn: payment.rrn,
      amountInPaise: Number(payment.amount_in_paise),
      paidAt: payment.verified_at
    } : null
  };
}

export async function findPaymentForCustomer(paymentReference, userId, connection = db) {
  const [rows] = await connection.execute(`${PAYMENT_SELECT} WHERE p.payment_reference=? AND p.user_id=?`, [paymentReference, userId]);
  return rows[0] || null;
}

export async function findPayment(paymentReference, connection = db, lock = false) {
  const [rows] = await connection.execute(`${PAYMENT_SELECT} WHERE p.payment_reference=?${lock ? ' FOR UPDATE' : ''}`, [paymentReference]);
  return rows[0] || null;
}

export async function expirePaymentIfNeeded(paymentReference) {
  let connection;
  try {
    connection = await db.getConnection();
    await beginReadCommitted(connection);
    const payment = await findPayment(paymentReference, connection, true);
    if (!payment) {
      await connection.rollback();
      return null;
    }
    if (isOpen(payment.payment_status) && new Date(payment.expires_at).getTime() <= Date.now()) {
      await connection.execute(
        `UPDATE payments SET payment_status='EXPIRED', provider_status=COALESCE(provider_status,'EXPIRED'), failure_reason='Payment window expired' WHERE id=?`,
        [payment.id]
      );
      await connection.execute(`UPDATE bookings SET booking_state='cancelled', job_status='cancelled' WHERE id=? AND booking_state='reserved'`, [payment.booking_id]);
      await writePaymentAudit(connection, payment.id, 'system', null, 'payment_expired', { expiresAt: payment.expires_at });
    }
    await connection.commit();
    return await findPayment(paymentReference, connection);
  } catch (error) {
    if (connection) await connection.rollback();
    throw error;
  } finally {
    connection?.release();
  }
}

const LATE_OR_CLOSED = payment => !isOpen(payment.payment_status) || new Date(payment.expires_at).getTime() <= Date.now();

/**
 * How many times a coupon is used, overall and by one customer. With
 * includeHolds, unexpired unpaid payments that carry the coupon also count, so
 * two customers racing for the last use of a coupon cannot both be quoted the
 * discount. Call it only while holding the coupon lock (see quoteForBooking).
 */
export async function couponUsage(connection, couponId, userId, { includeHolds = false, excludePaymentId = 0 } = {}) {
  const [[redeemed]] = await connection.execute(
    'SELECT COUNT(*) AS total, COALESCE(SUM(user_id=?),0) AS mine FROM coupon_redemptions WHERE coupon_id=?',
    [userId, couponId]
  );
  let total = Number(redeemed.total);
  let mine = Number(redeemed.mine);
  if (includeHolds) {
    const [[held]] = await connection.execute(
      `SELECT COUNT(*) AS total, COALESCE(SUM(user_id=?),0) AS mine FROM payments
       WHERE coupon_id=? AND id<>? AND payment_status IN ('CREATED','PENDING','VERIFYING') AND expires_at>UTC_TIMESTAMP()`,
      [userId, couponId, excludePaymentId || 0]
    );
    total += Number(held.total);
    mine += Number(held.mine);
  }
  return { total, mine };
}

async function couponCanBeRedeemed(connection, payment, { late = false } = {}) {
  if (!payment.coupon_id) return { allowed: true };
  const [[coupon]] = await connection.execute('SELECT * FROM coupons WHERE id=? FOR UPDATE', [payment.coupon_id]);
  if (!coupon || !coupon.is_active) return { allowed: false, reason: 'Coupon is no longer active' };
  const now = Date.now();
  if ((coupon.valid_from && new Date(coupon.valid_from).getTime() > now) || (coupon.valid_until && new Date(coupon.valid_until).getTime() < now)) {
    return { allowed: false, reason: 'Coupon has expired' };
  }
  if (coupon.applicable_service_type && coupon.applicable_service_type !== payment.service_type) {
    return { allowed: false, reason: 'Coupon does not apply to this service' };
  }
  // A late payment lost its hold, so customers holding the coupon now come first.
  const usage = await couponUsage(connection, coupon.id, payment.user_id, { includeHolds: late, excludePaymentId: payment.id });
  if (coupon.usage_limit !== null && usage.total >= Number(coupon.usage_limit)) return { allowed: false, reason: 'Coupon usage limit was reached' };
  if (coupon.per_user_limit !== null && usage.mine >= Number(coupon.per_user_limit)) return { allowed: false, reason: 'Coupon has already been used by this customer' };
  if (coupon.first_booking_only) {
    const [[bookings]] = await connection.execute(`SELECT COUNT(*) AS count FROM bookings WHERE user_id=? AND payment_status='paid' AND id<>?`, [payment.user_id, payment.booking_id]);
    if (Number(bookings.count) > 0) return { allowed: false, reason: 'Coupon is only valid on a first booking' };
  }
  return { allowed: true, coupon };
}

async function slotIsStillAvailable(connection, payment) {
  await lockSlotCapacity(connection, payment);
  const [[staff]] = await connection.execute(`SELECT COUNT(*) AS count FROM staff WHERE status='active'`);
  const [[reserved]] = await connection.execute(
    `SELECT COUNT(*) AS count FROM bookings
     WHERE id<>? AND booking_date=? AND time_slot=? AND pincode=? AND job_status<>'cancelled'
       AND (booking_state='confirmed' OR (booking_state='reserved' AND payment_hold_until>UTC_TIMESTAMP()))`,
    [payment.booking_id, payment.booking_date, payment.time_slot, payment.pincode]
  );
  return Number(staff.count) > Number(reserved.count);
}

/**
 * Money arrived but the booking cannot be honoured. Records the provider ids
 * (needed to refund at Razorpay) and a REFUND_REQUIRED refund row; the refund
 * itself is sent after commit by sendRequiredRefund and retried by the reconciler.
 */
async function createRefundResolution(connection, payment, result, reason) {
  const reference = refundReference();
  await connection.execute(
    `INSERT INTO refunds(payment_id,refund_reference,amount_in_paise,refund_status,reason)
     VALUES(?,?,?,'REFUND_REQUIRED',?)`,
    [payment.id, reference, payment.amount_in_paise, reason.slice(0, 255)]
  );
  await connection.execute(
    `UPDATE payments SET payment_status='REFUND_PENDING', provider_status=?, bank_transaction_id=COALESCE(bank_transaction_id,?),
       upi_transaction_id=COALESCE(upi_transaction_id,?), rrn=COALESCE(rrn,?), failure_reason=?, verified_at=COALESCE(verified_at,UTC_TIMESTAMP())
     WHERE id=?`,
    [result.providerStatus || 'SUCCESS', result.bankTransactionId || null, result.upiTransactionId || null, result.rrn || null, reason.slice(0, 255), payment.id]
  );
  await connection.execute(`UPDATE bookings SET booking_state='cancelled', payment_status='refunded', job_status='cancelled' WHERE id=?`, [payment.booking_id]);
  await writePaymentAudit(connection, payment.id, 'system', null, 'refund_resolution_required', { refundReference: reference, reason });
  return reference;
}

/**
 * Sends one REFUND_REQUIRED refund to the provider. The row is claimed with a
 * conditional UPDATE first, so concurrent callers can never send it twice.
 */
export async function sendRequiredRefund(refundRef) {
  const [claim] = await db.execute(`UPDATE refunds SET refund_status='PROCESSING' WHERE refund_reference=? AND refund_status='REFUND_REQUIRED'`, [refundRef]);
  if (!claim.affectedRows) return null;
  const [[row]] = await db.execute(
    'SELECT r.amount_in_paise, r.reason, p.payment_reference FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE r.refund_reference=?',
    [refundRef]
  );
  const payment = await findPayment(row.payment_reference);
  try {
    const provider = getPaymentProvider();
    if (provider.id !== payment.provider) throw new PaymentVerificationError('Payment provider changed; refund manually');
    const providerResult = await provider.processRefund({ payment, amountInPaise: Number(row.amount_in_paise), reason: row.reason });
    const status = providerResult.status || 'REFUND_PENDING';
    await db.execute(
      `UPDATE refunds SET refund_status=?, provider_refund_id=?, processed_at=IF(?='REFUNDED',UTC_TIMESTAMP(),NULL) WHERE refund_reference=?`,
      [status, providerResult.providerRefundId || null, status, refundRef]
    );
    if (status === 'REFUNDED') await db.execute(`UPDATE payments SET payment_status='REFUNDED' WHERE id=? AND payment_status='REFUND_PENDING'`, [payment.id]);
    await writePaymentAudit(db, payment.id, 'system', null, 'auto_refund_sent', { refundReference: refundRef, status, providerRefundId: providerResult.providerRefundId || null });
    return status;
  } catch (error) {
    await db.execute(`UPDATE refunds SET refund_status='REFUND_REQUIRED' WHERE refund_reference=? AND refund_status='PROCESSING'`, [refundRef]);
    await writePaymentAudit(db, payment.id, 'system', null, 'auto_refund_failed', { refundReference: refundRef, error: String(error.message).slice(0, 200) }).catch(() => {});
    return 'REFUND_REQUIRED';
  }
}

export async function retryRequiredRefunds(limit = 20) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100);
  const [rows] = await db.execute(`SELECT refund_reference FROM refunds WHERE refund_status='REFUND_REQUIRED' ORDER BY created_at ASC LIMIT ${safeLimit}`);
  const outcome = [];
  for (const { refund_reference: reference } of rows) outcome.push({ refundReference: reference, status: await sendRequiredRefund(reference) });
  return outcome;
}

const LOCK_CONTENTION = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
const LOCK_RETRIES = 3;

/**
 * Applies a provider result (webhook or verification) to a payment and its booking.
 * Many confirmations at once can deadlock in MySQL; the transaction is then rolled
 * back with nothing sent (notifications and refunds go out only after commit), so it
 * is retried a few times instead of failing the webhook.
 */
export async function applyProviderResult(input) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await applyProviderResultOnce(input);
    } catch (error) {
      if (!LOCK_CONTENTION.has(error.code) || attempt >= LOCK_RETRIES) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 75 * (attempt + 1)));
    }
  }
}

async function applyProviderResultOnce({ paymentReference, result, source = 'verification' }) {
  let connection;
  let notification;
  let refundToSend;
  try {
    connection = await db.getConnection();
    await beginReadCommitted(connection);
    const payment = await findPayment(paymentReference, connection, true);
    if (!payment) throw new PaymentVerificationError('Payment was not found');
    const status = String(result.status || 'PENDING').toUpperCase();

    // Terminal money states never move again, whatever a replayed event says.
    if (['SUCCESS', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(payment.payment_status)) {
      await connection.commit();
      return await findPayment(paymentReference, connection);
    }
    if (result.providerOrderId && payment.provider_order_id && String(result.providerOrderId) !== String(payment.provider_order_id)) {
      throw new PaymentVerificationError('Provider order reference does not match');
    }

    if (status === 'PENDING') {
      await connection.execute(`UPDATE payments SET payment_status='PENDING', provider_status=? WHERE id=? AND payment_status IN ('CREATED','PENDING','VERIFYING')`, [result.providerStatus || 'PENDING', payment.id]);
      await writePaymentAudit(connection, payment.id, 'system', null, `${source}_pending`, { providerStatus: result.providerStatus || null });
      await connection.commit();
      return await findPayment(paymentReference, connection);
    }

    if (status === 'FAILED') {
      await connection.execute(`UPDATE payments SET payment_status='FAILED', provider_status=?, failure_reason=? WHERE id=?`, [result.providerStatus || 'FAILED', result.failureReason || 'Provider reported a failed payment', payment.id]);
      await connection.execute(`UPDATE bookings SET booking_state='cancelled', job_status='cancelled' WHERE id=? AND booking_state='reserved'`, [payment.booking_id]);
      await writePaymentAudit(connection, payment.id, 'system', null, `${source}_failed`, { providerStatus: result.providerStatus || null });
      await connection.commit();
      return await findPayment(paymentReference, connection);
    }

    if (status !== 'SUCCESS') throw new PaymentVerificationError('Provider returned an unsupported payment status');
    if (result.merchantTransactionId && result.merchantTransactionId !== payment.merchant_transaction_id) {
      throw new PaymentVerificationError('Provider transaction reference does not match');
    }
    if (Number(result.amountInPaise) !== Number(payment.amount_in_paise) || result.currency !== payment.currency) {
      throw new PaymentVerificationError('Provider payment amount or currency does not match the server-created payment');
    }

    // Money that arrives after the hold lapsed (or after FAILED/EXPIRED) has no reserved slot or coupon.
    const late = LATE_OR_CLOSED(payment);
    const resolve = async reason => {
      refundToSend = await createRefundResolution(connection, payment, result, reason);
      await connection.commit();
      return findPayment(paymentReference, connection);
    };

    const coupon = await couponCanBeRedeemed(connection, payment, { late });
    if (!coupon.allowed) return await resolve(`Payment verified, but ${coupon.reason.toLowerCase()}`);

    try {
      await assertVehicleSlotAvailable(connection, payment, { excludeBookingId: payment.booking_id, expectedUserId: payment.user_id });
    } catch (error) {
      if (error.status !== 409 && error.status !== 422) throw error;
      return await resolve('Vehicle slot became unavailable before payment confirmation');
    }

    if (late && !(await slotIsStillAvailable(connection, payment))) {
      return await resolve('Payment was received after the slot reservation expired and the slot is unavailable');
    }

    await connection.execute(
      `UPDATE payments SET payment_status='SUCCESS', provider_status=?, bank_transaction_id=?, upi_transaction_id=?, rrn=?, verified_at=UTC_TIMESTAMP(), failure_reason=NULL
       WHERE id=?`,
      [result.providerStatus || 'SUCCESS', result.bankTransactionId || null, result.upiTransactionId || null, result.rrn || null, payment.id]
    );
    await connection.execute(
      `UPDATE bookings SET payment_status='paid', booking_state='confirmed', job_status=IF(job_status='cancelled','assigned',job_status), payment_hold_until=NULL WHERE id=?`,
      [payment.booking_id]
    );
    if (payment.coupon_id) {
      await connection.execute(
        `INSERT INTO coupon_redemptions(coupon_id,user_id,payment_id,discount_paise) VALUES(?,?,?,?)`,
        [payment.coupon_id, payment.user_id, payment.id, payment.discount_paise]
      );
    }
    await connection.execute(`UPDATE payment_attempts SET attempt_status='SUCCESS', completed_at=UTC_TIMESTAMP() WHERE payment_id=? AND attempt_status<>'SUCCESS'`, [payment.id]);
    await writePaymentAudit(connection, payment.id, 'provider', payment.provider, `${source}_success`, {
      bankTransactionId: result.bankTransactionId || null,
      upiTransactionId: result.upiTransactionId || null,
      rrn: result.rrn || null,
      late
    });
    await connection.commit();
    notification = { token: payment.fcm_token, bookingCode: payment.booking_code };
    return await findPayment(paymentReference, connection);
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection?.release();
    if (notification) notify(notification.token, `Payment received for booking ${notification.bookingCode}. Your Clean Ova wash is confirmed.`).catch(console.error);
    if (refundToSend) sendRequiredRefund(refundToSend).catch(error => console.error('Automatic refund failed:', error.message));
  }
}

export async function verifyPaymentWithProvider(paymentReference) {
  const payment = await expirePaymentIfNeeded(paymentReference);
  if (!payment) throw new PaymentVerificationError('Payment was not found');
  if (!isOpen(payment.payment_status)) return payment;
  const provider = getPaymentProvider();
  const result = await provider.verifyPayment({ payment });
  return applyProviderResult({ paymentReference, result, source: 'customer_verify' });
}

export async function reconcileOpenPayments(limit = 20) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 100);
  // LIMIT is inlined (a clamped integer): MySQL 8.0.22+ rejects a bound LIMIT parameter from mysql2 execute().
  const [rows] = await db.execute(
    `SELECT payment_reference FROM payments WHERE payment_status IN ('CREATED','PENDING','VERIFYING') ORDER BY created_at ASC LIMIT ${safeLimit}`
  );
  const outcome = [];
  for (const { payment_reference: paymentReference } of rows) {
    try {
      const expired = await expirePaymentIfNeeded(paymentReference);
      if (!expired || !isOpen(expired.payment_status)) {
        outcome.push({ paymentReference, status: expired?.payment_status || 'MISSING' });
        continue;
      }
      const provider = getPaymentProvider();
      const result = await provider.reconcilePayments({ payment: expired });
      await db.execute(
        `INSERT INTO payment_reconciliation(payment_id,provider,result_status,provider_status,notes)
         VALUES(?,?,?,?,?)`,
        [expired.id, expired.provider, result.status || 'PENDING', result.providerStatus || null, 'Scheduled reconciliation']
      );
      const updated = await applyProviderResult({ paymentReference, result, source: 'reconciliation' });
      outcome.push({ paymentReference, status: updated.payment_status });
    } catch (error) {
      outcome.push({ paymentReference, status: 'ERROR', error: error.message });
    }
  }
  await retryRequiredRefunds(safeLimit).catch(error => console.error('Refund retry failed:', error.message));
  return outcome;
}

const REFUND_COMMITTED_STATUSES = "('PROCESSING','REFUND_REQUIRED','REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED')";

/**
 * Admin refund. The payment is claimed (status REFUND_PENDING + a PROCESSING
 * refund row) inside a locked transaction BEFORE the provider is called, so two
 * concurrent refund clicks cannot both send money back, and the amount can
 * never exceed what is left after earlier refunds.
 */
export async function requestProviderRefund({ paymentReference, amountInPaise, reason, adminEmail }) {
  const requestedRaw = amountInPaise === undefined || amountInPaise === null || amountInPaise === '' ? null : Number(amountInPaise);
  if (requestedRaw !== null && (!Number.isSafeInteger(requestedRaw) || requestedRaw < 1)) throw new PaymentVerificationError('Refund amount is invalid');
  let connection;
  let claimed;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const locked = await findPayment(paymentReference, connection, true);
    if (!locked) throw new PaymentVerificationError('Payment was not found');
    if (!['SUCCESS', 'PARTIALLY_REFUNDED'].includes(locked.payment_status)) throw new PaymentVerificationError('Only a verified payment can be refunded');
    const [[refunded]] = await connection.execute(
      `SELECT COALESCE(SUM(amount_in_paise),0) AS total FROM refunds WHERE payment_id=? AND refund_status IN ${REFUND_COMMITTED_STATUSES}`,
      [locked.id]
    );
    const remaining = Number(locked.amount_in_paise) - Number(refunded.total);
    const requested = requestedRaw ?? remaining;
    if (remaining < 1 || requested > remaining) throw new PaymentVerificationError('Refund amount is invalid');
    const reference = refundReference();
    await connection.execute(
      `INSERT INTO refunds(payment_id,refund_reference,amount_in_paise,refund_status,reason,requested_by) VALUES(?,?,?,'PROCESSING',?,NULL)`,
      [locked.id, reference, requested, reason]
    );
    await connection.execute(`UPDATE payments SET payment_status='REFUND_PENDING' WHERE id=?`, [locked.id]);
    await writePaymentAudit(connection, locked.id, 'admin', adminEmail, 'refund_claimed', { refundReference: reference, amountInPaise: requested, reason });
    await connection.commit();
    claimed = { payment: locked, reference, requested, previousStatus: locked.payment_status };
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection?.release();
  }

  const { payment, reference, requested, previousStatus } = claimed;
  let providerResult;
  try {
    providerResult = await getPaymentProvider().processRefund({ payment, amountInPaise: requested, reason });
  } catch (error) {
    // Nothing was refunded: release the claim so the owner can try again.
    await db.execute(`UPDATE refunds SET refund_status='FAILED' WHERE refund_reference=?`, [reference]);
    await db.execute(`UPDATE payments SET payment_status=? WHERE id=? AND payment_status='REFUND_PENDING'`, [previousStatus, payment.id]);
    await writePaymentAudit(db, payment.id, 'admin', adminEmail, 'refund_failed', { refundReference: reference, error: String(error.message).slice(0, 200) }).catch(() => {});
    throw error;
  }
  const status = providerResult.status || 'REFUND_PENDING';
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    await connection.execute(
      `UPDATE refunds SET provider_refund_id=?, refund_status=?, processed_at=IF(?='REFUNDED',UTC_TIMESTAMP(),NULL) WHERE refund_reference=?`,
      [providerResult.providerRefundId || null, status, status, reference]
    );
    await connection.execute(`UPDATE bookings SET booking_state='cancelled', payment_status='refunded', job_status='cancelled' WHERE id=?`, [payment.booking_id]);
    await writePaymentAudit(connection, payment.id, 'admin', adminEmail, 'refund_requested', { refundReference: reference, amountInPaise: requested, reason });
    await connection.commit();
    return { refundReference: reference, status };
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection?.release();
  }
}
