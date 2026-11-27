import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateOrderTotals } from '../src/payments/pricing.js';
import { getPaymentProvider } from '../src/payments/provider.js';
import { buildUpiIntentUri, PaymentVerificationError, signHmac } from '../src/payments/upi.js';

test('UPI intent is built only with server-owned merchant fields and paise amount', () => {
  const uri = buildUpiIntentUri({ merchantVpa: 'merchant@bank', merchantName: 'Clean Ova', merchantTransactionId: 'PAY-001', note: 'Clean Ova BK-001', amountInPaise: 49900 });
  assert.match(uri, /^upi:\/\/pay\?/);
  assert.match(uri, /pa=merchant%40bank/);
  assert.match(uri, /tr=PAY-001/);
  assert.match(uri, /am=499.00/);
  assert.match(uri, /cu=INR/);
});

test('order totals use integer paise and apply discount before tax', () => {
  assert.deepEqual(calculateOrderTotals({ serviceAmountPaise: 49900, discountPaise: 10000, additionalChargesPaise: 0, taxRateBps: 1800 }), {
    serviceAmountPaise: 49900,
    discountPaise: 10000,
    additionalChargesPaise: 0,
    taxPaise: 7182,
    payableAmountPaise: 47082
  });
});

test('sandbox never reports a payment success from a customer verification request', async () => {
  const previous = { mode: process.env.PAYMENT_MODE, vpa: process.env.UPI_MERCHANT_VPA };
  process.env.PAYMENT_MODE = 'sandbox';
  process.env.UPI_MERCHANT_VPA = 'merchant@bank';
  const result = await getPaymentProvider().verifyPayment({ payment: {} });
  assert.equal(result.status, 'PENDING');
  process.env.PAYMENT_MODE = previous.mode;
  process.env.UPI_MERCHANT_VPA = previous.vpa;
});

test('sandbox webhook needs a valid HMAC and can carry a verified result', async () => {
  const previous = { mode: process.env.PAYMENT_MODE, vpa: process.env.UPI_MERCHANT_VPA, secret: process.env.BANK_WEBHOOK_SECRET };
  process.env.PAYMENT_MODE = 'sandbox';
  process.env.UPI_MERCHANT_VPA = 'merchant@bank';
  process.env.BANK_WEBHOOK_SECRET = 'test-secret';
  const body = JSON.stringify({ id: 'event-001', merchantTransactionId: 'PAY-001', status: 'SUCCESS', amountInPaise: 49900, currency: 'INR', rrn: '123456789012' });
  const event = await getPaymentProvider().handleWebhook({ rawBody: Buffer.from(body), headers: { 'x-cleanova-sandbox-signature': signHmac(body, 'test-secret') } });
  assert.equal(event.status, 'SUCCESS');
  assert.equal(event.amountInPaise, 49900);
  await assert.rejects(() => getPaymentProvider().handleWebhook({ rawBody: Buffer.from(body), headers: { 'x-cleanova-sandbox-signature': 'wrong' } }), PaymentVerificationError);
  process.env.PAYMENT_MODE = previous.mode;
  process.env.UPI_MERCHANT_VPA = previous.vpa;
  process.env.BANK_WEBHOOK_SECRET = previous.secret;
});
