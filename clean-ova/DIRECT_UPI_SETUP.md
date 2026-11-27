# Clean Ova Direct UPI setup

## What is implemented

- Server-owned pricing, coupon validation, taxes, payment references, idempotency, expiry, and slot reservations.
- Generic UPI intent and a dynamic UPI QR code in the React Native customer app.
- Payment states, receipts, payment history, refunds, signed webhooks, audit logs, and limited reconciliation.
- Owner payment dashboard with transactions, collections, CSV export, refunds, and coupon management.
- A `sandbox` provider that deliberately cannot mark a payment successful from the mobile app return value.

The production adapter is intentionally blocked. It must only be added once the selected acquiring bank supplies its official merchant API documentation and approved credentials.

## 1. Run the migration once

Open **PowerShell** in the backend folder:

```powershell
cd "C:\start up\gaadiglow-app-v5\gaadiglow-v5\clean-ova\backend"
Get-Content database\003_direct_upi_payments.sql | mysql -u root -p clean_ova_db
```

This migration is re-runnable and does not delete existing bookings or old Razorpay fields.

## 2. Configure sandbox safely

Copy the backend template if necessary, then edit `backend/.env`. Start with:

```env
PAYMENT_MODE=sandbox
PAYMENT_PROVIDER=direct_upi
UPI_MERCHANT_NAME=Clean Ova
UPI_MERCHANT_VPA=<bank-issued-sandbox-vpa>
BANK_WEBHOOK_SECRET=<long-random-sandbox-secret>
PAYMENT_EXPIRY_MINUTES=15
ENABLE_RAZORPAY_FALLBACK=false
```

`UPI_MERCHANT_VPA` must be provided by the approved bank/provider sandbox. Do not insert a personal UPI ID, do not put bank secrets into any Expo `.env` file, and do not share them in chat.

## 3. Run and test

```powershell
cd "C:\start up\gaadiglow-app-v5\gaadiglow-v5\clean-ova\backend"
npm.cmd test
npm.cmd run dev
```

In another PowerShell window:

```powershell
cd "C:\start up\gaadiglow-app-v5\gaadiglow-v5\clean-ova\customer-app"
npx.cmd expo start --clear
```

Expo Go can run the app and open the QR fallback. Use an EAS development or preview build for dependable Android UPI-app detection, because Expo Go cannot include the Android package-visibility configuration added by `plugins/withUpiQueries.js`.

## 4. Build an installable Android APK

```powershell
cd "C:\start up\gaadiglow-app-v5\gaadiglow-v5\clean-ova\customer-app"
npm.cmd install --global eas-cli
eas.cmd login
eas.cmd build --platform android --profile preview
```

Open the build URL shown by EAS on the Android device, download the APK, and allow the browser to install it. The `eas.json` file is already included.

## 5. Go live only after bank onboarding

Before setting `PAYMENT_MODE=production`, obtain all of the following from one acquiring bank (for example ICICI, Axis, HDFC, or another approved acquirer):

1. Merchant KYC approval, settlement account, merchant VPA, MID/TID, and MCC.
2. Official sandbox and production API documentation for create payment, transaction status, refunds, and webhook signing.
3. Client credentials, webhook secret/certificate rules, IP allowlisting requirements, and production test cases.
4. A public HTTPS webhook URL, such as `https://api.your-domain.in/api/payments/webhooks/<provider>`.
5. The bank's agreed refund and settlement process.

Then implement that bank's adapter in `backend/src/payments/provider.js` using only its official request formats. The current code rejects live Direct UPI processing rather than inventing bank endpoints or falsely confirming a payment.

## Security rules already enforced

- The app never accepts a UPI PIN or bank OTP.
- The client cannot set the payable amount, merchant VPA, or payment reference.
- Returning from Google Pay, PhonePe, Paytm, BHIM, or another app does not confirm payment.
- A verified bank status or signed webhook must match the server payment reference, exact amount, currency, and transaction uniqueness before a booking becomes paid.
- Razorpay records remain untouched; its old endpoints are disabled unless `ENABLE_RAZORPAY_FALLBACK=true` is intentionally set.
