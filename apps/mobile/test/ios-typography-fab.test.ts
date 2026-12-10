import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const root = fileURLToPath(new URL('..', import.meta.url));

test('iOS hero/title lineHeights leave room under RN NSParagraphStyle min=max lock', () => {
  assert.ok(root.includes('mobile'));
  const games = read('../app/games/index.tsx');
  assert.match(games, /fontSize: 36, lineHeight: Platform\.OS === 'ios' \? 44 : 39/);
  const players = read('../app/players/index.tsx');
  assert.match(players, /fontSize: 32, lineHeight: Platform\.OS === 'ios' \? 39 : 35/);
  const match = read('../src/components/friendly-match.tsx');
  assert.match(match, /fontSize:compact\?44:52,lineHeight:\(compact\?44:52\)\+\(Platform\.OS==='ios'\?8:2\)/);
  assert.equal((match.match(/lineHeight:\(compact\?44:52\)\+\(Platform\.OS==='ios'\?8:2\)/g) ?? []).length, 2);
});

test('Games floating CTA and Players action dock keep 16dp bottom gap; tab bar owns safe area', () => {
  const nav = read('../src/components/main-navigation.tsx');
  assert.match(nav, /paddingBottom: insets\.bottom \+ 5/);
  const games = read('../app/games/index.tsx');
  assert.match(games, /bottom:16/);
  assert.match(games, /paddingBottom: city \? mapEntryHeight \+ 32 : 16/);
  const players = read('../app/players/index.tsx');
  const dock = players.slice(players.indexOf('<View pointerEvents="box-none"', players.indexOf('<FlatList data=')));
  assert.match(dock, /paddingBottom:16/);
  assert.match(dock, /flexShrink:0/);
  assert.doesNotMatch(dock, /position:'absolute'|insets\.bottom/);
});

test('players city/area search chrome is iOS-only; name field I4 wiring unchanged', () => {
  const players = read('../app/players/index.tsx');
  const city = players.slice(players.indexOf('accessibilityLabel="Поиск города"'), players.indexOf('accessibilityLabel="Имя игрока"'));
  assert.match(city, /clearButtonMode=\{Platform\.OS === 'ios' \? 'while-editing' : undefined\}/);
  assert.match(city, /returnKeyType=\{Platform\.OS === 'ios' \? 'search' : undefined\}/);
  assert.match(city, /autoCorrect=\{Platform\.OS === 'ios' \? false : undefined\}/);
  assert.match(city, /autoCapitalize=\{Platform\.OS === 'ios' \? 'none' : undefined\}/);
  const name = players.slice(players.indexOf('accessibilityLabel="Имя игрока"'), players.indexOf('accessibilityLabel="Район / метро"'));
  assert.match(name, /clearButtonMode="while-editing"/);
  assert.match(name, /returnKeyType=\{Platform\.OS === 'ios' \? 'search' : undefined\}/);
  const area = players.slice(players.indexOf('accessibilityLabel="Район / метро"'), players.indexOf('DiscoveryChip title="Все"'));
  assert.match(area, /clearButtonMode=\{Platform\.OS === 'ios' \? 'while-editing' : undefined\}/);
  assert.match(area, /returnKeyType=\{Platform\.OS === 'ios' \? 'search' : undefined\}/);
  assert.match(area, /autoCorrect=\{Platform\.OS === 'ios' \? false : undefined\}/);
  assert.match(area, /autoCapitalize=\{Platform\.OS === 'ios' \? 'words' : undefined\}/);
});

test('Android typography stays unchanged while Players actions occupy natural layout height', () => {
  const games = read('../app/games/index.tsx');
  assert.match(games, /lineHeight: Platform\.OS === 'ios' \? 44 : 39/);
  assert.match(games, /mapEntryHeight \+ 32/);
  const players = read('../app/players/index.tsx');
  assert.match(players, /lineHeight: Platform\.OS === 'ios' \? 39 : 35/);
  assert.match(players, /style=\{\{flex:1\}\}/);
  assert.match(players, /flexShrink:0,alignItems:'center'/);
  assert.doesNotMatch(players, /floatingEntryHeight/);
  const match = read('../src/components/friendly-match.tsx');
  assert.match(match, /Platform\.OS==='ios'\?8:2/);
  for (const file of ['../app/games/index.tsx', '../app/players/index.tsx', '../src/components/friendly-match.tsx'] as const) {
    assert.doesNotMatch(read(file), /Platform\.OS === 'android'|Platform\.OS !== 'ios'|Platform\.select\(/, file);
  }
});
