const { withAndroidManifest } = require('expo/config-plugins');

/** Makes Linking.canOpenURL(upi://...) work on Android 11+ after an EAS build. */
module.exports = function withUpiQueries(config) {
  return withAndroidManifest(config, configWithManifest => {
    const manifest = configWithManifest.modResults.manifest;
    manifest.queries = manifest.queries || [];
    const alreadyPresent = manifest.queries.some(query => JSON.stringify(query).includes('android.intent.action.VIEW') && JSON.stringify(query).includes('android:scheme') && JSON.stringify(query).includes('upi'));
    if (!alreadyPresent) {
      manifest.queries.push({
        intent: [{
          action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
          data: [{ $: { 'android:scheme': 'upi' } }]
        }]
      });
    }
    return configWithManifest;
  });
};
