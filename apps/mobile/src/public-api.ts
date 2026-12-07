import { parseNativeConfig } from './remote-config.ts';
import { CommunityError, commentsPath, id as communityId, isCommunityPhotoPage } from './venue-community.ts';
import type { Query as CommunityQuery } from './venue-community.ts';
import { gameCommentsPath } from './game-comments.ts';
import type { GameCommentQuery } from './game-comments.ts';
import type { Venue } from './game-management.ts';
import { parsePlayer, parsePlayerPage, playerQuery } from './players.ts';
import type { PlayerFilters } from './players.ts';
import type { Game } from '@gobadminton/contracts/game-types';
import { futureDiscoveryBounds } from './presentation.ts';
import { futureItems } from './upcoming.ts';
import { isVenueId, parseVenue, parseMapVenue, venueScheduleQuery } from './venues.ts';
import type { PublicVenue } from './venues.ts';
import { parseVenueReviewsSummary } from './venue-reviews.ts';
import {
  gameRoleReputationPath,
  parseRoleReputationSummary,
  playerRoleReputationPath,
  roleReputationPath,
} from './role-reputation.ts';
import type { RoleKind, RoleReputationSummary } from './role-reputation.ts';

// Type-only subpath: contracts' root index uses node:fs and must never enter Metro.
export type PublicGame = Pick<Game, 'id' | 'title' | 'status' | 'visibility' | 'venue' |
  'organizer' | 'startsAt' | 'endsAt' | 'timezone' | 'applicationDeadlineAt' |
  'capacity' | 'confirmedCount' | 'externalReservedCount' | 'availablePlaces' |
  'cover' | 'formatKey' | 'levelRule' | 'settlement' | 'activityKind' | 'trainer' | 'trainingDescription'>;
export type City = { id: string; nameRu: string; nameEn: string; countryCode: string; defaultTimezone: string };
export type GameFilters = { day?: string; timezone?: string; activityKind?: 'all' | 'regular' | 'trainer_led'; trainerRoleHandle?: string };
const TRAINER_ROLE_HANDLE = /^[0-9a-f]{32}$/i;
export function gamesResourceKey(cityId: string | null, filters: GameFilters = {}): string {
  return JSON.stringify(['games', cityId, filters.day ?? '', filters.activityKind ?? 'all', filters.timezone ?? '', filters.trainerRoleHandle ?? '']);
}
export type GamePage = { items: PublicGame[]; nextCursor: string | null };
export const API_ORIGIN = 'https://dev.gobadminton.ru';
export type FailureKind = 'network' | 'unavailable' | 'server' | 'invalid';
export class PublicApiError extends Error {
  readonly kind: FailureKind;
  readonly status?: number;
  constructor(kind: FailureKind, status?: number) {
    super(kind);
    this.name = 'PublicApiError';
    this.kind = kind;
    this.status = status;
  }
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PublicApiError('invalid');
  return value as Record<string, unknown>;
}
function text(value: unknown): value is string { return typeof value === 'string'; }
function strings(row: Record<string, unknown>, keys: string[]) { return keys.every(key => text(row[key])); }
function date(value: unknown) { return text(value) && Number.isFinite(Date.parse(value)); }
function zone(value: unknown) {
  try { if (!text(value)) return false; new Intl.DateTimeFormat('ru', { timeZone: value }); return true; }
  catch { return false; }
}
function game(value: unknown): PublicGame {
  const row = object(value), venue = object(row.venue), organizer = object(row.organizer);
  const rule = object(row.levelRule), settlement = object(row.settlement);
  const counts = ['capacity', 'confirmedCount', 'externalReservedCount', 'availablePlaces'];
  if (!strings(row, ['id', 'title', 'formatKey']) || !row.id ||
      !['published', 'cancelled', 'completed'].includes(String(row.status)) || row.visibility !== 'public' ||
      !strings(venue, ['id', 'name', 'cityId', 'address', 'timezone']) ||
      !strings(organizer, ['displayName', 'publicContact']) ||
      !['startsAt', 'endsAt', 'applicationDeadlineAt'].every(key => date(row[key])) || !zone(row.timezone) ||
      !counts.every(key => Number.isInteger(row[key]) && Number(row[key]) >= 0) ||
      !text(rule.scaleId) || !Number.isInteger(rule.scaleVersion) ||
      !Array.isArray(rule.allowedLevelIds) || !rule.allowedLevelIds.every(text) ||
      !text(settlement.terms) || settlement.mode !== 'external' ||
      !['regular', 'trainer_led'].includes(String(row.activityKind)) ||
      !(row.trainingDescription === null || text(row.trainingDescription))) throw new PublicApiError('invalid');
  if (settlement.purpose === 'trainer_fee') {
    if (settlement.priceStatus === 'fixed') {
      if (!text(settlement.priceMinor) || !/^\d+$/.test(settlement.priceMinor) || !text(settlement.currency) ||
          settlement.priceUnit !== 'per_player_per_session') throw new PublicApiError('invalid');
    } else if (settlement.priceStatus !== 'by_agreement') throw new PublicApiError('invalid');
  } else if (settlement.purpose !== 'no_trainer_fee') throw new PublicApiError('invalid');
  if (row.trainer !== null && !strings(object(row.trainer), ['profileId', 'displayName', 'declarationSource'])) {
    throw new PublicApiError('invalid');
  }
  return row as unknown as PublicGame;
}
export function parseCities(value: unknown): City[] {
  const { items } = object(value);
  if (!Array.isArray(items)) throw new PublicApiError('invalid');
  return items.map(item => {
    const row = object(item);
    if (!strings(row, ['id', 'nameRu', 'nameEn', 'countryCode', 'defaultTimezone']) || !row.id || !zone(row.defaultTimezone)) throw new PublicApiError('invalid');
    return row as City;
  });
}
export function parsePage(value: unknown): GamePage {
  const row = object(value);
  if (!Array.isArray(row.items) || !(row.nextCursor === null || text(row.nextCursor))) throw new PublicApiError('invalid');
  return { items: row.items.map(game), nextCursor: row.nextCursor as string | null };
}
export type PublicApi = ReturnType<typeof createPublicApi>;
export function createPublicApi(fetcher: typeof fetch = fetch, now: () => number = Date.now) {
  // No arbitrary URL, method, headers, body, cookies or account configuration is accepted.
  async function get(path: string, signal?: AbortSignal, noStore = false): Promise<unknown> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, 15000);
    try {
      const response = await fetcher(`${API_ORIGIN}/v1${path}`, {
        method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit',
        redirect: 'error', signal: controller.signal, ...(noStore ? {cache:'no-store' as const} : {}),
      });
      if (response.status === 404 || response.status === 410 || response.status === 204) throw new PublicApiError('unavailable', response.status);
      if (!response.ok) throw new PublicApiError('server', response.status);
      const value: unknown = await response.json();
      if (value === null) throw new PublicApiError('unavailable', response.status);
      return value;
    } catch (error) {
      if (error instanceof PublicApiError) throw error;
      throw new PublicApiError(error instanceof SyntaxError ? 'invalid' : 'network');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  }
  return {
    communitySummary: (venueId: string, signal?: AbortSignal) =>
      get(`/venue-community-summaries?venueIds=${communityId(venueId)}`, signal),
    communityDetail: (commentId: string, signal?: AbortSignal) => get(`/comments/${communityId(commentId)}`, signal, true),
    communityComments: (query: CommunityQuery) => get(commentsPath(query)).catch(error => {
      if (error instanceof PublicApiError && error.kind === 'unavailable') throw new CommunityError('private', error.status);
      throw error;
    }),
    gameComments: (query: GameCommentQuery) => get(gameCommentsPath(query)).catch(error => {
      if (error instanceof PublicApiError && error.kind === 'unavailable') throw new CommunityError('private', error.status);
      throw error;
    }),
    async venue(id: string, signal?: AbortSignal) {
      if (!isVenueId(id)) throw new PublicApiError('invalid');
      return parseVenue(await get(`/venues/${id}`, signal), id);
    },
    async venueGames(venue: PublicVenue, startsFrom: string, cursor?: string, signal?: AbortSignal, bindings = new Map<string, PublicVenue>()) {
      const page = parsePage(await get(`/games?${venueScheduleQuery(venue, startsFrom, cursor)}`, signal));
      if (page.items.length > 20 || page.nextCursor !== null && (!page.nextCursor || page.nextCursor.length > 4096)) throw new PublicApiError('invalid');
      for (const item of page.items) {
        const target = item.venue;
        if (!isVenueId(target.id) || target.cityId !== venue.cityId || target.timezone !== venue.timezone || item.timezone !== venue.timezone) throw new PublicApiError('invalid');
        if (target.id === venue.id) continue;
        // Older projections may retain an alias. Only a real public binding proves it.
        let bound = bindings.get(target.id);
        if (!bound) {
          bound = parseVenue(await get(`/venues/${target.id}`, signal), target.id);
          if (bound.id !== venue.id || bound.cityId !== venue.cityId || bound.timezone !== venue.timezone) throw new PublicApiError('invalid');
          bindings.set(target.id, bound);
        }
        if (bound.id !== venue.id || bound.cityId !== venue.cityId || bound.timezone !== venue.timezone) throw new PublicApiError('invalid');
      }
      return { ...page, items: futureItems(page.items, now()) };
    },
    async players(filters: PlayerFilters, cursor?: string, signal?: AbortSignal) {
      return parsePlayerPage(await get(`/players?${playerQuery(filters, cursor)}`, signal));
    },
    async player(id: string, signal?: AbortSignal) {
      return parsePlayer(await get(`/players/${encodeURIComponent(id)}`, signal));
    },
    async venues(cityId: string, cursor?: string) {
      if (!cityId.trim()) throw new PublicApiError('invalid');
      const r = object(await get(`/venues?cityId=${encodeURIComponent(cityId)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
      if (!Array.isArray(r.items) || !(r.nextCursor === null || text(r.nextCursor) && r.nextCursor.length > 0)) throw new PublicApiError('invalid');
      const items = r.items.map(value => {
        const v = object(value);
        if (!strings(v, ['id','name','address','cityId','timezone']) || !v.id || v.cityId !== cityId || !zone(v.timezone)) throw new PublicApiError('invalid');
        return { id: v.id, name: v.name, address: v.address, cityId: v.cityId, timezone: v.timezone } as Venue;
      });
      return { items, nextCursor: r.nextCursor as string | null };
    },
    async mapVenues(cityId: string, cursor?: string, signal?: AbortSignal) {
      if (!isVenueId(cityId) || cursor !== undefined && (!cursor || cursor.length > 4096)) throw new PublicApiError('invalid');
      const r = object(await get(`/venues?cityId=${encodeURIComponent(cityId)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,signal));
      if (!Array.isArray(r.items) || r.items.length > 100 || !(r.nextCursor === null || text(r.nextCursor) && r.nextCursor.length > 0 && r.nextCursor.length <= 4096)) throw new PublicApiError('invalid');
      return {items:r.items.map(value => parseMapVenue(value,cityId)),nextCursor:r.nextCursor as string | null};
    },
    async meta(signal?: AbortSignal) {
      const row = object(await get('/meta', signal, true));
      if (!text(row.apiVersion)) throw new PublicApiError('invalid');
      const nativeConfig = parseNativeConfig(row.nativeConfig);
      return { apiVersion: row.apiVersion, ...(nativeConfig ? { nativeConfig } : {}) };
    },
    async cities(signal?: AbortSignal) { return parseCities(await get('/cities', signal)); },
    async games(cityId: string, cursor?: string, signal?: AbortSignal, filters: GameFilters = {}, queryTime = now()) {
      if (!cityId.trim()) throw new PublicApiError('invalid');
      const day = filters.day ?? '';
      if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(`${day}T00:00:00Z`))
        || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day || !zone(filters.timezone))) throw new PublicApiError('invalid');
      if (filters.activityKind && !['all', 'regular', 'trainer_led'].includes(filters.activityKind)) throw new PublicApiError('invalid');
      const trainerRaw = filters.trainerRoleHandle;
      if (trainerRaw !== undefined && !TRAINER_ROLE_HANDLE.test(trainerRaw)) throw new PublicApiError('invalid');
      const trainerRoleHandle = trainerRaw ? trainerRaw.toLowerCase() : undefined;
      const { startsFrom, startsBefore } = futureDiscoveryBounds(day, filters.timezone ?? 'UTC', queryTime);
      const query = `cityId=${encodeURIComponent(cityId)}&limit=20&startsFrom=${encodeURIComponent(startsFrom)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${startsBefore ? `&startsBefore=${encodeURIComponent(startsBefore)}` : ''}${filters.activityKind && filters.activityKind !== 'all' ? `&activityKind=${filters.activityKind}` : ''}${trainerRoleHandle ? `&trainerRoleHandle=${encodeURIComponent(trainerRoleHandle)}` : ''}`;
      const page = parsePage(await get(`/games?${query}`, signal));
      // Receipt time is authoritative: a delayed response can already be past.
      return { ...page, items: futureItems(page.items, now()) };
    },
    async game(id: string, signal?: AbortSignal) {
      if (!id.trim()) throw new PublicApiError('unavailable');
      return game(await get(`/games/${encodeURIComponent(id)}`, signal));
    },
    async experienceReviews(venueId: string, cursor?: string, limit = 5, signal?: AbortSignal) {
      if (!isVenueId(venueId)) throw new PublicApiError('invalid');
      if (cursor !== undefined && (!cursor || cursor.length > 4096)) throw new PublicApiError('invalid');
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new PublicApiError('invalid');
      const qs = new URLSearchParams({ limit: String(limit) });
      if (cursor) qs.set('cursor', cursor);
      return parseVenueReviewsSummary(
        await get(`/venues/${venueId}/experience-reviews?${qs}`, signal),
        venueId,
      );
    },
    async communityPhotos(venueId: string, cursor?: string, signal?: AbortSignal) {
      if (!isVenueId(venueId)) throw new PublicApiError('invalid');
      if (cursor !== undefined && (!cursor || cursor.length > 1024)) throw new PublicApiError('invalid');
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const value = await get(`/venues/${venueId}/community-photos${qs}`, signal);
      if (!isCommunityPhotoPage(value)) throw new PublicApiError('invalid');
      return value;
    },
    /** PUBLIC READ game-role reputation — credential omit; null/404 stay unavailable. */
    async gameRoleReputation(gameId: string, role: RoleKind, signal?: AbortSignal): Promise<RoleReputationSummary> {
      return parseRoleReputationSummary(
        await get(gameRoleReputationPath(gameId, role), signal),
        { role },
      );
    },
    /** PUBLIC READ paginated role reputation by opaque handle — requires gameId provenance. */
    async roleReputation(
      roleHandle: string,
      query: { gameId: string; cursor?: string; limit?: number },
      signal?: AbortSignal,
    ): Promise<RoleReputationSummary> {
      return parseRoleReputationSummary(
        await get(roleReputationPath(roleHandle, query), signal),
        { roleHandle },
      );
    },
    /** PUBLIC READ player-profile role reputation — credential omit; null/404 stay unavailable. */
    async playerRoleReputation(
      publicPlayerId: string,
      role: RoleKind,
      query: { cursor?: string; limit?: number } = {},
      signal?: AbortSignal,
    ): Promise<RoleReputationSummary> {
      return parseRoleReputationSummary(
        await get(playerRoleReputationPath(publicPlayerId, role, query), signal),
        { role },
      );
    },
  };
}
export const publicApi = createPublicApi();
