import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { createHash } from 'node:crypto';
import { colors, interaction, motionPolicy, primaryLabelStyle, primarySurface, typography } from '../src/theme.ts';
import { brandMarkXml } from '../assets/brand-mark.ts';
import { settlementLabel, gameTime } from '../src/presentation.ts';
import { game } from './fixtures.ts';
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
test('native packaging permits explicit foreground Radar only and blocks unused template permissions', () => {
  const config = JSON.parse(read('../app.json')).expo;
  for (const permission of [
    'android.permission.RECORD_AUDIO',
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
    'android.permission.SYSTEM_ALERT_WINDOW',
    'android.permission.VIBRATE',
  ]) {
    assert.ok(config.android.blockedPermissions.includes(permission), `${permission} must be blocked`);
  }
  assert.ok(!config.android.blockedPermissions.includes('android.permission.INTERNET'));
  assert.deepEqual(config.android.permissions, []);
  assert.ok(config.plugins.includes('expo-router'));
  for (const permission of ['ACCESS_FINE_LOCATION','ACCESS_COARSE_LOCATION']) {
    assert.ok(!config.android.blockedPermissions.includes(`android.permission.${permission}`));
  }
  assert.equal(JSON.parse(read('../package.json')).dependencies['expo-location'],'58.0.22');
  const location = config.plugins.filter((plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-location');
  assert.equal(location.length,1);
  assert.deepEqual(location[0][1], {
    locationWhenInUsePermission: 'GoBadminton использует ваше примерное местоположение для поиска ближайших игроков только при явно включённом Radar, пока приложение открыто.',
    locationAlwaysPermission:false, locationAlwaysAndWhenInUsePermission:false, motionUsagePermission:false, locationFullAccuracyPermission:false,
    isIosBackgroundLocationEnabled:false, isAndroidBackgroundLocationEnabled:false, isAndroidForegroundServiceEnabled:false, isAndroidMotionActivityEnabled:false,
  });

});
test('native icon and technical splash bind the approved product icon with exact bytes', () => {
  const config = JSON.parse(read('../app.json')).expo;
  assert.equal(config.icon, './assets/icon.png');
  const splash = config.plugins.find((plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen');
  assert.equal(splash?.[1].image, './assets/icon.png');
  const icon = readFileSync(new URL(`../${config.icon}`, import.meta.url));
  assert.equal(icon.byteLength, 13670);
  const sha = createHash('sha256').update(icon).digest('hex');
  assert.equal(sha, '76469bebd216158794f6c39643b143ba4f6d16886cd326297146bb5d46d835cd');
  assert.equal(JSON.parse(read('../assets/provenance.json')).assets['icon.png'], sha);
});
test('every primary state uses pure black, opaque labels; native target sizes', () => {
  assert.equal(colors.purple, '#7945DE'); assert.equal(colors.lime, '#A7F447');
  assert.equal(primaryLabelStyle.color, '#000000'); assert.equal(primaryLabelStyle.opacity, 1);
  for (const [disabled, pressed] of [[false, false], [false, true], [true, false], [true, true]]) {
    const style = primarySurface(disabled!, pressed!);
    assert.equal(style.opacity, 1); assert.ok(style.minHeight >= 52);
    if (disabled) { assert.equal(style.backgroundColor, '#C9DDB1'); assert.equal(style.borderColor, '#8B9C78'); }
  }
  assert.ok(interaction.minHeight >= 48 && interaction.minWidth >= 48);
  const ui = read('../src/components/ui.tsx');
  assert.match(ui, /style=\{primaryLabelStyle\}/);
  assert.match(ui, /accessibilityState=\{\{ disabled \}\}/);
});
test('approved assets retain exact bytes and SVG renders with SvgXml, one brand label', () => {
  const assets: Record<string, string> = JSON.parse(read('../assets/provenance.json')).assets;
  for (const [file, sha] of Object.entries(assets)) {
    const data = readFileSync(new URL(`../assets/${file}`, import.meta.url));
    assert.equal(createHash('sha256').update(data).digest('hex'), sha);
  }
  assert.equal(brandMarkXml, read('../assets/go-badminton.svg'));
  const ui = read('../src/components/ui.tsx');
  assert.match(ui, /<SvgXml xml=\{brandMarkXml\}/);
  assert.equal((ui.match(/accessibilityLabel="GoBadminton"/g) ?? []).length, 1);
});
test('native font/scaling/safe area/keyboard and static Reduce Motion wiring', () => {
  assert.equal(JSON.parse(read('../app.json')).expo.ios.supportsTablet, false);
  assert.equal(typography.fontFamily, 'Onest'); assert.equal(typography.allowFontScaling, true);
  const ui = read('../src/components/ui.tsx');
  assert.match(ui, /paddingBottom: insets.bottom \+ 24/);
  assert.match(ui, /paddingTop: insets.top/);
  assert.match(ui, /paddingLeft: insets.left, paddingRight: insets.right/);
  assert.ok(ui.indexOf('{header &&') < ui.indexOf('export function Page('));
  assert.match(ui, /KeyboardAvoidingView/);
  assert.match(ui, /flexGrow: 1/);
  assert.doesNotMatch(ui, /maxFontSizeMultiplier|Animated\./);
  assert.deepEqual(motionPolicy, { orbitAnimated: false, arrivalAnimated: false, shimmerAnimated: false });
  const hooks = read('../src/hooks.ts');
  assert.match(hooks, /AccessibilityInfo.isReduceMotionEnabled/);
  assert.match(hooks, /addEventListener\('reduceMotionChanged'/);
  assert.match(read('../app/_layout.tsx'), /loadAsync\(\{ Onest: require\('\.\.\/assets\/onest.ttf'\)/);
});
test('story shortcuts on every step, direct details bypass entry, city selection remains outside request states', () => {
  const story = read('../app/story.tsx');
  assert.match(story, /title="Пропустить" onPress=\{finish\}/);
  assert.match(story, /title="Продолжить гостем" onPress=\{finish\}/);
  assert.match(story, /router.replace\('\/city'\)/);
  const details = read('../app/games/[id].tsx');
  assert.doesNotMatch(details, /usePreferences|Redirect|storyCompleted/);
  assert.match(details, /publicApi.game\(id, signal\)/);
  const catalog = read('../app/games/index.tsx');
  const content = catalog.slice(catalog.indexOf('return <ScreenFrame'));
  assert.ok(catalog.includes('<FlatList'));
  assert.doesNotMatch(catalog, /<ScrollView|<Hero|TrajectoryArtwork/);
  assert.doesNotMatch(read('../app/city.tsx'), /<Hero|TrajectoryArtwork/);
  assert.ok(content.includes('accessibilityLabel="Выбрать другой город"'));
  assert.ok(content.indexOf('accessibilityLabel="Выбрать другой город"') < content.indexOf("state.status === 'loading'"));
});
test('conditions use server counts, timezone and external price terms without implying a free game', () => {
  assert.equal(settlementLabel(game), 'Без тренерского сбора');
  assert.match(gameTime(game), /18:00/);
  assert.match(gameTime(game), /Europe\/Moscow/);
  const fixed = { ...game, settlement: { mode: 'external', purpose: 'trainer_fee', priceStatus: 'fixed',
    priceUnit: 'per_player_per_session', priceMinor: '150050', currency: 'RUB', terms: '' } } as const;
  assert.equal(settlementLabel(fixed), '1500.50 RUB / игрока за занятие');
});

test('native navigation/version source binds canonical WEB order and paths while owners stay above Stack', () => {
  assert.equal(JSON.parse(read('../app.json')).expo.android.versionCode, 106);
  const nav = read('../src/components/main-navigation.tsx');
  const paths = read('../../web/src/components/consumer/nav-icon-paths.tsx');
  for (const section of ['games', 'players', 'mine', 'messages']) {
    const block = paths.slice(paths.indexOf(`  ${section}: <>`)).split('</>')[0]!;
    for (const path of block.matchAll(/d="([^"]+)"/g)) assert.ok(nav.includes(`d="${path[1]}"`));
  }
  assert.ok(nav.indexOf("path: '/games'") < nav.indexOf("path: '/players'"));
  assert.ok(nav.indexOf("path: '/players'") < nav.indexOf("path: '/my-games'"));
  assert.doesNotMatch(nav, /path: '\/profile'|maxFontSizeMultiplier|allowFontScaling=\{false\}/);
  assert.ok(nav.indexOf("path: '/my-games'") < nav.indexOf("path: '/messages'"));
  assert.match(nav, /width: 30,height: 3/);
  assert.match(nav, /selected \? colors.limeSoft/);
  const layout = read('../app/_layout.tsx');
  assert.match(layout, /<AuthProvider><RadarProvider><VenueCommunityProvider><GameCommentsProvider><FriendshipsProvider><MessagesOwner><StartupShell(?:[^>]|=>)*><MainNavigation><Stack/);
  assert.match(layout, /<\/MainNavigation><\/StartupShell><\/MessagesOwner><\/FriendshipsProvider><\/GameCommentsProvider><\/VenueCommunityProvider><\/RadarProvider><\/AuthProvider>/);
  const owners = layout.slice(layout.indexOf('<PreferencesProvider>'), layout.indexOf('</PreferencesProvider>'));
  assert.ok(owners.length > 0);
  assert.doesNotMatch(owners, /key=/);
  assert.match(nav, /paddingBottom: insets.bottom/);
});

test('cold cover does not measure the Onest wordmark before font registration', async () => {
  const ts = await import('typescript'), { runInNewContext } = await import('node:vm');
  const source = read('../src/components/ui.tsx');
  const code = source.slice(source.indexOf('export function BrandLockup('), source.indexOf('export function PrimaryButton('))
    .replace('export function', 'function');
  type Element = { type: string; props: Record<string, unknown>; children: Array<Element | string> };
  const createElement = (type: string, props: Record<string, unknown> | null, ...children: Element[]): Element =>
    ({ type, props: props ?? {}, children: children.flat().filter(Boolean) });
  const js = ts.transpileModule(code + '\nBrandLockup;', {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const render = runInNewContext(js, {
    React: { createElement }, View: 'View', Text: 'Text', SvgXml: 'SvgXml',
    styles: { brand: {}, mark: {}, brandName: { fontFamily: 'Onest' } }, colors, brandMarkXml,
  }) as (props: { launch?: boolean; light?: boolean; wordmarkReady?: boolean }) => Element;
  const find = (root: Element, type: string): Element[] => [
    ...(root.type === type ? [root] : []),
    ...root.children.flatMap(child => typeof child === 'object' ? find(child, type) : []),
  ];
  // Loading and font-error cover states retain the approved SVG and accessible label,
  // but create no custom-family Text that could populate native fallback-width caches.
  for (const phase of ['loading', 'error']) {
    const tree = render({ light: true, wordmarkReady: false });
    assert.equal(tree.props.accessibilityLabel, 'GoBadminton', phase);
    assert.equal(find(tree, 'SvgXml').length, 1, phase);
    assert.equal(find(tree, 'Text').length, 0, phase);
  }
  for (const props of [{ light: true, wordmarkReady: true }, { light: true }]) {
    const texts = find(render(props), 'Text');
    assert.deepEqual(texts.map(text => text.children.join('')), ['Go', 'Badminton']);
    assert.deepEqual(texts.map(text => (text.props.style as Array<{ fontWeight?: string }>)[1]!.fontWeight), ['700', '500']);
    assert.ok(texts.every(text => text.props.allowFontScaling === false));
  }
  assert.equal(find(render({ launch: true, wordmarkReady: false }), 'Text').length, 0);
  const layout = read('../app/_layout.tsx');
  assert.match(layout, /wordmarkReady=\{font === 'ready'\}/);
  assert.match(layout, /key=\{font === 'ready' \? 'brand-onest' : 'brand-fallback'\}/);
});


test('native email ADD remains explicit beside REMOVE and two-proof CHANGE',()=>{
  const profile=read('../app/profile.tsx');
  assert.match(profile,/title="Подтвердить и подключить email" onPress=/);
  assert.match(profile,/value=\{emailCode\} onChangeText=\{value=>setEmailCode/);
  assert.match(profile,/setEmailCode\(''\);setEmailAddress\(''\);void auth.cancelEmailUnlink\?\.\(\);void auth.cancelEmailLink/);
  assert.match(profile,/title="Изменить email"/);
  assert.match(profile,/auth\.chooseEmailChange\(item\.methodId!/);
  for(const name of ['issueEmailChange','verifyEmailChange','resendEmailChange','cancelEmailChange'])assert.ok(profile.includes(name));
  const api=read('../src/native-api.ts');
  for(const name of ['emailLinkIssue','emailLinkStatus','emailLinkResend','emailLinkVerify'])assert.ok(api.includes(name));
  assert.doesNotMatch(api,/emailLink(?:Remove|Change|Unlink)/);
  assert.equal(JSON.parse(read('../app.json')).expo.android.versionCode,106);
});

test('public HTTPS detail filters are exactly fixed DEV prefixes beside unchanged callback', () => {
  const config = JSON.parse(read('../app.json')).expo;
  assert.deepEqual(config.android.intentFilters, [
    { action: 'VIEW', autoVerify: true, data: [{ scheme: 'https', host: 'dev.gobadminton.ru', path: '/auth/native/callback' }], category: ['BROWSABLE', 'DEFAULT'] },
    ...['games', 'players'].map(kind => ({ action: 'VIEW', autoVerify: true, data: [{ scheme: 'https', host: 'dev.gobadminton.ru', pathPrefix: `/${kind}/` }], category: ['BROWSABLE', 'DEFAULT'] })),
  ]);
});

test('native email REMOVE retains separate intentional confirm beside CHANGE and unchanged release counter',()=>{
 const profile=read('../app/profile.tsx');assert.match(profile,/title="Отключить email" onPress=\{\(\)=>auth.chooseEmailUnlink\(item.methodId!\)\}/);
 assert.match(profile,/title="Да, отключить email" onPress=\{\(\)=>void auth.confirmEmailUnlink\(\)\}/);
 assert.match(profile,/Повторить ту же операцию отключения email/);
 const api=read('../src/native-api.ts');assert.match(api,/emailUnlink:.*request\('\/me\/auth-methods\/email','DELETE'/);assert.doesNotMatch(api,/email(?:Unlink|Link)Change/);
 const contracts=read('../../../packages/contracts/openapi.json');assert.match(contracts,/native-email-unlink-v1/);
});
