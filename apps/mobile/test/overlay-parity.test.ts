import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const root = fileURLToPath(new URL('..', import.meta.url));

test('#620 venue-sheet CTA collapses Modal before create navigation with single-flight guard', () => {
  assert.ok(root.endsWith('mobile') || root.includes('mobile'));
  const sheet = read('../src/components/venue-sheet.tsx');
  const handler = sheet.slice(sheet.indexOf('const openExpandedCreate'), sheet.indexOf('const close ='));
  assert.match(handler, /createNavLock\.current/);
  assert.match(handler, /onExpand\(false\)/);
  assert.match(handler, /requestAnimationFrame\(\(\) => \{ router\.push\(path\); \}\)/);
  assert.ok(handler.indexOf('onExpand(false)') < handler.indexOf('requestAnimationFrame'));
  assert.match(sheet, /useFocusEffect/);
  assert.match(sheet, /createNavLock\.current = false/);
  assert.match(sheet, /PrimaryButton title="Создать игру на этой площадке →" align="left" onPress=\{openExpandedCreate\}/);
  assert.match(sheet, /<Modal transparent visible/);
  assert.doesNotMatch(sheet, /onPress=\{\(\) => router\.push\(create\)\}/);
});

test('#620 venue-detail CTA has single-flight create guard', () => {
  const detail = read('../src/components/venue-detail.tsx');
  assert.match(detail, /createNavLock/);
  assert.match(detail, /useFocusEffect/);
  assert.match(detail, /openVenueCreate/);
  assert.match(detail, /PrimaryButton title="Создать игру на этой площадке →" align="left" onPress=\{openVenueCreate\}/);
  assert.doesNotMatch(detail, /onPress=\{\(\) => router\.push\(venueCreatePath\(venue\.id\)!\)\}/);
});

test('Owner #522 Games map entry floats independently of list results', () => {
  const games = read('../app/games/index.tsx');
  assert.doesNotMatch(games, /hasListItems/);
  const footerStart = games.indexOf('ListFooterComponent=');
  const footerEnd = games.indexOf('</View>} />', footerStart) + '</View>} />'.length;
  const footer = games.slice(footerStart, footerEnd);
  assert.doesNotMatch(footer, /mapEntry/);
  assert.match(games.slice(footerEnd), /^\s*\{mapEntry\}/);
  assert.match(games, /position:'absolute',bottom:16,alignSelf:'center'/);
  assert.match(games, /paddingBottom: city \? mapEntryHeight \+ 32 : 16/);
  assert.match(games, /accessibilityLabel="Показать на карте"/);
  assert.match(games, /onPress=\{openMap\}/);
  const emptyBlockStart = games.indexOf("{state.status === 'ready' && !items.length &&");
  const emptyBlock = games.slice(emptyBlockStart, games.indexOf('</View>}', emptyBlockStart));
  assert.doesNotMatch(emptyBlock, /mapEntry/);
});

test('Owner #522 Players floating Swipe shares its zone with the optional active Radar map entry', () => {
  const players = read('../app/players/index.tsx');
  assert.match(players, /pointerEvents="box-none"/);
  assert.match(players, /floatingEntryHeight\+32/);
  assert.match(players, /accessibilityLabel="Свайп — просмотр игроков карточками"/);
  assert.match(players, /radarState\.activation\?\.state === 'active' && <NativeMapButton/);
  assert.match(read('../components/NativeMapButton.tsx'), />На карте</);
  assert.match(players, />Свайп</);
  assert.doesNotMatch(players, /showFloatingSwipe|inlineSwipeBottom/);
});
