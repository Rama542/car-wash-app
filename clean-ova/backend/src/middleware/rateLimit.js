import { verifyToken } from './auth.js';
import rateLimit from 'express-rate-limit';
import { isLiveMode } from './security.js';

/*
 * Shared rate limiters.
 *
 * Keys: a request with a valid Bearer token is counted per account
 * ("customer:42"), so many customers behind one mobile-carrier NAT address do
 * not share a bucket. Anything else is counted per client IP (IPv6 per /64).
 * req.ip is only trustworthy because server.js sets "trust proxy" to the exact
 * number of proxy hops (1 behind Nginx).
 *
 * Stores are in memory, i.e. per process. Under PM2 cluster mode each worker
 * counts separately, so limits are divided by RATE_LIMIT_INSTANCES (set by
 * ecosystem.config.cjs) to keep the total close to the configured number.
 * Nginx limit_req adds a shared per-IP ceiling in front of all workers.
 */

const env = process.env;
const num = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
const instances = Math.max(1, Math.floor(num(env.RATE_LIMIT_INSTANCES, 1)));
export const perInstance = (max, count = instances) => Math.max(1, Math.ceil(max / count));
const disabled = env.RATE_LIMIT_DISABLED === 'true' && !isLiveMode(env); // load tests only; refused in live mode

/** Collapses an IPv6 address to its /64 so one host cannot rotate through its own prefix. */
export function ipKey(ip = '') {
  const address = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (!address.includes(':')) return address || 'unknown';
  const [head, tail = ''] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = address.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${full.slice(0, 4).map(part => part.replace(/^0+(?=.)/, '').toLowerCase()).join(':')}::/64`;
}

/** Returns the verified token subject ("role:id"), or null. Verification stops forged tokens from minting fresh buckets. */
const verified = new WeakMap(); // one JWT check per request, however many limiters run
export function accountKey(req) {
  if (req.user) return `${req.user.role}:${req.user.id ?? req.user.email}`;
  if (verified.has(req)) return verified.get(req);
  const header = req.headers.authorization;
  let key = null;
  if (header?.startsWith('Bearer ') && process.env.JWT_SECRET) {
    try {
      // Same checks as requireAuth (HS256, issuer, audience, claim shape), so forged or foreign tokens fall back to the IP bucket.
      const payload = verifyToken(header.slice(7));
      key = payload ? `${payload.role}:${payload.id ?? payload.email}` : null;
    } catch { key = null; }
  }
  verified.set(req, key);
  return key;
}

export const clientKey = req => accountKey(req) || `ip:${ipKey(req.ip)}`;

export function createLimiter({ windowMs = 15 * 60 * 1000, max, anonymousMax = max, message, keyGenerator = clientKey, ...rest }) {
  const userLimit = perInstance(max);
  const anonLimit = perInstance(anonymousMax);
  return rateLimit({
    windowMs,
    limit: req => (accountKey(req) ? userLimit : anonLimit),
    keyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => disabled,
    message: { error: message || 'Too many requests. Please wait a few minutes and try again.' },
    ...rest
  });
}

// Every /api request. ~1 request/second sustained per signed-in user; a NAT'd
// address can serve dozens of anonymous visitors browsing prices and slots.
export const apiLimiter = createLimiter({
  max: num(env.API_USER_RATE_LIMIT_MAX, 900),
  anonymousMax: num(env.API_RATE_LIMIT_MAX, 1200)
});

// Sign-in endpoints. Only failed attempts count, so busy shared IPs that log in
// successfully are never locked out, while token-guessing is capped.
export const authLimiter = createLimiter({
  max: num(env.AUTH_RATE_LIMIT_MAX, 40),
  keyGenerator: req => `ip:${ipKey(req.ip)}`,
  skipSuccessfulRequests: true,
  message: 'Too many sign-in attempts from this network. Please wait 15 minutes and try again.'
});

// POST/PUT/PATCH/DELETE. Washers post their location every ~15 s (~60 per 15 min).
export const writeLimiter = createLimiter({
  max: num(env.WRITE_RATE_LIMIT_MAX, 300),
  anonymousMax: num(env.ANON_WRITE_RATE_LIMIT_MAX, 600),
  skip: req => disabled || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
});

// For routes other agents can wire: guessing-sensitive actions (start OTP, payment verify, refunds).
export const sensitiveLimiter = createLimiter({
  max: num(env.SENSITIVE_RATE_LIMIT_MAX, 30),
  message: 'Too many attempts. Please wait a few minutes and try again.'
});

// For /api/staff/upload-photos: each call can carry up to 64 MB.
export const uploadLimiter = createLimiter({
  max: num(env.UPLOAD_RATE_LIMIT_MAX, 60),
  message: 'Too many uploads. Please wait a few minutes and try again.'
});
