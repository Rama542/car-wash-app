import crypto from 'crypto';

export const START_OTP_ATTEMPT_LIMIT = 5;
export const START_OTP_LOCK_MINUTES = 10;

export const normalizeStartOtp = value => String(value || '').replace(/\D/g, '').slice(0, 4);

export const validStartOtp = value => /^\d{4}$/.test(String(value || ''));

export function constantTimeEqual(left, right) {
  if (!validStartOtp(left) || !validStartOtp(right)) return false;
  const a = Buffer.from(String(left).padEnd(4, '\u0000'));
  const b = Buffer.from(String(right || '').padEnd(4, '\u0000').slice(0, 4));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
