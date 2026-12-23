# Clean Ova API: security and production setup

## Reporting a problem
Email the owner (see `ADMIN_EMAILS`) with steps to reproduce. Do not open a public issue.

## Production layout
Internet -> Caddy (automatic HTTPS, body limit, security headers) -> API container (Node, port 5000, not published) -> MySQL 8.4 container (not published).
All three run on one KVM server from `deploy/docker-compose.yml`. Photos stay in the `uploads` volume, or Cloudflare R2 when configured. Razorpay calls `POST /api/payments/webhooks/razorpay`.

Files:
- `deploy/docker-compose.yml`, `deploy/Caddyfile`: the stack, HTTPS and the owner dashboard.
- `deploy/server-setup.sh`: Docker, firewall (22/80/443 only), swap, code checkout, daily backup cron.
- `deploy/backup.sh`: nightly `mysqldump`, kept 14 days, with the restore command in its header.
- `backend/database/011_indexes.sql`: idempotent indexes for hot queries.
- `backend/scripts/loadtest.mjs` (single endpoint) and `backend/scripts/journey-loadtest.mjs` (full customer journeys). On Git Bash, set `MSYS_NO_PATHCONV=1` first or `/health` is rewritten into a Windows path.

## What the server enforces (backend/src/server.js)
- Boot-time config check (`validateEnv`). In live mode (`LIVE_MODE=true` or `NODE_ENV=production`) the server refuses to start with:
  - a weak `JWT_SECRET` (under 32 characters, a placeholder, or low entropy),
  - no `DB_PASSWORD`,
  - `CORS_ORIGINS` containing `*`,
  - Razorpay without `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET`,
  - the sandbox payment provider,
  - `RATE_LIMIT_DISABLED=true`.
- `trust proxy` = number of hops (`TRUST_PROXY`, default 1 in live mode). `true` is refused because any client could then set its own IP. Caddy replaces any client-sent `X-Forwarded-For` with the real client address.
- Helmet with API settings: CSP `default-src 'none'`, no framing, `nosniff`, no referrer, HSTS. `x-powered-by` is off.
- CORS: exact allow-list from `CORS_ORIGINS` (falls back to `CLIENT_ORIGINS`), no credentials. Mobile apps send no Origin header and are unaffected.
- Body limits: JSON 100 kB, urlencoded 20 kB with at most 50 fields, photo uploads 8 x 8 MB (multer). The webhook route keeps its raw body for HMAC checks.
- Rate limits (`src/middleware/rateLimit.js`, per 15 minutes): all of `/api` 900 per signed-in account and 1200 per IP otherwise. Writes are capped at 300 per account and 600 per IP. Failed sign-ins are capped at 40 per IP, and successful ones don't count. A request is keyed by account only when its JWT verifies, so a forged token can't create a fresh bucket. IPv6 addresses are grouped by /64.
- Timeouts: headers 20 s, whole request 60 s, keep-alive 15 s (longer than Caddy's upstream 10 s). Razorpay SDK calls time out after 15 s, R2 after 30 s, FCM after 10 s.
- Database: pool of 20 per process, at most 500 requests waiting, 5 s connect timeout, TCP keep-alive, and MySQL `max_execution_time` 15 s for SELECTs. If the database is unreachable, requests fail at once with 503 and `Retry-After`, and for 3 s afterwards they get 503 without trying the database.
- Errors: JSON only, never stack traces. In live mode, 5xx responses only say "Unexpected server error" plus a request id that matches the server log line.
- `/health`: DB ping cached for 2 s. In live mode it doesn't report the payment provider.
- `/uploads`: only `GET`/`HEAD` of `*.jpg|jpeg|png|webp|heic|heif`. No directory listing, dotfiles, `..` or encoded traversal. Responses carry `nosniff` and a sandbox CSP.
- Graceful shutdown on SIGTERM/SIGINT: stops accepting connections, finishes in-flight requests, closes the DB pool, and force-exits after 10 s. Unhandled rejections are logged. An uncaught exception is logged and Docker restarts the container (`restart: unless-stopped`).

## Rate limits with more than one process
The rate-limit stores are in memory. The default setup runs one API process, so limits are exact. If you later run several (PM2 cluster or several containers), set `RATE_LIMIT_INSTANCES` to the count so each process divides its limits, or move the stores to Redis (`rate-limit-redis`) for exact shared limits. Only the process with `NODE_APP_INSTANCE` unset or `0` runs the payment reconciler.
`DB_POOL_LIMIT x processes` (default 40) must stay below MySQL `max_connections` (200 in `docker-compose.yml`).

## Launch checklist
1. `deploy/.env` filled in (see `deploy/.env.example`): strong `JWT_SECRET` (`openssl rand -hex 48`), long random database passwords, Firebase Admin values, `ADMIN_EMAILS`, Razorpay keys and webhook secret. `server-setup.sh` sets it to `chmod 600`.
2. DNS A records for `API_DOMAIN` and `ADMIN_DOMAIN` point at the server before the first `docker compose up`, so Caddy can get certificates.
3. Firewall allows only 22, 80 and 443 (`server-setup.sh` does this). MySQL and the API publish no ports.
4. Use SSH keys and turn off password login for SSH (`PasswordAuthentication no` in `/etc/ssh/sshd_config`).
5. In the Razorpay dashboard, set the webhook URL and secret. Send a test event and check `docker compose logs api`.
6. Check that the nightly backup runs (`ls /opt/cleanova-backups`), copy backups off the server now and then, and test a restore once.
