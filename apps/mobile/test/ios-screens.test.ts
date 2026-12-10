import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';
import type { Node } from 'typescript';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const root = fileURLToPath(new URL('..', import.meta.url));

/** Every screen/component of the I4 scope that renders a React Native Modal. */
const modalOwners = [
  '../src/components/ui.tsx',
  '../src/components/radar-controls.tsx',
  '../src/components/venue-sheet.tsx',
  '../src/components/postgame.tsx',
  '../src/components/safety.tsx',
  '../src/components/venue-community.tsx',
  '../src/components/friendly-match.tsx',
  '../src/components/player-browse.tsx',
  '../src/components/game-recommendation.tsx',
  '../src/components/public-role-reviews.tsx',
  '../src/components/own-venue-reviews.tsx',
  '../src/components/game-comments.tsx',
  '../src/components/venue-experience-composer.tsx',
  '../src/components/friendships.tsx',
  '../app/players/index.tsx',
] as const;
const touched = [...modalOwners, '../src/components/create-game.tsx'] as const;

test('iOS Modal orientations: shared constant is iOS-only and matches the portrait app', () => {
  assert.ok(root.includes('mobile'));
  const ui = read('../src/components/ui.tsx');
  assert.match(ui, /export const iosModalOrientations = Platform\.OS === 'ios' \? \(\['portrait'\] as const\) : undefined;/);
  const app = JSON.parse(read('../app.json')) as { expo: { orientation: string } };
  assert.equal(app.expo.orientation, 'portrait');
});

test('iOS Modal orientations: every Modal in scope uses the portrait policy', async () => {
  const ts = await import('typescript');
  for (const file of modalOwners) {
    const source = read(file);
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let count = 0;
    const visit = (node: Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(parsed) === 'Modal') {
        count++;
        const orientation = node.attributes.properties.find(prop => ts.isJsxAttribute(prop) && prop.name.getText(parsed) === 'supportedOrientations');
        assert.ok(orientation && ts.isJsxAttribute(orientation), `${file}: Modal must specify orientation`);
        assert.equal(orientation.initializer?.getText(parsed), '{iosModalOrientations}', file);
      }
      ts.forEachChild(node, visit);
    };
    visit(parsed);
    assert.ok(count > 0, `${file} renders a Modal`);
  }
});

test('iOS sheet safe area: nested provider only on iOS, plain fragment elsewhere', () => {
  const ui = read('../src/components/ui.tsx');
  assert.match(ui, /import \{ SafeAreaProvider, useSafeAreaInsets \} from 'react-native-safe-area-context';/);
  assert.match(ui, /export function IosSheetSafeArea\(\{ children \}: PropsWithChildren\) \{\s*return Platform\.OS === 'ios' \? <SafeAreaProvider>\{children\}<\/SafeAreaProvider> : <>\{children\}<\/>;\s*\}/);
});

test('radar pageSheet: iOS re-measures insets and pads the home indicator; swipe still closes via onRequestClose', () => {
  const radar = read('../src/components/radar-controls.tsx');
  assert.match(radar, /<Modal visible=\{open\} onRequestClose=\{close\} animationType="none" presentationStyle="pageSheet" supportedOrientations=\{iosModalOrientations\}>\s*<IosSheetSafeArea><RadarSheetBody>/);
  assert.match(radar, /<\/RadarSheetBody><\/IosSheetSafeArea>\s*<\/Modal>/);
  const body = radar.slice(radar.indexOf('function RadarSheetBody'));
  assert.match(body, /const insets = useSafeAreaInsets\(\);/);
  assert.match(body, /paddingBottom: Platform\.OS === 'ios' \? insets\.bottom \+ 20 : 20/);
  assert.match(body, /<ScreenFrame><ScrollView contentContainerStyle=\{\{ padding: 20, paddingBottom: [^}]+, gap: 16 \}\}>/);
  assert.doesNotMatch(radar, /allowSwipeDismissal/);
});

test('venue create formSheet: only the sheet route gets the nested iOS safe area', () => {
  const create = read('../src/components/create-game.tsx');
  assert.match(create, /const shell = \(body: ReactNode, opts\?: \{ footer\?: ReactNode \}\) => sheet \? <IosSheetSafeArea>\{frame\(body, opts\)\}<\/IosSheetSafeArea> : frame\(body, opts\);/);
  assert.match(create, /const frame = \(body: ReactNode, opts\?: \{ footer\?: ReactNode \}\) => <ScreenFrame keyboard header=\{sheet \? undefined : <Header \/>\} keyboardVerticalOffset=\{sheetKeyboardOffset\}>/);
  assert.ok(create.indexOf('const frame =') < create.indexOf('const shell ='));
  const layout = read('../app/_layout.tsx');
  assert.match(layout, /name="games\/create\/venue\/\[venueId\]" options=\{\{\s*presentation: 'formSheet'/);
});

test('expanded venue sheet: both platforms reserve12 inside each safe inset once; iOS Modal remains overFullScreen and portrait', async () => {
  const sheet = read('../src/components/venue-sheet.tsx');
  assert.match(sheet, /presentationStyle={Platform\.OS === 'ios' \? 'overFullScreen' : undefined} supportedOrientations={iosModalOrientations}>/);
  const ts = await import('typescript');
  const { runInNewContext } = await import('node:vm');
  const parsed = ts.createSourceFile('venue-sheet.tsx', sheet, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const modals: string[] = [];
  const visit = (node: Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(parsed) === 'Modal') modals.push(node.getText(parsed));
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  assert.equal(modals.length, 1, 'evaluate the actual expanded Modal, not a copied style');
  type Element = { type: string; props: Record<string, unknown>; children: Element[] };
  const createElement = (type: string, props: Record<string, unknown> | null, ...children: Element[]): Element => ({ type, props: props ?? {}, children: children.flat().filter(Boolean) });
  const compiled = ts.transpileModule(`(${modals[0]!})`, { compilerOptions: { jsx: ts.JsxEmit.React } }).outputText;
  for (const platform of ['ios', 'android']) {
    for (const safe of [{ top: 0, bottom: 0, left: 0, right: 0 }, { top: 24, bottom: 34, left: 10, right: 18 }]) {
      const orientations = platform === 'ios' ? ['portrait'] : undefined;
      const surface: Element = { type: 'ActualSheet', props: {}, children: [] };
      const modal = runInNewContext(compiled, { React: { createElement }, Modal: 'Modal', View: 'View', Platform: { OS: platform }, insets: safe, iosModalOrientations: orientations, sheet: surface, close: () => {}, focusExpandedHandle: () => {} }) as Element;
      assert.equal(modal.type, 'Modal');
      assert.equal(modal.props.presentationStyle, platform === 'ios' ? 'overFullScreen' : undefined);
      assert.equal(modal.props.supportedOrientations, orientations);
      const wrapper = modal.children.find(child => child.props.pointerEvents === 'box-none');
      assert.ok(wrapper, 'expanded sheet owns one outer safe-area wrapper');
      assert.deepEqual({ ...wrapper.props.style as Record<string, unknown> }, { flex: 1, justifyContent: 'flex-end', paddingTop: safe.top + 12, paddingBottom: safe.bottom + 12, paddingLeft: safe.left + 12, paddingRight: safe.right + 12 });
      assert.equal(wrapper.children.filter(child => child === surface).length, 1);
    }
  }
});

test('players name search mirrors web type="search" on iOS only', () => {
  const players = read('../app/players/index.tsx');
  const input = players.slice(players.indexOf('accessibilityLabel="Имя игрока"'), players.indexOf('accessibilityLabel="Район / метро"'));
  assert.match(input, /clearButtonMode="while-editing"/);
  assert.match(input, /returnKeyType=\{Platform\.OS === 'ios' \? 'search' : undefined\}/);
  const web = readFileSync(new URL('../../web/src/components/consumer/pages/PlayersDirectoryPage.tsx', import.meta.url), 'utf8');
  assert.match(web, /aria-label="Найти игрока" type="search"/);
});

test('Android keyboard/inset owners intact with scoped Create nested scrolling, config pinned', () => {
  for (const file of touched) {
    const source = read(file);
    const nested = "nestedScrollEnabled={sheet && Platform.OS === 'android'}";
    if (file === '../src/components/create-game.tsx') {
      assert.equal(source.split(nested).length - 1, 1);
      assert.match(source, /<ScrollView ref=\{scrollRef\} nestedScrollEnabled=\{sheet && Platform\.OS === 'android'\}/);
    }
    assert.doesNotMatch(file === '../src/components/create-game.tsx' ? source.replace(nested, '') : source,
      /Platform\.OS === 'android'|Platform\.OS !== 'ios'|Platform\.select\(/, file);
  }
  const create = read('../src/components/create-game.tsx');
  assert.match(create, /const sheetKeyboardOffset = sheet && Platform\.OS === 'ios' \? windowHeight \* 0\.1 : undefined;/);
  assert.match(create, /<ScreenFrame keyboard header=\{sheet \? undefined : <Header \/>\} keyboardVerticalOffset=\{sheetKeyboardOffset\}>/);
  const ui = read('../src/components/ui.tsx');
  assert.match(ui, /<KeyboardAvoidingView behavior=\{Platform\.OS === 'ios' && keyboard \? 'padding' : undefined\}\s*keyboardVerticalOffset=\{Platform\.OS === 'ios' \? keyboardVerticalOffset : undefined\}/);
  assert.match(ui, /paddingTop: insets\.top, paddingLeft: insets\.left, paddingRight: insets\.right/);
  assert.match(ui, /<Modal transparent visible animationType="none" onRequestClose=\{onClose\} supportedOrientations=\{iosModalOrientations\}/);
  const app = JSON.parse(read('../app.json')) as { expo: { android: { softwareKeyboardLayoutMode: string; package: string } } };
  assert.equal(app.expo.android.softwareKeyboardLayoutMode, 'resize');
  assert.equal(app.expo.android.package, 'ru.gobadminton.mobile.dev');
});

test('iOS shadows: every elevation in scope has matching shadow* props', () => {
  for (const file of ['../app/games/index.tsx', '../app/players/index.tsx'] as const) {
    const source = read(file);
    for (const match of source.matchAll(/elevation:\d+/g)) {
      const around = source.slice(Math.max(0, (match.index ?? 0) - 200), match.index);
      assert.match(around, /shadowColor:colors\.ink,shadowOffset:\{width:0,height:4\},shadowOpacity:0\.12,shadowRadius:12,$/, file);
    }
  }
});
