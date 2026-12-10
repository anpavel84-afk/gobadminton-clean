import cookie from "@fastify/cookie";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthModule } from "../../src/auth/auth.module";
import { SESSION_COOKIE } from "../../src/auth/constants";
import { IdentityService } from "../../src/auth/identity.service";
import { NativeSessionService } from "../../src/auth/native-session.service";
import { SessionService } from "../../src/auth/session.service";
import { IdempotencyService } from "../../src/common/idempotency.service";
import { JobEnqueueService } from "../../src/jobs/job-enqueue.service";
import { type AppEnv, loadEnv } from "../../src/config/env";
import { createDatabase } from "../../src/database/client";
import { ProblemExceptionFilter } from "../../src/common/problem.filter";
import { buildTestCoreModule } from "./test-core.module";
const run=process.env.RUN_DB_INTEGRATION==="1"?describe:describe.skip;
const route="/v1/me/auth-methods/email",clientId="native.email.unlink.test";
run("native email REMOVE exact credential and owned receipts",()=>{
 let app:NestFastifyApplication,pool:Pool,native:NativeSessionService,sessions:SessionService;
 beforeAll(async()=>{
  Object.assign(process.env,{NODE_ENV:"test",APP_ENV:"local",PUBLIC_API_ORIGIN:"https://127.0.0.1:3000",PUBLIC_WEB_ORIGIN:"https://127.0.0.1:3001",ALLOWED_WEB_ORIGINS:"https://127.0.0.1:3001",AUTH_PEPPER:"native-unlink-test-pepper-32chars!",EMAIL_AUTH_TRANSPORT:"fake",EMAIL_AUTH_HMAC_SECRET:"native-unlink-test-hmac-32chars!!!",EMAIL_AUTH_ENCRYPTION_SECRET:"native-unlink-test-encrypt-32char",EMAIL_AUTH_RATE_SECRET:"native-unlink-test-rate-32chars!!!",NATIVE_AUTH_ENABLED:"1",NATIVE_AUTH_CLIENTS_JSON:JSON.stringify([{clientId,redirectUris:["https://app.example.test/auth/callback"]}]),COOKIE_SECURE:"true"});
  execFileSync("pnpm",["exec","tsx","src/database/migrate.ts"],{cwd:path.resolve(__dirname,"../.."),env:process.env,stdio:"inherit"});const env:AppEnv=loadEnv();pool=createDatabase(env.DATABASE_URL).pool;
  const ref=await Test.createTestingModule({imports:[buildTestCoreModule(env,pool),AuthModule]}).compile();native=ref.get(NativeSessionService);sessions=ref.get(SessionService);
  app=ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter({logger:false}));await app.register(cookie);app.setGlobalPrefix("v1");app.useGlobalFilters(new ProblemExceptionFilter());await app.init();await app.getHttpAdapter().getInstance().ready();
 });
 beforeEach(()=>vi.restoreAllMocks());afterAll(async()=>{await app?.close();await pool?.end();});
 async function actor(oauth=true,userId?:string){const id=userId??(await pool.query<{id:string}>("INSERT INTO users(display_name) VALUES('Synthetic REMOVE') RETURNING id")).rows[0]!.id;
  if(oauth&&!userId)await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,'vk','native-unlink-test',$2)",[id,randomUUID()]);
  return {id,...await native.transaction(c=>native.issue(c,id,clientId))};}
 type Actor=Awaited<ReturnType<typeof actor>>;
 async function email(a:Actor){const address=`${randomUUID()}@example.test`;return (await pool.query<{id:string}>("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$2) RETURNING id",[a.id,address])).rows[0]!.id;}
 const headers=(a:Actor,key:string=randomUUID())=>({authorization:`Bearer ${a.accessToken}`,"x-gb-email-auth":"1","idempotency-key":key});
 const remove=(a:Actor,id:string,key:string=randomUUID())=>app.inject({method:"DELETE",url:route,headers:headers(a,key),payload:{expectedMethodId:id}});
 const count=async(a:Actor)=>(await pool.query("SELECT (SELECT count(*) FROM external_identities WHERE user_id=$1)+(SELECT count(*) FROM email_auth_methods WHERE user_id=$1 AND status='active') AS n",[a.id])).rows[0].n;
 async function waitForLock(fragment:string){for(let i=0;i<150;i++){const r=await pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE $1 AND query NOT LIKE '%pg_stat_activity%'",[`%${fragment}%`]);if(r.rows.length)return;await new Promise(r=>setTimeout(r,10));}throw Error('Own deterministic lock waiter absent');}
 it("native inventory adds exact owner-only ID; browser shape and valid actor/session survive one removal without delivery",async()=>{
  const a=await actor(),id=await email(a),browser=await sessions.createConsumerSession(a.id),before=(await pool.query("SELECT count(*) FROM users")).rows;
  const own=await app.inject({url:"/v1/me/auth-methods",headers:headers(a)});expect(own.json().items.find((x:{method:string})=>x.method==="email").methodId).toBe(id);
  const web=await app.inject({url:"/v1/me/auth-methods",cookies:{[SESSION_COOKIE]:browser.sessionToken}});expect(web.json().items.find((x:{method:string})=>x.method==="email").methodId).toBeUndefined();
  const jobs=vi.spyOn(app.get(JobEnqueueService),"ensureStarted");const r=await remove(a,id);expect(r.statusCode,r.body).toBe(200);expect(r.json()).toEqual({operation:"email_unlink",status:"unlinked",expectedMethodId:id});expect(jobs).not.toHaveBeenCalled();expect(r.headers["set-cookie"]).toBeUndefined();
  expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[id])).rows[0].status).toBe("revoked");expect((await app.inject({url:"/v1/me",headers:headers(a)})).json().id).toBe(a.id);expect((await pool.query("SELECT count(*) FROM users")).rows).toEqual(before);
 });
 it("closed DELETE rejects malformed/mixed credentials/body/flow/key and preserves closed native CHANGE bodies",async()=>{
  const a=await actor(),id=await email(a),browser=await sessions.createConsumerSession(a.id);
  for(const payload of [{},{expectedMethodId:"bad"},{expectedMethodId:id,actorId:a.id},{expectedMethodId:id,email:"private@example.test"}])expect((await app.inject({method:"DELETE",url:route,headers:headers(a),payload})).statusCode).toBe(422);
  expect((await app.inject({method:"DELETE",url:route,headers:headers(a),cookies:{[SESSION_COOKIE]:browser.sessionToken},payload:{expectedMethodId:id}})).statusCode).toBe(403);
  for(const authorization of ["invalid",`Bearer ${"x".repeat(43)}`,`Bearer ${a.accessToken}, Bearer ${a.accessToken}`])expect((await app.inject({method:"DELETE",url:route,headers:{...headers(a),authorization},payload:{expectedMethodId:id}})).statusCode).toBe(401);
  for(const key of ["short","x".repeat(129)])expect((await remove(a,id,key)).statusCode).toBe(400);
  expect((await app.inject({method:"DELETE",url:route,headers:{authorization:`Bearer ${a.accessToken}`,"idempotency-key":randomUUID()},payload:{expectedMethodId:id}})).statusCode).toBe(403);
  for(const url of ["/v1/me/auth-methods/email/change/challenges","/v1/me/auth-methods/email/change/current/challenges"]){const r=await app.inject({method:"POST",url,headers:headers(a),payload:{email:"new@example.test"}});expect(r.statusCode).toBe(422);expect(r.json().code).toBe("EMAIL_REQUEST_INVALID");}
  expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[id])).rows[0].status).toBe("active");
 });
 it("replacement confirmation gives immutable owned terminal refusal, never revokes the new credential",async()=>{
  const a=await actor(),old=await email(a);await pool.query("UPDATE email_auth_methods SET status='revoked',revoked_at=now() WHERE id=$1",[old]);const replacement=await email(a),key:string=randomUUID();
  const r=await remove(a,old,key);expect(r.statusCode,r.body).toBe(409);expect(r.json().code).toBe("EMAIL_METHOD_CHANGED");expect(r.json().nativeEmailUnlinkReceipt).toEqual({operation:"email_unlink",outcome:"refused",actorId:a.id,sessionId:a.sessionId,key,expectedMethodId:old});
  await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);expect((await remove(a,old,key)).json()).toEqual(r.json());expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[replacement])).rows[0].status).toBe("active");
 });
 it("last usable email refuses atomically and exact receipt stays refused after another method is added",async()=>{
  const a=await actor(false),id=await email(a),key:string=randomUUID(),r=await remove(a,id,key);expect(r.statusCode,r.body).toBe(409);expect(r.json().code).toBe("LAST_AUTH_METHOD");
  expect((await pool.query("SELECT reservation_state,status_code FROM idempotency_records WHERE actor_id=$1",[a.id])).rows).toEqual([{reservation_state:"completed",status_code:409}]);
  await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,'vk','native-unlink-test',$2)",[a.id,randomUUID()]);expect((await remove(a,id,key)).json()).toEqual(r.json());expect((await remove(a,id)).statusCode).toBe(200);
 });
 it("success receipt replays after recency/removal/relink; changed body and other session cannot adopt it",async()=>{
  const a=await actor(),id=await email(a),key:string=randomUUID(),done=await remove(a,id,key);expect(done.statusCode).toBe(200);const replacement=await email(a),same=await actor(false,a.id),other=await actor();
  await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);expect((await remove(a,id,key)).json()).toEqual(done.json());
  for(const [who,target] of [[a,replacement],[same,id]] as const){const r=await remove(who,target,key);expect(r.statusCode).toBe(409);expect(r.json().code).toBe("IDEMPOTENCY_KEY_REUSED");expect(r.json().nativeEmailUnlinkReceipt).toBeUndefined();}
  const foreign=await remove(other,replacement);expect(foreign.statusCode).toBe(409);expect(foreign.json().code).toBe("EMAIL_METHOD_CHANGED");expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[replacement])).rows[0].status).toBe("active");
  const stale=await remove(a,replacement);expect(stale.statusCode).toBe(403);expect(stale.json().code).toBe("RECENT_AUTH_REQUIRED");expect(stale.json().nativeEmailUnlinkReceipt).toBeUndefined();expect((await app.inject({url:"/v1/me",headers:headers(a)})).statusCode).toBe(200);
  await pool.query("UPDATE native_refresh_families SET revoked_at=now() WHERE session_id=$1",[a.sessionId]);expect((await remove(a,id,key)).statusCode).toBe(401);
 });
 it("parallel OAuth and email removals share User lock and leave one usable credential",async()=>{
  const a=await actor(),id=await email(a);const r=await Promise.allSettled([remove(a,id),app.get(IdentityService).unlinkProvider(a.id,"vk")]);
  expect(Number(await count(a))).toBe(1);const http=r[0];expect(http.status).toBe("fulfilled");if(http.status==="fulfilled")expect([200,409]).toContain(http.value.statusCode);
  expect(r.filter(x=>x.status==="rejected").length+(http.status==="fulfilled"&&http.value.statusCode===409?1:0)).toBe(1);
 });
 it("User lock wait rereads revoked family and new-command recency without changing the method",async()=>{
  for(const revoked of [false,true]){const a=await actor(),id=await email(a),c=await pool.connect();await c.query("BEGIN");await c.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE",[a.id]);
   try{const pending=remove(a,id);await waitForLock("FROM users");if(revoked)await c.query("UPDATE native_refresh_families SET revoked_at=now() WHERE session_id=$1",[a.sessionId]);else await c.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);await c.query("COMMIT");const r=await pending;expect(r.statusCode,r.body).toBe(revoked?401:403);expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[id])).rows[0].status).toBe("active");}
   finally{await c.query("ROLLBACK");c.release();}}
 });
 it("family or credential row lock wait rereads original age and refuses before mutation",async()=>{
  for(const kind of ["family","credential"]){const a=await actor(),id=await email(a),c=await pool.connect();await c.query("BEGIN");
   if(kind==="family")await c.query("SELECT session_id FROM native_refresh_families WHERE session_id=$1 FOR UPDATE",[a.sessionId]);else await c.query("SELECT id FROM email_auth_methods WHERE id=$1 FOR UPDATE",[id]);
   try{const pending=remove(a,id);await waitForLock(kind==="family"?"native_refresh_families WHERE session_id":"email_auth_methods WHERE user_id");await c.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.sessionId]);await c.query("COMMIT");const r=await pending;expect(r.statusCode,r.body).toBe(403);expect(r.json().code).toBe("RECENT_AUTH_REQUIRED");expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[id])).rows[0].status).toBe("active");}
   finally{await c.query("ROLLBACK");c.release();}}
 });
 it("receipt write failure rolls success and refusal reservations back; same key recovers without second mutation",async()=>{
  for(const oauth of [true,false]){const a=await actor(oauth),id=await email(a),key:string=randomUUID(),complete=vi.spyOn(app.get(IdempotencyService),"complete").mockRejectedValueOnce(Error("synthetic receipt rollback"));
   expect((await remove(a,id,key)).statusCode).toBe(500);complete.mockRestore();expect((await pool.query("SELECT status,version FROM email_auth_methods WHERE id=$1",[id])).rows[0]).toMatchObject({status:"active",version:1});expect((await pool.query("SELECT * FROM idempotency_records WHERE actor_id=$1",[a.id])).rows).toHaveLength(0);
   const r=await remove(a,id,key);expect(r.statusCode,r.body).toBe(oauth?200:409);expect((await remove(a,id,key)).json()).toEqual(r.json());}
 });
 it("legacy cookie DELETE keeps Origin/CSRF/recent-auth, shared guard and original wire result",async()=>{
  const a=await actor(),id=await email(a),browser=await sessions.createConsumerSession(a.id),opts={method:"DELETE" as const,url:route,cookies:{[SESSION_COOKIE]:browser.sessionToken},payload:{}};
  expect((await app.inject({...opts,headers:{origin:"https://127.0.0.1:3001","x-gb-email-auth":"1"}})).statusCode).toBe(403);
  const r=await app.inject({...opts,headers:{origin:"https://127.0.0.1:3001","x-gb-email-auth":"1","x-csrf-token":browser.csrfToken}});expect(r.statusCode,r.body).toBe(200);expect(r.json()).toEqual({unlinked:true});expect((await pool.query("SELECT status FROM email_auth_methods WHERE id=$1",[id])).rows[0].status).toBe("revoked");
 });
});
