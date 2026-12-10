import { Inject, Injectable } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppEnv } from "../config/env";
import { APP_ENV, DATABASE_POOL } from "../tokens";
import { ActorFenceService } from "../common/actor-fence.service";
import { NativeSessionService } from "./native-session.service";
import { ConsumerAuthService } from "./consumer-auth.service";
import { NATIVE_BINDING_COOKIE, NATIVE_POLICY } from "./constants";
import { readCookie, validateMutationOrigin } from "./cookies";
import { randomToken, sealSecret, openSecret } from "./crypto";
import { badRequest, conflict, forbidden, problem, unauthorized } from "./problem";
import { nativeBody, nativeString, opaquePattern, s256 } from "./native-auth-security";
import { normalizeReturnPath } from "./return-path";
import { AuthTransactionService, type AuthTransactionRecord } from "./auth-transaction.service";
import { ProviderRegistry } from "./providers/registry";
import type { VerifiedIdentity } from "./providers/types";
import { IdentityService } from "./identity.service";
import { IdempotencyService } from "../common/idempotency.service";
import { MutationRunner } from "../common/mutation-runner.service";
import { setAuthBindingCookie } from "./cookies";
import { isProviderKey, type ProviderKey } from "./constants";
import { explicitBearer, nativeReauthBody, NATIVE_REAUTH_TTL_SECONDS, NATIVE_ATTACH_RECENT_SECONDS } from "./native-auth-security";

type Transaction = { id_hash:string;client_id:string;redirect_uri:string;challenge:string;callback_state:string;
  binding_hash:string|null;user_id:string|null;browser_session_id:string|null;code_hash:string|null;code_expires_at:Date|null;
  completed_at:Date|null;consumed_at:Date|null;cancelled_at:Date|null;expires_at:Date;
  purpose:"login"|"native_reauth"|"native_attach";native_session_id:string|null;target_provider:ProviderKey|null;
  target_identity_id:string|null;target_created_at:Date|null;target_identity_hash:string|null;
  reauth_started_at:Date|null;proof_verified_at:Date|null;proof_expires_at:Date|null;proof_hash:string|null;proof_consumed_at:Date|null;attach_identity_ciphertext:string|null;attach_identity_hash:string|null };
type NativeActor = { userId:string;sessionId:string };
type Target = { id:string;provider_key:ProviderKey;created_at:string;issuer_namespace:string;subject:string };
@Injectable()
export class NativeAuthService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool,@Inject(APP_ENV) private readonly env: AppEnv,
    private readonly native: NativeSessionService,private readonly consumer: ConsumerAuthService,private readonly fence: ActorFenceService,private readonly transactions: AuthTransactionService,
    private readonly providers: ProviderRegistry,private readonly identities: IdentityService,
    private readonly idempotency: IdempotencyService,private readonly mutations: MutationRunner) {}
  private client(body: Record<string,unknown>) {
    const id = nativeString(body,"clientId",/^[A-Za-z0-9._-]{1,80}$/);
    const client = this.env.NATIVE_AUTH_CLIENTS.find(item=>item.clientId===id);
    if (!client) throw badRequest("INVALID_NATIVE_CLIENT","Клиент не зарегистрирован");
    return client;
  }
  async budget(request: FastifyRequest, operation: string) {
    this.native.enabled();
    // Lazy retention is bounded on every native credential request, including rejected ones.
    await this.pool.query(`DELETE FROM native_auth_transactions WHERE id_hash IN (
      SELECT id_hash FROM native_auth_transactions
      WHERE GREATEST(expires_at,COALESCE(code_expires_at,expires_at),COALESCE(proof_expires_at,expires_at),COALESCE(retain_until,expires_at))<=now()
      ORDER BY GREATEST(expires_at,COALESCE(code_expires_at,expires_at),COALESCE(proof_expires_at,expires_at),COALESCE(retain_until,expires_at)) LIMIT 100 FOR UPDATE SKIP LOCKED)`);
    await this.native.cleanupExpired();
    await this.pool.query("DELETE FROM native_auth_budgets WHERE expires_at<=now()");
    for (const [key,limit] of [["global",1000],[request.ip,60]] as const) {
      const hash = this.native.hash(`native:${operation}:${key}`);
      const count = await this.pool.query<{attempts:number}>(`INSERT INTO native_auth_budgets(key_hash,attempts,expires_at)
        VALUES($1,1,now()+interval '10 minutes') ON CONFLICT(key_hash) DO UPDATE SET attempts=native_auth_budgets.attempts+1
        RETURNING attempts`,[hash]);
      if (count.rows[0]!.attempts>limit) throw problem(429,"NATIVE_RATE_LIMIT","Повторите позже",undefined,600);
    }
  }
  private bridge(request: FastifyRequest) {
    if (!validateMutationOrigin(request,this.env.ALLOWED_WEB_ORIGINS) || request.headers["x-native-auth"]!=="1" ||
      !/^application\/json(?:;|$)/i.test(request.headers["content-type"]??"")) throw forbidden("ORIGIN_REJECTED","Недопустимый browser запрос");
    if (request.headers.authorization !== undefined) throw forbidden("CREDENTIALS_CONFLICT","Требуется browser cookie");
  }
  private live(row: Transaction | undefined, handoff = false): Transaction {
    // A grant completed just before transaction expiry retains its full handoff lifetime.
    if (!row || (row.expires_at.getTime()<=Date.now() && !(handoff && row.code_expires_at && row.code_expires_at.getTime()>Date.now())) ||
      row.cancelled_at || row.consumed_at) throw unauthorized("NATIVE_FLOW_EXPIRED","Начните вход из приложения заново");
    return row;
  }
  private bound(row: Transaction, request: FastifyRequest) {
    const nonce=readCookie(request,NATIVE_BINDING_COOKIE);
    if (!nonce || row.binding_hash!==this.native.hash(nonce)) throw forbidden("NATIVE_BROWSER_MISMATCH","Откройте исходный браузер входа");
  }
  async create(raw: unknown) {
    const body=nativeBody(raw), client=this.client(body);
    const redirectUri=nativeString(body,"redirectUri",/^https:\/\//);
    if (!client.redirectUris.includes(redirectUri)) throw badRequest("INVALID_NATIVE_REDIRECT","Redirect не зарегистрирован");
    if (body.codeChallengeMethod!=="S256") throw badRequest("INVALID_NATIVE_CHALLENGE","Требуется S256");
    const challenge=nativeString(body,"codeChallenge",opaquePattern);
    const state=nativeString(body,"state",/^[A-Za-z0-9_-]{16,128}$/);
    if (body.returnPath!==undefined && typeof body.returnPath!=="string") throw badRequest("INVALID_RETURN_PATH","Некорректный путь");
    const returnPath=normalizeReturnPath(body.returnPath as string|undefined);
    if (!returnPath) throw badRequest("INVALID_RETURN_PATH","Некорректный путь");
    const transactionId=randomToken(32), expiresAt=new Date(Date.now()+NATIVE_POLICY.transaction*1000);
    await this.pool.query(`INSERT INTO native_auth_transactions(id_hash,client_id,redirect_uri,challenge,callback_state,return_path,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[this.native.hash(transactionId),client.clientId,redirectUri,challenge,state,returnPath,expiresAt]);
    const url=new URL("/auth/native",this.env.PUBLIC_WEB_ORIGIN);url.searchParams.set("transactionId",transactionId);
    return {transactionId,expiresAt:expiresAt.toISOString(),browserStartUrl:url.toString()};
  }
  async bind(id:string,request:FastifyRequest,reply:FastifyReply) {
    this.bridge(request);
    const existing=readCookie(request,NATIVE_BINDING_COOKIE), nonce=existing??randomToken(32);
    const mode = await this.native.transaction(async client=>{
      const row=this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[this.native.hash(id)])).rows[0]);
      if (row.completed_at) throw conflict("NATIVE_ALREADY_COMPLETED","Вход уже подтверждён");
      if (row.binding_hash) this.bound(row,request);
      else await client.query("UPDATE native_auth_transactions SET binding_hash=$2 WHERE id_hash=$1",[row.id_hash,this.native.hash(nonce)]);
      if(row.purpose==="native_reauth" || row.purpose==="native_attach") return {purpose:row.purpose,provider:row.target_provider};
      if(row.purpose!=="login") throw forbidden("INVALID_AUTH_PURPOSE","Некорректная операция");
      return {purpose:"login" as const};
    });
    (reply as FastifyReply & {setCookie: (name:string,value:string,options:Record<string,unknown>)=>unknown}).setCookie(NATIVE_BINDING_COOKIE,nonce,
      {path:"/",httpOnly:true,secure:this.env.COOKIE_SECURE,sameSite:"lax",maxAge:NATIVE_POLICY.transaction});
    return {ok:true,...mode};
  }
  async complete(id:string,request:FastifyRequest) {
    this.bridge(request);
    const actor=await this.consumer.requireCookieMutation(request);
    return this.native.transaction(async client=>{
      await this.fence.assertActiveConsumerInTransaction(client,{actorId:actor.userId,sessionId:actor.sessionId});
      const row=this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[this.native.hash(id)])).rows[0]);
      this.bound(row,request);
      if (row.purpose!=="login") throw forbidden("NATIVE_REAUTH_REQUIRED", "Требуется новое подтверждение провайдера");
      if (row.completed_at) throw conflict("NATIVE_ALREADY_COMPLETED","Вход уже подтверждён");
      const code=randomToken(32);
      await client.query(`UPDATE native_auth_transactions SET completed_at=clock_timestamp(),user_id=$2,browser_session_id=$3,
        code_hash=$4,code_expires_at=now()+interval '60 seconds' WHERE id_hash=$1`,[row.id_hash,actor.userId,actor.sessionId,this.native.hash(code)]);
      const callback=new URL(row.redirect_uri);callback.searchParams.set("code",code);callback.searchParams.set("state",row.callback_state);
      return {callbackUrl:callback.toString()};
    });
  }
  async cancel(id:string,request:FastifyRequest) {
    this.bridge(request);
    await this.native.transaction(async client=>{
      const row=this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[this.native.hash(id)])).rows[0]);
      this.bound(row,request);
      await client.query("UPDATE native_auth_transactions SET cancelled_at=clock_timestamp() WHERE id_hash=$1",[row.id_hash]);
    });return {ok:true};
  }
  async exchange(raw:unknown) {
    const body=nativeBody(raw), clientConfig=this.client(body);
    const code=nativeString(body,"code",opaquePattern), verifier=nativeString(body,"verifier",/^[A-Za-z0-9._~-]{43,128}$/);
    const redirectUri=nativeString(body,"redirectUri",/^https:\/\//);
    if (!clientConfig.redirectUris.includes(redirectUri)) throw unauthorized();
    return this.native.transaction(async client=>{
      const initial=(await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE code_hash=$1",[this.native.hash(code)])).rows[0];
      if (!initial?.user_id || !initial.browser_session_id || initial.purpose!=="login") throw unauthorized();
      await this.fence.assertActiveConsumerInTransaction(client,{actorId:initial.user_id,sessionId:initial.browser_session_id});
      const row=this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE code_hash=$1 FOR UPDATE",[this.native.hash(code)])).rows[0],true);
      if (!row.completed_at || !row.code_expires_at || row.code_expires_at.getTime()<=Date.now() || row.client_id!==clientConfig.clientId ||
        row.redirect_uri!==redirectUri || row.challenge!==s256(verifier)) throw unauthorized("INVALID_NATIVE_GRANT");
      await client.query("UPDATE native_auth_transactions SET consumed_at=clock_timestamp() WHERE id_hash=$1",[row.id_hash]);
      return this.native.issue(client,initial.user_id,clientConfig.clientId);
    });
  }
  private async nativeActor(request: FastifyRequest): Promise<NativeActor> {
    if (!explicitBearer(request)) throw unauthorized();
    const actor=await this.consumer.requirePrincipalMutation(request);
    if (actor.transport!=="bearer" || actor.audience!=="consumer_native") throw unauthorized();
    return actor;
  }
  private async lockNativeActor(client:PoolClient,actor:NativeActor,clientId?:string) {
    await this.fence.assertActiveConsumerInTransaction(client,{actorId:actor.userId,sessionId:actor.sessionId});
    const active=await client.query<{client_id:string}>(`SELECT f.client_id FROM app_sessions s JOIN native_refresh_families f ON f.session_id=s.id
      WHERE s.id=$1 AND s.user_id=$2 AND s.audience='consumer_native' AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND f.revoked_at IS NULL AND f.idle_expires_at>clock_timestamp() AND f.absolute_expires_at>clock_timestamp()`,[actor.sessionId,actor.userId]);
    if (!active.rows[0] || (clientId && active.rows[0].client_id!==clientId)) throw unauthorized();
  }
  private targetHash(row:Target) {
    return this.native.hash(JSON.stringify([row.id,row.provider_key,row.created_at,row.issuer_namespace,row.subject]));
  }
  private async target(client:PoolClient,userId:string,provider:string):Promise<Target> {
    const rows=await client.query<Target>(`SELECT id,provider_key,created_at::text,issuer_namespace,subject FROM external_identities
      WHERE user_id=$1 AND provider_key=$2 FOR UPDATE`,[userId,provider]);
    if (rows.rows.length!==1) throw conflict("REAUTH_TARGET_CHANGED","Способ входа недоступен или изменился");
    return rows.rows[0]!;
  }
  private owned(row:Transaction|undefined,actor:NativeActor):Transaction {
    // An authenticated native principal can outlive expired/pruned management history.
    // Missing proof history is not loss of that login; an existing foreign/session row still is unauthorized.
    if (!row) throw conflict("REAUTH_PROOF_EXPIRED","Подтверждение истекло или больше недоступно");
    if (row.purpose!=="native_reauth" || row.user_id!==actor.userId || row.native_session_id!==actor.sessionId) throw unauthorized("REAUTH_SESSION_MISMATCH");
    return row;
  }
  async createReauth(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["clientId","redirectUri","codeChallenge","codeChallengeMethod","state","operation","provider"]);
    const actor=await this.nativeActor(request),config=this.client(body);
    const redirectUri=nativeString(body,"redirectUri",/^https:\/\//), challenge=nativeString(body,"codeChallenge",opaquePattern),state=nativeString(body,"state",/^[A-Za-z0-9_-]{16,128}$/);
    if (!config.redirectUris.includes(redirectUri) || body.codeChallengeMethod!=="S256" || body.operation!=="oauth_detach" || !isProviderKey(String(body.provider))) throw badRequest("INVALID_NATIVE_REQUEST","Некорректная операция");
    const provider=body.provider as ProviderKey;this.providers.getConfiguredOrThrow(provider);
    const transactionId=randomToken(32);
    const expiresAt=await this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor,config.clientId);
      const target=await this.target(client,actor.userId,provider);
      const result=await client.query<{expires_at:Date}>(`INSERT INTO native_auth_transactions
        (id_hash,client_id,redirect_uri,challenge,callback_state,return_path,expires_at,purpose,user_id,native_session_id,target_provider,target_identity_id,target_created_at,target_identity_hash)
        VALUES($1,$2,$3,$4,$5,'/profile',clock_timestamp()+make_interval(secs=>$6),'native_reauth',$7,$8,$9,$10,$11::timestamptz,$12) RETURNING expires_at`,
        [this.native.hash(transactionId),config.clientId,redirectUri,challenge,state,NATIVE_REAUTH_TTL_SECONDS,actor.userId,actor.sessionId,provider,target.id,target.created_at,this.targetHash(target)]);
      return result.rows[0]!.expires_at;
    });
    const url=new URL("/auth/native",this.env.PUBLIC_WEB_ORIGIN);url.searchParams.set("transactionId",transactionId);
    return {transactionId,expiresAt:expiresAt.toISOString(),browserStartUrl:url.toString()};
  }
  async startReauth(id:string,request:FastifyRequest,reply:FastifyReply) {
    this.bridge(request);
    const initial=(await this.pool.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1",[this.native.hash(id)])).rows[0];
    if (!initial?.user_id || !initial.native_session_id || !initial.target_provider || initial.purpose!=="native_reauth") throw unauthorized();
    const adapter=this.providers.getConfiguredOrThrow(initial.target_provider);
    const redirectUri=initial.target_provider==="vk"?this.env.VK_REDIRECT_URI:this.env.YANDEX_REDIRECT_URI;
    if (!redirectUri) throw badRequest("PROVIDER_MISCONFIGURED","Провайдер недоступен");
    const actor={userId:initial.user_id,sessionId:initial.native_session_id};
    const row=await this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor,initial.client_id);
      const row=this.owned(this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[initial.id_hash])).rows[0]),actor);
      this.bound(row,request);
      if (row.reauth_started_at || row.completed_at) throw conflict("NATIVE_ALREADY_COMPLETED","Начните новое подтверждение из приложения");
      if (this.targetHash(await this.target(client,actor.userId,row.target_provider!))!==row.target_identity_hash) throw conflict("REAUTH_TARGET_CHANGED","Способ входа изменился");
      await client.query("UPDATE native_auth_transactions SET reauth_started_at=clock_timestamp() WHERE id_hash=$1",[row.id_hash]);return row;
    });
    const bindingSecret=randomToken(24);
    const grant=await this.transactions.create({providerKey:row.target_provider!,redirectUri,returnPath:"/profile",bindingSecret,
      purpose:"native_reauth",boundUserId:actor.userId,boundSessionId:actor.sessionId,nativeTransactionHash:row.id_hash});
    setAuthBindingCookie(reply,this.env,bindingSecret,this.env.AUTH_TRANSACTION_TTL_SECONDS);
    return adapter.startAuthorization({state:grant.state,codeChallenge:grant.codeChallenge,redirectUri});
  }
  /** Called only by the explicit provider callback branch, after fresh provider verification. */
  async finishReauth(transaction:AuthTransactionRecord,identity:VerifiedIdentity,request:FastifyRequest) {
    if (transaction.purpose!=="native_reauth" || !transaction.nativeTransactionHash || !transaction.boundUserId || !transaction.boundSessionId) throw unauthorized();
    const actor={userId:transaction.boundUserId,sessionId:transaction.boundSessionId};
    return this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor);
      const row=this.owned(this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[transaction.nativeTransactionHash])).rows[0]),actor);
      this.bound(row,request);
      if (!row.reauth_started_at || row.completed_at || identity.provider!==row.target_provider || transaction.providerKey!==row.target_provider) throw conflict("REAUTH_IDENTITY_MISMATCH","Подтвердите выбранный способ входа");
      const target=await this.target(client,actor.userId,row.target_provider!);
      if (this.targetHash(target)!==row.target_identity_hash || identity.issuerNamespace!==target.issuer_namespace || identity.subject!==target.subject) throw conflict("REAUTH_IDENTITY_MISMATCH","Подтвердите выбранный способ входа");
      const code=randomToken(32);
      await client.query(`UPDATE native_auth_transactions SET completed_at=statement_timestamp(),proof_verified_at=statement_timestamp(),
        proof_expires_at=statement_timestamp()+make_interval(secs=>$3),code_hash=$2,code_expires_at=clock_timestamp()+interval '60 seconds' WHERE id_hash=$1`,[row.id_hash,this.native.hash(code),NATIVE_REAUTH_TTL_SECONDS]);
      const callback=new URL(row.redirect_uri);callback.searchParams.set("code",code);callback.searchParams.set("state",row.callback_state);
      return {redirectTo:callback.toString()};
    });
  }
  async exchangeReauth(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["transactionId","clientId","redirectUri","code","verifier"]),actor=await this.nativeActor(request),config=this.client(body);
    const id=nativeString(body,"transactionId",opaquePattern),code=nativeString(body,"code",opaquePattern),verifier=nativeString(body,"verifier",/^[A-Za-z0-9._~-]{43,128}$/),redirectUri=nativeString(body,"redirectUri",/^https:\/\//);
    if (!config.redirectUris.includes(redirectUri)) throw unauthorized();
    return this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor,config.clientId);
      const row=this.owned(this.live((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 AND code_hash=$2 FOR UPDATE",[this.native.hash(id),this.native.hash(code)])).rows[0],true),actor);
      if (row.client_id!==config.clientId || row.redirect_uri!==redirectUri || row.challenge!==s256(verifier) || !row.completed_at || !row.code_expires_at || row.code_expires_at.getTime()<=Date.now() || !row.proof_expires_at || row.proof_expires_at.getTime()<=Date.now()) throw unauthorized("INVALID_NATIVE_GRANT");
      const proof=randomToken(32);await client.query("UPDATE native_auth_transactions SET consumed_at=clock_timestamp(),proof_hash=$2 WHERE id_hash=$1",[row.id_hash,this.native.hash(proof)]);
      return {transactionId:id,operation:"oauth_detach" as const,provider:row.target_provider!,proof,expiresAt:row.proof_expires_at.toISOString()};
    });
  }
  async detach(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["transactionId","proof"]),actor=await this.nativeActor(request),id=nativeString(body,"transactionId",opaquePattern),proofHash=this.native.hash(nativeString(body,"proof",opaquePattern));
    const initial=this.owned((await this.pool.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1",[this.native.hash(id)])).rows[0],actor);
    const key=this.idempotency.requireKey(request.headers["idempotency-key"]);
    const authorize=async(client:PoolClient)=>{
      await this.lockNativeActor(client,actor,initial.client_id);
      const row=this.owned((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[initial.id_hash])).rows[0],actor);
      if (!row.proof_hash || row.proof_hash!==proofHash) throw conflict("REAUTH_PROOF_REQUIRED","Требуется исходное подтверждение");return row;
    };
    const result=await this.mutations.runIdempotent({actorId:actor.userId,sessionId:actor.sessionId,operation:"identity.provider.unlink",key,
      requestHash:this.idempotency.requestHash({mode:"native_reauth",sessionId:actor.sessionId,transaction:initial.id_hash,provider:initial.target_provider,target:initial.target_identity_id,generation:initial.target_identity_hash,proofHash}),
      authorizeReplay:async(client)=>{const row=await authorize(client);if (!row.proof_consumed_at) throw conflict("REAUTH_PROOF_REQUIRED","Результат не подтверждён");},
      execute:async(client)=>{
        const row=await authorize(client);
        const valid=(await client.query<{valid:boolean}>(`SELECT proof_expires_at>clock_timestamp() AND proof_verified_at<=clock_timestamp() AS valid FROM native_auth_transactions WHERE id_hash=$1`,[row.id_hash])).rows[0]?.valid;
        if (row.cancelled_at || row.proof_consumed_at || !valid) throw conflict("REAUTH_PROOF_EXPIRED","Начните подтверждение заново");
        const target=await this.target(client,actor.userId,row.target_provider!);
        if (target.id!==row.target_identity_id || this.targetHash(target)!==row.target_identity_hash) throw conflict("REAUTH_TARGET_CHANGED","Способ входа изменился");
        await this.identities.unlinkNativeIdentityInTransaction(client,{authority:"native_reauth",userId:actor.userId,sessionId:actor.sessionId,identityId:target.id,provider:target.provider_key,createdAt:target.created_at});
        const consumed=await client.query<{proof_consumed_at:Date}>(`UPDATE native_auth_transactions SET proof_consumed_at=clock_timestamp(),retain_until=clock_timestamp()+interval '24 hours 1 minute' WHERE id_hash=$1 RETURNING proof_consumed_at`,[row.id_hash]);
        return {statusCode:200,body:{transactionId:id,operation:"oauth_detach" as const,provider:row.target_provider!,status:"detached" as const,detachedAt:consumed.rows[0]!.proof_consumed_at.toISOString()}};
      }});return result.body;
  }
  async cancelReauth(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["transactionId"]),actor=await this.nativeActor(request),id=nativeString(body,"transactionId",opaquePattern);
    await this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor);
      const row=this.owned((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[this.native.hash(id)])).rows[0],actor);
      if (row.proof_consumed_at) throw conflict("REAUTH_ALREADY_APPLIED","Операция уже выполнена");
      await client.query("UPDATE native_auth_transactions SET cancelled_at=COALESCE(cancelled_at,clock_timestamp()) WHERE id_hash=$1",[row.id_hash]);
    });return {ok:true};
  }
  private ownedAttach(row:Transaction|undefined,actor:NativeActor):Transaction {
    if(!row) throw conflict("ATTACH_PROOF_EXPIRED","Подтверждение истекло");
    if(row.user_id!==actor.userId || row.native_session_id!==actor.sessionId) throw unauthorized("ATTACH_SESSION_MISMATCH");
    if(row.purpose!=="native_attach") throw conflict("ATTACH_PROOF_REQUIRED","Требуется исходное подключение");
    return row;
  }
  private async freshAttach(client:PoolClient,actor:NativeActor) {
    const row=(await client.query<{fresh:boolean;authenticated_at:Date}>(`SELECT authenticated_at,authenticated_at>clock_timestamp()-make_interval(secs=>$3) AS fresh
      FROM app_sessions WHERE id=$1 AND user_id=$2 AND audience='consumer_native' AND revoked_at IS NULL AND expires_at>clock_timestamp()`,[actor.sessionId,actor.userId,NATIVE_ATTACH_RECENT_SECONDS])).rows[0];
    if(!row) throw unauthorized();
    if(!row.fresh) throw forbidden("RECENT_AUTH_REQUIRED","Для подключения нужен недавний вход; войдите заново вручную");
    return row.authenticated_at;
  }
  private async liveAttach(client:PoolClient,row:Transaction,handoff=false) {
    const valid=(await client.query<{valid:boolean}>(`SELECT (expires_at>clock_timestamp() OR ($2 AND code_expires_at>clock_timestamp())) AS valid
      FROM native_auth_transactions WHERE id_hash=$1`,[row.id_hash,handoff])).rows[0]?.valid;
    if(!valid || row.cancelled_at || row.consumed_at) throw conflict("ATTACH_PROOF_EXPIRED","Начните подключение заново");
  }
  private async attachAbsent(client:PoolClient,userId:string,provider:ProviderKey) {
    if((await client.query("SELECT id FROM external_identities WHERE user_id=$1 AND provider_key=$2 FOR UPDATE",[userId,provider])).rowCount) throw conflict("PROVIDER_ALREADY_LINKED","Способ входа уже подключён");
  }
  async createAttach(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["clientId","redirectUri","codeChallenge","codeChallengeMethod","state","operation","provider"]),actor=await this.nativeActor(request),config=this.client(body);
    const redirectUri=nativeString(body,"redirectUri",/^https:\/\//),challenge=nativeString(body,"codeChallenge",opaquePattern),state=nativeString(body,"state",/^[A-Za-z0-9_-]{16,128}$/);
    if(!config.redirectUris.includes(redirectUri) || body.codeChallengeMethod!=="S256" || body.operation!=="oauth_attach" || !isProviderKey(String(body.provider))) throw badRequest("INVALID_NATIVE_REQUEST","Некорректное подключение");
    const provider=body.provider as ProviderKey;this.providers.getConfiguredOrThrow(provider);const transactionId=randomToken(32);
    const expiresAt=await this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor,config.clientId);await this.attachAbsent(client,actor.userId,provider);await this.freshAttach(client,actor);
      return (await client.query<{expires_at:Date}>(`INSERT INTO native_auth_transactions(id_hash,client_id,redirect_uri,challenge,callback_state,return_path,expires_at,purpose,user_id,native_session_id,target_provider)
        VALUES($1,$2,$3,$4,$5,'/profile',clock_timestamp()+interval '10 minutes','native_attach',$6,$7,$8) RETURNING expires_at`,[this.native.hash(transactionId),config.clientId,redirectUri,challenge,state,actor.userId,actor.sessionId,provider])).rows[0]!.expires_at;
    });
    const url=new URL("/auth/native",this.env.PUBLIC_WEB_ORIGIN);url.searchParams.set("transactionId",transactionId);return {transactionId,expiresAt:expiresAt.toISOString(),browserStartUrl:url.toString()};
  }
  async startAttach(id:string,request:FastifyRequest,reply:FastifyReply) {
    this.bridge(request);const initial=(await this.pool.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1",[this.native.hash(id)])).rows[0];
    if(!initial?.user_id || !initial.native_session_id || !initial.target_provider || initial.purpose!=="native_attach") throw conflict("ATTACH_PROOF_EXPIRED","Начните подключение из приложения");
    const actor={userId:initial.user_id,sessionId:initial.native_session_id},provider=initial.target_provider,adapter=this.providers.getConfiguredOrThrow(provider),redirectUri=provider==="vk"?this.env.VK_REDIRECT_URI:this.env.YANDEX_REDIRECT_URI;
    if(!redirectUri) throw badRequest("PROVIDER_MISCONFIGURED","Провайдер недоступен");
    const row=await this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor,initial.client_id);const row=this.ownedAttach((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[initial.id_hash])).rows[0],actor);
      this.bound(row,request);await this.liveAttach(client,row);await this.attachAbsent(client,actor.userId,provider);await this.freshAttach(client,actor);
      if(row.reauth_started_at || row.completed_at) throw conflict("NATIVE_ALREADY_COMPLETED","Начните новое подключение");
      await client.query("UPDATE native_auth_transactions SET reauth_started_at=clock_timestamp() WHERE id_hash=$1",[row.id_hash]);return row;
    });
    const bindingSecret=randomToken(24);const grant=await this.transactions.create({providerKey:provider,redirectUri,returnPath:"/profile",bindingSecret,purpose:"native_attach",boundUserId:actor.userId,boundSessionId:actor.sessionId,nativeTransactionHash:row.id_hash});
    setAuthBindingCookie(reply,this.env,bindingSecret,this.env.AUTH_TRANSACTION_TTL_SECONDS);return adapter.startAuthorization({state:grant.state,codeChallenge:grant.codeChallenge,redirectUri});
  }
  async finishAttach(transaction:AuthTransactionRecord,identity:VerifiedIdentity,request:FastifyRequest) {
    if(transaction.purpose!=="native_attach" || !transaction.nativeTransactionHash || !transaction.boundUserId || !transaction.boundSessionId) throw unauthorized();
    const actor={userId:transaction.boundUserId,sessionId:transaction.boundSessionId};
    return this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor);const row=this.ownedAttach((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[transaction.nativeTransactionHash])).rows[0],actor);
      this.bound(row,request);await this.liveAttach(client,row);await this.attachAbsent(client,actor.userId,row.target_provider!);await this.freshAttach(client,actor);
      if(!row.reauth_started_at || row.completed_at || identity.provider!==row.target_provider || transaction.providerKey!==row.target_provider) throw conflict("ATTACH_IDENTITY_MISMATCH","Подтвердите выбранную учётную запись");
      const minimal={provider:identity.provider,issuerNamespace:nativeString(identity as unknown as Record<string,unknown>,"issuerNamespace",/^\S{1,512}$/),subject:nativeString(identity as unknown as Record<string,unknown>,"subject",/^\S{1,512}$/)};
      const sealed=sealSecret(this.env.AUTH_PEPPER,JSON.stringify(minimal)),binding=this.native.hash(JSON.stringify(minimal)),code=randomToken(32);
      // One DB instant owns verification and its derived deadlines, including microseconds.
      await client.query(`WITH verification AS MATERIALIZED (SELECT clock_timestamp() AS at)
        UPDATE native_auth_transactions SET completed_at=verification.at,proof_verified_at=verification.at,
        proof_expires_at=LEAST(verification.at+interval '10 minutes',(SELECT authenticated_at+interval '15 minutes' FROM app_sessions WHERE id=$2)),
        code_hash=$3,code_expires_at=verification.at+interval '60 seconds',attach_identity_ciphertext=$4,attach_identity_hash=$5
        FROM verification WHERE id_hash=$1`,[row.id_hash,actor.sessionId,this.native.hash(code),sealed,binding]);
      const callback=new URL(row.redirect_uri);callback.searchParams.set("code",code);callback.searchParams.set("state",row.callback_state);return {redirectTo:callback.toString()};
    });
  }
  async exchangeAttach(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["transactionId","clientId","redirectUri","code","verifier"]),actor=await this.nativeActor(request),config=this.client(body),id=nativeString(body,"transactionId",opaquePattern),code=nativeString(body,"code",opaquePattern),verifier=nativeString(body,"verifier",/^[A-Za-z0-9._~-]{43,128}$/),redirectUri=nativeString(body,"redirectUri",/^https:\/\//);
    if(!config.redirectUris.includes(redirectUri)) throw badRequest("INVALID_NATIVE_REQUEST","Redirect не зарегистрирован");
    return this.native.transaction(async client=>{
      await this.lockNativeActor(client,actor,config.clientId);const row=this.ownedAttach((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[this.native.hash(id)])).rows[0],actor);
      await this.liveAttach(client,row,true);await this.freshAttach(client,actor);
      const valid=(await client.query<{valid:boolean}>("SELECT code_expires_at>clock_timestamp() AND proof_expires_at>clock_timestamp() AS valid FROM native_auth_transactions WHERE id_hash=$1",[row.id_hash])).rows[0]?.valid;
      if(row.client_id!==config.clientId || row.redirect_uri!==redirectUri || row.challenge!==s256(verifier) || row.completed_at===null || row.attach_identity_ciphertext===null || row.code_hash!==this.native.hash(code) || !valid) throw conflict("ATTACH_PROOF_EXPIRED","Подтверждение недоступно");
      const proof=randomToken(32);await client.query("UPDATE native_auth_transactions SET consumed_at=clock_timestamp(),proof_hash=$2 WHERE id_hash=$1",[row.id_hash,this.native.hash(proof)]);
      return {transactionId:id,operation:"oauth_attach" as const,provider:row.target_provider!,proof,expiresAt:row.proof_expires_at!.toISOString()};
    });
  }
  async commitAttach(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["transactionId","proof"]),actor=await this.nativeActor(request),id=nativeString(body,"transactionId",opaquePattern),proofHash=this.native.hash(nativeString(body,"proof",opaquePattern)),initial=this.ownedAttach((await this.pool.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1",[this.native.hash(id)])).rows[0],actor),key=this.idempotency.requireKey(request.headers["idempotency-key"]);
    const authorize=async(client:PoolClient)=>{
      await this.lockNativeActor(client,actor,initial.client_id);const row=this.ownedAttach((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[initial.id_hash])).rows[0],actor);
      if(!row.proof_hash || row.proof_hash!==proofHash) throw conflict("ATTACH_PROOF_REQUIRED","Требуется исходное подтверждение");return row;
    };
    const result=await this.mutations.runIdempotent({actorId:actor.userId,sessionId:actor.sessionId,operation:"identity.provider.link",key,
      requestHash:this.idempotency.requestHash({mode:"native_attach",sessionId:actor.sessionId,transaction:initial.id_hash,provider:initial.target_provider,identityHash:initial.attach_identity_hash,proofHash}),
      authorizeReplay:async(client)=>{const row=await authorize(client);if(!row.proof_consumed_at)throw conflict("ATTACH_PROOF_REQUIRED","Результат не подтверждён");},
      execute:async(client)=>{
        const row=await authorize(client);await this.freshAttach(client,actor);
        const valid=(await client.query<{valid:boolean}>("SELECT proof_expires_at>clock_timestamp() AS valid FROM native_auth_transactions WHERE id_hash=$1",[row.id_hash])).rows[0]?.valid;
        if(row.cancelled_at || row.proof_consumed_at || !valid || !row.attach_identity_ciphertext) throw conflict("ATTACH_PROOF_EXPIRED","Начните подключение заново");
        const minimal:unknown=JSON.parse(openSecret(this.env.AUTH_PEPPER,row.attach_identity_ciphertext));
        const data=nativeReauthBody(minimal,["provider","issuerNamespace","subject"]);
        if(data.provider!==row.target_provider || this.native.hash(JSON.stringify(data))!==row.attach_identity_hash) throw conflict("ATTACH_PROOF_REQUIRED","Подтверждение изменилось");
        const identity:VerifiedIdentity={provider:row.target_provider!,issuerNamespace:nativeString(data,"issuerNamespace",/^\S{1,512}$/),subject:nativeString(data,"subject",/^\S{1,512}$/)};
        await this.identities.linkNativeIdentityInTransaction(client,{authority:"native_attach",userId:actor.userId,sessionId:actor.sessionId,identity,proofExpiresAt:row.proof_expires_at!});
        const consumed=await client.query<{proof_consumed_at:Date}>("UPDATE native_auth_transactions SET proof_consumed_at=clock_timestamp(),retain_until=clock_timestamp()+interval '24 hours 1 minute',attach_identity_ciphertext=NULL WHERE id_hash=$1 RETURNING proof_consumed_at",[row.id_hash]);
        return {statusCode:200,body:{transactionId:id,operation:"oauth_attach" as const,provider:row.target_provider!,status:"linked" as const,linkedAt:consumed.rows[0]!.proof_consumed_at.toISOString()}};
      }});return result.body;
  }
  async cancelAttach(raw:unknown,request:FastifyRequest) {
    const body=nativeReauthBody(raw,["transactionId"]),actor=await this.nativeActor(request),id=nativeString(body,"transactionId",opaquePattern);
    await this.native.transaction(async client=>{await this.lockNativeActor(client,actor);const row=this.ownedAttach((await client.query<Transaction>("SELECT * FROM native_auth_transactions WHERE id_hash=$1 FOR UPDATE",[this.native.hash(id)])).rows[0],actor);
      if(row.proof_consumed_at)throw conflict("ATTACH_ALREADY_APPLIED","Операция уже выполнена");
      await client.query("UPDATE native_auth_transactions SET cancelled_at=COALESCE(cancelled_at,clock_timestamp()),attach_identity_ciphertext=NULL WHERE id_hash=$1",[row.id_hash]);});return {ok:true};
  }
  async refresh(raw:unknown) { const body=nativeBody(raw),client=this.client(body);return this.native.refresh(nativeString(body,"refreshToken",opaquePattern),client.clientId); }
  async logout(raw:unknown,accessToken:string|null) {
    const body=nativeBody(raw), client=this.client(body);
    const refreshToken=body.refreshToken===undefined?undefined:nativeString(body,"refreshToken",opaquePattern);
    return this.native.logout({clientId:client.clientId,refreshToken,accessToken:accessToken??undefined});
  }
}
