# Clean Ova launch guide (target: 1 January 2027)

This file covers every key, every account, where each key goes, how to deploy, how to release to
Google Play and the App Store, and how to grow from 500 to 10,000+ users.

Rule for all keys: **never paste a secret into chat, a commit, or an app.** Server secrets go only
into `deploy/.env` on the server (or `backend/.env` on your own computer). App values that start with
`EXPO_PUBLIC_` or `VITE_` are public by design: they end up inside the app.

---

## 1. Where the app runs

| Part | Runs on | Config file | Cost (approx.) |
|---|---|---|---|
| API, MySQL, owner dashboard, HTTPS | One KVM server (Ubuntu 24.04, Docker) | `deploy/docker-compose.yml`, `deploy/Caddyfile`, `deploy/.env` | KVM 2 (2 vCPU, 8 GB) about ₹500–900/month; 4 GB is the minimum |
| Domain | Any registrar, DNS at the registrar or Cloudflare | – | about ₹800/year |
| Car photos | The server's disk (`uploads` volume); Cloudflare R2 optional | – | Free |
| The Clean Ova app (car owners and washers) | Google Play, App Store, built by EAS | `customer-app/eas.json` | Play $25 once, Apple $99/year |
| Sign-in (Google, for car owners and washers) | Firebase project `car-wash-2401f` | – | Free (Blaze plan needed for Firestore usage beyond free tier) |
| Payments | Razorpay Payment Links | – | about 2% per payment |

Pick a server in India (Mumbai) if the provider offers it. The database runs on the same server,
so back it up (section 3 sets up a nightly backup) and copy backups off the server now and then.

---

## 2. Every key: where to get it and where to put it

### 2a. Server secrets (`deploy/.env` on the server)

`deploy/.env.example` lists every value with a comment. `docker-compose.yml` already fixes the rest
(production mode, database host, pool size 40, proxy settings). Fill in:

| Variable | Where to get it |
|---|---|
| `API_DOMAIN`, `ADMIN_DOMAIN` | Your domains, e.g. `api.cleanova.in` and `admin.cleanova.in` |
| `MYSQL_ROOT_PASSWORD`, `DB_PASSWORD` | Make up two long random passwords: `openssl rand -hex 24` on the server. The database is created on first start. |
| `JWT_SECRET` | `openssl rand -hex 48`. If you change it later, everyone is signed out. |
| `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Firebase console → Project settings → Service accounts → **Generate new private key**. This downloads a JSON file. Copy `client_email` and `private_key` from it. Paste the private key in double quotes, `\n` included. Then delete the JSON file. |
| `ADMIN_EMAILS` | Google account email(s) allowed into the owner dashboard, comma-separated. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay dashboard → Account & Settings → API Keys. **Use Test Mode first**: the key starts `rzp_test_`. Switch to the `rzp_live_` key once Razorpay activates your account. |
| `RAZORPAY_WEBHOOK_SECRET` | You make this up: `openssl rand -hex 32` (section 4). |
| `PAYMENTS_ENABLED` | `false` until the three Razorpay values are in, then `true`. While `false`, customers can do everything up to the pay step and see "Online payment is not switched on yet". |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID` | Firebase console → Project settings → Your apps → Web app → config. These are public, built into the dashboard page. |
| `CLOUDFLARE_ACCOUNT_ID`, `R2_*` (optional) | Only if you want photos in Cloudflare R2 instead of the server's disk. |

After any change: `cd /opt/cleanova/clean-ova/deploy && docker compose up -d --build`.
The API refuses to start in production if a required secret is missing or weak;
`docker compose logs api` names the missing variable.

### 2b. Owner dashboard

Built and served by the same server at `https://ADMIN_DOMAIN` (the `web` service). Add that domain
in Firebase → Authentication → Settings → **Authorized domains**, or Google sign-in on the
dashboard is refused. (`vercel.json` still works if you prefer Vercel; then add the Vercel address
to `CORS_ORIGINS`.)

### 2c. Mobile apps (EAS environment variables)

The values in `customer-app/.env` are used only on your computer. Store builds read them from
EAS. Run these once, inside `customer-app`:

```
eas env:create --environment production --name EXPO_PUBLIC_API_URL --value https://api.cleanova.in/api --visibility plaintext
eas env:create --environment production --name EXPO_PUBLIC_POLICIES_URL --value https://cleanova.in/policies --visibility plaintext
eas env:create --environment production --name EXPO_PUBLIC_FIREBASE_API_KEY --value <from Firebase web config> --visibility plaintext
# same for EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN, _PROJECT_ID, _STORAGE_BUCKET, _APP_ID, _MESSAGING_SENDER_ID
eas env:create --environment production --name EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID --value <...apps.googleusercontent.com> --visibility plaintext
# washer job map:
eas env:create --environment production --name GOOGLE_MAPS_ANDROID_API_KEY --value <key> --visibility sensitive
```

The Maps Android key must be restricted to "Android apps", with package `com.clean.ova.customer`
and your SHA-1 fingerprint (step 5).

`EXPO_PUBLIC_API_URL` **must** be the `https://` address. A plain `http://` LAN address does not
work in a store build.

---

## 3. Deploy on the KVM server

1. **Buy the server**: Ubuntu 24.04, at least 4 GB RAM (8 GB recommended). Add your SSH key while
   ordering if the provider offers it. Note the server's IP address.
2. **DNS**: at your domain's DNS, add two **A records** pointing at the server IP: `api` and `admin`
   (giving `api.cleanova.in`, `admin.cleanova.in`). If you use Cloudflare, set them to "DNS only"
   (grey cloud) so Caddy can get the certificates.
3. **Set up the server** (log in as root with `ssh root@SERVER_IP`):
   ```
   curl -fsSL https://raw.githubusercontent.com/Rama542/car-wash-app/main/clean-ova/deploy/server-setup.sh | bash
   ```
   This installs Docker, opens only ports 22/80/443, adds swap, puts the code in `/opt/cleanova`,
   creates `deploy/.env` from the example, and schedules a nightly database backup.
4. **Fill in the secrets**: `nano /opt/cleanova/clean-ova/deploy/.env` (section 2a).
5. **Start everything**:
   ```
   cd /opt/cleanova/clean-ova/deploy
   docker compose up -d --build
   docker compose logs -f api        # wait for "Clean Ova API listening", then Ctrl+C
   ```
   On each start the API runs the database migrations first (safe every time).
6. **Check**: `https://api.cleanova.in/health` shows `"database":true` and `"liveMode":true`, and
   `https://admin.cleanova.in` shows the dashboard sign-in.
7. **Add your service pincodes** in the dashboard → Areas. Only `560067` exists at first.

Updating later: `cd /opt/cleanova && git pull && cd clean-ova/deploy && docker compose up -d --build`.

Useful commands: `docker compose ps`, `docker compose logs --tail 100 api`, `docker compose restart api`,
`./backup.sh` (backup now). The restore command is at the top of `deploy/backup.sh`.

## 4. Razorpay (test now, live later)

1. Sign up at razorpay.com. Test Mode works at once, without KYC.
2. Test Mode → API Keys → Generate. Put the `rzp_test_...` key and secret into `deploy/.env` (section 2a), set `PAYMENTS_ENABLED=true`, and run `docker compose up -d --build`.
3. Webhooks → Add: URL `https://api.cleanova.in/api/payments/webhooks/razorpay`, with a secret you
   generate (for example `openssl rand -hex 32`). Events: `payment_link.paid`,
   `payment_link.expired`, `payment_link.cancelled`. Put the same secret in `RAZORPAY_WEBHOOK_SECRET`.
4. Test payment: on the Razorpay page pick UPI and use `success@razorpay`, or the test card
   `4111 1111 1111 1111` with any future date and any CVV.
5. For live mode, submit KYC: PAN, bank account, and the website with the policy page.
   Activation takes 2–5 working days. Then generate **Live** keys and a **Live** webhook (they are
   separate from the test ones), replace the three values in `deploy/.env`, and run `docker compose up -d --build`.

## 5. Firebase settings (must be done before store builds)

- Set a budget alert at ₹1,000 (Blaze plan, for Firestore beyond the free tier).
- Authentication → Sign-in method: enable **Google**. Phone sign-in is no longer used; you can turn it off.
- Play reviewers sign in with their own Google account. To let them see the washer side, register
  a washer with a Google test account you own and approve it in the dashboard; give that account in
  Play Console → App access.
- **Firestore Database → Create database** (Mumbai `asia-south1`, production mode). Washer
  registration needs it. Then run `firebase deploy --only firestore:rules` from the repo root. The
  rules in `firestore.rules` block all direct app access, because only the API uses Firestore.
- Project settings → your Android app `com.clean.ova.customer` → add the
  SHA-1 and SHA-256 from `eas credentials`. After the first Play upload, also add the ones from
  Play Console → **App integrity → App signing**. Without them, Google sign-in fails with DEVELOPER_ERROR in store builds.

## 6. Owner dashboard

Served by the KVM server at `https://ADMIN_DOMAIN` (section 3), rebuilt on every
`docker compose up -d --build`. Sign in with a Google account listed in `ADMIN_EMAILS`.

## 7. Store builds and release

```
npm i -g eas-cli
eas login
cd clean-ova/customer-app && eas build --platform android --profile production
```

**Google Play** ($25 once). Create one app, "Clean Ova" (car owners and washers).
- Upload the `.aab` to **Internal testing** first, and install it on your phone from the Play link.
- Fill in Store listing, Privacy policy URL, App access (test number from section 5), Ads: No,
  Content rating, Target audience 18+, Data safety (phone number, name, approximate and precise
  location, washer photos (camera), payment info handled by Razorpay), and the Account deletion URL:
  `https://admin.cleanova.in/delete-account.html` (served with the dashboard).
- New **personal** accounts must run a closed test with 12+ testers for 14 days before Production.
  To launch on 1 January, start that test by **17 December**, or use an Organisation account
  (D-U-N-S number), which skips it.

**Apple App Store** ($99/year; no Mac needed, EAS builds in the cloud).
```
eas build --platform ios --profile production
eas submit --platform ios
```
- Apple Developer Program enrolment takes 1–2 days (an Organisation needs D-U-N-S).
- In App Store Connect: privacy nutrition labels, demo account (the test phone number), and
  in-app account deletion (already built: the "Delete account" link for car owners and for washers).
- The customer app signs in **only with Google**, so Apple requires **Sign in with Apple** as well
  (App Store guideline 4.8). Add it before the iOS submission; Android is not affected.
- Add the iOS app in Firebase (bundle id from `app.json`) for phone sign-in on iPhone.

## 8. Before you press "release": checklist

- [ ] `/health` on the live API shows `database: true` and `liveMode: true`
- [ ] A real booking paid with Razorpay **test** mode shows as Paid in the dashboard
- [ ] The washer enters the start code, uploads photos, and completes the job
- [ ] Policy page is live (contact, pricing, terms, privacy, refunds, service delivery)
- [ ] Account deletion works: delete a test account in each app, then sign in again with the same number (it starts a fresh account)
- [ ] `admin-web/public/delete-account.html` shows your real support email (it says `support@cleanova.in` now)
- [ ] Switch Razorpay to live keys, then do one real ₹1 test and refund it
- [ ] Nightly backup runs (`ls /opt/cleanova-backups`) and one restore was tested

## 9. Account deletion (how it works)

- **In the apps:** a "Delete account" link (customer: first screen after sign-in; partner: jobs screen) asks for confirmation, then calls `DELETE /api/auth/account`.
- **What is removed:** name, phone, email, Firebase sign-in, push token, addresses, map points, car model and plate, start codes, job photos (from R2 or disk), the payer details inside Razorpay callbacks, and for washers the phone claim, location and Firestore records.
- **What is kept, with no personal details:** booking codes, dates, services, amounts and payment references, which tax law requires.
- **When it's refused:** while a paid wash is still due, or a payment is in progress. Washers are refused while jobs are assigned to them. The app shows the reason.
- **Signing up again:** the same phone number can sign up again afterwards as a new account.
- **Requests by email** (`delete-account.html`): after checking the number belongs to the person (call or SMS them), run it on the server:
  `cd /opt/cleanova/clean-ova/deploy && docker compose exec api npm run delete-account -- --phone +919876543210` (add `--partner` for a washer).
- **Database:** the deletion needs migration `012_account_deletion.sql`, which runs by itself on deploy.

## 9b. Capacity and scaling

Measured on this PC (one API process, local MySQL, every customer doing the full booking at the
same moment: sign in → price → slot → pay → webhook → history):

| Users at once | Result |
|---|---|
| 100 | all succeeded |
| 500 (pool 20) | 497/500; extra requests were turned away with "busy, retry" (503), and no data was corrupted |
| **500 (pool 40, the server setting)** | **500/500, 0 failed requests, 0 double bookings** |
| 1000 | the server sheds load safely (about 40% get "busy, retry"); data stays correct |

"500 at the same moment" equals many thousands of daily users, because real users are spread over
the day.

Growth path:
1. **Up to ~2,000 daily users:** one KVM server with 4–8 GB RAM running everything. This is the launch setup.
2. **~10,000 daily users:** move to a 16 GB server (or move MySQL to its own server or a managed
   database and set `MYSQL_BUFFER_POOL` higher), and run 2–3 API processes with
   `RATE_LIMIT_INSTANCES` set to that count. Keep `processes × DB_POOL_LIMIT` below MySQL's
   `max_connections` (200).
3. **Beyond that:** add a MySQL read replica for the dashboard reports, plus Redis for shared rate
   limits. The code needs no change for steps 1–2.

## 10. Testing locally

```
cd clean-ova/backend && npm test             # 119 API tests
cd clean-ova/customer-app && npm test        # car owner + washer store tests, schedule tests
cd clean-ova/admin-web && npm test
```

Full journey and load test (needs the Firebase emulators and a throwaway database):
```
cd clean-ova/backend
DB_NAME=clean_ova_loadtest npm run migrate
# terminal 1: firebase emulators:start --only auth,firestore --project demo-cleanova
# terminal 2: the API with test settings
DB_NAME=clean_ova_loadtest FIREBASE_PROJECT_ID=demo-cleanova FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 BANK_WEBHOOK_SECRET=loadtest-webhook-secret-0123456789 \
UPI_MERCHANT_VPA=cleanova@sandbox DB_POOL_LIMIT=40 node src/server.js
# terminal 3:
DB_NAME=clean_ova_loadtest FIREBASE_PROJECT_ID=demo-cleanova BANK_WEBHOOK_SECRET=loadtest-webhook-secret-0123456789 \
node scripts/journey-loadtest.mjs --users 500 --washers 60 --api http://127.0.0.1:5000/api
```
The script refuses to run against anything except localhost and the `clean_ova_loadtest` database.

End-to-end API test (56 checks: Google sign-in, pincode, prices, slots, coupon, payment and
webhook signatures, double-booking 409, washer approval, start code, photos, completion). Same
emulators and test API as above, then:
```
DB_NAME=clean_ova_loadtest BANK_WEBHOOK_SECRET=<same as the API> node scripts/e2e-api.mjs --api http://127.0.0.1:5055/api
```

Security regression test (48 checks: other users' bookings and payments, admin lock, forged and
`alg:none` tokens, SQL injection payloads, bad input, non-image uploads, webhook signatures,
start-code lockout, error hiding, CORS, sign-in rate limit). Run it last: it uses up the sign-in
rate limit on the test API for 15 minutes.
```
DB_NAME=clean_ova_loadtest BANK_WEBHOOK_SECRET=<same as the API> node scripts/security-e2e.mjs --api http://127.0.0.1:5055/api
```

On the Android emulator, without a real Google account: add `EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR=10.0.2.2:9099`
and `EXPO_PUBLIC_API_URL=http://10.0.2.2:5000/api` when starting Expo. "Continue with Google"
then signs in a test account on the Auth emulator. This switch is ignored in store builds.

## 11. Timeline (from 24 December)

| By | Do |
|---|---|
| 25 Dec | Buy the KVM server and domain; deploy (section 3). Razorpay signup, test keys in `deploy/.env`. Firebase: Blaze, Firestore, test number, dashboard domain authorised. |
| 26 Dec | Policy page live. Point the app at `https://API_DOMAIN/api` (EAS env), build, test a full booking with `success@razorpay`. Upload to Play **Internal testing**; start the **Closed test** with 12 testers. |
| 27–31 Dec | Testers use the app; fix what they find (customer-app fixes reach phones by EAS Update). Razorpay KYC. |
| When Razorpay activates | Live keys and live webhook in `deploy/.env`; ₹1 real payment + refund. |
| Play Production | A **personal** Play account needs the closed test to run 14 days with 12 testers before Production can be requested: started 26 Dec, the earliest is about **9 January**. An **organisation** account skips this and can go to Production as soon as Google's review passes (a few days). |
