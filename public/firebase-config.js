// Safe default for the hosted app.
//
// Real Firebase credentials must never be checked into the repository.
// Keep this file as a demo-safe default, and put your project-specific values in
// an untracked file such as public/firebase-config.local.js (gitignored below).
//
// If this value is null, the app runs in demo mode and stores data only in the
// current browser session.
window.GG_FIREBASE_CONFIG = null;

// 2) Login methods (Firebase Authentication).
//    phone:  mobile number + 6-digit OTP by SMS (the main login). Needs the Blaze plan;
//            SMS to India is billed per message after a small free allowance.
//    google: optional extra button "Continue with Google". On by default.
window.GG_AUTH = { phone: false, google: true };

// 3) Online payment through Razorpay. Turn on only after the Cloud Functions in
//    /functions are deployed with your Razorpay keys (needs the Blaze plan).
window.GG_RAZORPAY = false;

// 4) UPI payments through your own self-hosted YouPI-PG gateway (payment-gateway/README.md).
//    Set the address of the gateway's checkout portal to switch it on; it then replaces
//    Razorpay as the "Pay now" option. Keep null to use Razorpay (if switched on above)
//    or no online payment at all; cash and UPI-to-the-washer always stay available.
//    window.GG_YOUPI = { portalUrl: 'https://pay.gaadiglow.in' };
window.GG_YOUPI = null;

/*
  Example local override (do not commit this file):
  public/firebase-config.local.js

  window.GG_FIREBASE_CONFIG = {
    apiKey: "AIza...",
    authDomain: "gaadiglow-blr.firebaseapp.com",
    projectId: "gaadiglow-blr",
    storageBucket: "gaadiglow-blr.firebasestorage.app",
    messagingSenderId: "1234567890",
    appId: "1:1234567890:web:abcdef123456"
  };
*/
