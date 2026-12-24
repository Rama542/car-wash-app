// Cleartext HTTP is only needed while the API runs on a LAN/emulator address during development.
// Builds whose EXPO_PUBLIC_API_URL is https:// ship without android:usesCleartextTraffic.
const allowCleartext = !/^https:\/\//i.test(process.env.EXPO_PUBLIC_API_URL || '');

module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    // The washer job map. Without a key the app shows an address card instead of the map.
    config: { ...(config.android?.config || {}), googleMaps: { apiKey: process.env.GOOGLE_MAPS_ANDROID_API_KEY || '' } }
  },
  ios: {
    ...config.ios,
    infoPlist: {
      ...(config.ios?.infoPlist || {}),
      LSApplicationQueriesSchemes: [...new Set([...(config.ios?.infoPlist?.LSApplicationQueriesSchemes || []), 'upi'])]
    }
  },
  plugins: [
    // Keep plugins declared in app.json (expo-splash-screen) instead of replacing them.
    ...(config.plugins || []),
    './plugins/withUpiQueries',
    ['expo-build-properties', { android: { usesCleartextTraffic: allowCleartext } }],
    ['expo-location', { locationWhenInUsePermission: 'Clean Ova uses your location to send a washer to your car, and to guide washers to their customers.' }],
    ['expo-image-picker', { cameraPermission: 'Clean Ova uses the camera so washers can take before and after photos of each car.', photosPermission: false, microphonePermission: false }],
    '@react-native-google-signin/google-signin',
    'expo-secure-store',
    'expo-sharing',
    'expo-status-bar'
  ]
});
