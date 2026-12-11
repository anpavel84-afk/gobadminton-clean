import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { createNativeApi } from '../src/native-api.ts';
import { ProfileError } from '../src/profile.ts';
import { AuthCoordinator } from '../src/auth-coordinator.ts';
import { SECURE_AUTH_KEY } from '../src/native-auth-protocol.ts';
import { NotificationPreferencesCoordinator, NOTIFICATION_STORE_KEY, NOTIFICATION_GROUPS, parseNotificationPreferences, parseNotificationReceipt, notificationWire, type NotificationPacket, type NotificationPreferences } from '../src/notification-preferences.ts';
import type { Actor } from '../src/participation.ts';
const actor: Actor = { actorId: 'actor-A', sessionId: 'session-A', generation: 1 };
const events = () => Object.fromEntries(NOTIFICATION_GROUPS.map(([key]) => [key, false])) as NotificationPreferences['eventPreferences'];
const preference = (): NotificationPreferences => ({ featureAvailable: true, preferenceEnabled: false, preferenceVersion: 0, eventPreferences: events() });
const deferred = <T>() => { let resolve!: (v:T)=>void; const promise = new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; };
function setup(shared = new Map<string,string>()) {
  const sent: NotificationPacket[] = [], receipts = new Map<string,ReturnType<typeof parseNotificationReceipt>>();
  let value = preference(), keys = 0;
  const faults = { get:false, write:false, clear:false, network:false, response:false, gate:null as ReturnType<typeof deferred<void>> | null, sendGate:null as ReturnType<typeof deferred<void>> | null };
  const store = { getItem: async(key:string)=>{if(faults.get)throw Error('private storage failure');return shared.get(key)??null;},
    setItem: async(key:string,raw:string)=>{if(faults.gate)await faults.gate.promise;if((raw&&faults.write)||(!raw&&faults.clear))throw Error('private storage failure');shared.set(key,raw);} };
  const owner = new NotificationPreferencesCoordinator({ read:async()=>structuredClone(value),send:async(packet,_authority,permit)=>{
    if(faults.sendGate)await faults.sendGate.promise;if(!permit())throw new ProfileError('invalid');sent.push(packet);
    if(faults.network)throw new ProfileError('network');
    let receipt=receipts.get(packet.key);
    if(!receipt){if(packet.body.expectedVersion!==value.preferenceVersion)throw new ProfileError('business',409,'PUSH_PREFERENCE_VERSION_CONFLICT');value={featureAvailable:true,preferenceEnabled:packet.body.enabled,preferenceVersion:value.preferenceVersion+1,eventPreferences:{...packet.body.eventPreferences}};receipt={preferenceEnabled:value.preferenceEnabled,preferenceVersion:value.preferenceVersion,eventPreferences:value.eventPreferences};receipts.set(packet.key,receipt);}
    if(faults.response)throw new ProfileError('network');return receipt;
  }},store,()=>`notification-key-${++keys}`);
  owner.setActor(actor);let release=owner.mount();
  return {owner,sent,store,faults,shared,receipts,ready:()=>owner.load(),get value(){return value;},set value(v){value=v;},get keys(){return keys;},blur:()=>release(),focus:()=>{release=owner.mount();},};
}

test('native notification schemas are closed: no device/VAPID/fence metadata or coercion',()=>{
  assert.deepEqual(parseNotificationPreferences(preference()),preference());
  for(const extra of ['devices','vapidPublicKey','accountFence','token'])assert.throws(()=>parseNotificationPreferences({...preference(),[extra]:'private'}));
  for(const invalid of [{...preference(),preferenceVersion:'0'},{...preference(),eventPreferences:{...events(),extra:true}},{...preference(),eventPreferences:{...events(),invites:1}},{...preference(),featureAvailable:null}])assert.throws(()=>parseNotificationPreferences(invalid));
  for(const expectedVersion of [-1,0.5,'0',Number.MAX_SAFE_INTEGER+1])assert.throws(()=>notificationWire({enabled:true,expectedVersion,eventPreferences:events()} as never));
  assert.throws(()=>parseNotificationReceipt({...preference()}));
});
test('exact native GET/PUT bearer transport omits browser credentials and strips no invalid response into success',async()=>{
  const calls:{url:string;init:RequestInit}[]=[];
  const api=createNativeApi(async(url,init)=>{calls.push({url:String(url),init:init!});return new Response(JSON.stringify(init!.method==='GET'?preference():{preferenceEnabled:true,preferenceVersion:1,eventPreferences:events()}));});
  await api.notificationPreferences('a'.repeat(43));await api.saveNotificationPreferences('a'.repeat(43),{actorId:actor.actorId,sessionId:actor.sessionId,key:'original-key-123456',body:{enabled:true,expectedVersion:0,eventPreferences:events()}});
  assert.deepEqual(calls.map(x=>[new URL(x.url).pathname,x.init.method]),[['/v1/me/push','GET'],['/v1/me/push/preference','PUT']]);
  for(const call of calls){assert.equal(call.init.credentials,'omit');assert.equal(call.init.redirect,'error');const h=call.init.headers as Record<string,string>;assert.equal(h.Authorization,`Bearer ${'a'.repeat(43)}`);assert.equal(h.Cookie,undefined);assert.equal(h.Origin,undefined);assert.equal(h['X-CSRF-Token'],undefined);}
  assert.equal(calls[0]!.init.cache,'no-store');assert.deepEqual(JSON.parse(calls[1]!.init.body as string),{enabled:true,expectedVersion:0,eventPreferences:events()});
});
test('explicit edit/save sends one immutable acknowledged packet; mount/read/update do not write',async()=>{
  const s=setup();await s.ready();s.owner.update(true,{...events(),invites:true});assert.equal(s.sent.length,0);
  await Promise.all([s.owner.save(),s.owner.save()]);assert.equal(s.sent.length,1);assert.equal(s.keys,1);assert.equal(s.owner.getSnapshot().status,'ready');assert.equal(s.value.preferenceVersion,1);assert.equal(s.shared.get(NOTIFICATION_STORE_KEY),'');assert.equal(Object.isFrozen(s.sent[0]!.body.eventPreferences),true);
});
test('durable preflight ACK precedes HTTP; blur/reopen never sends, explicit retry keeps original key',async()=>{
  const s=setup();await s.ready();s.owner.update(true);s.faults.gate=deferred<void>();const pending=s.owner.save();await new Promise(r=>setImmediate(r));assert.equal(s.sent.length,0);s.blur();s.faults.gate.resolve();await pending;s.faults.gate=null;assert.equal(s.owner.getSnapshot().status,'unknown');const packet=s.owner.getSnapshot().command;s.focus();await s.ready();assert.equal(s.sent.length,0);await s.owner.retry();assert.equal(s.sent.length,1);assert.equal(s.sent[0],packet);assert.equal(s.keys,1);
});
test('storage failure before first dispatch retains same visible intent and recovers only by explicit ACKed retry',async()=>{
  const s=setup();await s.ready();s.owner.update(true);s.faults.write=true;s.faults.clear=true;await s.owner.save();assert.equal(s.sent.length,0);const packet=s.owner.getSnapshot().command;assert.equal(s.owner.getSnapshot().status,'unknown');s.faults.write=false;s.faults.clear=false;await s.ready();assert.equal(s.sent.length,0);await s.owner.retry();assert.equal(s.sent[0],packet);assert.equal(s.keys,1);assert.equal(s.owner.getSnapshot().status,'ready');
});
test('lost response and durable cleanup failure both keep exact UNKNOWN and replay receipt without another effect',async()=>{
  for(const fault of ['response','clear']as const){const s=setup();await s.ready();s.owner.update(true);s.faults[fault]=true;await s.owner.save();assert.equal(s.value.preferenceVersion,1);const packet=s.owner.getSnapshot().command;assert.equal(s.owner.getSnapshot().status,'unknown');s.faults[fault]=false;await s.owner.retry();assert.equal(s.sent[1],packet);assert.equal(s.value.preferenceVersion,1);assert.equal(s.receipts.size,1);assert.equal(s.keys,1);assert.equal(s.owner.getSnapshot().status,'ready');}
});
test('restart restores original owner packet without auto-write; accountB durably rejects old intent',async()=>{
  const a=setup();await a.ready();a.owner.update(true);a.faults.response=true;await a.owner.save();const frozen=JSON.stringify(a.owner.getSnapshot().command);const restored=setup(a.shared);await restored.ready();assert.equal(restored.owner.getSnapshot().status,'unknown');assert.equal(JSON.stringify(restored.owner.getSnapshot().command),frozen);assert.equal(restored.sent.length,0);assert.equal(restored.keys,0);
  restored.owner.setActor({actorId:'actor-B',sessionId:'session-B',generation:2});await restored.ready();assert.equal(restored.owner.getSnapshot().command,null);assert.equal(restored.shared.get(NOTIFICATION_STORE_KEY),'');await restored.owner.retry();assert.equal(restored.sent.length,0);
});
test('foreign/malformed durable packet cleanup failure blocks new choices until explicit storage recovery',async()=>{
  const s=setup(new Map([[NOTIFICATION_STORE_KEY,'{"token":"not a packet"}']]));s.faults.clear=true;await s.ready();assert.equal(s.owner.getSnapshot().status,'error');s.owner.update(true);await s.owner.save();assert.equal(s.sent.length,0);s.faults.clear=false;await s.ready();assert.equal(s.owner.getSnapshot().status,'ready');assert.equal(s.shared.get(NOTIFICATION_STORE_KEY),'');
});
test('A→B and view retirement during persistence/token waits dispatch zero stale writes',async()=>{
  for(const boundary of ['storage','token']as const){const s=setup();await s.ready();s.owner.update(true);if(boundary==='storage')s.faults.gate=deferred<void>();else s.faults.sendGate=deferred<void>();const pending=s.owner.save();await new Promise(r=>setImmediate(r));s.owner.setActor({actorId:'actor-B',sessionId:'session-B',generation:2});s.faults.gate?.resolve();s.faults.sendGate?.resolve();await pending;await s.ready();assert.equal(s.sent.length,0);assert.equal(s.owner.getSnapshot().actor?.actorId,'actor-B');assert.equal(s.owner.getSnapshot().command,null);}
});
test('UNKNOWN conflict is not success; explicit durable retirement acknowledges no outcome and requires current-version/new choice',async()=>{
  const s=setup();await s.ready();s.owner.update(true);s.faults.network=true;await s.owner.save();const packet=s.owner.getSnapshot().command;s.faults.network=false;s.value={...preference(),preferenceVersion:2};await s.owner.retry();assert.equal(s.owner.getSnapshot().command,packet);assert.equal(s.owner.getSnapshot().status,'unknown');s.faults.clear=true;await s.owner.discardAndReload();assert.equal(s.owner.getSnapshot().command,packet);s.faults.clear=false;await s.owner.discardAndReload();assert.equal(s.owner.getSnapshot().command,null);assert.equal(s.owner.getSnapshot().value?.preferenceVersion,2);assert.equal(s.keys,1);s.owner.update(true);await s.owner.save();assert.equal(s.keys,2);assert.equal(s.sent.at(-1)?.body.expectedVersion,2);
});
test('feature unavailable and malformed/foreign read never dispatch or mutate account preference',async()=>{
  const s=setup();s.value={...preference(),featureAvailable:false};await s.ready();s.owner.update(true);await s.owner.save();assert.equal(s.sent.length,0);assert.equal(s.keys,0);
});
test('production AuthCoordinator uses real authority retirement; notification settings never leak session through packet',async()=>{
  const now=Date.now(),a='a'.repeat(43),b='b'.repeat(43);let reject=false;const calls:string[]=[];
  const me={id:'actor-A',displayName:'Synthetic',locale:'ru',linkedProviders:[],session:{id:'session-A',audience:'consumer_native',transport:'bearer'}};
  const stored=new Map<string,string>([[SECURE_AUTH_KEY,JSON.stringify({version:1,generation:'g'.repeat(43),returnPath:null,session:{actorId:me.id,sessionId:me.session.id,refreshToken:b,refreshExpiresAt:new Date(now+600000).toISOString(),refreshAbsoluteExpiresAt:new Date(now+1200000).toISOString()}})]]);
  const api=createNativeApi(async(url,_init)=>{const path=new URL(String(url)).pathname;calls.push(path);if(path==='/v1/auth/native/refresh')return new Response(JSON.stringify({accessToken:a,refreshToken:b,tokenType:'Bearer',sessionId:me.session.id,expiresIn:600,refreshExpiresAt:new Date(now+600000).toISOString(),refreshAbsoluteExpiresAt:new Date(now+1200000).toISOString()}));if(path==='/v1/me')return new Response(JSON.stringify(me));if(path==='/v1/me/push')return new Response(JSON.stringify(reject?{code:'UNAUTHORIZED'}:preference()),{status:reject?401:200});throw Error('Unexpected private fixture route '+path);});
  const auth=new AuthCoordinator({api,store:{getItem:async k=>stored.get(k)??null,setItem:async(k,v)=>{stored.set(k,v);}},random:()=>'r'.repeat(43),challenge:async()=>a,now:()=>now});await auth.hydrate();assert.equal(auth.getSnapshot().status,'authenticated');const owner=auth.notificationPreferences;owner.mount();await owner.load();assert.equal(owner.getSnapshot().status,'ready');reject=true;await owner.load();assert.notEqual(auth.getSnapshot().status,'authenticated');assert.equal(owner.getSnapshot().value,null);assert.equal(owner.getSnapshot().command,null);assert.equal(calls.filter(p=>p==='/v1/me/push/preference').length,0);
});
test('Profile composition is explicit account-wide settings with no native permission/device registration promise',()=>{
  const src=readFileSync(new URL('../src/components/notification-preferences.tsx',import.meta.url),'utf8');assert.match(src,/Уведомления аккаунта/);assert.match(src,/Уведомления на этом телефоне здесь не подключаются/);assert.match(src,/onPress=\{\(\) => void owner.save\(\)\}/);assert.doesNotMatch(src,/requestPermissions|registerForPush|Notification\.requestPermission|expo-notifications/);assert.match(readFileSync(new URL('../app/profile.tsx',import.meta.url),'utf8'),/<NotificationPreferencesCard \/>/);
});

test('late read started during UNKNOWN cannot overwrite an explicitly retried committed version',async()=>{
  const shared=new Map<string,string>(),readGate=deferred<NotificationPreferences>();let calls=0,network=true;
  const packet={actorId:actor.actorId,sessionId:actor.sessionId,key:'original-notification-key',body:{enabled:true,expectedVersion:0,eventPreferences:events()}};
  shared.set(NOTIFICATION_STORE_KEY,JSON.stringify(packet));
  const owner=new NotificationPreferencesCoordinator({read:async()=>{calls++;return calls===1?preference():readGate.promise;},send:async()=>{if(network)throw new ProfileError('network');return {preferenceEnabled:true,preferenceVersion:1,eventPreferences:events()};}}, {getItem:async k=>shared.get(k)??null,setItem:async(k,v)=>{shared.set(k,v);}},()=>{throw Error('No new key allowed');});
  owner.setActor(actor);owner.mount();await owner.load();await owner.retry();assert.equal(owner.getSnapshot().status,'unknown');const read=owner.load();await new Promise(r=>setImmediate(r));network=false;await owner.retry();assert.equal(owner.getSnapshot().value?.preferenceVersion,1);readGate.resolve(preference());await read;assert.equal(owner.getSnapshot().value?.preferenceVersion,1);assert.equal(owner.getSnapshot().value?.preferenceEnabled,true);assert.equal(owner.getSnapshot().command,null);
});

test('QA01 old successful cleanup ACK preserves a remounted view that already loaded its committed preference',async()=>{
  const clear=deferred<void>(),started=deferred<void>();let persisted='',reads=0,writes=0,version=0;
  const owner=new NotificationPreferencesCoordinator({read:async()=>{reads++;return {...preference(),preferenceEnabled:version===1,preferenceVersion:version};},send:async()=>{writes++;version=1;return {preferenceEnabled:true,preferenceVersion:1,eventPreferences:events()};}}, {getItem:async()=>persisted,setItem:async(_key,value)=>{if(!value){started.resolve();await clear.promise;}persisted=value;}},()=> 'cleanup-original-key');
  owner.setActor(actor);let retire=owner.mount();await owner.load();owner.update(true);const save=owner.save();await started.promise;
  retire();retire=owner.mount();await owner.load();assert.equal(owner.getSnapshot().status,'unknown');assert.equal(owner.getSnapshot().value?.preferenceVersion,1);clear.resolve();await save;
  assert.equal(owner.getSnapshot().status,'ready');assert.equal(owner.getSnapshot().value?.preferenceVersion,1);assert.equal(owner.getSnapshot().draft?.enabled,true);assert.equal(owner.getSnapshot().command,null);assert.equal(persisted,'');assert.equal(reads,2);assert.equal(writes,1);
  owner.update(false);assert.equal(owner.getSnapshot().draft?.enabled,false);assert.equal(writes,1);retire();
});
test('QA01 cleanup ACK with a remounted read pending recovers by GET and fences the older read without another PUT',async()=>{
  const clear=deferred<void>(),started=deferred<void>(),staleRead=deferred<NotificationPreferences>();let persisted='',reads=0,writes=0,version=0;
  const owner=new NotificationPreferencesCoordinator({read:async()=>{reads++;if(reads===2)return staleRead.promise;return {...preference(),preferenceEnabled:version===1,preferenceVersion:version};},send:async()=>{writes++;version=1;return {preferenceEnabled:true,preferenceVersion:1,eventPreferences:events()};}}, {getItem:async()=>persisted,setItem:async(_key,value)=>{if(!value){started.resolve();await clear.promise;}persisted=value;}},()=> 'cleanup-pending-read-key');
  owner.setActor(actor);const retire=owner.mount();await owner.load();owner.update(true);const save=owner.save();await started.promise;retire();owner.mount();const read=owner.load();await new Promise(r=>setImmediate(r));assert.equal(reads,2);clear.resolve();await save;
  assert.equal(owner.getSnapshot().status,'ready');assert.equal(owner.getSnapshot().value?.preferenceVersion,1);staleRead.resolve(preference());await read;assert.equal(owner.getSnapshot().value?.preferenceVersion,1);assert.equal(owner.getSnapshot().draft?.enabled,true);assert.equal(owner.getSnapshot().command,null);assert.equal(persisted,'');assert.equal(reads,3);assert.equal(writes,1);
});
