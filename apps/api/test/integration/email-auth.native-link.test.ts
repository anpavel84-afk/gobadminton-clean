import cookie from "@fastify/cookie";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthModule } from "../../src/auth/auth.module";
import { SESSION_COOKIE } from "../../src/auth/constants";
import { deliverEmail } from "../../src/auth/email-delivery";
import { FakeMailTransport } from "../../src/auth/mail-transport";
import { NativeSessionService } from "../../src/auth/native-session.service";
import { SessionService } from "../../src/auth/session.service";
import { type AppEnv, loadEnv } from "../../src/config/env";
import { createDatabase } from "../../src/database/client";
import { ProblemExceptionFilter } from "../../src/common/problem.filter";
import { JobEnqueueService } from "../../src/jobs/job-enqueue.service";
import { buildTestCoreModule } from "./test-core.module";
const run=process.env.RUN_DB_INTEGRATION==="1"?describe:describe.skip;
const base="/v1/me/auth-methods/email/link/challenges",clientId="native.email.test";
run("native email ADD with original session authority and immutable receipts",()=>{
 let app:NestFastifyApplication,pool:Pool,env:AppEnv,mail:FakeMailTransport,native:NativeSessionService,sessions:SessionService;
 beforeAll(async()=>{
  Object.assign(process.env,{NODE_ENV:"test",APP_ENV:"local",PUBLIC_API_ORIGIN:"https://127.0.0.1:3000",PUBLIC_WEB_ORIGIN:"https://127.0.0.1:3001",ALLOWED_WEB_ORIGINS:"https://127.0.0.1:3001",AUTH_PEPPER:"native-email-test-pepper-32chars!!",EMAIL_AUTH_TRANSPORT:"fake",EMAIL_AUTH_HMAC_SECRET:"native-email-test-hmac-32chars!!!!",EMAIL_AUTH_ENCRYPTION_SECRET:"native-email-test-encrypt-32chars!",EMAIL_AUTH_RATE_SECRET:"native-email-test-rate-32chars!!!!",NATIVE_AUTH_ENABLED:"1",NATIVE_AUTH_CLIENTS_JSON:JSON.stringify([{clientId,redirectUris:["https://app.example.test/auth/callback"]}]),COOKIE_SECURE:"true"});
  execFileSync("pnpm",["exec","tsx","src/database/migrate.ts"],{cwd:path.resolve(__dirname,"../.."),env:process.env,stdio:"inherit"});env=loadEnv();pool=createDatabase(env.DATABASE_URL).pool;
  const ref=await Test.createTestingModule({imports:[buildTestCoreModule(env,pool),AuthModule]}).compile();
  native=ref.get(NativeSessionService);sessions=ref.get(SessionService);mail=ref.get(FakeMailTransport);
  app=ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter({logger:false}));await app.register(cookie);app.setGlobalPrefix("v1");app.useGlobalFilters(new ProblemExceptionFilter());await app.init();await app.getHttpAdapter().getInstance().ready();
 });
 beforeEach(async()=>{vi.restoreAllMocks();await pool.query("DELETE FROM email_auth_rate_buckets");});
 afterAll(async()=>{await app?.close();await pool?.end();});
 async function actor(userId?:string){const id=userId??(await pool.query<{id:string}>("INSERT INTO users(display_name) VALUES('Synthetic native email') RETURNING id")).rows[0]!.id;
  if(!userId)await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,'vk','native-email-test',$2)",[id,randomUUID()]);
  return {id,...await native.transaction(c=>native.issue(c,id,clientId))};}
 type Actor=Awaited<ReturnType<typeof actor>>;
 const headers=(a:Actor,key:string=randomUUID())=>({authorization:`Bearer ${a.accessToken}`,"x-gb-email-auth":"1","idempotency-key":key});
 const post=(a:Actor,url:string,payload:Record<string,unknown>,key:string=randomUUID())=>app.inject({method:"POST",url,headers:headers(a,key),payload});
 async function issue(a:Actor,email=`${randomUUID()}@example.test`,key:string=randomUUID()) {const r=await post(a,base,{email},key);expect(r.statusCode,r.body).toBe(202);return {id:r.json().challengeId as string,email,key,response:r};}
 async function code(id:string,generation=1){await deliverEmail({pool,env,transport:mail,payload:{challengeId:id,generation}});const value=mail.read(`${id}:${generation}`)?.code;expect(value).toMatch(/^\d{8}$/);return value!;}
 const verify=(a:Actor,id:string,value:string,key:string=randomUUID(),generation=1)=>post(a,`${base}/${id}/verify`,{code:value,expectedGeneration:generation},key);
 async function waitForMailbox(email:string){for(let i=0;i<150;i++){const r=await pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%' AND query NOT LIKE '%pg_stat_activity%'");if(r.rows.length)return;await new Promise(r=>setTimeout(r,10));}throw Error(`No mailbox lock wait for synthetic test ${email.length}`);}
 it("normalizes ADD, preserves actor/session/User count and uses only minimum native binding",async()=>{
  const a=await actor(),before=(await pool.query("SELECT count(*)::int AS n FROM users")).rows;
  const c=await issue(a,`${randomUUID()}@EXAMPLE.TEST`),value=await code(c.id);
  expect(Object.keys(c.response.json()).sort()).toEqual(["challengeId","deliveryState","expiresAt","generation","operation","resendAvailableAt"].sort());expect(c.response.headers["set-cookie"]).toBeUndefined();
  const row=(await pool.query("SELECT transport,origin,browser_binding_hash,native_client_id,bound_user_id,bound_session_id FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0];expect(row).toEqual({transport:"native",origin:null,browser_binding_hash:null,native_client_id:clientId,bound_user_id:a.id,bound_session_id:a.sessionId});
  const done=await verify(a,c.id,value);expect(done.statusCode,done.body).toBe(200);expect(done.json()).toEqual({operation:"email_link",challengeId:c.id,generation:1,status:"linked"});expect(done.headers["set-cookie"]).toBeUndefined();
  expect((await pool.query("SELECT count(*)::int AS n FROM users")).rows).toEqual(before);expect((await pool.query("SELECT user_id,email_canonical FROM email_auth_methods WHERE user_id=$1",[a.id])).rows).toEqual([{user_id:a.id,email_canonical:c.email.toLowerCase()}]);expect((await pool.query("SELECT count(*)::int AS n FROM app_sessions WHERE user_id=$1",[a.id])).rows[0].n).toBe(1);
 });
 it("requires exact four opt-ins, JSON/flow/key; invalid and mixed credentials never fall back",async()=>{
  const a=await actor(),browser=await sessions.createConsumerSession(a.id),c=await issue(a);
  for(const url of ["/v1/auth/email/challenges",`${base}/${c.id}/status`]){const r=await post(a,url,{email:c.email,code:"12345678"});expect(r.statusCode,r.body).toBe(401);}
  for(const url of ["/v1/me/auth-methods/email/change/current/challenges","/v1/me/auth-methods/email/change/challenges"]){const r=await post(a,url,{email:c.email,code:"12345678"});expect(r.statusCode,r.body).toBe(422);expect(r.json().code).toBe("EMAIL_REQUEST_INVALID");}
  const invalidUnlink=await app.inject({method:"DELETE",url:"/v1/me/auth-methods/email",headers:headers(a),payload:{}});expect(invalidUnlink.statusCode).toBe(422);expect(invalidUnlink.json().code).toBe("EMAIL_REQUEST_INVALID");
  for(const authorization of ["invalid",`Bearer ${"x".repeat(43)}`,`Bearer ${a.accessToken}, Bearer ${a.accessToken}`])expect((await app.inject({method:"POST",url:base,headers:{...headers(a),authorization},payload:{email:c.email}})).statusCode).toBe(401);
  expect((await app.inject({method:"POST",url:base,headers:headers(a),cookies:{[SESSION_COOKIE]:browser.sessionToken},payload:{email:c.email}})).statusCode).toBe(403);
  for(const key of ["", "short", "x".repeat(129)])expect((await post(a,base,{email:c.email},key)).statusCode).toBe(400);
  expect((await app.inject({method:"POST",url:base,headers:{authorization:`Bearer ${a.accessToken}`,"idempotency-key":randomUUID()},payload:{email:c.email}})).statusCode).toBe(403);
  expect((await post(a,base,{email:c.email,returnPath:"/games"})).statusCode).toBe(422);
  expect((await post(a,`${base}/${c.id}/verify`,{code:"12345678"})).statusCode).toBe(422);
 });
 it("binds original user/session/client and keeps browser challenges isolated",async()=>{
  const a=await actor(),b=await actor(),same=await actor(a.id),c=await issue(a),value=await code(c.id);
  for(const wrong of [b,same]){expect((await verify(wrong,c.id,value)).statusCode).toBe(403);expect((await app.inject({url:`${base}/${c.id}`,headers:headers(wrong)})).statusCode).toBe(403);}
  await pool.query("UPDATE native_refresh_families SET client_id='unregistered' WHERE session_id=$1",[a.sessionId]);expect((await verify(a,c.id,value)).statusCode).toBe(401);
  await pool.query("UPDATE native_refresh_families SET client_id=$2 WHERE session_id=$1",[a.sessionId,clientId]);
  const browser=await sessions.createConsumerSession(a.id);const r=await app.inject({method:"POST",url:base,headers:{origin:"https://127.0.0.1:3001","x-gb-email-auth":"1","x-csrf-token":browser.csrfToken},cookies:{[SESSION_COOKIE]:browser.sessionToken},payload:{email:`${randomUUID()}@example.test`}});expect(r.statusCode,r.body).toBe(202);expect(Object.keys(r.json()).sort()).toEqual(["challengeId","deliveryState","expiresAt","resendAvailableAt"].sort());expect((await verify(a,r.json().challengeId,await code(r.json().challengeId))).statusCode).toBe(403);
 });
 it("replays exact completed issue/resend before mutable generation/expiry/recency gates without new queue or budgets",async()=>{
  const a=await actor(),c=await issue(a);await code(c.id);await pool.query("UPDATE email_auth_challenges SET resend_after=now()-interval '1 second' WHERE id=$1",[c.id]);
  const key:string=randomUUID(),rotated=await post(a,`${base}/${c.id}/resend`,{expectedGeneration:1},key);expect(rotated.statusCode,rotated.body).toBe(202);expect(rotated.json().generation).toBe(2);
  await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);await pool.query("UPDATE email_auth_challenges SET expires_at=now()-interval '1 second',generation=3 WHERE id=$1",[c.id]);
  const send=vi.spyOn(app.get(JobEnqueueService).getBoss(),"send");const budgets=(await pool.query("SELECT * FROM email_auth_rate_buckets ORDER BY key_hash,bucket_kind")).rows;
  const again=await post(a,base,{email:c.email},c.key),againResend=await post(a,`${base}/${c.id}/resend`,{expectedGeneration:1},key);expect(again.json()).toEqual(c.response.json());expect(againResend.json()).toEqual(rotated.json());expect(send).not.toHaveBeenCalled();expect((await pool.query("SELECT * FROM email_auth_rate_buckets ORDER BY key_hash,bucket_kind")).rows).toEqual(budgets);
  const fresh=await post(a,base,{email:`${randomUUID()}@example.test`});expect(fresh.statusCode).toBe(403);expect(fresh.json().code).toBe("RECENT_AUTH_REQUIRED");expect((await app.inject({url:"/v1/me",headers:headers(a)})).statusCode).toBe(200);
 });
 it("exact successful verify receipt survives proof cleanup/unlink/relink but never reapplies link",async()=>{
  const a=await actor(),c=await issue(a),value=await code(c.id),key:string=randomUUID(),done=await verify(a,c.id,value,key);expect(done.statusCode,done.body).toBe(200);
  await pool.query("UPDATE email_auth_methods SET status='revoked',revoked_at=now() WHERE user_id=$1",[a.id]);const other=`${randomUUID()}@example.test`;await pool.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$2)",[a.id,other]);await pool.query("DELETE FROM email_auth_challenges WHERE id=$1",[c.id]);await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);
  const replay=await verify(a,c.id,value,key);expect(replay.statusCode,replay.body).toBe(200);expect(replay.json()).toEqual(done.json());expect((await pool.query("SELECT email_canonical FROM email_auth_methods WHERE user_id=$1 AND status='active'",[a.id])).rows).toEqual([{email_canonical:other}]);
  const altered=await verify(a,c.id,value==="00000000"?"99999999":"00000000",key);expect(altered.statusCode).toBe(409);expect(altered.json().code).toBe("IDEMPOTENCY_KEY_REUSED");
  await pool.query("UPDATE native_refresh_families SET revoked_at=now() WHERE session_id=$1",[a.sessionId]);expect((await verify(a,c.id,value,key)).statusCode).toBe(401);
 });
 it("wrong attempts and fifth lock commit with immutable terminal receipts; retry does not spend another attempt",async()=>{
  const a=await actor(),c=await issue(a),value=await code(c.id),wrong=value==="00000000"?"99999999":"00000000";
  for(let n=1;n<=5;n++){const key:string=randomUUID(),result=await verify(a,c.id,wrong,key);expect(result.statusCode,result.body).toBe(n===5?429:422);expect(result.json().nativeEmailReceipt).toEqual({operation:'email_link',command:'verify',outcome:'refused',actorId:a.id,sessionId:a.sessionId,key,challengeId:c.id,generation:1,recovery:n===5?'restart':'code'});
   const mismatch=await verify(a,c.id,value,key);expect(mismatch.statusCode).toBe(409);expect(mismatch.json().nativeEmailReceipt).toBeUndefined();expect((await verify(a,c.id,wrong,key)).json()).toEqual(result.json());expect(result.headers['cache-control']).toBe('no-store');if(n===5)expect(result.headers['retry-after']).toBe('600');expect((await pool.query("SELECT verify_attempts FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0].verify_attempts).toBe(n);}
  expect((await pool.query("SELECT state,code_ciphertext FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0]).toEqual({state:"locked",code_ciphertext:null});expect((await verify(a,c.id,value)).statusCode).toBe(429);
 });
 it("correct collision consumes proof and error receipt atomically without moving credential or merging actors",async()=>{
  const owner=await actor(),a=await actor(),email=`${randomUUID()}@example.test`;await pool.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$2)",[owner.id,email]);const c=await issue(a,email),value=await code(c.id),key:string=randomUUID();
  const r=await verify(a,c.id,value,key);expect(r.statusCode,r.body).toBe(409);expect(r.json().code).toBe("EMAIL_ALREADY_LINKED");expect(r.json().nativeEmailReceipt).toEqual({operation:'email_link',command:'verify',outcome:'refused',actorId:a.id,sessionId:a.sessionId,key,challengeId:c.id,generation:1,recovery:'restart'});expect((await verify(a,c.id,value,key)).json()).toEqual(r.json());expect((await pool.query("SELECT state,code_ciphertext FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0]).toEqual({state:"consumed",code_ciphertext:null});expect((await pool.query("SELECT user_id FROM email_auth_methods WHERE email_canonical=$1 AND status='active'",[email])).rows).toEqual([{user_id:owner.id}]);expect((await pool.query("SELECT * FROM email_auth_methods WHERE user_id=$1",[a.id])).rows).toHaveLength(0);
 });
 it("queue failure rolls challenge/rotation/budget/reservation back and same key can execute after recovery",async()=>{
  const a=await actor(),email=`${randomUUID()}@example.test`,key:string=randomUUID();await app.get(JobEnqueueService).ensureStarted();const send=vi.spyOn(app.get(JobEnqueueService).getBoss(),"send").mockResolvedValue(null);
  const failed=await post(a,base,{email},key);expect(failed.statusCode,failed.body).toBe(503);expect((await pool.query("SELECT * FROM email_auth_challenges WHERE email_canonical=$1",[email])).rows).toHaveLength(0);expect((await pool.query("SELECT * FROM idempotency_records WHERE actor_id=$1",[a.id])).rows).toHaveLength(0);expect((await pool.query("SELECT * FROM email_auth_rate_buckets")).rows).toHaveLength(0);
  send.mockRestore();const c=await issue(a,email,key);await code(c.id);await pool.query("UPDATE email_auth_challenges SET resend_after=now()-interval '1 second' WHERE id=$1",[c.id]);const before=(await pool.query("SELECT generation,code_hash,code_ciphertext,send_count FROM email_auth_challenges WHERE id=$1",[c.id])).rows;
  const failResend=vi.spyOn(app.get(JobEnqueueService).getBoss(),"send").mockResolvedValue(null);expect((await post(a,`${base}/${c.id}/resend`,{expectedGeneration:1})).statusCode).toBe(503);expect((await pool.query("SELECT generation,code_hash,code_ciphertext,send_count FROM email_auth_challenges WHERE id=$1",[c.id])).rows).toEqual(before);failResend.mockRestore();
 });
 it("mailbox lock wait rereads database recency before issue, without User→mailbox inversion",async()=>{
  const a=await actor(),email=`${randomUUID()}@example.test`,client=await pool.connect();await client.query("BEGIN");await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`email-owner:${email}`]);
  try{const pending=post(a,base,{email});await waitForMailbox(email);await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);await client.query("COMMIT");const r=await pending;expect(r.statusCode,r.body).toBe(403);expect(r.json().code).toBe("RECENT_AUTH_REQUIRED");expect((await pool.query("SELECT * FROM email_auth_challenges WHERE email_canonical=$1",[email])).rows).toHaveLength(0);}finally{await client.query("ROLLBACK");client.release();}
 });
 it("User lock wait rereads family revocation and cannot spend proof/create a link",async()=>{
  const a=await actor(),c=await issue(a),value=await code(c.id),client=await pool.connect();await client.query("BEGIN");await client.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE",[a.id]);
  try{const pending=verify(a,c.id,value);await new Promise(r=>setTimeout(r,80));await client.query("UPDATE native_refresh_families SET revoked_at=now() WHERE session_id=$1",[a.sessionId]);await client.query("COMMIT");const r=await pending;expect(r.statusCode,r.body).toBe(401);expect((await pool.query("SELECT state FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0].state).toBe("sent");expect((await pool.query("SELECT * FROM email_auth_methods WHERE user_id=$1",[a.id])).rows).toHaveLength(0);}finally{await client.query("ROLLBACK");client.release();}
 });
 it("concurrent exact verify commits one receipt/link, other same-key caller observes the immutable result",async()=>{
  const a=await actor(),c=await issue(a),value=await code(c.id),key:string=randomUUID();const result=await Promise.all([verify(a,c.id,value,key),verify(a,c.id,value,key)]);expect(result.map(r=>r.statusCode)).toEqual([200,200]);expect(result[0].json()).toEqual(result[1].json());expect((await pool.query("SELECT * FROM email_auth_methods WHERE user_id=$1",[a.id])).rows).toHaveLength(1);
  const records=(await pool.query("SELECT request_hash,response_body::text AS body FROM idempotency_records WHERE actor_id=$1",[a.id])).rows;expect(records).toHaveLength(2);for(const row of records){expect(row.request_hash).toMatch(/^[a-f0-9]{64}$/);expect(row.body).not.toContain(value);expect(row.request_hash).not.toBe(createHash("sha256").update(value).digest("hex"));}expect((await pool.query("SELECT code_ciphertext FROM email_auth_challenges WHERE id=$1",[c.id])).rows[0].code_ciphertext).toBeNull();
 });
});
