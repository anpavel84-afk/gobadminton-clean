import type { FriendshipView, SocialCapabilities } from '@gobadminton/contracts/friendship-types';
import type { Actor } from './participation.ts';

/** Wire types from accepted FR-3A OpenAPI — not guessed. */
export type GameRecommendationGame = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
};

export type GameRecommendationPeer = {
  publicPlayerId: string;
  displayName: string;
};

export type GameRecommendation = {
  id: string;
  version: number;
  state: 'active' | 'withdrawn';
  createdAt: string;
  expiresAt: string;
  game: GameRecommendationGame;
  peer: GameRecommendationPeer;
};

export type GameRecommendationList = {
  items: GameRecommendation[];
  nextCursor: string | null;
  asOf: string;
};

export type GameRecommendationReceipt = {
  id: string;
  version: number;
  outcome: 'sent';
};

export type GameRecommendationDecisionReceipt = {
  id: string;
  version: number;
  outcome: 'hidden' | 'withdrawn';
};

export type GameRecommendationDecisionAction = 'hide' | 'withdraw';

export type RecommendableFriend = {
  friendshipId: string;
  publicPlayerId: string;
  displayName: string;
};

export class GameRecommendationError extends Error {
  readonly kind: 'invalid' | 'network' | 'refused' | 'authority';
  readonly status: number;
  readonly code: string;
  constructor(kind: GameRecommendationError['kind'], status = 0, code = '') {
    super(kind); this.kind = kind; this.status = status; this.code = code;
  }
}

/**
 * Honest UNKNOWN hold — never same-key resend. A read-only sent-list refresh is
 * informational only and does not prove whether the original send committed.
 */
export const RECOMMENDATION_UNKNOWN_NOTICE =
  'Результат отправки совета неизвестен. Текущий список советов информативный и не доказывает, совершилась ли исходная отправка.';

/**
 * After explicit local unlock of UNKNOWN — outcome still unknown;
 * never claims noncommit. Survives reload until explicit acknowledgement.
 */
export const RECOMMENDATION_RETIREMENT_WARNING =
  'Локальная блокировка снята. Исход прежней отправки по-прежнему неизвестен. Перед новым советом проверьте свой список советов.';

const invalid = (): never => { throw new GameRecommendationError('invalid'); };
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid();

export const validUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(v)?.[0] === v;

function parseGame(value: unknown): GameRecommendationGame {
  const g = record(value);
  if (!validUuid(g.id) || typeof g.title !== 'string' || !g.title
    || typeof g.startsAt !== 'string' || !g.startsAt
    || typeof g.endsAt !== 'string' || !g.endsAt
    || typeof g.timezone !== 'string' || !g.timezone) return invalid();
  return {
    id: g.id, title: g.title, startsAt: g.startsAt, endsAt: g.endsAt, timezone: g.timezone,
  };
}

function parsePeer(value: unknown): GameRecommendationPeer {
  const p = record(value);
  if (typeof p.publicPlayerId !== 'string' || !p.publicPlayerId
    || typeof p.displayName !== 'string' || !p.displayName || p.displayName.length > 80) return invalid();
  return { publicPlayerId: p.publicPlayerId, displayName: p.displayName };
}

export function parseGameRecommendation(value: unknown): GameRecommendation {
  const r = record(value);
  if (!validUuid(r.id) || typeof r.version !== 'number' || !Number.isInteger(r.version) || r.version < 1
    || (r.state !== 'active' && r.state !== 'withdrawn')
    || typeof r.createdAt !== 'string' || !r.createdAt
    || typeof r.expiresAt !== 'string' || !r.expiresAt) return invalid();
  return {
    id: r.id, version: r.version, state: r.state, createdAt: r.createdAt, expiresAt: r.expiresAt,
    game: parseGame(r.game), peer: parsePeer(r.peer),
  };
}

export function parseGameRecommendationList(value: unknown): GameRecommendationList {
  const r = record(value);
  if (!Array.isArray(r.items) || !(r.nextCursor === null || typeof r.nextCursor === 'string')
    || typeof r.asOf !== 'string' || !r.asOf) return invalid();
  if (typeof r.nextCursor === 'string' && r.nextCursor.length > 2048) return invalid();
  return {
    items: (r.items as unknown[]).map(parseGameRecommendation),
    nextCursor: r.nextCursor as string | null,
    asOf: r.asOf,
  };
}

export function parseGameRecommendationReceipt(value: unknown): GameRecommendationReceipt {
  const r = record(value);
  if (!validUuid(r.id) || typeof r.version !== 'number' || !Number.isInteger(r.version) || r.version < 1
    || r.outcome !== 'sent') return invalid();
  // Sent list items never expose friendshipId / idempotency key / recipient_hidden.
  if ('friendshipId' in r || 'idempotencyKey' in r || 'recipient_hidden' in r) return invalid();
  return { id: r.id, version: r.version, outcome: 'sent' };
}

/** Terminal hide/withdraw receipt — exact outcome for the admitted action only. */
export function parseGameRecommendationDecisionReceipt(
  value: unknown,
  action: GameRecommendationDecisionAction,
): GameRecommendationDecisionReceipt {
  const expected = action === 'hide' ? 'hidden' : 'withdrawn';
  const r = record(value);
  if (!validUuid(r.id) || typeof r.version !== 'number' || !Number.isInteger(r.version) || r.version < 1
    || r.outcome !== expected) return invalid();
  if ('friendshipId' in r || 'idempotencyKey' in r || 'recipient_hidden' in r) return invalid();
  return { id: r.id, version: r.version, outcome: expected };
}

/** Product UI follows server gameRecommendations only. Do not override. */
export function recommendationsUiEnabled(capabilities: SocialCapabilities | null | undefined): boolean {
  return Boolean(capabilities?.gameRecommendations);
}

/**
 * Detail eligibility aligned with recommendationSummary: published public upcoming.
 * Full / deadline-closed games remain recommendable; cancelled/past/private are not.
 */
export function isRecommendableGame(
  game: Pick<{ status: string; visibility: string; startsAt: string }, 'status' | 'visibility' | 'startsAt'>,
  now = Date.now(),
): boolean {
  if (game.status !== 'published' || game.visibility !== 'public') return false;
  const starts = Date.parse(game.startsAt);
  return Number.isFinite(starts) && starts > now;
}

/**
 * Focus lease for the recommendation surface. Bind when the game is eligible, when
 * this game owns an in-flight packet (sending or UNKNOWN), or when an actor-owned
 * post-unlock warning still needs acknowledgement. Does not relax send eligibility
 * and must not depend on command object identity (unlock→warning keeps the lease).
 */
export function shouldBindRecommendationSurface(
  gameId: string,
  eligible: boolean,
  snap: {
    command: { status: 'sending' | 'unknown'; packet: { gameId: string } } | null;
    outstandingWarning: string | null;
  },
): boolean {
  if (eligible) return true;
  const command = snap.command;
  if (
    command
    && command.packet.gameId === gameId
    && (command.status === 'sending' || command.status === 'unknown')
  ) {
    return true;
  }
  return Boolean(snap.outstandingWarning);
}

/**
 * UNKNOWN recovery lists every sent fact loaded by explicit refresh / next-page.
 * Never silently truncate later-page rows behind a fixed first-page window.
 */
export function recommendationSentFactsForDisplay<T>(loaded: readonly T[]): readonly T[] {
  return loaded;
}

/** Accepted friends with a server friendship id and visible peer only. */
export function recommendableFriends(items: FriendshipView[]): RecommendableFriend[] {
  const out: RecommendableFriend[] = [];
  for (const view of items) {
    if (view.relationship !== 'friends' || !view.friendshipId || !view.peer) continue;
    out.push({
      friendshipId: view.friendshipId,
      publicPlayerId: view.peer.publicPlayerId,
      displayName: view.peer.displayName,
    });
  }
  return out;
}

export function sendGameRecommendationPath(gameId: string): string {
  if (!validUuid(gameId)) return invalid();
  return `/games/${encodeURIComponent(gameId)}/recommendations`;
}

export function hideGameRecommendationPath(id: string): string {
  if (!validUuid(id)) return invalid();
  return `/me/game-recommendations/${encodeURIComponent(id)}/hide`;
}

export function withdrawGameRecommendationPath(id: string): string {
  if (!validUuid(id)) return invalid();
  return `/me/game-recommendations/${encodeURIComponent(id)}/withdraw`;
}

export function recommendationDecisionPath(
  id: string,
  action: GameRecommendationDecisionAction,
): string {
  return action === 'hide' ? hideGameRecommendationPath(id) : withdrawGameRecommendationPath(id);
}

export function listGameRecommendationsPath(
  view: 'sent' | 'received',
  cursor: string | null = null,
  limit = 20,
): string {
  if (view !== 'sent' && view !== 'received') return invalid();
  const bounded = Math.min(20, Math.max(1, limit));
  const query = new URLSearchParams({ view, limit: String(bounded) });
  if (cursor) {
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048) return invalid();
    query.set('cursor', cursor);
  }
  return `/me/game-recommendations?${query}`;
}

export function formatRecommendationWhen(game: GameRecommendationGame, locale = 'ru-RU'): string {
  const start = new Date(game.startsAt);
  return new Intl.DateTimeFormat(locale, {
    timeZone: game.timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(start);
}

export type GameRecommendationPacket = Readonly<{
  actor: Readonly<Actor>;
  gameId: string;
  friendshipId: string;
  key: string;
  path: string;
  body: Readonly<{ friendshipId: string }>;
  viewLease: number;
}>;

export type GameRecommendationDecisionPacket = Readonly<{
  actor: Readonly<Actor>;
  recommendationId: string;
  action: GameRecommendationDecisionAction;
  expectedVersion: number;
  key: string;
  path: string;
  body: Readonly<{ expectedVersion: number }>;
  viewLease: number;
}>;

/** Native closed path/body allowlist. Never serialize actor or extra caller fields. */
export function recommendationWire(packet: GameRecommendationPacket) {
  if (typeof packet.key !== 'string' || /^[A-Za-z0-9_-]{8,128}$/.exec(packet.key)?.[0] !== packet.key) {
    return invalid();
  }
  if (!validUuid(packet.gameId) || !validUuid(packet.friendshipId)) return invalid();
  if (packet.path !== sendGameRecommendationPath(packet.gameId)) return invalid();
  if (packet.body.friendshipId !== packet.friendshipId || Object.keys(packet.body).length !== 1) {
    return invalid();
  }
  return { path: packet.path, body: { friendshipId: packet.friendshipId } };
}

/** Native closed hide/withdraw path/body — exact expectedVersion number only. */
export function recommendationDecisionWire(packet: GameRecommendationDecisionPacket) {
  if (typeof packet.key !== 'string' || /^[A-Za-z0-9_-]{8,128}$/.exec(packet.key)?.[0] !== packet.key) {
    return invalid();
  }
  if (!validUuid(packet.recommendationId)) return invalid();
  if (packet.action !== 'hide' && packet.action !== 'withdraw') return invalid();
  if (typeof packet.expectedVersion !== 'number' || !Number.isInteger(packet.expectedVersion)
    || packet.expectedVersion < 1 || packet.expectedVersion > 2147483647) return invalid();
  if (packet.path !== recommendationDecisionPath(packet.recommendationId, packet.action)) return invalid();
  if (packet.body.expectedVersion !== packet.expectedVersion || Object.keys(packet.body).length !== 1) {
    return invalid();
  }
  return { path: packet.path, body: { expectedVersion: packet.expectedVersion } };
}

/**
 * Attach received advice beside already-shown games; remainder stays in the compact list.
 * Pure partition — does not invent rows or leak existence beyond loaded items.
 */
export function partitionReceivedRecommendations(
  items: readonly GameRecommendation[],
  gameIds: ReadonlySet<string>,
): { attached: Map<string, GameRecommendation[]>; secondary: GameRecommendation[] } {
  const attached = new Map<string, GameRecommendation[]>();
  const secondary: GameRecommendation[] = [];
  for (const item of items) {
    if (gameIds.has(item.game.id)) {
      const group = attached.get(item.game.id) ?? [];
      group.push(item);
      attached.set(item.game.id, group);
    } else {
      secondary.push(item);
    }
  }
  return { attached, secondary };
}
