import cookie from "@fastify/cookie";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll,beforeAll,beforeEach,describe,expect,it,vi } from "vitest";
import { AuthModule } from "../../src/auth/auth.module";
import { SESSION_COOKIE } from "../../src/auth/constants";
import { deliverEmail } from "../../src/auth/email-delivery";
import { FakeMailTransport } from "../../src/auth/mail-transport";
import { NativeSessionService } from "../../src/auth/native-session.service";
import { SessionService } from "../../src/auth/session.service";
import { IdentityService } from "../../src/auth/identity.service";
import { IdempotencyService } from "../../src/common/idempotency.service";
import { JobEnqueueService } from "../../src/jobs/job-enqueue.service";
import { type AppEnv,loadEnv } from "../../src/config/env";
import { createDatabase } from "../../src/database/client";
import { ProblemExceptionFilter } from "../../src/common/problem.filter";
import { buildTestCoreModule } from "./test-core.module";
const run=process.env.RUN_DB_INTEGRATION==="1"?describe:describe.skip;
const current="/v1/me/auth-methods/email/change/current/challenges",change="/v1/me/auth-methods/email/change/challenges",clientId="native.email.change.test";
run("native email CHANGE current plus new mailbox and immutable original-session receipts",()=>{
 let app:NestFastifyApplication,pool:Pool,env:AppEnv,mail:FakeMailTransport,native:NativeSessionService,sessions:SessionService;
 beforeAll(async()=>{
  Object.assign(process.env,{NODE_ENV:"test",APP_ENV:"local",PUBLIC_API_ORIGIN:"https://127.0.0.1:3000",PUBLIC_WEB_ORIGIN:"https://127.0.0.1:3001",ALLOWED_WEB_ORIGINS:"https://127.0.0.1:3001",AUTH_PEPPER:"native-change-fixture-pepper-32chars",EMAIL_AUTH_TRANSPORT:"fake",EMAIL_AUTH_HMAC_SECRET:"native-change-fixture-hmac-32chars",EMAIL_AUTH_ENCRYPTION_SECRET:"native-change-fixture-encrypt-32chars",EMAIL_AUTH_RATE_SECRET:"native-change-fixture-rate-32chars",NATIVE_AUTH_ENABLED:"1",NATIVE_AUTH_CLIENTS_JSON:JSON.stringify([{clientId,redirectUris:["https://app.example.test/auth/callback"]}]),COOKIE_SECURE:"true"});
  execFileSync("pnpm",["exec","tsx","src/database/migrate.ts"],{cwd:path.resolve(__dirname,"../.."),env:process.env,stdio:"inherit"});env=loadEnv();pool=createDatabase(env.DATABASE_URL).pool;
  const ref=await Test.createTestingModule({imports:[buildTestCoreModule(env,pool),AuthModule]}).compile();native=ref.get(NativeSessionService);sessions=ref.get(SessionService);mail=ref.get(FakeMailTransport);
  app=ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter({logger:false}));await app.register(cookie);app.setGlobalPrefix("v1");app.useGlobalFilters(new ProblemExceptionFilter());await app.init();await app.getHttpAdapter().getInstance().ready();
 });
 beforeEach(async()=>{vi.restoreAllMocks();await pool.query("DELETE FROM email_auth_rate_buckets");});afterAll(async()=>{await app?.close();await pool?.end();});
 async function actor(oauth=true,userId?:string){const id=userId??(await pool.query<{id:string}>("INSERT INTO users(display_name) VALUES('Synthetic CHANGE') RETURNING id")).rows[0]!.id;
  if(oauth&&!userId)await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,'vk','native-change-test',$2)",[id,randomUUID()]);
  const existing=(await pool.query<{id:string;email_canonical:string}>("SELECT id,email_canonical FROM email_auth_methods WHERE user_id=$1 AND status='active'",[id])).rows[0];const email=existing?.email_canonical??`${randomUUID()}@example.test`,methodId=existing?.id??(await pool.query<{id:string}>("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$2) RETURNING id",[id,email])).rows[0]!.id;
  return {id,email,methodId,...await native.transaction(c=>native.issue(c,id,clientId))};}
 type Actor=Awaited<ReturnType<typeof actor>>;
 const headers=(a:Actor,key:string=randomUUID())=>({authorization:`Bearer ${a.accessToken}`,"x-gb-email-auth":"1","idempotency-key":key});
 const post=(a:Actor,url:string,payload:object,key:string=randomUUID())=>app.inject({method:"POST",url,headers:headers(a,key),payload});
 async function code(id:string,generation=1){await deliverEmail({pool,env,transport:mail,payload:{challengeId:id,generation}});const value=mail.read(`${id}:${generation}`)?.code;expect(value).toMatch(/^\d{8}$/);return value!;}
 const verify=(a:Actor,root:string,id:string,value:string,key:string=randomUUID(),generation=1)=>post(a,`${root}/${id}/verify`,{code:value,expectedGeneration:generation},key);
 async function proof(a:Actor){const key:string=randomUUID(),r=await post(a,current,{expectedMethodId:a.methodId},key);expect(r.statusCode,r.body).toBe(202);const id=r.json().challengeId as string,value=await code(id),verifyKey:string=randomUUID(),done=await verify(a,current,id,value,verifyKey);expect(done.statusCode,done.body).toBe(200);return {id,value,key,verifyKey,issue:r.json(),receipt:done.json()};}
 async function target(a:Actor,email=`${randomUUID()}@example.test`){const p=await proof(a),key:string=randomUUID(),r=await post(a,change,{email,proofChallengeId:p.id,expectedMethodId:a.methodId},key);expect(r.statusCode,r.body).toBe(202);const id=r.json().challengeId as string;return {p,key,id,email,value:await code(id),issue:r.json()};}
 const active=async(a:Actor)=>(await pool.query("SELECT id,email_canonical FROM email_auth_methods WHERE user_id=$1 AND status='active'",[a.id])).rows;
 async function waitForLock(fragment:string){for(let i=0;i<180;i++){if((await pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE $1 AND query NOT LIKE '%pg_stat_activity%'",[`%${fragment}%`])).rows.length)return;await new Promise(r=>setTimeout(r,10));}throw Error('Missing deterministic CHANGE lock waiter');}
 it("email-only actor proves current then explicitly confirms new; replacement keeps exact User/session and minimum response",async()=>{
  const a=await actor(false),before=(await pool.query("SELECT count(*) FROM users")).rows,auth=(await pool.query("SELECT authenticated_at FROM app_sessions WHERE id=$1",[a.sessionId])).rows;
  const p=await proof(a);expect(p.receipt).toMatchObject({operation:"email_change_current",status:"proved",expectedMethodId:a.methodId,proofChallengeId:p.id});expect(await active(a)).toEqual([{id:a.methodId,email_canonical:a.email}]);
  const email=`${randomUUID()}@EXAMPLE.TEST`,r=await post(a,change,{email,proofChallengeId:p.id,expectedMethodId:a.methodId});expect(r.statusCode,r.body).toBe(202);const id=r.json().challengeId,value=await code(id);expect(await active(a)).toEqual([{id:a.methodId,email_canonical:a.email}]);
  const done=await verify(a,change,id,value);expect(done.statusCode,done.body).toBe(200);expect(done.json()).toEqual({operation:"email_change",status:"changed",expectedMethodId:a.methodId,challengeId:id,generation:1});expect(done.headers["set-cookie"]).toBeUndefined();
  const rows=await active(a);expect(rows).toHaveLength(1);expect(rows[0].email_canonical).toBe(email.toLowerCase());expect(rows[0].id).not.toBe(a.methodId);expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[a.methodId])).rows[0].status).toBe("revoked");expect((await pool.query("SELECT count(*) FROM users")).rows).toEqual(before);expect((await pool.query("SELECT authenticated_at FROM app_sessions WHERE id=$1",[a.sessionId])).rows).toEqual(auth);expect((await app.inject({url:"/v1/me",headers:headers(a)})).json().id).toBe(a.id);
  for(const secret of [a.email,email,value,a.accessToken,a.refreshToken])expect(done.body).not.toContain(secret);
 });
 it("exact native opt-ins reject supplied current address, mixed credentials, unknown body and cookie-only aliases",async()=>{
  const a=await actor(),browser=await sessions.createConsumerSession(a.id);
  for(const payload of [{},{email:a.email},{expectedMethodId:a.methodId,email:a.email},{expectedMethodId:'bad'}])expect((await post(a,current,payload)).statusCode).toBe(422);
  expect((await app.inject({method:"POST",url:current,headers:headers(a),cookies:{[SESSION_COOKIE]:browser.sessionToken},payload:{expectedMethodId:a.methodId}})).statusCode).toBe(403);
  expect((await app.inject({method:"POST",url:current,headers:{authorization:`Bearer ${a.accessToken}`,"idempotency-key":randomUUID()},payload:{expectedMethodId:a.methodId}})).statusCode).toBe(403);
  const p=await proof(a);for(const root of [current,change])expect((await post(a,`${root}/${p.id}/status`,{})).statusCode).toBe(401);
  expect((await post(a,"/v1/auth/email/challenges",{email:a.email})).statusCode).toBe(401);expect((await post(a,current,{expectedMethodId:a.methodId,actorId:a.id})).json().code).toBe("EMAIL_REQUEST_INVALID");
 });
 it("binds original method, actor/session/client and native purpose; browser or ADD proofs cannot replace",async()=>{
  const a=await actor(),p=await proof(a),other=await actor(true,a.id),b=await actor();
  expect((await post(other,change,{email:`${randomUUID()}@example.test`,proofChallengeId:p.id,expectedMethodId:a.methodId})).statusCode).toBe(403);expect((await post(b,change,{email:`${randomUUID()}@example.test`,proofChallengeId:p.id,expectedMethodId:a.methodId})).statusCode).toBe(409);
  expect((await verify(a,change,p.id,p.value)).statusCode).toBe(403);
  await pool.query("UPDATE email_auth_challenges SET transport='browser',origin='https://127.0.0.1:3001',native_client_id=NULL WHERE id=$1",[p.id]);expect((await post(a,change,{email:`${randomUUID()}@example.test`,proofChallengeId:p.id,expectedMethodId:a.methodId})).json().code).toBe("EMAIL_CURRENT_PROOF_REQUIRED");
  await pool.query("UPDATE email_auth_methods SET status='revoked',revoked_at=now() WHERE id=$1",[a.methodId]);const replacement=(await pool.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,'replacement-'||$2,'replacement-'||$2) RETURNING id",[a.id,a.email])).rows[0].id;
  expect((await post(a,current,{expectedMethodId:a.methodId})).json().code).toBe("EMAIL_METHOD_CHANGED");expect((await active(a))[0].id).toBe(replacement);
 });
 it("same original keys replay every completed stage after expiry/replacement/cleanup; changed body and other session cannot adopt",async()=>{
  const a=await actor(),c=await target(a),finalKey:string=randomUUID(),done=await verify(a,change,c.id,c.value,finalKey);expect(done.statusCode).toBe(200);
  await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);await pool.query("DELETE FROM email_auth_challenges WHERE bound_session_id=$1",[a.sessionId]);
  expect((await post(a,current,{expectedMethodId:a.methodId},c.p.key)).json()).toEqual(c.p.issue);expect((await verify(a,current,c.p.id,c.p.value,c.p.verifyKey)).json()).toEqual(c.p.receipt);expect((await post(a,change,{email:c.email,proofChallengeId:c.p.id,expectedMethodId:a.methodId},c.key)).json()).toEqual(c.issue);expect((await verify(a,change,c.id,c.value,finalKey)).json()).toEqual(done.json());
  expect((await verify(a,change,c.id,c.value==='00000000'?'11111111':'00000000',finalKey)).json().code).toBe("IDEMPOTENCY_KEY_REUSED");const other=await actor(true,a.id);expect((await verify(other,change,c.id,c.value,finalKey)).statusCode).not.toBe(200);expect(await active(a)).toHaveLength(1);
 });
 it("one current proof permits one new challenge; concurrent confirmation applies replacement once",async()=>{
  const a=await actor(),p=await proof(a);const r=await Promise.all([1,2].map(()=>post(a,change,{email:`${randomUUID()}@example.test`,proofChallengeId:p.id,expectedMethodId:a.methodId})));expect(r.filter(x=>x.statusCode===202)).toHaveLength(1);expect(r.filter(x=>x.json().code==='EMAIL_CURRENT_PROOF_REQUIRED')).toHaveLength(1);
  const id=r.find(x=>x.statusCode===202)!.json().challengeId,value=await code(id),key:string=randomUUID(),done=await Promise.all([verify(a,change,id,value,key),verify(a,change,id,value,key)]);expect(done.map(x=>x.statusCode)).toEqual([200,200]);expect(done[0].json()).toEqual(done[1].json());expect(await active(a)).toHaveLength(1);
 });
 it("wrong attempts and fifth lock survive resend; exact refused receipt retries do not add attempts",async()=>{
  const a=await actor(),r=await post(a,current,{expectedMethodId:a.methodId}),id=r.json().challengeId,value=await code(id),wrong=value==='00000000'?'11111111':'00000000',key:string=randomUUID();
  const first=await verify(a,current,id,wrong,key);expect(first.statusCode).toBe(422);expect(first.json().nativeEmailChangeReceipt).toMatchObject({operation:'email_change_current',command:'verify',recovery:'code',expectedMethodId:a.methodId});expect((await verify(a,current,id,wrong,key)).json()).toEqual(first.json());
  for(let i=0;i<3;i++)expect((await verify(a,current,id,wrong)).statusCode).toBe(422);await pool.query("UPDATE email_auth_challenges SET resend_after=now()-interval '1 second' WHERE id=$1",[id]);expect((await post(a,`${current}/${id}/resend`,{expectedGeneration:1})).statusCode).toBe(202);
  const newCode=await code(id,2),bad=newCode==='00000000'?'11111111':'00000000',last=await verify(a,current,id,bad,randomUUID(),2);expect(last.statusCode).toBe(429);expect(last.json().nativeEmailChangeReceipt.recovery).toBe('restart');expect((await pool.query("SELECT verify_attempts,state FROM email_auth_challenges WHERE id=$1",[id])).rows[0]).toEqual({verify_attempts:5,state:'locked'});expect((await active(a))[0].id).toBe(a.methodId);
 });
 it("target collision consumes new proof without replacing either account or merging identities",async()=>{
  const a=await actor(false),b=await actor(false),c=await target(a,b.email),key:string=randomUUID(),r=await verify(a,change,c.id,c.value,key);expect(r.statusCode,r.body).toBe(409);expect(r.json().code).toBe('EMAIL_ALREADY_LINKED');expect(r.json().nativeEmailChangeReceipt.recovery).toBe('restart');expect((await active(a))[0].id).toBe(a.methodId);expect((await active(b))[0].id).toBe(b.methodId);expect((await pool.query("SELECT state,code_ciphertext FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0]).toEqual({state:'consumed',code_ciphertext:null});expect((await verify(a,change,c.id,c.value,key)).json()).toEqual(r.json());
 });
 it("original15min freshness rechecks after User/family/credential/proof waits; stale refusal keeps original login",async()=>{
  for(const held of ['user','family','credential','proof']){
   const a=await actor(),r=await post(a,current,{expectedMethodId:a.methodId}),id=r.json().challengeId,value=await code(id),blocker=await pool.connect();let pending:ReturnType<typeof verify>|undefined;
   try{await blocker.query('BEGIN');await blocker.query(held==='user'?"SELECT id FROM users WHERE id=$1 FOR UPDATE":held==='family'?"SELECT session_id FROM native_refresh_families WHERE session_id=$1 FOR UPDATE":held==='credential'?"SELECT id FROM email_auth_methods WHERE id=$1 FOR UPDATE":"SELECT id FROM email_auth_challenges WHERE id=$1 FOR UPDATE",[held==='user'?a.id:held==='family'?a.sessionId:held==='credential'?a.methodId:id]);
    pending=verify(a,current,id,value);await waitForLock(held==='user'?'FROM users':held==='family'?'FROM native_refresh_families':held==='credential'?'FROM email_auth_methods':'FROM email_auth_challenges');await blocker.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);await blocker.query('COMMIT');const done=await pending;expect(done.statusCode,done.body).toBe(403);expect(done.json().code).toBe('RECENT_AUTH_REQUIRED');expect((await pool.query("SELECT state,verify_attempts FROM email_auth_challenges WHERE id=$1",[id])).rows[0]).toEqual({state:'sent',verify_attempts:0});expect((await app.inject({url:'/v1/me',headers:headers(a)})).statusCode).toBe(200);
   }finally{await blocker.query('ROLLBACK');blocker.release();await pending;}
  }
 });

 it("current-mailbox proof expiry is rechecked after rate-budget waits before new issue or resend",async()=>{
  for(const operation of ['issue','resend']){
   const a=await actor(),c=operation==='resend'?await target(a):null,p=c?.p??await proof(a),blocker=await pool.connect();let pending:ReturnType<typeof post>|undefined;
   try{
    await pool.query("UPDATE email_auth_challenges SET expires_at=clock_timestamp()+interval '2 seconds',resend_after=clock_timestamp()-interval '1 second' WHERE id=ANY($1::uuid[])",[[p.id,...(c?[c.id]:[])]]);
    await blocker.query('BEGIN');await blocker.query("SELECT key_hash FROM email_auth_rate_buckets WHERE bucket_kind='global_hour' FOR UPDATE");
    pending=operation==='issue'?post(a,change,{email:`${randomUUID()}@example.test`,proofChallengeId:p.id,expectedMethodId:a.methodId}):post(a,`${change}/${c!.id}/resend`,{expectedGeneration:1});
    await waitForLock('INSERT INTO email_auth_rate_buckets');await blocker.query('SELECT pg_sleep(2.1)');await blocker.query('COMMIT');const done=await pending;expect(done.statusCode,done.body).toBe(403);expect(done.json().code).toBe('EMAIL_CURRENT_PROOF_REQUIRED');expect(done.json().nativeEmailChangeReceipt.recovery).toBe('restart');expect((await active(a))[0].id).toBe(a.methodId);
    if(c)expect((await pool.query("SELECT generation,state FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0]).toEqual({generation:1,state:'sent'});else expect((await pool.query("SELECT id FROM email_auth_challenges WHERE change_proof_id=$1",[p.id])).rows).toHaveLength(0);
   }finally{await blocker.query('ROLLBACK');blocker.release();await pending;}
  }
 });

 it("queue failure rolls back new proof issuance reservation and receipt failure rolls back replacement or wrong attempt",async()=>{
  const a=await actor(),p=await proof(a),boss=await app.get(JobEnqueueService).ensureStarted(),send=vi.spyOn(boss,'send').mockRejectedValueOnce(Error('Synthetic CHANGE queue rollback')),email=`${randomUUID()}@example.test`,issueKey:string=randomUUID();
  expect((await post(a,change,{email,proofChallengeId:p.id,expectedMethodId:a.methodId},issueKey)).statusCode).toBe(500);send.mockRestore();expect((await pool.query("SELECT id FROM email_auth_challenges WHERE change_proof_id=$1",[p.id])).rows).toHaveLength(0);
  const r=await post(a,change,{email,proofChallengeId:p.id,expectedMethodId:a.methodId},issueKey);expect(r.statusCode,r.body).toBe(202);const id=r.json().challengeId,value=await code(id),key:string=randomUUID(),complete=vi.spyOn(app.get(IdempotencyService),'complete').mockRejectedValueOnce(Error('Synthetic CHANGE receipt rollback'));
  expect((await verify(a,change,id,value,key)).statusCode).toBe(500);complete.mockRestore();expect((await active(a))[0].id).toBe(a.methodId);expect((await pool.query("SELECT state FROM email_auth_challenges WHERE id=$1",[id])).rows[0].state).toBe('sent');expect((await verify(a,change,id,value,key)).statusCode).toBe(200);
  const b=await actor(),r2=await post(b,current,{expectedMethodId:b.methodId}),id2=r2.json().challengeId,v2=await code(id2),k2:string=randomUUID(),rollback=vi.spyOn(app.get(IdempotencyService),'complete').mockRejectedValueOnce(Error('Synthetic wrong attempt receipt rollback'));
  expect((await verify(b,current,id2,v2==='00000000'?'11111111':'00000000',k2)).statusCode).toBe(500);rollback.mockRestore();expect((await pool.query("SELECT verify_attempts FROM email_auth_challenges WHERE id=$1",[id2])).rows[0].verify_attempts).toBe(0);
 });
 it("CHANGE and REMOVE serialize on original User without losing the last usable credential",async()=>{
  const a=await actor(),c=await target(a);const [changed,removed]=await Promise.all([verify(a,change,c.id,c.value),app.inject({method:'DELETE',url:'/v1/me/auth-methods/email',headers:headers(a),payload:{expectedMethodId:a.methodId}})]);expect([200,409]).toContain(changed.statusCode);expect([200,409]).toContain(removed.statusCode);expect([changed.statusCode,removed.statusCode].filter(x=>x===200)).toHaveLength(1);expect((await pool.query("SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1",[a.id])).rows[0].n+(await active(a)).length).toBeGreaterThanOrEqual(1);
  const b=await actor(),d=await target(b);const parallel=await Promise.allSettled([verify(b,change,d.id,d.value),app.get(IdentityService).unlinkProvider(b.id,'vk')]);expect(parallel.every(x=>x.status==='fulfilled')).toBe(true);expect((await active(b))[0].email_canonical).toBe(d.email);expect((await pool.query('SELECT id FROM external_identities WHERE user_id=$1',[b.id])).rows).toHaveLength(0);
 });
});
