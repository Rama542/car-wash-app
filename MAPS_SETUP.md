# Google Maps setup and live location plan

The web app loads Google Maps on the nearby, booking, tracking, washer job, and owner overview screens. Customers can tap the booking map or use their device location to select a parking pin. That pin is saved in private booking details and shown to the customer and assigned washer. Nearby and owner maps still show service-area centres. The app does **not** show the washer's live GPS, road directions, or a real ETA.

The Maps JavaScript key is read from `window.GG_MAPS_API_KEY` in the ignored `public/firebase-config.local.js`. That local file already contains the key supplied for this project. Do not commit the key to source control. Firebase Hosting will only receive the local file when deployed from a machine that has it.

To make the web maps load:

1. In Google Cloud Console select the project that owns the key. Link a billing account and enable **Maps JavaScript API**.
2. Under **APIs & Services → Credentials**, open the key. Set **Application restrictions → Websites**. Add each origin used by the web app, such as `http://localhost:3000/*`, `http://127.0.0.1:3000/*`, `https://<project-id>.web.app/*`, and the final custom domain. Set **API restrictions** to **Maps JavaScript API**. Save and allow a few minutes for the restriction to propagate.
3. Serve the web app over HTTP or HTTPS; opening `index.html` as a `file:` URL will not work with a website-restricted key. Open a screen with a map, then inspect the browser console for `RefererNotAllowedMapError`, `ApiNotActivatedMapError`, or `BillingNotEnabledMapError` if it stays blank.

The Expo Android apps use a separate `GOOGLE_MAPS_ANDROID_API_KEY` value in their local `.env` files. Their package names are `com.clean.ova.customer` and `com.clean.ova.staff`. Create Android-restricted key(s) for the relevant package name and signing SHA-1, enable **Maps SDK for Android**, set the value in each app's `.env`, and rebuild. A Websites-restricted key cannot authorize the native Android SDK.

## 1. Before publishing

Set a Maps JavaScript API quota and a Cloud Billing budget alert. Review [Google's key restrictions](https://developers.google.com/maps/api-security-best-practices) and [Maps JavaScript usage and billing](https://developers.google.com/maps/documentation/javascript/usage-and-billing). Enable **Routes API** only if the live directions work below is implemented.

## 2. Add exact locations and live tracking

1. The customer's parking pin and address are already saved in private booking details. Keep testing that the pin matches the address; the area centre is only a fallback.
2. After a washer accepts a booking, ask for device location permission and use `navigator.geolocation.watchPosition()` while the job is active. Throttle writes by time and distance. Stop watching on completion, cancellation, sign-out, or when the page closes.
3. Store the latest washer position with a timestamp in a private booking document. Firestore rules should allow only the assigned washer to update it and only that customer and the owner to read it. Reject coordinates outside valid latitude/longitude ranges and stale or oversized payloads.
4. Use the [Routes library](https://developers.google.com/maps/documentation/javascript/routes/start) for a road route and ETA between the washer's latest position and the customer's confirmed pin. Refresh only when the position changes enough to matter. Show “Location unavailable” when permission is denied or the position is old.

For a future “nearby washer” search based on exact GPS rather than the current area centres, use a geohash index and filter the results by actual distance, following [Firebase's geoquery guide](https://firebase.google.com/docs/firestore/solutions/geoqueries).

## 3. Test before publishing

1. Use a separate Firebase test project and restricted test API key. Do not create fake customers or bookings in the production project.
2. On two real phones, test customer pin selection, washer location permission, denied permission, weak GPS, lost network, route refresh, and stopping tracking when a job ends.
3. Check Firestore rules with the emulator or Rules Playground: an unrelated account must not read or write the location document.
4. Check Maps API quotas, Firebase reads/writes, and route request volume under a realistic number of simultaneous jobs. Browser location can pause in the background; a future native app needs its own background-location design if continuous tracking is required.
