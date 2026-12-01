import type { Game, Participation } from '@gobadminton/contracts/game-types';
import type { GameInvitation } from './messages.ts';
import type { ManagedGame } from './participation.ts';
import type { OwnResult, Reminder } from './postgame.ts';
import { attendanceLabel, needsAttention } from './postgame.ts';
import type { Filter } from './postgame-coordinator.ts';
export type HubRow = { gameId: string; managed?: ManagedGame; parts: Participation[]; own: OwnResult[]; reminders: Reminder[]; invites: GameInvitation[] };

/** Human Russian source labels — web `attendanceSourceLabel` / native AttendancePanel parity. Never expose enums. */
export function attendanceSourceLabel(
  source: OwnResult['attendance']['assertion']['source'],
): string {
  if (source === 'self_attested') return 'Сами отметили';
  if (source === 'manager_explicit') return 'Отметил организатор';
  if (source === 'case_reviewer') return 'Решение по обращению';
  return 'Источник неизвестен';
}

/** Compact own-history attendance line — web OwnResultsHistoryCard parity (value/late/source/version). */
export function ownAttendanceHistoryLine(item: OwnResult): string {
  const source = item.attendance.assertion.source
    ? attendanceSourceLabel(item.attendance.assertion.source)
    : null;
  return `Ваша отметка: ${attendanceLabel(item.attendance.value)}`
    + (item.attendance.late ? ' · опоздание' : '')
    + (source ? ` · ${source}` : '')
    + ` · v${item.attendance.version}`;
}

/** Open dispute on this own row only — fresh projection; closed/withdrawn/absent → false. */
export function ownAttendanceDisputeOpen(item: OwnResult): boolean {
  return item.attendance.dispute?.status === 'open';
}

/**
 * Exact-game results params from an own attendance row.
 * Open dispute → section=clarification; otherwise ordinary results. Never carries contextId/disputeId/text.
 */
export function ownAttendanceResultsNavParams(
  item: OwnResult,
): { gameId: string; section?: 'clarification' } {
  if (ownAttendanceDisputeOpen(item)) {
    return { gameId: item.gameId, section: 'clarification' };
  }
  return { gameId: item.gameId };
}

/** Pending notice pill — existing needsAttention semantics (unacked external current notice). */
export function ownAttendancePendingNotice(item: OwnResult): boolean {
  return needsAttention(item);
}
/** Preserve every independent relation/context while deduplicating the game surface by real gameId. */
export function hubRows(managed: ManagedGame[], parts: Participation[], own: OwnResult[], reminders: Reminder[], invites: GameInvitation[] = []): HubRow[] {
  const map=new Map<string,HubRow>();
  const row=(id: string) => { let r=map.get(id); if(!r) {r={gameId:id,parts:[],own:[],reminders:[],invites:[]};map.set(id,r);} return r; };
  managed.forEach(g=>{row(g.id).managed=g;}); parts.forEach(p=>row(p.gameId).parts.push(p));
  own.forEach(p=>row(p.gameId).own.push(p)); reminders.forEach(p=>row(p.gameId).reminders.push(p));
  invites.forEach(i=>row(i.gameId).invites.push(i)); return [...map.values()];
}
/**
 * Native manage/participate keep reminder/own-result eligibility (broader than WEB chips).
 * Invites filter is invitations-only; `all` includes invite rows. Intentionally not silent WEB manage/participate narrowing.
 */
export function matchesFilter(row: HubRow, filter: Filter) {
  if (filter === 'all') return true;
  if (filter === 'manage') return !!row.managed || row.reminders.length > 0;
  if (filter === 'participate') return row.parts.length > 0 || row.own.length > 0;
  return row.invites.length > 0;
}
export function isPendingInvite(invite: GameInvitation, now = Date.now()): boolean {
  return invite.status === 'pending' && (!invite.expiresAt || Date.parse(invite.expiresAt) > now);
}
/** Cached `pending` whose expiresAt is already past local clock — still refreshable, not actionable. */
export function isInviteClockExpired(invite: GameInvitation, now = Date.now()): boolean {
  if (invite.status !== 'pending' || !invite.expiresAt) return false;
  const at = Date.parse(invite.expiresAt);
  return Number.isFinite(at) && at <= now;
}
/** Loaded pending only; caller appends `+` while the invitations cursor is not exhausted. */
export function pendingInviteCount(invites: readonly GameInvitation[], now = Date.now()): number {
  return invites.filter(invite => isPendingInvite(invite, now)).length;
}
export function hubBucket(row: HubRow, game: Game | undefined, now = Date.now()): 'upcoming' | 'draft' | 'past' | 'terminal' | 'unknown' {
  if(row.managed && game?.status === 'draft') return 'draft';
  const end=game?.endsAt ?? row.own.find(r=>r.endsAt)?.endsAt ?? row.reminders[0]?.endsAt;
  const ends=end ? Date.parse(end) : NaN;
  if(game?.status === 'completed' || Number.isFinite(ends) && ends <= now) return 'past';
  if(!Number.isFinite(ends)) return 'unknown';
  const active=!!row.managed || row.parts.some(p=>['pending','confirmed'].includes(p.status)) ||
    row.invites.some(invite => isPendingInvite(invite, now));
  return game?.status === 'cancelled' || !active ? 'terminal' : 'upcoming';
}

/** Attention belongs to the full supported, loaded union, independent of the relation filter. */
export function hubView(all: HubRow[], filter: Filter) {
  const rows=all.filter(row=>matchesFilter(row,filter));
  return { rows, attention:all.filter(row=>row.reminders.length > 0 || row.own.some(needsAttention)),
    empty:all.length === 0 ? 'loaded' as const : rows.length === 0 ? 'filter' as const : null };
}
function endTime(row: HubRow, game?: Game): number {
  const dates=[game?.endsAt,...row.own.map(r=>r.endsAt),...row.reminders.map(r=>r.endsAt)];
  for (const date of dates) { const n=date ? Date.parse(date) : NaN; if(Number.isFinite(n)) return n; }
  return NaN;
}
export function sortHubRows(rows: HubRow[], bucket: ReturnType<typeof hubBucket>, getGame: (row: HubRow)=>Game | undefined): HubRow[] {
  if(bucket !== 'upcoming' && bucket !== 'past') return rows;
  const time=(row:HubRow)=>{const game=getGame(row), start=game ? Date.parse(game.startsAt) : NaN; return bucket === 'upcoming' && Number.isFinite(start) ? start : endTime(row,game);};
  return [...rows].sort((a,b)=>{
    const left=time(a),right=time(b);
    if(!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
    if(!Number.isFinite(right)) return -1;
    return bucket === 'upcoming' ? left-right : right-left;
  });
}

/** Web OwnUpcomingGames / op-07 relation labels. */
export type OwnUpcomingRelation = 'Организует' | 'Участвует';
export type OwnUpcomingRow = { game: Game; relation: OwnUpcomingRelation };
export type OwnUpcomingGameRead = { status: 'loading' | 'ready' | 'error'; game?: Game; error?: unknown };
export type OwnUpcomingResolve =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; rows: OwnUpcomingRow[] };

/**
 * Accepted-web `dominantParticipation` for own-upcoming selection only.
 * cancelled_by_game → confirmed → pending → latest requestedAt; not the native detail sorter.
 */
export function ownUpcomingDominantParticipation(
  items: readonly Participation[],
  gameId: string,
): Participation | null {
  const mine = items.filter(item => item.gameId === gameId);
  if (mine.length === 0) return null;
  const cancelled = mine.find(item => item.status === 'cancelled_by_game');
  if (cancelled) return cancelled;
  const confirmed = mine.find(item => item.status === 'confirmed');
  if (confirmed) return confirmed;
  const pending = mine.find(item => item.status === 'pending');
  if (pending) return pending;
  return [...mine].sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0] ?? null;
}

/** Participation-only game IDs that need `loadGame` after both paginated collections are ready. */
export function ownUpcomingParticipationGameIds(
  managed: readonly ManagedGame[],
  parts: readonly Participation[],
): string[] {
  const managedIds = new Set(managed.map(game => game.id));
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (seen.has(part.gameId) || managedIds.has(part.gameId)) continue;
    seen.add(part.gameId);
    if (ownUpcomingDominantParticipation(parts, part.gameId)?.status === 'confirmed') ids.push(part.gameId);
  }
  return ids;
}

/** Safe miss = HTTP 404 only (web OwnUpcomingGames omit). Other unavailable/network/invalid stay errors. */
export function isOwnUpcomingSafeGameMiss(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'status' in error
    && (error as { status?: unknown }).status === 404;
}

/**
 * Nearest two published future games after complete own+managed pages and required participation reads.
 * Managed precedence; confirmed participation only when not already managed; no partial-list empty.
 */
export function resolveOwnUpcomingGames(
  managed: readonly ManagedGame[],
  parts: readonly Participation[],
  games: Readonly<Record<string, OwnUpcomingGameRead | undefined>>,
  now = Date.now(),
): OwnUpcomingResolve {
  const needIds = ownUpcomingParticipationGameIds(managed, parts);
  const partGames: Game[] = [];
  for (const id of needIds) {
    const read = games[id];
    if (!read || read.status === 'loading') return { kind: 'loading' };
    if (read.status === 'error') {
      if (isOwnUpcomingSafeGameMiss(read.error)) continue;
      return { kind: 'error' };
    }
    if (read.game) partGames.push(read.game);
  }
  const rows = [
    ...managed.map(game => ({ game, relation: 'Организует' as const })),
    ...partGames.map(game => ({ game, relation: 'Участвует' as const })),
  ]
    .filter(row => row.game.status === 'published' && Date.parse(row.game.startsAt) > now)
    .sort((a, b) => Date.parse(a.game.startsAt) - Date.parse(b.game.startsAt))
    .slice(0, 2);
  return { kind: 'ready', rows };
}

/** Web `formatGameWhen` — date/time in the game timezone (zone used for formatting, not a raw enum). */
export function formatOwnUpcomingWhen(
  game: Pick<Game, 'startsAt' | 'endsAt' | 'timezone'>,
  locale = 'ru-RU',
): string {
  const start = new Date(game.startsAt);
  const end = new Date(game.endsAt);
  const date = start.toLocaleDateString(locale, {
    timeZone: game.timezone, weekday: 'short', day: 'numeric', month: 'short',
  });
  const startTime = start.toLocaleTimeString(locale, {
    timeZone: game.timezone, hour: '2-digit', minute: '2-digit',
  });
  const endTime = end.toLocaleTimeString(locale, {
    timeZone: game.timezone, hour: '2-digit', minute: '2-digit',
  });
  return `${date} · ${startTime}–${endTime}`;
}

/** Which required participation game reads to issue for a given readiness intent. */
export type OwnUpcomingGameLoadMode = 'missing' | 'retryFailed' | 'refreshAll';

/**
 * missing — first paint only (no entry yet).
 * retryFailed — explicit Повторить: re-read non-404 errors once; keep safe 404 omit.
 * refreshAll — focus return / identity: re-resolve current status/time for every required id.
 */
export function ownUpcomingGameIdsToLoad(
  managed: readonly ManagedGame[],
  parts: readonly Participation[],
  games: Readonly<Record<string, OwnUpcomingGameRead | undefined>>,
  mode: OwnUpcomingGameLoadMode,
): string[] {
  const ids = ownUpcomingParticipationGameIds(managed, parts);
  if (mode === 'refreshAll') return ids;
  return ids.filter(id => {
    const read = games[id];
    if (!read) return true;
    if (mode === 'missing') return false;
    return read.status === 'error' && !isOwnUpcomingSafeGameMiss(read.error);
  });
}

/** Minimal ParticipationCoordinator surface used by own-upcoming refresh/retry. */
export type OwnUpcomingParticipationPort = {
  getSnapshot: () => {
    actor: { actorId: string; sessionId: string; generation: number } | null;
    own: { status: string; items: readonly Participation[] };
    managed: { status: string; items: readonly ManagedGame[] };
    games: Readonly<Record<string, OwnUpcomingGameRead | undefined>>;
  };
  loadOwn: () => Promise<void>;
  loadManaged: () => Promise<void>;
  loadGame: (id: string) => Promise<void>;
};

/**
 * Await complete current-actor own+managed pages, then load required games once per mode.
 * stillValid stops late apply after blur / actor·session loss / superseded refresh.
 */
export async function runOwnUpcomingRefresh(
  participation: OwnUpcomingParticipationPort,
  opts: { gameMode: OwnUpcomingGameLoadMode; stillValid: () => boolean },
): Promise<'ok' | 'aborted' | 'list-error'> {
  await Promise.all([participation.loadOwn(), participation.loadManaged()]);
  if (!opts.stillValid()) return 'aborted';
  const live = participation.getSnapshot();
  if (live.own.status === 'error' || live.managed.status === 'error') return 'list-error';
  if (live.own.status !== 'ready' || live.managed.status !== 'ready') return 'aborted';
  const ids = ownUpcomingGameIdsToLoad(live.managed.items, live.own.items, live.games, opts.gameMode);
  await Promise.all(ids.map(id => participation.loadGame(id)));
  return opts.stillValid() ? 'ok' : 'aborted';
}

/**
 * Focus/actor action fence for own-upcoming callbacks.
 * Capture `currentLease()` at callback creation/render; validate the same value at invocation.
 */
export class OwnUpcomingActionFence {
  private lease = 0;
  private focused = false;

  currentLease(): number {
    return this.lease;
  }

  isFocused(): boolean {
    return this.focused;
  }

  activateFocus(): number {
    this.focused = true;
    this.lease += 1;
    return this.lease;
  }

  deactivateFocus(): number {
    this.focused = false;
    this.lease += 1;
    return this.lease;
  }

  /** Auth / actor / session / generation change — retire deferred presses. */
  retireIdentity(): number {
    this.lease += 1;
    return this.lease;
  }

  allow(
    capturedLease: number,
    auth: { status: string; me: { id: string; session: { id: string } } | null | undefined },
    actor: { actorId: string; sessionId: string } | null | undefined,
  ): boolean {
    if (!this.focused || this.lease !== capturedLease) return false;
    if (auth.status !== 'authenticated' || !auth.me) return false;
    return !!actor
      && actor.actorId === auth.me.id
      && actor.sessionId === auth.me.session.id;
  }
}
