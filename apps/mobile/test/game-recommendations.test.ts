import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  GameRecommendationsCoordinator,
  type RecommendationUnknownBind,
  type RecommendationWarningBind,
} from '../src/game-recommendations-coordinator.ts';
import {
  GameRecommendationError, RECOMMENDATION_RETIREMENT_WARNING, RECOMMENDATION_UNKNOWN_NOTICE,
  isRecommendableGame, listGameRecommendationsPath, parseGameRecommendationList,
  parseGameRecommendationReceipt, recommendableFriends, recommendationsUiEnabled,
  recommendationSentFactsForDisplay, recommendationWire, sendGameRecommendationPath,
  shouldBindRecommendationSurface, type GameRecommendationPacket,
} from '../src/game-recommendations.ts';
import type { FriendshipView } from '../src/friendships.ts';

test('APK61 recommendation source keeps versionCode and mounts on public game detail', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.equal(JSON.parse(read('../app.json')).expo.android.versionCode, 102);
  const detail = read('../app/games/[id].tsx');
  assert.match(detail, /NativeGameRecommendation/);
  assert.match(detail, /Посоветовать другу|NativeGameRecommendation/);
  assert.match(read('../src/auth-coordinator.ts'), /gameRecommendations/);
  assert.match(read('../src/native-api.ts'), /sendGameRecommendation/);
  assert.match(read('../../../docs/product/NATIVE_UI_BEHAVIOR_CONTRACT.md'), /R-24/);
  assert.match(read('../README.md'), /game recommendation|Посоветовать другу|R-24/i);
});

const actor = { actorId: 'actor', sessionId: 'session', generation: 1 };
const gameId = '10000000-0000-4000-8000-000000000010';
const friendshipId = '20000000-0000-4000-8000-000000000002';
const peerId = 'peer-public-1';
const capsOn = { friends: true, gameRecommendations: true, gameAttention: false, socialPush: false };
const capsOff = { friends: true, gameRecommendations: false, gameAttention: false, socialPush: false };
const upcoming = {
  status: 'published',
  visibility: 'public',
  startsAt: '2099-01-01T12:00:00.000Z',
};
const friendView: FriendshipView = {
  friendshipId, relationship: 'friends', version: '1', request: null,
  peer: { publicPlayerId: peerId, displayName: 'Друг', avatar: { uploadedUrl: null, providerUrl: null } },
  capabilities: { canRequest: false, canAccept: false, canDecline: false, canCancel: false, canRemove: true },
};
const receipt = { id: '30000000-0000-4000-8000-000000000003', version: 1, outcome: 'sent' as const };
const sentItem = {
  id: receipt.id, version: 1, state: 'active' as const,
  createdAt: '2026-11-29T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z',
  game: { id: gameId, title: 'Игра', startsAt: upcoming.startsAt, endsAt: '2099-01-01T14:00:00.000Z', timezone: 'Europe/Moscow' },
  peer: { publicPlayerId: peerId, displayName: 'Друг' },
};

const deferred = () => {
  let resolve!: (v: unknown) => void;
  const promise = new Promise<unknown>(r => { resolve = r; });
  return { promise, resolve };
};

function setup(opts: {
  send?: (packet: GameRecommendationPacket) => Promise<unknown>;
  caps?: typeof capsOn;
  friends?: FriendshipView[];
  sent?: typeof sentItem[];
  /** Optional multi-page sent fixture: each call consumes the next page. */
  sentPages?: Array<{ items: typeof sentItem[]; nextCursor: string | null }>;
  listSent?: (cursor: string | null) => Promise<unknown>;
} = {}) {
  const calls: GameRecommendationPacket[] = [];
  const reads: string[] = [];
  let keySeq = 0;
  let sentPageIdx = 0;
  const o = new GameRecommendationsCoordinator({
    random: () => `immutable-key-${String(++keySeq).padStart(4, '0')}`,
    capabilities: async () => { reads.push('caps'); return opts.caps ?? capsOn; },
    listFriends: async (cursor) => {
      reads.push(`friends:${cursor ?? ''}`);
      return { items: opts.friends ?? [friendView], nextCursor: null, asOf: '2026-11-29T00:00:00.000Z' };
    },
    listSent: async (cursor) => {
      reads.push(`sent:${cursor ?? ''}`);
      if (opts.listSent) return opts.listSent(cursor);
      if (opts.sentPages) {
        const page = opts.sentPages[sentPageIdx] ?? { items: [], nextCursor: null };
        sentPageIdx = Math.min(sentPageIdx + 1, opts.sentPages.length);
        return { ...page, asOf: '2026-11-29T00:00:00.000Z' };
      }
      return {
        items: opts.sent ?? [sentItem],
        nextCursor: null,
        asOf: '2026-11-29T00:00:00.000Z',
      };
    },
    send: async (p, permit) => {
      if (!permit()) throw new GameRecommendationError('network');
      calls.push(p);
      return opts.send ? opts.send(p) : receipt;
    },
  });
  o.setActor(actor);
  return { o, calls, reads };
}

function captureUnknown(o: GameRecommendationsCoordinator): RecommendationUnknownBind {
  const s = o.getSnapshot();
  if (!s.actor || s.command?.status !== 'unknown') throw new Error('expected UNKNOWN bind');
  return {
    actor: { ...s.actor },
    packet: s.command.packet,
    episode: s.episode,
    foreground: s.foreground,
    authority: s.authority,
  };
}

function captureWarning(o: GameRecommendationsCoordinator): RecommendationWarningBind {
  const s = o.getSnapshot();
  if (!s.actor || !s.outstandingWarning) throw new Error('expected warning bind');
  return {
    actor: { ...s.actor },
    warning: s.outstandingWarning,
    episode: s.episode,
    foreground: s.foreground,
    authority: s.authority,
  };
}

test('eligibility and capability helpers match accepted web semantics', () => {
  assert.equal(isRecommendableGame(upcoming), true);
  assert.equal(isRecommendableGame({ ...upcoming, visibility: 'unlisted' }), false);
  assert.equal(isRecommendableGame({ ...upcoming, status: 'cancelled' }), false);
  assert.equal(isRecommendableGame({ ...upcoming, startsAt: '2000-01-01T00:00:00.000Z' }), false);
  assert.equal(recommendationsUiEnabled(capsOn), true);
  assert.equal(recommendationsUiEnabled(capsOff), false);
  assert.deepEqual(recommendableFriends([friendView]), [{
    friendshipId, publicPlayerId: peerId, displayName: 'Друг',
  }]);
  assert.equal(sendGameRecommendationPath(gameId), `/games/${gameId}/recommendations`);
  assert.equal(listGameRecommendationsPath('sent'), '/me/game-recommendations?view=sent&limit=20');
});

test('parsers accept FR-3A sent fields and reject friendshipId leakage on receipt', () => {
  assert.deepEqual(parseGameRecommendationReceipt(receipt), receipt);
  assert.throws(() => parseGameRecommendationReceipt({ ...receipt, friendshipId }));
  const list = parseGameRecommendationList({
    items: [sentItem], nextCursor: null, asOf: '2026-11-29T00:00:00.000Z',
  });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0]!.peer.displayName, 'Друг');
});

test('wire allowlists path/body/key only', () => {
  const packet = Object.freeze({
    actor: Object.freeze({ ...actor }),
    gameId, friendshipId, key: 'immutable-key-0001',
    path: sendGameRecommendationPath(gameId),
    body: Object.freeze({ friendshipId }),
    viewLease: 1,
  }) as GameRecommendationPacket;
  assert.deepEqual(recommendationWire(packet), {
    path: `/games/${gameId}/recommendations`,
    body: { friendshipId },
  });
  assert.throws(() => recommendationWire({ ...packet, path: '/other' } as never));
});

test('guest and capability-off never send; private/past games stay ineligible', async () => {
  const { o, calls } = setup({ caps: capsOff });
  o.focus(gameId, { status: 'draft', visibility: 'public', startsAt: upcoming.startsAt });
  assert.equal(o.getSnapshot().eligible, false);
  o.openPicker();
  assert.equal(o.getSnapshot().pickerOpen, false);
  assert.equal(calls.length, 0);

  const live = setup();
  live.o.focus(gameId, upcoming);
  live.o.setActor(null);
  live.o.openPicker();
  assert.equal(live.o.getSnapshot().pickerOpen, false);

  const off = setup({ caps: capsOff });
  off.o.focus(gameId, upcoming);
  off.o.openPicker();
  await off.o.loadFriends();
  assert.equal(off.o.getSnapshot().pickerStatus, 'capability-off');
  off.o.selectFriend(friendshipId);
  await off.o.send();
  assert.equal(off.calls.length, 0);
});

test('explicit friend select + send; no autowrite on focus/login/remount/refresh', async () => {
  const { o, calls, reads } = setup();
  o.focus(gameId, upcoming);
  assert.equal(calls.length, 0);
  assert.equal(reads.length, 0);
  o.openPicker();
  await o.loadFriends();
  assert.equal(o.getSnapshot().pickerStatus, 'ready');
  assert.equal(calls.length, 0);
  o.selectFriend(friendshipId);
  await o.send();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.friendshipId, friendshipId);
  assert.equal(calls[0]!.gameId, gameId);
  assert.equal(o.getSnapshot().successNotice, 'Совет записан. Место не резервируется.');
  assert.equal(o.getSnapshot().command, null);
});

test('network/unknown holds immutable packet; sent refresh cannot settle; unlock→ack→new key', async () => {
  const gate = deferred();
  const { o, calls } = setup({ send: async () => gate.promise });
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  const work = o.send();
  await Promise.resolve();
  assert.equal(o.getSnapshot().command?.status, 'sending');
  gate.resolve(Promise.reject(new GameRecommendationError('network', 0)));
  await work;
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().notice, RECOMMENDATION_UNKNOWN_NOTICE);
  const packet = o.getSnapshot().command!.packet;
  const bind = captureUnknown(o);

  // Read-only sent refresh leaves UNKNOWN pending — empty/match cannot settle.
  o.refreshUnknownSent(bind);
  await o.loadSent();
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet, packet);
  assert.equal(o.getSnapshot().sentStatus, 'ready');
  assert.equal(calls.length, 1);

  // Stale unlock bind ignored.
  o.unlockUnknown({ ...bind, episode: bind.episode - 1 });
  assert.equal(o.getSnapshot().command?.status, 'unknown');

  o.unlockUnknown(captureUnknown(o));
  assert.equal(o.getSnapshot().command, null);
  assert.equal(o.getSnapshot().outstandingWarning, RECOMMENDATION_RETIREMENT_WARNING);

  // New send blocked until warning ack.
  o.openPicker();
  assert.equal(o.getSnapshot().pickerOpen, false);
  o.acknowledgeOutstandingWarning(captureWarning(o));
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  await o.send();
  assert.equal(calls.length, 2);
  assert.notEqual(calls[1]!.key, packet.key);
});

test('409/429 refusals clear command without inventing success; matching/empty sent does not unlock', async () => {
  for (const status of [409, 429]) {
    const { o, calls } = setup({
      send: async () => { throw new GameRecommendationError('refused', status, status === 429 ? 'RATE_LIMITED' : 'CONFLICT'); },
    });
    o.focus(gameId, upcoming);
    o.openPicker();
    await o.loadFriends();
    o.selectFriend(friendshipId);
    await o.send();
    assert.equal(o.getSnapshot().command, null);
    assert.match(o.getSnapshot().notice ?? '', /недоступен/i);
    assert.equal(calls.length, 1);
  }

  const held = setup({
    send: async () => { throw new GameRecommendationError('network'); },
    sent: [],
  });
  held.o.focus(gameId, upcoming);
  held.o.openPicker();
  await held.o.loadFriends();
  held.o.selectFriend(friendshipId);
  await held.o.send();
  const bind = captureUnknown(held.o);
  held.o.refreshUnknownSent(bind);
  await held.o.loadSent();
  assert.equal(held.o.getSnapshot().sentStatus, 'empty');
  assert.equal(held.o.getSnapshot().command?.status, 'unknown');
});

test('actor/game/foreground change fences stale unlock and late send', async () => {
  const gate = deferred();
  const { o, calls } = setup({ send: async () => gate.promise });
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  const work = o.send();
  await Promise.resolve();
  const mid = o.getSnapshot().command!.packet;
  o.setForeground(false);
  gate.resolve(receipt);
  await work;
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet.key, mid.key);
  o.setForeground(true);
  const bind = captureUnknown(o);
  o.setActor({ ...actor, sessionId: 'other-session' });
  o.unlockUnknown(bind);
  assert.notEqual(o.getSnapshot().command, null);
  // Same actor reauth restores UNKNOWN; never auto-resends.
  assert.equal(calls.length, 1);
  assert.equal(o.getSnapshot().command?.status, 'unknown');

  // Navigate to another eligible game — original UNKNOWN stays recoverable with exact bind.
  const otherGame = '10000000-0000-4000-8000-000000000099';
  o.focus(otherGame, upcoming);
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet.gameId, gameId);
  o.unlockUnknown(captureUnknown(o));
  assert.equal(o.getSnapshot().command, null);
  assert.equal(o.getSnapshot().outstandingWarning, RECOMMENDATION_RETIREMENT_WARNING);
  // New send on B still blocked until warning ack; never mutates a newer command.
  o.openPicker();
  assert.equal(o.getSnapshot().pickerOpen, false);
});

test('sparse empty sent page + nextCursor advances without settling UNKNOWN', async () => {
  const page2Item = {
    ...sentItem,
    id: '30000000-0000-4000-8000-000000000099',
    game: { ...sentItem.game, id: '10000000-0000-4000-8000-000000000099', title: 'Другая' },
  };
  const { o, reads } = setup({
    send: async () => { throw new GameRecommendationError('network'); },
    sentPages: [
      { items: [], nextCursor: 'cursor-page-2' },
      { items: [page2Item], nextCursor: null },
    ],
  });
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  await o.send();
  const packet = o.getSnapshot().command!.packet;
  const bind = captureUnknown(o);
  o.refreshUnknownSent(bind);
  await o.loadSent();
  assert.equal(o.getSnapshot().sentStatus, 'ready');
  assert.equal(o.getSnapshot().sentPreview.length, 0);
  assert.equal(o.getSnapshot().sentHasMore, true);
  assert.equal(o.getSnapshot().command?.packet, packet);
  assert.ok(reads.includes('sent:'));

  o.nextSentPage(captureUnknown(o));
  await o.loadSent();
  assert.equal(o.getSnapshot().sentStatus, 'ready');
  assert.equal(o.getSnapshot().sentPreview.length, 1);
  assert.equal(o.getSnapshot().sentPreview[0]!.id, page2Item.id);
  assert.equal(o.getSnapshot().sentHasMore, false);
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet, packet);
  assert.ok(reads.includes('sent:cursor-page-2'));
});

test('nonempty first sent page then later page keeps all loaded facts inspectable', async () => {
  const page1 = [0, 1, 2].map(i => ({
    ...sentItem,
    id: `30000000-0000-4000-8000-00000000000${i + 1}`,
    peer: { ...sentItem.peer, displayName: `Друг-${i + 1}` },
  }));
  const page2Item = {
    ...sentItem,
    id: '30000000-0000-4000-8000-000000000099',
    peer: { ...sentItem.peer, displayName: 'Искомый' },
    game: { ...sentItem.game, id: '10000000-0000-4000-8000-000000000099', title: 'Искомая' },
  };
  const { o, reads } = setup({
    send: async () => { throw new GameRecommendationError('network'); },
    sentPages: [
      { items: page1, nextCursor: 'cursor-page-2' },
      { items: [page2Item], nextCursor: null },
    ],
  });
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  await o.send();
  const packet = o.getSnapshot().command!.packet;
  o.refreshUnknownSent(captureUnknown(o));
  await o.loadSent();
  assert.equal(o.getSnapshot().sentStatus, 'ready');
  assert.equal(o.getSnapshot().sentPreview.length, 3);
  assert.equal(o.getSnapshot().sentHasMore, true);
  assert.equal(o.getSnapshot().command?.status, 'unknown');

  o.nextSentPage(captureUnknown(o));
  await o.loadSent();
  assert.equal(o.getSnapshot().sentStatus, 'ready');
  assert.equal(o.getSnapshot().sentPreview.length, 4);
  assert.equal(o.getSnapshot().sentPreview[3]!.id, page2Item.id);
  assert.equal(o.getSnapshot().sentHasMore, false);
  assert.equal(o.getSnapshot().command?.packet, packet);
  // Display policy exposes the later-page row — not a permanent first-3 window.
  const visible = recommendationSentFactsForDisplay(o.getSnapshot().sentPreview);
  assert.equal(visible.length, 4);
  assert.equal(visible[3]!.id, page2Item.id);
  assert.ok(reads.includes('sent:'));
  assert.ok(reads.includes('sent:cursor-page-2'));
  const ui = readFileSync(new URL('../src/components/game-recommendation.tsx', import.meta.url), 'utf8');
  assert.match(ui, /recommendationSentFactsForDisplay\(state\.sentPreview\)/);
  assert.doesNotMatch(ui, /sentPreview\.slice\(\s*0\s*,\s*3\s*\)/);
});

test('ineligible during send keeps recovery focus; unlock warning remountable on original A', async () => {
  const gate = deferred();
  const { o } = setup({ send: async () => gate.promise });
  const release = o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  const work = o.send();
  await Promise.resolve();
  assert.equal(o.getSnapshot().command?.status, 'sending');

  const cancelled = { status: 'cancelled', visibility: 'public', startsAt: upcoming.startsAt };
  assert.equal(isRecommendableGame(cancelled), false);
  // Mid-flight ineligibility must still bind original A (sending, not only unknown).
  assert.equal(shouldBindRecommendationSurface(gameId, false, o.getSnapshot()), true);
  release();
  assert.equal(o.getSnapshot().gameId, null);
  const release2 = o.focus(gameId, cancelled);
  assert.equal(o.getSnapshot().eligible, false);
  assert.equal(o.getSnapshot().gameId, gameId);
  assert.equal(o.getSnapshot().command?.status, 'sending');

  gate.resolve(receipt);
  await work;
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().gameId, gameId);
  assert.equal(shouldBindRecommendationSurface(gameId, false, o.getSnapshot()), true);

  o.unlockUnknown(captureUnknown(o));
  assert.equal(o.getSnapshot().command, null);
  assert.equal(o.getSnapshot().outstandingWarning, RECOMMENDATION_RETIREMENT_WARNING);
  // Unlock must not require a command-identity effect revoking the lease.
  assert.equal(o.getSnapshot().gameId, gameId);
  assert.equal(shouldBindRecommendationSurface(gameId, false, o.getSnapshot()), true);

  // Leave / remount now-ineligible A while actor-owned warning still exists.
  release2();
  assert.equal(o.getSnapshot().gameId, null);
  assert.equal(shouldBindRecommendationSurface(gameId, false, o.getSnapshot()), true);
  o.focus(gameId, cancelled);
  assert.equal(o.getSnapshot().gameId, gameId);
  assert.equal(o.getSnapshot().eligible, false);
  assert.equal(o.getSnapshot().outstandingWarning, RECOMMENDATION_RETIREMENT_WARNING);
  o.openPicker();
  assert.equal(o.getSnapshot().pickerOpen, false);
  o.acknowledgeOutstandingWarning(captureWarning(o));
  assert.equal(o.getSnapshot().outstandingWarning, null);
  assert.equal(shouldBindRecommendationSurface(gameId, false, o.getSnapshot()), false);
});

test('failed sent page and ineligible original game leave UNKNOWN recoverable', async () => {
  const { o } = setup({
    send: async () => { throw new GameRecommendationError('network'); },
    listSent: async () => { throw new GameRecommendationError('network', 0); },
  });
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  await o.send();
  const packet = o.getSnapshot().command!.packet;
  const bind = captureUnknown(o);
  o.refreshUnknownSent(bind);
  await o.loadSent();
  assert.equal(o.getSnapshot().sentStatus, 'error');
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet, packet);

  // Original game becomes non-recommendable — recovery bind still works.
  o.focus(gameId, { status: 'cancelled', visibility: 'public', startsAt: upcoming.startsAt });
  assert.equal(o.getSnapshot().eligible, false);
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  o.unlockUnknown(captureUnknown(o));
  assert.equal(o.getSnapshot().command, null);
  assert.equal(o.getSnapshot().outstandingWarning, RECOMMENDATION_RETIREMENT_WARNING);
});

test('200 existing and 201 new share neutral recorded copy', async () => {
  for (const body of [receipt, { ...receipt, id: '30000000-0000-4000-8000-000000000004' }]) {
    const { o } = setup({ send: async () => body });
    o.focus(gameId, upcoming);
    o.openPicker();
    await o.loadFriends();
    o.selectFriend(friendshipId);
    await o.send();
    assert.equal(o.getSnapshot().successNotice, 'Совет записан. Место не резервируется.');
    assert.equal(o.getSnapshot().command, null);
    assert.match(o.getSnapshot().successNotice ?? '', /записан/i);
    assert.doesNotMatch(o.getSnapshot().successNotice ?? '', /отправлен другу/i);
  }
});

test('logout forget wipes UNKNOWN; never same-key resend after retirement', async () => {
  const { o, calls } = setup({
    send: async () => { throw new GameRecommendationError('network'); },
  });
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  await o.send();
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  const key = o.getSnapshot().command!.packet.key;
  o.forget();
  assert.equal(o.getSnapshot().command, null);
  assert.equal(o.getSnapshot().actor, null);
  o.setActor(actor);
  o.focus(gameId, upcoming);
  o.openPicker();
  await o.loadFriends();
  o.selectFriend(friendshipId);
  await o.send();
  assert.equal(calls.length, 2);
  assert.notEqual(calls[1]!.key, key);
});
