import jwt from 'jsonwebtoken';
import { db } from '../config/db.js';

// Tokens are only ever signed and verified with HS256 and our own issuer/audience,
// so a token minted for another system that shares the secret (or an alg=none /
// RS256-confusion token) is never accepted.
export const JWT_ALGORITHM = 'HS256';
export const JWT_ISSUER = 'clean-ova-api';
export const JWT_AUDIENCE = 'clean-ova-apps';
const MIN_SECRET_LENGTH = 32;
const ROLES = new Set(['customer', 'staff', 'admin']);
const liveMode = () => process.env.LIVE_MODE === 'true' || process.env.NODE_ENV === 'production';

export function jwtSecret() {
  const secret = process.env.JWT_SECRET || '';
  if (!secret) throw Object.assign(new Error('JWT_SECRET is not configured'), { status: 500 });
  if (liveMode() && secret.length < MIN_SECRET_LENGTH) throw Object.assign(new Error('JWT_SECRET is too weak'), { status: 500 });
  return secret;
}

export const adminEmails = () => new Set((process.env.ADMIN_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));

export const tokenFor = (payload, expiresIn) => jwt.sign(payload, jwtSecret(), {
  algorithm: JWT_ALGORITHM,
  expiresIn,
  issuer: JWT_ISSUER,
  audience: JWT_AUDIENCE
});

export function bearerToken(header) {
  const match = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)\s*$/i.exec(String(header || ''));
  return match ? match[1] : null;
}

/** Verifies signature, algorithm, expiry, issuer and audience, and the claim shape. Returns the payload or null. */
export function verifyToken(token) {
  if (!token || token.length > 4096) return null;
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret(), { algorithms: [JWT_ALGORITHM], issuer: JWT_ISSUER, audience: JWT_AUDIENCE, clockTolerance: 30 });
  } catch (error) {
    if (error.status) throw error;
    return null;
  }
  if (!payload || typeof payload !== 'object' || !ROLES.has(payload.role)) return null;
  if (payload.role === 'admin') {
    if (typeof payload.email !== 'string' || !payload.email) return null;
  } else if (!Number.isSafeInteger(payload.id) || payload.id <= 0) return null;
  return payload;
}

// A signed token stays valid until it expires, so every request re-checks that the
// account still exists and is still allowed in (suspended/merged washers, removed
// admins, deleted customers). Results are cached briefly to keep this cheap.
const CACHE_TTL_MS = 15_000;
const CACHE_MAX = 5000;
const accountCache = new Map();

export function clearAuthCache(role, id) {
  if (role === undefined) accountCache.clear();
  else accountCache.delete(`${role}:${id}`);
}

async function accountAllowed(payload) {
  if (payload.role === 'admin') return adminEmails().has(String(payload.email).toLowerCase());
  const key = `${payload.role}:${payload.id}`;
  const hit = accountCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.allowed;
  let allowed;
  if (payload.role === 'staff') {
    const [[row]] = await db.execute('SELECT status,approval_status FROM staff WHERE id=?', [payload.id]);
    allowed = Boolean(row && row.status === 'active' && row.approval_status === 'approved');
  } else {
    const [[row]] = await db.execute('SELECT id FROM users WHERE id=? AND deleted_at IS NULL', [payload.id]);
    allowed = Boolean(row);
  }
  if (accountCache.size >= CACHE_MAX) accountCache.delete(accountCache.keys().next().value);
  accountCache.set(key, { allowed, expires: Date.now() + CACHE_TTL_MS });
  return allowed;
}

export function requireAuth(...roles) {
  return async (req, res, next) => {
    let payload;
    try {
      payload = verifyToken(bearerToken(req.headers.authorization));
    } catch (error) { return next(error); }
    if (!payload) return res.status(401).json({ error: 'Authentication required' });
    if (roles.length && !roles.includes(payload.role)) return res.status(403).json({ error: 'Forbidden' });
    let allowed;
    try {
      allowed = await accountAllowed(payload);
    } catch (error) {
      console.error('auth account check failed', error?.code || error?.message);
      return res.status(503).json({ error: 'Service temporarily unavailable. Please try again.' });
    }
    if (!allowed) return res.status(401).json({ error: 'Your session is no longer valid. Please sign in again.' });
    req.user = payload.role === 'admin'
      ? { role: 'admin', email: String(payload.email).toLowerCase() }
      : { role: payload.role, id: payload.id, ...(payload.email ? { email: payload.email } : {}) };
    next();
  };
}
