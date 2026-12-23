import crypto from 'node:crypto';

// Server-wide security helpers. Kept free of side effects so they can be unit tested.

const PLACEHOLDER_SECRETS = new Set(['replace-with-a-long-random-secret', 'changeme', 'secret', 'jwt-secret']);

export const isLiveMode = (env = process.env) => env.LIVE_MODE === 'true' || env.NODE_ENV === 'production';

/** Parses CORS_ORIGINS (or the older CLIENT_ORIGINS) into a clean allow-list. */
export function parseOrigins(env = process.env) {
  const raw = env.CORS_ORIGINS || env.CLIENT_ORIGINS || (isLiveMode(env) ? '' : 'http://localhost:5173');
  return raw.split(',').map(origin => origin.trim().replace(/\/$/, '')).filter(Boolean);
}

/**
 * Turns TRUST_PROXY into an Express "trust proxy" value. Behind one proxy (Caddy) the
 * right answer is 1 (trust exactly one hop), so req.ip is the client address
 * the proxy saw and a client-sent X-Forwarded-For cannot pick its own rate-limit key.
 * "true" (trust every hop) is refused because it makes req.ip spoofable.
 */
export function parseTrustProxy(value, liveMode) {
  if (value === undefined || value === '') return liveMode ? 1 : false;
  const text = String(value).trim().toLowerCase();
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  if (text === 'true') throw new Error('TRUST_PROXY=true trusts any X-Forwarded-For and lets clients spoof their IP. Use the number of proxy hops (1 behind Nginx).');
  if (/^\d+$/.test(text)) return Number(text);
  return String(value).trim(); // e.g. "loopback" or a list of proxy addresses
}

/** Checks the environment at boot. Errors stop the server; warnings are logged. */
export function validateEnv(env = process.env) {
  const live = isLiveMode(env);
  const errors = [];
  const warnings = [];
  const missing = ['JWT_SECRET', 'DB_HOST', 'DB_USER', 'DB_NAME'].filter(key => !env[key]);
  if (missing.length) errors.push(`Missing required environment variables: ${missing.join(', ')}`);

  const secret = env.JWT_SECRET || '';
  const weakSecret = secret.length < 32 || PLACEHOLDER_SECRETS.has(secret) || new Set(secret).size < 10;
  if (secret && weakSecret) (live ? errors : warnings).push('JWT_SECRET must be a random string of at least 32 characters (e.g. `openssl rand -hex 48`).');

  if (live) {
    if (!env.DB_PASSWORD) errors.push('DB_PASSWORD is required in live mode');
    const origins = parseOrigins(env);
    if (origins.includes('*')) errors.push('CORS_ORIGINS must list exact origins in live mode; "*" is not allowed');
    if (origins.some(origin => origin.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) warnings.push('CORS_ORIGINS contains a plain http:// origin; use https:// in production');
    const provider = (env.PAYMENT_PROVIDER || 'direct_upi').toLowerCase();
    const mode = (env.PAYMENT_MODE || 'sandbox').toLowerCase();
    if (env.PAYMENTS_ENABLED === 'false') {
      warnings.push('PAYMENTS_ENABLED=false: customers can browse and price washes, but cannot pay or book yet.');
    } else if (provider === 'razorpay') {
      for (const key of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) if (!env[key]) errors.push(`${key} is required in live mode with PAYMENT_PROVIDER=razorpay`);
      if (env.RAZORPAY_WEBHOOK_SECRET && env.RAZORPAY_WEBHOOK_SECRET.length < 16) errors.push('RAZORPAY_WEBHOOK_SECRET is too short; use a long random value');
      if (env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) warnings.push('Live mode is using a Razorpay TEST key (rzp_test_...) - no real money will be collected');
    } else if (mode === 'sandbox') {
      errors.push('Live mode cannot run the sandbox payment provider. Set PAYMENT_PROVIDER=razorpay.');
    } else if (!env.BANK_WEBHOOK_SECRET) {
      errors.push('BANK_WEBHOOK_SECRET is required in live mode');
    }
    if (env.RATE_LIMIT_DISABLED === 'true') errors.push('RATE_LIMIT_DISABLED=true is only allowed outside live mode');
    if (!env.CLOUDFLARE_ACCOUNT_ID && !env.PUBLIC_API_BASE_URL && !env.RENDER_EXTERNAL_URL) warnings.push('Neither R2 nor PUBLIC_API_BASE_URL is set; local photo links will be relative');
  }
  return { live, errors, warnings };
}

/** CORS options: exact allow-list; requests without an Origin (mobile apps, curl, webhooks) pass. */
export function corsOptions(origins) {
  const allowed = new Set(origins);
  return {
    origin(origin, callback) {
      if (!origin || allowed.has(origin)) return callback(null, true);
      return callback(null, false); // no CORS headers -> the browser blocks the response
    },
    credentials: false, // the API uses Bearer tokens, not cookies
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    maxAge: 600
  };
}

/** Helmet settings for a JSON API: no scripts, no framing, no sniffing. */
export const helmetOptions = {
  contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] } },
  crossOriginResourcePolicy: { policy: 'same-site' },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'no-referrer' },
  hsts: { maxAge: 31536000, includeSubDomains: true }
};

export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.set('X-Request-Id', req.id);
  next();
}

const IMAGE_FILE = /^\/[\w\-/]+\.(jpe?g|png|webp|heic|heif)$/i;
/** Only lets plain image paths through to express.static (no dotfiles, no traversal, no html/svg). */
export function uploadsGuard(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).json({ error: 'Method not allowed' });
  let path;
  try { path = decodeURIComponent(req.path); } catch { return res.status(400).json({ error: 'Bad path' }); }
  if (!IMAGE_FILE.test(path) || path.includes('..') || path.includes('//')) return res.status(404).json({ error: 'Not found' });
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'cross-origin' });
  next();
}

const DB_DOWN_CODES = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR', 'POOL_CLOSED', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_QUERY_TIMEOUT']);
// A network code alone does not mean the database is down: Firebase, Firestore and Razorpay
// calls fail with the same ETIMEDOUT / ECONNRESET codes, and treating those as a database outage
// made the fast-fail gate refuse every request for a few seconds. mysql2 marks its connection
// failures fatal; the codes below only ever come from mysql2 / MySQL.
const MYSQL_ONLY_CODES = new Set(['ER_CON_COUNT_ERROR', 'POOL_CLOSED', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_QUERY_TIMEOUT']);
export const isDbUnavailableError = error => Boolean(error && (
  (DB_DOWN_CODES.has(error.code) && (error.fatal === true || MYSQL_ONLY_CODES.has(error.code))) ||
  /Queue limit reached|Pool is closed/i.test(error.message || '')
));
// Only real connection failures trip the fast-fail gate; a full queue is overload, not an outage.
const isDbConnectionError = error => Boolean(error && DB_DOWN_CODES.has(error.code) && error.code !== 'ER_QUERY_TIMEOUT');

export function notFound(req, res) {
  res.status(404).json({ error: 'Not found' });
}

/** Central error handler: never sends stack traces; hides 5xx details in live mode. */
export function errorHandler({ liveMode, onDbError = () => {}, log = console.error } = {}) {
  // eslint-disable-next-line no-unused-vars
  return (error, req, res, next) => {
    if (res.headersSent) { req.socket?.destroy(); return undefined; }
    if (isDbUnavailableError(error)) {
      if (isDbConnectionError(error)) onDbError(error);
      log(`[${req.id || '-'}] database unavailable: ${error.code || error.message}`);
      res.set('Retry-After', '5');
      return res.status(503).json({ error: 'Service temporarily unavailable. Please try again shortly.', requestId: req.id });
    }
    let status = Number(error.status || error.statusCode) || 500;
    if (status < 400 || status > 599) status = 500;
    if (status >= 500) log(`[${req.id || '-'}] ${req.method} ${req.originalUrl}`, error);
    const message = status >= 500
      ? (liveMode ? 'Unexpected server error' : error.message || 'Unexpected server error')
      : (error.type === 'entity.parse.failed' ? 'Invalid JSON body' : error.message || 'Request failed');
    return res.status(status).json({ error: message, ...(status >= 500 ? { requestId: req.id } : {}) });
  };
}

/**
 * Fast-fail gate: after the pool reports the database unreachable, answer 503
 * immediately for a short cool-down instead of letting every request wait for
 * a connect timeout. After the window traffic flows again and re-arms the gate if the DB is still down.
 */
export function createDbGate({ coolDownMs = 3000, now = Date.now } = {}) {
  let downUntil = 0;
  return {
    markDown() { downUntil = now() + coolDownMs; },
    isDown: () => now() < downUntil,
    middleware(req, res, next) {
      if (now() < downUntil) {
        res.set('Retry-After', String(Math.ceil((downUntil - now()) / 1000) || 1));
        return res.status(503).json({ error: 'Service temporarily unavailable. Please try again shortly.' });
      }
      return next();
    }
  };
}
