# Clean Ova API: security and production setup

## Reporting a problem
Email the owner (see `ADMIN_EMAILS`) with steps to reproduce. Do not open a public issue.

## Production layout
Internet -> Nginx (TLS, per-IP limits, body/time limits) -> PM2 cluster (2 workers on 127.0.0.1:5000) -> MySQL 8.
Photos go to Cloudflare R2. Razorpay calls `POST /api/payments/webhooks/razorpay`.

Files:
- `deploy/nginx.conf`: TLS, HTTP->HTTPS, `limit_req`/`limit_conn`, body sizes, proxy timeouts, security headers, gzip.
- `backend/ecosystem.config.cjs`: PM2 cluster mode (`pm2 start ecosystem.config.cjs --env production`).
- `backend/database/011_indexes.sql`: idempotent indexes for hot queries.
- `backend/scripts/loadtest.mjs`: built-in load test (`node scripts/loadtest.mjs http://127.0.0.1:5064 /health 500 15`). On Git Bash, set `MSYS_NO_PATHCONV=1` first or `/health` is rewritten into a Windows path.

## What the server enforces (backend/src/server.js)
- Boot-time config check (`validateEnv`). In live mode (`LIVE_MODE=true` or `NODE_ENV=production`) the server refuses to start with:
  - a weak `JWT_SECRET` (under 32 characters, a placeholder, or low entropy),
  - no `DB_PASSWORD`,
  - `CORS_ORIGINS` containing `*`,
  - Razorpay without `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET`,
  - the sandbox payment provider,
  - `RATE_LIMIT_DISABLED=true`.
- `trust proxy` = number of hops (`TRUST_PROXY`, default 1 in live mode). `true` is refused because any client could then set its own IP. Nginx overwrites `X-Forwarded-For` with `$remote_addr`.
- Helmet with API settings: CSP `default-src 'none'`, no framing, `nosniff`, no referrer, HSTS. `x-powered-by` is off.
- CORS: exact allow-list from `CORS_ORIGINS` (falls back to `CLIENT_ORIGINS`), no credentials. Mobile apps send no Origin header and are unaffected.
- Body limits: JSON 100 kB, urlencoded 20 kB with at most 50 fields, photo uploads 8 x 8 MB (multer). The webhook route keeps its raw body for HMAC checks.
- Rate limits (`src/middleware/rateLimit.js`, per 15 minutes): all of `/api` 900 per signed-in account and 1200 per IP otherwise. Writes are capped at 300 per account and 600 per IP. Failed sign-ins are capped at 40 per IP, and successful ones don't count. A request is keyed by account only when its JWT verifies, so a forged token can't create a fresh bucket. IPv6 addresses are grouped by /64.
- Timeouts: headers 20 s, whole request 60 s, keep-alive 15 s (longer than Nginx's upstream 10 s). Razorpay SDK calls time out after 15 s, R2 after 30 s, FCM after 10 s.
- Database: pool of 20 per process, at most 500 requests waiting, 5 s connect timeout, TCP keep-alive, and MySQL `max_execution_time` 15 s for SELECTs. If the database is unreachable, requests fail at once with 503 and `Retry-After`, and for 3 s afterwards they get 503 without trying the database.
- Errors: JSON only, never stack traces. In live mode, 5xx responses only say "Unexpected server error" plus a request id that matches the server log line.
- `/health`: DB ping cached for 2 s. In live mode it doesn't report the payment provider.
- `/uploads`: only `GET`/`HEAD` of `*.jpg|jpeg|png|webp|heic|heif`. No directory listing, dotfiles, `..` or encoded traversal. Responses carry `nosniff` and a sandbox CSP.
- Graceful shutdown on SIGTERM/SIGINT: stops accepting connections, finishes in-flight requests, closes the DB pool, and force-exits after 10 s. Unhandled rejections are logged. An uncaught exception is logged and the process restarts through PM2.

## PM2 cluster and rate limits
The rate-limit stores are in memory, so each worker counts on its own. `ecosystem.config.cjs` sets `RATE_LIMIT_INSTANCES` to the worker count, and each worker divides its limits by it. Because requests are spread roughly evenly, the total stays close to the configured number. Nginx `limit_req` gives an exact per-IP ceiling shared by all workers. For exact cross-worker limits, move the stores to Redis (`rate-limit-redis`).
Only worker 0 runs the payment reconciler.
`DB_POOL_LIMIT x instances` (default 40) must stay below MySQL `max_connections` (default 151).

## Launch checklist
1. `.env`: `LIVE_MODE=true`, `NODE_ENV=production`, a strong `JWT_SECRET` (`openssl rand -hex 48`), `CORS_ORIGINS=https://admin.your-domain`, Razorpay keys and webhook secret, `PUBLIC_API_BASE_URL`, R2 settings. Run `chmod 600 .env`.
2. MySQL: an app user with privileges only on `clean_ova_db`. MySQL listens on 127.0.0.1 or a private network. Run the migrations, then `011_indexes.sql`.
3. Firewall: allow only 22, 80 and 443. Port 5000 binds to 127.0.0.1 (`HOST` in the PM2 production env).
4. Certbot for TLS, then `nginx -t`, then reload.
5. `pm2 start ecosystem.config.cjs --env production && pm2 save && pm2 startup`. Add `pm2 install pm2-logrotate`.
6. In the Razorpay dashboard, set the webhook URL and secret. Send a test event and check the logs.
7. Back up the database every day (`mysqldump` or managed snapshots) and test a restore.
