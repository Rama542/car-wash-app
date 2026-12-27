import Razorpay from 'razorpay';

// The Razorpay SDK's HTTP client has no timeout by default, so a slow Razorpay
// API would hold a request (and often a DB connection) open indefinitely.
export const RAZORPAY_TIMEOUT_MS = Number(process.env.RAZORPAY_TIMEOUT_MS) || 15000;
export function withTimeout(instance, ms = RAZORPAY_TIMEOUT_MS) {
  if (instance?.api?.rq?.defaults) instance.api.rq.defaults.timeout = ms;
  return instance;
}
/** Creates a Razorpay client with a request timeout. Use as razorpayProvider's factory. */
export const createRazorpay = options => withTimeout(new Razorpay(options));
