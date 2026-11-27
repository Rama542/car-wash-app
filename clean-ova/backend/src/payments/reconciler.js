import { reconcileOpenPayments } from './paymentService.js';

export function startPaymentReconciler() {
  if (process.env.PAYMENT_RECONCILIATION_ENABLED === 'false') return;
  const requested = Number(process.env.PAYMENT_RECONCILIATION_INTERVAL_MINUTES || 15);
  const minutes = Number.isInteger(requested) && requested >= 5 ? requested : 15;
  const timer = setInterval(() => {
    reconcileOpenPayments(20).catch(error => console.error('Payment reconciliation failed:', error.message));
  }, minutes * 60 * 1000);
  timer.unref();
}
