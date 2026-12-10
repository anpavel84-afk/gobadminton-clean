import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('Owner #522: Swipe is a persistent floating list action from initial layout', () => {
  const players = read('../app/players/index.tsx');
  const header = players.slice(players.indexOf('ListHeaderComponent='), players.indexOf('renderItem='));
  const listStart = players.indexOf('<FlatList data=');
  const dockStart = players.indexOf('<View pointerEvents="box-none"', listStart);
  const dockEnd = players.indexOf('</ScreenFrame>', dockStart);
  assert.ok(listStart >= 0 && dockStart > listStart && dockEnd > dockStart, 'Players list and action dock must exist');
  const list = players.slice(listStart, dockStart);
  const floating = players.slice(dockStart, dockEnd);
  assert.ok(list.trimEnd().endsWith('/>'), 'Persistent dock must be an unconditional sibling after the list');
  assert.doesNotMatch(header, /openSwipeBrowse/);
  assert.doesNotMatch(players, /showFloatingSwipe|inlineSwipeBottom|scrollOffset/);
  assert.match(floating, /onPress=\{openSwipeBrowse\}/);
  assert.match(floating, /radarState\.activation\?\.state === 'active' && <NativeMapButton/);
  assert.match(list, /style=\{\{flex:1\}\}/);
  assert.match(floating, /flexShrink:0/);
  assert.doesNotMatch(floating, /position:\s*['"]absolute['"]/);
  assert.match(players, /const openSwipeBrowse = \(\) => \{ browse\.stage\(filters, list\?\.data \?\? null\); router\.push\('\/players\/browse'\); \};/);
});

test('#522 bounded swipe media warmup keeps entry and command ownership', () => {
  const players = read('../app/players/index.tsx');
  assert.doesNotMatch(players, /acquireBrowseMediaWarmup|createBrowseMediaWarmup|Image\.prefetch|player-browse-media/);
  const browse = read('../src/components/player-browse.tsx');
  assert.match(browse, /acquireBrowseMediaWarmup\(owner,/);
  assert.match(browse, /mediaWarmup\.current\.sync\(/);
  assert.match(browse, /PanResponder\.create\(/);
  assert.match(browse, /new BrowseGesture\(/);
  assert.match(browse, /const pending=owner\.act\(kind==='request'\?'send':'withdraw'/);
  const action = browse.slice(browse.indexOf("const action = (kind:'skip'|'request'|'withdraw'"), browse.indexOf('const callbacks:PanResponderCallbacks'));
  assert.doesNotMatch(action, /mediaWarmup|prefetch|await.*warmup/i);
  assert.equal((browse.match(/<Animated\.View key=\{/g) ?? []).length, 1);
});
