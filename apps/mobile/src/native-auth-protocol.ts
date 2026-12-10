import type { NativeCredentials, NativeMe, NativeTransactionResponse, NativeReauthProof, NativeDetachReceipt, NativeAttachProof, NativeAttachReceipt, NativeEmailChallenge, NativeEmailReceipt, NativeEmailTerminalReceipt, NativeEmailUnlinkReceipt, NativeEmailUnlinkTerminalReceipt, NativeEmailChangePhase, NativeEmailChangeChallenge, NativeEmailChangeReceipt, NativeEmailChangeTerminalReceipt } from '@gobadminton/contracts/native-auth';

export const NATIVE_CLIENT_ID = 'gobadminton-native-dev';
export const NATIVE_REDIRECT = 'https://dev.gobadminton.ru/auth/native/callback';
export const NATIVE_ORIGIN = 'https://dev.gobadminton.ru';
export const SECURE_AUTH_KEY = 'gobadminton.mobile.auth.v1';
const opaque = /^[A-Za-z0-9_-]{43}$/;
type AuthErrorKind = 'network' | 'unavailable' | 'authority' | 'invalid' | 'storage' | 'expired' | 'stale';
export class NativeAuthError extends Error {
  readonly kind: AuthErrorKind;
  constructor(kind: AuthErrorKind) {
    super(kind); this.name = 'NativeAuthError'; this.kind = kind;
  }
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeAuthError('invalid');
  return value as Record<string, unknown>;
}
function string(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function timestamp(value: unknown): value is string { return string(value) && Number.isFinite(Date.parse(value)); }
/** Unknown optional response fields are tolerated; never retain them as private profile data. */
export function parseNativeMe(value: unknown): NativeMe {
  const row = record(value), session = record(row.session);
  if (!string(row.id) || !string(row.displayName) || !string(row.locale) || !Array.isArray(row.linkedProviders) ||
      !row.linkedProviders.every(string) || !string(session.id) || session.audience !== 'consumer_native' || session.transport !== 'bearer') {
    throw new NativeAuthError('invalid');
  }
  return { id: row.id, displayName: row.displayName, locale: row.locale, linkedProviders: [...row.linkedProviders],
    session: { id: session.id, audience: 'consumer_native', transport: 'bearer' } };
}
export function parseCredentials(value: unknown, now: number): NativeCredentials {
  const row = record(value);
  if (typeof row.accessToken !== 'string' || !opaque.test(row.accessToken) || typeof row.refreshToken !== 'string' ||
      !opaque.test(row.refreshToken) || row.tokenType !== 'Bearer' || row.expiresIn !== 600 || !string(row.sessionId) ||
      !timestamp(row.refreshExpiresAt) || !timestamp(row.refreshAbsoluteExpiresAt) || Date.parse(row.refreshExpiresAt) <= now ||
      Date.parse(row.refreshAbsoluteExpiresAt) < Date.parse(row.refreshExpiresAt)) throw new NativeAuthError('invalid');
  return { accessToken: row.accessToken, refreshToken: row.refreshToken, tokenType: 'Bearer', expiresIn: 600,
    sessionId: row.sessionId, refreshExpiresAt: row.refreshExpiresAt, refreshAbsoluteExpiresAt: row.refreshAbsoluteExpiresAt };
}
/** Only a single canonical game segment is retained; queries, auth inputs and actions never become intent. */
export function canonicalGamePath(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\/games\/[^/?#\\]+$/.test(value)) return null;
  try {
    const id = decodeURIComponent(value.slice(7));
    if (!id || id.length > 128 || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
    return `/games/${encodeURIComponent(id)}` === value ? value : null;
  } catch { return null; }
}
/** Exact typed private destinations only, including a selected new-contact peer; no queries or actions. */
export function canonicalMessagePath(value: unknown): string | null {
  if (value === '/messages') return value;
  // Compare the full match as well: JavaScript's $ alone permits a final newline.
  if (typeof value === 'string' && value.match(/^\/messages\/new\/[A-Za-z0-9_-]{1,128}$/)?.[0] === value) return value;
  return typeof value === 'string' && /^\/messages\/(direct|game|invitations)\/[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}
export function canonicalVenueCreatePath(value: unknown): string | null {
  return typeof value === 'string' && value.match(/^\/games\/create\/venue\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)?.[0] === value ? value : null;
}
/** Exact hub/results intent. Full-match equality rejects final newline and encoded segments. */
export function canonicalPostgamePath(value: unknown): string | null {
  if (value === '/my-games') return value;
  return typeof value === 'string' && value.match(/^\/my-games\/[A-Za-z0-9_-]{1,128}\/results$/)?.[0] === value ? value : null;
}
/** Bare, fully matched venue intent only. No action, query, encoding or external URL. */
export function canonicalVenuePath(value: unknown): string | null {
  return typeof value === 'string' && value.match(/^\/venues\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)?.[0] === value ? value : null;
}
/**
 * Exact public-player detail path only. Reserved hubs (`/players/browse`) stay distinct and are
 * never parsed as a detail id. No queries, encoding tricks, trailing slash or control suffix.
 */
export function canonicalPlayerPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = value.match(/^\/players\/([A-Za-z0-9_-]{1,128})$/);
  if (!match || match[0] !== value) return null;
  const id = match[1]!;
  if (id === 'browse') return null;
  return value;
}
export function canonicalReturnPath(value: unknown): string | null {
  return canonicalVenuePath(value)
    ?? canonicalPostgamePath(value)
    ?? (value === '/players/browse' || value === '/friends' ? value : null)
    ?? canonicalPlayerPath(value)
    ?? canonicalVenueCreatePath(value)
    ?? (value === '/games/create' || typeof value === 'string' && /^\/games\/manage\/[A-Za-z0-9_-]{1,128}$/.test(value)
      ? value
      : canonicalGamePath(value) ?? canonicalMessagePath(value));
}
/** Closed local public-role destination: author(game) or reader(game|profile). No draft/consent/private fields. */
export type PublicRoleLocalGoal =
  | { mode: 'author'; role: 'organization' | 'training'; roleHandle: string; origin: { kind: 'game'; gameId: string } }
  | {
    mode: 'reader';
    role: 'organization' | 'training';
    roleHandle: string;
    origin: { kind: 'game'; gameId: string } | { kind: 'profile'; publicPlayerId: string };
  };
const ROLE_HANDLE = /^[0-9a-f]{32}$/i;
const ORIGIN_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Derive the bare return path the goal must agree with. */
export function publicRoleGoalPath(goal: PublicRoleLocalGoal): string | null {
  if (goal.origin.kind === 'game') return canonicalGamePath(`/games/${encodeURIComponent(goal.origin.gameId)}`);
  return canonicalPlayerPath(`/players/${goal.origin.publicPlayerId}`);
}
/**
 * Reconstruct a closed goal from untrusted input. Extra/private fields are never retained.
 * Malformed optional metadata yields null (caller may keep a valid session/pending).
 */
export function parsePublicRoleLocalGoal(value: unknown, returnPath: string | null): PublicRoleLocalGoal | null {
  if (value === undefined || value === null) return null;
  try {
    const row = record(value);
    const mode = row.mode;
    const role = row.role;
    if ((mode !== 'author' && mode !== 'reader') || (role !== 'organization' && role !== 'training')) return null;
    if (typeof row.roleHandle !== 'string' || !ROLE_HANDLE.test(row.roleHandle)) return null;
    const roleHandle = row.roleHandle.toLowerCase();
    const origin = record(row.origin);
    if (mode === 'author') {
      if (origin.kind !== 'game' || typeof origin.gameId !== 'string' || !ORIGIN_ID.test(origin.gameId)) return null;
      const goal: PublicRoleLocalGoal = { mode: 'author', role, roleHandle, origin: { kind: 'game', gameId: origin.gameId } };
      return publicRoleGoalPath(goal) === returnPath ? goal : null;
    }
    if (origin.kind === 'game') {
      if (typeof origin.gameId !== 'string' || !ORIGIN_ID.test(origin.gameId)) return null;
      const goal: PublicRoleLocalGoal = { mode: 'reader', role, roleHandle, origin: { kind: 'game', gameId: origin.gameId } };
      return publicRoleGoalPath(goal) === returnPath ? goal : null;
    }
    if (origin.kind !== 'profile' || typeof origin.publicPlayerId !== 'string' || !ORIGIN_ID.test(origin.publicPlayerId)
        || origin.publicPlayerId === 'browse') return null;
    const goal: PublicRoleLocalGoal = {
      mode: 'reader', role, roleHandle, origin: { kind: 'profile', publicPlayerId: origin.publicPlayerId },
    };
    return publicRoleGoalPath(goal) === returnPath ? goal : null;
  } catch { return null; }
}
/** Actor/session/generation/deadline-bound unclaimed goal after verified session commit. */
export type UnclaimedPublicRoleGoal = PublicRoleLocalGoal & {
  generation: string; expiresAt: number; actorId: string; sessionId: string;
};
export function gamePath(id: string): string | null { return canonicalGamePath(`/games/${encodeURIComponent(id)}`); }
export function publicGameUrl(id: string): string {
  const path = gamePath(id); if (!path) throw new NativeAuthError('invalid');
  return `${NATIVE_ORIGIN}${path}`;
}
export function parseTransaction(value: unknown, now: number): NativeTransactionResponse {
  const row = record(value);
  if (typeof row.transactionId !== 'string' || !opaque.test(row.transactionId) || !timestamp(row.expiresAt) ||
      Date.parse(row.expiresAt) <= now || Date.parse(row.expiresAt) > now + 600_000 ||
      row.browserStartUrl !== `${NATIVE_ORIGIN}/auth/native?transactionId=${row.transactionId}`) throw new NativeAuthError('invalid');
  return { transactionId: row.transactionId, expiresAt: row.expiresAt, browserStartUrl: row.browserStartUrl };
}
export type PendingLogin = {
  generation: string; clientId: typeof NATIVE_CLIENT_ID; redirectUri: typeof NATIVE_REDIRECT;
  verifier: string; state: string; transactionId: string; expiresAt: number; returnPath: string | null;
  goal?: PublicRoleLocalGoal;
};
export type SecureSession = { refreshToken: string; sessionId: string; actorId: string; refreshExpiresAt: string; refreshAbsoluteExpiresAt: string };
export type SecureEnvelope = {
  version: 1; generation: string; returnPath: string | null;
  session?: SecureSession; pending?: PendingLogin; unclaimedPublicRoleGoal?: UnclaimedPublicRoleGoal;
  nativeDetach?: NativeDetachPacket;
  nativeAttach?: NativeAttachPacket;
  nativeEmailLink?: NativeEmailCommand;
  nativeEmailUnlink?: NativeEmailUnlinkCommand;
  nativeEmailChange?: NativeEmailChangeCommand;
};
function parseUnclaimedPublicRoleGoal(
  value: unknown, returnPath: string | null, generation: string, session: SecureSession, now: number,
): UnclaimedPublicRoleGoal | undefined {
  if (value === undefined) return undefined;
  try {
    const row = record(value);
    if (row.generation !== generation || typeof row.expiresAt !== 'number' || row.expiresAt <= now
        || row.actorId !== session.actorId || row.sessionId !== session.sessionId) return undefined;
    const goal = parsePublicRoleLocalGoal({
      mode: row.mode, role: row.role, roleHandle: row.roleHandle, origin: row.origin,
    }, returnPath);
    if (!goal) return undefined;
    return { ...goal, generation, expiresAt: row.expiresAt, actorId: session.actorId, sessionId: session.sessionId };
  } catch { return undefined; }
}
/** A future version is never erased/migrated by this binary. Existing preferences use a separate key. */
export function parseSecureEnvelope(raw: string | null, now: number): SecureEnvelope | null {
  if (raw === null) return null;
  try {
    const row = record(JSON.parse(raw));
    if (row.version !== 1 || typeof row.generation !== 'string' || !opaque.test(row.generation) ||
        !(row.returnPath === null || canonicalReturnPath(row.returnPath))) throw new NativeAuthError('storage');
    const envelope: SecureEnvelope = { version: 1, generation: row.generation, returnPath: row.returnPath as string | null };
    if (row.session !== undefined && row.pending !== undefined) throw new NativeAuthError('storage');
    if (row.session !== undefined) {
      const session = record(row.session);
      if (typeof session.refreshToken !== 'string' || !opaque.test(session.refreshToken) || !string(session.sessionId) ||
          !string(session.actorId) || !timestamp(session.refreshExpiresAt) || !timestamp(session.refreshAbsoluteExpiresAt)) throw new NativeAuthError('storage');
      if (Date.parse(session.refreshExpiresAt) > now && Date.parse(session.refreshAbsoluteExpiresAt) > now) {
        envelope.session = { refreshToken: session.refreshToken, sessionId: session.sessionId, actorId: session.actorId,
          refreshExpiresAt: session.refreshExpiresAt, refreshAbsoluteExpiresAt: session.refreshAbsoluteExpiresAt };
        // Malformed optional goal is dropped; valid session bytes stay. Unknown future stays fail-closed above.
        const unclaimed = parseUnclaimedPublicRoleGoal(
          row.unclaimedPublicRoleGoal, envelope.returnPath, envelope.generation, envelope.session, now,
        );
        if (unclaimed) envelope.unclaimedPublicRoleGoal = unclaimed;
        if (row.nativeDetach!==undefined) envelope.nativeDetach=parseNativeDetachPacket(row.nativeDetach,envelope.session);
        if (row.nativeAttach!==undefined) envelope.nativeAttach=parseNativeAttachPacket(row.nativeAttach,envelope.session);
        if (row.nativeEmailLink!==undefined) envelope.nativeEmailLink=parseNativeEmailCommand(row.nativeEmailLink,envelope.session);
        if(row.nativeEmailUnlink!==undefined) envelope.nativeEmailUnlink=parseNativeEmailUnlinkCommand(row.nativeEmailUnlink,envelope.session);
        if(row.nativeEmailChange!==undefined) envelope.nativeEmailChange=parseNativeEmailChangeCommand(row.nativeEmailChange,envelope.session);
        if ([envelope.nativeAttach,envelope.nativeDetach,envelope.nativeEmailLink,envelope.nativeEmailUnlink,envelope.nativeEmailChange].filter(Boolean).length>1) throw new NativeAuthError('storage');
      }
    }
    if (row.pending !== undefined) {
      const pending = record(row.pending);
      if (pending.generation !== row.generation || pending.clientId !== NATIVE_CLIENT_ID || pending.redirectUri !== NATIVE_REDIRECT ||
          typeof pending.verifier !== 'string' || !opaque.test(pending.verifier) || typeof pending.state !== 'string' || !opaque.test(pending.state) ||
          typeof pending.transactionId !== 'string' || !opaque.test(pending.transactionId) || typeof pending.expiresAt !== 'number' ||
          pending.expiresAt > now + 600_000 || !(pending.returnPath === null || canonicalReturnPath(pending.returnPath)) ||
          pending.returnPath !== envelope.returnPath) throw new NativeAuthError('storage');
      if (pending.expiresAt > now) {
        const closed: PendingLogin = {
          generation: pending.generation as string, clientId: NATIVE_CLIENT_ID, redirectUri: NATIVE_REDIRECT,
          verifier: pending.verifier as string, state: pending.state as string,
          transactionId: pending.transactionId as string, expiresAt: pending.expiresAt as number,
          returnPath: pending.returnPath as string | null,
        };
        const goal = parsePublicRoleLocalGoal(pending.goal, closed.returnPath);
        if (goal) closed.goal = goal;
        envelope.pending = closed;
      }
    }
    return envelope;
  } catch { throw new NativeAuthError('storage'); }
}
/** Strict raw prefix also rejects normalized host/port/path tricks. Do not include raw input in any error. */
export function isNativeCallback(raw: string): boolean {
  return raw === NATIVE_REDIRECT || raw.startsWith(`${NATIVE_REDIRECT}?`);
}
export function parseCallback(raw: string, pending: PendingLogin, now: number, generation: string): string {
  if (pending.generation !== generation || pending.expiresAt <= now) throw new NativeAuthError('expired');
  if (!isNativeCallback(raw) || raw.length > 512 || /[\s\\#]/.test(raw)) throw new NativeAuthError('invalid');
  const url = new URL(raw);
  if (`${url.origin}${url.pathname}` !== NATIVE_REDIRECT || url.username || url.password || url.port || url.hash ||
      url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('state').length !== 1 ||
      [...url.searchParams.keys()].some(key => key !== 'code' && key !== 'state')) throw new NativeAuthError('invalid');
  const code = url.searchParams.get('code');
  if (!code || !opaque.test(code) || url.searchParams.get('state') !== pending.state) throw new NativeAuthError('invalid');
  return code;
}
/** Platform crypto provides random bytes and SHA256; this conversion is deterministic and has no Node dependency. */
export function base64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let result = '', bits = 0, accumulator = 0;
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte; bits += 8;
    while (bits >= 6) { bits -= 6; result += alphabet[(accumulator >>> bits) & 63]; }
  }
  if (bits > 0) result += alphabet[(accumulator << (6 - bits)) & 63];
  return result;
}
export type NativeSessionRow = { id: string; current: boolean; createdAt: string; lastSeenAt: string; expiresAt: string };
export function parseSessions(value: unknown): NativeSessionRow[] {
  const row = record(value);
  if (!Array.isArray(row.items)) throw new NativeAuthError('invalid');
  return row.items.map(value => {
    const item = record(value);
    if (!string(item.id) || typeof item.current !== 'boolean' || !timestamp(item.createdAt) ||
        !timestamp(item.lastSeenAt) || !timestamp(item.expiresAt)) throw new NativeAuthError('invalid');
    return { id: item.id, current: item.current, createdAt: item.createdAt, lastSeenAt: item.lastSeenAt, expiresAt: item.expiresAt };
  });
}
/** Connected credentials only, separate from public sign-in availability. Extra private fields never survive parsing. */
export type OwnAuthMethod =
  | { method: string; type: 'oauth'; status: 'connected'; linkedAt: string }
  | { method: 'email'; type: 'email_code'; status: 'connected'; linkedAt: string; maskedEmail: string; methodId?:string };
export function parseOwnAuthMethods(value: unknown): OwnAuthMethod[] {
  const row = record(value);
  if (!Array.isArray(row.items)) throw new NativeAuthError('invalid');
  const seen = new Set<string>();
  return row.items.map(value => {
    const item = record(value);
    if (!string(item.method) || !/^[a-z0-9_-]+$/i.test(item.method) || item.status !== 'connected' || !timestamp(item.linkedAt)) throw new NativeAuthError('invalid');
    const key = `${item.type}:${item.method}`;
    if (seen.has(key)) throw new NativeAuthError('invalid');
    seen.add(key);
    if (item.type === 'oauth') return { method: item.method, type: 'oauth', status: 'connected', linkedAt: item.linkedAt };
    if (item.type !== 'email_code' || item.method !== 'email' || typeof item.maskedEmail !== 'string'
      || !/^[^\s@]\*{3}@[^\s@]+$/.test(item.maskedEmail)) throw new NativeAuthError('invalid');
    if(item.methodId!==undefined && !emailChallengeId(item.methodId)) throw new NativeAuthError('invalid');
    return { method: 'email', type: 'email_code', status: 'connected', linkedAt: item.linkedAt, maskedEmail: item.maskedEmail,...(item.methodId===undefined?{}:{methodId:item.methodId as string}) };
  });
}
export type AuthMethod = { method: string; type: string; available: boolean };
export function parseMethods(value: unknown): AuthMethod[] {
  const row = record(value);
  if (!Array.isArray(row.items)) throw new NativeAuthError('invalid');
  return row.items.map(value => {
    const item = record(value);
    if (!string(item.method) || !string(item.type) || typeof item.available !== 'boolean') throw new NativeAuthError('invalid');
    return { method: item.method, type: item.type, available: item.available };
  });
}

export class NativeReauthError extends Error {
  readonly kind:'refused'|'network';readonly code:string;
  constructor(kind:'refused'|'network',code='') { super(kind); this.name='NativeReauthError';this.kind=kind;this.code=code; }
}
/** Only this frozen packet may be retained, inside the existing SecureStore owner, for UNKNOWN. */
export type NativeDetachPacket = {
  actorId:string;sessionId:string;transactionId:string;provider:'vk'|'yandex';proof:string;expiresAt:string;key:string;
};
export function parseReauthProof(value:unknown,now:number,transactionId:string,provider:'vk'|'yandex'):NativeReauthProof {
  const row=record(value);
  if(row.transactionId!==transactionId || row.provider!==provider || row.operation!=='oauth_detach' || typeof row.proof!=='string' || !opaque.test(row.proof) || !timestamp(row.expiresAt) || Date.parse(row.expiresAt)<=now || Date.parse(row.expiresAt)>now+600_000) throw new NativeAuthError('invalid');
  return {transactionId,provider,operation:'oauth_detach',proof:row.proof,expiresAt:row.expiresAt};
}
export function parseNativeDetachPacket(value:unknown,session:SecureSession):NativeDetachPacket {
  const row=record(value);
  if(row.actorId!==session.actorId || row.sessionId!==session.sessionId || typeof row.transactionId!=='string' || !opaque.test(row.transactionId) || !['vk','yandex'].includes(String(row.provider)) || typeof row.proof!=='string' || !opaque.test(row.proof) || typeof row.key!=='string' || !opaque.test(row.key) || !timestamp(row.expiresAt)) throw new NativeAuthError('storage');
  return {actorId:session.actorId,sessionId:session.sessionId,transactionId:row.transactionId,provider:row.provider as 'vk'|'yandex',proof:row.proof,expiresAt:row.expiresAt,key:row.key};
}
export function parseDetachReceipt(value:unknown,packet:NativeDetachPacket):NativeDetachReceipt {
  const row=record(value);
  if(row.transactionId!==packet.transactionId || row.provider!==packet.provider || row.operation!=='oauth_detach' || row.status!=='detached' || !timestamp(row.detachedAt)) throw new NativeAuthError('invalid');
  return {transactionId:packet.transactionId,provider:packet.provider,operation:'oauth_detach',status:'detached',detachedAt:row.detachedAt};
}

/** Only this frozen packet may be retained, inside the existing SecureStore owner, for UNKNOWN. */
export type NativeAttachPacket = {
  actorId:string;sessionId:string;transactionId:string;provider:'vk'|'yandex';proof:string;expiresAt:string;key:string;
};
export function parseAttachProof(value:unknown,now:number,transactionId:string,provider:'vk'|'yandex'):NativeAttachProof {
  const row=record(value);
  if(row.transactionId!==transactionId || row.provider!==provider || row.operation!=='oauth_attach' || typeof row.proof!=='string' || !opaque.test(row.proof) || !timestamp(row.expiresAt) || Date.parse(row.expiresAt)<=now || Date.parse(row.expiresAt)>now+600_000) throw new NativeAuthError('invalid');
  return {transactionId,provider,operation:'oauth_attach',proof:row.proof,expiresAt:row.expiresAt};
}
export function parseNativeAttachPacket(value:unknown,session:SecureSession):NativeAttachPacket {
  const row=record(value);
  if(row.actorId!==session.actorId || row.sessionId!==session.sessionId || typeof row.transactionId!=='string' || !opaque.test(row.transactionId) || !['vk','yandex'].includes(String(row.provider)) || typeof row.proof!=='string' || !opaque.test(row.proof) || typeof row.key!=='string' || !opaque.test(row.key) || !timestamp(row.expiresAt)) throw new NativeAuthError('storage');
  return {actorId:session.actorId,sessionId:session.sessionId,transactionId:row.transactionId,provider:row.provider as 'vk'|'yandex',proof:row.proof,expiresAt:row.expiresAt,key:row.key};
}
export function parseAttachReceipt(value:unknown,packet:NativeAttachPacket):NativeAttachReceipt {
  const row=record(value);
  if(row.transactionId!==packet.transactionId || row.provider!==packet.provider || row.operation!=='oauth_attach' || row.status!=='linked' || !timestamp(row.linkedAt)) throw new NativeAuthError('invalid');
  return {transactionId:packet.transactionId,provider:packet.provider,operation:'oauth_attach',status:'linked',linkedAt:row.linkedAt};
}

export type NativeEmailCommand = {actorId:string;sessionId:string;key:string;operation:'issue'|'resend'|'verify';challengeId?:string;expectedGeneration?:number};
const emailChallengeId = (value:unknown):value is string => typeof value==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const emailGeneration = (value:unknown):value is number => Number.isInteger(value) && Number(value)>0 && Number(value)<=2147483647;
export function parseNativeEmailCommand(value:unknown,session:SecureSession):NativeEmailCommand {
  const row=record(value),keys=['actorId','sessionId','key','operation','challengeId','expectedGeneration'];
  if(Object.keys(row).some(key=>!keys.includes(key)) || row.actorId!==session.actorId || row.sessionId!==session.sessionId || typeof row.key!=='string' || !opaque.test(row.key) || !['issue','resend','verify'].includes(String(row.operation))
    || (row.operation==='issue' ? row.challengeId!==undefined || row.expectedGeneration!==undefined : !emailChallengeId(row.challengeId) || !emailGeneration(row.expectedGeneration))) throw new NativeAuthError('storage');
  return {actorId:session.actorId,sessionId:session.sessionId,key:row.key,operation:row.operation as NativeEmailCommand['operation'],...(row.operation==='issue'?{}:{challengeId:row.challengeId as string,expectedGeneration:row.expectedGeneration as number})};
}
export function parseNativeEmailChallenge(value:unknown,command?:NativeEmailCommand):NativeEmailChallenge {
  const row=record(value);
  if(row.operation!=='email_link' || !emailChallengeId(row.challengeId) || !emailGeneration(row.generation) || !timestamp(row.expiresAt) || !timestamp(row.resendAvailableAt) || !['queued','sent','delivery_failed','consumed','expired'].includes(String(row.deliveryState))
    || (command?.challengeId!==undefined && row.challengeId!==command.challengeId) || (command?.operation==='resend' && row.generation!==command.expectedGeneration!+1)) throw new NativeAuthError('invalid');
  return {operation:'email_link',challengeId:row.challengeId,generation:row.generation,expiresAt:row.expiresAt,resendAvailableAt:row.resendAvailableAt,deliveryState:row.deliveryState as NativeEmailChallenge['deliveryState']};
}
export function parseNativeEmailReceipt(value:unknown,command:NativeEmailCommand):NativeEmailReceipt {
  const row=record(value);
  if(command.operation!=='verify' || row.operation!=='email_link' || row.status!=='linked' || row.challengeId!==command.challengeId || row.generation!==command.expectedGeneration) throw new NativeAuthError('invalid');
  return {operation:'email_link',status:'linked',challengeId:command.challengeId!,generation:command.expectedGeneration!};
}

/** Closed safe metadata only; unknown fields/raw problem content are never retained. */
export function parseNativeEmailTerminalReceipt(value:unknown,code:string,status:number,command?:NativeEmailCommand):NativeEmailTerminalReceipt|undefined {
  const statuses:Record<string,number>={EMAIL_CODE_INVALID_OR_EXPIRED:422,EMAIL_RATE_LIMITED:429,EMAIL_ALREADY_LINKED:409,EMAIL_METHOD_ALREADY_LINKED:409};
  if(statuses[code]!==status || !value || typeof value!=='object' || Array.isArray(value))return;
  const row=value as Record<string,unknown>,keys=['operation','command','outcome','actorId','sessionId','key','challengeId','generation','recovery'];
  if(Object.keys(row).length!==keys.length || Object.keys(row).some(key=>!keys.includes(key)) || row.operation!=='email_link' || row.command!=='verify' || row.outcome!=='refused'
    || typeof row.actorId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.actorId) || typeof row.sessionId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.sessionId)
    || typeof row.key!=='string' || !/^[A-Za-z0-9_-]{16,128}$/.test(row.key) || !emailChallengeId(row.challengeId) || !emailGeneration(row.generation)
    || !['code','restart'].includes(String(row.recovery)) || (row.recovery==='code' && code!=='EMAIL_CODE_INVALID_OR_EXPIRED'))return;
  if(command && (command.operation!=='verify' || row.actorId!==command.actorId || row.sessionId!==command.sessionId || row.key!==command.key || row.challengeId!==command.challengeId || row.generation!==command.expectedGeneration))return;
  return {operation:'email_link',command:'verify',outcome:'refused',actorId:row.actorId,sessionId:row.sessionId,key:row.key,challengeId:row.challengeId,generation:row.generation,recovery:row.recovery as 'code'|'restart'};
}
export class NativeEmailTerminalError extends NativeReauthError {
  readonly status:number;readonly receipt:NativeEmailTerminalReceipt;
  constructor(code:string,status:number,receipt:NativeEmailTerminalReceipt) {super('refused',code);this.name='NativeEmailTerminalError';this.status=status;this.receipt=receipt;}
}

/** Durable REMOVE contains only the exact owner/key/credential metadata, never mailbox or OTP. */
export type NativeEmailUnlinkCommand = {actorId:string;sessionId:string;key:string;expectedMethodId:string};
export function parseNativeEmailUnlinkCommand(value:unknown,session:SecureSession):NativeEmailUnlinkCommand {
  const row=record(value),keys=['actorId','sessionId','key','expectedMethodId'];
  if(Object.keys(row).length!==4 || Object.keys(row).some(key=>!keys.includes(key)) || row.actorId!==session.actorId || row.sessionId!==session.sessionId || typeof row.key!=='string' || !opaque.test(row.key) || !emailChallengeId(row.expectedMethodId))throw new NativeAuthError('storage');
  return {actorId:session.actorId,sessionId:session.sessionId,key:row.key,expectedMethodId:row.expectedMethodId};
}
export function parseNativeEmailUnlinkReceipt(value:unknown,command:NativeEmailUnlinkCommand):NativeEmailUnlinkReceipt {
  const row=record(value);
  if(row.operation!=='email_unlink' || row.status!=='unlinked' || row.expectedMethodId!==command.expectedMethodId)throw new NativeAuthError('invalid');
  return {operation:'email_unlink',status:'unlinked',expectedMethodId:command.expectedMethodId};
}
export function parseNativeEmailUnlinkTerminalReceipt(value:unknown,code:string,status:number,command?:NativeEmailUnlinkCommand):NativeEmailUnlinkTerminalReceipt|undefined {
  if(status!==409 || !['EMAIL_METHOD_CHANGED','LAST_AUTH_METHOD'].includes(code) || !value || typeof value!=='object' || Array.isArray(value))return;
  const row=value as Record<string,unknown>,keys=['operation','outcome','actorId','sessionId','key','expectedMethodId'];
  if(Object.keys(row).length!==keys.length || Object.keys(row).some(key=>!keys.includes(key)) || row.operation!=='email_unlink' || row.outcome!=='refused'
    || typeof row.actorId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.actorId) || typeof row.sessionId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.sessionId)
    || typeof row.key!=='string' || !/^[A-Za-z0-9_-]{16,128}$/.test(row.key) || !emailChallengeId(row.expectedMethodId))return;
  if(command && (row.actorId!==command.actorId || row.sessionId!==command.sessionId || row.key!==command.key || row.expectedMethodId!==command.expectedMethodId))return;
  return {operation:'email_unlink',outcome:'refused',actorId:row.actorId,sessionId:row.sessionId,key:row.key,expectedMethodId:row.expectedMethodId};
}
export class NativeEmailUnlinkTerminalError extends NativeReauthError {
  readonly status:number;readonly receipt:NativeEmailUnlinkTerminalReceipt;
  constructor(code:string,status:number,receipt:NativeEmailUnlinkTerminalReceipt){super('refused',code);this.name='NativeEmailUnlinkTerminalError';this.status=status;this.receipt=receipt;}
}

/** Closed original-session CHANGE metadata; mailbox and OTP never enter the durable envelope. */
export type NativeEmailChangeCommand={actorId:string;sessionId:string;key:string;phase:NativeEmailChangePhase;operation:'issue'|'resend'|'verify';expectedMethodId:string;challengeId?:string;expectedGeneration?:number;proofChallengeId?:string};
const changePhase=(v:unknown):v is NativeEmailChangePhase=>v==='email_change_current'||v==='email_change';
export function parseNativeEmailChangeCommand(value:unknown,session:SecureSession):NativeEmailChangeCommand{
 const row=record(value),keys=['actorId','sessionId','key','phase','operation','expectedMethodId',...(row.operation==='issue'?(row.phase==='email_change'?['proofChallengeId']:[]):['challengeId','expectedGeneration'])];
 if(Object.keys(row).length!==keys.length||Object.keys(row).some(k=>!keys.includes(k))||row.actorId!==session.actorId||row.sessionId!==session.sessionId||typeof row.key!=='string'||!opaque.test(row.key)||!changePhase(row.phase)||!['issue','resend','verify'].includes(String(row.operation))||!emailChallengeId(row.expectedMethodId)
  ||(row.operation==='issue'?(row.phase==='email_change'&&!emailChallengeId(row.proofChallengeId)):!emailChallengeId(row.challengeId)||!emailGeneration(row.expectedGeneration)))throw new NativeAuthError('storage');
 return {actorId:session.actorId,sessionId:session.sessionId,key:row.key,phase:row.phase,operation:row.operation as NativeEmailChangeCommand['operation'],expectedMethodId:row.expectedMethodId,...(row.operation==='issue'?(row.phase==='email_change'?{proofChallengeId:row.proofChallengeId as string}:{}):{challengeId:row.challengeId as string,expectedGeneration:row.expectedGeneration as number})};
}
export function parseNativeEmailChangeChallenge(value:unknown,command:Pick<NativeEmailChangeCommand,'phase'|'expectedMethodId'> & Partial<NativeEmailChangeCommand>):NativeEmailChangeChallenge{
 const row=record(value),keys=['operation','expectedMethodId','challengeId','generation','expiresAt','resendAvailableAt','deliveryState'];
 if(Object.keys(row).length!==keys.length||Object.keys(row).some(k=>!keys.includes(k))||row.operation!==command.phase||row.expectedMethodId!==command.expectedMethodId||!emailChallengeId(row.challengeId)||!emailGeneration(row.generation)||!timestamp(row.expiresAt)||!timestamp(row.resendAvailableAt)||!['queued','sent','delivery_failed','consumed','expired'].includes(String(row.deliveryState))
  ||(command.challengeId!==undefined&&row.challengeId!==command.challengeId)||(command.operation==='resend'&&row.generation!==command.expectedGeneration!+1))throw new NativeAuthError('invalid');
 return {operation:command.phase,expectedMethodId:command.expectedMethodId,challengeId:row.challengeId,generation:row.generation,expiresAt:row.expiresAt,resendAvailableAt:row.resendAvailableAt,deliveryState:row.deliveryState as NativeEmailChangeChallenge['deliveryState']};
}
export function parseNativeEmailChangeReceipt(value:unknown,command:NativeEmailChangeCommand):NativeEmailChangeReceipt{
 const row=record(value),current=command.phase==='email_change_current',keys=['operation','status','expectedMethodId','challengeId','generation',...(current?['proofChallengeId','proofExpiresAt']:[])];
 if(command.operation!=='verify'||Object.keys(row).length!==keys.length||Object.keys(row).some(k=>!keys.includes(k))||row.operation!==command.phase||row.status!==(current?'proved':'changed')||row.expectedMethodId!==command.expectedMethodId||row.challengeId!==command.challengeId||row.generation!==command.expectedGeneration||(current&&(row.proofChallengeId!==command.challengeId||!timestamp(row.proofExpiresAt))))throw new NativeAuthError('invalid');
 return current?{operation:'email_change_current',status:'proved',expectedMethodId:command.expectedMethodId,challengeId:command.challengeId!,generation:command.expectedGeneration!,proofChallengeId:command.challengeId!,proofExpiresAt:row.proofExpiresAt as string}:{operation:'email_change',status:'changed',expectedMethodId:command.expectedMethodId,challengeId:command.challengeId!,generation:command.expectedGeneration!};
}
export function parseNativeEmailChangeTerminalReceipt(value:unknown,code:string,status:number,command?:NativeEmailChangeCommand):NativeEmailChangeTerminalReceipt|undefined{
 const statuses:Record<string,number>={EMAIL_METHOD_CHANGED:409,EMAIL_CURRENT_PROOF_REQUIRED:403,EMAIL_UNCHANGED:422,EMAIL_CODE_INVALID_OR_EXPIRED:422,EMAIL_RATE_LIMITED:429,EMAIL_ALREADY_LINKED:409,RECENT_AUTH_REQUIRED:403};
 if(statuses[code]!==status||!value||typeof value!=='object'||Array.isArray(value))return;
 const row=value as Record<string,unknown>,keys=['operation','command','outcome','actorId','sessionId','key','expectedMethodId','recovery',...(row.command==='issue'?(row.operation==='email_change'?['proofChallengeId']:[]):['challengeId','generation'])];
 if(Object.keys(row).length!==keys.length||Object.keys(row).some(k=>!keys.includes(k))||!changePhase(row.operation)||!['issue','resend','verify'].includes(String(row.command))||row.outcome!=='refused'||typeof row.actorId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(row.actorId)||typeof row.sessionId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(row.sessionId)||typeof row.key!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(row.key)||!emailChallengeId(row.expectedMethodId)
  ||(row.command==='issue'?(row.operation==='email_change'&&!emailChallengeId(row.proofChallengeId)):!emailChallengeId(row.challengeId)||!emailGeneration(row.generation))||!['code','restart'].includes(String(row.recovery))||(row.recovery==='code'&&(row.command!=='verify'||code!=='EMAIL_CODE_INVALID_OR_EXPIRED')))return;
 if(command&&(row.operation!==command.phase||row.command!==command.operation||row.actorId!==command.actorId||row.sessionId!==command.sessionId||row.key!==command.key||row.expectedMethodId!==command.expectedMethodId||row.challengeId!==command.challengeId||row.generation!==command.expectedGeneration||row.proofChallengeId!==command.proofChallengeId))return;
 return {operation:row.operation,command:row.command as NativeEmailChangeCommand['operation'],outcome:'refused',actorId:row.actorId,sessionId:row.sessionId,key:row.key,expectedMethodId:row.expectedMethodId,recovery:row.recovery as 'code'|'restart',...(row.command==='issue'?(row.operation==='email_change'?{proofChallengeId:row.proofChallengeId as string}:{}):{challengeId:row.challengeId as string,generation:row.generation as number})};
}
export class NativeEmailChangeTerminalError extends NativeReauthError{
 readonly status:number;readonly receipt:NativeEmailChangeTerminalReceipt;
 constructor(code:string,status:number,receipt:NativeEmailChangeTerminalReceipt){super('refused',code);this.name='NativeEmailChangeTerminalError';this.status=status;this.receipt=receipt;}
}
