import cookie from '@fastify/cookie';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import { SESSION_COOKIE } from '../../src/auth/constants';
import { NativeSessionService } from '../../src/auth/native-session.service';
import { SessionService } from '../../src/auth/session.service';
import { IdempotencyService } from '../../src/common/idempotency.service';
import { ProblemExceptionFilter } from '../../src/common/problem.filter';
import { loadEnv, type AppEnv } from '../../src/config/env';
import { createDatabase } from '../../src/database/client';
import { PushModule } from '../../src/push/push.module';
import { buildTestCoreModule } from './test-core.module';
const run=process.env.RUN_DB_INTEGRATION==='1'?describe:describe.skip;
const clientId='native.notification.preferences.test',origin='https://127.0.0.1:3001';
run('native account notification preferences: exact transport and original family authority',()=>{
 let app:NestFastifyApplication,pool:Pool,env:AppEnv,native:NativeSessionService,sessions:SessionService;
 beforeAll(async()=>{
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=pair.privateKey.export({format:'jwk'});
  Object.assign(process.env,{NODE_ENV:'test',APP_ENV:'local',PUBLIC_API_ORIGIN:'https://127.0.0.1:3000',PUBLIC_WEB_ORIGIN:origin,ALLOWED_WEB_ORIGINS:origin,AUTH_PEPPER:'notification-fixture-pepper-32-chars',NATIVE_AUTH_ENABLED:'1',NATIVE_AUTH_CLIENTS_JSON:JSON.stringify([{clientId,redirectUris:['https://app.example.test/auth/callback']}]),WEB_PUSH_ENABLED:'1',VAPID_PUBLIC_KEY:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url'),VAPID_PRIVATE_KEY:jwk.d!,VAPID_SUBJECT:'mailto:synthetic@example.test',COOKIE_SECURE:'true'});
  execFileSync('pnpm',['exec','tsx','src/database/migrate.ts'],{cwd:path.resolve(__dirname,'../..'),env:process.env,stdio:'inherit'});env=loadEnv();pool=createDatabase(env.DATABASE_URL).pool;
  const ref=await Test.createTestingModule({imports:[buildTestCoreModule(env,pool),AuthModule,PushModule]}).compile();native=ref.get(NativeSessionService);sessions=ref.get(SessionService);app=ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter({logger:false}));await app.register(cookie);app.setGlobalPrefix('v1');app.useGlobalFilters(new ProblemExceptionFilter());await app.init();await app.getHttpAdapter().getInstance().ready();
 });
 afterEach(()=>{vi.restoreAllMocks();});afterAll(async()=>{await app?.close();await pool?.end();});
 async function actor(userId?:string){const id=userId??(await pool.query<{id:string}>("INSERT INTO users(display_name) VALUES('Synthetic notification') RETURNING id")).rows[0]!.id;return {id,...await native.transaction(c=>native.issue(c,id,clientId))};}
 type Actor=Awaited<ReturnType<typeof actor>>;
 const headers=(a:Actor,key=randomUUID())=>({authorization:`Bearer ${a.accessToken}`,'idempotency-key':key});
 const put=(a:Actor,body:unknown,key=randomUUID())=>app.inject({method:'PUT',url:'/v1/me/push/preference',headers:headers(a,key),payload:body as object});
 const get=(a:Actor)=>app.inject({url:'/v1/me/push',headers:headers(a)});
 async function wait(fragment:string){for(let i=0;i<200;i++){if((await pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE $1 AND query NOT LIKE '%pg_stat_activity%'",[`%${fragment}%`])).rows.length)return;await new Promise(r=>setTimeout(r,10));}throw Error('Missing deterministic preference lock waiter');}
 it('native read is exact preference projection; browser read retains its device/public-key shape',async()=>{
  const a=await actor(),r=await get(a);expect(r.statusCode,r.body).toBe(200);expect(Object.keys(r.json()).sort()).toEqual(['eventPreferences','featureAvailable','preferenceEnabled','preferenceVersion']);expect(r.json()).toMatchObject({featureAvailable:true,preferenceEnabled:false,preferenceVersion:0});expect(Object.values(r.json().eventPreferences)).toEqual([false,false,false,false,false]);expect(r.headers['cache-control']).toBe('no-store');
  const browser=await sessions.createConsumerSession(a.id),web=await app.inject({url:'/v1/me/push',cookies:{[SESSION_COOKIE]:browser.sessionToken}});expect(web.statusCode).toBe(200);expect(web.json()).toHaveProperty('vapidPublicKey');expect(web.json()).toHaveProperty('devices');expect(web.json()).toHaveProperty('accountFence');
  for(const field of ['vapidPublicKey','devices','accountFence','currentDevice','maxDevices','deviceCount'])expect(r.json()).not.toHaveProperty(field);
 });
 it('only exact native GET/PUT opt in; mixed/invalid/anonymous never fall back and subscription commands stay cookie-only',async()=>{
  const a=await actor(),b=await sessions.createConsumerSession(a.id);
  for(const authorization of ['Bearer bad','Basic anything'])expect((await app.inject({url:'/v1/me/push',headers:{authorization}})).statusCode).toBe(401);
  expect((await app.inject({url:'/v1/me/push'})).statusCode).toBe(401);expect((await app.inject({url:'/v1/me/push',headers:headers(a),cookies:{[SESSION_COOKIE]:b.sessionToken}})).statusCode).toBe(403);
  expect((await app.inject({method:'PUT',url:'/v1/me/push/preference',headers:headers(a),cookies:{[SESSION_COOKIE]:b.sessionToken},payload:{enabled:true,expectedVersion:0}})).statusCode).toBe(403);
  for(const [method,url,payload]of [['POST','/v1/me/push/subscriptions',{}],['DELETE',`/v1/me/push/subscriptions/${randomUUID()}`,{confirm:true}],['POST','/v1/me/push/subscriptions/current/unsubscribe',{endpoint:'https://example.test/endpoint'}]]as const)expect((await app.inject({method,url,payload,headers:headers(a)})).statusCode).toBe(403);
 });
 it('strict native body rejects coercion, omission, unknown fields/groups and nullable patch while browser semantics remain',async()=>{
  const a=await actor();for(const body of [{enabled:true},{enabled:true,expectedVersion:'0'},{enabled:true,expectedVersion:null},{enabled:true,expectedVersion:-1},{enabled:'true',expectedVersion:0},{enabled:true,expectedVersion:0,actorId:a.id},{enabled:true,expectedVersion:0,eventPreferences:null},{enabled:true,expectedVersion:0,eventPreferences:{messages:true}},{enabled:true,expectedVersion:0,eventPreferences:{invites:1}}])expect((await put(a,body)).statusCode).toBe(422);
  const browser=await sessions.createConsumerSession(a.id),payload={enabled:true};const r=await app.inject({method:'PUT',url:'/v1/me/push/preference',payload,headers:{origin,'x-csrf-token':browser.csrfToken,'idempotency-key':randomUUID()},cookies:{[SESSION_COOKIE]:browser.sessionToken}});expect(r.statusCode,r.body).toBe(200);
  expect((await app.inject({method:'PUT',url:'/v1/me/push/preference',payload,headers:{origin,'idempotency-key':randomUUID()},cookies:{[SESSION_COOKIE]:browser.sessionToken}})).statusCode).toBe(403);
 });
 it('shared defaults/groups and master preference update without subscription creation, account change or delivery',async()=>{
  const a=await actor(),before=(await pool.query('SELECT count(*) FROM web_push_subscriptions')).rows;
  const r=await put(a,{enabled:true,expectedVersion:0,eventPreferences:{invites:true,outcomeReminders:true}});expect(r.statusCode,r.body).toBe(200);expect(r.json()).toEqual({preferenceEnabled:true,preferenceVersion:1,eventPreferences:{invites:true,applicationDecisions:false,newApplications:false,gameChanges:false,outcomeReminders:true}});
  const off=await put(a,{enabled:false,expectedVersion:1});expect(off.statusCode).toBe(200);expect(off.json().eventPreferences).toEqual(r.json().eventPreferences);expect((await pool.query('SELECT count(*) FROM web_push_subscriptions')).rows).toEqual(before);expect((await app.inject({url:'/v1/me',headers:headers(a)})).json().id).toBe(a.id);
 });
 it('CAS concurrent choices apply once; exact key receipt survives later changes and changed body never reuses it',async()=>{
  const a=await actor(),key=randomUUID(),body={enabled:true,expectedVersion:0};const pair=await Promise.all([put(a,body,key),put(a,body,key)]);expect(pair.map(r=>r.statusCode)).toEqual([200,200]);expect(pair[0].json()).toEqual(pair[1].json());
  expect((await put(a,{enabled:false,expectedVersion:1})).statusCode).toBe(200);expect((await put(a,body,key)).json()).toEqual(pair[0].json());expect((await get(a)).json().preferenceVersion).toBe(2);expect((await put(a,{enabled:false,expectedVersion:0},key)).json().code).toBe('IDEMPOTENCY_KEY_REUSED');
  const b=await actor(),results=await Promise.all([put(b,{enabled:true,expectedVersion:0}),put(b,{enabled:false,expectedVersion:0,eventPreferences:{invites:true}})]);expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
 });
 it('original user/session fence rechecks after lock wait before a new command or completed replay',async()=>{
  for(const replay of [false,true]){const a=await actor(),key=randomUUID(),body={enabled:true,expectedVersion:0};if(replay)expect((await put(a,body,key)).statusCode).toBe(200);const block=await pool.connect();let pending:Promise<Awaited<ReturnType<typeof put>>>|undefined;
   try{await block.query('BEGIN');await block.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[a.id]);pending=Promise.resolve(put(a,body,key));await wait('FROM users');await block.query('UPDATE app_sessions SET revoked_at=clock_timestamp() WHERE id=$1',[a.sessionId]);await block.query('COMMIT');expect((await pending).statusCode).toBe(401);expect((await pool.query('SELECT version FROM web_push_preferences WHERE user_id=$1',[a.id])).rows).toEqual(replay?[{version:1}]:[]);}finally{await block.query('ROLLBACK');block.release();await pending;}}
 });
 it('family expiry while waiting on unchanged family row rejects exact completed replay after the lock ACK',async()=>{
  const a=await actor(),key=randomUUID(),body={enabled:true,expectedVersion:0};expect((await put(a,body,key)).statusCode).toBe(200);
  await pool.query("UPDATE native_refresh_families SET idle_expires_at=clock_timestamp()+interval '1.2 seconds' WHERE session_id=$1",[a.sessionId]);const block=await pool.connect();let pending:Promise<Awaited<ReturnType<typeof put>>>|undefined;
  try{await block.query('BEGIN');await block.query('SELECT session_id FROM native_refresh_families WHERE session_id=$1 FOR UPDATE',[a.sessionId]);pending=Promise.resolve(put(a,body,key));await wait('native_refresh_families');await block.query('SELECT pg_sleep(1.3)');await block.query('COMMIT');const r=await pending;expect(r.statusCode,r.body).toBe(401);expect((await pool.query('SELECT version FROM web_push_preferences WHERE user_id=$1',[a.id])).rows).toEqual([{version:1}]);}finally{await block.query('ROLLBACK');block.release();await pending;}
 });
 it('native read and new write also recheck family expiry/client registry after family-row waits',async()=>{
  for(const phase of ['read','write','registry']as const){const a=await actor();if(phase!=='registry')await pool.query("UPDATE native_refresh_families SET idle_expires_at=clock_timestamp()+interval '1.2 seconds' WHERE session_id=$1",[a.sessionId]);const block=await pool.connect();const configured=env.NATIVE_AUTH_CLIENTS;let pending:Promise<Awaited<ReturnType<typeof get>>>|undefined;
   try{await block.query('BEGIN');await block.query('SELECT session_id FROM native_refresh_families WHERE session_id=$1 FOR UPDATE',[a.sessionId]);pending=Promise.resolve(phase==='read'?get(a):put(a,{enabled:true,expectedVersion:0}));await wait('native_refresh_families');if(phase==='registry')env.NATIVE_AUTH_CLIENTS=[];else await block.query('SELECT pg_sleep(1.3)');await block.query('COMMIT');const r=await pending;expect(r.statusCode,r.body).toBe(401);expect((await pool.query('SELECT version FROM web_push_preferences WHERE user_id=$1',[a.id])).rows).toEqual([]);}finally{env.NATIVE_AUTH_CLIENTS=configured;await block.query('ROLLBACK');block.release();await pending;}}
 });
 it('receipt completion failure rolls preference and reservation back; explicit same key can then succeed',async()=>{
  const a=await actor(),key=randomUUID(),body={enabled:true,expectedVersion:0};const fail=vi.spyOn(app.get(IdempotencyService),'complete').mockRejectedValueOnce(Error('Synthetic notification receipt rollback'));expect((await put(a,body,key)).statusCode).toBe(500);fail.mockRestore();expect((await pool.query('SELECT * FROM web_push_preferences WHERE user_id=$1',[a.id])).rows).toEqual([]);expect((await put(a,body,key)).statusCode).toBe(200);expect((await get(a)).json().preferenceVersion).toBe(1);
 });
 it('feature-off native projection is still authenticated and unavailable writes do not create state',async()=>{
  const a=await actor();env.WEB_PUSH_ENABLED=false;try{const r=await get(a);expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({featureAvailable:false,preferenceEnabled:false,preferenceVersion:0});expect((await put(a,{enabled:true,expectedVersion:0})).statusCode).toBe(404);expect((await pool.query('SELECT * FROM web_push_preferences WHERE user_id=$1',[a.id])).rows).toEqual([]);}finally{env.WEB_PUSH_ENABLED=true;}
 });
});
