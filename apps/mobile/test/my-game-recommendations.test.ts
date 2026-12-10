import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  MyGameRecommendationsCoordinator,
  type MyGameRecommendationUnknownBind,
  type MyGameRecommendationWarningBind,
} from '../src/my-game-recommendations-coordinator.ts';
import {
  GameRecommendationError, RECOMMENDATION_RETIREMENT_WARNING, RECOMMENDATION_UNKNOWN_NOTICE,
  hideGameRecommendationPath, parseGameRecommendationDecisionReceipt, partitionReceivedRecommendations,
  recommendationDecisionWire, withdrawGameRecommendationPath,
  type GameRecommendation, type GameRecommendationDecisionPacket,
} from '../src/game-recommendations.ts';
test('APK61 My Games recommendations mount hide/withdraw with current release versionCode', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.equal(JSON.parse(read('../app.json')).expo.android.versionCode, 100);
  const page = read('../app/my-games.tsx');
  assert.match(page, /MyGameRecommendations/);
  assert.match(page, /MyGameRecommendationAttached/);
  assert.match(read('../src/auth-coordinator.ts'), /myGameRecommendations/);
  assert.match(read('../src/native-api.ts'), /decideGameRecommendation/);
  assert.match(read('../../../apps/api/src/game-recommendations/game-recommendations.controller.ts'),
    /requirePrincipalMutation/);
  assert.match(read('../../../docs/product/NATIVE_UI_BEHAVIOR_CONTRACT.md'), /R-25/);
  assert.match(read('../README.md'), /My Games.*recommend|hide\/withdraw|R-25/i);
});

const actor = { actorId: 'actor', sessionId: 'session', generation: 1 };
const other = { actorId: 'other', sessionId: 'session-2', generation: 1 };
const recId = '30000000-0000-4000-8000-000000000003';
const gameA = '10000000-0000-4000-8000-000000000010';
const gameB = '10000000-0000-4000-8000-000000000011';
const capsOn = { friends: true, gameRecommendations: true, gameAttention: false, socialPush: false };
const capsOff = { friends: true, gameRecommendations: false, gameAttention: false, socialPush: false };
const profileOk = { version: 2, directoryVisible: true, socialEligible: true };
const profilePrereq = { version: 0, directoryVisible: false, socialEligible: false };

const item = (id: string, gameId: string, state: 'active' | 'withdrawn' = 'active', version = 1): GameRecommendation => ({
  id, version, state,
  createdAt: '2026-11-29T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z',
  game: { id: gameId, title: 'Игра', startsAt: '2099-01-01T12:00:00.000Z', endsAt: '2099-01-01T14:00:00.000Z', timezone: 'Europe/Moscow' },
  peer: { publicPlayerId: 'friend', displayName: 'Друг' },
});

const deferred = () => {
  let resolve!: (v: unknown) => void;
  const promise = new Promise<unknown>(r => { resolve = r; });
  return { promise, resolve };
};

function setup(opts: {
  caps?: typeof capsOn;
  profile?: typeof profileOk;
  received?: GameRecommendation[];
  sent?: GameRecommendation[];
  receivedPages?: Array<{ items: GameRecommendation[]; nextCursor: string | null }>;
  decide?: (packet: GameRecommendationDecisionPacket) => Promise<unknown>;
} = {}) {
  const decisions: GameRecommendationDecisionPacket[] = [];
  const reads: string[] = [];
  let keySeq = 0;
  let receivedPageIdx = 0;
  const o = new MyGameRecommendationsCoordinator({
    random: () => `immutable-key-${String(++keySeq).padStart(4, '0')}`,
    capabilities: async () => { reads.push('caps'); return opts.caps ?? capsOn; },
    ownProfile: async () => { reads.push('profile'); return (opts.profile ?? profileOk) as never; },
    list: async (view, cursor) => {
      reads.push(`${view}:${cursor ?? ''}`);
      if (view === 'received' && opts.receivedPages) {
        const page = opts.receivedPages[receivedPageIdx] ?? { items: [], nextCursor: null };
        receivedPageIdx = Math.min(receivedPageIdx + 1, opts.receivedPages.length);
        return { ...page, asOf: '2026-11-29T00:00:00.000Z' };
      }
      return {
        items: view === 'received' ? (opts.received ?? [item(recId, gameA)]) : (opts.sent ?? [item(recId, gameA)]),
        nextCursor: null,
        asOf: '2026-11-29T00:00:00.000Z',
      };
    },
    decide: async (packet, permit) => {
      if (!permit()) throw new GameRecommendationError('network');
      decisions.push(packet);
      return opts.decide
        ? opts.decide(packet)
        : { id: packet.recommendationId, version: packet.expectedVersion + 1, outcome: packet.action === 'hide' ? 'hidden' : 'withdrawn' };
    },
  });
  o.setActor(actor);
  return { o, decisions, reads };
}

async function activateReady(o: MyGameRecommendationsCoordinator) {
  const release = o.activate();
  await o.loadReceived();
  await o.loadSent();
  return release;
}

function captureUnknown(o: MyGameRecommendationsCoordinator): MyGameRecommendationUnknownBind {
  const s = o.getSnapshot();
  if (!s.actor || s.command?.status !== 'unknown') throw new Error('expected UNKNOWN');
  return {
    actor: { ...s.actor },
    packet: s.command.packet,
    episode: s.episode,
    foreground: s.foreground,
    authority: s.authority,
  };
}

function captureWarning(o: MyGameRecommendationsCoordinator): MyGameRecommendationWarningBind {
  const s = o.getSnapshot();
  if (!s.actor || !s.outstandingWarning) throw new Error('expected warning');
  return {
    actor: { ...s.actor },
    warning: s.outstandingWarning,
    episode: s.episode,
    foreground: s.foreground,
    authority: s.authority,
  };
}

test('decision paths/wire/receipt and received partition match web attach semantics', () => {
  assert.equal(hideGameRecommendationPath(recId), `/me/game-recommendations/${recId}/hide`);
  assert.equal(withdrawGameRecommendationPath(recId), `/me/game-recommendations/${recId}/withdraw`);
  const packet = Object.freeze({
    actor: Object.freeze({ ...actor }),
    recommendationId: recId,
    action: 'hide' as const,
    expectedVersion: 2,
    key: 'immutable-key-0001',
    path: hideGameRecommendationPath(recId),
    body: Object.freeze({ expectedVersion: 2 }),
    viewLease: 1,
  }) as GameRecommendationDecisionPacket;
  assert.deepEqual(recommendationDecisionWire(packet), {
    path: hideGameRecommendationPath(recId),
    body: { expectedVersion: 2 },
  });
  assert.throws(() => recommendationDecisionWire({ ...packet, body: { expectedVersion: 3 } }));
  assert.deepEqual(
    parseGameRecommendationDecisionReceipt({ id: recId, version: 3, outcome: 'hidden' }, 'hide'),
    { id: recId, version: 3, outcome: 'hidden' },
  );
  assert.throws(() => parseGameRecommendationDecisionReceipt({ id: recId, version: 3, outcome: 'withdrawn' }, 'hide'));
  const a = item(recId, gameA);
  const b = item('40000000-0000-4000-8000-000000000004', gameB);
  const { attached, secondary } = partitionReceivedRecommendations([a, b], new Set([gameA]));
  assert.equal(attached.get(gameA)?.length, 1);
  assert.equal(secondary.length, 1);
  assert.equal(secondary[0]!.game.id, gameB);
});

test('filtered-out hub game recommendation stays reachable in secondary remainder', () => {
  // My Games derives attachment IDs from rendered `rows`, not the full hub union.
  const page = readFileSync(new URL('../app/my-games.tsx', import.meta.url), 'utf8');
  assert.match(page, /new Set\(rows\.map\(row => row\.gameId\)\)/);
  assert.doesNotMatch(page, /new Set\(all\.map\(row => row\.gameId\)\)/);
  const visible = item(recId, gameA);
  const filteredOut = item('40000000-0000-4000-8000-000000000004', gameB);
  // Filter shows only gameA — advice for gameB must not attach (card not rendered).
  const { attached, secondary } = partitionReceivedRecommendations(
    [visible, filteredOut],
    new Set([gameA]),
  );
  assert.equal(attached.get(gameA)?.[0]?.id, recId);
  assert.equal(attached.has(gameB), false);
  assert.equal(secondary.length, 1);
  assert.equal(secondary[0]!.id, filteredOut.id);
  assert.equal(secondary[0]!.game.id, gameB);
});

test('activate loads both lanes; capability-off and prerequisite stay honest', async () => {
  const { o, reads } = setup();
  await activateReady(o);
  assert.equal(o.getSnapshot().receivedStatus, 'ready');
  assert.equal(o.getSnapshot().sentStatus, 'ready');
  assert.ok(reads.includes('received:'));
  assert.ok(reads.includes('sent:'));

  const off = setup({ caps: capsOff, profile: profileOk });
  await activateReady(off.o);
  assert.equal(off.o.getSnapshot().receivedStatus, 'capability-off');
  assert.equal(off.o.getSnapshot().sentStatus, 'capability-off');

  const pre = setup({ caps: capsOff, profile: profilePrereq });
  await activateReady(pre.o);
  assert.equal(pre.o.getSnapshot().receivedStatus, 'prerequisite');
});

test('hide/withdraw send exact expectedVersion packet; no auto-dispatch on activate', async () => {
  const { o, decisions } = setup({
    received: [item(recId, gameA)],
    sent: [item(recId, gameA)],
  });
  await activateReady(o);
  assert.equal(decisions.length, 0);
  await o.hide(item(recId, gameA));
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]!.action, 'hide');
  assert.equal(decisions[0]!.expectedVersion, 1);
  assert.equal(decisions[0]!.path, hideGameRecommendationPath(recId));
  assert.equal(o.getSnapshot().command, null);
  assert.match(o.getSnapshot().successNotice ?? '', /скрыт/i);

  const sent = setup({ sent: [item(recId, gameA)] });
  await activateReady(sent.o);
  await sent.o.withdraw(item(recId, gameA));
  assert.equal(sent.decisions[0]!.action, 'withdraw');
  assert.equal(sent.decisions[0]!.path, withdrawGameRecommendationPath(recId));
  // Withdrawn row is not actionable again from cached active shape after reload fence.
  sent.o.getSnapshot().sentItems.push(item(recId, gameA, 'withdrawn', 2));
  await sent.o.withdraw(item(recId, gameA, 'withdrawn', 2));
  assert.equal(sent.decisions.length, 1);
});

test('network UNKNOWN preserves exact packet; list miss does not settle; unlock needs warning ack', async () => {
  const gate = deferred();
  const { o, decisions } = setup({
    received: [item(recId, gameA)],
    decide: async () => gate.promise,
  });
  await activateReady(o);
  const hidePromise = o.hide(item(recId, gameA));
  assert.equal(o.getSnapshot().command?.status, 'sending');
  gate.resolve(Promise.reject(new GameRecommendationError('network', 0)));
  await hidePromise;
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().notice, RECOMMENDATION_UNKNOWN_NOTICE);
  const bound = captureUnknown(o);
  const original = bound.packet;
  // Empty received reread must not invent hide success / clear UNKNOWN.
  o.refreshUnknownList(bound);
  await o.loadReceived();
  assert.equal(o.getSnapshot().command?.packet, original);
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(decisions.length, 1);
  // Stale pre-refresh bind is ignored; unlock uses the live episode bind.
  o.unlockUnknown(bound);
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  o.unlockUnknown(captureUnknown(o));
  assert.equal(o.getSnapshot().command, null);
  assert.equal(o.getSnapshot().outstandingWarning, RECOMMENDATION_RETIREMENT_WARNING);
  // New hide blocked until warning ack.
  await o.hide(item(recId, gameA));
  assert.equal(decisions.length, 1);
  o.acknowledgeOutstandingWarning(captureWarning(o));
  assert.equal(o.getSnapshot().outstandingWarning, null);
});

test('stale unlock/account switch/logout fences; sparse next-page preserved', async () => {
  const { o, decisions } = setup({
    received: [],
    receivedPages: [
      { items: [], nextCursor: 'cursor-1' },
      { items: [item(recId, gameB)], nextCursor: null },
    ],
    decide: async () => { throw new GameRecommendationError('network', 0); },
  });
  await activateReady(o);
  assert.equal(o.getSnapshot().receivedStatus, 'ready');
  assert.equal(o.getSnapshot().receivedNextCursor, 'cursor-1');
  o.nextReceivedPage();
  await o.loadReceived();
  assert.equal(o.getSnapshot().receivedItems.length, 1);

  const fail = setup({
    received: [item(recId, gameA)],
    decide: async () => { throw new GameRecommendationError('network', 0); },
  });
  await activateReady(fail.o);
  await fail.o.hide(item(recId, gameA));
  const stale = captureUnknown(fail.o);
  // Other account wipes parked UNKNOWN; stale unlock is a no-op.
  fail.o.setActor(other);
  assert.equal(fail.o.getSnapshot().command, null);
  fail.o.unlockUnknown(stale);
  assert.equal(fail.o.getSnapshot().command, null);
  fail.o.forget();
  assert.equal(fail.o.getSnapshot().actor, null);
  assert.equal(fail.o.getSnapshot().command, null);
  assert.equal(decisions.length, 0);
});

test('refusal clears command and reloads; late response after deactivate holds UNKNOWN if still owner', async () => {
  const { o, decisions } = setup({
    received: [item(recId, gameA)],
    decide: async () => { throw new GameRecommendationError('refused', 409, 'VERSION_CONFLICT'); },
  });
  await activateReady(o);
  await o.hide(item(recId, gameA));
  assert.equal(o.getSnapshot().command, null);
  assert.match(o.getSnapshot().notice ?? '', /недоступно/i);
  assert.equal(decisions.length, 1);

  const gate = deferred();
  const late = setup({
    received: [item(recId, gameA)],
    decide: async () => gate.promise,
  });
  const release = await activateReady(late.o);
  const pending = late.o.hide(item(recId, gameA));
  release();
  gate.resolve({ id: recId, version: 2, outcome: 'hidden' });
  await pending;
  // Surface deactivated mid-flight → hold UNKNOWN for same actor (no silent success paint).
  assert.equal(late.o.getSnapshot().command?.status, 'unknown');
});

test('mismatched decision receipt id holds UNKNOWN; does not clear command or announce success', async () => {
  const foreignId = '40000000-0000-4000-8000-000000000099';
  const { o, decisions } = setup({
    received: [item(recId, gameA)],
    decide: async () => ({ id: foreignId, version: 2, outcome: 'hidden' }),
  });
  await activateReady(o);
  await o.hide(item(recId, gameA));
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]!.recommendationId, recId);
  const snap = o.getSnapshot();
  assert.equal(snap.command?.status, 'unknown');
  assert.equal(snap.command?.packet.recommendationId, recId);
  assert.equal(snap.command?.packet, decisions[0]);
  assert.equal(snap.successNotice, null);
  assert.equal(snap.notice, RECOMMENDATION_UNKNOWN_NOTICE);
});
