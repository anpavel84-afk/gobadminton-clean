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

test('Owner #522 Players action dock excludes the list viewport and contains optional Radar map', async () => {
  const players = read('../app/players/index.tsx');
  const ts = await import('typescript'), { runInNewContext } = await import('node:vm');
  const listStart = players.indexOf('<FlatList data=');
  const dockStart = players.indexOf('<View pointerEvents="box-none"', listStart);
  const dockEnd = players.indexOf('</ScreenFrame>', dockStart);
  const list = players.slice(listStart, dockStart);
  const dock = players.slice(dockStart, dockEnd);
  assert.ok(listStart >= 0 && dockStart > listStart && dockEnd > dockStart);
  assert.ok(list.trimEnd().endsWith('/>')); // Dock is a sibling, not scroll content.
  assert.doesNotMatch(players, /floatingEntryHeight|setFloatingEntryHeight/);
  type Element = { type: string; props: Record<string, unknown>; children: Element[] };
  const createElement = (type: string, props: Record<string, unknown> | null, ...children: Element[]): Element =>
    ({ type, props: props ?? {}, children: children.flat().filter(Boolean) });
  const listOpening = list.slice(0, list.indexOf('ListHeaderComponent='));
  const compile = (jsx: string) => ts.transpileModule('const render = () => (' + jsx + '); render;', {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const renderList = runInNewContext(compile(listOpening + '/>'), {
    React: { createElement }, FlatList: 'FlatList', merged: { ordinary: [] },
  }) as () => Element;
  const listProps = renderList().props;
  assert.equal((listProps.style as { flex: number }).flex, 1);
  assert.equal((listProps.contentContainerStyle as { paddingBottom: number }).paddingBottom, 16);
  let swipes = 0;
  for (const active of [false, true]) {
    const renderDock = runInNewContext(compile(dock), {
      React: { createElement }, View: 'View', Pressable: 'Pressable', Label: 'Label', NativeMapButton: 'NativeMapButton',
      window: { width: 360 }, insets: { left: 0, right: 0 }, colors: { ink: '#13221A', card: '#FFFFFF' },
      openSwipeBrowse: () => { swipes++; }, radarState: { activation: { state: active ? 'active' : 'off' } },
    }) as () => Element;
    const tree = renderDock();
    const style = tree.props.style as Record<string, unknown>;
    // No absolute/fixed height: Yoga reserves both scaled buttons' natural height.
    assert.equal(style.position, undefined);
    assert.equal(style.height, undefined);
    assert.equal(style.flexShrink, 0);
    assert.equal(style.paddingTop, 16);
    assert.equal(style.paddingBottom, 16);
    assert.equal(tree.children.length, active ? 2 : 1);
    const swipe = tree.children[0]!;
    assert.equal(swipe.props.accessibilityLabel, 'Свайп — просмотр игроков карточками');
    (swipe.props.onPress as () => void)();
    if (active) assert.equal(tree.children[1]!.type, 'NativeMapButton');
  }
  assert.equal(swipes, 2);
  assert.match(players, /radarState\.activation\?\.state === 'active' && <NativeMapButton/);
  assert.match(read('../components/NativeMapButton.tsx'), />На карте</);
  assert.doesNotMatch(players, /showFloatingSwipe|inlineSwipeBottom/);
});

test('P99 shared map CTA uses the same bounded190 minimum and natural height for Games and active Players',async()=>{
 const ts=await import('typescript'),{runInNewContext}=await import('node:vm');
 const source=read('../components/NativeMapButton.tsx');const body=source.slice(source.indexOf('export function NativeMapButton')).replace('export function','function')+'\nNativeMapButton;';
 type Element={type:string;props:Record<string,unknown>;children:Element[]};const createElement=(type:string,props:Record<string,unknown>|null,...children:Element[]):Element=>({type,props:props??{},children:children.flat().filter(Boolean)});
 let presses=0;
 for(const [width,left,right] of [[393,0,0],[393,24,24],[180,20,20]] as const){
  const render=runInNewContext(ts.transpileModule(body,{compilerOptions:{jsx:ts.JsxEmit.React}}).outputText,{React:{createElement},Pressable:'Pressable',View:'View',Label:'Label',DiscoveryIcon:'Icon',colors:{},useWindowDimensions:()=>({width}),useSafeAreaInsets:()=>({left,right})}) as (p:Record<string,unknown>)=>Element;
  const node=render({accessibilityLabel:'На карте',onPress:()=>presses++}),style=Object.assign({},...(node.props.style as object[]));
  assert.equal(style.minWidth,Math.min(190,width-left-right-32));assert.equal(style.maxWidth,width-left-right-32);assert.equal(style.minHeight,48);assert.equal(style.height,undefined);assert.equal(style.paddingLeft,6);assert.equal(style.paddingRight,16);assert.equal(style.gap,10);
  assert.equal((node.children[0]!.props.style as {width:number}).width,36);assert.equal(node.children[1]!.props.numberOfLines,undefined);assert.equal((node.children[1]!.props.style as {flexShrink:number}).flexShrink,1);(node.props.onPress as ()=>void)();
 }
 assert.equal(presses,3);
 for(const path of ['../app/games/index.tsx','../app/players/index.tsx']){const caller=read(path);const entry=caller.slice(caller.indexOf('<NativeMapButton'),caller.indexOf('/>',caller.indexOf('<NativeMapButton'))+2);assert.ok(entry.startsWith('<NativeMapButton'));assert.doesNotMatch(entry,/minWidth|width:/);}
 assert.match(read('../app/players/index.tsx'),/radarState\.activation\?\.state === 'active' && <NativeMapButton/);
});
