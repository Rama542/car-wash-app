import crypto from 'crypto';

export const START_OTP_ATTEMPT_LIMIT = 5;
export const START_OTP_LOCK_MINUTES = 10;
// After the first lockout every further miss re-locks; from this many total misses
// the lock grows to an hour so a 4-digit code cannot be walked through over a day.
export const START_OTP_HARD_LIMIT = 10;
export const START_OTP_HARD_LOCK_MINUTES = 60;

export const normalizeStartOtp = value => String(value || '').replace(/\D/g, '').slice(0, 4);

export const validStartOtp = value => /^\d{4}$/.test(String(value || ''));

/** Minutes to lock a booking's start OTP after `attempts` total misses (0 = no lock). */
export const startOtpLockMinutes = attempts => {
  const count = Number(attempts) || 0;
  if (count >= START_OTP_HARD_LIMIT) return START_OTP_HARD_LOCK_MINUTES;
  if (count >= START_OTP_ATTEMPT_LIMIT) return START_OTP_LOCK_MINUTES;
  return 0;
};

export function constantTimeEqual(left, right) {
  if (!validStartOtp(left) || !validStartOtp(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(String(left)), Buffer.from(String(right)));
}
