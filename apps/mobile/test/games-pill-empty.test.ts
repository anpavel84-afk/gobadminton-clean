import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

test('Owner #522: Games map entry floats outside list state, including empty/filter-empty results', () => {
  const games = readFileSync(new URL('../app/games/index.tsx', import.meta.url), 'utf8');
  const emptyStart = games.indexOf("{state.status === 'ready' && !items.length &&");
  const emptyBlock = games.slice(emptyStart, games.indexOf('</View>}', emptyStart));
  assert.match(emptyBlock, /PrimaryButton title="Создать игру"/);
  assert.doesNotMatch(emptyBlock, /mapEntry/);
  assert.doesNotMatch(games, /emptySettled|placement/);
  assert.match(games, /const mapEntry = city \? \(/);
  assert.match(games, /\/>\s*\{mapEntry\}\s*<DiscoverySheet/);
  assert.match(games, /accessibilityLabel="Показать на карте" onPress=\{openMap\}/);
  assert.match(games, /onLayout=\{event => setMapEntryHeight\(event\.nativeEvent\.layout\.height\)\}/);
  assert.match(games, /paddingBottom: city \? mapEntryHeight \+ 32 : 16/);
});
