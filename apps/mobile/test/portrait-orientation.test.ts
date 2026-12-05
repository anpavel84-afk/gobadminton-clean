import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { URL } from 'node:url';

const require = createRequire(import.meta.url);
const { AndroidConfig, IOSConfig } = require('expo/config-plugins');

test('Expo config generates portrait-only Android activity and iPhone orientation plist', () => {
  const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const manifest = { manifest: { application: [{ activity: [{ $: { 'android:name': '.MainActivity' } }] }] } };
  const result = AndroidConfig.Orientation.setAndroidOrientation(expo, manifest);
  assert.equal(result.manifest.application[0].activity[0].$['android:screenOrientation'], 'portrait');
  const info = IOSConfig.Orientation.setOrientation(expo, {});
  assert.deepEqual(info.UISupportedInterfaceOrientations, ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationPortraitUpsideDown']);
});
