// Cleartext HTTP is only needed while the API runs on a LAN/emulator address during development.
// Builds whose EXPO_PUBLIC_API_URL is https:// ship without android:usesCleartextTraffic.
const allowCleartext = !/^https:\/\//i.test(process.env.EXPO_PUBLIC_API_URL || '');

module.exports = ({ config }) => ({
  ...config,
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
    ['expo-location', { locationWhenInUsePermission: 'Clean Ova uses your parking location to send your washer to you.' }],
    '@react-native-google-signin/google-signin',
    'expo-secure-store',
    'expo-sharing',
    'expo-status-bar'
  ]
});
