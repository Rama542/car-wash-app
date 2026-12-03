import { buildUpiIntentUri, PaymentConfigurationError, PaymentVerificationError, signHmac, signaturesMatch } from './upi.js';
import { razorpayProvider } from './razorpayProvider.js';

const required = (value, label) => {
  if (!value) throw new PaymentConfigurationError(`${label} is not configured`);
  return value;
};

function sandboxProvider() {
  const merchantVpa = process.env.UPI_MERCHANT_VPA;
  const merchantName = process.env.UPI_MERCHANT_NAME || 'Clean Ova';
  const webhookSecret = process.env.BANK_WEBHOOK_SECRET;

  return {
    id: 'sandbox',
    mode: 'sandbox',

    async createPayment() {
      required(merchantVpa, 'UPI_MERCHANT_VPA');
      return { providerStatus: 'SANDBOX_CREATED' };
    },

    async generatePaymentIntent({ merchantTransactionId, amountInPaise, bookingCode, expiresAt }) {
      const intentUri = buildUpiIntentUri({
        merchantVpa: required(merchantVpa, 'UPI_MERCHANT_VPA'),
        merchantName,
        merchantTransactionId,
        note: `Clean Ova ${bookingCode}`,
        amountInPaise
      });
      return { intentUri, qrPayload: intentUri, expiresAt };
    },

    async generateDynamicQR(payment) {
      return { qrPayload: payment.upi_intent_uri, expiresAt: payment.expires_at };
    },

    // A sandbox adapter intentionally never treats an app return as payment proof.
    async verifyPayment() {
      return { status: 'PENDING', providerStatus: 'SANDBOX_AWAITING_SIGNED_WEBHOOK' };
    },

    async getTransactionStatus() {
      return { status: 'PENDING', providerStatus: 'SANDBOX_AWAITING_SIGNED_WEBHOOK' };
    },

    async processRefund() {
      return { status: 'REFUND_PENDING', providerStatus: 'SANDBOX_REFUND_PENDING' };
    },

    async handleWebhook({ rawBody, headers }) {
      const secret = required(webhookSecret, 'BANK_WEBHOOK_SECRET');
      const signature = headers['x-cleanova-sandbox-signature'];
      const payload = rawBody.toString('utf8');
      if (!signaturesMatch(signHmac(payload, secret), signature)) {
        throw new PaymentVerificationError('Webhook signature is invalid');
      }

      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        throw new PaymentVerificationError('Webhook body is not valid JSON');
      }

      const status = String(event.status || '').toUpperCase();
      if (!event.id || !event.merchantTransactionId || !['SUCCESS', 'FAILED', 'PENDING'].includes(status)) {
        throw new PaymentVerificationError('Webhook payload is incomplete');
      }
      if (status === 'SUCCESS' && (!Number.isSafeInteger(Number(event.amountInPaise)) || Number(event.amountInPaise) < 1)) {
        throw new PaymentVerificationError('Successful webhook has an invalid amount');
      }

      return {
        eventId: String(event.id),
        merchantTransactionId: String(event.merchantTransactionId),
        status,
        amountInPaise: event.amountInPaise === undefined ? null : Number(event.amountInPaise),
        currency: event.currency || 'INR',
        bankTransactionId: event.bankTransactionId ? String(event.bankTransactionId) : null,
        upiTransactionId: event.upiTransactionId ? String(event.upiTransactionId) : null,
        rrn: event.rrn ? String(event.rrn) : null,
        providerStatus: event.providerStatus ? String(event.providerStatus) : status
      };
    },

    async reconcilePayments() {
      return { status: 'PENDING', providerStatus: 'SANDBOX_AWAITING_SIGNED_WEBHOOK' };
    }
  };
}

function unconfiguredBankProvider(providerName) {
  const unavailable = async () => {
    throw new PaymentConfigurationError(
      `Direct UPI provider "${providerName}" is not configured. Complete acquiring-bank onboarding and implement its official adapter before enabling PAYMENT_MODE=production.`
    );
  };
  return {
    id: providerName,
    mode: 'production',
    createPayment: unavailable,
    generatePaymentIntent: unavailable,
    generateDynamicQR: unavailable,
    verifyPayment: unavailable,
    getTransactionStatus: unavailable,
    processRefund: unavailable,
    handleWebhook: unavailable,
    reconcilePayments: unavailable
  };
}

/**
 * This is the only provider selection point. Do not add guessed bank URLs or
 * signature rules here: production adapters belong behind official bank docs.
 */
export function getPaymentProvider() {
  const mode = (process.env.PAYMENT_MODE || 'sandbox').toLowerCase();
  const providerName = (process.env.PAYMENT_PROVIDER || 'direct_upi').toLowerCase();
  // Razorpay picks test or live from the key itself (rzp_test_ / rzp_live_).
  if (providerName === 'razorpay') return razorpayProvider();
  if (mode === 'sandbox') return sandboxProvider();
  return unconfiguredBankProvider(providerName);
}
