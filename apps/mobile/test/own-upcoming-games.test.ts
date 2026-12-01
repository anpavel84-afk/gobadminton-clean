import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import type { Game, Participation } from '@gobadminton/contracts/game-types';
import {
  formatOwnUpcomingWhen,
  isOwnUpcomingSafeGameMiss,
  ownUpcomingDominantParticipation,
  ownUpcomingParticipationGameIds,
  resolveOwnUpcomingGames,
} from '../src/my-games.ts';
import type { ManagedGame } from '../src/participation.ts';
import { PublicApiError } from '../src/public-api.ts';
import { game as publicGame } from './fixtures.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const now = Date.parse('2026-12-01T12:00:00Z');
const later = (hours: number) => new Date(now + hours * 3600_000).toISOString();
const past = new Date(now - 3600_000).toISOString();

const baseGame = { ...publicGame, version: 1 } satisfies Game;
const gameAt = (id: string, startsHours: number, over: Partial<Game> = {}): Game => ({
  ...baseGame,
  id,
  title: id,
  startsAt: later(startsHours),
  endsAt: later(startsHours + 2),
  applicationDeadlineAt: later(startsHours - 1),
  status: 'published',
  ...over,
});
const managed = (id: string, startsHours: number, over: Partial<Game> = {}): ManagedGame => ({
  ...gameAt(id, startsHours, over),
  management: { role: 'owner', createdByMe: true },
});
const part = (gameId: string, status: Participation['status'], over: Partial<Participation> = {}): Participation => ({
  id: `p-${gameId}-${status}`,
  gameId,
  userId: 'actor-a',
  status,
  version: 1,
  attemptNumber: 1,
  requestedAt: past,
  ...over,
});

test('#522 own-upcoming: web dominant status — cancelled beats confirmed; confirmed over pending; latest fallback', () => {
  const cancelled = part('g1', 'cancelled_by_game', { attemptNumber: 1, requestedAt: past });
  const confirmed = part('g1', 'confirmed', { attemptNumber: 9, requestedAt: later(1) });
  const pending = part('g1', 'pending', { attemptNumber: 8, requestedAt: later(2) });
  assert.equal(ownUpcomingDominantParticipation([confirmed, cancelled], 'g1')?.status, 'cancelled_by_game');
  assert.equal(ownUpcomingDominantParticipation([pending, confirmed], 'g1')?.status, 'confirmed');
  assert.equal(ownUpcomingDominantParticipation([pending], 'g1')?.status, 'pending');
  const older = part('g1', 'withdrawn', { requestedAt: past, attemptNumber: 1 });
  const newer = part('g1', 'rejected', { requestedAt: later(3), attemptNumber: 1 });
  assert.equal(ownUpcomingDominantParticipation([older, newer], 'g1')?.status, 'rejected');
  assert.equal(ownUpcomingDominantParticipation([], 'missing'), null);
});

test('#522 own-upcoming: selection sorting, dedupe, managed precedence, confirmed-only, exclusions', () => {
  const mEarly = managed('m-early', 5);
  const mLate = managed('m-late', 30, { status: 'draft' });
  const mPast = managed('m-past', -2);
  const mCancelled = managed('m-cancel', 8, { status: 'cancelled' });
  const mCompleted = managed('m-done', 9, { status: 'completed' });
  // Confirmed participation on a managed game must not duplicate as Участвует.
  const overlapPart = part('m-early', 'confirmed');
  const pNear = part('p-near', 'confirmed');
  const pFar = part('p-far', 'confirmed');
  const pPending = part('p-pending', 'pending');
  const pRejected = part('p-rej', 'rejected');
  const pWithdrawn = part('p-wd', 'withdrawn');
  const pRemoved = part('p-rm', 'removed');
  const pExpired = part('p-exp', 'expired');
  const pCancelled = part('p-cg', 'cancelled_by_game');
  // Dominant cancelled_by_game wins over confirmed twin → excluded from participation ids.
  const twinConfirm = part('p-cg', 'confirmed', { attemptNumber: 2 });

  const managedList = [mLate, mEarly, mPast, mCancelled, mCompleted];
  const parts = [
    overlapPart, pFar, pNear, pPending, pRejected, pWithdrawn, pRemoved, pExpired, pCancelled, twinConfirm,
    part('p-near', 'pending', { attemptNumber: 2 }), // same game; confirmed remains dominant
  ];

  assert.deepEqual(ownUpcomingParticipationGameIds(managedList, parts).sort(), ['p-far', 'p-near'].sort());

  const games = {
    'p-near': { status: 'ready' as const, game: gameAt('p-near', 10) },
    'p-far': { status: 'ready' as const, game: gameAt('p-far', 20) },
  };
  const resolved = resolveOwnUpcomingGames(managedList, parts, games, now);
  assert.equal(resolved.kind, 'ready');
  if (resolved.kind !== 'ready') return;
  // published+future only; ascending startsAt; take 2 — m-early then p-near (p-far is 3rd).
  assert.deepEqual(resolved.rows.map(r => [r.game.id, r.relation]), [
    ['m-early', 'Организует'],
    ['p-near', 'Участвует'],
  ]);
});

test('#522 own-upcoming: loading/error vs empty; all-page readiness; safe 404 omit', () => {
  const m = managed('only-managed-past', -1);
  const need = part('need', 'confirmed');
  // Required game still loading → never empty.
  assert.equal(
    resolveOwnUpcomingGames([m], [need], { need: { status: 'loading' } }, now).kind,
    'loading',
  );
  assert.equal(
    resolveOwnUpcomingGames([m], [need], {}, now).kind,
    'loading',
  );
  // Non-404 failure → error (not empty).
  assert.equal(
    resolveOwnUpcomingGames([m], [need], {
      need: { status: 'error', error: new PublicApiError('unavailable', 403) },
    }, now).kind,
    'error',
  );
  assert.equal(
    resolveOwnUpcomingGames([m], [need], {
      need: { status: 'error', error: new PublicApiError('network') },
    }, now).kind,
    'error',
  );
  assert.equal(isOwnUpcomingSafeGameMiss(new PublicApiError('unavailable', 404)), true);
  assert.equal(isOwnUpcomingSafeGameMiss(new PublicApiError('unavailable', 403)), false);
  // Safe 404 omit + only past managed → truthful empty ready.
  const empty = resolveOwnUpcomingGames([m], [need], {
    need: { status: 'error', error: new PublicApiError('unavailable', 404) },
  }, now);
  assert.equal(empty.kind, 'ready');
  if (empty.kind === 'ready') assert.deepEqual(empty.rows, []);
  // Both collections ready with no future rows → empty.
  const readyEmpty = resolveOwnUpcomingGames([m], [], {}, now);
  assert.equal(readyEmpty.kind, 'ready');
  if (readyEmpty.kind === 'ready') assert.equal(readyEmpty.rows.length, 0);
});

test('#522 own-upcoming: formatGameWhen parity includes localized date/time in game zone', () => {
  const g = gameAt('when', 24, {
    startsAt: '2026-12-02T15:00:00Z',
    endsAt: '2026-12-02T17:00:00Z',
    timezone: 'Europe/Moscow',
  });
  const label = formatOwnUpcomingWhen(g);
  assert.match(label, /·/);
  assert.match(label, /–/);
  assert.equal(label.includes('Europe/Moscow'), false);
});

test('#522 own-upcoming: profile mounts section only when authenticated non-editing; wiring + fences', () => {
  const profile = read('../app/profile.tsx');
  assert.match(profile, /OwnUpcomingGames/);
  assert.match(profile, /\{!editing && <OwnUpcomingGames/);
  assert.match(profile, /from '\.\.\/src\/components\/own-upcoming-games\.tsx'/);

  const source = read('../src/components/own-upcoming-games.tsx');
  assert.match(source, /Мои ближайшие игры/);
  assert.match(source, /Подтверждённое участие и организация/);
  assert.match(source, /Загружаем игры…/);
  assert.match(source, /Не удалось загрузить игры/);
  assert.match(source, /Повторить/);
  assert.match(source, /Ближайших подтверждённых игр пока нет/);
  assert.match(source, /Все мои игры/);
  assert.match(source, /Открыть игру/);
  assert.match(source, /С тренером|Обычная игра/);
  assert.match(source, /Организует|Участвует/);
  assert.match(source, /useFocusEffect/);
  assert.match(source, /loadOwn/);
  assert.match(source, /loadManaged/);
  assert.match(source, /loadGame/);
  assert.match(source, /pathname: '\/games\/\[id\]'/);
  assert.match(source, /router\.push\('\/my-games'\)/);
  assert.doesNotMatch(source, /\.confirm\(|\.review\(|requestParticipation|apply\(/);
  assert.match(source, /actionLease|focusedRef/);
  assert.match(source, /resolveOwnUpcomingGames/);
  assert.match(source, /gameCoverSources/);
  assert.match(source, /OutlineButton/);
  assert.match(source, /minWidth: 140/);
});

test('#522 own-upcoming: helpers live in my-games; contract + README checkpoint present', () => {
  const helpers = read('../src/my-games.ts');
  assert.match(helpers, /ownUpcomingDominantParticipation/);
  assert.match(helpers, /ownUpcomingParticipationGameIds/);
  assert.match(helpers, /resolveOwnUpcomingGames/);
  assert.match(helpers, /formatOwnUpcomingWhen/);
  assert.match(helpers, /isOwnUpcomingSafeGameMiss/);

  const contract = read('../../../docs/product/NATIVE_UI_BEHAVIOR_CONTRACT.md');
  assert.match(contract, /P-08/);
  assert.match(contract, /OwnUpcomingGames/);
  assert.match(contract, /op-07/);

  const readme = read('../README.md');
  assert.match(readme, /upcoming66|NATIVE66|OwnUpcomingGames|ближайшие игры/i);
});
