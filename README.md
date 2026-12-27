# Clean Ova

Doorstep car wash for Bengaluru. Car owners book and pay for a wash in the app; a washer comes to
where the car is parked, starts the job with a code from the customer, and uploads before and after
photos. The owner runs dispatch, pricing, washers, coupons and payments from a web dashboard.

The repository holds four parts, all in [`clean-ova/`](clean-ova/):

| Folder | What it is | Built with | Runs on |
|---|---|---|---|
| [`backend`](clean-ova/backend/) | REST API, payments, photo storage | Node.js 22, Express 4, MySQL 8.4, Firebase Admin, Razorpay | KVM server (Docker) |
| [`customer-app`](clean-ova/customer-app/) | The Clean Ova mobile app, for **car owners and washers** | Expo SDK 57, React Native 0.86, Redux Toolkit, Firebase Auth | Android (Google Play), iOS later; built with EAS |
| [`admin-web`](clean-ova/admin-web/) | Owner dashboard | React 18, Vite 6, Redux Toolkit | Same KVM server, served by Caddy |
| [`deploy`](clean-ova/deploy/) | One-server production setup | Docker Compose, Caddy (automatic HTTPS), backup script | KVM server |

---

## How it works

```mermaid
flowchart LR
  subgraph Phone["Clean Ova app (one APK)"]
    O[Car owner side]
    W[Washer side]
  end
  D[Owner dashboard<br/>admin-web]
  subgraph Server["KVM server · Docker Compose"]
    C[Caddy<br/>HTTPS] --> A[API<br/>Express]
    A --> M[(MySQL 8.4)]
    A --> U[(Photos<br/>disk or R2)]
  end
  F[Firebase Auth<br/>+ Firestore]
  R[Razorpay<br/>Payment Links]

  O -- Google sign-in --> F
  W -- Google sign-in --> F
  O & W & D --> C
  A -- verify ID tokens,<br/>washer phone reservations --> F
  A -- create link, check status --> R
  R -- signed webhook --> C
```

### A booking, start to finish

1. **Car owner signs in with Google.** The app sends the Firebase ID token to the API, which checks it with Firebase Admin and returns its own session token.
2. **Address and car.** Pincode is checked against the service areas, the number plate is validated and normalised, and prices come from the database.
3. **Slot.** 30-minute arrival slots. The API checks washer capacity and that the same car has no overlapping booking.
4. **Bill and coupon.** The bill, including any coupon discount, is calculated on the server, never in the app.
5. **Payment.** The API creates a Razorpay Payment Link and holds the slot for 15 minutes. The booking is marked paid only after a **signed Razorpay webhook** or a server-side status check; nothing the phone says counts as proof of payment.
6. **Start code.** After payment the customer sees a 4-digit start code. Washers never receive it from the API.
7. **Dispatch.** The owner assigns an approved washer in the dashboard. A washer cannot be given two jobs in the same slot (the API answers `409` and the dashboard shows the warning in the dialog).
8. **The wash.** The washer opens the job, navigates with Google Maps, enters the customer's start code (wrong codes are counted and lock the job after repeated tries), takes 4 before and 4 after photos with the camera, and completes the job. The customer sees the job as completed and can share a PDF receipt.

### Who can do what

| Car owner | Washer | Owner (dashboard) |
|---|---|---|
| Google sign-in | Google sign-in, one-time registration | Google sign-in, only emails in `ADMIN_EMAILS` |
| Book: address, car, slot, coupon, pay | Waits for owner approval before any job | Approve, pause or merge washers |
| See bookings, start code, status | Jobs by tab: upcoming, in progress, completed | Assign and reassign washers |
| PDF receipt | Map and navigation to the car | Edit prices and service pincodes |
| Delete account in the app | Start code, before/after photos, complete | Coupons: create, bulk codes, CSV, redemptions |
| | Delete account in the app | Payments, reconciliation, refunds, CSV export |

The app opens on a choice of **Car owner** or **Washer partner**, and remembers it. Each side keeps its own
sign-in, so a washer's session is never sent with a car owner's request.

---

## Running it locally

**Needs:** Node.js 22, MySQL 8, and the Firebase CLI (only for the test emulators). For Android, Android
Studio with an emulator, or a phone with Expo Go.

```bash
# 1. API
cd clean-ova/backend
cp .env.example .env                 # fill in the database and Firebase Admin values
npm install
npm run migrate                      # creates tables, seed data and runs every migration; safe to re-run
npm run dev                          # http://localhost:5000, health check at /health

# 2. Owner dashboard
cd clean-ova/admin-web
cp .env.example .env                 # Firebase web config and VITE_API_URL
npm install && npm run dev           # http://localhost:5173

# 3. Mobile app
cd clean-ova/customer-app
cp .env.example .env                 # EXPO_PUBLIC_API_URL and Firebase config
npm install && npx expo start --go   # press "a" for the Android emulator
```

The seed data adds pincode `560067` (Kadugodi / Whitefield) and prices for hatchback, sedan and SUV.
The Android emulator reaches your computer at `10.0.2.2`, so the app's default API address is
`http://10.0.2.2:5000/api`.

**Google sign-in does not work in Expo Go.** For a quick test on the emulator without a Google account,
start Expo with `EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR=10.0.2.2:9099` and the Firebase Auth emulator running;
"Continue with Google" then signs in a test account. Real Google sign-in needs an installed build
(see [Mobile builds](#mobile-builds)).

---

## Tests

| Command | What it checks |
|---|---|
| `cd clean-ova/backend && npm test` | 120 API unit and security tests (no database needed) |
| `cd clean-ova/backend && npm run lint` | Syntax check of every backend file |
| `cd clean-ova/customer-app && npm test` | 33 tests for the car owner and washer stores and slot rules |
| `cd clean-ova/admin-web && npm test` | 7 dashboard store tests |
| `node clean-ova/backend/scripts/e2e-api.mjs` | 56 end-to-end checks against a running API: sign-in, pincode, prices, slots, coupon, payment and webhook signatures, double-booking `409`, washer approval, start code, photos, completion |
| `node clean-ova/backend/scripts/journey-loadtest.mjs --users 500` | 500 customers booking and paying at the same moment (passed locally) |

The end-to-end and load tests need the Firebase Auth and Firestore emulators and a throwaway database
named `clean_ova_loadtest`; they refuse to run against anything else. Exact commands are in
[LAUNCH.md § 10](clean-ova/LAUNCH.md).

---

## Deployment

Everything runs on **one Ubuntu 24.04 KVM server** (4 GB RAM minimum, 8 GB recommended) with Docker Compose:
MySQL, the API, and Caddy, which serves the dashboard and gets HTTPS certificates automatically. A nightly
job backs up the database and the photos.

```bash
# on the server, as root
curl -fsSL https://raw.githubusercontent.com/Rama542/car-wash-app/main/clean-ova/deploy/server-setup.sh | bash
                                     # Docker, firewall (22/80/443), swap, code in /opt/cleanova,
                                     # deploy/.env from the example, nightly backups
nano /opt/cleanova/clean-ova/deploy/.env    # domains, passwords, Firebase, Razorpay
cd /opt/cleanova/clean-ova/deploy && docker compose up -d --build
curl https://API_DOMAIN/health       # {"ok":true,"database":true,...}
```

The API runs the database migrations on every start. To update later:
`cd /opt/cleanova && git pull && cd clean-ova/deploy && docker compose up -d --build`.

Point two DNS `A` records (`api` and `admin`) at the server before starting. Without a domain, a free
`api.<ip-with-dashes>.sslip.io` address works for testing.

**Razorpay webhook:** `https://API_DOMAIN/api/payments/webhooks/razorpay`, with the secret from
`RAZORPAY_WEBHOOK_SECRET` and the events `payment_link.paid`, `payment_link.expired` and
`payment_link.cancelled`.

Every key, where to get it and where it goes: [LAUNCH.md § 2–4](clean-ova/LAUNCH.md).

---

## Mobile builds

Builds run in the Expo cloud (EAS), so no local Android SDK build is needed.

| Profile | Output | Use |
|---|---|---|
| `preview` | `.apk` | Install directly on a phone for testing |
| `production` | `.aab` | Upload to Google Play; `versionCode` goes up automatically |

```bash
cd clean-ova/customer-app
npx eas build -p android --profile preview      # or: npm run build:android for production
npx eas update --channel preview                 # send a JavaScript fix to installed test builds
```

Store builds read their settings from EAS environment variables, not from `.env`:
`EXPO_PUBLIC_API_URL` (must be the `https://` API address), the six `EXPO_PUBLIC_FIREBASE_*` values,
`EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_POLICIES_URL`, and optionally `GOOGLE_MAPS_ANDROID_API_KEY`
for the washer map. Google sign-in in an installed build also needs the build's SHA-1 fingerprint
(`npx eas credentials`) registered in Firebase for `com.clean.ova.customer`.

---

## Security

- **Sign-in:** Firebase ID tokens are verified on the server; the API issues its own signed session per role (8 hours for the owner, 7 days for washers, 15 days for car owners). The dashboard only accepts Google accounts listed in `ADMIN_EMAILS`.
- **Payments:** amounts and discounts are computed on the server; a booking is paid only after a timing-safe HMAC-checked webhook or a direct status check with Razorpay. Repeated taps on Pay return the same payment.
- **Bookings:** row locks stop two washers, or two bookings of the same car, landing in one slot.
- **Start code:** never sent to washers; compared in constant time; repeated wrong tries lock the job.
- **Photos:** checked by their real file bytes, size- and count-limited, stored as links (R2 or server disk), never as data in the database.
- **Abuse limits:** per-IP and per-user rate limits, request size limits, strict CORS, Helmet headers, a database queue limit that answers `503` instead of hanging.
- **Privacy:** in-app account deletion; payment and tax records are kept without personal details.

Full threat model and production checklist: [SECURITY.md](clean-ova/SECURITY.md). Never commit `.env`
files, Firebase service-account values or payment keys; all of them are git-ignored.

---

## Repository layout

```
clean-ova/
├── backend/
│   ├── src/            routes, controllers, payments (Razorpay, sandbox), middleware, services
│   ├── database/       schema.sql, seed.sql, numbered migrations
│   ├── scripts/        migrate, e2e-api, journey-loadtest, delete-account
│   └── test/           unit and security tests
├── customer-app/
│   ├── App.js          car owner screens and the Car owner / Washer partner switch
│   ├── src/partner/    washer screens, store and API client
│   ├── src/store/      car owner Redux store (RTK Query)
│   └── src/services/   API client, Firebase, Google sign-in, session storage
├── admin-web/
│   ├── src/main.jsx    dashboard screens
│   └── public/         delete-account.html (account deletion page for Google Play)
├── deploy/             docker-compose.yml, Caddyfile, server-setup.sh, backup.sh, .env.example
├── LAUNCH.md           keys, deployment, store release, scaling, timeline
├── SECURITY.md         threat model and launch checklist
└── MAPS_SETUP.md       Google Maps keys for the washer map
```

## Documentation

| Read | For |
|---|---|
| [LAUNCH.md](clean-ova/LAUNCH.md) | Every key, server deployment, Razorpay, Firebase, Play Store release, scaling to 10,000+ users |
| [SECURITY.md](clean-ova/SECURITY.md) | What the server enforces, rate limits, production checklist |
| [MAPS_SETUP.md](clean-ova/MAPS_SETUP.md) | Getting and restricting the Google Maps key |
| [clean-ova/README.md](clean-ova/README.md) | Detailed notes on booking rules, washer duplicates and coupons |
