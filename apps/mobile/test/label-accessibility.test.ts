import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { nativeLabelAccessibility } from '../src/label-accessibility.ts';

test('status labels reach native Text as a live region and valid roles remain intact', () => {
  assert.deepEqual(nativeLabelAccessibility('status', undefined), {accessibilityRole:undefined, accessibilityLiveRegion:'polite'});
  assert.deepEqual(nativeLabelAccessibility('status', 'assertive'), {accessibilityRole:undefined, accessibilityLiveRegion:'assertive'});
  assert.deepEqual(nativeLabelAccessibility('status', 'none'), {accessibilityRole:undefined, accessibilityLiveRegion:'none'});
  for (const role of ['header','button','alert'] as const) {
    assert.deepEqual(nativeLabelAccessibility(role, 'polite'), {accessibilityRole:role, accessibilityLiveRegion:'polite'});
  }
  assert.deepEqual(nativeLabelAccessibility(undefined, undefined), {accessibilityRole:undefined, accessibilityLiveRegion:undefined});
  const ui = readFileSync(new URL('../src/components/ui.tsx', import.meta.url), 'utf8');
  assert.match(ui, /nativeLabelAccessibility\(props\.accessibilityRole, props\.accessibilityLiveRegion\)/);
  assert.match(ui, /<Text \{\.\.\.props\} \{\.\.\.accessibility\}/);
});
