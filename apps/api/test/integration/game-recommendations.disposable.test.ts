import cookie from "@fastify/cookie";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../../src/auth/constants";
import { NativeSessionService } from "../../src/auth/native-session.service";
import { SessionService } from "../../src/auth/session.service";
import { MutationRunner } from "../../src/common/mutation-runner.service";
import { ProblemExceptionFilter } from "../../src/common/problem.filter";
import { loadEnv, type AppEnv } from "../../src/config/env";
import { GameRecommendationsModule } from "../../src/game-recommendations/game-recommendations.module";
import type { Receipt } from "../../src/game-recommendations/game-recommendations.policy";
import { PairFenceService } from "../../src/safety/pair-fence.service";
import { MOSCOW_CITY_ID } from "../../src/venues/venues.service";
import { VenuesModule } from "../../src/venues/venues.module";
import { buildTestCoreModule } from "./test-core.module";

const run=process.env.RUN_DB_INTEGRATION==="1"?describe:describe.skip;
const origin="https://localhost:3001";
const nativeClientId="fr3a-recommendations-native-fixture";
/** Dedicated local DB, or the exact existing ephemeral Actions recipe. No fallback. */
function disposableUrl() {
  const raw=process.env.DATABASE_URL;
  if (!raw) throw new Error("Explicit disposable DATABASE_URL required");
  const url=new URL(raw);
  const dedicated=url.pathname==="/gobadminton_recommendations_disposable";
  const hosted=url.pathname==="/gobadminton" && process.env.GITHUB_ACTIONS==="true"
    && process.env.GMAP1_DISPOSABLE_DB==="1" && /^gb-ci-\d+-\d+-\d+$/.test(process.env.PG_CONTAINER??"")
    && url.port===process.env.CI_DB_PORT;
  if (process.env.NODE_ENV!=="test" || !["postgres:","postgresql:"].includes(url.protocol)
    || !["localhost","127.0.0.1","[::1]"].includes(url.hostname) || url.search || url.hash || !(dedicated||hosted)) {
    throw new Error("Refusing nonlocal/non-test/nonisolated DB before Pool construction");
  }
  return raw;
}
function deferred<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};
}
class ObservedPairs extends PairFenceService {
  gate:{held:ReturnType<typeof deferred<void>>;release:ReturnType<typeof deferred<void>>}|null=null;
  arm(){const gate={held:deferred<void>(),release:deferred<void>()};this.gate=gate;return gate;}
  override async lockOrCreate(client:PoolClient,a:string,b:string) {
    const gate=this.gate;this.gate=null;
    const pair=await super.lockOrCreate(client,a,b);
    if(gate){gate.held.resolve();await gate.release.promise;}return pair;
  }
}
type Actor={userId:string;publicPlayerId:string;sessionId:string;csrfToken:string;cookie:string};
type Response=Awaited<ReturnType<NestFastifyApplication["inject"]>>;
run("FR-3A protected recommendations — disposable synthetic PostGIS",()=>{
  let app:NestFastifyApplication,pool:Pool,env:AppEnv,sessions:SessionService,native:NativeSessionService,runner:MutationRunner;
  let a:Actor,b:Actor,c:Actor;
  const pairs=new ObservedPairs();
  const migrations=path.resolve(__dirname,"../../migrations");
  beforeAll(async()=>{
    const databaseUrl=disposableUrl();
    pool=new Pool({connectionString:databaseUrl,max:12,connectionTimeoutMillis:5000,application_name:"fr3a-synthetic"});
    const existing=await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'spatial_ref_sys'");
    if(existing.rows.length)throw new Error("Requires EMPTY disposable application schema");
    await pool.query("CREATE TABLE schema_migrations(id text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())");
    // N-1 recommendations schema: migrations before 0041 only. Venue gallery 0045 is independent
    // additive (current venues API); applied after 0041 rollback proof so N-1 stays free of 0041.
    for(const file of (await readdir(migrations)).filter(f=>f.endsWith(".sql")&&f<"0041").sort()) await migrate(file);
    env=loadEnv({NODE_ENV:"test",APP_ENV:"local",HOST:"127.0.0.1",DATABASE_URL:databaseUrl,
      PUBLIC_API_ORIGIN:"https://localhost:3000",PUBLIC_WEB_ORIGIN:origin,
      COOKIE_SECURE:"true",AUTH_PEPPER:"fr3a-synthetic-fixture-pepper-only",
      CONTENT_MODERATION_PROVIDER:"fake",CONTENT_MODERATION_FINGERPRINT_SECRET:"fr3a-synthetic-fingerprint-fixture-only",
      SOCIAL_DIRECTORY_ENABLED:"1",FRIENDS_INTERNAL_ENABLED:"1",FRIENDS_REQUEST_TTL_SECONDS:"120",
      FRIENDS_RATE_WINDOW_SECONDS:"600",FRIENDS_SEND_LIMIT:"100",FRIENDS_RECEIVE_LIMIT:"100",
      NATIVE_AUTH_ENABLED:"1",
      NATIVE_AUTH_CLIENTS_JSON:JSON.stringify([{clientId:nativeClientId,redirectUris:["https://app.example.test/auth/callback"]}])});
    // Test-only constructed environment: exercise existing local policy overlays without enabling Admin runtime.
    env.USER_RESTRICTIONS_INTERNAL_ENABLED=true;env.GAME_MODERATION_INTERNAL_ENABLED=true;
    const ref=await Test.createTestingModule({imports:[buildTestCoreModule(env,pool),GameRecommendationsModule,VenuesModule]})
      .overrideProvider(PairFenceService).useValue(pairs).compile();
    app=ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter({logger:false}));
    await app.register(cookie);app.setGlobalPrefix("v1");app.useGlobalFilters(new ProblemExceptionFilter());
    await app.init();await app.getHttpAdapter().getInstance().ready();
    sessions=ref.get(SessionService);native=ref.get(NativeSessionService);runner=ref.get(MutationRunner);
    // Current N app on N-1 schema: reads/capability empty and writes fail closed.
    const old=await actor("N-1 synthetic");
    expect((await get(old,"/v1/me/social-capabilities")).json().gameRecommendations).toBe(false);
    expect((await get(old,"/v1/me/game-recommendations?view=received")).json().items).toEqual([]);
    expect((await post(old,`/v1/games/${randomUUID()}/recommendations`,{friendshipId:randomUUID()})).statusCode).toBe(503);
    await migrate("0041_game_recommendations.sql");
    const client=await pool.connect();
    try{
      await client.query("BEGIN");await client.query(await readFile(path.join(migrations,"rollback/0041_game_recommendations.sql"),"utf8"));
      expect((await client.query("SELECT to_regclass('game_recommendations') AS name")).rows[0].name).toBeNull();
      expect((await client.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n).toBe(40);
    }finally{await client.query("ROLLBACK");client.release();}
    // Independent additive venue gallery for current venues API (does not enable 0042).
    await migrate("0045_venue_gallery.sql");
    // Current Venues text publication needs independent deps outside the N-1 recommendations cut:
    // 0061 bindings, 0062 external-prepare claim_nonce, 0065 venue public-field surfaces.
    await migrate("0061_content_moderation_text.sql");
    await migrate("0062_content_moderation_comments.sql");
    await migrate("0065_moderation_venue_public_fields.sql");
    // Native bearer principal admissions need 0072 tables (families/access tokens).
    // Applied after N-1/rollback proof — no production migration change.
    await migrate("0072_native_auth_sessions.sql");
    expect((await pool.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n).toBe(46);
    expect((await pool.query("SELECT 1 FROM schema_migrations WHERE id='0045_venue_gallery'")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM schema_migrations WHERE id='0061_content_moderation_text'")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM schema_migrations WHERE id='0062_content_moderation_comments'")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM schema_migrations WHERE id='0065_moderation_venue_public_fields'")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM schema_migrations WHERE id='0072_native_auth_sessions'")).rowCount).toBe(1);
    // After 0041 + Friends admission, FR-3B capability follows friends eligibility.
    expect((await get(old,"/v1/me/social-capabilities")).json()).toEqual({
      friends:true,gameRecommendations:true,gameAttention:false,socialPush:false});
  },60000);
  async function migrate(file:string){const client=await pool.connect();try{
    await client.query("BEGIN");await client.query(await readFile(path.join(migrations,file),"utf8"));
    await client.query("INSERT INTO schema_migrations(id) VALUES($1)",[file.replace(/\.sql$/,"")]);await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}}
  afterAll(async()=>{pairs.gate?.release.resolve();await app?.close();await pool?.end();});
  beforeEach(async()=>{
    env.FRIENDS_INTERNAL_ENABLED=true;env.FRIENDS_REQUEST_TTL_SECONDS=120;
    env.FRIENDS_SEND_LIMIT=100;env.FRIENDS_RECEIVE_LIMIT=100;
    a=await actor("FR3 synthetic A");b=await actor("FR3 synthetic B");c=await actor("FR3 synthetic outsider");
  });
  async function actor(name:string):Promise<Actor>{
    const userId=randomUUID(),publicPlayerId=randomUUID();
    await pool.query("INSERT INTO users(id,display_name) VALUES($1,$2)",[userId,name]);
    await pool.query(`INSERT INTO player_social_profiles(user_id,public_player_id,display_name,city_id,
      directory_visible,contact_policy,consent_policy_version,opted_in_at,bio)
      VALUES($1,$2,$3,$4,true,'requests','fr3-synthetic',clock_timestamp(),'PRIVATE BIO SENTINEL')`,[userId,publicPlayerId,name,MOSCOW_CITY_ID]);
    const issued=await sessions.createConsumerSession(userId);
    return {userId,publicPlayerId,sessionId:issued.session.id,csrfToken:issued.csrfToken,
      cookie:`${SESSION_COOKIE}=${encodeURIComponent(issued.sessionToken)}`};
  }
  const key=()=>`fr3a-synthetic-${randomUUID()}`;
  function headers(who:Actor,idem=key()){return {cookie:who.cookie,origin,"x-csrf-token":who.csrfToken,"idempotency-key":idem};}
  function post(who:Actor,url:string,payload:unknown,idem=key()):Promise<Response>{return app.inject({method:"POST",url,
    payload:payload as object,headers:headers(who,idem)}) as Promise<Response>;}
  function get(who:Actor,url:string):Promise<Response>{return app.inject({method:"GET",url,headers:{cookie:who.cookie}}) as Promise<Response>;}
  async function nativeCredentials(who:Actor) {
    return native.transaction(async client => {
      await client.query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", [who.userId]);
      return native.issue(client, who.userId, nativeClientId);
    });
  }
  function nativeGet(token:string,url:string):Promise<Response> {
    return app.inject({method:"GET",url,headers:{authorization:`Bearer ${token}`}}) as Promise<Response>;
  }
  function nativePost(token:string,url:string,payload:unknown,idem=key()):Promise<Response> {
    return app.inject({method:"POST",url,payload:payload as object,
      headers:{authorization:`Bearer ${token}`,"idempotency-key":idem}}) as Promise<Response>;
  }
  async function accepted(from=a,to=b){
    const r=await post(from,"/v1/friend-requests",{targetPublicPlayerId:to.publicPlayerId});expect(r.statusCode).toBe(201);
    const decision=await post(to,`/v1/friend-requests/${r.json().requestId}/accept`,{expectedVersion:r.json().version});
    expect(decision.statusCode).toBe(200);return decision.json() as {friendshipId:string;version:string};
  }
  async function game(){
    const venue=await post(a,"/v1/venues",{cityId:MOSCOW_CITY_ID,name:`FR3 court ${randomUUID()}`,address:"Synthetic Moscow",
      timezone:"Europe/Moscow",latitude:55.75,longitude:37.62});expect([200,201]).toContain(venue.statusCode);
    const starts=Date.now()+7*86400000;
    const draft=await post(a,"/v1/games",{hostDisplayName:"Synthetic host",hostPublicContact:"telegram:@synthetic_private",
      venueId:venue.json().id,title:"FR3 disposable game",startsAt:new Date(starts).toISOString(),
      endsAt:new Date(starts+7200000).toISOString(),timezone:"Europe/Moscow",applicationDeadlineAt:new Date(starts-86400000).toISOString(),
      capacity:2,externalReservedCount:0,visibility:"public",formatKey:"doubles",activityKind:"regular",
      levelRule:{scaleId:"ntrp",scaleVersion:1,allowedLevelIds:["3.0","3.5"]},
      settlement:{mode:"external",purpose:"no_trainer_fee",priceMinor:null,currency:null,terms:"PRIVATE TERMS SENTINEL"}});
    expect(draft.statusCode).toBe(201);
    const published=await post(a,`/v1/games/${draft.json().id}/publish`,{expectedVersion:draft.json().version});
    expect(published.statusCode).toBe(200);return published.json() as {id:string;version:number};
  }
  const send=(who:Actor,gameId:string,friendshipId:string,idem=key())=>post(who,`/v1/games/${gameId}/recommendations`,{friendshipId},idem);
  const inbox=(who:Actor,view="received")=>get(who,`/v1/me/game-recommendations?view=${view}`);
  const action=(who:Actor,r:Receipt,kind:"hide"|"withdraw",idem=key())=>post(who,`/v1/me/game-recommendations/${r.id}/${kind}`,{expectedVersion:r.version},idem);
  async function noContent(){expect((await inbox(b)).json().items).toEqual([]);expect((await inbox(a,"sent")).json().items).toEqual([]);}
  async function count(gameId:string){return (await pool.query("SELECT count(*)::int AS n FROM game_recommendations WHERE game_id=$1",[gameId])).rows[0].n;}
  async function effects(gameId:string){
    const r=await pool.query(`SELECT
      (SELECT count(*)::int FROM participations WHERE game_id=$1) AS seats,
      (SELECT count(*)::int FROM game_invitations WHERE game_id=$1) AS invites,
      (SELECT count(*)::int FROM outbox_events WHERE aggregate_id=$1) AS outbox`,[gameId]);return r.rows[0];
  }
  async function waitBlocked(blockerPid:number){
    const deadline=Date.now()+2000;
    while(Date.now()<deadline){
      const rows=await pool.query(`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,[blockerPid]);
      if(rows.rows.length)return;
      await new Promise<void>(resolve=>setImmediate(resolve));
    }
    throw new Error("Expected Recommendation row lock waiter before crossing expiry/start");
  }
  async function holdRecommendation(id:string){
    const holder=await pool.connect();let done=false;
    await holder.query("BEGIN");await holder.query("SET LOCAL lock_timeout='3s'");
    await holder.query("SELECT * FROM game_recommendations WHERE id=$1 FOR UPDATE",[id]);
    const pid=(await holder.query<{pid:number}>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    return {pid,async rollback(){
      if(done)return;done=true;
      try{await holder.query("ROLLBACK");}finally{holder.release();}
    }};
  }
  it("two accepted actors send/replay/list/hide/withdraw; audit only, no seats or delivery effects",async()=>{
    const f=await accepted(),g=await game(),before=await effects(g.id),idem=key();
    // Protected API + UI capability share Friends admission and recommendation schema.
    for(const who of [a,b]) expect((await get(who,"/v1/me/social-capabilities")).json()).toEqual({
      friends:true,gameRecommendations:true,gameAttention:false,socialPush:false});
    const sent=await send(a,g.id,f.friendshipId,idem);expect(sent.statusCode).toBe(201);const r=sent.json() as Receipt;
    expect(sent.headers["cache-control"]).toBe("no-store");expect(r).toEqual({id:expect.any(String),version:1,outcome:"sent"});
    const replay=await send(a,g.id,f.friendshipId,idem);expect(replay.statusCode).toBe(201);expect(replay.json()).toEqual(r);
    const duplicate=await send(a,g.id,f.friendshipId);expect(duplicate.statusCode).toBe(200);expect(duplicate.json()).toEqual(r);
    const received=await inbox(b),own=await inbox(a,"sent");
    expect(received.json().items).toHaveLength(1);expect(own.json().items).toHaveLength(1);
    const item=received.json().items[0];expect(Object.keys(item).sort()).toEqual(["createdAt","expiresAt","game","id","peer","state","version"]);
    expect(Object.keys(item.game).sort()).toEqual(["endsAt","id","startsAt","timezone","title"]);
    expect(item.peer).toEqual({publicPlayerId:a.publicPlayerId,displayName:"FR3 synthetic A"});
    for(const hidden of [a.userId,b.userId,"PRIVATE BIO SENTINEL","PRIVATE TERMS SENTINEL","telegram:@synthetic_private","recipient_hidden","pair_id"]){
      expect(received.body).not.toContain(hidden);expect(own.body).not.toContain(hidden);
    }
    expect((await inbox(c)).json().items).toEqual([]);expect((await inbox(c,"sent")).json().items).toEqual([]);
    expect((await action(a,r,"hide")).statusCode).toBe(404);expect((await action(b,r,"withdraw")).statusCode).toBe(404);
    expect((await action(c,r,"hide")).statusCode).toBe(404);
    const hideKey=key(),hidden=await action(b,r,"hide",hideKey);expect(hidden.statusCode).toBe(200);
    expect((await action(b,r,"hide",hideKey)).json()).toEqual(hidden.json());expect((await inbox(b)).json().items).toEqual([]);
    expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(409);
    const latest=(await inbox(a,"sent")).json().items[0];expect(latest.state).toBe("active");
    expect((await action(a,r,"withdraw")).statusCode).toBe(409);
    const withdrawKey=key(),withdrawn=await action(a,latest,"withdraw",withdrawKey);expect(withdrawn.statusCode).toBe(200);
    expect((await action(a,latest,"withdraw",withdrawKey)).json()).toEqual(withdrawn.json());
    expect((await action(b,r,"hide",hideKey)).json()).toEqual(hidden.json());
    expect((await inbox(a,"sent")).json().items[0].state).toBe("withdrawn");
    expect(await count(g.id)).toBe(1);expect(await effects(g.id)).toEqual(before);
    const audit=await pool.query("SELECT action,version,actor_user_id FROM game_recommendation_actions WHERE recommendation_id=$1 ORDER BY version",[r.id]);
    expect(audit.rows).toEqual([{action:"send",version:1,actor_user_id:a.userId},{action:"hide",version:2,actor_user_id:b.userId},{action:"withdraw",version:3,actor_user_id:a.userId}]);
  });
  it("opposite friend directions are separate; same-key target changes cannot bypass the request hash",async()=>{
    const f=await accepted(),g=await game(),other=await game(),idem=key();
    const forward=await send(a,g.id,f.friendshipId,idem),back=await send(b,g.id,f.friendshipId);
    expect(forward.statusCode).toBe(201);expect(back.statusCode).toBe(201);
    expect(back.json().id).not.toBe(forward.json().id);expect(await count(g.id)).toBe(2);
    expect((await inbox(a)).json().items).toHaveLength(1);expect((await inbox(b,"sent")).json().items).toHaveLength(1);
    expect((await send(a,other.id,f.friendshipId,idem)).statusCode).toBe(409);expect(await count(other.id)).toBe(0);
  });
  it("requires accepted own friendship only, strict single target and no unknown-ID enumeration",async()=>{
    const g=await game(),pending=await post(a,"/v1/friend-requests",{targetPublicPlayerId:b.publicPlayerId});
    expect((await send(a,g.id,pending.json().friendshipId)).statusCode).toBe(404);
    const f=await accepted(a,c);
    expect((await send(b,g.id,f.friendshipId)).statusCode).toBe(404);
    expect((await send(a,g.id,randomUUID())).statusCode).toBe(404);
    expect((await send(a,randomUUID(),f.friendshipId)).statusCode).toBe(404);
    for(const payload of [{friendshipId:f.friendshipId,actorId:b.userId},{targetPublicPlayerId:c.publicPlayerId},
      {friendshipIds:[f.friendshipId]},{friendshipId:f.friendshipId,gameId:g.id}]){
      expect((await post(a,`/v1/games/${g.id}/recommendations`,payload)).statusCode).toBe(422);
    }
    expect(await count(g.id)).toBe(0);
  });
  it.each(["decline","cancel"])("%s of a pending friendship never grants a recommendation",async kind=>{
    const g=await game(),pending=await post(a,"/v1/friend-requests",{targetPublicPlayerId:b.publicPlayerId});
    expect((await post(kind==="decline"?b:a,`/v1/friend-requests/${pending.json().requestId}/${kind}`,{expectedVersion:pending.json().version})).statusCode).toBe(200);
    expect((await send(a,g.id,pending.json().friendshipId)).statusCode).toBe(404);
  });
  it.each(["draft","unlisted","cancelled","completed","past","hidden","taken_down","locked"])("game %s fails closed on send/list/replay",async kind=>{
    const f=await accepted(),g=await game(),idem=key();const r=await send(a,g.id,f.friendshipId,idem);expect(r.statusCode).toBe(201);
    if(kind==="unlisted")await pool.query("UPDATE games SET visibility='unlisted' WHERE id=$1",[g.id]);
    else if(kind==="past")await pool.query("UPDATE games SET starts_at=clock_timestamp()-interval '1 hour',application_deadline_at=clock_timestamp()-interval '2 hours',ends_at=clock_timestamp()+interval '1 hour' WHERE id=$1",[g.id]);
    else if(["hidden","taken_down","locked"].includes(kind))await pool.query("INSERT INTO game_moderation_state(game_id,state,requests_locked) VALUES($1,$2,$3)",[g.id,kind==="locked"?"clear":kind,kind==="locked"]);
    else await pool.query("UPDATE games SET status=$2 WHERE id=$1",[g.id,kind]);
    await noContent();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(404);
    expect((await action(a,r.json(),"withdraw")).statusCode).toBe(200);
  });
  it.each(["remove","block_a","block_b","optout_a","optout_b","closed","ineligible","disabled","deletion","missing_profile"])("peer/pair %s revokes content and replay",async kind=>{
    const f=await accepted(),g=await game(),idem=key(),r=await send(a,g.id,f.friendshipId,idem);expect(r.statusCode).toBe(201);
    if(kind==="remove")expect((await post(a,`/v1/friendships/${f.friendshipId}/remove`,{expectedVersion:f.version})).statusCode).toBe(200);
    else if(kind.startsWith("block")){
      const who=kind==="block_a"?a:b,peer=kind==="block_a"?b:a;
      expect((await app.inject({method:"PUT",url:`/v1/me/blocks/${peer.publicPlayerId}`,payload:{},headers:headers(who)})).statusCode).toBe(200);
    }else if(kind.startsWith("optout"))await pool.query("UPDATE player_social_profiles SET directory_visible=false WHERE user_id=$1",[kind==="optout_a"?a.userId:b.userId]);
    else if(kind==="closed")await pool.query("UPDATE player_social_profiles SET contact_policy='closed' WHERE user_id=$1",[b.userId]);
    else if(kind==="ineligible")await pool.query("UPDATE player_social_profiles SET social_eligible=false WHERE user_id=$1",[b.userId]);
    else if(kind==="missing_profile")await pool.query("DELETE FROM player_social_profiles WHERE user_id=$1",[b.userId]);
    else await pool.query("UPDATE users SET status=$2 WHERE id=$1",[b.userId,kind==="deletion"?"deletion_pending":"disabled"]);
    expect((await inbox(a,"sent")).json().items).toEqual([]);
    if(!["disabled","deletion"].includes(kind))expect((await inbox(b)).json().items).toEqual([]);
    else expect((await inbox(b)).statusCode).toBe(401);
    expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
    expect((await action(a,r.json(),"withdraw")).statusCode).toBe(200);
  });
  it.each(["profile.public","social.directory","account.access"])("both endpoint restriction %s denies send/read without peer metadata",async capability=>{
    const f=await accepted(),g=await game(),idem=key();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(201);
    const principal=(await pool.query("INSERT INTO admin_principals(user_id) VALUES($1) RETURNING id",[c.userId])).rows[0].id;
    await pool.query("INSERT INTO user_restrictions(user_id,capability,reason_code,expires_at,created_by) VALUES($1,$2,'synthetic_fixture',clock_timestamp()+interval '1 hour',$3)",[b.userId,capability,principal]);
    expect((await inbox(a,"sent")).json().items).toEqual([]);expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
    await pool.query("INSERT INTO user_restrictions(user_id,capability,reason_code,expires_at,created_by) VALUES($1,$2,'synthetic_fixture',clock_timestamp()+interval '1 hour',$3)",[a.userId,capability,principal]);
    // account.access invalidates session lookup / actor fence (401 fail-closed).
    // profile.public / social.directory keep mutation capability 403; no peer metadata either way.
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(capability==="account.access"?401:403);
  });
  it("old recommendation does not resurrect after opt-out/re-enable or remove/re-friend",async()=>{
    const f=await accepted(),g=await game(),idem=key();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(201);
    await pool.query("UPDATE player_social_profiles SET directory_visible=false WHERE user_id=$1",[b.userId]);
    await pool.query("UPDATE player_social_profiles SET directory_visible=true WHERE user_id=$1",[b.userId]);
    await noContent();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
    expect((await post(a,`/v1/friendships/${f.friendshipId}/remove`,{expectedVersion:f.version})).statusCode).toBe(200);
    const fresh=await accepted();await noContent();expect((await send(a,g.id,fresh.friendshipId)).statusCode).toBe(409);
    expect(await count(g.id)).toBe(1);
  });
  it("expiry is effective without worker; cannot send old direction anew",async()=>{
    env.FRIENDS_REQUEST_TTL_SECONDS=1;
    const f=await accepted(),g=await game(),idem=key();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(201);
    await new Promise(resolve=>setTimeout(resolve,1100));
    await noContent();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(409);
  });
  it("cookie/CSRF/origin/key/session fences apply before any write or enumeration",async()=>{
    const f=await accepted(),g=await game(),url=`/v1/games/${g.id}/recommendations`,payload={friendshipId:f.friendshipId};
    expect((await app.inject({method:"GET",url:"/v1/me/game-recommendations?view=received"})).statusCode).toBe(401);
    for(const change of [{cookie:""},{"x-csrf-token":""},{origin:"https://evil.invalid"},{authorization:"Bearer fake"},{"idempotency-key":""}]){
      const response=await app.inject({method:"POST",url,payload,headers:{...headers(a),...change}});
      expect([400,401,403]).toContain(response.statusCode);
    }
    expect(await count(g.id)).toBe(0);
    await sessions.revokeSession(a.sessionId);expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(401);
    expect((await inbox(a,"sent")).statusCode).toBe(401);
  });
  it("native bearer POST send/GET/hide/withdraw share cookie records; role and version fences",async()=>{
    const f=await accepted(),g=await game(),tokenA=await nativeCredentials(a),tokenB=await nativeCredentials(b);
    const idem=key();
    const sent=await nativePost(tokenA.accessToken,`/v1/games/${g.id}/recommendations`,{friendshipId:f.friendshipId},idem);
    expect(sent.statusCode).toBe(201);
    expect(sent.headers["cache-control"]).toBe("no-store");
    const receipt=sent.json() as Receipt;
    expect(receipt).toEqual({id:expect.any(String),version:1,outcome:"sent"});
    expect((await nativePost(tokenA.accessToken,`/v1/games/${g.id}/recommendations`,{friendshipId:f.friendshipId},idem)).json()).toEqual(receipt);
    const duplicate=await nativePost(tokenA.accessToken,`/v1/games/${g.id}/recommendations`,{friendshipId:f.friendshipId});
    expect(duplicate.statusCode).toBe(200);expect(duplicate.json()).toEqual(receipt);
    const cookieSent=await inbox(a,"sent");
    expect(cookieSent.statusCode).toBe(200);
    expect(cookieSent.json().items).toHaveLength(1);
    const nativeSent=await nativeGet(tokenA.accessToken,"/v1/me/game-recommendations?view=sent");
    expect(nativeSent.statusCode).toBe(200);
    expect(nativeSent.json().items).toHaveLength(1);
    const item=nativeSent.json().items[0];
    expect(Object.keys(item).sort()).toEqual(["createdAt","expiresAt","game","id","peer","state","version"]);
    expect(item).not.toHaveProperty("friendshipId");
    expect(nativeSent.json().items[0].id).toBe(cookieSent.json().items[0].id);
    const received=await nativeGet(tokenB.accessToken,"/v1/me/game-recommendations?view=received");
    expect(received.statusCode).toBe(200);expect(received.json().items).toHaveLength(1);
    // Wrong role / stale version fail closed; cookie hide still works after principal opt-in.
    expect((await nativePost(tokenA.accessToken,`/v1/me/game-recommendations/${receipt.id}/hide`,{expectedVersion:1})).statusCode).toBe(404);
    expect((await nativePost(tokenB.accessToken,`/v1/me/game-recommendations/${receipt.id}/withdraw`,{expectedVersion:1})).statusCode).toBe(404);
    expect((await nativePost(tokenB.accessToken,`/v1/me/game-recommendations/${receipt.id}/hide`,{expectedVersion:99})).statusCode).toBe(409);
    const hideKey=key();
    const hidden=await nativePost(tokenB.accessToken,`/v1/me/game-recommendations/${receipt.id}/hide`,{expectedVersion:1},hideKey);
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json()).toEqual({id:receipt.id,version:2,outcome:"hidden"});
    expect((await nativePost(tokenB.accessToken,`/v1/me/game-recommendations/${receipt.id}/hide`,{expectedVersion:1},hideKey)).json()).toEqual(hidden.json());
    expect((await nativeGet(tokenB.accessToken,"/v1/me/game-recommendations?view=received")).json().items).toEqual([]);
    const withdrawKey=key();
    const withdrawn=await nativePost(tokenA.accessToken,`/v1/me/game-recommendations/${receipt.id}/withdraw`,{expectedVersion:2},withdrawKey);
    expect(withdrawn.statusCode).toBe(200);
    expect(withdrawn.json()).toEqual({id:receipt.id,version:3,outcome:"withdrawn"});
    expect((await nativeGet(tokenA.accessToken,"/v1/me/game-recommendations?view=sent")).json().items[0].state).toBe("withdrawn");
    // Cookie Origin/CSRF path remains for terminal actions on a fresh row.
    // Reuse the already-accepted friendship — second accepted() for the same pair fails the fixture.
    const g2=await game(),r2=(await send(a,g2.id,f.friendshipId)).json();
    expect((await action(b,r2,"hide")).statusCode).toBe(200);
  });
  it("native malformed/revoked/mixed credentials fail closed without cookie fallback",async()=>{
    const f=await accepted(),g=await game(),credentials=await nativeCredentials(a);
    expect((await nativeGet("not-a-token","/v1/me/game-recommendations?view=sent")).statusCode).toBe(401);
    expect((await nativePost("not-a-token",`/v1/games/${g.id}/recommendations`,{friendshipId:f.friendshipId})).statusCode).toBe(401);
    expect((await nativePost("not-a-token",`/v1/me/game-recommendations/${randomUUID()}/hide`,{expectedVersion:1})).statusCode).toBe(401);
    expect((await app.inject({method:"GET",url:"/v1/me/game-recommendations?view=sent",
      headers:{authorization:`Bearer ${credentials.accessToken}`,cookie:a.cookie}})).statusCode).toBe(403);
    expect((await app.inject({method:"POST",url:`/v1/games/${g.id}/recommendations`,payload:{friendshipId:f.friendshipId},
      headers:{authorization:`Bearer ${credentials.accessToken}`,cookie:a.cookie,"idempotency-key":key()}})).statusCode).toBe(403);
    expect((await app.inject({method:"POST",url:`/v1/me/game-recommendations/${randomUUID()}/hide`,payload:{expectedVersion:1},
      headers:{authorization:`Bearer ${credentials.accessToken}`,cookie:a.cookie,"idempotency-key":key()}})).statusCode).toBe(403);
    // Cookie POST still requires Origin+CSRF after principal opt-in.
    expect((await app.inject({method:"POST",url:`/v1/games/${g.id}/recommendations`,payload:{friendshipId:f.friendshipId},
      headers:{cookie:a.cookie,"idempotency-key":key(),"x-csrf-token":a.csrfToken}})).statusCode).toBe(403);
    expect((await app.inject({method:"POST",url:`/v1/me/game-recommendations/${randomUUID()}/withdraw`,payload:{expectedVersion:1},
      headers:{cookie:a.cookie,"idempotency-key":key(),"x-csrf-token":a.csrfToken}})).statusCode).toBe(403);
    await pool.query("UPDATE app_sessions SET revoked_at=clock_timestamp() WHERE id=$1",[credentials.sessionId]);
    expect((await nativeGet(credentials.accessToken,"/v1/me/game-recommendations?view=sent")).statusCode).toBe(401);
    expect((await nativePost(credentials.accessToken,`/v1/games/${g.id}/recommendations`,{friendshipId:f.friendshipId})).statusCode).toBe(401);
    expect((await nativePost(credentials.accessToken,`/v1/me/game-recommendations/${randomUUID()}/withdraw`,{expectedVersion:1})).statusCode).toBe(401);
    const fresh=await nativeCredentials(a);
    await pool.query("UPDATE native_access_tokens SET expires_at=clock_timestamp()-interval '1 second' WHERE session_id=$1",
      [fresh.sessionId]);
    expect((await nativePost(fresh.accessToken,`/v1/games/${g.id}/recommendations`,{friendshipId:f.friendshipId})).statusCode).toBe(401);
    expect((await nativePost(fresh.accessToken,`/v1/me/game-recommendations/${randomUUID()}/hide`,{expectedVersion:1})).statusCode).toBe(401);
    expect(await count(g.id)).toBe(0);
  });
  it("bounded rate limits do not charge duplicate sends; recipient cap is neutral 404",async()=>{
    const f=await accepted(),g=await game();env.FRIENDS_SEND_LIMIT=1;
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(201);
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(200);
    const next=await game(),limited=await send(a,next.id,f.friendshipId);expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // Friendship uses friend.receive; build c↔b before lowering the shared receive quota
    // so the assertion exercises game.recommend recipient cap (neutral 404), not friend-request 404.
    env.FRIENDS_SEND_LIMIT=100;const other=await accepted(c,b);env.FRIENDS_RECEIVE_LIMIT=1;
    expect((await send(c,next.id,other.friendshipId)).statusCode).toBe(404);
    expect(await count(next.id)).toBe(0);
  });
  it("signed cursor is actor/view-bound, private, strict, and survives empty revalidated pages",async()=>{
    const f=await accepted(),g1=await game(),g2=await game();await send(a,g1.id,f.friendshipId);await send(a,g2.id,f.friendshipId);
    const page=await get(b,"/v1/me/game-recommendations?view=received&limit=1"),cursor=page.json().nextCursor;
    expect(page.json().items).toHaveLength(1);expect(cursor).toBeTypeOf("string");
    const decoded=Buffer.from(cursor.split(".")[0],"base64url").toString();
    for(const id of [a.userId,b.userId,f.friendshipId])expect(decoded).not.toContain(id);
    const next=await get(b,`/v1/me/game-recommendations?view=received&limit=1&cursor=${encodeURIComponent(cursor)}`);
    expect(next.json().items).toHaveLength(1);expect(next.json().items[0].id).not.toBe(page.json().items[0].id);
    for(const [who,view,value] of [[a,"received",cursor],[b,"sent",cursor],[b,"received",cursor+"bad"]] as const){
      expect((await get(who,`/v1/me/game-recommendations?view=${view}&cursor=${encodeURIComponent(value)}`)).statusCode).toBe(409);
    }
    for(const suffix of ["limit=21","limit=0","actorId=unknown","view=other"]){
      expect((await get(b,`/v1/me/game-recommendations?view=received&${suffix}`)).statusCode).toBe(422);
    }
    await pool.query("UPDATE games SET visibility='unlisted' WHERE id=ANY($1::uuid[])",[[g1.id,g2.id]]);
    const empty=await get(b,"/v1/me/game-recommendations?view=received&limit=1");
    expect(empty.json().items).toEqual([]);expect(empty.json().nextCursor).toBeTypeOf("string");
  });
  it("Friends OFF/N-1-safe read and capability; safe terminal actions remain possible",async()=>{
    const f=await accepted(),g=await game(),r=(await send(a,g.id,f.friendshipId)).json();env.FRIENDS_INTERNAL_ENABLED=false;
    await noContent();expect((await get(a,"/v1/me/social-capabilities")).json().gameRecommendations).toBe(false);
    expect((await send(a,g.id,f.friendshipId)).statusCode).toBe(503);
    expect((await action(b,r,"hide")).statusCode).toBe(200);
    expect((await action(a,{...r,version:2},"withdraw")).statusCode).toBe(200);
  });
  it("same and different-key concurrent sends serialize to a single audited row",async()=>{
    const f=await accepted(),g=await game(),idem=key(),gate=pairs.arm();
    const first=send(a,g.id,f.friendshipId,idem);await gate.held.promise;
    const second=send(a,g.id,f.friendshipId,idem),third=send(a,g.id,f.friendshipId);
    gate.release.resolve();const responses=await Promise.all([first,second,third]);
    expect(responses.map(r=>r.statusCode).sort()).toEqual([200,201,201]);
    expect(new Set(responses.map(r=>r.json().id)).size).toBe(1);expect(await count(g.id)).toBe(1);
  });
  it("send holding Pair fence serializes with friendship remove; read and replay fail closed after remove",async()=>{
    const f=await accepted(),g=await game(),idem=key(),gate=pairs.arm();
    const first=send(a,g.id,f.friendshipId,idem);await gate.held.promise;
    const removal=post(b,`/v1/friendships/${f.friendshipId}/remove`,{expectedVersion:f.version});
    gate.release.resolve();expect((await first).statusCode).toBe(201);expect((await removal).statusCode).toBe(200);
    await noContent();expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(404);
  });
  it("same-key replay and expired duplicate fail after Recommendation lock wait crosses expiry; terminal holder rolls back",async()=>{
    // Terminal-style row holder (no Game/Pair fences) rolls back after wall clock passes expires_at.
    env.FRIENDS_REQUEST_TTL_SECONDS=1;
    const f=await accepted(),g=await game(),idem=key();
    const sent=await send(a,g.id,f.friendshipId,idem);expect(sent.statusCode).toBe(201);
    const r=sent.json() as Receipt,held=await holdRecommendation(r.id);
    try{
      const replay=send(a,g.id,f.friendshipId,idem),duplicate=send(a,g.id,f.friendshipId);
      await waitBlocked(held.pid);
      const deadline=Date.now()+3000;
      while(Date.now()<deadline){
        const expired=await pool.query(`SELECT 1 FROM game_recommendations
          WHERE id=$1 AND expires_at<clock_timestamp()`,[r.id]);
        if(expired.rows.length)break;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      expect((await pool.query(`SELECT 1 FROM game_recommendations WHERE id=$1 AND expires_at<clock_timestamp()`,[r.id])).rows.length).toBe(1);
      await held.rollback();
      expect((await replay).statusCode).toBe(404);
      expect((await duplicate).statusCode).toBe(409);
    }catch(error){await held.rollback().catch(()=>undefined);throw error;}
    await noContent();
    expect(await count(g.id)).toBe(1);
  });
  it("send/replay fail after Recommendation lock wait crosses game start; terminal holder rolls back",async()=>{
    // expires_at is min(starts_at, TTL); near start ages upcoming (+expiry) during the wait; stay under 3s lock_timeout.
    const f=await accepted(),venue=await post(a,"/v1/venues",{cityId:MOSCOW_CITY_ID,name:`FR3 soon ${randomUUID()}`,
      address:"Synthetic Moscow",timezone:"Europe/Moscow",latitude:55.75,longitude:37.62});
    expect([200,201]).toContain(venue.statusCode);
    const starts=Date.now()+2500;
    const draft=await post(a,"/v1/games",{hostDisplayName:"Synthetic host",hostPublicContact:"telegram:@synthetic_private",
      venueId:venue.json().id,title:"FR3 soon game",startsAt:new Date(starts).toISOString(),
      endsAt:new Date(starts+7200000).toISOString(),timezone:"Europe/Moscow",
      applicationDeadlineAt:new Date(starts-60000).toISOString(),capacity:2,externalReservedCount:0,visibility:"public",
      formatKey:"doubles",activityKind:"regular",levelRule:{scaleId:"ntrp",scaleVersion:1,allowedLevelIds:["3.0","3.5"]},
      settlement:{mode:"external",purpose:"no_trainer_fee",priceMinor:null,currency:null,terms:"PRIVATE TERMS SENTINEL"}});
    expect(draft.statusCode).toBe(201);
    const published=await post(a,`/v1/games/${draft.json().id}/publish`,{expectedVersion:draft.json().version});
    expect(published.statusCode).toBe(200);const g=published.json() as {id:string};
    const idem=key(),sent=await send(a,g.id,f.friendshipId,idem);expect(sent.statusCode).toBe(201);
    const r=sent.json() as Receipt,held=await holdRecommendation(r.id);
    try{
      const replay=send(a,g.id,f.friendshipId,idem),duplicate=send(a,g.id,f.friendshipId);
      await waitBlocked(held.pid);
      const deadline=Date.now()+3500;
      while(Date.now()<deadline){
        const past=await pool.query(`SELECT 1 FROM games WHERE id=$1 AND starts_at<=clock_timestamp()`,[g.id]);
        if(past.rows.length)break;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      expect((await pool.query(`SELECT 1 FROM games WHERE id=$1 AND starts_at<=clock_timestamp()`,[g.id])).rows.length).toBe(1);
      await held.rollback();
      expect((await replay).statusCode).toBe(404);
      // Game no longer upcoming after wait → unavailable (404), not a stale active-direction receipt.
      expect((await duplicate).statusCode).toBe(404);
    }catch(error){await held.rollback().catch(()=>undefined);throw error;}
    await noContent();
  });
  it("lost COMMIT acknowledgement returns no success; exact-key retry recovers one real row",async()=>{
    const f=await accepted(),g=await game(),idem=key();
    let armed=true;
    // Fault only the MutationRunner connection, preserving pg Pool.query's callback API for auth.
    Object.assign(runner,{pool:{connect:async()=>{
      const client=await pool.connect(),query=client.query.bind(client);let inserted=false;
      client.query=(async(sql:string,values?:unknown[])=>{
        const result=await query(sql,values);
        if(typeof sql==="string"&&sql.includes("INSERT INTO game_recommendations"))inserted=true;
        if(sql==="COMMIT"&&inserted&&armed){armed=false;throw new Error("synthetic lost commit acknowledgement");}
        return result;
      }) as typeof client.query;
      // Pool can reuse this client; restore the real method before release.
      const release=client.release.bind(client);client.release=()=>{client.query=query;client.release=release;release();};
      return client;
    }}});
    try{expect((await send(a,g.id,f.friendshipId,idem)).statusCode).toBe(500);}finally{Object.assign(runner,{pool});}
    expect(await count(g.id)).toBe(1);
    const replay=await send(a,g.id,f.friendshipId,idem);expect(replay.statusCode).toBe(201);expect(await count(g.id)).toBe(1);
    expect((await inbox(b)).json().items).toHaveLength(1);
  });
  it("DB rejects forged endpoints/state/version/history and populated schema rollback",async()=>{
    const f=await accepted(),g=await game(),r=(await send(a,g.id,f.friendshipId)).json();
    await expect(pool.query(`INSERT INTO game_recommendations(friendship_id,friendship_generation,game_id,sender_user_id,recipient_user_id,
      sender_epoch,recipient_epoch,expires_at) VALUES($1,1,$2,$3,$4,1,1,clock_timestamp()+interval '1 minute')`,[f.friendshipId,g.id,c.userId,b.userId])).rejects.toMatchObject({code:"23514"});
    await expect(pool.query("UPDATE game_recommendations SET version=version+2 WHERE id=$1",[r.id])).rejects.toMatchObject({code:"23514"});
    await expect(pool.query("UPDATE game_recommendations SET state='confirmed' WHERE id=$1",[r.id])).rejects.toMatchObject({code:"23514"});
    await expect(pool.query("DELETE FROM game_recommendation_actions WHERE recommendation_id=$1",[r.id])).rejects.toMatchObject({code:"23514"});
    const client=await pool.connect();try{await client.query("BEGIN");
      await expect(client.query(await readFile(path.join(migrations,"rollback/0041_game_recommendations.sql"),"utf8"))).rejects.toMatchObject({code:"23514"});
    }finally{await client.query("ROLLBACK");client.release();}
  });
});
