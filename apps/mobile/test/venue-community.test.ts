import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {URL as NodeURL} from 'node:url';
import {CommunityError, parseOwn, parsePage, parseSummaries, freezePacket, parseReceipt, commentText} from '../src/venue-community.ts';
import type {Comment, Query, Action, Packet} from '../src/venue-community.ts';
import {VenueCommunityCoordinator} from '../src/venue-community-coordinator.ts';
import {sendVenuePhotoEdit} from '../src/venue-edit-photo-send.ts';
import type {CommunityPorts} from '../src/venue-community-coordinator.ts';
import {createNativeApi} from '../src/native-api.ts';
import {createPublicApi} from '../src/public-api.ts';
const venue = '00000000-0000-4000-8000-000000000001', canonical = '00000000-0000-4000-8000-000000000002';
const rootId = '00000000-0000-4000-8000-000000000003', replyId = '00000000-0000-4000-8000-000000000004';
const photoId = '00000000-0000-4000-8000-000000000005', actor = {actorId:'actor',sessionId:'session',generation:1};
const scope = {venueId:venue,canonicalVenueId:canonical}, stamp = '2026-11-15T12:00:00Z';
const summary = {venueId:venue,canonicalVenueId:canonical,state:'empty',average:null,count:0};
const own = (version = 0) => ({summary,own:{venueId:venue,canonicalVenueId:canonical,value:version ? 4 : null,version,withdrawn:false,moderationState:'clear',allowedActions:{upsert:!version,update:!!version,withdraw:!!version}}});
const row = (overrides: Partial<Comment> = {}): Comment => ({id:rootId,entityKind:'venue',entityId:canonical,parentCommentId:null,body:'Question',deleted:false,version:1,createdAt:stamp,updatedAt:stamp,edited:false,mine:true,replyCount:0,author:{displayName:'Игрок',publicPlayerId:null,profilePublic:false,avatar:{uploadedUrl:null,providerUrl:null}},photos:[],...overrides});
const page = (q: Query, items = [row()], nextCursor: string | null = null) => ({entityKind:'venue',entityId:canonical,parentCommentId:q.parentCommentId,items,nextCursor,visibleCount:items.length,canCreate:true});
const deferred = <T,>() => { let resolve!: (value:T)=>void; let reject!: (error:unknown)=>void; const promise = new Promise<T>((r,j) => {resolve=r;reject=j;});return {promise,resolve,reject}; };
async function fixture() {
  let serial = 10, writes = 0;
  const packets: unknown[] = [];
  const ports: CommunityPorts = {summary:async()=>({items:[summary]}),guestComments:async(q:Query)=>({...page(q),canCreate:false,items:[row({mine:false})]}),own:async()=>own(),comments:async(q:Query)=>page(q),
    send:async(p:Parameters<typeof parseReceipt>[1]) => { writes++;packets.push(p);return {...own(1),own:{...own(1).own,value:4}}; },random:()=>`00000000-0000-4000-8000-${String(serial++).padStart(12,'0')}`};
  const owner = new VenueCommunityCoordinator(ports); owner.setActor(actor); owner.open(venue);await owner.refresh();
  return {owner,ports,packets,writes:()=>writes};
}
test('actual zero own version, bounded ratings/versions, canonical aliases and unavailable differ from empty',()=>{
  assert.equal(parseOwn(own(),venue).own!.version,0);
  assert.equal(parseSummaries({items:[summary]},venue).canonicalVenueId,canonical);
  assert.throws(()=>parseOwn({...own(),own:{...own().own,version:-1}},venue));
  assert.throws(()=>parseOwn({...own(),own:{...own().own,value:6}},venue));
  assert.throws(()=>parseSummaries({items:[{...summary,venueId:canonical}]},venue));
  assert.throws(()=>parseSummaries({items:[{...summary,state:'unavailable',count:0}]},venue));
  assert.equal(commentText(' 😀\n Text '),'😀\n Text'); assert.equal([...commentText('😀'.repeat(1000))].length,1000);
  assert.throws(()=>commentText('😀'.repeat(1001)));
});
test('family page proves origin aliases, validates parent/order/cursor and revision-bound photos; raw provider discarded',()=>{
  const q:Query = {venueId:venue,parentCommentId:null,order:'asc',cursor:null};
  const r = row({entityId:venue,photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`}]});
  assert.equal(parsePage(page(q,[r]),scope,q).items[0]!.entityId,venue);
  for (const bad of [{...r,parentCommentId:replyId},{...r,photos:[{...r.photos[0],url:'https://evil.test/pixel'}]},{...r,deleted:true}]) assert.throws(()=>parsePage(page(q,[bad as Comment]),scope,q));
  assert.throws(()=>parsePage({...page(q),entityId:replyId},scope,q));
  assert.throws(()=>parsePage({...page(q),nextCursor:'\n'},scope,q));
  const raw = {...r,author:{displayName:'Public',profilePublic:true,publicPlayerId:photoId,avatar:{uploadedUrl:null,providerUrl:'https://provider.test/private'}}};
  assert.equal(parsePage(page(q,[raw as unknown as Comment]),scope,q).items[0]!.author!.avatar.providerUrl,null);
});
test('immutable exact photo retention and receipt binding, version, tombstone and masked body',()=>{
  const c = row({photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`}]});
  const p = freezePacket(actor,scope,{kind:'edit',comment:c,text:'Changed'},replyId);
  c.photos.length=0;assert.deepEqual(p.body.photoIds,[photoId]);assert.equal(p.body.expectedVersion,1);assert.ok(Object.isFrozen(p.action));
  const receipt = row({version:2,body:'Ch*****',photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/2/photos/${photoId}`}]});
  assert.equal((parseReceipt(receipt,p) as Comment).body,'Ch*****');
  for (const bad of [{...receipt,version:1},{...receipt,entityId:venue},{...receipt,id:replyId},{...receipt,mine:false},{...receipt,photos:[]}]) assert.throws(()=>parseReceipt(bad,p));
  const deletion=freezePacket(actor,scope,{kind:'delete',comment:row()},replyId);
  assert.equal((parseReceipt(row({version:2,deleted:true,body:null}),deletion) as Comment).deleted,true);
  assert.throws(()=>freezePacket(actor,scope,{kind:'delete',comment:row({parentCommentId:replyId})},replyId));
});
test('selected venue/current actor fences stale GET and clears drafts/current authority; collapse retains unknown packet',async()=>{
  const {owner,ports,writes}=await fixture();owner.setDraft('root','unsent');
  const delayed=deferred<unknown>();ports.own=()=>delayed.promise;
  const reading=owner.loadOwn();owner.setActor(null);delayed.resolve(own(8));await reading;
  assert.equal(owner.getSnapshot().own,null);assert.deepEqual(owner.getSnapshot().drafts,{});assert.equal(writes(),0);
  owner.setActor(actor);ports.own=async()=>own();await owner.refresh();
  ports.send=async()=>{throw new CommunityError('network');};
  const p=owner.review({kind:'upsert',value:4,expectedVersion:0})!;assert.ok(p);await owner.commit(p.key);
  assert.equal(owner.getSnapshot().operations[0]!.status,'unknown');owner.detach();owner.open(venue);await owner.refresh();
  assert.equal(owner.getSnapshot().operations[0]!.packet,p);assert.equal(owner.getSnapshot().operations[0]!.status,'unknown');
  owner.open(replyId);await owner.refresh();assert.equal(owner.getSnapshot().own,null);assert.deepEqual(owner.getSnapshot().operations,[]);
});
test('failed ACK stays UNKNOWN; GET does not settle; explicit reconciliation uses same frozen key and cannot repaint old receipt',async()=>{
  const {owner,ports,packets}=await fixture();let calls=0;
  ports.send=async p=>{packets.push(p);calls++;return calls===1 ? {malformed:true} : {...own(1),own:{...own(1).own,value:4,moderationState:'withheld'}};};
  const p=owner.review({kind:'upsert',value:4,expectedVersion:0})!;await owner.commit(p.key);
  await owner.refresh();assert.equal(owner.getSnapshot().operations[0]!.status,'unknown');assert.equal(calls,1);
  ports.own=async()=>({...own(9),own:{...own(9).own,value:2,allowedActions:{upsert:false,update:false,withdraw:false},moderationState:'withheld'}});
  await owner.reconcile(p.key);assert.equal(calls,2);assert.equal(packets[0],packets[1]);
  assert.equal(owner.getSnapshot().operations[0]!.status,'confirmed');assert.equal(owner.getSnapshot().own!.own!.version,9);assert.equal(owner.canRate(),false);
});
test('pagination retains all pages/order/cursors, rejects cross-root replies; root edit rights and withholding authoritative',async()=>{
  const {owner,ports}=await fixture();
  ports.comments=async q=>q.parentCommentId ? page(q,[row({id:replyId,parentCommentId:q.parentCommentId})]) : q.cursor ? page(q,[row({id:replyId,createdAt:'2026-11-15T13:00:00Z'})]) : page(q,[row()],'next');
  await owner.loadThread(null);await owner.loadThread(null,true);assert.equal(owner.getSnapshot().roots.pages.length,2);
  await owner.refresh();assert.equal(owner.getSnapshot().roots.pages.length,2);
  await owner.loadThread(rootId);assert.equal(owner.getSnapshot().replies[rootId]!.pages[0]!.page.items[0]!.id,replyId);
  ports.comments=async q=>page(q,[row({id:replyId,parentCommentId:photoId})]);await owner.loadThread(rootId);
  assert.equal(owner.getSnapshot().replies[rootId]!.phase,'error');
  ports.own=async()=>({...own(3),own:{...own(3).own,moderationState:'withheld',allowedActions:{upsert:false,update:false,withdraw:false}}});await owner.loadOwn();
  assert.equal(owner.canRate(),false);assert.equal(owner.review({kind:'upsert',value:5,expectedVersion:3}),null);
});
test('true pending followed by actor rotation cannot ACK into a new actor; refusal preserves unsent draft',async()=>{
  const {owner,ports}=await fixture(), delayed=deferred<unknown>();ports.send=()=>delayed.promise;
  owner.setDraft('root','Question');const p=owner.review({kind:'create',text:'Question',parentCommentId:null,parentEntityId:canonical})!;
  const writing=owner.commit(p.key);owner.setActor({...actor,generation:2});delayed.resolve(row());await writing;
  assert.equal(owner.getSnapshot().operations.length,0);assert.deepEqual(owner.getSnapshot().drafts,{});
  await owner.refresh();owner.setDraft('root','Keep this');ports.send=async()=>{throw new CommunityError('refused',422,'PUBLIC_TEXT_CONTENT_REJECTED');};
  const rejected=owner.review({kind:'create',text:'Keep this',parentCommentId:null,parentEntityId:canonical})!;await owner.commit(rejected.key);
  assert.equal(owner.getSnapshot().drafts.root,'Keep this');assert.equal(owner.getSnapshot().operations[0]!.status,'refused');
});
test('anonymous summary has no credentials; selected native ports have no guest fallback and exact report subject/key',async()=>{
  const seen:{url:string;init:RequestInit}[]=[];
  const fetcher:typeof fetch=async(url,init)=>{seen.push({url:String(url),init:init!});return new Response(JSON.stringify({items:[summary]}));};
  const pub=createPublicApi(fetcher), api=createNativeApi(fetcher);await pub.communitySummary(venue);
  assert.equal(seen[0]!.init.credentials,'omit');assert.deepEqual(seen[0]!.init.headers,{Accept:'application/json'});
  const action:Action={kind:'report',report:{targetKind:'venue_community',subjectKind:'venue_comment',venueId:venue,commentId:replyId,expectedVersion:7,reasonCode:'spam',detail:'private'}};
  const p=freezePacket(actor,scope,action,photoId);await api.communityMutation('opaque',p);
  assert.equal(seen[1]!.url,'https://dev.gobadminton.ru/v1/reports');assert.equal((seen[1]!.init.headers as Record<string,string>)['Idempotency-Key'],photoId);
  assert.deepEqual(JSON.parse(seen[1]!.init.body as string),p.body);assert.equal(p.body.commentId,replyId);
  const invalid=createNativeApi(async()=>new Response('{}',{status:401}));await assert.rejects(invalid.communityComments('bad',{venueId:venue,parentCommentId:null,cursor:null,order:'asc'}));
});
test('compact VenuePreview/maps are exact pinned bytes; community follows schedule and keyboard is owned by actual hosts',()=>{
  const read=(p:string)=>readFileSync(new NodeURL(p,import.meta.url),'utf8');
  const maps=read('../src/maps.ts');assert.equal(createHash('sha256').update(maps).digest('hex'),'03f9a6058be168cf108cd8260d40a5810abc7a60c3e36193fb7870ae1cc92136');
  const detail=read('../src/components/venue-detail.tsx'), sheet=read('../src/components/venue-sheet.tsx');
  const community=read('../src/components/venue-community.tsx');
  // Accepted-base hosts: compact preview has no UGC; expanded VenueContent places community after schedule twice.
  assert.equal((detail.match(/<NativeVenueCommunity /g)??[]).length,2);
  const preview=detail.slice(detail.indexOf('export function VenuePreview'));
  assert.equal(preview.includes('NativeVenueCommunity'),false);
  assert.match(detail,/\{\s*schedule\s*\}\s*\n\s*<NativeVenueCommunity /);
  assert.match(detail,/\{\s*schedule \?\? <Schedule venue=\{venue\} \/>\s*\}\s*\n\s*<NativeVenueCommunity /);
  // Sheet keeps sticky Create + keyboardShouldPersistTaps; dialog keyboard is Page-owned in community UI.
  assert.match(sheet,/keyboardShouldPersistTaps="handled"/);
  assert.match(sheet,/returnFocusRef/);
  assert.match(sheet,/PrimaryButton title="Создать игру на этой площадке →"/);
  assert.doesNotMatch(preview,/NativeVenueCommunity/);
  assert.match(community,/<Page keyboard/);
  // VC-UX1..5 composition: tombstone without author header; separate rating openers; long-text gate; compact order; single aggregate star.
  assert.match(community,/c\.deleted \? <Label>Комментарий удалён<\/Label>/);
  assert.ok(community.indexOf('c.deleted ? <Label>Комментарий удалён</Label>') < community.indexOf('c.author?.avatar.uploadedUrl'));
  assert.match(community,/withdrawTrigger/);
  assert.match(community,/ownReportTrigger/);
  assert.match(community,/aggregateReportTrigger/);
  assert.match(community,/text\.length > 220 \|\| text\.split\('\\n'\)\.length > 4/);
  assert.match(community,/DiscoverySheet visible=\{orderOpen\}/);
  assert.match(community,/DiscoveryChip key=\{value\} title=\{label\} selected=\{s\.order === value\}/);
  assert.doesNotMatch(community,/title=\{`\$\{s\.order === 'asc' \? '✓ ' : ''\}Сначала старые`\}/);
  assert.match(community,/>★<\/Label>/);
  assert.doesNotMatch(community,/>★★★★★<\/Label>/);
  assert.equal((community.match(/value <= \(s\.selected \?\? 0\) \? '★' : '☆'/g)??[]).length,1);
});

test('edit owner resumes unsent text after detach/reopen and cancel/reopen without trusting a supplied cached row',async()=>{
  const {owner,ports,writes}=await fixture();
  assert.equal(owner.beginEdit(rootId),true);owner.setDraft(`edit:${rootId}`,'Unsent 😀\nsecond line');
  owner.setDraft('root','Separate root draft');owner.setDraft(replyId,'Separate reply draft');
  owner.detach();owner.open(venue);await owner.refresh();
  assert.equal(owner.beginEdit(rootId),true);assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],'Unsent 😀\nsecond line');
  // Cancelling the editor has no discard command; another beginEdit resumes even an empty draft.
  owner.setDraft(`edit:${rootId}`,'');assert.equal(owner.beginEdit(rootId),true);assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],'');
  const loading=deferred<unknown>();ports.comments=()=>loading.promise;const reading=owner.loadThread(null);
  assert.equal(owner.beginEdit(rootId),false);assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],'');
  loading.resolve(page({venueId:venue,parentCommentId:null,order:'asc',cursor:null}));await reading;
  assert.equal(owner.beginEdit(rootId),true);assert.equal(owner.getSnapshot().drafts.root,'Separate root draft');
  assert.equal(owner.getSnapshot().drafts[replyId],'Separate reply draft');assert.equal(writes(),0);
});
test('authoritative revision, deletion, private access, permissions and actor generation retire incompatible edit text',async()=>{
  const {owner,ports}=await fixture();
  const draft=()=>{assert.equal(owner.beginEdit(rootId),true);owner.setDraft(`edit:${rootId}`,'Private unsent draft');};
  draft();ports.comments=async q=>page(q,[row({version:2,body:'Published revision',updatedAt:'2026-11-15T14:00:00Z'})]);await owner.loadThread(null);
  assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],undefined);assert.ok(owner.getSnapshot().editNotice);
  assert.equal(owner.beginEdit(rootId),true);assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],'Published revision');
  owner.setDraft(`edit:${rootId}`,'Do not retain');ports.comments=async q=>page(q,[row({deleted:true,body:null,version:3})]);await owner.loadThread(null);
  assert.equal(owner.beginEdit(rootId),false);assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],undefined);
  ports.comments=async q=>page(q);await owner.loadThread(null);draft();
  ports.comments=async q=>({...page(q),canCreate:false});await owner.loadThread(null);
  assert.equal(owner.beginEdit(rootId),false);assert.deepEqual(owner.getSnapshot().drafts,{});
  ports.comments=async q=>page(q);await owner.loadThread(null);draft();
  ports.comments=async()=>{throw new CommunityError('private',404);};await owner.loadThread(null);
  assert.deepEqual(owner.getSnapshot().drafts,{});assert.equal(owner.beginEdit(rootId),false);
  ports.comments=async q=>page(q);await owner.refresh();draft();owner.setActor({...actor,generation:2});await owner.refresh();
  assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],undefined);assert.equal(owner.beginEdit(rootId),true);
  assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],'Question');
});
test('confirmed masked edit clears only its draft and retains authoritative photos and unrelated drafts',async()=>{
  const {owner,ports}=await fixture();
  const original=row({photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`}]});
  const other=row({id:replyId,createdAt:'2026-11-15T13:00:00Z'});
  ports.comments=async q=>page(q,[original,other]);await owner.loadThread(null);
  assert.equal(owner.beginEdit(replyId),true);owner.setDraft(`edit:${replyId}`,'Unrelated edit');
  assert.equal(owner.beginEdit(rootId),true);owner.setDraft(`edit:${rootId}`,'Changed text');
  owner.setDraft('root','Unrelated root');owner.setDraft(replyId,'Unrelated reply');
  const receipt=row({version:2,body:'Ch*****',photos:[{...original.photos[0]!,url:`/v1/comments/${rootId}/revisions/2/photos/${photoId}`}]});
  ports.send=async()=>receipt;
  const p=owner.review({kind:'edit',comment:owner.rows()[0]!,text:owner.getSnapshot().drafts[`edit:${rootId}`]!})!;
  assert.deepEqual(p.body.photoIds,[photoId]);await owner.commit(p.key);
  assert.equal(owner.getSnapshot().operations[0]!.status,'confirmed');assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],undefined);
  assert.equal(owner.getSnapshot().drafts.root,'Unrelated root');assert.equal(owner.getSnapshot().drafts[replyId],'Unrelated reply');
  assert.equal(owner.getSnapshot().drafts[`edit:${replyId}`],'Unrelated edit');
});
test('removing a published venue photo is staged until explicit save and is bound to the exact edit revision',async()=>{
  const {owner,ports}=await fixture();
  const secondId='00000000-0000-4000-8000-000000000006';
  const photo=(id:string,v=1)=>({id,width:400,height:300,url:`/v1/comments/${rootId}/revisions/${v}/photos/${id}`});
  const original=row({body:null,photos:[photo(photoId),photo(secondId)]});
  ports.comments=async q=>page(q,[original]);await owner.loadThread(null);
  assert.equal(owner.beginEdit(rootId),true);assert.equal(owner.getSnapshot().drafts[`edit:${rootId}`],'');
  const current=owner.rows()[0]!,selection=[secondId];
  const action:Action={kind:'edit',comment:current,text:'',photoIds:selection};
  let sends=0;ports.send=async()=>{sends++;return row({body:null,version:2,photos:[photo(secondId,2)]});};
  const cancelled=owner.review(action)!;assert.ok(cancelled);owner.cancelReview(cancelled.key);
  assert.equal(sends,0);assert.deepEqual(owner.rows()[0]!.photos.map(p=>p.id),[photoId,secondId]);
  const packet=owner.review(action)!;assert.ok(packet);selection.length=0;
  assert.deepEqual(packet.body,{expectedVersion:1,text:'',photoIds:[secondId]});
  assert.throws(()=>freezePacket(actor,scope,{kind:'edit',comment:current,text:'',photoIds:[]},replyId));
  assert.throws(()=>freezePacket(actor,scope,{kind:'edit',comment:current,text:'ok',photoIds:[replyId]},replyId));
  assert.throws(()=>freezePacket(actor,scope,{kind:'edit',comment:current,text:'ok',photoIds:[secondId,secondId]},replyId));
  await owner.commit(packet.key);assert.equal(sends,1);assert.equal(owner.getSnapshot().operations.at(-1)!.status,'confirmed');
  assert.throws(()=>parseReceipt(row({version:2,body:null,photos:[photo(photoId,2)]}),packet));
});
test('photo edit UNKNOWN never auto-replays and actor or revision changes retire the edit authority',async()=>{
  const {owner,ports}=await fixture();
  const original=row({photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`}]});
  ports.comments=async q=>page(q,[original]);await owner.loadThread(null);assert.equal(owner.beginEdit(rootId),true);
  const current=owner.rows()[0]!,action:Action={kind:'edit',comment:current,text:'Question',photoIds:[]};let calls=0;
  ports.send=async()=>{calls++;throw new CommunityError('network');};
  const packet=owner.review(action)!;await owner.commit(packet.key);assert.equal(calls,1);assert.equal(owner.unresolved()[0]!.status,'unknown');
  await owner.refresh();assert.equal(calls,1);assert.equal(owner.unresolved()[0]!.packet,packet);
  owner.setActor({...actor,sessionId:'new-session',generation:2});await owner.refresh();
  assert.equal(owner.review(action),null);assert.equal(owner.unresolved().length,0);assert.equal(calls,1);
  assert.equal(owner.beginEdit(rootId),true);
  ports.comments=async q=>page(q,[row({version:2,body:'Changed',updatedAt:'2026-11-15T14:00:00Z'})]);await owner.loadThread(null);
  assert.equal(owner.review(action),null);assert.equal(calls,1);
});
test('paginated UNKNOWN edit/delete/reply stays reachable with frozen context after venue return omits target; retry is exact and explicit',async()=>{
  for (const kind of ['edit','delete','reply'] as const) {
    const {owner,ports}=await fixture();let omit=false;
    const target=row({id:replyId,createdAt:'2026-11-15T13:00:00Z'});
    ports.summary=async requested=>({items:[{...summary,venueId:requested,canonicalVenueId:requested===venue ? canonical : photoId}]});
    ports.own=async requested=>({...own(),summary:{...summary,venueId:requested,canonicalVenueId:requested===venue ? canonical : photoId},
      own:{...own().own,venueId:requested,canonicalVenueId:requested===venue ? canonical : photoId}});
    ports.comments=async q=>q.venueId!==venue ? {...page(q,[]),entityId:photoId} : q.parentCommentId ? page(q,[]) : q.cursor ? page(q,omit ? [] : [target]) : page(q,[row()],omit ? null : 'next');
    await owner.loadThread(null);await owner.loadThread(null,true);await owner.loadThread(replyId);
    // Authorized edit/delete compare serialized parsed current rows; raw fixture author-field order differs.
    const current=owner.rows().find(c=>c.id===replyId)!;
    const action:Action=kind==='edit' ? {kind:'edit',comment:current,text:'Unsent exact 😀\nedit'}
      : kind==='delete' ? {kind:'delete',comment:current} : {kind:'create',parentCommentId:replyId,parentEntityId:canonical,text:'Exact reply'};
    const sent:Packet[]=[];const lost=deferred<unknown>();
    ports.send=(p,permit)=>{assert.equal(permit(),true);sent.push(p);return lost.promise;};
    const p=owner.review(action)!;assert.ok(p);const immutable=JSON.stringify(p), context=owner.getSnapshot().operations[0]!.context;
    assert.ok(Object.isFrozen(context));assert.equal(context.target,'Комментарий · Игрок');
    if (kind==='delete') assert.match(context.consequence!,/Ответы в ветке сохранятся/);
    else assert.equal(context.text,kind==='edit' ? 'Unsent exact 😀\nedit' : 'Exact reply');
    const writing=owner.commit(p.key);assert.equal(owner.unresolved()[0]!.status,'pending');assert.equal(owner.busy(),true);
    await owner.reconcile(p.key);assert.equal(sent.length,1);
    lost.reject(new CommunityError('network'));await writing;
    omit=true;owner.detach();owner.open(canonical);await owner.refresh();assert.deepEqual(owner.unresolved(),[]);
    owner.open(venue);await owner.refresh();assert.equal(owner.rows().some(c=>c.id===replyId),false);
    assert.equal(owner.unresolved()[0]!.context,context);assert.equal(owner.unresolved()[0]!.status,'unknown');assert.equal(owner.canReconcile(p.key),true);
    assert.equal(owner.busy(),true);assert.equal(sent.length,1);await owner.refresh();assert.equal(sent.length,1);
    ports.send=async next=>{sent.push(next);return {malformed:true};};await owner.reconcile(p.key);
    assert.equal(owner.unresolved()[0]!.status,'unknown');assert.equal(sent.length,2);
    ports.send=async next=>{sent.push(next);return kind==='delete' ? {...current,version:2,deleted:true,body:null}
      : kind==='edit' ? {...current,version:2,body:'Masked edit'} : row({id:photoId,parentCommentId:replyId,body:'Masked reply'});};
    await owner.reconcile(p.key);assert.equal(owner.getSnapshot().operations[0]!.status,'confirmed');assert.deepEqual(owner.unresolved(),[]);
    for (const packet of sent) {assert.equal(packet,p);assert.equal(JSON.stringify(packet),immutable);}
    assert.deepEqual(p.actor,actor);assert.deepEqual(p.scope,scope);
  }
});
test('UNKNOWN report freezes reason/detail beyond dialog loss; revoked permission and actor rotation cannot replay or expose history',async()=>{
  const {owner,ports}=await fixture();const sent:Packet[]=[];
  ports.send=async p=>{sent.push(p);throw new CommunityError('network');};
  const action:Action={kind:'report',report:{targetKind:'venue_community',subjectKind:'venue_comment',venueId:venue,commentId:rootId,expectedVersion:1,reasonCode:'harassment',detail:'Exact report detail'}};
  const p=owner.review(action)!;await owner.commit(p.key);action.report.detail='Dialog cleared';
  owner.detach();owner.open(venue);await owner.refresh();
  assert.equal(owner.unresolved()[0]!.context.detail,'Exact report detail');assert.equal(owner.unresolved()[0]!.context.reason,'Оскорбления / давление');
  assert.equal(owner.unresolved()[0]!.context.target,'Комментарий · Игрок');assert.equal(sent.length,1);
  ports.comments=async()=>{throw new CommunityError('private',404);};await owner.loadThread(null);
  assert.equal(owner.canReconcile(p.key),false);await owner.reconcile(p.key);assert.equal(sent.length,1);
  assert.equal(owner.unresolved()[0]!.status,'unknown');
  ports.comments=async q=>page(q);await owner.refresh();assert.equal(owner.canReconcile(p.key),true);
  owner.setActor({...actor,generation:2});await owner.refresh();assert.deepEqual(owner.unresolved(),[]);
  assert.deepEqual(owner.getSnapshot().operations,[]);await owner.reconcile(p.key);assert.equal(sent.length,1);
});
test('actor/session/generation/logout during pending success or rejection retires frozen context; late response and same-id reentry do not resurrect',async()=>{
  for (const outcome of ['success','rejection'] as const) {
    for (const change of ['generation','session','logout','reentry'] as const) {
      const {owner,ports}=await fixture();
      const sent:Packet[]=[];const gate=deferred<unknown>();
      ports.send=(p,permit)=>{assert.equal(permit(),true);sent.push(p);return gate.promise;};
      const p=owner.review({kind:'create',text:'Private draft that must retire',parentCommentId:null,parentEntityId:canonical})!;
      const writing=owner.commit(p.key);assert.equal(owner.unresolved()[0]!.status,'pending');
      assert.equal(owner.unresolved()[0]!.context.text,'Private draft that must retire');
      if (change==='generation') owner.setActor({...actor,generation:2});
      else if (change==='session') owner.setActor({...actor,sessionId:photoId,generation:2});
      else if (change==='logout') owner.setActor(null);
      else { owner.setActor(null); owner.setActor({...actor,sessionId:photoId,generation:2}); }
      assert.deepEqual(owner.unresolved(),[]);assert.deepEqual(owner.getSnapshot().operations,[]);
      if (outcome==='success') gate.resolve(row({id:photoId,body:'Ch*****'}));
      else gate.reject(new CommunityError('network'));
      await writing;
      assert.deepEqual(owner.unresolved(),[]);assert.deepEqual(owner.getSnapshot().operations,[]);
      assert.equal(sent.length,1);await owner.reconcile(p.key);assert.equal(sent.length,1);
      if (change!=='logout') {
        owner.setActor({...actor,sessionId:change==='session'||change==='reentry'?photoId:actor.sessionId,generation:2});
        await owner.refresh();
        assert.deepEqual(owner.unresolved(),[]);assert.deepEqual(owner.getSnapshot().operations,[]);
        await owner.reconcile(p.key);assert.equal(sent.length,1);
      }
    }
  }
});

test('#522 reply photo sends only on explicit press and keeps immutable UNKNOWN bound to actor and parent', async () => {
  const {owner, ports} = await fixture();
  ports.comments = async q => page(q, q.parentCommentId ? [] : [row()]);
  await owner.loadThread(rootId);
  const {sendVenuePhotoReply} = await import('../src/venue-reply-photo-send.ts');
  const pending = deferred<unknown>();
  const sends: Packet[] = [];
  ports.send = p => { sends.push(p); return pending.promise; };
  const binding = {actor, venueId:venue, canonicalVenueId:canonical, parentId:rootId, parentEntityId:canonical};
  const ids = [photoId];
  const photos = {checking:false, canSend:()=>true, takeReadyIds:()=>ids, recheckExpiry:()=>{}};
  let remembered = '';
  assert.equal(sends.length, 0); // staging alone performs no comment write
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, ()=>{}, () => false), false);
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, (key) => {remembered=key;}, () => true), true);
  assert.equal(sends.length, 1);
  assert.equal(sends[0]!.key, remembered);
  assert.deepEqual(sends[0]!.body, {text:'', photoIds:[photoId], parentCommentId:rootId});
  ids[0] = replyId;
  assert.deepEqual(sends[0]!.body.photoIds, [photoId]);
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, ()=>{}, () => true), false);
  pending.reject(new Error('network unknown'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(owner.getSnapshot().operations[0]!.status, 'unknown');
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, ()=>{}, () => true), false);
  owner.setActor({...actor, generation:2});
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, ()=>{}, () => true), false);
  assert.equal(sends.length, 1);
});

test('#522 reply photo confirmed only on its original parent; cancelled, foreign venue and expired drafts do not send', async () => {
  const {owner, ports} = await fixture();
  ports.comments = async q => page(q, q.parentCommentId ? [] : [row()]);
  await owner.loadThread(rootId);
  const {sendVenuePhotoReply} = await import('../src/venue-reply-photo-send.ts');
  const sends: Packet[] = [];
  ports.send = async p => {sends.push(p);return row({id:replyId,parentCommentId:rootId,body:null});};
  const binding = {actor, venueId:venue, canonicalVenueId:canonical, parentId:rootId, parentEntityId:canonical};
  let remembered = '';
  const photos = {checking:false, canSend:()=>true, takeReadyIds:()=>[photoId], recheckExpiry:()=>{}};
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, ()=>{}, () => false), false);
  assert.equal(sendVenuePhotoReply(owner, {...binding, venueId:canonical}, '', photos, ()=>{}, () => true), false);
  assert.equal(sendVenuePhotoReply(owner, {...binding, parentId:replyId}, '', photos, ()=>{}, () => true), false);
  let expired = 0;
  assert.equal(sendVenuePhotoReply(owner, binding, '', {...photos,takeReadyIds:()=>[],recheckExpiry:()=>{expired++;}}, ()=>{}, () => true), false);
  assert.equal(expired, 1);
  assert.equal(sends.length, 0);
  assert.equal(sendVenuePhotoReply(owner, binding, '', photos, key => {remembered=key;}, () => true), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends.length, 1);
  assert.equal(owner.getSnapshot().operations.find(o => o.packet.key === remembered)?.status, 'confirmed');
  assert.deepEqual(sends[0]!.body, {text:'',photoIds:[photoId],parentCommentId:rootId});
});

test('#522 reply photo preserves a canonical-family parent origin and rejects foreign origin', async () => {
  const {owner, ports} = await fixture();
  ports.comments = async q => page(q, q.parentCommentId ? [] : [row({entityId:venue})]);
  await owner.loadThread(null);
  await owner.loadThread(rootId);
  const {sendVenuePhotoReply} = await import('../src/venue-reply-photo-send.ts');
  const sends: Packet[] = [];
  ports.send = async p => {sends.push(p);return row({id:replyId,parentCommentId:rootId,entityId:venue});};
  const photos = {checking:false,canSend:()=>true,takeReadyIds:()=>[photoId],recheckExpiry:()=>{}};
  const binding = {actor,venueId:venue,canonicalVenueId:canonical,parentId:rootId,parentEntityId:venue};
  assert.equal(sendVenuePhotoReply(owner, {...binding,parentEntityId:canonical}, 'Reply', photos, ()=>{},()=>true), false);
  assert.equal(sendVenuePhotoReply(owner, {...binding,parentId:replyId}, 'Reply', photos, ()=>{},()=>true), false);
  assert.equal(sends.length, 0);
  assert.equal(sendVenuePhotoReply(owner, binding, 'Reply', photos, ()=>{},()=>true), true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sends.length, 1);
  assert.equal((sends[0]!.action as {parentEntityId: string}).parentEntityId, venue);
  assert.deepEqual(sends[0]!.body, {text:'Reply',photoIds:[photoId],parentCommentId:rootId});
  assert.equal(owner.getSnapshot().operations[0]!.status, 'confirmed');
});


test('root edit stages a new photo without comment writes and explicit save binds retained and staged receipts',async()=>{
  const {owner,ports}=await fixture(), added='00000000-0000-4000-8000-000000000006';
  const photo=(id:string,v=1)=>({id,width:400,height:300,url:`/v1/comments/${rootId}/revisions/${v}/photos/${id}`});
  ports.comments=async q=>page(q,[row({photos:[photo(photoId)]})]);await owner.loadThread(null);
  assert.equal(owner.beginEdit(rootId),true);const current=owner.rows()[0]!;
  const stage={id:added,venueId:canonical,status:'ready' as const,version:1,expiresAt:'2099-01-01T00:00:00Z',width:200,height:200,previewPath:`/v1/me/venue-photo-submissions/${added}/content`};
  let calls=0;const observed:Packet[]=[];ports.send=async p=>{calls++;observed.push(p);return row({version:2,photos:[photo(photoId,2),photo(added,2)]});};
  const model={takeReadyReceipts:()=>[stage]},context={actor,venueId:venue,canonicalVenueId:canonical,comment:current};
  assert.equal(calls,0); // staging and cancellation do not send a comment command
  assert.equal(sendVenuePhotoEdit(owner,context,'Question',[photoId],model),true);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
  assert.deepEqual(observed[0]!.body,{expectedVersion:1,text:'Question',photoIds:[photoId,added]});
  assert.equal(owner.getSnapshot().operations.at(-1)?.status,'confirmed');
});

test('root edit refuses stale, foreign and unavailable stages and retires actor-bound edits',async()=>{
  const {owner,ports}=await fixture(), added='00000000-0000-4000-8000-000000000006';
  assert.equal(owner.beginEdit(rootId),true);const current=owner.rows()[0]!;let sends=0;ports.send=async()=>{sends++;throw new Error('unexpected');};
  const context={actor,venueId:venue,canonicalVenueId:canonical,comment:current};
  const stage={id:added,venueId:canonical,status:'ready' as const,version:1,expiresAt:'2099-01-01T00:00:00Z',width:200,height:200,previewPath:`/v1/me/venue-photo-submissions/${added}/content`};
  assert.equal(sendVenuePhotoEdit(owner,context,'Question',[],{takeReadyReceipts:()=>null}),false);
  assert.equal(sendVenuePhotoEdit(owner,context,'Question',[],{takeReadyReceipts:()=>[{...stage,venueId:venue}]}),false);
  assert.equal(sendVenuePhotoEdit(owner,context,'Question',[],{takeReadyReceipts:()=>[{...stage,expiresAt:'2000-01-01T00:00:00Z'}]}),false);
  const five=Array.from({length:5},(_,i)=>({...stage,id:`00000000-0000-4000-8000-${String(i+20).padStart(12,'0')}`,previewPath:`/v1/me/venue-photo-submissions/00000000-0000-4000-8000-${String(i+20).padStart(12,'0')}/content`}));
  assert.equal(sendVenuePhotoEdit(owner,context,'Question',[],{takeReadyReceipts:()=>five}),false);
  owner.setActor({...actor,sessionId:'different',generation:2});await owner.refresh();
  assert.equal(sendVenuePhotoEdit(owner,context,'Question',[],{takeReadyReceipts:()=>[stage]}),false);assert.equal(sends,0);
  assert.equal(owner.beginEdit(rootId),true);
  ports.comments=async q=>page(q,[row({version:2,updatedAt:'2026-11-15T14:00:00Z'})]);await owner.loadThread(null);
  assert.equal(sendVenuePhotoEdit(owner,{...context,actor:{...actor,sessionId:'different',generation:2}},'Question',[],{takeReadyReceipts:()=>[stage]}),false);
  assert.equal(sends,0);
});

test('actual root edit component wires cancel and explicit save to the bound coordinator',async()=>{
  const ts=await import('typescript'), {runInNewContext}=await import('node:vm');
  const source=readFileSync(new NodeURL('../src/components/venue-community.tsx',import.meta.url),'utf8');
  const start=source.indexOf('function EditPhotoComposer('),end=source.indexOf('/** Each open reply',start);
  assert.ok(start>=0 && end>start);
  const js=ts.transpileModule(source.slice(start,end)+'\nglobalThis.renderEdit=EditPhotoComposer;',
    {compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
  const {owner,ports}=await fixture(), added='00000000-0000-4000-8000-000000000006';
  assert.equal(owner.beginEdit(rootId),true);const current=owner.rows()[0]!;
  const stage={id:added,venueId:canonical,status:'ready' as const,version:1,expiresAt:'2099-01-01T00:00:00Z',width:200,height:200,previewPath:`/v1/me/venue-photo-submissions/${added}/content`};
  const photos={items:[{state:'ready',receipt:stage}],checking:false,takeReadyReceipts:()=>[stage]};
  let calls=0,cancels=0;ports.send=async()=>{calls++;return row({version:2,photos:[{id:added,width:400,height:300,url:`/v1/comments/${rootId}/revisions/2/photos/${added}`}]});};
  const createElement=(type:unknown,props:Record<string,unknown>|null,...children:unknown[])=>({type,props:{...props,children}});
  const env={React:{createElement,Fragment:'Fragment'},Field:'Field',ActionButton:'ActionButton',PrimaryButton:'PrimaryButton',VenueCommentPhotoComposer:'VenueCommentPhotoComposer',
    useVenueCommentPhotoComposer:()=>photos,validText:(text:string)=>{try{commentText(text);return true;}catch{return false;}},
    isPhotoReceipt:(await import('../src/venue-comment-photos.ts')).isPhotoReceipt,sendVenuePhotoEdit};
  runInNewContext(js,env);
  const render=(env as typeof env & {renderEdit:(props:unknown)=>{props:{children:unknown[]}}}).renderEdit;
  const props={comment:current,owner,actor,venueId:venue,canonicalVenueId:canonical,draft:'Question',locked:false,removedPhotos:[],keptIds:[],setRemovedPhotos:()=>{},cancel:()=>{cancels++;}};
  const buttons=()=>render(props).props.children as {type:string;props:{title?:string;disabled?:boolean;onPress:()=>void}}[];
  buttons().find(x=>x.type==='ActionButton'&&x.props.title==='Отмена изменения')!.props.onPress();assert.equal(cancels,1);assert.equal(calls,0);
  const save=buttons().find(x=>x.type==='PrimaryButton')!;assert.equal(save.props.disabled,false);save.props.onPress();
  await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);assert.equal(owner.getSnapshot().operations.at(-1)?.status,'confirmed');
});

test('late photo edit ACK cannot resurrect the former actor edit',async()=>{
  const {owner,ports}=await fixture(), added='00000000-0000-4000-8000-000000000006', reply=deferred<unknown>();
  assert.equal(owner.beginEdit(rootId),true);const current=owner.rows()[0]!;
  const stage={id:added,venueId:canonical,status:'ready' as const,version:1,expiresAt:'2099-01-01T00:00:00Z',width:200,height:200,previewPath:`/v1/me/venue-photo-submissions/${added}/content`};
  let calls=0;ports.send=async()=>{calls++;return reply.promise;};
  assert.equal(sendVenuePhotoEdit(owner,{actor,venueId:venue,canonicalVenueId:canonical,comment:current},'Question',[],{takeReadyReceipts:()=>[stage]}),true);
  assert.equal(calls,1);owner.setActor({...actor,sessionId:'new-session',generation:2});await owner.refresh();
  reply.resolve(row({version:2,photos:[{id:added,width:200,height:200,url:`/v1/comments/${rootId}/revisions/2/photos/${added}`}]}));
  await new Promise(resolve=>setImmediate(resolve));assert.equal(owner.getSnapshot().operations.length,0);assert.equal(calls,1);
});

test('rating controls fit compact card without reducing touch targets and can wrap at larger intrinsic sizes', () => {
  const source = readFileSync(new NodeURL('../src/components/venue-community.tsx', import.meta.url), 'utf8');
  const group = source.match(/accessibilityRole="radiogroup" accessibilityLabel="Ваша оценка площадки" style=\{\{([^}]+)\}\}/);
  assert.ok(group);
  assert.match(group[1]!, /flexDirection:'row'/);
  assert.match(group[1]!, /flexWrap:'wrap'/);
  const gap = Number(group[1]!.match(/gap:(\d+)/)?.[1]);
  const radio = source.match(/accessibilityRole="radio" accessibilityLabel=\{`\$\{value\} из 5`\}[\s\S]*?style=\{\{([^}]+)\}\}/);
  assert.ok(radio);
  const width = Number(radio[1]!.match(/minWidth:(\d+)/)?.[1]);
  const height = Number(radio[1]!.match(/minHeight:(\d+)/)?.[1]);
  assert.ok(width >= 48 && height >= 48);
  assert.ok(5 * width + 4 * gap <= 250); // observed 320dp card content width
  assert.ok(5 * width + 4 * gap <= 320); // normal wider content
  assert.ok(5 * (width + 12) + 4 * gap > 250); // larger intrinsic glyphs may wrap safely
  assert.match(source, /disabled=\{locked \|\| !owner\.canRate\(\)\} onPress=\{\(\) => owner\.select\(value\)\}/);
  assert.match(source, /<PrimaryButton title=\{own && own\.version > 0/);
});

test('confirmed photo creation invalidates the mounted gallery once, but UNKNOWN and actor retirement do not',async()=>{
  const {owner,ports}=await fixture();
  const revision=()=>Reflect.get(owner.getSnapshot(),'photoRevision');
  const initial=revision();
  const published=row({body:'With photo',photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`}]});
  const wait=deferred<unknown>();ports.send=()=>wait.promise;
  const packet=owner.review({kind:'create',text:'With photo',parentCommentId:null,parentEntityId:canonical,photoIds:[photoId]})!;
  const commit=owner.commit(packet.key);assert.equal(revision(),initial);
  wait.resolve(published);await commit;
  assert.equal(revision(),Number(initial ?? 0)+1,'confirmed photo creation must invalidate gallery');
  await owner.refresh();assert.equal(revision(),Number(initial ?? 0)+1,'refresh must not repeat invalidation');
  ports.send=async()=>{throw new CommunityError('network');};
  const unknown=owner.review({kind:'create',text:'Again',parentCommentId:null,parentEntityId:canonical,photoIds:[photoId]})!;
  await owner.commit(unknown.key);assert.equal(revision(),Number(initial ?? 0)+1,'UNKNOWN must not invalidate');
  const later=await fixture(), late=deferred<unknown>();later.ports.send=()=>late.promise;
  const pending=later.owner.review({kind:'create',text:'Late',parentCommentId:null,parentEntityId:canonical,photoIds:[photoId]})!;assert.ok(pending);
  const running=later.owner.commit(pending.key);later.owner.setActor({...actor,generation:2});late.resolve(published);await running;assert.equal(Reflect.get(later.owner.getSnapshot(),'photoRevision'),0);
});

test('real community success refreshes mounted gallery and retires an in-flight old page',async()=>{
  const ts=await import('typescript'), {runInNewContext}=await import('node:vm');
  const {CommunityPhotoViewer,acceptsPhotoPage,readPhotoDetail,viewerScopeKey}=await import('../src/community-photo-viewer.ts');
  const {PublicApiError}=await import('../src/public-api.ts');
  const raw=readFileSync(new NodeURL('../src/components/venue-photos.tsx',import.meta.url),'utf8')
    .replace(/^import .*;\n/gm,'').replace('export function VenueCommunityPhotosSection','function VenueCommunityPhotosSection')+'\nglobalThis.Root=VenueCommunityPhotosSection;globalThis.Thumb=CommunityPhotoThumb;';
  const js=ts.transpileModule(raw,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Elem={type:unknown;props:Record<string,any>};
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  for(const inflight of [false,true]) {
    const {owner,ports}=await fixture(), old=deferred<unknown>();let requests=0,oldSignal:AbortSignal|undefined;
    const viewPhoto={id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`,source:{commentId:rootId,parentCommentId:null,resourceVersion:1,path:`/v1/comments/${rootId}`}};
    const published=row({body:'With photo',photos:[{id:photoId,width:400,height:300,url:viewPhoto.url}]});ports.send=async()=>published;
    const slots:unknown[]=[];let cursor=0;const pending:(()=>void)[]=[];
    const useState=(initial:unknown)=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?(initial as ()=>unknown)():initial;return [slots[i],(v:unknown)=>{slots[i]=typeof v==='function'?(v as (o:unknown)=>unknown)(slots[i]):v;}];};
    const useRef=(initial:unknown)=>{const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];};
    const same=(a:unknown[]|undefined,b:unknown[])=>!!a && a.length===b.length && a.every((v,i)=>Object.is(v,b[i]));
    const useCallback=(fn:unknown,deps:unknown[])=>{const i=cursor++;const prev=slots[i] as {deps:unknown[];fn:unknown}|undefined;if(!prev || !same(prev.deps,deps)) slots[i]={deps,fn};return (slots[i] as {fn:unknown}).fn;};
    const effect=(fn:()=>void|(()=>void),deps:unknown[])=>{const i=cursor++;const prev=slots[i] as {deps:unknown[];cleanup?:()=>void}|undefined;if(!prev || !same(prev.deps,deps))pending.push(()=>{prev?.cleanup?.();const cleanup=fn();slots[i]={deps,cleanup};});};
    const nativeAuth={getSnapshot:()=>({status:'authenticated',me:{id:actor.actorId,session:{id:actor.sessionId}}}),subscribe:()=>()=>{},participation:{getSnapshot:()=>({actor})},communityDetail:async()=>published};
    const env={AbortController,React:{createElement:(type:unknown,props:Record<string,unknown>|null,...children:unknown[]):Elem=>({type,props:{...props,children}}),Fragment:'Fragment'},useState,useRef,useCallback,useEffect:effect,useLayoutEffect:effect,useSyncExternalStore:(_s:unknown,get:()=>unknown)=>get(),
      Image:'Image',Pressable:'Pressable',View:'View',DiscoverySheet:'DiscoverySheet',Label:'Label',OutlineButton:'OutlineButton',colors:{secondary:'s',paper:'p'},styles:{card:{},subtitle:{}},API_ORIGIN:'https://test',nativeAuth,CommunityPhotoViewer,acceptsPhotoPage,readPhotoDetail,viewerScopeKey,PublicApiError,useVenueCommunity:()=>({state:owner.getSnapshot()}),
      publicApi:{communityPhotos:(_v:string,_c:string|undefined,signal:AbortSignal)=>{requests++;if(requests===1){oldSignal=signal;return inflight?old.promise:Promise.resolve({venueId:canonical,items:[],nextCursor:null});}return Promise.resolve({venueId:canonical,items:[viewPhoto],nextCursor:null});},communityDetail:async()=>published}};
    runInNewContext(js,env);const Root=(env as typeof env & {Root:(props:unknown)=>Elem}).Root;const Thumb=(env as typeof env & {Thumb:unknown}).Thumb;
    const render=()=>{cursor=0;const r=Root({venueId:venue});while(pending.length)pending.shift()!();return r;};
    const walk=(n:unknown):Elem[]=>{if(Array.isArray(n))return n.flatMap(walk);if(!n || typeof n!=='object' || !('type' in n))return [];const e=n as Elem;return [e,...(e.props.children??[]).flatMap(walk)];};
    render();await flush();if(!inflight)assert.equal(requests,1);
    const packet=owner.review({kind:'create',text:'With photo',parentCommentId:null,parentEntityId:canonical,photoIds:[photoId]})!;await owner.commit(packet.key);
    render();await flush();assert.equal(requests,2,'confirmed create reloads without remount');if(inflight)assert.equal(oldSignal?.aborted,true);
    if(inflight){old.resolve({venueId:canonical,items:[],nextCursor:null});await flush();}
    assert.equal(walk(render()).filter(e=>e.type===Thumb).length,1,'fresh page survives late old page');
  }
});

test('photo edits and deletes invalidate only after confirmed receipt; refusal does not',async()=>{
  const {owner,ports}=await fixture();
  const original=row({photos:[{id:photoId,width:400,height:300,url:`/v1/comments/${rootId}/revisions/1/photos/${photoId}`}]});
  ports.comments=async q=>page(q,[original]);await owner.refresh();assert.equal(owner.beginEdit(rootId),true);
  const edited=row({version:2,body:'Changed',photos:[{...original.photos[0]!,url:`/v1/comments/${rootId}/revisions/2/photos/${photoId}`}]});
  ports.send=async()=>edited;const edit=owner.review({kind:'edit',comment:owner.rows()[0]!,text:'Changed'})!;await owner.commit(edit.key);assert.equal(owner.getSnapshot().photoRevision,1);
  ports.comments=async q=>page(q,[edited]);await owner.refresh();ports.send=async()=>{throw new CommunityError('refused',422,'PUBLIC_TEXT_CONTENT_REJECTED');};
  const refused=owner.review({kind:'delete',comment:owner.rows()[0]!})!;await owner.commit(refused.key);assert.equal(owner.getSnapshot().photoRevision,1);
  ports.send=async()=>row({version:3,deleted:true,body:null,photos:[]});const deletion=owner.review({kind:'delete',comment:owner.rows()[0]!})!;await owner.commit(deletion.key);assert.equal(owner.getSnapshot().photoRevision,2);
});
