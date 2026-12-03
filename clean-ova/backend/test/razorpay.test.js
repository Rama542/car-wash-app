import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { razorpayProvider } from '../src/payments/razorpayProvider.js';
import { slotTimingError } from '../src/utils/vehicleBooking.js';

process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'unit-secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'webhook-secret';

function fakeRazorpay(link, payment = { id: 'pay_1', acquirer_data: { rrn: '123456', upi_transaction_id: 'UPI1' } }) {
  const calls = [];
  return {
    calls,
    factory: () => ({
      paymentLink: {
        create: async params => { calls.push(['create', params]); return { id: 'plink_1', short_url: 'https://rzp.io/i/abc' }; },
        fetch: async id => { calls.push(['fetch', id]); return link; }
      },
      payments: {
        fetch: async id => { calls.push(['payment', id]); return payment; },
        refund: async (id, body) => { calls.push(['refund', id, body]); return { id: 'rfnd_1', status: 'processed' }; }
      }
    })
  };
}

const sign = body => crypto.createHmac('sha256', 'webhook-secret').update(body).digest('hex');

test('creates a payment link with the server amount, our reference and a valid expiry', async () => {
  const fake = fakeRazorpay();
  const provider = razorpayProvider({ factory: fake.factory });
  const intent = await provider.generatePaymentIntent({ merchantTransactionId: 'PAY-1', amountInPaise: 49900, bookingCode: 'BK-1', expiresAt: new Date(Date.now() + 60_000), customer: { name: 'A', email: '', phone: null } });
  const params = fake.calls[0][1];
  assert.equal(params.amount, 49900);
  assert.equal(params.reference_id, 'PAY-1');
  assert.equal(params.accept_partial, false);
  assert.ok(params.expire_by * 1000 >= Date.now() + 15 * 60_000, 'link must live at least 15 minutes');
  assert.deepEqual(params.customer, { name: 'A' });
  assert.equal(intent.providerOrderId, 'plink_1');
  assert.equal(intent.checkoutUrl, 'https://rzp.io/i/abc');
  assert.equal(provider.mode, 'test');
});

test('a paid link verifies as SUCCESS with Razorpay payment ids', async () => {
  const fake = fakeRazorpay({ status: 'paid', amount_paid: 49900, currency: 'INR', reference_id: 'PAY-1', payments: [{ payment_id: 'pay_1', status: 'captured' }] });
  const result = await razorpayProvider({ factory: fake.factory }).verifyPayment({ payment: { provider_order_id: 'plink_1' } });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.amountInPaise, 49900);
  assert.equal(result.merchantTransactionId, 'PAY-1');
  assert.equal(result.bankTransactionId, 'pay_1');
  assert.equal(result.rrn, '123456');
});

test('an unpaid link stays PENDING and an expired link is FAILED', async () => {
  const pending = await razorpayProvider({ factory: fakeRazorpay({ status: 'created' }).factory }).verifyPayment({ payment: { provider_order_id: 'plink_1' } });
  assert.equal(pending.status, 'PENDING');
  const expired = await razorpayProvider({ factory: fakeRazorpay({ status: 'expired' }).factory }).verifyPayment({ payment: { provider_order_id: 'plink_1' } });
  assert.equal(expired.status, 'FAILED');
});

test('webhook with a bad signature is rejected', async () => {
  const body = JSON.stringify({ event: 'payment_link.paid' });
  await assert.rejects(razorpayProvider().handleWebhook({ rawBody: Buffer.from(body), headers: { 'x-razorpay-signature': 'nope' } }), /signature/);
});

test('signed payment_link.paid webhook maps to SUCCESS; other events are ignored', async () => {
  const body = JSON.stringify({ event: 'payment_link.paid', created_at: 1, payload: { payment_link: { entity: { id: 'plink_1', reference_id: 'PAY-1', amount_paid: 49900, currency: 'INR' } }, payment: { entity: { id: 'pay_9', acquirer_data: { rrn: '999' } } } } });
  const event = await razorpayProvider().handleWebhook({ rawBody: Buffer.from(body), headers: { 'x-razorpay-signature': sign(body), 'x-razorpay-event-id': 'evt_1' } });
  assert.equal(event.status, 'SUCCESS');
  assert.equal(event.eventId, 'evt_1');
  assert.equal(event.bankTransactionId, 'pay_9');
  const other = JSON.stringify({ event: 'payment.captured', payload: {} });
  assert.equal(await razorpayProvider().handleWebhook({ rawBody: Buffer.from(other), headers: { 'x-razorpay-signature': sign(other) } }), null);
});

test('refund uses the stored Razorpay payment id and amount', async () => {
  const fake = fakeRazorpay();
  const result = await razorpayProvider({ factory: fake.factory }).processRefund({ payment: { bank_transaction_id: 'pay_1' }, amountInPaise: 1000, reason: 'customer request' });
  assert.deepEqual(fake.calls[0].slice(0, 2), ['refund', 'pay_1']);
  assert.equal(fake.calls[0][2].amount, 1000);
  assert.equal(result.status, 'REFUNDED');
});

test('slots in the past or too far ahead are rejected (India time)', () => {
  const now = Date.parse('2026-12-02T06:00:00Z'); // 11:30 in India
  assert.match(slotTimingError({ booking_date: '2026-12-02', time_slot: '11:00' }, now), /already started/);
  assert.match(slotTimingError({ booking_date: '2026-12-02', time_slot: '11:30' }, now), /already started/);
  assert.equal(slotTimingError({ booking_date: '2026-12-02', time_slot: '14:00' }, now), null);
  assert.match(slotTimingError({ booking_date: '2027-02-01', time_slot: '09:00' }, now), /30 days/);
});
