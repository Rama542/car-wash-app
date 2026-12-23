# Clean Ova

Production-oriented, on-demand car-wash monorepo:

- `backend` - Express, MySQL, Firebase Admin, Cloudflare R2 (or local disk) photo storage, and server-verified payments: Razorpay Payment Links in production (`PAYMENT_PROVIDER=razorpay`), a signed-webhook sandbox for local testing.
- `customer-app` - Expo React Native customer booking app with Google sign-in (Firebase), Razorpay checkout, verification states, PDF receipt sharing and in-app account deletion.
- `staff-app` - Expo React Native washer jobs, Firebase phone registration/sign-in, pending approval, map and navigation, start OTP, photo capture, and location updates.
- `admin-web` - React/Vite dashboard for dispatch, car-detail review, washer approval, duplicate reservation/merge, pricing, service areas (pincodes), verified payments, refunds, transactions, and coupons.
- `deploy` - one-server production setup: Docker Compose (MySQL, API, Caddy with automatic HTTPS), first-time server script and daily database backups.

Both apps require valid car model and formatted number plate details before checkout. Legacy bookings with missing or fake details appear under Bookings → Check car details. A vehicle cannot hold two overlapping active bookings: normalized registration plates are the vehicle identity, a plate already booked by another customer is rejected, intervals are derived from the 30-minute arrival slot, and a per-vehicle database lock makes reservation and payment confirmation concurrency-safe.
 Duplicate washers are prevented by a Firestore phone reservation transaction; owners can reserve existing numbers and merge accounts without losing completed booking history, and open jobs block a merge. The 4-digit Start OTP is only shown to the customer after verified payment, is never returned by the washer job API, and a job starts only after exact server-side verification with attempt lockout.

## Start locally

1. Copy `backend/.env.example` to `backend/.env`; add the Firebase Admin and database values.
2. Create an empty MySQL database, then run `npm run migrate` in `backend`. It applies `schema.sql`, `seed.sql` and every numbered migration once, and is safe to re-run.
3. Run `npm run dev` in `backend`. `npm test` runs the tests.
4. In separate terminals, run `npx expo start` in `customer-app` and `staff-app`, and `npm run dev` in `admin-web`.

## Testing on a phone

Customer Google sign-in needs an installed build (EAS `preview` profile builds an APK); Expo Go cannot show Google's account picker. The partner app signs in with phone OTP and also works in Expo Go. Add Firebase test numbers under Authentication → Sign-in method → Phone → *Phone numbers for testing* to avoid SMS costs. Store and APK builds need an `https://` API address.

## Coupons

Owners manage coupons in the dashboard (**Coupons**): create and edit, generate random codes, bulk-create single-use codes with CSV download, enable/disable, expire now, view redemptions, and delete unused codes. Customers enter a code on the **bill** screen before paying; every discount is calculated and enforced on the server, including usage limits under concurrent checkouts.

## Security and scale

See [SECURITY.md](SECURITY.md) for the threat model, rate limits and production checklist, and [deploy/](deploy/) for the server setup. `backend/scripts/journey-loadtest.mjs` replays full customer journeys (500 at once passed locally).

## Play Store upload

1. Set production `EXPO_PUBLIC_API_URL` and all `EXPO_PUBLIC_FIREBASE_*` values in each app; register the Android package and SHA-1/SHA-256 in Firebase.
2. Run `npm run build:android` in `customer-app` and `staff-app`. The `production` EAS profile produces signed `.aab` app bundles and auto-increments `versionCode`.
3. Upload the generated `.aab` files to Google Play Console. Use `npm run export:android` only for local testing.

See [LAUNCH.md](LAUNCH.md) for every key, deployment and store release, and [MAPS_SETUP.md](MAPS_SETUP.md) for Google Maps keys. Never commit `.env`, Firebase service-account values, bank credentials, or production secrets.
