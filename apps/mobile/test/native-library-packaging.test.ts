import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import type * as ExpoPlugins from 'expo/config-plugins';

const loadModule = createRequire(import.meta.url);
const { AndroidConfig, withStaticPlugin } = loadModule('expo/config-plugins') as typeof ExpoPlugins;
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const pluginPath = './plugins/with-native-library-packaging.cjs';
const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));

async function applyPackaging(contents: string) {
  const entries = app.expo.plugins.filter((plugin: unknown) => plugin === pluginPath);
  assert.equal(entries.length, 1, 'app.json must register the packaging plugin exactly once');
  // Resolve the configured local file through the installed Expo API, not a mock.
  const config = withStaticPlugin({ name: 'Packaging test', slug: 'packaging-test' }, {
    plugin: entries[0], projectRoot,
  }) as ExpoPlugins.ExportedConfig;
  const mod = config.mods?.android?.gradleProperties;
  assert.ok(mod, 'the configured plugin must register the Android Gradle-properties mod');
  const properties = AndroidConfig.Properties.parsePropertiesFile(contents);
  const original = structuredClone(properties);
  const result = await mod({
    ...config,
    modResults: properties,
    modRawConfig: { name: config.name, slug: config.slug },
    modRequest: {
      projectRoot, platformProjectRoot: `${projectRoot}/android`,
      platform: 'android', modName: 'gradleProperties', introspect: true,
    },
  });
  assert.deepEqual(properties, original, 'the policy must not mutate the supplied property entries');
  return result.modResults;
}

test('configured Expo plugin replaces duplicate packaging flags and preserves unrelated properties/comments', async () => {
  const input = '# Native packaging\nexpo.useLegacyPackaging=false\n\n# Keep this comment\nhermesEnabled=true\nexpo.useLegacyPackaging=false\nnewArchEnabled=true\n';
  const original = AndroidConfig.Properties.parsePropertiesFile(input);
  const output = await applyPackaging(input);
  assert.deepEqual(output.filter(entry => entry.type === 'property' && entry.key === 'expo.useLegacyPackaging'), [
    { type: 'property', key: 'expo.useLegacyPackaging', value: 'true' },
  ]);
  const unrelated = (entries: typeof output) => entries.filter(entry => entry.type !== 'property' || entry.key !== 'expo.useLegacyPackaging');
  assert.deepEqual(unrelated(output), unrelated(original));
  assert.equal(output[1]?.type, 'property', 'the first packaging flag keeps its position');
  const serialized = AndroidConfig.Properties.propertiesListToString(output);
  assert.equal(AndroidConfig.Properties.propertiesListToString(await applyPackaging(serialized)), serialized);
});

test('missing packaging flag is added once without interpreting comments as properties', async () => {
  const input = '# expo.useLegacyPackaging=false\norg.gradle.jvmargs=-Xmx2048m\n';
  const original = AndroidConfig.Properties.parsePropertiesFile(input);
  const output = await applyPackaging(input);
  assert.deepEqual(output.slice(0, original.length), original);
  assert.deepEqual(output[original.length], { type: 'property', key: 'expo.useLegacyPackaging', value: 'true' });
  assert.equal(output.length, original.length + 1);
  const serialized = AndroidConfig.Properties.propertiesListToString(output);
  assert.equal(AndroidConfig.Properties.propertiesListToString(await applyPackaging(serialized)), serialized);
});
