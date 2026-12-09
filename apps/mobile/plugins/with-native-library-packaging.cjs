/* global module, require */
// Expo resolves this local .cjs config plugin through CommonJS.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { withGradleProperties } = require('expo/config-plugins');

// Extract native libraries at install so ARM APKs do not depend on SoLoader's
// direct-APK host-ABI lookup when running through an Android native bridge.
module.exports = function withNativeLibraryPackaging(config) {
  return withGradleProperties(config, mod => {
    let applied = false;
    mod.modResults = mod.modResults.flatMap(entry => {
      if (entry.type !== 'property' || entry.key !== 'expo.useLegacyPackaging') return [entry];
      if (applied) return [];
      applied = true;
      return [{ ...entry, value: 'true' }];
    });
    if (!applied) {
      mod.modResults.push({ type: 'property', key: 'expo.useLegacyPackaging', value: 'true' });
    }
    return mod;
  });
};
