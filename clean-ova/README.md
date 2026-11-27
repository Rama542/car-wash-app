# Clean Ova

Production-oriented, on-demand car-wash monorepo:

- `backend` - Express, MySQL, Firebase Admin, Cloudflare R2, and a secure Direct UPI payment foundation. Razorpay remains an opt-in legacy fallback only.
- `customer-app` - Expo React Native customer booking app with Firebase phone sign-in, UPI intent/QR checkout, verification states, and PDF receipt sharing.
- `staff-app` - Expo React Native washer jobs, Firebase phone registration/sign-in, pending approval, navigation, start OTP, photo capture, and location updates.
- `admin-web` - React/Vite dashboard for dispatch, car-detail review, washer approval, duplicate reservation/merge, pricing, verified payments, refunds, transactions, and coupons.

Both apps require valid car model and formatted number plate details before checkout. Legacy bookings with missing or fake details appear under Bookings → Check car details. A vehicle cannot hold two overlapping active bookings: normalized registration plates are the vehicle identity, a plate already booked by another customer is rejected, intervals are derived from the 30-minute arrival slot, and a per-vehicle database lock makes reservation and payment confirmation concurrency-safe.
 Duplicate washers are prevented by a Firestore phone reservation transaction; owners can reserve existing numbers and merge accounts without losing completed booking history, and open jobs block a merge. The 4-digit Start OTP is only shown to the customer after verified payment, is never returned by the washer job API, and a job starts only after exact server-side verification with attempt lockout.

## Start locally

1. Copy `backend/.env.example` to `backend/.env`; add the Firebase Admin and database values.
2. Create the database, then run `database/schema.sql`, `database/seed.sql`, `database/003_direct_upi_payments.sql`, `database/004_washer_data_quality.sql`, `database/005_start_otp_security.sql`, and `database/006_vehicle_overlap.sql` from `backend`. Run `004`, `005`, and `006` on existing databases; all three are idempotent. Leave `LIVE_MODE=true` in production so sample data cannot load.
3. Run `npm.cmd run dev` in `backend`.
4. In separate terminals, run `npx.cmd expo start` in `customer-app` and `staff-app`, and `npm.cmd run dev` in `admin-web`.

## Play Store upload

1. Set production `EXPO_PUBLIC_API_URL` and all `EXPO_PUBLIC_FIREBASE_*` values in each app; register the Android package and SHA-1/SHA-256 in Firebase.
2. Run `npm run build:android` in `customer-app` and `staff-app`. The `production` EAS profile produces signed `.aab` app bundles and auto-increments `versionCode`.
3. Upload the generated `.aab` files to Google Play Console. Use `npm run export:android` only for local testing.

See [SETUP.md](SETUP.md) for Firebase and deployment, [DIRECT_UPI_SETUP.md](DIRECT_UPI_SETUP.md) for Direct UPI migration and bank onboarding, and [MAPS_SETUP.md](MAPS_SETUP.md) for Google Maps keys. Never commit `.env`, Firebase service-account values, bank credentials, or production secrets.
