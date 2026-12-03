import { createRazorpay } from '../config/razorpay.js';
import { PaymentConfigurationError, PaymentVerificationError, signHmac, signaturesMatch } from './upi.js';

// Razorpay rejects a payment link that expires less than 15 minutes from now.
const MIN_LINK_LIFETIME_MS = 16 * 60 * 1000;

const LINK_FAILED = { expired: 'Payment link expired', cancelled: 'Payment link was cancelled' };

export function razorpayKeysConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

function client(factory) {
  if (!razorpayKeysConfigured()) throw new PaymentConfigurationError('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not configured');
  return factory({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}

const ids = payment => ({
  bankTransactionId: payment?.id ? String(payment.id) : null,
  upiTransactionId: payment?.acquirer_data?.upi_transaction_id ? String(payment.acquirer_data.upi_transaction_id) : null,
  rrn: payment?.acquirer_data?.rrn ? String(payment.acquirer_data.rrn) : null
});

/**
 * Razorpay Payment Links: the app opens a hosted Razorpay page (UPI, cards,
 * netbanking, wallets). A payment is SUCCESS only when Razorpay itself says the
 * link is paid, read from its API or from a webhook signed with our secret.
 */
export function razorpayProvider({ factory = createRazorpay } = {}) {
  const live = String(process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_');

  async function statusOfLink(linkId) {
    if (!linkId) throw new PaymentVerificationError('Payment link reference is missing');
    const rzp = client(factory);
    const link = await rzp.paymentLink.fetch(linkId);
    if (link.status === 'paid') {
      const captured = (link.payments || []).find(item => item.status === 'captured') || (link.payments || [])[0];
      const detail = captured?.payment_id ? await rzp.payments.fetch(captured.payment_id) : null;
      return {
        status: 'SUCCESS',
        merchantTransactionId: link.reference_id,
        providerOrderId: link.id || linkId,
        amountInPaise: Number(link.amount_paid),
        currency: link.currency,
        providerStatus: 'RAZORPAY_LINK_PAID',
        ...ids(detail || { id: captured?.payment_id })
      };
    }
    if (LINK_FAILED[link.status]) return { status: 'FAILED', providerStatus: `RAZORPAY_LINK_${link.status.toUpperCase()}`, failureReason: LINK_FAILED[link.status] };
    return { status: 'PENDING', providerStatus: `RAZORPAY_LINK_${String(link.status || 'created').toUpperCase()}` };
  }

  return {
    id: 'razorpay',
    mode: live ? 'production' : 'test',

    async createPayment() {
      client(factory);
      if (!process.env.RAZORPAY_WEBHOOK_SECRET) throw new PaymentConfigurationError('RAZORPAY_WEBHOOK_SECRET is not configured');
      return { providerStatus: 'RAZORPAY_READY' };
    },

    async generatePaymentIntent({ merchantTransactionId, amountInPaise, bookingCode, expiresAt, customer = {} }) {
      const expireBy = Math.max(new Date(expiresAt).getTime(), Date.now() + MIN_LINK_LIFETIME_MS);
      const link = await client(factory).paymentLink.create({
        amount: Number(amountInPaise),
        currency: 'INR',
        accept_partial: false,
        reference_id: merchantTransactionId,
        description: `${process.env.UPI_MERCHANT_NAME || 'Clean Ova'} booking ${bookingCode}`,
        expire_by: Math.ceil(expireBy / 1000),
        customer: Object.fromEntries(Object.entries({ name: customer.name, email: customer.email, contact: customer.phone }).filter(([, value]) => value)),
        notify: { sms: false, email: false },
        reminder_enable: false,
        notes: { booking_code: bookingCode },
        ...(process.env.RAZORPAY_CALLBACK_URL ? { callback_url: process.env.RAZORPAY_CALLBACK_URL, callback_method: 'get' } : {})
      });
      return { intentUri: link.short_url, qrPayload: null, checkoutUrl: link.short_url, providerOrderId: link.id, providerStatus: 'RAZORPAY_LINK_CREATED', paymentMethod: 'razorpay_link', expiresAt };
    },

    async generateDynamicQR() {
      throw new PaymentVerificationError('Use the Razorpay checkout link for this payment');
    },

    verifyPayment: ({ payment }) => statusOfLink(payment.provider_order_id),
    getTransactionStatus: ({ payment }) => statusOfLink(payment.provider_order_id),
    reconcilePayments: ({ payment }) => statusOfLink(payment.provider_order_id),

    async processRefund({ payment, amountInPaise, reason }) {
      if (!payment.bank_transaction_id) throw new PaymentVerificationError('Razorpay payment id is missing for this payment');
      const refund = await client(factory).payments.refund(payment.bank_transaction_id, { amount: Number(amountInPaise), notes: { reason: String(reason || '').slice(0, 250) } });
      return { providerRefundId: refund.id, status: refund.status === 'processed' ? 'REFUNDED' : 'REFUND_PENDING' };
    },

    // Returns null for events we do not act on, so Razorpay gets a 200 and stops retrying.
    async handleWebhook({ rawBody, headers }) {
      const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
      if (!secret) throw new PaymentConfigurationError('RAZORPAY_WEBHOOK_SECRET is not configured');
      const payload = rawBody.toString('utf8');
      if (!signaturesMatch(signHmac(payload, secret), headers['x-razorpay-signature'])) throw new PaymentVerificationError('Webhook signature is invalid');
      let event;
      try { event = JSON.parse(payload); } catch { throw new PaymentVerificationError('Webhook body is not valid JSON'); }
      const link = event.payload?.payment_link?.entity;
      if (!link?.reference_id) return null;
      const eventId = String(headers['x-razorpay-event-id'] || `${event.event}:${link.id}:${event.created_at}`);
      if (event.event === 'payment_link.paid') {
        const payment = event.payload?.payment?.entity;
        return { eventId, merchantTransactionId: String(link.reference_id), providerOrderId: link.id ? String(link.id) : null, status: 'SUCCESS', amountInPaise: Number(link.amount_paid), currency: link.currency, providerStatus: 'RAZORPAY_LINK_PAID', ...ids(payment) };
      }
      const failed = { 'payment_link.expired': 'expired', 'payment_link.cancelled': 'cancelled' }[event.event];
      if (failed) return { eventId, merchantTransactionId: String(link.reference_id), providerOrderId: link.id ? String(link.id) : null, status: 'FAILED', providerStatus: `RAZORPAY_LINK_${failed.toUpperCase()}`, failureReason: LINK_FAILED[failed] };
      return null;
    }
  };
}
