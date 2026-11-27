module.exports = ({ config }) => ({
  ...config,
  ios: {
    ...config.ios,
    infoPlist: {
      ...(config.ios?.infoPlist || {}),
      LSApplicationQueriesSchemes: [...new Set([...(config.ios?.infoPlist?.LSApplicationQueriesSchemes || []), 'upi'])]
    }
  },
  android: {
    ...config.android,
    config: { ...(config.android?.config || {}), googleMaps: { apiKey: process.env.GOOGLE_MAPS_ANDROID_API_KEY || '' } }
  },
  plugins: [
    './plugins/withUpiQueries',
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['expo-location', { locationWhenInUsePermission: 'Clean Ova uses your parking location to send your washer to you.' }]
  ]
});
