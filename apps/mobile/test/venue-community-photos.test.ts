import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';
import { isCommunityPhotoPage } from '../src/venue-community.ts';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const venueId = '11111111-1111-4111-8111-111111111111';
const commentId = '22222222-2222-4222-8222-222222222222';
const photoId = '33333333-3333-4333-8333-333333333333';
const photoId2 = '44444444-4444-4444-8444-444444444444';

function photo(id: string, overrides: Record<string, unknown> = {}) {
  const resourceVersion = 1;
  return {
    id,
    width: 800,
    height: 600,
    url: `/v1/comments/${commentId}/revisions/${resourceVersion}/photos/${id}`,
    source: {
      commentId,
      parentCommentId: null,
      resourceVersion,
      path: `/v1/comments/${commentId}`,
    },
    ...overrides,
  };
}

function page(items: unknown[], nextCursor: string | null = null) {
  return { venueId, items, nextCursor };
}

test('#598 isCommunityPhotoPage accepts a valid page', () => {
  assert.equal(isCommunityPhotoPage(page([photo(photoId)])), true);
  assert.equal(isCommunityPhotoPage(page(
    Array.from({ length: 24 }, (_, i) => photo(`${i.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`)),
    'opaque-cursor',
  )), true);
});

test('#598 isCommunityPhotoPage rejects invalid pages (negative)', () => {
  assert.equal(isCommunityPhotoPage(page(
    Array.from({ length: 25 }, (_, i) => photo(`${i.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`)),
  )), false);
  assert.equal(isCommunityPhotoPage(page([photo(photoId)], 'cursor-with-short-page')), false);
  assert.equal(isCommunityPhotoPage(page([{
    ...photo(photoId),
    url: `/v1/comments/${commentId}/revisions/1/photos/${photoId2}`,
  }])), false);
  assert.equal(isCommunityPhotoPage(page([{ ...photo(photoId), width: 0 }])), false);
  assert.equal(isCommunityPhotoPage(page([{ ...photo(photoId), width: 1601 }])), false);
  assert.equal(isCommunityPhotoPage(page([photo(photoId), photo(photoId)])), false);
});

test('#598 community photos section always renders header and empty copy', () => {
  const photos = read('../src/components/venue-photos.tsx');
  assert.match(photos, /Фотографии сообщества/);
  assert.match(photos, /Фотографии из публикаций об этой площадке/);
  assert.match(photos, /Пока нет фотографий сообщества\./);
  assert.match(photos, /Не удалось загрузить фотографии\./);
  assert.match(photos, /Ещё фотографии/);
  assert.doesNotMatch(photos, /if \(!photos\.length\) return null/);
  assert.match(photos, /communityPhotos/);
});

test('#598 venue-sheet has no mobile-only empty games block (negative regression)', () => {
  const sheet = read('../src/components/venue-sheet.tsx');
  assert.doesNotMatch(sheet, /На этой площадке пока нет игр/);
  assert.doesNotMatch(sheet, /Будьте первым, кто создаст игру и соберет компанию!/);
});

test('current community photo binds source revision and permits historical venue alias', async () => {
  const { currentPhotoSource } = await import('../src/community-photo-viewer.ts');
  const selected = photo(photoId);
  const comment = {id:commentId,entityKind:'venue',entityId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',parentCommentId:null,body:'Текст',deleted:false,version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',edited:false,mine:false,replyCount:0,author:null,photos:[{id:photoId,width:800,height:600,url:selected.url}]};
  assert.ok(currentPhotoSource(comment,selected));
  assert.equal(currentPhotoSource({...comment,version:2},selected),null);
  assert.equal(currentPhotoSource({...comment,deleted:true,body:null,photos:[]},selected),null);
  assert.equal(currentPhotoSource({...comment,photos:[{...comment.photos[0],width:799}]},selected),null);
  assert.equal(currentPhotoSource({...comment,photos:[{...comment.photos[0],url:'https://example.test/x'}]},selected),null);
  assert.equal(currentPhotoSource({...comment,parentCommentId:venueId},selected),null);
});

test('viewer uses explicit read, revalidates source and fences late completion after close or new selection', async () => {
  const { CommunityPhotoViewer, viewerScopeKey } = await import('../src/community-photo-viewer.ts');
  const first=photo(photoId), second=photo(photoId2);
  const makeComment=(item:ReturnType<typeof photo>)=>({id:commentId,entityKind:'venue',entityId:venueId,parentCommentId:null,body:'Текст',deleted:false,version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',edited:false,mine:false,replyCount:0,author:null,photos:[{id:item.id,width:800,height:600,url:item.url}]});
  const scope={venueId,canonicalVenueId:venueId,actor:{actorId:'a',sessionId:'s',generation:1}};
  const pending: Array<(value:unknown)=>void> = [], reads: string[]=[];
  const viewer = new CommunityPhotoViewer((item,bound)=>{reads.push(`${bound.actor?.actorId}:${item.id}`);return new Promise(resolve=>pending.push(resolve));});
  const a=viewer.open(first,scope);assert.equal(viewer.snapshot().phase,'loading');
  const b=viewer.open(second,scope);pending[0]!(makeComment(first));await a;assert.equal(viewer.snapshot().photo?.id,photoId2);
  pending[1]!(makeComment(second));await b;assert.equal(viewer.snapshot().phase,'ready');assert.equal(viewer.snapshot().scopeKey,viewerScopeKey(scope));
  const source=viewer.source(scope)!;assert.equal(viewer.snapshot().comment,null);pending[2]!(makeComment(second));await source;assert.equal(viewer.snapshot().sourceOpen,true);
  const late=viewer.open(first,scope);viewer.close();pending[3]!(makeComment(first));await late;assert.equal(viewer.snapshot().phase,'closed');
  assert.notEqual(viewerScopeKey(scope),viewerScopeKey({...scope,actor:{...scope.actor,generation:2}}));assert.equal(reads.length,4);
});

test('guest and signed detail adapters construct only validated paths with distinct credential policies', async () => {
  const { createPublicApi } = await import('../src/public-api.ts');
  const { createNativeApi } = await import('../src/native-api.ts');
  const calls:Array<{url:string;init:RequestInit|undefined}>=[];
  const fetcher: typeof fetch = async (input,init) => {calls.push({url:String(input),init});return new Response('{}',{status:200,headers:{'content-type':'application/json'}});};
  await createPublicApi(fetcher).communityDetail(commentId);
  await createNativeApi(fetcher).communityDetail('token',commentId);
  assert.equal(calls.length,2);assert.ok(calls.every(call=>call.url.endsWith(`/v1/comments/${commentId}`)));
  assert.equal(calls[0]!.init?.credentials,'omit');assert.equal(calls[0]!.init?.cache,'no-store');assert.equal((calls[0]!.init?.headers as Record<string,string>).Authorization,undefined);
  assert.equal(calls[1]!.init?.credentials,'omit');assert.equal((calls[1]!.init?.headers as Record<string,string>).Authorization,'Bearer token');
  assert.throws(() => createPublicApi(fetcher).communityDetail('https://example.test'));
  assert.throws(() => createNativeApi(fetcher).communityDetail('token','https://example.test'));
  assert.equal(calls.length,2);
});

test('actual thumbnail callback opens validated photo and close preserves origin focus target', async () => {
  const ts=await import('typescript'), {runInNewContext}=await import('node:vm');
  const {CommunityPhotoViewer,acceptsPhotoPage,readPhotoDetail,viewerScopeKey}=await import('../src/community-photo-viewer.ts');
  const selected=photo(photoId);
  const detail={id:commentId,entityKind:'venue',entityId:venueId,parentCommentId:null,body:'Текст',deleted:false,version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',edited:false,mine:false,replyCount:0,author:null,photos:[{id:photoId,width:800,height:600,url:selected.url}]};
  const raw=read('../src/components/venue-photos.tsx').replace(/^import .*;\n/gm,'').replace('export function VenueCommunityPhotosSection','function VenueCommunityPhotosSection')+'\nglobalThis.Root=VenueCommunityPhotosSection;globalThis.Thumb=CommunityPhotoThumb;';
  const js=ts.transpileModule(raw,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
  // The host renderer intentionally accepts arbitrary React props from the real component.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Elem={type:unknown;props:Record<string,any>};
  const createElement=(type:unknown,props:Record<string,unknown>|null,...children:unknown[]):Elem=>({type,props:{...props,children}});
  const slots:unknown[]=[];let cursor=0,first=true;const effects:Array<()=>void>=[];
  const useState=(initial:unknown)=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?(initial as ()=>unknown)():initial;return [slots[index],(value:unknown)=>{slots[index]=typeof value==='function'?(value as (old:unknown)=>unknown)(slots[index]):value;}];};
  const useRef=(initial:unknown)=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
  const nativeAuth={getSnapshot:()=>({status:'guest',me:null}),subscribe:()=>()=>{},participation:{getSnapshot:()=>({actor:null})},communityDetail:()=>{throw new Error('signed path not expected');}};
  const env={AbortController,React:{createElement,Fragment:'Fragment'},useState,useRef,useCallback:(fn:unknown)=>fn,useEffect:(fn:()=>void)=>{if(first)effects.push(fn);},useLayoutEffect:(fn:()=>void)=>{if(first)effects.unshift(fn);},useSyncExternalStore:(_s:unknown,get:()=>unknown)=>get(),
    Image:'Image',Pressable:'Pressable',View:'View',DiscoverySheet:'DiscoverySheet',Label:'Label',OutlineButton:'OutlineButton',colors:{secondary:'s',paper:'p'},styles:{card:{},subtitle:{}},API_ORIGIN:'https://test',nativeAuth,CommunityPhotoViewer,acceptsPhotoPage,readPhotoDetail,viewerScopeKey,useVenueCommunity:()=>({state:{actor:null}}),publicApi:{communityPhotos:async()=>page([selected]),communityDetail:async()=>detail}};
  runInNewContext(js,env);
  const Root=(env as typeof env & {Root:(props:unknown)=>Elem}).Root;const Thumb=(env as typeof env & {Thumb:(props:unknown)=>Elem}).Thumb;
  const render=()=>{cursor=0;return Root({venueId});};
  const walk=(node:unknown):Elem[]=>{if(Array.isArray(node))return node.flatMap(walk);if(!node || typeof node!=='object' || !('type' in node))return [];const e=node as Elem;return [e,...(e.props.children??[]).flatMap(walk)];};
  render();first=false;for(const effect of effects)effect();await new Promise(resolve=>setImmediate(resolve));
  const root=render(), thumb=walk(root).find(x=>x.type===Thumb);assert.ok(thumb);
  const pressable=Thumb(thumb.props);const focusNode={focus:()=>{}};pressable.props.ref.current=focusNode;pressable.props.onPress();await new Promise(resolve=>setImmediate(resolve));
  const open=render(),sheet=walk(open).find(x=>x.type==='DiscoverySheet');assert.ok(sheet);assert.equal(sheet.props.visible,true);assert.equal(sheet.props.returnFocusRef.current,focusNode);
  assert.ok(walk(open).some(x=>x.type==='Image' && x.props.source?.uri===`https://test${selected.url}`));
  sheet.props.onClose();assert.equal(render().props.children.some((x:Elem)=>x?.type==='DiscoverySheet' && x.props.visible),false);
});

test('signed detail refusal never falls back to public transport', async () => {
  const {readPhotoDetail}=await import('../src/community-photo-viewer.ts');
  const scope={venueId,canonicalVenueId:venueId,actor:{actorId:'actor',sessionId:'session',generation:3}};
  let guest=0,signed=0;const denied=new Error('private');
  const ports={guest:async()=>{guest++;return {};},signed:async()=>{signed++;throw denied;}};
  await assert.rejects(readPhotoDetail(photo(photoId),scope,new AbortController().signal,ports),denied);
  assert.equal(signed,1);assert.equal(guest,0);
  await readPhotoDetail(photo(photoId),{...scope,actor:null},new AbortController().signal,ports);
  assert.equal(guest,1);assert.equal(signed,1);
});

test('page continuity refuses changed canonical, repeated cursors and duplicate append', async () => {
  const {acceptsPhotoPage}=await import('../src/community-photo-viewer.ts');
  const first=photo(photoId), next=photo(photoId2);
  const validPage=(items:typeof first[],nextCursor:string|null=null)=>({venueId,items,nextCursor});
  assert.equal(acceptsPhotoPage(validPage([next]),[first],venueId,'cursor',new Set()),true);
  assert.equal(acceptsPhotoPage({...validPage([next]),venueId:commentId},[first],venueId,'cursor',new Set()),false);
  assert.equal(acceptsPhotoPage(validPage([first]),[first],venueId,'cursor',new Set()),false);
  assert.equal(acceptsPhotoPage(validPage([next],'cursor'),[first],venueId,'cursor',new Set()),false);
  assert.equal(acceptsPhotoPage(validPage([next],'old'),[first],venueId,'cursor',new Set(['old'])),false);
});

test('actual gallery callbacks advance once and restart only invalid pagination', async () => {
  const ts=await import('typescript'), {runInNewContext}=await import('node:vm');
  const {CommunityPhotoViewer,acceptsPhotoPage,readPhotoDetail,viewerScopeKey}=await import('../src/community-photo-viewer.ts');
  const {PublicApiError,createPublicApi}=await import('../src/public-api.ts');
  const all=Array.from({length:25},(_,i)=>photo(`${(i+1).toString(16).padStart(8,'0')}-3333-4333-8333-333333333333`));
  const detail={id:commentId,entityKind:'venue',entityId:venueId,parentCommentId:null,body:'test',deleted:false,version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',edited:false,mine:false,replyCount:0,author:null,photos:all.slice(22).map(({source: _source,...p})=>p)};
  const raw=read('../src/components/venue-photos.tsx').replace(/^import .*;\n/gm,'').replace('export function VenueCommunityPhotosSection','function VenueCommunityPhotosSection')+'\nglobalThis.Root=VenueCommunityPhotosSection;globalThis.Thumb=CommunityPhotoThumb;';
  const js=ts.transpileModule(raw,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
  // The host exercises the production callbacks without claiming native rendering.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Elem={type:unknown;props:Record<string,any>};
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  function mount(mode:'ok'|'canonical'|'409'|'network'|'deferred') {
    const slots:unknown[]=[];let cursor=0,first=true;const effects:Array<()=>void>=[], reads:Array<string|undefined>=[];let detailReads=0, guest=true;
    let complete:((value:unknown)=>void)|undefined;
    const useState=(initial:unknown)=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?(initial as ()=>unknown)():initial;return [slots[i],(v:unknown)=>{slots[i]=typeof v==='function'?(v as (old:unknown)=>unknown)(slots[i]):v;}];};
    const useRef=(initial:unknown)=>{const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];};
    const nativeAuth={getSnapshot:()=>({status:guest?'guest':'loading',me:null}),subscribe:()=>()=>{},participation:{getSnapshot:()=>({actor:null})},communityDetail:()=>{throw new Error('signed path not expected');}};
    const env={AbortController,React:{createElement:(type:unknown,props:Record<string,unknown>|null,...children:unknown[]):Elem=>({type,props:{...props,children}}),Fragment:'Fragment'},useState,useRef,useCallback:(fn:unknown)=>fn,useEffect:(fn:()=>void)=>{if(first)effects.push(fn);},useLayoutEffect:(fn:()=>void)=>{if(first)effects.unshift(fn);},useSyncExternalStore:(_s:unknown,get:()=>unknown)=>get(),
      Image:'Image',Pressable:'Pressable',View:'View',DiscoverySheet:'DiscoverySheet',Label:'Label',OutlineButton:'OutlineButton',colors:{secondary:'s',paper:'p'},styles:{card:{},subtitle:{}},API_ORIGIN:'https://test',nativeAuth,CommunityPhotoViewer,acceptsPhotoPage,readPhotoDetail,viewerScopeKey,PublicApiError,useVenueCommunity:()=>({state:{actor:null}}),
      publicApi:{communityPhotos:async(id:string,c:string|undefined)=>{reads.push(c);if(!c)return page(all.slice(0,24),'page2');if(mode==='409')return createPublicApi(async()=>new Response('{}',{status:409})).communityPhotos(id,c);if(mode==='network')throw new Error('offline');if(mode==='deferred')return new Promise(resolve=>{complete=resolve;});return {venueId:mode==='canonical'?commentId:venueId,items:[all[24]],nextCursor:null};},communityDetail:async()=>{detailReads++;return detail;}}};
    runInNewContext(js,env);const Root=(env as typeof env & {Root:(props:unknown)=>Elem}).Root;const Thumb=(env as typeof env & {Thumb:(props:unknown)=>Elem}).Thumb;
    const render=()=>{cursor=0;return Root({venueId});};
    const walk=(n:unknown):Elem[]=>{if(Array.isArray(n))return n.flatMap(walk);if(!n || typeof n!=='object' || !('type' in n))return [];const e=n as Elem;return [e,...(e.props.children??[]).flatMap(walk)];};
    const button=(title:string)=>{const e=walk(render()).find(x=>(x.type==='OutlineButton' && x.props.title===title || x.type==='Pressable' && x.props.accessibilityLabel===title));assert.ok(e,title);e.props.onPress();};
    return {reads,nav(){return walk(render()).filter(x=>x.type==='Pressable' && ['Предыдущее фото','Следующее фото','Повторить загрузку'].includes(x.props.accessibilityLabel));},retireActor(){guest=false;},get detailReads(){return detailReads;},async open(){render();first=false;for(const e of effects)e();await flush();const thumb=walk(render()).filter(x=>x.type===Thumb).at(-1);assert.ok(thumb);Thumb(thumb.props).props.onPress();await flush();},button,close(){const sheet=walk(render()).find(x=>x.type==='DiscoverySheet');assert.ok(sheet);sheet.props.onClose();},finish(){assert.ok(complete);complete({venueId,items:[all[24]],nextCursor:null});},image(){return walk(render()).find(x=>x.type==='Image')?.props.source?.uri;},visible(){return walk(render()).find(x=>x.type==='DiscoverySheet')?.props.visible;}};
  }
  const success=mount('ok');await success.open();const nav=success.nav();assert.deepEqual(nav.map(e=>e.props.accessibilityLabel),['Предыдущее фото','Следующее фото']);for(const e of nav){assert.equal(e.props.accessibilityRole,'button');assert.ok(e.props.style.minWidth>=48 && e.props.style.minHeight>=48);}assert.equal(nav[0]!.props.disabled,false);success.button('Следующее фото');await flush();assert.equal(success.image(),`https://test${all[24]!.url}`);assert.equal(success.detailReads,2);
  const more=mount('ok');await more.open();more.button('Ещё фотографии');await flush();assert.equal(more.image(),`https://test${all[23]!.url}`);assert.equal(more.detailReads,1);
  const late=mount('deferred');await late.open();late.button('Следующее фото');late.close();late.finish();await flush();assert.equal(late.visible(),false);assert.equal(late.detailReads,1);
  const changed=mount('deferred');await changed.open();changed.button('Следующее фото');changed.button('Предыдущее фото');await flush();changed.finish();await flush();assert.equal(changed.image(),`https://test${all[22]!.url}`);assert.equal(changed.detailReads,2);
  const retired=mount('deferred');await retired.open();retired.button('Следующее фото');retired.retireActor();retired.finish();await flush();assert.equal(retired.detailReads,1);
  for(const mode of ['canonical','409'] as const){const h=mount(mode);await h.open();h.button('Следующее фото');await flush();assert.equal(h.visible(),false);assert.equal(h.image(),undefined);assert.deepEqual(h.reads,[undefined,'page2']);h.button('Обновить фотографии');await flush();assert.deepEqual(h.reads,[undefined,'page2',undefined]);}
  const network=mount('network');await network.open();network.button('Следующее фото');await flush();assert.equal(network.visible(),true);assert.equal(network.image(),`https://test${all[23]!.url}`);network.button('Повторить загрузку');await flush();assert.deepEqual(network.reads,[undefined,'page2','page2']);
});
