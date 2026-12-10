import { ActorFenceService } from "../common/actor-fence.service";
import { IdempotencyService } from "../common/idempotency.service";
import { explicitBearer } from "./native-auth-security";
import { Inject, Injectable, HttpException } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AppEnv } from "../config/env";
import { JobEnqueueService } from "../jobs/job-enqueue.service";
import { fromPoolClient } from "../jobs/from-pool-client";
import { APP_ENV, DATABASE_POOL } from "../tokens";
import { lockAuthActor, unlinkEmailMethod } from "./auth-method.service";
import { ConsumerAuthService, type AuthenticatedConsumer } from "./consumer-auth.service";
import { readCookie, setSessionCookie } from "./cookies";
import { hmacSha256Hex, randomToken, sealSecret, secretsEqual } from "./crypto";
import { ensureEmailQueues, type EmailDeliveryPayload } from "./email-delivery";
import { EMAIL_BINDING_COOKIE, EMAIL_DELIVERY_QUEUE, emailAuthEnabled, emailCodeHash, newEmailCode, normalizeEmail } from "./email-security";
import { ProblemHttpException, type ProblemBody, forbidden, notFound, problem, serviceUnavailable, unauthorized, unprocessable } from "./problem";
import { ProviderRegistry } from "./providers/registry";
import { normalizeReturnPath } from "./return-path";
import { SessionService, type IssuedSession } from "./session.service";
import {
  SOCIAL_PROFILE_SAFE_DISPLAY_NAME,
  ensureDefaultSocialProfile,
} from "../profiles/social-profile-defaults";
type Purpose = "login_signup" | "link" | "change_current" | "change";
type Challenge = {
    id: string;
    purpose: Purpose;
    email_canonical: string;
    email_display: string;
    origin: string | null;
    transport: "browser" | "native";
    native_client_id: string | null;
    browser_binding_hash: string | null;
    bound_user_id: string | null;
    bound_session_id: string | null;
    return_path: string;
    original_method_id: string | null;
    change_proof_id: string | null;
    generation: number;
    code_hash: string;
    state: string;
    verify_attempts: number;
    expires_at: Date;
    resend_after: Date;
};
type Context = {
    origin: string;
    ip: string;
    binding?: string;
    actor?: AuthenticatedConsumer;
};
type NativeLinkContext = {actor: AuthenticatedConsumer;clientId:string;ip:string};
type NativeLinkResult = {statusCode:number;body:Record<string,unknown>};
const invalidCode = () => unprocessable("EMAIL_CODE_INVALID_OR_EXPIRED", "Код недействителен или истёк");
const rateError = (seconds: number) => problem(429, "EMAIL_RATE_LIMITED", "Повторите позже", undefined, seconds);
@Injectable()
export class EmailAuthService {
    constructor(
    @Inject(DATABASE_POOL)
    private readonly pool: Pool,
    @Inject(APP_ENV)
    private readonly env: AppEnv, private readonly jobs: JobEnqueueService, private readonly sessions: SessionService, private readonly consumer: ConsumerAuthService, private readonly providers: ProviderRegistry, private readonly fence: ActorFenceService, private readonly idempotency: IdempotencyService) { }
    methods() {
        return { items: [
                ...(["vk", "yandex"] as const).map(method => ({ method, type: "oauth", available: this.providers.get(method).configured })),
                { method: "email", type: "email_code", available: emailAuthEnabled(this.env) },
            ] };
    }
    private enabled() { if (!emailAuthEnabled(this.env))
        throw serviceUnavailable("EMAIL_AUTH_UNAVAILABLE", "Вход по email недоступен"); }
    private key(value: string) { return hmacSha256Hex(this.env.EMAIL_AUTH_RATE_SECRET!, value); }
    private bindingHash(value: string) { return hmacSha256Hex(this.env.EMAIL_AUTH_HMAC_SECRET!, `email-binding:${value}`); }
    private async context(request: FastifyRequest, purpose: Purpose, mutation: boolean): Promise<Context> {
        this.enabled();
        // Four controller opt-ins own native link; shared purpose=link never widens unlink/status.
        if (request.headers.authorization!==undefined) {explicitBearer(request);throw unauthorized("BEARER_NOT_ALLOWED");}
        const origin = request.headers.origin;
        if (typeof origin !== "string" || !this.env.ALLOWED_WEB_ORIGINS.includes(origin))
            throw forbidden("ORIGIN_REJECTED", "Origin не разрешён");
        if (mutation && (request.headers["x-gb-email-auth"] !== "1" || !/^application\/json(?:\s*;|$)/i.test(String(request.headers["content-type"] ?? "")))) {
            throw forbidden("EMAIL_FLOW_REQUIRED", "Требуется JSON email flow");
        }
        return { origin, ip: request.ip, ...(purpose !== "login_signup"
                ? { actor: mutation ? await this.consumer.requireCookieMutation(request) : await this.consumer.requireSession(request) }
                : { binding: readCookie(request, EMAIL_BINDING_COOKIE) }) };
    }
    private async transaction<T>(action: (client: PoolClient) => Promise<T>): Promise<T> {
        const client = await this.pool.connect();
        try {
            await client.query("BEGIN");
            await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='10s'");
            const result = await action(client);
            await client.query("COMMIT");
            return result;
        }
        catch (error) {
            await client.query("ROLLBACK").catch(() => undefined);
            throw error;
        }
        finally {
            client.release();
        }
    }
    private async emailFence(client: PoolClient, email: string) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`email-owner:${email}`]);
    }
    private async budgets(client: PoolClient, email: string, ip: string) {
        const now = Date.now();
        const buckets = [
            { kind: "email_hour", key: this.key(`email:${email}`), seconds: 3600, limit: 5 },
            { kind: "email_day", key: this.key(`email:${email}`), seconds: 86400, limit: 15 },
            { kind: "ip_hour", key: this.key(`ip:${ip}`), seconds: 3600, limit: 20 },
            { kind: "ip_day", key: this.key(`ip:${ip}`), seconds: 86400, limit: 100 },
            { kind: "global_hour", key: this.key("global"), seconds: 3600, limit: this.env.EMAIL_AUTH_GLOBAL_HOURLY_BUDGET },
        ].sort((a, b) => a.kind.localeCompare(b.kind));
        for (const bucket of buckets) {
            const start = Math.floor(now / (bucket.seconds * 1000)) * bucket.seconds * 1000;
            const result = await client.query<{
                count: number;
            }>(`INSERT INTO email_auth_rate_buckets(key_hash,bucket_kind,window_start,count,expires_at) VALUES($1,$2,$3,1,$4)
         ON CONFLICT(key_hash,bucket_kind,window_start) DO UPDATE SET count=email_auth_rate_buckets.count+1 RETURNING count`, [bucket.key, bucket.kind, new Date(start), new Date(start + bucket.seconds * 1000)]);
            if (result.rows[0]!.count > bucket.limit)
                throw rateError(Math.max(1, Math.ceil((start + bucket.seconds * 1000 - now) / 1000)));
        }
    }
    private publicChallenge(row: Challenge) {
        const expired = row.expires_at.getTime() <= Date.now();
        return { challengeId: row.id, expiresAt: row.expires_at.toISOString(), resendAvailableAt: row.resend_after.toISOString(),
            deliveryState: expired || ["superseded", "locked", "expired"].includes(row.state) ? "expired" : row.state };
    }
    private async enqueue(client: PoolClient, id: string, generation: number) {
        const payload: EmailDeliveryPayload = { challengeId: id, generation };
        const jobId = await this.jobs.getBoss().send(EMAIL_DELIVERY_QUEUE, payload, {
            db: fromPoolClient(client), retryLimit: 3, retryDelay: 2, retryBackoff: true, expireInSeconds: 600,
        });
        if (!jobId)
            throw serviceUnavailable("EMAIL_QUEUE_UNAVAILABLE", "Доставка временно недоступна");
    }
    async issue(request: FastifyRequest, reply: FastifyReply, purpose: Purpose, body: {
        email?: unknown;
        returnPath?: string;
        proofChallengeId?: string;
    }) {
        const ctx = await this.context(request, purpose, true);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !(purpose === "change" ? ["email", "proofChallengeId"] : purpose === "change_current" ? [] : ["email", "returnPath"]).includes(key)))
            throw unprocessable("EMAIL_REQUEST_INVALID", "Некорректный запрос");
        let email = purpose === "change_current" ? undefined : normalizeEmail(body?.email);
        if (purpose === "change_current") {
            const own = await this.pool.query<{email_display: string}>("SELECT email_display FROM email_auth_methods WHERE user_id=$1 AND status='active'", [ctx.actor!.userId]);
            if (!own.rows[0]) throw notFound("EMAIL_METHOD_NOT_FOUND", "Email не подключён");
            email = normalizeEmail(own.rows[0].email_display);
        }
        const target = email!;
        if (body?.returnPath !== undefined && typeof body.returnPath !== "string")
            throw unprocessable("UNSAFE_RETURN_PATH", "Недопустимый returnPath");
        const returnPath = normalizeReturnPath(body?.returnPath ?? (purpose !== "login_signup" ? "/profile/settings/login-methods" : "/"));
        if (!returnPath)
            throw unprocessable("UNSAFE_RETURN_PATH", "Недопустимый returnPath");
        if (purpose === "login_signup" && (!ctx.binding || !/^[A-Za-z0-9_-]{32,64}$/.test(ctx.binding)))
            ctx.binding = randomToken(32);
        const boss = await this.jobs.ensureStarted();
        await ensureEmailQueues(boss);
        const challenge = await this.transaction(async (client) => {
            await this.emailFence(client, target.canonical);
            if (ctx.actor)
                await lockAuthActor(client, ctx.actor.userId, ctx.actor.sessionId, true);
            let originalId: string | null = null;
            if (purpose === "change_current" || purpose === "change") {
                const own = await client.query<{id: string; email_canonical: string}>("SELECT id,email_canonical FROM email_auth_methods WHERE user_id=$1 AND status='active' FOR UPDATE", [ctx.actor!.userId]);
                if (!own.rows[0] || (purpose === "change_current" && own.rows[0].email_canonical !== target.canonical))
                    throw problem(409, "EMAIL_METHOD_CHANGED", "Способ входа изменился. Начните заново");
                originalId = own.rows[0].id;
                if (purpose === "change") {
                    if (target.canonical === own.rows[0].email_canonical) throw unprocessable("EMAIL_UNCHANGED", "Укажите новый email");
                    if (typeof body.proofChallengeId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.proofChallengeId))
                        throw forbidden("EMAIL_CURRENT_PROOF_REQUIRED", "Подтвердите текущий email");
                    await this.currentProof(client, body.proofChallengeId, ctx, originalId);
                    const used = await client.query("SELECT id FROM email_auth_challenges WHERE change_proof_id=$1", [body.proofChallengeId]);
                    if (used.rows.length) throw forbidden("EMAIL_CURRENT_PROOF_REQUIRED", "Подтвердите текущий email заново");
                }
            }
            const binding = ctx.binding ? this.bindingHash(ctx.binding) : null;
            const previous = await client.query<Challenge>(`SELECT * FROM email_auth_challenges WHERE email_canonical=$1 AND purpose=$2 AND origin=$3
         AND (browser_binding_hash=$4 OR bound_session_id=$5) AND state IN ('queued','sent','delivery_failed') FOR UPDATE`, [target.canonical, purpose, ctx.origin, binding, ctx.actor?.sessionId ?? null]);
            if (previous.rows.some(row => row.resend_after.getTime() > Date.now() && row.expires_at.getTime() > Date.now()))
                throw rateError(60);
            await this.budgets(client, target.canonical, ctx.ip);
            await client.query("UPDATE email_auth_challenges SET state='superseded',superseded_at=now(),code_ciphertext=NULL WHERE id=ANY($1::uuid[])", [previous.rows.map(row => row.id)]);
            const id = randomUUID(), code = newEmailCode();
            const result = await client.query<Challenge>(`INSERT INTO email_auth_challenges(id,purpose,email_canonical,email_display,origin,browser_binding_hash,bound_user_id,bound_session_id,
           return_path,code_hash,code_ciphertext,expires_at,resend_after,original_method_id,change_proof_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()+interval '10 minutes',clock_timestamp()+interval '60 seconds',$12,$13) RETURNING *`, [id, purpose, target.canonical, target.display, ctx.origin, binding, ctx.actor?.userId ?? null, ctx.actor?.sessionId ?? null, returnPath,
                emailCodeHash(this.env.EMAIL_AUTH_HMAC_SECRET!, id, 1, code), sealSecret(this.env.EMAIL_AUTH_ENCRYPTION_SECRET!, code), originalId, purpose === "change" ? body.proofChallengeId : null]);
            await this.enqueue(client, id, 1);
            return result.rows[0]!;
        });
        if (ctx.binding)
            reply.setCookie(EMAIL_BINDING_COOKIE, ctx.binding, { path: "/", httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: "lax", maxAge: 600 });
        return this.publicChallenge(challenge);
    }
    private assertBinding(row: Challenge, purpose: Purpose, ctx: Context) {
        if (row.purpose !== purpose || row.origin !== ctx.origin || (purpose === "login_signup"
            ? !ctx.binding || !row.browser_binding_hash || !secretsEqual(this.bindingHash(ctx.binding), row.browser_binding_hash)
            : row.bound_user_id !== ctx.actor?.userId || row.bound_session_id !== ctx.actor?.sessionId)) {
            throw forbidden("EMAIL_BINDING_REJECTED", "Неверная привязка запроса");
        }
    }
    private async locked(client: PoolClient, id: string, purpose: Purpose, ctx: Context): Promise<Challenge> {
        if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
            throw notFound("EMAIL_CHALLENGE_NOT_FOUND", "Запрос не найден");
        const peek = await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1", [id]);
        const first = peek.rows[0];
        if (!first)
            throw notFound("EMAIL_CHALLENGE_NOT_FOUND", "Запрос не найден");
        this.assertBinding(first, purpose, ctx);
        await this.emailFence(client, first.email_canonical);
        if (ctx.actor)
            await lockAuthActor(client, ctx.actor.userId, ctx.actor.sessionId, true);
        const result = await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1 FOR UPDATE", [id]);
        const row = result.rows[0];
        if (!row)
            throw notFound("EMAIL_CHALLENGE_NOT_FOUND", "Запрос не найден");
        this.assertBinding(row, purpose, ctx);
        if (purpose === "change_current" || purpose === "change") {
            const own = await client.query("SELECT id FROM email_auth_methods WHERE id=$1 AND user_id=$2 AND status='active' FOR UPDATE", [row.original_method_id, ctx.actor!.userId]);
            if (!own.rows.length) throw problem(409, "EMAIL_METHOD_CHANGED", "Способ входа изменился. Начните заново");
            if (purpose === "change") await this.currentProof(client, row.change_proof_id, ctx, row.original_method_id!);
        }
        return row;
    }
    private async currentProof(client: PoolClient, id: string | null, ctx: Context|NativeLinkContext, originalId: string) {
        const proof = await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1 FOR UPDATE", [id]);
        const row = proof.rows[0];
        if (!row || row.purpose !== "change_current" || row.state !== "consumed" || row.expires_at.getTime() <= Date.now()
            || row.original_method_id !== originalId || row.bound_user_id !== ctx.actor?.userId || row.bound_session_id !== ctx.actor?.sessionId
            || ("origin" in ctx ? row.transport!=="browser" || row.origin!==ctx.origin : row.transport!=="native" || row.native_client_id!==ctx.clientId))
            throw forbidden("EMAIL_CURRENT_PROOF_REQUIRED", "Подтвердите текущий email заново");
        return row;
    }
    async unlink(request: FastifyRequest) {
        const ctx = await this.context(request, "link", true);
        await this.transaction(async client => {
            await lockAuthActor(client, ctx.actor!.userId, ctx.actor!.sessionId, true);
            await unlinkEmailMethod(client,ctx.actor!.userId);
        });
        return { unlinked: true };
    }
    /** Exact native DELETE opt-in. No mailbox lock/queue/provider side effects. */
    async unlinkNative(request:FastifyRequest,raw:unknown) {
        const ctx=await this.nativeContext(request,true),body=this.nativeBody(raw,["expectedMethodId"]);
        if(typeof body.expectedMethodId!=="string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.expectedMethodId)) throw unprocessable("EMAIL_REQUEST_INVALID","Укажите подтверждённый способ входа");
        const expectedMethodId=body.expectedMethodId.toLowerCase(),key=this.idempotency.requireKey(request.headers["idempotency-key"]);
        if(!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw problem(400,"IDEMPOTENCY_KEY_INVALID","Некорректный ключ операции");
        const input={actorId:ctx.actor.userId,operation:"identity.email.native.unlink",key,requestHash:this.idempotency.requestHash({domain:"native-email-unlink-v1",actor:ctx.actor.userId,session:ctx.actor.sessionId,client:ctx.clientId,expectedMethodId})};
        const result=await this.transaction(async client=>{
            // Same User→family order as native refresh/logout. Reread authority/recency after lock waits.
            await this.nativeFence(client,ctx,false);
            await client.query("SELECT session_id FROM native_refresh_families WHERE session_id=$1 FOR SHARE",[ctx.actor.sessionId]);
            await this.nativeFence(client,ctx,false);
            const gate=await this.idempotency.reserveOrReplay<Record<string,unknown>>(client,input);
            if(gate.kind==="replay") return gate;
            await this.nativeFence(client,ctx,true);
            let outcome:NativeLinkResult;
            try {
                // Shared helper rereads freshness after credential-lock waits, immediately before its decision/apply.
                await unlinkEmailMethod(client,ctx.actor.userId,expectedMethodId,()=>this.nativeFence(client,ctx,true));
                outcome={statusCode:200,body:{operation:"email_unlink",status:"unlinked",expectedMethodId}};
            } catch(error) {
                if(!(error instanceof HttpException) || error.getStatus()!==409 || !["EMAIL_METHOD_CHANGED","LAST_AUTH_METHOD"].includes(String((error.getResponse() as Record<string,unknown>).code))) throw error;
                outcome=this.nativeRefusal(error);
                outcome.body={...outcome.body,nativeEmailUnlinkReceipt:{operation:"email_unlink",outcome:"refused",actorId:ctx.actor.userId,sessionId:ctx.actor.sessionId,key,expectedMethodId}};
            }
            await this.idempotency.complete(client,{...input,...outcome});return outcome;
        });
        return this.nativeResult(result);
    }
    async browserStatus(request: FastifyRequest, purpose: Purpose, id: string) {
        const ctx = await this.context(request, purpose, true);
        return this.transaction(async client => this.publicChallenge(await this.locked(client, id, purpose, ctx)));
    }
    async status(request: FastifyRequest, purpose: Purpose, id: string) {
        const ctx = await this.context(request, purpose, false);
        return this.transaction(async (client) => this.publicChallenge(await this.locked(client, id, purpose, ctx)));
    }
    async resend(request: FastifyRequest, purpose: Purpose, id: string) {
        const ctx = await this.context(request, purpose, true);
        await ensureEmailQueues(await this.jobs.ensureStarted());
        return this.transaction(async (client) => {
            const row = await this.locked(client, id, purpose, ctx);
            if (!["queued", "sent", "delivery_failed"].includes(row.state) || row.expires_at.getTime() <= Date.now())
                throw invalidCode();
            if (row.resend_after.getTime() > Date.now())
                throw rateError(Math.ceil((row.resend_after.getTime() - Date.now()) / 1000));
            await this.budgets(client, row.email_canonical, ctx.ip);
            const rotated=await this.rotateChallenge(client,row);
            // Failed attempt count is deliberately cumulative across resends, never resets the attack budget.
            await this.enqueue(client, id, rotated.generation);
            return this.publicChallenge(rotated);
        });
    }
    async verify(request: FastifyRequest, reply: FastifyReply, purpose: Purpose, id: string, body: {
        code?: unknown;
    }) {
        const ctx = await this.context(request, purpose, true);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "code"))
            throw unprocessable("EMAIL_REQUEST_INVALID", "Некорректный запрос");
        if (typeof body?.code !== "string" || !/^\d{8}$/.test(body.code))
            throw unprocessable("EMAIL_CODE_FORMAT", "Требуется 8 цифр");
        const code = body.code;
        const result = await this.transaction(async (client) => {
            const row = await this.locked(client, id, purpose, ctx);
            const failure=await this.codeFailure(client,row,code);if(failure) return {error:failure};
            const existing = await client.query<{
                user_id: string;
            }>("SELECT user_id FROM email_auth_methods WHERE email_canonical=$1 AND status='active'", [row.email_canonical]);
            let userId = existing.rows[0]?.user_id;
            let issued: IssuedSession | undefined;
            let error: ReturnType<typeof problem> | undefined;
            if (purpose === "link") {
                error=await this.linkEmail(client,row,ctx.actor!.userId);
            }
            else if (purpose === "change") {
                error=await this.replaceEmailMethod(client,row,ctx.actor!.userId);
            }
            else if (purpose === "login_signup") {
                if (userId) {
                    const user = await client.query<{
                        status: string;
                    }>("SELECT status FROM users WHERE id=$1 FOR UPDATE", [userId]);
                    if (user.rows[0]?.status !== "active")
                        error = problem(403, "ACCOUNT_UNAVAILABLE", "Аккаунт недоступен");
                    // Unlink/change may have waited ahead of login on the User fence.
                    const stillOwned = await client.query("SELECT id FROM email_auth_methods WHERE user_id=$1 AND email_canonical=$2 AND status='active' FOR UPDATE", [userId, row.email_canonical]);
                    if (!stillOwned.rows.length) error = invalidCode();
                }
                else {
                    const user = await client.query<{
                        id: string;
                    }>("INSERT INTO users(display_name,locale) VALUES($1,'ru') RETURNING id", [
                        SOCIAL_PROFILE_SAFE_DISPLAY_NAME,
                    ]);
                    userId = user.rows[0]!.id;
                    await client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$3)", [userId, row.email_canonical, row.email_display]);
                }
                if (!error) {
                    // Owner #448 defaults for new users; DO NOTHING preserves explicit OFF.
                    // Never use the mailbox as a public display name.
                    const named = await client.query<{ display_name: string }>(
                        "SELECT display_name FROM users WHERE id=$1",
                        [userId!],
                    );
                    await ensureDefaultSocialProfile(client, {
                        userId: userId!,
                        displayName:
                            named.rows[0]?.display_name?.trim() ||
                            SOCIAL_PROFILE_SAFE_DISPLAY_NAME,
                    });
                    issued = await this.sessions.createConsumerSession(userId!, client);
                }
            }
            await this.consumeChallenge(client,id);
            return { error, issued, returnPath: row.return_path };
        });
        if (result.error)
            throw result.error;
        if (result.issued)
            setSessionCookie(reply, this.env, result.issued.sessionToken);
        if (purpose === "change_current") return { proved: true, proofChallengeId: id };
        if (purpose === "change") return { changed: true };
        return purpose === "link" ? { linked: true } : { authenticated: true, returnPath: result.returnPath };
    }
    private async codeFailure(client:PoolClient,row:Challenge,code:string):Promise<HttpException|undefined> {
        if (row.state === "locked")
            return rateError(600);
        if (!["queued", "sent"].includes(row.state))
            return invalidCode();
        if (row.expires_at.getTime() <= Date.now()) {
            await client.query("UPDATE email_auth_challenges SET state='expired',code_ciphertext=NULL WHERE id=$1", [row.id]);
            return invalidCode();
        }
        if (!secretsEqual(emailCodeHash(this.env.EMAIL_AUTH_HMAC_SECRET!, row.id, row.generation, code), row.code_hash)) {
            const attempts = row.verify_attempts + 1;
            await client.query("UPDATE email_auth_challenges SET verify_attempts=$2,state=CASE WHEN $2>=5 THEN 'locked' ELSE state END,code_ciphertext=CASE WHEN $2>=5 THEN NULL ELSE code_ciphertext END WHERE id=$1", [row.id, attempts]);
            return attempts >= 5 ? rateError(600) : invalidCode();
        }
    }
    private async rotateChallenge(client:PoolClient,row:Challenge):Promise<Challenge> {
        const generation = row.generation + 1;
        let code = newEmailCode();
        while (secretsEqual(emailCodeHash(this.env.EMAIL_AUTH_HMAC_SECRET!, row.id, row.generation, code), row.code_hash))
            code = newEmailCode();
        const result = await client.query<Challenge>(`UPDATE email_auth_challenges SET generation=$2,code_hash=$3,code_ciphertext=$4,state='queued',send_count=send_count+1,
         expires_at=clock_timestamp()+interval '10 minutes',resend_after=clock_timestamp()+interval '60 seconds' WHERE id=$1 RETURNING *`, [row.id, generation, emailCodeHash(this.env.EMAIL_AUTH_HMAC_SECRET!, row.id, generation, code), sealSecret(this.env.EMAIL_AUTH_ENCRYPTION_SECRET!, code)]);
        return result.rows[0]!;
    }
    private async linkEmail(client:PoolClient,row:Challenge,userId:string,beforeApply?:()=>Promise<void>):Promise<HttpException|undefined> {
        const existing=await client.query<{user_id:string}>("SELECT user_id FROM email_auth_methods WHERE email_canonical=$1 AND status='active'",[row.email_canonical]);
        if (existing.rows[0] && existing.rows[0].user_id!==userId) {await beforeApply?.();return problem(409,"EMAIL_ALREADY_LINKED","Email уже подключён к другому аккаунту");}
        const own=await client.query<{email_canonical:string}>("SELECT email_canonical FROM email_auth_methods WHERE user_id=$1 AND status='active' FOR UPDATE",[userId]);
        await beforeApply?.();
        if (own.rows[0] && own.rows[0].email_canonical!==row.email_canonical) return problem(409,"EMAIL_METHOD_ALREADY_LINKED","Email уже подключён");
        if (!existing.rows[0]) await client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$3)",[userId,row.email_canonical,row.email_display]);
    }
    private async replaceEmailMethod(client:PoolClient,row:Challenge,userId:string,beforeApply?:()=>Promise<void>):Promise<HttpException|undefined>{
        const existing=await client.query("SELECT user_id FROM email_auth_methods WHERE email_canonical=$1 AND status='active'",[row.email_canonical]);
        const own=await client.query("SELECT id FROM email_auth_methods WHERE id=$1 AND user_id=$2 AND status='active' FOR UPDATE",[row.original_method_id,userId]);
        await beforeApply?.();
        if(!own.rows.length)return problem(409,"EMAIL_METHOD_CHANGED","Способ входа изменился. Начните заново");
        if(existing.rows.length)return problem(409,"EMAIL_ALREADY_LINKED","Email уже подключён к аккаунту");
        await client.query("UPDATE email_auth_methods SET status='revoked',revoked_at=now(),updated_at=now(),version=version+1 WHERE id=$1",[row.original_method_id]);
        await client.query("INSERT INTO email_auth_methods(user_id,email_canonical,email_display) VALUES($1,$2,$3)",[userId,row.email_canonical,row.email_display]);
    }
    private async consumeChallenge(client:PoolClient,id:string) {await client.query("UPDATE email_auth_challenges SET state='consumed',consumed_at=now(),code_ciphertext=NULL WHERE id=$1",[id]);}
    private nativeBody(raw: unknown, keys: string[]) {
        if (!raw || typeof raw!=="object" || Array.isArray(raw) || JSON.stringify(raw).length>4096 || Object.keys(raw).some(key=>!keys.includes(key))) throw unprocessable("EMAIL_REQUEST_INVALID","Некорректный запрос");
        return raw as Record<string,unknown>;
    }
    private async nativeContext(request: FastifyRequest, mutation: boolean) {
        this.enabled();
        if (!explicitBearer(request)) throw unauthorized();
        if (mutation && (request.headers["x-gb-email-auth"]!=="1" || !/^application\/json(?:\s*;|$)/i.test(String(request.headers["content-type"]??"")))) throw forbidden("EMAIL_FLOW_REQUIRED","Требуется JSON email flow");
        const actor=await this.consumer.requirePrincipalMutation(request);
        if (actor.transport!=="bearer" || actor.audience!=="consumer_native") throw unauthorized();
        const family=await this.pool.query<{client_id:string}>("SELECT client_id FROM native_refresh_families WHERE session_id=$1",[actor.sessionId]);
        const clientId=family.rows[0]?.client_id;
        if (!clientId || !this.env.NATIVE_AUTH_CLIENTS.some(item=>item.clientId===clientId)) throw unauthorized();
        return {actor,clientId,ip:request.ip};
    }
    private async nativeFence(client: PoolClient, ctx: NativeLinkContext, fresh: boolean) {
        await this.fence.assertActiveConsumerInTransaction(client,{actorId:ctx.actor.userId,sessionId:ctx.actor.sessionId});
        const active=await client.query<{recent:boolean}>(`SELECT s.authenticated_at>clock_timestamp()-interval '15 minutes' AS recent
          FROM app_sessions s JOIN native_refresh_families f ON f.session_id=s.id
          WHERE s.id=$1 AND s.user_id=$2 AND s.audience='consumer_native' AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
          AND f.client_id=$3 AND f.revoked_at IS NULL AND f.idle_expires_at>clock_timestamp() AND f.absolute_expires_at>clock_timestamp()`,[ctx.actor.sessionId,ctx.actor.userId,ctx.clientId]);
        if (!active.rows[0] || !this.env.NATIVE_AUTH_CLIENTS.some(item=>item.clientId===ctx.clientId)) throw unauthorized();
        if (fresh && !active.rows[0].recent) throw forbidden("RECENT_AUTH_REQUIRED","Для подключения нужен недавний вход");
    }
    private nativeBinding(row: Challenge, ctx: NativeLinkContext) {
        if (row.transport!=="native" || row.purpose!=="link" || row.bound_user_id!==ctx.actor.userId || row.bound_session_id!==ctx.actor.sessionId || row.native_client_id!==ctx.clientId) throw forbidden("EMAIL_BINDING_REJECTED","Неверная привязка запроса");
    }
    private nativeChallenge(row: Challenge) { return {...this.publicChallenge(row),generation:row.generation,operation:"email_link" as const}; }
    private nativeResult(result: NativeLinkResult) {
        if (result.statusCode>=400) throw new ProblemHttpException(result.body as ProblemBody,result.statusCode,result.statusCode===429?600:undefined);
        return result.body;
    }
    private nativeRefusal(error: HttpException): NativeLinkResult { return {statusCode:error.getStatus(),body:error.getResponse() as Record<string,unknown>}; }
    private async nativeLink(request: FastifyRequest, operation: "issue"|"resend"|"verify", raw: unknown, id?: string) {
        const ctx=await this.nativeContext(request,true),body=this.nativeBody(raw,operation==="issue"?["email"]:operation==="resend"?["expectedGeneration"]:["expectedGeneration","code"]);
        const target=operation==="issue"?normalizeEmail(body.email):undefined;
        if (operation!=="issue" && (!id || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");
        if (operation!=="issue" && (!Number.isInteger(body.expectedGeneration) || Number(body.expectedGeneration)<1 || Number(body.expectedGeneration)>2147483647)) throw unprocessable("EMAIL_GENERATION_REQUIRED","Укажите поколение кода");
        if (operation==="verify" && (typeof body.code!=="string" || !/^\d{8}$/.test(body.code))) throw unprocessable("EMAIL_CODE_FORMAT","Требуется 8 цифр");
        const key=this.idempotency.requireKey(request.headers["idempotency-key"]);
        const input={actorId:ctx.actor.userId,operation:`identity.email.native.${operation}`,key,
            requestHash:this.idempotency.requestHash({domain:"native-email-link-v1",operation,actor:ctx.actor.userId,session:ctx.actor.sessionId,client:ctx.clientId,
                ...(target?{email:target.canonical}:{challenge:id,generation:body.expectedGeneration}),...(operation==="verify"?{proof:body.code}:{})})};
        // This non-reserving User-fenced preflight closes before acquiring any mailbox fence.
        // Completed own receipts precede mutable challenge/generation/age checks, including cleanup.
        const prior=await this.transaction(async client=>{await this.nativeFence(client,ctx,false);return this.idempotency.findCompletedReceipt<Record<string,unknown>>(client,input);});
        if (prior) return this.nativeResult(prior);
        const peek=id?(await this.pool.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1",[id])).rows[0]:undefined;
        if (id && !peek) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");
        if (peek) this.nativeBinding(peek,ctx);
        const email=target?.canonical??peek!.email_canonical;
        if (operation!=="verify") await ensureEmailQueues(await this.jobs.ensureStarted());
        const result=await this.transaction(async client=>{
            await this.emailFence(client,email);
            await this.nativeFence(client,ctx,false);
            const gate=await this.idempotency.reserveOrReplay<Record<string,unknown>>(client,input);
            if (gate.kind==="replay") {await this.nativeFence(client,ctx,false);return gate;}
            let row=id?(await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1 FOR UPDATE",[id])).rows[0]:undefined;
            if (id && !row) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");
            if (row) {this.nativeBinding(row,ctx);if (row.generation!==body.expectedGeneration) throw problem(409,"EMAIL_GENERATION_CHANGED","Код обновлён. Проверьте текущий запрос");}
            await this.nativeFence(client,ctx,true);
            let outcome: NativeLinkResult;
            if (operation==="issue") {
                const previous=await client.query<Challenge>(`SELECT * FROM email_auth_challenges WHERE transport='native' AND email_canonical=$1 AND purpose='link'
                  AND bound_session_id=$2 AND native_client_id=$3 AND state IN ('queued','sent','delivery_failed') FOR UPDATE`,[email,ctx.actor.sessionId,ctx.clientId]);
                if (previous.rows.some(item=>item.resend_after.getTime()>Date.now() && item.expires_at.getTime()>Date.now())) throw rateError(60);
                await this.budgets(client,email,ctx.ip);await this.nativeFence(client,ctx,true);
                await client.query("UPDATE email_auth_challenges SET state='superseded',superseded_at=now(),code_ciphertext=NULL WHERE id=ANY($1::uuid[])",[previous.rows.map(item=>item.id)]);
                const challengeId=randomUUID(),code=newEmailCode();
                row=(await client.query<Challenge>(`INSERT INTO email_auth_challenges(id,purpose,email_canonical,email_display,origin,bound_user_id,bound_session_id,return_path,
                  code_hash,code_ciphertext,expires_at,resend_after,transport,native_client_id)
                  VALUES($1,'link',$2,$3,NULL,$4,$5,'/profile/settings/login-methods',$6,$7,clock_timestamp()+interval '10 minutes',clock_timestamp()+interval '60 seconds','native',$8) RETURNING *`,[challengeId,email,target!.display,ctx.actor.userId,ctx.actor.sessionId,
                    emailCodeHash(this.env.EMAIL_AUTH_HMAC_SECRET!,challengeId,1,code),sealSecret(this.env.EMAIL_AUTH_ENCRYPTION_SECRET!,code),ctx.clientId])).rows[0]!;
                await this.nativeFence(client,ctx,true);await this.enqueue(client,row.id,row.generation);
                outcome={statusCode:202,body:this.nativeChallenge(row)};
            } else if (operation==="resend") {
                if (!["queued","sent","delivery_failed"].includes(row!.state) || row!.expires_at.getTime()<=Date.now()) throw invalidCode();
                if (row!.resend_after.getTime()>Date.now()) throw rateError(Math.ceil((row!.resend_after.getTime()-Date.now())/1000));
                await this.budgets(client,email,ctx.ip);await this.nativeFence(client,ctx,true);
                row=await this.rotateChallenge(client,row!);await this.nativeFence(client,ctx,true);await this.enqueue(client,row.id,row.generation);
                outcome={statusCode:202,body:this.nativeChallenge(row)};
            } else {
                const failure=await this.codeFailure(client,row!,body.code as string);
                if (failure) outcome=this.nativeRefusal(failure);
                else {
                    const error=await this.linkEmail(client,row!,ctx.actor.userId,()=>this.nativeFence(client,ctx,true));
                    await this.consumeChallenge(client,row!.id);
                    outcome=error?this.nativeRefusal(error):{statusCode:200,body:{challengeId:row!.id,generation:row!.generation,operation:"email_link",status:"linked"}};
                }
            }
            if (operation==="verify" && outcome.statusCode>=400) {
                // Only an outcome committed with this reservation may settle UNKNOWN.
                // Preflight/binding/generation/key/recency failures throw before this point.
                const recovery=outcome.body.code==="EMAIL_CODE_INVALID_OR_EXPIRED" && ["queued","sent"].includes(row!.state)
                    && row!.expires_at.getTime()>Date.now() && row!.verify_attempts<4 ? "code" : "restart";
                outcome.body={...outcome.body,nativeEmailReceipt:{operation:"email_link",command:"verify",outcome:"refused",
                    actorId:ctx.actor.userId,sessionId:ctx.actor.sessionId,key,challengeId:row!.id,generation:row!.generation,recovery}};
            }
            await this.idempotency.complete(client,{...input,...outcome});
            return outcome;
        });
        // Terminal attempt/collision receipts are raised only after COMMIT.
        return this.nativeResult(result);
    }
    issueNativeLink(request:FastifyRequest,body:unknown) { return this.nativeLink(request,"issue",body); }
    resendNativeLink(request:FastifyRequest,id:string,body:unknown) { return this.nativeLink(request,"resend",body,id); }
    verifyNativeLink(request:FastifyRequest,id:string,body:unknown) { return this.nativeLink(request,"verify",body,id); }
    async statusNativeLink(request:FastifyRequest,id:string) {
        const ctx=await this.nativeContext(request,false);
        if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");
        const peek=(await this.pool.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1",[id])).rows[0];
        if (!peek) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");this.nativeBinding(peek,ctx);
        return this.transaction(async client=>{await this.emailFence(client,peek.email_canonical);await this.nativeFence(client,ctx,false);
            const row=(await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1 FOR UPDATE",[id])).rows[0];
            if (!row) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");this.nativeBinding(row,ctx);await this.nativeFence(client,ctx,false);return this.nativeChallenge(row);});
    }

    private nativeChangeBinding(row:Challenge,ctx:NativeLinkContext,purpose:"change_current"|"change") {
        if(row.transport!=="native" || row.purpose!==purpose || row.bound_user_id!==ctx.actor.userId || row.bound_session_id!==ctx.actor.sessionId || row.native_client_id!==ctx.clientId || !row.original_method_id) throw forbidden("EMAIL_BINDING_REJECTED","Неверная привязка запроса");
    }
    private nativeChangeChallenge(row:Challenge) {return {...this.publicChallenge(row),operation:row.purpose==="change_current"?"email_change_current" as const:"email_change" as const,expectedMethodId:row.original_method_id!,generation:row.generation};}
    private async nativeChange(request:FastifyRequest,purpose:"change_current"|"change",command:"issue"|"resend"|"verify",raw:unknown,id?:string) {
        const ctx=await this.nativeContext(request,true),phase=purpose==="change_current"?"email_change_current":"email_change";
        const body=this.nativeBody(raw,command==="issue"?(purpose==="change_current"?["expectedMethodId"]:["expectedMethodId","email","proofChallengeId"]):command==="resend"?["expectedGeneration"]:["expectedGeneration","code"]);
        const uuid=(v:unknown):v is string=>typeof v==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
        if(command==="issue" && (!uuid(body.expectedMethodId) || (purpose==="change" && !uuid(body.proofChallengeId)))) throw unprocessable("EMAIL_REQUEST_INVALID","Укажите исходный способ входа и подтверждение");
        if(command!=="issue" && !uuid(id)) throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");
        if(command!=="issue" && (!Number.isInteger(body.expectedGeneration) || Number(body.expectedGeneration)<1 || Number(body.expectedGeneration)>2147483647)) throw unprocessable("EMAIL_GENERATION_REQUIRED","Укажите поколение кода");
        if(command==="verify" && (typeof body.code!=="string" || !/^\d{8}$/.test(body.code))) throw unprocessable("EMAIL_CODE_FORMAT","Требуется 8 цифр");
        const target=command==="issue" && purpose==="change"?normalizeEmail(body.email):undefined;
        const expectedId=command==="issue"?(body.expectedMethodId as string).toLowerCase():undefined;
        const proofId=command==="issue" && purpose==="change"?(body.proofChallengeId as string).toLowerCase():undefined;
        const key=this.idempotency.requireKey(request.headers["idempotency-key"]);if(!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw problem(400,"IDEMPOTENCY_KEY_INVALID","Некорректный ключ операции");
        const input={actorId:ctx.actor.userId,operation:`identity.email.native.${purpose}.${command}`,key,requestHash:this.idempotency.requestHash({domain:"native-email-change-v1",purpose,command,actor:ctx.actor.userId,session:ctx.actor.sessionId,client:ctx.clientId,
            ...(command==="issue"?{expectedMethodId:expectedId,...(target?{email:target.canonical,proofChallengeId:proofId}:{})}:{challengeId:id,generation:body.expectedGeneration}),...(command==="verify"?{proof:body.code}:{})})};
        // Preflight ends before mailbox locks; it never reserves or applies a command.
        const prior=await this.transaction(async client=>{await this.nativeFence(client,ctx,false);return this.idempotency.findCompletedReceipt<Record<string,unknown>>(client,input);});
        if(prior)return this.nativeResult(prior);
        const peek=id?(await this.pool.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1",[id])).rows[0]:undefined;
        if(id && !peek)throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");if(peek)this.nativeChangeBinding(peek,ctx,purpose);
        const originalId=expectedId??peek!.original_method_id!;
        const original=command==="issue" && purpose==="change_current"?(await this.pool.query<{email_canonical:string;email_display:string}>("SELECT email_canonical,email_display FROM email_auth_methods WHERE id=$1 AND user_id=$2 AND status='active'",[originalId,ctx.actor.userId])).rows[0]:undefined;
        const email=target?.canonical??peek?.email_canonical??original?.email_canonical;
        if(command!=="verify" && email)await ensureEmailQueues(await this.jobs.ensureStarted());
        const result=await this.transaction(async client=>{
            if(email)await this.emailFence(client,email);
            await this.nativeFence(client,ctx,false);
            await client.query("SELECT session_id FROM native_refresh_families WHERE session_id=$1 FOR SHARE",[ctx.actor.sessionId]);await this.nativeFence(client,ctx,false);
            const gate=await this.idempotency.reserveOrReplay<Record<string,unknown>>(client,input);if(gate.kind==="replay")return gate;
            let row:Challenge|undefined;let outcome:NativeLinkResult;
            try {
                await this.nativeFence(client,ctx,true);
                const own=(await client.query<{id:string;email_canonical:string;email_display:string}>("SELECT id,email_canonical,email_display FROM email_auth_methods WHERE user_id=$1 AND status='active' FOR UPDATE",[ctx.actor.userId])).rows[0];
                await this.nativeFence(client,ctx,true);
                if(!own || own.id!==originalId || (purpose==="change_current" && email!==own.email_canonical))throw problem(409,"EMAIL_METHOD_CHANGED","Способ входа изменился. Начните заново");
                if(id){row=(await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1 FOR UPDATE",[id])).rows[0];if(!row)throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");this.nativeChangeBinding(row,ctx,purpose);if(row.original_method_id!==originalId)throw forbidden("EMAIL_BINDING_REJECTED","Неверная привязка запроса");if(row.generation!==body.expectedGeneration)throw problem(409,"EMAIL_GENERATION_CHANGED","Код обновлён. Проверьте текущий запрос");}
                const proof=purpose==="change"?await this.currentProof(client,proofId??row!.change_proof_id,ctx,originalId):undefined;
                await this.nativeFence(client,ctx,true);
                const clock=(await client.query<{now:Date;authenticated_at:Date}>("SELECT clock_timestamp() AS now,authenticated_at FROM app_sessions WHERE id=$1",[ctx.actor.sessionId])).rows[0]!;
                const cap=new Date(Math.min(clock.now.getTime()+600000,clock.authenticated_at.getTime()+900000,proof?.expires_at.getTime()??Infinity));
                if(command==="issue"){
                    if(purpose==="change" && target!.canonical===own.email_canonical)throw unprocessable("EMAIL_UNCHANGED","Укажите новый email");
                    if(proof && (await client.query("SELECT id FROM email_auth_challenges WHERE change_proof_id=$1",[proof.id])).rows.length)throw forbidden("EMAIL_CURRENT_PROOF_REQUIRED","Подтвердите текущий email заново");
                    const previous=(await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE transport='native' AND email_canonical=$1 AND purpose=$2 AND bound_session_id=$3 AND native_client_id=$4 AND state IN ('queued','sent','delivery_failed') FOR UPDATE",[email,purpose,ctx.actor.sessionId,ctx.clientId])).rows;
                    if(previous.some(x=>x.resend_after.getTime()>Date.now() && x.expires_at.getTime()>Date.now()))throw rateError(60);
                    await this.budgets(client,email!,ctx.ip);await this.nativeFence(client,ctx,true);if(purpose==="change")await this.currentProof(client,proofId??row!.change_proof_id,ctx,originalId);
                    await client.query("UPDATE email_auth_challenges SET state='superseded',superseded_at=now(),code_ciphertext=NULL WHERE id=ANY($1::uuid[])",[previous.map(x=>x.id)]);
                    const challengeId=randomUUID(),code=newEmailCode();row=(await client.query<Challenge>(`INSERT INTO email_auth_challenges(id,purpose,email_canonical,email_display,origin,bound_user_id,bound_session_id,return_path,code_hash,code_ciphertext,expires_at,resend_after,transport,native_client_id,original_method_id,change_proof_id)
                        VALUES($1,$2,$3,$4,NULL,$5,$6,'/profile/settings/login-methods',$7,$8,$9,$10,'native',$11,$12,$13) RETURNING *`,[challengeId,purpose,email,target?.display??own.email_display,ctx.actor.userId,ctx.actor.sessionId,emailCodeHash(this.env.EMAIL_AUTH_HMAC_SECRET!,challengeId,1,code),sealSecret(this.env.EMAIL_AUTH_ENCRYPTION_SECRET!,code),cap,new Date(clock.now.getTime()+60000),ctx.clientId,originalId,proof?.id??null])).rows[0]!;
                    await this.nativeFence(client,ctx,true);await this.enqueue(client,row.id,row.generation);outcome={statusCode:202,body:this.nativeChangeChallenge(row)};
                }else if(command==="resend"){
                    if(!["queued","sent","delivery_failed"].includes(row!.state)||row!.expires_at.getTime()<=Date.now())throw invalidCode();
                    if(row!.resend_after.getTime()>Date.now())throw rateError(Math.ceil((row!.resend_after.getTime()-Date.now())/1000));
                    await this.budgets(client,email!,ctx.ip);await this.nativeFence(client,ctx,true);if(purpose==="change")await this.currentProof(client,proofId??row!.change_proof_id,ctx,originalId);row=await this.rotateChallenge(client,row!);
                    row=(await client.query<Challenge>("UPDATE email_auth_challenges SET expires_at=LEAST(expires_at,$2::timestamptz) WHERE id=$1 RETURNING *",[row.id,cap])).rows[0]!;
                    await this.nativeFence(client,ctx,true);await this.enqueue(client,row.id,row.generation);outcome={statusCode:202,body:this.nativeChangeChallenge(row)};
                }else{
                    await this.nativeFence(client,ctx,true);const failure=await this.codeFailure(client,row!,body.code as string);
                    if(failure)outcome=this.nativeRefusal(failure);
                    else{
                        const error=purpose==="change"?await this.replaceEmailMethod(client,row!,ctx.actor.userId,async()=>{await this.nativeFence(client,ctx,true);await this.currentProof(client,row!.change_proof_id,ctx,originalId);}):undefined;
                        await this.nativeFence(client,ctx,true);await this.consumeChallenge(client,row!.id);
                        outcome=error?this.nativeRefusal(error):{statusCode:200,body:{operation:phase,status:purpose==="change_current"?"proved":"changed",expectedMethodId:originalId,challengeId:row!.id,generation:row!.generation,...(purpose==="change_current"?{proofChallengeId:row!.id,proofExpiresAt:row!.expires_at.toISOString()}:{})}};
                    }
                }
            }catch(error){
                if(!(error instanceof HttpException)||!["EMAIL_METHOD_CHANGED","EMAIL_CURRENT_PROOF_REQUIRED","EMAIL_UNCHANGED","RECENT_AUTH_REQUIRED",...(row&&command==="resend"?["EMAIL_CODE_INVALID_OR_EXPIRED"]:[])].includes(String((error.getResponse() as Record<string,unknown>).code)))throw error;
                outcome=this.nativeRefusal(error);
            }
            if(outcome.statusCode>=400)outcome.body={...outcome.body,nativeEmailChangeReceipt:{operation:phase,command,outcome:"refused",actorId:ctx.actor.userId,sessionId:ctx.actor.sessionId,key,expectedMethodId:originalId,
                ...(id?{challengeId:id,generation:body.expectedGeneration}:{}),...(proofId?{proofChallengeId:proofId}:{}),recovery:command==="verify" && outcome.body.code==="EMAIL_CODE_INVALID_OR_EXPIRED" && row && ["queued","sent"].includes(row.state) && row.expires_at.getTime()>Date.now() && row.verify_attempts<4?"code":"restart"}};
            await this.idempotency.complete(client,{...input,...outcome});return outcome;
        });
        return this.nativeResult(result);
    }
    issueNativeChange(request:FastifyRequest,purpose:"change_current"|"change",body:unknown){return this.nativeChange(request,purpose,"issue",body);}
    resendNativeChange(request:FastifyRequest,purpose:"change_current"|"change",id:string,body:unknown){return this.nativeChange(request,purpose,"resend",body,id);}
    verifyNativeChange(request:FastifyRequest,purpose:"change_current"|"change",id:string,body:unknown){return this.nativeChange(request,purpose,"verify",body,id);}
    async statusNativeChange(request:FastifyRequest,purpose:"change_current"|"change",id:string){
        const ctx=await this.nativeContext(request,false);if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");
        const peek=(await this.pool.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1",[id])).rows[0];if(!peek)throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");this.nativeChangeBinding(peek,ctx,purpose);
        return this.transaction(async client=>{await this.emailFence(client,peek.email_canonical);await this.nativeFence(client,ctx,false);const row=(await client.query<Challenge>("SELECT * FROM email_auth_challenges WHERE id=$1 FOR UPDATE",[id])).rows[0];if(!row)throw notFound("EMAIL_CHALLENGE_NOT_FOUND","Запрос не найден");this.nativeChangeBinding(row,ctx,purpose);await this.nativeFence(client,ctx,false);return this.nativeChangeChallenge(row);});
    }
}
