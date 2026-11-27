import crypto from 'crypto';

export const PAYMENT_STATUSES = Object.freeze([
  'CREATED',
  'PENDING',
  'VERIFYING',
  'SUCCESS',
  'FAILED',
  'EXPIRED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED'
]);

export const OPEN_PAYMENT_STATUSES = Object.freeze(['CREATED', 'PENDING', 'VERIFYING']);

export class PaymentConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentConfigurationError';
    this.status = 503;
  }
}

export class PaymentVerificationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentVerificationError';
    this.status = 400;
  }
}

export const paymentReference = () => `PAY-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
export const attemptReference = () => `ATT-${crypto.randomBytes(10).toString('hex').toUpperCase()}`;

export function paiseToRupees(amountInPaise) {
  if (!Number.isSafeInteger(Number(amountInPaise)) || Number(amountInPaise) < 1) {
    throw new PaymentVerificationError('Payment amount must be a positive integer number of paise');
  }
  return (Number(amountInPaise) / 100).toFixed(2);
}

/**
 * Builds only the generic UPI URI. A real bank adapter may add its approved
 * fields/signature before returning the final URI to the mobile application.
 */
export function buildUpiIntentUri({ merchantVpa, merchantName, merchantTransactionId, note, amountInPaise, currency = 'INR' }) {
  if (!merchantVpa || !merchantName || !merchantTransactionId) {
    throw new PaymentConfigurationError('Merchant UPI configuration is incomplete');
  }
  if (currency !== 'INR') throw new PaymentVerificationError('Only INR UPI payments are supported');

  const query = new URLSearchParams({
    pa: merchantVpa,
    pn: merchantName,
    tr: merchantTransactionId,
    tn: note || 'Clean Ova booking',
    am: paiseToRupees(amountInPaise),
    cu: currency
  });
  return `upi://pay?${query.toString()}`;
}

export const signHmac = (payload, secret) => crypto.createHmac('sha256', secret).update(payload).digest('hex');

export function signaturesMatch(expected, received) {
  if (!expected || !received) return false;
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const receivedBuffer = Buffer.from(received, 'utf8');
  return expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
