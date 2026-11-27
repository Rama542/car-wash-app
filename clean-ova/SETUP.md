# Clean Ova setup checklist

## 1. MySQL

Create an empty `clean_ova_db` database and a least-privilege application account. Run `backend/database/schema.sql` then `seed.sql`. The schema includes the indexes used by availability and staff-assignment transactions.

## 2. Firebase – required for authentication and notifications

Create a Firebase project, enable **Google** and **Phone** providers in Authentication, and create these three apps with the exact bundle IDs:

- Android customer: `com.clean.ova.customer`
- Android staff: `com.clean.ova.staff`
- Web admin: use the Web app configuration

Download the service-account JSON only for the backend. Put its values in `backend/.env`; do not send it through chat or commit it. Add the Android SHA-1/SHA-256 fingerprints for your production signing key before Google/Phone sign-in will work reliably. The Expo apps use Firebase's client SDK to send the SMS; the server only verifies the Firebase ID token and creates the Clean Ova session.

## 3. R2 and Razorpay

Create a private Cloudflare R2 bucket and configure a custom/public delivery domain (or signed URL implementation before production). Create a restricted R2 API token limited to that bucket. Generate Razorpay **test** keys first. Place both only in `backend/.env`.

## 4. Frontends

Copy each `.env.example` to `.env`. Values beginning `EXPO_PUBLIC_` and `VITE_` are intentionally client-visible; never put server secrets in them. Configure Firebase web keys in the Expo apps and admin Vite app. Add the Android `google-services.json` / iOS `GoogleService-Info.plist` files when making native builds.

For a physical phone on the same Wi-Fi, replace `EXPO_PUBLIC_API_URL` in the Expo apps with this computer's LAN address, for example `http://192.168.1.100:5000/api` (the committed value uses the current machine address). `10.0.2.2` only works inside the Android emulator. Start the backend with `npm run dev`, allow port 5000 through Windows Firewall, and restart Expo with `npx expo start --clear` after changing `.env`.

## Firebase values to provide after the project exists

Please provide these as a secure file or paste only non-secret client configuration here:

1. Firebase project ID and Web app config (`apiKey`, `authDomain`, `appId`, `messagingSenderId`).
2. Android package SHA-1/SHA-256 fingerprints can be registered by you in Firebase; do not share signing keystores.
3. For backend deployment, upload the service-account JSON directly to the host secret manager, then map `project_id`, `client_email`, and `private_key` to environment variables. Do **not** paste the private key in chat.

Then we will configure the environment and verify Google sign-in, SMS OTP, and FCM end-to-end.
