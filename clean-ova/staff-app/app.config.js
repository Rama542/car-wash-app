module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    config: { ...(config.android?.config || {}), googleMaps: { apiKey: process.env.GOOGLE_MAPS_ANDROID_API_KEY || '' } }
  },
  plugins: [
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['expo-location', { locationWhenInUsePermission: 'Clean Ova uses your location while you navigate to assigned customers.' }]
  ]
});
