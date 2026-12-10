import cookie from "@fastify/cookie";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AUTH_PROVIDER_OVERRIDES } from "../../src/auth/providers/registry";
import type { AuthProviderAdapter, VerifiedIdentity } from "../../src/auth/providers/types";
import { AUTH_BINDING_COOKIE } from "../../src/auth/constants";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { AuthModule } from "../../src/auth/auth.module";
import { AuthMethodService } from "../../src/auth/auth-method.service";
import { SessionService } from "../../src/auth/session.service";
import { NativeSessionService } from "../../src/auth/native-session.service";
import { NativeAuthService } from "../../src/auth/native-auth.service";
import { ConsumerAuthService } from "../../src/auth/consumer-auth.service";
import { ActorFenceService } from "../../src/common/actor-fence.service";
import { NATIVE_BINDING_COOKIE, SESSION_COOKIE } from "../../src/auth/constants";
import { s256 } from "../../src/auth/native-auth-security";
import { loadEnv } from "../../src/config/env";
import { createDatabase } from "../../src/database/client";
import { buildTestCoreModule } from "./test-core.module";

// Requires the existing disposable local DB harness, migrated through 0074 by the parent.
// A skipped run is NOT_TESTED. Never supplies or discovers live credentials.
const run = process.env.RUN_DB_INTEGRATION === "1" ? describe : describe.skip;
run("native auth atomic handoff and refresh foundation",()=>{
  let app:NestFastifyApplication;
  let pool:ReturnType<typeof createDatabase>["pool"];
  let sessions:SessionService, native:NativeSessionService;
  const origin="https://dev.gobadminton.ru", clientId="android.test",redirectUri="https://app.example.test/auth/callback";
  const env=loadEnv({NODE_ENV:"test",APP_ENV:"stage",AUTH_PEPPER:"native99-fixture-pepper-not-live-32chars",DATABASE_URL:process.env.DATABASE_URL??"postgres://gobadminton:gobadminton@127.0.0.1:15432/gobadminton",
    VK_REDIRECT_URI:"https://localhost:3000/v1/auth/vk/callback",YANDEX_REDIRECT_URI:"https://localhost:3000/v1/auth/yandex/callback",
    PUBLIC_API_ORIGIN:origin,PUBLIC_WEB_ORIGIN:origin,ALLOWED_WEB_ORIGINS:origin,COOKIE_SECURE:"true",NATIVE_AUTH_ENABLED:"1",
    NATIVE_AUTH_CLIENTS_JSON:JSON.stringify([{clientId,redirectUris:[redirectUri]}])});
  let verified:VerifiedIdentity|null=null;
  let providerCalls=0;
  const adapter=(provider:"vk"|"yandex"):AuthProviderAdapter=>({key:provider,configured:true,
    async startAuthorization(input){return {authorizationUrl:`https://provider.test/authorize?state=${input.state}`};},
    async exchangeCode(){providerCalls++;return {accessToken:"fake-provider-token"};},
    async fetchVerifiedIdentity(){if(!verified)throw Error("No fake identity");return {...verified};}});
  beforeAll(async()=>{
    pool=createDatabase(env.DATABASE_URL).pool;
    expect((await pool.query("SELECT to_regclass('native_refresh_tokens')::text AS name")).rows[0]?.name).toBe("native_refresh_tokens");
    const module=await Test.createTestingModule({imports:[buildTestCoreModule(env,pool),AuthModule]}).overrideProvider(AUTH_PROVIDER_OVERRIDES).useValue([adapter("vk"),adapter("yandex")]).compile();
    app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({logger:false}));
    await app.register(cookie);app.setGlobalPrefix("v1");await app.init();await app.getHttpAdapter().getInstance().ready();
    sessions=app.get(SessionService);native=app.get(NativeSessionService);
  });
  // Independent fake-browser scenarios share one injected loopback IP; isolate its rate window.
  beforeEach(async ()=>{await pool.query("DELETE FROM native_auth_budgets");});
  afterAll(async()=>{await app?.close();await pool?.end();});
  async function browser() {
    const id=randomUUID();await pool.query("INSERT INTO users(id,display_name) VALUES($1,'Native fixture')",[id]);
    const issued=await sessions.createConsumerSession(id);
    return {id,...issued,cookie:`${SESSION_COOKIE}=${issued.sessionToken}`};
  }
  let accepted98Transaction:unknown;
  async function handoff(actor:Awaited<ReturnType<typeof browser>>) {
    const verifier="v".repeat(43),state="state".repeat(8);
    const created=await app.inject({method:"POST",url:"/v1/auth/native/transactions",payload:{clientId,redirectUri,codeChallenge:s256(verifier),codeChallengeMethod:"S256",state,returnPath:"/games"}});
    expect(created.statusCode).toBe(200);const tx=created.json();accepted98Transaction=tx;expect(tx.browserStartUrl).toBe(`${origin}/auth/native?transactionId=${tx.transactionId}`);
    const url=`/v1/auth/native/transactions/${tx.transactionId}`;
    expect((await app.inject({url:url+"/complete"})).statusCode).toBe(404);
    const binding=await app.inject({method:"POST",url:url+"/bind",headers:{origin,"x-native-auth":"1"},payload:{}});
    expect(binding.statusCode).toBe(200);
    const set=binding.headers["set-cookie"];
    const nonce=(Array.isArray(set)?set:[set]).find(item=>item?.startsWith(NATIVE_BINDING_COOKIE+"="))!.split(";")[0]!;
    expect((await app.inject({method:"POST",url:url+"/bind",headers:{origin,"x-native-auth":"1"},payload:{}})).statusCode).toBe(403);
    const headers={origin,"x-native-auth":"1",cookie:`${actor.cookie}; ${nonce}`,"x-csrf-token":actor.csrfToken};
    expect((await app.inject({method:"POST",url:url+"/bind",headers,payload:{}})).statusCode).toBe(200);
    const complete=await app.inject({method:"POST",url:url+"/complete",headers,payload:{}});
    expect(complete.statusCode).toBe(200);expect(complete.headers["cache-control"]).toBe("no-store");
    expect((await app.inject({method:"POST",url:url+"/complete",headers,payload:{}})).statusCode).toBe(409);
    const callback=new URL(complete.json().callbackUrl);expect([...callback.searchParams.keys()].sort()).toEqual(["code","state"]);expect(callback.searchParams.get("state")).toBe(state);
    return {clientId,redirectUri,code:callback.searchParams.get("code")!,verifier};
  }
  async function login(actor:Awaited<ReturnType<typeof browser>>) {
    const payload=await handoff(actor),response=await app.inject({method:"POST",url:"/v1/auth/native/exchange",payload});
    expect(response.statusCode).toBe(200);
    if(process.env.NATIVE99_COMPAT_OUTPUT) {
      const identity=await app.inject({url:"/v1/me",headers:{authorization:`Bearer ${response.json().accessToken}`}});
      expect(identity.statusCode).toBe(200);
      writeFileSync(process.env.NATIVE99_COMPAT_OUTPUT,JSON.stringify({transaction:accepted98Transaction,credentials:response.json(),me:identity.json(),at:Date.now()}),{mode:0o600});
    }
    return response.json() as {accessToken:string;refreshToken:string;sessionId:string};
  }
  const inventoryUrl="/v1/me/auth-methods";
  async function connected(actor:Awaited<ReturnType<typeof browser>>,provider="vk") {
    const email=`private-${randomUUID()}@example.test`;
    await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,$2,'inventory-test',$3)",[actor.id,provider,randomUUID()]);
    await pool.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$2)",[actor.id,email]);
    return email;
  }
  async function waitForLock(pid:number,queryFragment?:string) {
    for(let i=0;i<200;i++) {
      const row=(await pool.query("SELECT wait_event_type,query FROM pg_stat_activity WHERE pid=$1",[pid])).rows[0];
      if(row?.wait_event_type==="Lock" && (!queryFragment || row.query.includes(queryFragment))) return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    throw Error("Expected real PostgreSQL lock wait");
  }
  it("returns only the authenticated native account's masked methods and preserves browser inventory",async()=>{
    const a=await browser(),b=await browser(),empty=await browser();
    const emailA=await connected(a),emailB=await connected(b,"yandex");
    for(const [actor,,provider] of [[a,emailA,"vk"],[b,emailB,"yandex"]] as const) {
      const issued=await login(actor),headers={authorization:`Bearer ${issued.accessToken}`};
      const response=await app.inject({url:inventoryUrl,headers});
      expect(response.statusCode,response.body).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const items=response.json().items;
      const methodId=(await pool.query<{id:string}>("SELECT id FROM email_auth_methods WHERE user_id=$1 AND status='active'",[actor.id])).rows[0]!.id;
      const browserExpected=[
        {method:provider,type:"oauth",status:"connected",linkedAt:expect.any(String)},
        {method:"email",type:"email_code",status:"connected",maskedEmail:"p***@example.test",linkedAt:expect.any(String)},
      ];
      expect(items).toEqual(browserExpected.map(item=>item.method==="email"?{...item,methodId}:item));
      for(const secret of [emailA,emailB,a.id,b.id,issued.accessToken,issued.refreshToken,issued.sessionId]) expect(response.body).not.toContain(secret);
      const cookie=await app.inject({url:inventoryUrl,headers:{cookie:actor.cookie}});
      expect(cookie.statusCode).toBe(200);expect(cookie.json()).toEqual({items:browserExpected});expect(cookie.body).not.toContain(methodId);expect(cookie.headers["cache-control"]).toBe("no-store");
      expect((await app.inject({url:inventoryUrl,headers:{...headers,cookie:actor.cookie}})).statusCode).toBe(403);
      // Other provider routes retain their existing cookie-only policy.
      expect((await app.inject({url:"/v1/me/linked-providers",headers})).statusCode).toBe(401);
      await sessions.revokeSession(issued.sessionId);
      expect((await app.inject({url:inventoryUrl,headers})).statusCode).toBe(401);
    }
    const issued=await login(empty);
    expect((await app.inject({url:inventoryUrl,headers:{authorization:`Bearer ${issued.accessToken}`}})).json()).toEqual({items:[]});
    expect((await app.inject({url:inventoryUrl})).statusCode).toBe(401);
    expect((await app.inject({url:inventoryUrl,headers:{authorization:"Bearer invalid"}})).statusCode).toBe(401);
    await pool.query("UPDATE native_access_tokens SET expires_at=now()-interval '1 second' WHERE session_id=$1",[issued.sessionId]);
    expect((await app.inject({url:inventoryUrl,headers:{authorization:`Bearer ${issued.accessToken}`}})).statusCode).toBe(401);
  });
  it.each(["revoke","disable"] as const)("refuses inventory when %s commits before the waiting actor fence",async(action)=>{
    const actor=await browser(),issued=await login(actor);await connected(actor);
    const principal=await native.lookup(issued.accessToken),blocker=await pool.connect();
    const inventoryPool=new Pool({connectionString:env.DATABASE_URL,max:1});
    const service=new AuthMethodService(inventoryPool,app.get(ActorFenceService));
    let outcome:Promise<unknown>|undefined;
    try {
      const pid=(await inventoryPool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await blocker.query("BEGIN");await blocker.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE",[actor.id]);
      outcome=service.inventory(principal).then(value=>value,error=>error);
      await waitForLock(pid);
      if(action==="revoke") await blocker.query("UPDATE app_sessions SET revoked_at=clock_timestamp() WHERE id=$1",[issued.sessionId]);
      else await blocker.query("UPDATE users SET status='disabled' WHERE id=$1",[actor.id]);
      await blocker.query("COMMIT");
      expect(await outcome).toMatchObject({status:401});
      expect((await app.inject({url:inventoryUrl,headers:{authorization:`Bearer ${issued.accessToken}`}})).statusCode).toBe(401);
    } finally {await blocker.query("ROLLBACK");blocker.release();await outcome;await inventoryPool.end();}
  });
  it("holds the authorized actor through both real reads before session revocation can commit",async()=>{
    const actor=await browser(),issued=await login(actor);await connected(actor);
    const principal=await native.lookup(issued.accessToken),blocker=await pool.connect();
    const inventoryPool=new Pool({connectionString:env.DATABASE_URL,max:1});
    const revokePool=new Pool({connectionString:env.DATABASE_URL,max:1});
    const service=new AuthMethodService(inventoryPool,app.get(ActorFenceService));
    let reading:ReturnType<AuthMethodService["inventory"]>|undefined,revoking:Promise<void>|undefined;
    try {
      const readPid=(await inventoryPool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const revokePid=(await revokePool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await blocker.query("BEGIN");await blocker.query("LOCK TABLE email_auth_methods IN ACCESS EXCLUSIVE MODE");
      reading=service.inventory(principal);
      await waitForLock(readPid,"SELECT id, email_display");
      revoking=new SessionService(revokePool,env).revokeSession(issued.sessionId);
      await waitForLock(revokePid,"FOR NO KEY UPDATE");
      await blocker.query("COMMIT");
      const result=await reading;expect(result.items.map(item=>item.method)).toEqual(["vk","email"]);
      await revoking;
      await expect(service.inventory(principal)).rejects.toMatchObject({status:401});
      const other=await browser();
      await expect(service.inventory({userId:other.id,sessionId:issued.sessionId})).rejects.toMatchObject({status:401});
    } finally {
      await blocker.query("ROLLBACK");blocker.release();
      await Promise.allSettled([reading,revoking]);await inventoryPool.end();await revokePool.end();
    }
  });
  it("consumes a handoff atomically, enforces verifier, stores hashes, separates browser/native and owned routes",async()=>{
    const actor=await browser(),grant=await handoff(actor);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/exchange",payload:{...grant,verifier:"wrong".repeat(10)}})).statusCode).toBe(401);
    const results=await Promise.all([1,2].map(()=>app.inject({method:"POST",url:"/v1/auth/native/exchange",payload:grant})));
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,401]);
    const issued=results.find(r=>r.statusCode===200)!.json();const headers={authorization:`Bearer ${issued.accessToken}`};
    const me=await app.inject({url:"/v1/me",headers});expect(me.statusCode).toBe(200);expect(me.json()).toMatchObject({id:actor.id,session:{audience:"consumer_native"}});expect(me.json()).not.toHaveProperty("csrfToken");
    expect((await app.inject({url:"/v1/me",headers:{cookie:actor.cookie}})).json().csrfToken).toBe(actor.csrfToken);
    expect((await app.inject({url:"/v1/me/sessions",headers})).json().items).toHaveLength(2);
    expect((await app.inject({url:"/v1/me/linked-providers",headers})).statusCode).toBe(401);
    expect((await app.inject({url:"/v1/me",headers:{...headers,cookie:actor.cookie}})).statusCode).toBe(403);
    expect((await app.inject({url:"/v1/me",headers:{authorization:"Bearer invalid"}})).statusCode).toBe(401);
    expect((await sessions.lookupActiveSession(issued.accessToken))).toBeNull();
    const stored=await pool.query("SELECT to_jsonb(t)::text AS value FROM native_auth_transactions t WHERE code_hash=$1",[native.hash(grant.code)]);
    expect(stored.rows[0].value).not.toContain(grant.code);
    const credentials=await pool.query("SELECT token_hash FROM native_access_tokens WHERE session_id=$1 UNION ALL SELECT token_hash FROM native_refresh_tokens WHERE session_id=$1",[issued.sessionId]);
    expect(credentials.rows.map(r=>r.token_hash)).not.toContain(issued.accessToken);expect(credentials.rows.map(r=>r.token_hash)).not.toContain(issued.refreshToken);
    const other=await browser();
    await expect(sessions.revokeOwnedSession({userId:other.id,currentSessionId:other.session.id,sessionId:issued.sessionId})).rejects.toMatchObject({status:404});
    expect((await app.inject({method:"DELETE",url:`/v1/me/sessions/${actor.session.id}`,headers:{...headers,"idempotency-key":randomUUID()}})).statusCode).toBe(200);
    expect(await sessions.lookupActiveSession(actor.sessionToken)).toBeNull();
    const extra=await sessions.createConsumerSession(actor.id);
    expect((await app.inject({method:"DELETE",url:`/v1/me/sessions/${issued.sessionId}`,headers:{...headers,"idempotency-key":randomUUID()}})).statusCode).toBe(409);
    const revoked=await app.inject({method:"POST",url:"/v1/me/sessions/revoke-others",headers:{...headers,"idempotency-key":randomUUID()},payload:{}});
    expect(revoked.statusCode).toBe(200);expect(revoked.json().revokedCount).toBe(1);
    expect(await sessions.lookupActiveSession(extra.sessionToken)).toBeNull();
    expect((await app.inject({url:"/v1/me/sessions",headers})).json().items[0].current).toBe(true);
  });
  it("serializes refresh, commits replay revocation and retains consumed history",async()=>{
    const issued=await login(await browser());
    const rotated=await Promise.allSettled([native.refresh(issued.refreshToken,clientId),native.refresh(issued.refreshToken,clientId)]);
    expect(rotated.filter(r=>r.status==="fulfilled")).toHaveLength(1);expect(rotated.filter(r=>r.status==="rejected")).toHaveLength(1);
    await expect(native.lookup(issued.accessToken)).rejects.toMatchObject({status:401});
    const winner=rotated.find(r=>r.status==="fulfilled");if(winner?.status!=="fulfilled") throw Error("Expected rotation");
    await expect(native.lookup(winner.value.accessToken)).rejects.toMatchObject({status:401});
    const row=(await pool.query("SELECT s.revoked_at,t.consumed_at FROM app_sessions s JOIN native_refresh_tokens t ON t.session_id=s.id WHERE t.token_hash=$1",[native.hash(issued.refreshToken)])).rows[0];
    expect(row.revoked_at).not.toBeNull();expect(row.consumed_at).not.toBeNull();
  });
  it("rejects revoked grants, inactive/restricted users, expiry, and supports expired-access logout with refresh",async()=>{
    const actor=await browser(),grant=await handoff(actor);await sessions.revokeSession(actor.session.id);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/exchange",payload:grant})).statusCode).toBe(401);
    const second=await browser(),issued=await login(second);
    await pool.query("UPDATE native_access_tokens SET expires_at=now()-interval '1 second' WHERE session_id=$1",[issued.sessionId]);
    await expect(native.lookup(issued.accessToken)).rejects.toMatchObject({status:401});
    expect(await native.logout({clientId,refreshToken:issued.refreshToken})).toEqual({ok:true});
    expect(await native.logout({clientId,refreshToken:issued.refreshToken})).toEqual({ok:true});
    expect(await sessions.lookupActiveSession(second.sessionToken)).not.toBeNull();
    const third=await browser(),thirdSession=await login(third);await pool.query("UPDATE users SET status='disabled' WHERE id=$1",[third.id]);
    await expect(native.refresh(thirdSession.refreshToken,clientId)).rejects.toMatchObject({status:401});
    const restricted=new NativeSessionService(pool,{...env,USER_RESTRICTIONS_INTERNAL_ENABLED:true},new ActorFenceService({...env,USER_RESTRICTIONS_INTERNAL_ENABLED:true}));
    const fourth=await browser(),fourthSession=await login(fourth);
    const adminUser=await browser();
    const principal=(await pool.query("INSERT INTO admin_principals(user_id) VALUES($1) RETURNING id",[adminUser.id])).rows[0].id;
    await pool.query("INSERT INTO user_restrictions(user_id,capability,reason_code,expires_at,created_by) VALUES($1,'account.access','test_native',now()+interval '1 hour',$2)",[fourth.id,principal]);
    await expect(restricted.lookup(fourthSession.accessToken)).rejects.toMatchObject({status:401});
    await expect(restricted.refresh(fourthSession.refreshToken,clientId)).rejects.toMatchObject({status:403});
    expect((await pool.query("SELECT revoked_at FROM app_sessions WHERE id=$1",[fourthSession.sessionId])).rows[0].revoked_at).toBeNull();
    await pool.query("UPDATE native_refresh_families SET idle_expires_at=now()-interval '1 second' WHERE session_id=$1",[fourthSession.sessionId]);
    await expect(native.refresh(fourthSession.refreshToken,clientId)).rejects.toMatchObject({status:401});
  });
  it("post-lock fence rechecks a native session revoked while waiting; disabled transport never falls back",async()=>{
    const actor=await browser(),issued=await login(actor),blocker=await pool.connect(),waiter=await pool.connect();
    try {
      await blocker.query("BEGIN");await blocker.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE",[actor.id]);
      await waiter.query("BEGIN");
      const pid=(await waiter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const fenced=expect(app.get(ActorFenceService).assertActiveConsumerInTransaction(waiter,{actorId:actor.id,sessionId:issued.sessionId})).rejects.toMatchObject({status:401});
      let waiting=false;
      for(let i=0;i<100;i++) {
        waiting=(await pool.query("SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",[pid])).rows[0]?.waiting===true;
        if(waiting) break;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      expect(waiting).toBe(true);
      await blocker.query("UPDATE app_sessions SET revoked_at=now() WHERE id=$1",[issued.sessionId]);await blocker.query("COMMIT");
      await fenced;await waiter.query("ROLLBACK");
    } finally {await blocker.query("ROLLBACK");await waiter.query("ROLLBACK");blocker.release();waiter.release();}
    const disabled=new NativeSessionService(pool,{...env,NATIVE_AUTH_ENABLED:false},app.get(ActorFenceService));
    const consumer=new ConsumerAuthService({...env,NATIVE_AUTH_ENABLED:false},sessions,{} as never,disabled);
    await expect(consumer.requirePrincipal({headers:{authorization:`Bearer ${issued.accessToken}`},raw:{rawHeaders:[]}} as never)).rejects.toMatchObject({status:404});
  });
  it("bounds transaction retention and preserves a live transaction and handoff across transaction expiry",async()=>{
    const actor=await browser(),grant=await handoff(actor),prefix=`retention-${randomUUID()}-`;
    const created=await app.inject({method:"POST",url:"/v1/auth/native/transactions",payload:{
      clientId,redirectUri,codeChallenge:s256("v".repeat(43)),codeChallengeMethod:"S256",state:"s".repeat(32)}});
    expect(created.statusCode).toBe(200);
    const liveHash=native.hash(created.json().transactionId);
    // The completed grant is still valid for 60 seconds, although its transaction just expired.
    await pool.query("UPDATE native_auth_transactions SET expires_at=now()-interval '1 second' WHERE code_hash=$1",[native.hash(grant.code)]);
    await pool.query(`INSERT INTO native_auth_transactions(id_hash,client_id,redirect_uri,challenge,callback_state,return_path,expires_at)
      SELECT $1||i,$2,$3,$4,$5,'/games',now()-interval '100 years' FROM generate_series(1,103) i`,
      [prefix,clientId,redirectUri,s256("v".repeat(43)),"s".repeat(32)]);
    const remaining=async()=>Number((await pool.query("SELECT count(*) FROM native_auth_transactions WHERE id_hash LIKE $1",[prefix+"%"])).rows[0].count);
    await app.get(NativeAuthService).budget({ip:"retention-test"} as never,"retention-test");
    expect(await remaining()).toBe(3);
    expect((await pool.query("SELECT id_hash FROM native_auth_transactions WHERE id_hash=$1",[liveHash])).rowCount).toBe(1);
    expect((await pool.query("SELECT id_hash FROM native_auth_transactions WHERE code_hash=$1",[native.hash(grant.code)])).rowCount).toBe(1);
    const exchanged=await app.inject({method:"POST",url:"/v1/auth/native/exchange",payload:grant});
    expect(exchanged.statusCode).toBe(200);
    expect(await remaining()).toBe(0);
    // A consumed grant never gains a replay window from the retention exception.
    expect((await app.inject({method:"POST",url:"/v1/auth/native/exchange",payload:grant})).statusCode).toBe(401);
  });
  it("bounds expired access/history deletion, retains live and revoked family replay history and all session audit rows",async()=>{
    const live=await login(await browser()),liveRotation=await native.refresh(live.refreshToken,clientId);
    const revoked=await login(await browser()),revokedRotation=await native.refresh(revoked.refreshToken,clientId);
    await native.logout({clientId,refreshToken:revokedRotation.refreshToken});
    const actor=await browser(),expired=await login(actor),prefix=`retention-${randomUUID()}-`;
    await pool.query("UPDATE native_refresh_families SET absolute_expires_at=now()-interval '1 second' WHERE session_id=$1",[expired.sessionId]);
    await pool.query("UPDATE native_access_tokens SET expires_at=now()-interval '100 years' WHERE session_id=$1",[expired.sessionId]);
    await pool.query(`INSERT INTO native_access_tokens(token_hash,session_id,expires_at)
      SELECT $1||i,$2,now()-interval '100 years' FROM generate_series(1,102) i`,[prefix,expired.sessionId]);
    await pool.query(`INSERT INTO native_refresh_tokens(token_hash,session_id,consumed_at)
      SELECT $1||i,$2,now() FROM generate_series(1,102) i`,[prefix,expired.sessionId]);
    const validAccess=prefix+"valid-access";
    await pool.query("INSERT INTO native_access_tokens(token_hash,session_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')",[validAccess,expired.sessionId]);
    const counts=async()=>(await pool.query(`SELECT
      (SELECT count(*)::int FROM native_access_tokens WHERE session_id=$1 AND expires_at<=now()) AS access,
      (SELECT count(*)::int FROM native_refresh_tokens WHERE session_id=$1) AS refresh,
      (SELECT count(*)::int FROM native_refresh_families WHERE session_id=$1) AS family`,[expired.sessionId])).rows[0];
    await native.cleanupExpired();
    expect(await counts()).toEqual({access:3,refresh:3,family:1});
    await native.cleanupExpired();
    expect(await counts()).toEqual({access:0,refresh:0,family:1});
    expect((await pool.query("SELECT token_hash FROM native_access_tokens WHERE token_hash=$1",[validAccess])).rowCount).toBe(1);
    // An idle-expired but not absolutely expired family must retain consumed history too.
    await pool.query("UPDATE native_refresh_families SET idle_expires_at=now()-interval '1 second' WHERE session_id=$1",[revoked.sessionId]);
    await Promise.all([native.cleanupExpired(),native.cleanupExpired()]);
    expect(await counts()).toEqual({access:0,refresh:0,family:1});
    await pool.query("UPDATE native_access_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[validAccess]);
    await native.cleanupExpired();
    expect(await counts()).toEqual({access:0,refresh:0,family:0});
    for (const issued of [live,revoked]) {
      expect((await pool.query("SELECT consumed_at FROM native_refresh_tokens WHERE token_hash=$1",[native.hash(issued.refreshToken)])).rows[0]?.consumed_at).toBeInstanceOf(Date);
      expect((await pool.query("SELECT session_id FROM native_refresh_families WHERE session_id=$1",[issued.sessionId])).rowCount).toBe(1);
    }
    expect((await pool.query("SELECT revoked_at FROM native_refresh_families WHERE session_id=$1",[revoked.sessionId])).rows[0].revoked_at).toBeInstanceOf(Date);
    expect((await native.lookup(liveRotation.accessToken)).sessionId).toBe(live.sessionId);
    // The browser and expired native audit records survive credential retention.
    expect((await pool.query("SELECT id FROM app_sessions WHERE id=ANY($1::uuid[])",[[actor.session.id,expired.sessionId]])).rowCount).toBe(2);
    expect(await sessions.lookupActiveSession(actor.sessionToken)).not.toBeNull();
  });
  it("returns 401 if expiry cleanup removes the family after refresh identity lookup while waiting for User",async()=>{
    const actor=await browser(),issued=await login(actor),blocker=await pool.connect();
    // One real DB connection gives a stable backend PID for deterministic lock-wait observation.
    const refreshPool=new Pool({connectionString:env.DATABASE_URL,max:1});
    const refreshing=new NativeSessionService(refreshPool,env,app.get(ActorFenceService));
    let outcome:Promise<unknown>|undefined;
    try {
      const pid=(await refreshPool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await pool.query("UPDATE native_refresh_families SET absolute_expires_at=now()-interval '1 second' WHERE session_id=$1",[issued.sessionId]);
      await pool.query("UPDATE native_access_tokens SET expires_at=now()-interval '1 second' WHERE session_id=$1",[issued.sessionId]);
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE",[actor.id]);
      outcome=refreshing.refresh(issued.refreshToken,clientId).then(value=>value,error=>error);
      let waiting=false;
      for(let i=0;i<100;i++) {
        waiting=(await pool.query("SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",[pid])).rows[0]?.waiting===true;
        if(waiting) break;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      expect(waiting).toBe(true);
      await native.cleanupExpired();
      expect((await pool.query("SELECT session_id FROM native_refresh_families WHERE session_id=$1",[issued.sessionId])).rowCount).toBe(0);
      await blocker.query("COMMIT");
      expect(await outcome).toMatchObject({status:401});
    } finally {
      await blocker.query("ROLLBACK");blocker.release();
      await outcome;await refreshPool.end();
    }
  });
  async function detachActor(email=true) {
    const actor=await browser();
    for(const provider of ["vk","yandex"] as const) await pool.query(`INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,$2,'native99-fixture',$3)`,[actor.id,provider,randomUUID()]);
    if(email) await pool.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$2)",[actor.id,`${randomUUID()}@example.test`]);
    return {actor,issued:await login(actor)};
  }
  async function reauthStart(fixture:Awaited<ReturnType<typeof detachActor>>,provider:"vk"|"yandex"="vk") {
    const headers={authorization:`Bearer ${fixture.issued.accessToken}`},verifier="n".repeat(43),state="r".repeat(43);
    const created=await app.inject({method:"POST",url:"/v1/auth/native/reauth/transactions",headers,payload:{clientId,redirectUri,codeChallenge:s256(verifier),codeChallengeMethod:"S256",state,operation:"oauth_detach",provider}});
    expect(created.statusCode,created.body).toBe(200);const tx=created.json(),url=`/v1/auth/native/transactions/${tx.transactionId}`;
    const bind=await app.inject({method:"POST",url:url+"/bind",headers:{origin,"x-native-auth":"1"},payload:{}});expect(bind.statusCode,bind.body).toBe(200);expect(bind.json()).toMatchObject({purpose:"native_reauth",provider});
    const cookie=String(bind.headers["set-cookie"]).split(";")[0]!;
    const start=await app.inject({method:"POST",url:url+"/reauth-start",headers:{origin,"x-native-auth":"1",cookie},payload:{}});expect(start.statusCode,start.body).toBe(200);
    const authCookie=String(start.headers["set-cookie"]).split(";")[0]!;expect(authCookie.startsWith(AUTH_BINDING_COOKIE+"=")).toBe(true);
    const authState=new URL(start.json().authorizationUrl).searchParams.get("state")!;
    const target=(await pool.query("SELECT issuer_namespace,subject FROM external_identities WHERE user_id=$1 AND provider_key=$2",[fixture.actor.id,provider])).rows[0];
    const identity:VerifiedIdentity={provider,issuerNamespace:target.issuer_namespace,subject:target.subject,email:"same-email@example.test"};
    return {fixture,provider,headers,verifier,state,tx,url,cookie:`${cookie}; ${authCookie}`,authState,identity};
  }
  async function finishReauth(grant:Awaited<ReturnType<typeof reauthStart>>,identity=grant.identity) {
    verified=identity;
    const response=await app.inject({method:"GET",url:`/v1/auth/${grant.provider}/callback?code=fresh-code&state=${grant.authState}${grant.provider==="vk"?"&device_id=fake-device":""}`,headers:{cookie:grant.cookie}});
    expect(response.statusCode).toBe(302);
    expect(String(response.headers["set-cookie"])).not.toContain(SESSION_COOKIE+"=");
    return response;
  }
  async function proofFor(fixture:Awaited<ReturnType<typeof detachActor>>,provider:"vk"|"yandex"="vk") {
    const grant=await reauthStart(fixture,provider),response=await finishReauth(grant);
    expect(response.headers.location).toMatch(new RegExp("^"+redirectUri.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")));
    const callback=new URL(String(response.headers.location));
    const body={transactionId:grant.tx.transactionId,clientId,redirectUri,code:callback.searchParams.get("code")!,verifier:grant.verifier};
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/exchange",headers:grant.headers,payload:{...body,verifier:"x".repeat(43)}})).statusCode).toBe(401);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/exchange",headers:grant.headers,payload:{...body,redirectUri:redirectUri+"/other"}})).statusCode).toBe(401);
    const exchanged=await app.inject({method:"POST",url:"/v1/auth/native/reauth/exchange",headers:grant.headers,payload:body});expect(exchanged.statusCode,exchanged.body).toBe(200);
    return {...grant,proof:exchanged.json(),exchangeBody:body};
  }
  const detach=(grant:Awaited<ReturnType<typeof proofFor>>,key=randomUUID())=>app.inject({method:"POST",url:"/v1/auth/native/reauth/detach",headers:{...grant.headers,"idempotency-key":key},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}});

  it("#522 native detach proves VK/Yandex without creating users/sessions and commits only on explicit final action",async()=>{
    for(const provider of ["vk","yandex"] as const) {
      const fixture=await detachActor();
      const before=(await pool.query("SELECT (SELECT count(*)::int FROM users) AS users,(SELECT count(*)::int FROM app_sessions) AS sessions")).rows[0];
      const calls=providerCalls,grant=await proofFor(fixture,provider);
      expect(providerCalls).toBe(calls+1);
      expect((await pool.query("SELECT (SELECT count(*)::int FROM users) AS users,(SELECT count(*)::int FROM app_sessions) AS sessions")).rows[0]).toEqual(before);
      expect((await pool.query("SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1",[fixture.actor.id])).rows[0].n).toBe(2);
      expect(grant.proof).toMatchObject({operation:"oauth_detach",provider,transactionId:grant.tx.transactionId});expect(grant.proof).not.toHaveProperty("accessToken");
      const result=await detach(grant);expect(result.statusCode,result.body).toBe(200);
      expect(result.json()).toMatchObject({status:"detached",provider});
      expect((await app.inject({url:"/v1/me",headers:grant.headers})).json()).toMatchObject({id:fixture.actor.id,session:{id:fixture.issued.sessionId}});
    }
  });
  it("#522 native detach rejects cookie completion, wrong identity and purpose confusion without ordinary login fallback",async()=>{
    const fixture=await detachActor(),grant=await reauthStart(fixture);
    const shortcut=await app.inject({method:"POST",url:grant.url+"/complete",headers:{origin,"x-native-auth":"1",cookie:`${grant.cookie}; ${fixture.actor.cookie}`,"x-csrf-token":fixture.actor.csrfToken},payload:{}});expect(shortcut.statusCode).toBe(403);
    const before=(await pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n;
    const wrong=await finishReauth(grant,{...grant.identity,subject:"unlinked-subject",email:grant.identity.email});expect(wrong.headers.location).toContain("REAUTH_FAILED");
    expect((await pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n).toBe(before);
    expect((await pool.query("SELECT completed_at,proof_hash FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0]).toEqual({completed_at:null,proof_hash:null});
    const good=await proofFor(fixture);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/exchange",payload:{clientId,redirectUri,code:good.exchangeBody.code,verifier:good.verifier}})).statusCode).toBe(401);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/transactions",headers:{cookie:fixture.actor.cookie},payload:{}})).statusCode).toBe(403);
  });
  it("#522 native detach binds exact session/PKCE, one-use code and target generation, and native refresh cannot renew proof age",async()=>{
    const fixture=await detachActor(),grant=await proofFor(fixture),other=await login(fixture.actor);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/detach",headers:{authorization:`Bearer ${other.accessToken}`,"idempotency-key":randomUUID()},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}})).statusCode).toBe(401);
    const foreign=await detachActor();
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/detach",headers:{authorization:`Bearer ${foreign.issued.accessToken}`,"idempotency-key":randomUUID()},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}})).statusCode).toBe(401);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/exchange",headers:grant.headers,payload:grant.exchangeBody})).statusCode).toBe(401);
    await pool.query("UPDATE native_auth_transactions SET proof_verified_at=clock_timestamp()-interval '601 seconds',proof_expires_at=clock_timestamp()-interval '2 seconds' WHERE id_hash=$1",[native.hash(grant.tx.transactionId)]);
    const refreshed=await app.inject({method:"POST",url:"/v1/auth/native/refresh",payload:{clientId,refreshToken:fixture.issued.refreshToken}});expect(refreshed.statusCode).toBe(200);grant.headers.authorization=`Bearer ${refreshed.json().accessToken}`;
    expect((await detach(grant)).json()).toMatchObject({code:"REAUTH_PROOF_EXPIRED"});
    const changed=await proofFor(fixture);
    await pool.query("DELETE FROM external_identities WHERE user_id=$1 AND provider_key='vk'",[fixture.actor.id]);
    await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,'vk',$2,$3)",[fixture.actor.id,changed.identity.issuerNamespace,changed.identity.subject]);
    expect((await detach(changed)).json()).toMatchObject({code:"REAUTH_TARGET_CHANGED"});
  });
  it("#522 native detach exact-key receipt survives relink/expiry while new key/proof/session cannot replay authority",async()=>{
    const fixture=await detachActor(),grant=await proofFor(fixture),key=randomUUID();
    const results=await Promise.all([detach(grant,key),detach(grant,key)]);expect(results.map(r=>r.statusCode)).toEqual([200,200]);expect(results[0]!.json()).toEqual(results[1]!.json());
    await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,'vk','native99-fixture',$2)",[fixture.actor.id,randomUUID()]);
    await pool.query("UPDATE native_auth_transactions SET expires_at=now()-interval '1 minute',code_expires_at=now()-interval '1 minute',proof_verified_at=now()-interval '601 seconds',proof_expires_at=now()-interval '2 seconds' WHERE id_hash=$1",[native.hash(grant.tx.transactionId)]);
    expect((await detach(grant,key)).json()).toEqual(results[0]!.json());
    expect((await pool.query("SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1 AND provider_key='vk'",[fixture.actor.id])).rows[0].n).toBe(1);
    expect((await detach(grant,randomUUID())).statusCode).toBe(409);
    const forged={...grant,proof:{...grant.proof,proof:"z".repeat(43)}};expect((await detach(forged,key)).statusCode).toBe(409);
  });
  it("#522 native detach cleanup-expired unresolved proof is business refusal without losing login; valid proof survives outer expiry",async()=>{
    const fixture=await detachActor(),grant=await proofFor(fixture),hash=native.hash(grant.tx.transactionId);
    await pool.query("UPDATE native_auth_transactions SET expires_at=now()-interval '2 minutes',code_expires_at=now()-interval '2 minutes',proof_verified_at=now()-interval '602 seconds',proof_expires_at=now()-interval '3 seconds' WHERE id_hash=$1",[hash]);
    expect((await pool.query("SELECT proof_consumed_at,retain_until FROM native_auth_transactions WHERE id_hash=$1",[hash])).rows[0]).toEqual({proof_consumed_at:null,retain_until:null});
    // The real endpoint budget cleanup deletes the expired row BEFORE detach authorizes its proof.
    const response=await detach(grant);expect((await pool.query("SELECT 1 FROM native_auth_transactions WHERE id_hash=$1",[hash])).rowCount).toBe(0);
    expect(response.statusCode,response.body).toBe(409);expect(response.json()).toMatchObject({code:"REAUTH_PROOF_EXPIRED"});
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/detach",headers:{authorization:`Bearer ${"z".repeat(43)}`,"idempotency-key":randomUUID()},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}})).statusCode).toBe(401);
    expect((await app.inject({url:"/v1/me",headers:grant.headers})).json()).toMatchObject({id:fixture.actor.id,session:{id:fixture.issued.sessionId}});
    expect((await pool.query("SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1",[fixture.actor.id])).rows[0].n).toBe(2);
    expect((await pool.query("SELECT count(*)::int AS n FROM idempotency_records WHERE actor_id=$1 AND operation='identity.provider.unlink'",[fixture.actor.id])).rows[0].n).toBe(0);
    const valid=await proofFor(fixture);
    await pool.query("UPDATE native_auth_transactions SET expires_at=now()-interval '2 minutes',code_expires_at=now()-interval '2 minutes' WHERE id_hash=$1",[native.hash(valid.tx.transactionId)]);
    expect((await detach(valid)).statusCode).toBe(200); // GREATEST already keeps the still-valid proof.
  });
  it("#522 native detach concurrent last-method deletion leaves one usable method and only one consumed proof",async()=>{
    const fixture=await detachActor(false),a=await proofFor(fixture,"vk"),b=await proofFor(fixture,"yandex");
    const results=await Promise.all([detach(a),detach(b)]);expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);expect(results.find(r=>r.statusCode===409)!.json().code).toBe("LAST_AUTH_METHOD");
    expect((await pool.query("SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1",[fixture.actor.id])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM native_auth_transactions WHERE user_id=$1 AND proof_consumed_at IS NOT NULL",[fixture.actor.id])).rows[0].n).toBe(1);
  });
  it("#522 native detach cancellation and revocation while waiting fence the late write",async()=>{
    const fixture=await detachActor(),cancelled=await proofFor(fixture);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/reauth/cancel",headers:cancelled.headers,payload:{transactionId:cancelled.tx.transactionId}})).statusCode).toBe(200);expect((await detach(cancelled)).statusCode).toBe(409);
    const grant=await proofFor(fixture),blocker=await pool.connect();
    try {
      await blocker.query("BEGIN");await blocker.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE",[fixture.actor.id]);
      const waiting=app.inject({method:"POST",url:"/v1/auth/native/reauth/detach",headers:{...grant.headers,"idempotency-key":randomUUID()},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}});const response=waiting.then(value=>value);
      let observed=false;
      for(let i=0;i<200;i++){const rows=await pool.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR NO KEY UPDATE%'");if(rows.rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,10));}
      expect(observed).toBe(true);await blocker.query("UPDATE app_sessions SET revoked_at=clock_timestamp() WHERE id=$1",[fixture.issued.sessionId]);await blocker.query("COMMIT");expect((await response).statusCode).toBe(401);
    } finally {await blocker.query("ROLLBACK");blocker.release();}
    expect((await pool.query("SELECT proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_consumed_at).toBeNull();
  });
  it("#522 native detach rolls proof/deletion/receipt back together and migration rollback refuses live management state",async()=>{
    const fixture=await detachActor(),grant=await proofFor(fixture),key=randomUUID();
    const suffix=randomUUID().replaceAll('-',''),fn=`native99_fail_${suffix}`,trigger=`native99_trigger_${suffix}`;
    await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'native99 deterministic rollback'; END $$`);
    await pool.query(`CREATE TRIGGER ${trigger} BEFORE DELETE ON external_identities FOR EACH ROW WHEN(OLD.user_id='${fixture.actor.id}'::uuid) EXECUTE FUNCTION ${fn}()`);
    try {expect((await detach(grant,key)).statusCode).toBe(500);expect((await pool.query("SELECT proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_consumed_at).toBeNull();}
    finally {await pool.query(`DROP TRIGGER ${trigger} ON external_identities;DROP FUNCTION ${fn}()`);}
    expect((await detach(grant,key)).statusCode).toBe(200);
    await expect(pool.query(readFileSync(path.resolve(__dirname,"../../migrations/rollback/0073_native_identity_detach_reauth.sql"),"utf8"))).rejects.toThrow("native reauth state must expire");
  });

  async function attachActor(provider:"vk"|"yandex"="vk") {
    const actor=await browser(),source=provider==="vk"?"yandex":"vk";
    await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject) VALUES($1,$2,'native100-existing',$3)",[actor.id,source,randomUUID()]);
    return {actor,issued:await login(actor)};
  }
  async function attachStart(fixture:Awaited<ReturnType<typeof attachActor>>,provider:"vk"|"yandex"="vk") {
    const headers={authorization:`Bearer ${fixture.issued.accessToken}`},verifier="a".repeat(43),state="b".repeat(43);
    const payload={clientId,redirectUri,codeChallenge:s256(verifier),codeChallengeMethod:"S256",state,operation:"oauth_attach",provider};
    const create=await app.inject({method:"POST",url:"/v1/auth/native/attach/transactions",headers,payload});expect(create.statusCode,create.body).toBe(200);
    const tx=create.json(),url=`/v1/auth/native/transactions/${tx.transactionId}`;
    const bound=await app.inject({method:"POST",url:url+"/bind",headers:{origin,"x-native-auth":"1"},payload:{}});expect(bound.json()).toMatchObject({ok:true,purpose:"native_attach",provider});
    const nonce=String(bound.headers["set-cookie"]).split(";")[0]!;
    const start=await app.inject({method:"POST",url:url+"/attach-start",headers:{origin,"x-native-auth":"1",cookie:nonce},payload:{}});expect(start.statusCode,start.body).toBe(200);
    return {fixture,provider,headers,verifier,state,tx,url,nonce,payload,cookie:`${nonce}; ${String(start.headers["set-cookie"]).split(";")[0]}`,authState:new URL(start.json().authorizationUrl).searchParams.get("state")!,identity:{provider,issuerNamespace:"native100-verified",subject:randomUUID(),email:"must-not-autolink@example.test",displayName:"Private unused",avatarUrl:"https://private.test/avatar"} as VerifiedIdentity};
  }
  async function attachFinish(grant:Awaited<ReturnType<typeof attachStart>>,identity=grant.identity) {
    verified=identity;
    return app.inject({method:"GET",url:`/v1/auth/${grant.provider}/callback?code=fresh-code&state=${grant.authState}${grant.provider==="vk"?"&device_id=fake-device":""}`,headers:{cookie:grant.cookie}});
  }
  async function attachProof(fixture:Awaited<ReturnType<typeof attachActor>>,provider:"vk"|"yandex"="vk") {
    const grant=await attachStart(fixture,provider),finish=await attachFinish(grant);expect(finish.statusCode).toBe(302);
    const code=new URL(String(finish.headers.location)).searchParams.get("code")!;expect(code).toBeTruthy();
    const exchangeBody={transactionId:grant.tx.transactionId,clientId,redirectUri,code,verifier:grant.verifier};
    const response=await app.inject({method:"POST",url:"/v1/auth/native/attach/exchange",headers:grant.headers,payload:exchangeBody});expect(response.statusCode,response.body).toBe(200);
    return {...grant,exchangeBody,proof:response.json() as {proof:string;transactionId:string;expiresAt:string}};
  }
  function attachCommit(grant:Awaited<ReturnType<typeof attachProof>>,key=randomUUID()) {
    return app.inject({method:"POST",url:"/v1/auth/native/attach/commit",headers:{...grant.headers,"idempotency-key":key},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}});
  }
  it("#522 native attach staging uses one DB timestamp for the exact600s and original-recency caps",async()=>{
    // Execute the actual service UPDATE with the exact migration CHECK. A local stepped
    // clock makes the original microsecond race deterministic, without changing production SQL.
    const source=readFileSync(path.resolve(__dirname,"../../src/auth/native-auth.service.ts"),"utf8");
    const stage=source.slice(source.indexOf("  async finishAttach("),source.indexOf("  async exchangeAttach("));
    const sql=stage.match(/await client\.query\(`([\s\S]*?)`,\[row\.id_hash,actor\.sessionId,this\.native\.hash\(code\),sealed,binding\]\)/)?.[1];
    const migration=readFileSync(path.resolve(__dirname,"../../migrations/0074_native_identity_attach.sql"),"utf8");
    const constraint=migration.match(/ADD CONSTRAINT native_reauth_proof_lifetime CHECK \(([\s\S]*?)\),\s*ADD CONSTRAINT native_reauth_proof_state/)?.[1];
    expect(sql).toBeTypeOf("string");expect(constraint).toBeTypeOf("string");
    const client=await pool.connect(),schema=`native100_clock_${randomUUID().replaceAll("-","")}`,sessionId=randomUUID();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA ${schema}; CREATE SEQUENCE ${schema}.ticks;
        CREATE FUNCTION ${schema}.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$
          SELECT TIMESTAMPTZ '2026-12-10 00:00:00+00'+nextval('${schema}.ticks')*interval '1 microsecond' $$;
        SET LOCAL search_path TO ${schema},pg_catalog,public;
        CREATE TEMP TABLE app_sessions(id uuid PRIMARY KEY,authenticated_at timestamptz) ON COMMIT DROP;
        CREATE TEMP TABLE native_auth_transactions(id_hash text PRIMARY KEY,purpose text,reauth_started_at timestamptz,
          completed_at timestamptz,proof_verified_at timestamptz,proof_expires_at timestamptz,code_hash text,
          code_expires_at timestamptz,attach_identity_ciphertext text,attach_identity_hash text,
          CONSTRAINT native_reauth_proof_lifetime CHECK (${constraint})) ON COMMIT DROP;`);
      expect((await client.query("SELECT clock_timestamp()<>clock_timestamp() AS advances")).rows[0].advances).toBe(true);
      for(const age of [2,10]) {
        await client.query("TRUNCATE pg_temp.app_sessions,pg_temp.native_auth_transactions");
        await client.query("INSERT INTO pg_temp.app_sessions VALUES($1,TIMESTAMPTZ '2026-12-10 00:00:00+00'-$2::int*interval '1 minute')",[sessionId,age]);
        await client.query("INSERT INTO pg_temp.native_auth_transactions(id_hash,purpose,reauth_started_at) VALUES('clock-proof','native_attach',TIMESTAMPTZ '2026-12-09 23:59:59+00')");
        await client.query(sql!,["clock-proof",sessionId,"code","sealed-minimum-tuple","binding"]);
        const row=(await client.query(`SELECT proof_expires_at=proof_verified_at+interval '10 minutes' AS ten_cap,
          proof_expires_at=authenticated_at+interval '15 minutes' AS recent_cap,
          code_expires_at=proof_verified_at+interval '60 seconds' AS handoff,
          completed_at=proof_verified_at AND proof_expires_at>proof_verified_at AS valid
          FROM pg_temp.native_auth_transactions CROSS JOIN pg_temp.app_sessions`)).rows[0];
        expect(row).toEqual({ten_cap:age===2,recent_cap:age===10,handoff:true,valid:true});
      }
    } finally {await client.query("ROLLBACK");client.release();}
  });
  it("#522 native attach provider callback stages only and explicit confirmation links minimum identity to original account",async()=>{
    for(const provider of ["vk","yandex"] as const) {
      const fixture=await attachActor(provider),before=(await pool.query("SELECT count(*)::int AS n FROM app_sessions WHERE user_id=$1",[fixture.actor.id])).rows[0].n,grant=await attachProof(fixture,provider);
      expect((await pool.query("SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1",[fixture.actor.id])).rows[0].n).toBe(1);
      const staged=(await pool.query("SELECT attach_identity_ciphertext,attach_identity_hash,proof_expires_at,(SELECT authenticated_at+interval '15 minutes' FROM app_sessions WHERE id=$2) AS cap FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId),fixture.issued.sessionId])).rows[0];
      expect(staged.attach_identity_ciphertext).not.toContain(grant.identity.subject);expect(staged.attach_identity_ciphertext).not.toContain(grant.identity.email!);expect(staged.proof_expires_at.getTime()).toBeLessThanOrEqual(staged.cap.getTime());
      const committed=await attachCommit(grant);expect(committed.statusCode,committed.body).toBe(200);expect(committed.json()).toMatchObject({operation:"oauth_attach",provider,status:"linked"});
      const linked=(await pool.query("SELECT user_id,email,display_name,avatar_url FROM external_identities WHERE issuer_namespace=$1 AND subject=$2",[grant.identity.issuerNamespace,grant.identity.subject])).rows[0];expect(linked).toEqual({user_id:fixture.actor.id,email:null,display_name:null,avatar_url:null});
      expect((await pool.query("SELECT count(*)::int AS n FROM app_sessions WHERE user_id=$1",[fixture.actor.id])).rows[0].n).toBe(before);
      expect((await app.inject({url:"/v1/me",headers:grant.headers})).json()).toMatchObject({id:fixture.actor.id,session:{id:fixture.issued.sessionId}});
      expect((await pool.query("SELECT attach_identity_ciphertext,proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0]).toMatchObject({attach_identity_ciphertext:null,proof_consumed_at:expect.any(Date)});
    }
  });
  it("#522 native attach freshness is original native login age; refresh cannot renew and stale cancellation remains allowed",async()=>{
    const fixture=await attachActor(),grant=await attachStart(fixture);
    await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '15 minutes' WHERE id=$1",[fixture.issued.sessionId]);
    const before=(await pool.query("SELECT authenticated_at FROM app_sessions WHERE id=$1",[fixture.issued.sessionId])).rows[0].authenticated_at;
    const refresh=await app.inject({method:"POST",url:"/v1/auth/native/refresh",payload:{clientId,refreshToken:fixture.issued.refreshToken}});expect(refresh.statusCode).toBe(200);
    expect((await pool.query("SELECT authenticated_at FROM app_sessions WHERE id=$1",[fixture.issued.sessionId])).rows[0].authenticated_at).toEqual(before);
    const create=await app.inject({method:"POST",url:"/v1/auth/native/attach/transactions",headers:grant.headers,payload:grant.payload});expect(create.statusCode).toBe(403);expect(create.json().code).toBe("RECENT_AUTH_REQUIRED");
    const finish=await attachFinish(grant);expect(String(finish.headers.location)).not.toContain(redirectUri);
    expect((await pool.query("SELECT proof_verified_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_verified_at).toBeNull();
    expect((await app.inject({method:"POST",url:"/v1/auth/native/attach/cancel",headers:grant.headers,payload:{transactionId:grant.tx.transactionId}})).statusCode).toBe(200);
    expect((await app.inject({url:"/v1/me",headers:grant.headers})).statusCode).toBe(200);
  });
  it("#522 native attach collision and independently linked provider refuse without email merge or proof consumption",async()=>{
    for(const mode of ["collision","provider"] as const) {
      const fixture=await attachActor(),grant=await attachProof(fixture),other=mode==="collision"?await browser():fixture.actor;
      await pool.query("INSERT INTO external_identities(user_id,provider_key,issuer_namespace,subject,email) VALUES($1,'vk',$2,$3,$4)",[other.id,mode==="collision"?grant.identity.issuerNamespace:"native100-race",mode==="collision"?grant.identity.subject:randomUUID(),grant.identity.email]);
      const response=await attachCommit(grant);expect(response.statusCode).toBe(409);expect(response.json().code).toBe(mode==="collision"?"IDENTITY_COLLISION":"PROVIDER_ALREADY_LINKED");
      expect((await pool.query("SELECT proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_consumed_at).toBeNull();
      expect((await app.inject({url:"/v1/me",headers:grant.headers})).json().id).toBe(fixture.actor.id);
    }
  });
  it("#522 native attach PKCE actor session mixed-credential purpose fences cannot authorize a different operation",async()=>{
    const fixture=await attachActor(),pendingShortcut=await attachStart(fixture);
    // Check the purpose guard while still live; a consumed handoff is already refused earlier.
    const shortcut=await app.inject({method:"POST",url:pendingShortcut.url+"/complete",headers:{origin,"x-native-auth":"1",cookie:`${fixture.actor.cookie}; ${pendingShortcut.nonce}`,"x-csrf-token":fixture.actor.csrfToken},payload:{}});
    expect(shortcut.statusCode,shortcut.body).toBe(403);expect(shortcut.json().code).toBe("NATIVE_REAUTH_REQUIRED");
    const grant=await attachProof(fixture),other=await attachActor();
    for(const headers of [{authorization:`Bearer ${other.issued.accessToken}`},{authorization:`Bearer ${grant.fixture.issued.accessToken}`,cookie:fixture.actor.cookie}]) {
      expect((await app.inject({method:"POST",url:"/v1/auth/native/attach/commit",headers:{...headers,"idempotency-key":randomUUID()},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof}})).statusCode).toBe(headers.cookie?403:401);
    }
    const replay=await app.inject({method:"POST",url:"/v1/auth/native/attach/exchange",headers:grant.headers,payload:grant.exchangeBody});expect(replay.statusCode).toBe(409);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/attach/commit",headers:{...grant.headers,"idempotency-key":randomUUID()},payload:{transactionId:grant.tx.transactionId,proof:grant.proof.proof,provider:"yandex"}})).statusCode).toBe(400);
    const pending=await attachStart(await attachActor()),finish=await attachFinish(pending);const code=new URL(String(finish.headers.location)).searchParams.get("code");
    expect((await app.inject({method:"POST",url:"/v1/auth/native/attach/exchange",headers:pending.headers,payload:{transactionId:pending.tx.transactionId,clientId,redirectUri,code,verifier:"x".repeat(43)}})).statusCode).toBe(409);
    expect((await pool.query("SELECT proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_consumed_at).toBeNull();
  });
  it("#522 native attach expired handoff and cleanup history refuse as business state while original login stays active",async()=>{
    const fixture=await attachActor(),start=await attachStart(fixture),finish=await attachFinish(start),code=new URL(String(finish.headers.location)).searchParams.get("code");
    await pool.query("UPDATE native_auth_transactions SET code_expires_at=clock_timestamp()-interval '1 second' WHERE id_hash=$1",[native.hash(start.tx.transactionId)]);
    expect((await app.inject({method:"POST",url:"/v1/auth/native/attach/exchange",headers:start.headers,payload:{transactionId:start.tx.transactionId,clientId,redirectUri,code,verifier:start.verifier}})).statusCode).toBe(409);
    const grant=await attachProof(fixture);await pool.query("UPDATE native_auth_transactions SET expires_at=now()-interval '2 minutes',code_expires_at=now()-interval '2 minutes',proof_verified_at=now()-interval '3 minutes',proof_expires_at=now()-interval '1 minute' WHERE id_hash=$1",[native.hash(grant.tx.transactionId)]);
    const response=await attachCommit(grant);expect(response.statusCode).toBe(409);expect(response.json().code).toBe("ATTACH_PROOF_EXPIRED");expect((await pool.query("SELECT 1 FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rowCount).toBe(0);
    expect((await app.inject({url:"/v1/me",headers:grant.headers})).statusCode).toBe(200);
  });
  it("#522 native attach immutable same-key receipt survives recency expiry and relink without another mutation",async()=>{
    const fixture=await attachActor(),grant=await attachProof(fixture),key=randomUUID(),first=await attachCommit(grant,key);expect(first.statusCode).toBe(200);
    expect((await attachCommit(grant,randomUUID())).statusCode).toBe(409);
    await pool.query("DELETE FROM external_identities WHERE user_id=$1 AND provider_key='vk'",[fixture.actor.id]);const replacement=randomUUID();
    await pool.query("INSERT INTO external_identities(id,user_id,provider_key,issuer_namespace,subject) VALUES($1,$2,'vk','native100-replacement',$3)",[replacement,fixture.actor.id,randomUUID()]);
    await pool.query("UPDATE app_sessions SET authenticated_at=now()-interval '16 minutes' WHERE id=$1",[fixture.issued.sessionId]);
    const replay=await attachCommit(grant,key);expect(replay.statusCode,replay.body).toBe(200);expect(replay.json()).toEqual(first.json());
    expect((await pool.query("SELECT id FROM external_identities WHERE user_id=$1 AND provider_key='vk'",[fixture.actor.id])).rows).toEqual([{id:replacement}]);
    expect((await pool.query("SELECT count(*)::int AS n FROM idempotency_records WHERE actor_id=$1 AND operation='identity.provider.link'",[fixture.actor.id])).rows[0].n).toBe(1);
  });
  it("#522 native attach insertion proof and receipt rollback together; populated0074 rollback refuses",async()=>{
    const fixture=await attachActor(),grant=await attachProof(fixture),key=randomUUID(),suffix=randomUUID().replaceAll('-',''),fn=`native100_fail_${suffix}`,trigger=`native100_trigger_${suffix}`;
    await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'native100 deterministic rollback'; END $$`);
    await pool.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON external_identities FOR EACH ROW WHEN(NEW.user_id='${fixture.actor.id}'::uuid) EXECUTE FUNCTION ${fn}()`);
    try {expect((await attachCommit(grant,key)).statusCode).toBe(500);expect((await pool.query("SELECT proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_consumed_at).toBeNull();expect((await pool.query("SELECT 1 FROM idempotency_records WHERE actor_id=$1 AND operation='identity.provider.link'",[fixture.actor.id])).rowCount).toBe(0);}
    finally {await pool.query(`DROP TRIGGER ${trigger} ON external_identities;DROP FUNCTION ${fn}()`);}
    expect((await attachCommit(grant,key)).statusCode).toBe(200);
    await expect(pool.query(readFileSync(path.resolve(__dirname,"../../migrations/rollback/0074_native_identity_attach.sql"),"utf8"))).rejects.toThrow("native attach state must expire");
  });
  it("#522 native attach rechecks recency and proof after waiting for identity locks",async()=>{
    for(const mode of ["recency","proof"] as const) {
      const fixture=await attachActor(),grant=await attachProof(fixture),blocker=await pool.connect();
      try {
        await blocker.query("BEGIN");await blocker.query("SELECT id FROM external_identities WHERE user_id=$1 FOR UPDATE",[fixture.actor.id]);
        if(mode==="recency")await pool.query("UPDATE app_sessions SET authenticated_at=clock_timestamp()-interval '15 minutes'+interval '1 second' WHERE id=$1",[fixture.issued.sessionId]);
        else await pool.query("UPDATE native_auth_transactions SET proof_expires_at=clock_timestamp()+interval '1 second' WHERE id_hash=$1",[native.hash(grant.tx.transactionId)]);
        const waiting=attachCommit(grant).then(value=>value);let observed=false;
        for(let i=0;i<200;i++){if((await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM external_identities WHERE user_id=%FOR UPDATE%'")).rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,10));}
        expect(observed).toBe(true);await blocker.query("SELECT pg_sleep(1.05)");await blocker.query("COMMIT");const response=await waiting;expect(response.statusCode,response.body).toBe(mode==="recency"?403:409);expect(response.json().code).toBe(mode==="recency"?"RECENT_AUTH_REQUIRED":"ATTACH_PROOF_EXPIRED");
      } finally {await blocker.query("ROLLBACK");blocker.release();}
      expect((await pool.query("SELECT proof_consumed_at FROM native_auth_transactions WHERE id_hash=$1",[native.hash(grant.tx.transactionId)])).rows[0].proof_consumed_at).toBeNull();
    }
  });

});
