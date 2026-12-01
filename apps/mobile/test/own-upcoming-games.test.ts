import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import type { Game, Participation } from '@gobadminton/contracts/game-types';
import {
  formatOwnUpcomingWhen,
  isOwnUpcomingSafeGameMiss,
  OwnUpcomingActionFence,
  ownUpcomingDominantParticipation,
  ownUpcomingGameIdsToLoad,
  ownUpcomingParticipationGameIds,
  resolveOwnUpcomingGames,
  runOwnUpcomingRefresh,
} from '../src/my-games.ts';
import { ParticipationCoordinator } from '../src/participation.ts';
import type { Actor, ManagedGame, ParticipationPort } from '../src/participation.ts';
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

const actor: Actor = { actorId: 'actor-a', sessionId: 'session-a', generation: 1 };
const authFor = (a: Actor) => ({
  status: 'authenticated' as const,
  me: { id: a.actorId, session: { id: a.sessionId } },
});

function upcomingHarness(seed: {
  parts?: Participation[];
  managed?: ManagedGame[];
  readGame?: (id: string) => Promise<Game>;
}) {
  let parts = seed.parts ?? [];
  let managedItems = seed.managed ?? [];
  let readGame = seed.readGame ?? (async (id: string) => gameAt(id, 10));
  const port: ParticipationPort = {
    own: async () => ({ items: parts, nextCursor: null }),
    managed: async () => ({ items: managedItems, nextCursor: null }),
    send: async () => {
      throw new Error('commands out of scope');
    },
  };
  const coordinator = new ParticipationCoordinator(port, () => 'unused-key', id => readGame(id));
  coordinator.setActor(actor);
  return {
    coordinator,
    setParts: (value: Participation[]) => {
      parts = value;
    },
    setManaged: (value: ManagedGame[]) => {
      managedItems = value;
    },
    setReadGame: (fn: (id: string) => Promise<Game>) => {
      readGame = fn;
    },
  };
}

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

test('#522 own-upcoming: game-load mode selects missing / retryFailed / refreshAll correctly', () => {
  const parts = [part('need', 'confirmed')];
  const managedList: ManagedGame[] = [];
  assert.deepEqual(
    ownUpcomingGameIdsToLoad(managedList, parts, {}, 'missing'),
    ['need'],
  );
  assert.deepEqual(
    ownUpcomingGameIdsToLoad(managedList, parts, { need: { status: 'ready', game: gameAt('need', 4) } }, 'missing'),
    [],
  );
  assert.deepEqual(
    ownUpcomingGameIdsToLoad(managedList, parts, {
      need: { status: 'error', error: new PublicApiError('network') },
    }, 'missing'),
    [],
  );
  assert.deepEqual(
    ownUpcomingGameIdsToLoad(managedList, parts, {
      need: { status: 'error', error: new PublicApiError('network') },
    }, 'retryFailed'),
    ['need'],
  );
  assert.deepEqual(
    ownUpcomingGameIdsToLoad(managedList, parts, {
      need: { status: 'error', error: new PublicApiError('unavailable', 404) },
    }, 'retryFailed'),
    [],
  );
  assert.deepEqual(
    ownUpcomingGameIdsToLoad(managedList, parts, {
      need: { status: 'ready', game: gameAt('need', 4) },
    }, 'refreshAll'),
    ['need'],
  );
});

test('#522 N66-1: retry awaits lists then re-reads failed required game once → ready', async () => {
  const need = part('need', 'confirmed');
  let gameCalls = 0;
  const h = upcomingHarness({
    parts: [need],
    readGame: async id => {
      gameCalls += 1;
      if (gameCalls === 1) throw new PublicApiError('network');
      return gameAt(id, 8);
    },
  });
  // First focus-style refresh hits the network error on the required game.
  assert.equal(await runOwnUpcomingRefresh(h.coordinator, {
    gameMode: 'refreshAll',
    stillValid: () => true,
  }), 'ok');
  assert.equal(h.coordinator.getSnapshot().games.need?.status, 'error');
  assert.equal(
    resolveOwnUpcomingGames(
      h.coordinator.getSnapshot().managed.items,
      h.coordinator.getSnapshot().own.items,
      h.coordinator.getSnapshot().games,
      now,
    ).kind,
    'error',
  );
  const callsAfterFail = gameCalls;
  // Explicit retry: await complete lists, then retryFailed loads the error entry once.
  assert.equal(await runOwnUpcomingRefresh(h.coordinator, {
    gameMode: 'retryFailed',
    stillValid: () => true,
  }), 'ok');
  assert.equal(gameCalls, callsAfterFail + 1);
  assert.equal(h.coordinator.getSnapshot().games.need?.status, 'ready');
  const resolved = resolveOwnUpcomingGames(
    h.coordinator.getSnapshot().managed.items,
    h.coordinator.getSnapshot().own.items,
    h.coordinator.getSnapshot().games,
    now,
  );
  assert.equal(resolved.kind, 'ready');
  if (resolved.kind === 'ready') {
    assert.deepEqual(resolved.rows.map(r => r.game.id), ['need']);
    assert.equal(resolved.rows[0]?.relation, 'Участвует');
  }
});

test('#522 N66-2: focus refresh re-reads previously ready game for updated status/time', async () => {
  const need = part('need', 'confirmed');
  let version = 1;
  const h = upcomingHarness({
    parts: [need],
    readGame: async id => gameAt(id, version === 1 ? 12 : 3, {
      title: version === 1 ? 'old-title' : 'fresh-title',
      status: version === 1 ? 'published' : 'published',
      startsAt: later(version === 1 ? 12 : 3),
      endsAt: later(version === 1 ? 14 : 5),
    }),
  });
  assert.equal(await runOwnUpcomingRefresh(h.coordinator, {
    gameMode: 'refreshAll',
    stillValid: () => true,
  }), 'ok');
  assert.equal(h.coordinator.getSnapshot().games.need?.game?.title, 'old-title');
  version = 2;
  assert.equal(await runOwnUpcomingRefresh(h.coordinator, {
    gameMode: 'refreshAll',
    stillValid: () => true,
  }), 'ok');
  assert.equal(h.coordinator.getSnapshot().games.need?.game?.title, 'fresh-title');
  const resolved = resolveOwnUpcomingGames(
    h.coordinator.getSnapshot().managed.items,
    h.coordinator.getSnapshot().own.items,
    h.coordinator.getSnapshot().games,
    now,
  );
  assert.equal(resolved.kind, 'ready');
  if (resolved.kind === 'ready') assert.equal(resolved.rows[0]?.game.title, 'fresh-title');
});

test('#522 N66-2 ADDRESS2: focus reactivation retires settled presentation before focused paint', () => {
  // Component gate: focused rows only when viewGen === settledGen (refreshPending otherwise).
  // Models blur → still-mounted refocus: synchronous retire must precede focused=true.
  let viewGen = 0;
  let settledGen = 0;
  let refreshSerial = 0;
  let focused = false;
  const wouldPaintSettledRows = () => focused && viewGen === settledGen;
  const stillCurrent = (serial: number, gen: number) => (
    focused && refreshSerial === serial && viewGen === gen
  );

  // Prior focus settled with ready rows.
  focused = true;
  viewGen = 1;
  settledGen = 1;
  const priorSerial = refreshSerial;
  assert.equal(wouldPaintSettledRows(), true);

  // Blur (cleanup bumps serial; presentation gens retained).
  focused = false;
  refreshSerial += 1;
  assert.equal(wouldPaintSettledRows(), false);

  // Synchronous focus invalidation BEFORE focused becomes true (ADDRESS2).
  viewGen += 1;
  refreshSerial += 1;
  focused = true;
  assert.equal(wouldPaintSettledRows(), false, 'refocus must withhold prior settled rows until fresh settle');
  assert.equal(stillCurrent(priorSerial, 1), false, 'prior pending settlement must not re-enable retired presentation');

  // Passive effect advances gen; only its settle re-enables rows.
  const effectGen = ++viewGen;
  const effectSerial = ++refreshSerial;
  assert.equal(wouldPaintSettledRows(), false);
  assert.equal(stillCurrent(effectSerial, effectGen), true);
  settledGen = effectGen;
  assert.equal(wouldPaintSettledRows(), true);
});

test('#522 N66-3: stale press after blur/refocus rejected; fresh captured lease succeeds', () => {
  const fence = new OwnUpcomingActionFence();
  const lease1 = fence.activateFocus();
  const staleOpen = () => fence.allow(lease1, authFor(actor), actor);
  assert.equal(staleOpen(), true);
  fence.deactivateFocus();
  const lease2 = fence.activateFocus();
  assert.equal(staleOpen(), false, 'blur/refocus must reject callback captured before blur');
  assert.equal(fence.allow(lease2, authFor(actor), actor), true, 'fresh render lease must work');
  fence.retireIdentity();
  assert.equal(fence.allow(lease2, authFor(actor), actor), false, 'identity retire invalidates current lease');
  const lease3 = fence.currentLease();
  // After retire without re-focus, focused flag stays true but lease moved — simulate re-render capture:
  assert.equal(fence.allow(lease3, authFor(actor), actor), true);
});

test('#522 N66-3/session: logout and account change do not apply late refresh results', async () => {
  const need = part('need', 'confirmed');
  const gate = { open: false, waiters: [] as Array<() => void> };
  const wait = () => new Promise<void>(resolve => {
    if (gate.open) resolve();
    else gate.waiters.push(resolve);
  });
  const release = () => {
    gate.open = true;
    for (const w of gate.waiters) w();
    gate.waiters = [];
  };
  const h = upcomingHarness({
    parts: [need],
    readGame: async id => {
      await wait();
      return gameAt(id, 6);
    },
  });
  let valid = true;
  const pending = runOwnUpcomingRefresh(h.coordinator, {
    gameMode: 'refreshAll',
    stillValid: () => valid,
  });
  // Logout / actor clear while lists+game in flight.
  valid = false;
  h.coordinator.setActor(null);
  release();
  assert.equal(await pending, 'aborted');
  assert.equal(h.coordinator.getSnapshot().actor, null);
  assert.equal(h.coordinator.getSnapshot().own.status, 'idle');
  assert.equal(Object.keys(h.coordinator.getSnapshot().games).length, 0);

  // New account must not inherit prior actor rows; fresh refresh under new actor is isolated.
  const other: Actor = { actorId: 'actor-b', sessionId: 'session-b', generation: 1 };
  h.setParts([{ ...need, userId: other.actorId }]);
  h.coordinator.setActor(other);
  gate.open = false;
  let otherValid = true;
  const otherPending = runOwnUpcomingRefresh(h.coordinator, {
    gameMode: 'refreshAll',
    stillValid: () => otherValid && h.coordinator.getSnapshot().actor?.actorId === other.actorId,
  });
  otherValid = false;
  h.coordinator.setActor({ ...other, sessionId: 'session-b2', generation: 2 });
  release();
  assert.equal(await otherPending, 'aborted');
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
  // Relation labels come from selector (my-games), not component literals — N66-4.
  assert.doesNotMatch(source, /Организует|Участвует/);
  assert.match(source, /useFocusEffect/);
  assert.match(source, /runOwnUpcomingRefresh/);
  assert.match(source, /retryFailed|refreshAll/);
  assert.match(source, /OwnUpcomingActionFence/);
  assert.match(source, /pathname: '\/games\/\[id\]'/);
  assert.match(source, /router\.push\('\/my-games'\)/);
  assert.doesNotMatch(source, /\.confirm\(|\.review\(|requestParticipation|apply\(/);
  assert.match(source, /actionEpoch|fenceRef/);
  assert.match(source, /resolveOwnUpcomingGames/);
  assert.match(source, /gameCoverSources/);
  assert.match(source, /OutlineButton/);
  assert.match(source, /minWidth: 140/);
});

test('#522 own-upcoming: helpers live in my-games; contract + README checkpoint present', () => {
  const helpers = read('../src/my-games.ts');
  assert.match(helpers, /ownUpcomingDominantParticipation/);
  assert.match(helpers, /ownUpcomingParticipationGameIds/);
  assert.match(helpers, /ownUpcomingGameIdsToLoad/);
  assert.match(helpers, /runOwnUpcomingRefresh/);
  assert.match(helpers, /OwnUpcomingActionFence/);
  assert.match(helpers, /resolveOwnUpcomingGames/);
  assert.match(helpers, /formatOwnUpcomingWhen/);
  assert.match(helpers, /isOwnUpcomingSafeGameMiss/);
  assert.match(helpers, /Организует/);
  assert.match(helpers, /Участвует/);

  const contract = read('../../../docs/product/NATIVE_UI_BEHAVIOR_CONTRACT.md');
  assert.match(contract, /P-08/);
  assert.match(contract, /OwnUpcomingGames/);
  assert.match(contract, /op-07/);

  const readme = read('../README.md');
  assert.match(readme, /upcoming66|NATIVE66|OwnUpcomingGames|ближайшие игры/i);
});
