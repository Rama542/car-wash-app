// Cleartext HTTP is only needed while the API runs on a LAN/emulator address during development.
// Builds whose EXPO_PUBLIC_API_URL is https:// ship without android:usesCleartextTraffic.
const allowCleartext = !/^https:\/\//i.test(process.env.EXPO_PUBLIC_API_URL || '');

module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    config: { ...(config.android?.config || {}), googleMaps: { apiKey: process.env.GOOGLE_MAPS_ANDROID_API_KEY || '' } }
  },
  plugins: [
    // Keep plugins declared in app.json (expo-splash-screen) instead of replacing them.
    ...(config.plugins || []),
    ['expo-build-properties', { android: { usesCleartextTraffic: allowCleartext } }],
    ['expo-location', { locationWhenInUsePermission: 'Clean Ova uses your location while you navigate to assigned customers.' }],
    ['expo-image-picker', { cameraPermission: 'Clean Ova Partner uses the camera to take before and after photos of each car.', photosPermission: false, microphonePermission: false }],
    'expo-secure-store',
    'expo-status-bar'
  ]
});
