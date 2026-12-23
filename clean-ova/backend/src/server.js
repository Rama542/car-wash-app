import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { validateEnv, parseOrigins, parseTrustProxy, corsOptions, helmetOptions, requestId, uploadsGuard, notFound, errorHandler, createDbGate } from './middleware/security.js';
import { apiLimiter, authLimiter, writeLimiter } from './middleware/rateLimit.js';
import auth from './routes/authRoutes.js';
import booking from './routes/bookingRoutes.js';
import staff from './routes/staffRoutes.js';
import admin from './routes/adminRoutes.js';
import payments from './routes/paymentRoutes.js';
import paymentWebhooks from './routes/paymentWebhookRoutes.js';
import { startPaymentReconciler } from './payments/reconciler.js';
import { getPaymentProvider } from './payments/provider.js';
import { db, pingDb } from './config/db.js';
import { UPLOAD_DIR } from './services/photoStorage.js';

// Fail fast on settings that would otherwise break sign-in or payments, or leave them insecure.
const { live: liveMode, errors, warnings } = validateEnv(process.env);
warnings.forEach(warning => console.warn(`[config] ${warning}`));
if (errors.length) throw new Error(`Invalid configuration:\n - ${errors.join('\n - ')}`);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY, liveMode));
app.set('query parser', 'simple'); // no nested objects from ?a[b]=c
const dbGate = createDbGate();

app.use(requestId);
app.use(helmet(helmetOptions));
app.use(cors(corsOptions(parseOrigins(process.env))));

// Job photos stored on local disk (when R2 is not configured). Images only, no listings, no traversal.
app.use('/uploads', uploadsGuard, express.static(UPLOAD_DIR, { index: false, dotfiles: 'deny', redirect: false, fallthrough: false, maxAge: '7d', immutable: true }));

// Health: one DB ping at most every 2 s, shared by all callers, so a flood of
// probes cannot turn into a flood of DB queries. Once a result exists, callers get
// it at once while a refresh runs in the background (a busy pool cannot stall /health).
let health = { at: 0, database: null, pending: null };
function databaseHealthy() {
  if (Date.now() - health.at >= 2000 && !health.pending) {
    health.pending = pingDb(2000).then(database => { health = { at: Date.now(), database, pending: null }; return database; });
  }
  return health.database === null ? health.pending : Promise.resolve(health.database);
}
app.get('/health', async (_, res) => {
  const database = await databaseHealthy();
  res.set('Cache-Control', 'no-store');
  res.status(database ? 200 : 503).json({
    ok: database,
    database,
    liveMode,
    sampleDataEnabled: !liveMode && process.env.SAMPLE_DATA_ENABLED === 'true',
    ...(liveMode ? {} : { paymentProvider: getPaymentProvider().id, paymentMode: getPaymentProvider().mode })
  });
});

app.use('/api', dbGate.middleware);
// Webhooks read the raw body to check the provider's HMAC, so they are mounted
// before express.json() and before the per-IP limiters (Caddy still caps body size).
app.use('/api', paymentWebhooks);
app.use('/api', apiLimiter, writeLimiter);
app.use(['/api/auth', '/api/staff/register'], authLimiter);
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb', parameterLimit: 50 }));

app.use('/api/auth', auth);
app.use('/api', booking);
app.use('/api', payments);
app.use('/api/staff', staff);
app.use('/api/admin', admin);
app.use(notFound);
app.use(errorHandler({ liveMode, onDbError: () => dbGate.markDown() }));

const port = Number(process.env.PORT) || 5000;
const server = app.listen(port, process.env.HOST || undefined, () => {
  console.log(`Clean Ova API listening on ${port} (${liveMode ? 'live' : 'development'} mode, pid ${process.pid})`);
  // Under PM2 cluster mode only the first worker runs the reconciler, so payments are not polled N times.
  const instance = process.env.NODE_APP_INSTANCE;
  if (instance === undefined || String(instance) === '0') startPaymentReconciler();
  if (process.send) process.send('ready'); // PM2 wait_ready
});

// Slow-client protection. Caddy fronts the API in production; these bound direct connections.
server.headersTimeout = 20_000; // whole header block within 20 s
server.requestTimeout = Number(process.env.REQUEST_TIMEOUT_MS) || 60_000; // whole request within 60 s
server.keepAliveTimeout = 15_000; // longer than Caddy's upstream keepalive (10 s, deploy/Caddyfile)
server.maxHeadersCount = 100;

let shuttingDown = false;
function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received: closing HTTP server and database pool`);
  const force = setTimeout(() => { console.error('Forced exit after 10 s shutdown timeout'); process.exit(exitCode || 1); }, 10_000);
  force.unref();
  server.close(async () => {
    try { await db.end(); } catch (error) { console.error('Error closing database pool:', error.message); }
    process.exit(exitCode);
  });
  server.closeIdleConnections?.();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', reason => console.error('Unhandled promise rejection:', reason));
process.on('uncaughtException', error => {
  console.error('Uncaught exception, shutting down:', error);
  shutdown('uncaughtException', 1);
});

export { app, server };
