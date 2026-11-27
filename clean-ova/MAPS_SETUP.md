# Clean Ova Maps setup

The Google Android sample repository is a native Kotlin/Java reference. Clean Ova uses the same Maps SDK through the React Native `react-native-maps` package.

## Google Cloud setup

Use the Google Cloud project connected to Firebase (`car-wash-2401f`) or another billing-enabled project. Enable **Maps SDK for Android**, **Places API (New)**, **Routes API**, and optionally **Geocoding API**.

Create two restricted keys:

1. A mobile map key, restricted to **Maps SDK for Android** and the Android packages `com.clean.ova.customer` and `com.clean.ova.staff`. Add the release SHA-1 certificate fingerprint after the first EAS build.
2. A server key, restricted to Routes, Places, and Geocoding APIs. Keep it only in `backend/.env` as `GOOGLE_ROUTES_API_KEY`; never place this key in a mobile app.

Put the mobile map key in both mobile `.env` files:

```env
GOOGLE_MAPS_ANDROID_API_KEY=your_restricted_android_maps_key
```

Then make a fresh Android APK. Native Google map configuration is added at build time, so an Expo Go reload is not enough.

## Database upgrade

For an existing database, run this once:

```powershell
Get-Content database/002_add_booking_location.sql | mysql -u root -p clean_ova_db
```

New installations get customer latitude/longitude from `database/schema.sql` automatically.

## Implemented flow

1. The customer app asks for foreground location after verified login and adds those coordinates to a booking.
2. Staff opening the job sees a new-location message and an interactive map with a customer pin and their own pin.
3. Staff location is refreshed every 15 seconds while that job is open and is saved by `POST /api/staff/location`.
4. **Navigate to customer** opens Google Maps driving directions to the saved GPS point; it falls back to the address if GPS was unavailable.

Location is used only while a staff member has an open job. Background tracking should be implemented only after an explicit partner consent screen and a production development build.
