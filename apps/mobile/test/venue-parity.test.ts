import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';
import {
  VENUE_ILLUSTRATION_BADGE,
  VENUE_ILLUSTRATION_KEYS,
  venueCoverChoice,
  venueIllustrationIndex,
  venueIllustrationKey,
} from '../src/venue-illustration.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const asset = (name: string) => fileURLToPath(new URL(`../assets/${name}`, import.meta.url));

test('#597 illustration choice is deterministic per venue and photo wins over illustration', () => {
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  assert.equal(venueIllustrationIndex(a), venueIllustrationIndex(a));
  assert.equal(venueIllustrationKey(a), VENUE_ILLUSTRATION_KEYS[venueIllustrationIndex(a)]);
  assert.ok(VENUE_ILLUSTRATION_KEYS.includes(venueIllustrationKey(a)));
  assert.notEqual(venueIllustrationKey(a), venueIllustrationKey(b));
  const photo = `/v1/media/venue-covers/${'a'.repeat(64)}.png`;
  assert.deepEqual(venueCoverChoice(a, photo), { kind: 'photo', url: photo });
  assert.deepEqual(venueCoverChoice(a, null), { kind: 'illustration', key: venueIllustrationKey(a) });
});

test('#597–#602 source assertions for Group B1 parity defects', () => {
  const detail = read('../src/components/venue-detail.tsx');
  const sheet = read('../src/components/venue-sheet.tsx');
  const cover = read('../src/components/venue-cover.tsx');
  const map = read('../app/games/map.tsx');
  const games = read('../app/games/index.tsx');
  const players = read('../app/players/index.tsx');
  const radar = read('../src/components/radar-controls.tsx');
  const provenance = read('../assets/provenance.json');

  assert.match(cover, /VENUE_ILLUSTRATION_BADGE/);
  assert.match(cover, /\{VENUE_ILLUSTRATION_BADGE\}/);
  assert.match(detail, /VenueCover/);
  assert.doesNotMatch(detail, /Нет изображения/);
  assert.doesNotMatch(detail, /Нет доступных изображений площадки/);
  assert.doesNotMatch(detail, /Нет данных/);
  assert.match(detail, /Создать игру на этой площадке →/);
  assert.match(detail, /align="left"/);
  assert.match(sheet, /Создать игру на этой площадке →/);
  assert.match(sheet, /align="left"/);
  // Old expectation pinned the mobile-only empty-games block; web mobile omits it (#598).
  assert.doesNotMatch(sheet, /На этой площадке пока нет игр/);
  assert.doesNotMatch(sheet, /Будьте первым, кто создаст игру и соберет компанию!/);
  assert.doesNotMatch(sheet, /Нет доступных игр по выбранным условиям/);
  assert.doesNotMatch(sheet, /Обновить расписание/);

  assert.doesNotMatch(map, /Обновить площадки/);
  assert.match(map, /RadarControls compact/);

  assert.match(games, /Пока нет игр/);
  assert.doesNotMatch(games, /Игр пока нет/);
  assert.match(games, /Соберите своих на площадке — создайте игру/);
  assert.match(games, /mapEntryHeight \+ 32/);

  assert.match(players, /pointerEvents="box-none"/);
  assert.match(players, /useState<string \| null>\(routeContext\?\.filters\.cityId \?\? null\)/);
  assert.match(players, /Все города/);
  assert.match(radar, /Включить Radar/);
  assert.match(radar, /Radar включён/);

  for (const file of ['hand-v1.webp', 'pair-v1.webp', 'shuttles-v1.webp', 'racket-v1.webp', 'badminton-courts.jpg']) {
    assert.ok(provenance.includes(file), file);
    assert.ok(readFileSync(asset(file)).byteLength > 0, file);
  }
  assert.equal(VENUE_ILLUSTRATION_BADGE, 'Иллюстрация');
});

test('P99 compact address ellipsizes with full accessibility and media collapse remains outside gallery responders',async()=>{
 const ts=await import('typescript'),{runInNewContext}=await import('node:vm'),gestures=await import('../src/venue-gestures.ts'),{safeCatalogSource}=await import('../src/venues.ts');
 const source=read('../src/components/venue-detail.tsx');type Node={type:string;props:Record<string,unknown>;children:unknown[]};
 const createElement=(type:string,props:Record<string,unknown>|null,...children:unknown[]):Node=>({type,props:props??{},children:children.flat().filter(Boolean)});
 const nodes=(n:unknown):Node[]=>{if(!n||typeof n!=='object'||!('children'in n))return [];const v=n as Node;return [v,...v.children.flatMap(nodes)];};
 const context={...gestures,React:{createElement,Fragment:'Fragment'},View:'View',Pressable:'Pressable',Label:'Label',Image:'Image',VenueCover:'VenueCover',VenueMediaSurface:'VenueMediaSurface',VenueImageCredits:'Credits',CompactSourceLink:'Source',VenueGallery:'Gallery',VenueFacts:'Facts',PublicLink:'PublicLink',NativeVenueCommunity:'Community',styles:{card:{}},colors:{},API_ORIGIN:'https://dev.gobadminton.ru',safeCatalogSource,useCallback:(fn:unknown)=>fn,useState:(v:unknown)=>[v,()=>{}],useRef:(v:unknown)=>({current:v}),useEffect:()=>{},useMemo:(fn:()=>unknown)=>fn(),useResource:()=>({state:{status:'ready',data:{state:'empty'}}}),communitySummaryResourceKey:(id:string)=>id,compactSummaryPhase:()=> 'empty',useVenueMedia:()=>({selected:null,setSelected:()=>{}}),PanResponder:{create:()=>({panHandlers:{galleryResponder:true}})}};
 const render=(name:string,end:string)=>runInNewContext(ts.transpileModule(source.slice(source.indexOf('export function '+name),source.indexOf(end,source.indexOf('export function '+name))).replace('export function','function')+'\n'+name+';',{compilerOptions:{jsx:ts.JsxEmit.React}}).outputText,context) as (props:Record<string,unknown>)=>Node;
 const gallery=[{id:'one',url:'/v1/media/venue-gallery/one.png',credit:{kind:'photo',text:'Источник фото',url:null}},{id:'two',url:'/v1/media/venue-gallery/two.png',credit:{kind:'photo',text:'Источник фото2',url:null}}];
 const venue={id:'11111111-1111-4111-8111-111111111111',cityId:'city',timezone:'Europe/Moscow',name:'Площадка',address:'Очень длинный полный адрес площадки с корпусом и строением',gallery,mainImage:null,catalogSource:null,description:'Описание сохранено',contacts:[]};
 const preview=render('VenuePreview','export function VenueDetail')({venue,games:[],onOpen:()=>{},selected:{id:'two',url:gallery[1]!.url},onSelectMedia:()=>{}});
 const address=nodes(preview).find(n=>n.type==='Label'&&n.children.includes(venue.address))!;assert.equal(address.props.numberOfLines,1);assert.equal(address.props.ellipsizeMode,'tail');assert.equal(address.props.accessibilityLabel,venue.address);const row=nodes(preview).find(n=>n.type==='Pressable')!;assert.equal((row.props.style as {minHeight:number}).minHeight,112);
 const expanded=render('VenueContent','function CompactSourceLink')({venue,mapSheet:true,selected:null,onSelectMedia:()=>{}});const full=nodes(expanded).find(n=>n.type==='Label'&&n.children.includes(venue.address))!;assert.equal(full.props.numberOfLines,undefined);assert.ok(nodes(expanded).some(n=>n.children.includes(venue.description)));
 const close={type:'X',props:{},children:[]};const galleryTree=render('VenueGallery','/** Standalone detail')({venue,mapSheet:true,selected:{id:'two',url:gallery[1]!.url},onSelect:()=>{},closeControl:close});const host=nodes(galleryTree).find(n=>n.children.includes(close))!;assert.equal(host.props.galleryResponder,undefined);assert.ok(host.children.some(n=>!!n&&typeof n==='object'&&'props'in n&&(n as Node).props.galleryResponder===true));assert.ok(!nodes(host.children[0]).includes(close));const media=nodes(galleryTree).find(n=>n.type==='VenueMediaSurface')!;assert.equal(media.props.item,gallery[1]);assert.ok(nodes(galleryTree).some(n=>n.type==='Credits'));
});
test('P99 only map contacts use outlined icon rows; actual safe URL and error callbacks remain unchanged',async()=>{
 const ts=await import('typescript'),{runInNewContext}=await import('node:vm'),source=read('../src/components/venue-detail.tsx');const body=source.slice(source.indexOf('function PublicLink'),source.indexOf('/** Media surface'))+'\nPublicLink;';
 type Node={type:string;props:Record<string,unknown>;children:unknown[]};const createElement=(type:string,props:Record<string,unknown>|null,...children:unknown[]):Node=>({type,props:props??{},children:children.flat().filter(Boolean)});const nodes=(n:unknown):Node[]=>{if(!n||typeof n!=='object'||!('children'in n))return [];const v=n as Node;return [v,...v.children.flatMap(nodes)];};
 for(const url of ['tel:+79990000000','https://venue.example.test/contacts']){
  let failed=false;const launched:string[]=[];const textButton={minHeight:44};const end=()=>{};
  const render=runInNewContext(ts.transpileModule(body,{compilerOptions:{jsx:ts.JsxEmit.React}}).outputText,{React:{createElement,Fragment:'Fragment'},View:'View',Pressable:'Pressable',Label:'Label',Svg:'Svg',Path:'Path',Circle:'Circle',Ellipse:'Ellipse',colors:{ink:'#000'},styles:{textButton},useState:()=>[failed,(v:boolean)=>failed=v],Linking:{openURL:(value:string)=>{launched.push(value);return Promise.reject(Error('synthetic launch refusal'));}}}) as (p:Record<string,unknown>)=>Node;
  const props={url,label:'Полное название контакта',contactRow:true,onControlTouchEnd:end};const tree=render(props),buttons=nodes(tree).filter(n=>n.type==='Pressable');assert.equal(buttons.length,1);assert.deepEqual(launched,[]);const button=buttons[0]!,style=(button.props.style as (v:unknown)=>Record<string,unknown>[])({pressed:false})[0]!;assert.equal(style.minHeight,44);assert.equal(style.borderWidth,1);assert.equal(style.flexDirection,'row');const label=nodes(tree).find(n=>n.type==='Label'&&n.children.includes(props.label))!;assert.equal((label.props.style as {textAlign:string}).textAlign,'left');assert.equal(label.props.numberOfLines,undefined);assert.equal(nodes(tree).filter(n=>n.type==='Svg').length,1);assert.equal(nodes(tree).some(n=>n.children.includes('↗')),!url.startsWith('tel:'));
  assert.equal(button.props.onPressOut,end);(button.props.onPress as ()=>void)();await new Promise(r=>setImmediate(r));assert.deepEqual(launched,[url]);assert.ok(nodes(render(props)).some(n=>n.props.accessibilityRole==='alert'));const plain=render({...props,contactRow:false});const plainButton=nodes(plain).find(n=>n.type==='Pressable')!;assert.equal((plainButton.props.style as (v:unknown)=>unknown[])({pressed:false})[0],textButton);assert.equal(nodes(plain).some(n=>n.type==='Svg'),false);
 }
 assert.match(source,/<PublicLink key=\{link.url\} \{\.\.\.link\} contactRow onControlTouch=/);
});
