# Checks before publishing

## 1. Repeat the local checks

From `gaadiglow-v5` in PowerShell:

```powershell
node --test tests/data-quality.test.cjs
node tests/http-load.cjs http://localhost:3000/ 100 10
node --check functions/index.js
node --check functions/youpi-core.js
```

The HTTP check measures only the local website response. It does not test Firebase Authentication, Firestore, the UPI gateway, or a real Maps API.

## 2. Test the real workflows in a separate Firebase project

1. Create a staging Firebase project with Authentication and Firestore. Use test accounts and test bookings there. Apply this project's Hosting and Firestore rules to staging before testing the new washer claim logic.
2. Sign in as a customer with Google, make a booking, sign out, then sign in with that **same Google account** on another device. Confirm the booking history and saved car return. A Phone OTP account is a separate Firebase user unless the accounts are explicitly linked.
3. Invite a washer, register once, then try to register a second Google account using the same mobile. The second application must fail. For older duplicate records, use **Owner console → Washers → Reserve existing numbers**, then **Merge extra account** after any active job finishes.
4. Test the complete job: book → accept → trip → start code → wash → complete → customer rating. Test cancellation, wrong start code, disconnected phone, and sign-out during a job.
5. If online payment is enabled, use only the gateway's sandbox/test mode. Confirm the server verifies payment status and that the browser cannot mark a booking paid by editing Firestore.
6. Test owner permissions: a normal customer and washer must not open the Owner console or read another customer's private address.

## 3. Load test staging before production

Run increasing batches of realistic staging users, for example 10, 50, then 100 simultaneous sessions. Each session should sign in, read prices, browse jobs or bookings, and make only a small number of test writes. Record page-load time, booking-write latency, failed requests, Firestore read/write volume, Authentication errors, Cloud Functions latency, gateway sandbox errors, and billing/quota usage. Stop and fix failures before increasing traffic. Do not generate fake accounts or bookings in production.

The Owner console currently keeps the 500 most recent bookings plus every open booking in its live view. Its lifetime totals need a server-side aggregation before the business has more than 500 historical bookings.

## 4. Publish

After staging passes, deploy the same files and rules to the production project:

```powershell
firebase.cmd deploy --only hosting,firestore --project car-wash-2401f
```

Immediately sign in to the Owner console, reserve existing washer numbers, and review the duplicate group. Keep the account with the active job. Merge an extra account only when it has no open job. Confirm a fresh customer booking and a returning Google account on the published site.

Real GPS maps are a separate integration; see [MAPS_SETUP.md](MAPS_SETUP.md). The current map artwork must not be described as live tracking during release testing.
