import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  profileFromConversationPath,
  profileReturnBackTitle,
  profileReturnParam,
  safeProfileReturnPath,
} from '../src/profile-return.ts';
import { MessagesCoordinator } from '../src/messages-coordinator.ts';
import type { MessagePacket, MessagesPort } from '../src/messages-coordinator.ts';
import type { Conversation, DirectMessage, InboxPage } from '../src/messages.ts';

const actor = { actorId: 'internal-a', sessionId: 'session-a', generation: 1 };
const resource = { kind: 'direct' as const, id: 'thread-a' };
const counts = { pendingRequestCount: 0, pendingInvitationCount: 0, dmUnread: 0, gameChatUnread: 0 };
const header = (overrides: Partial<Conversation> = {}): Conversation => ({
  id: resource.id, kind: 'direct', requestState: 'accepted', version: 7,
  peer: { publicPlayerId: 'public-b', displayName: 'Peer' }, role: 'recipient',
  lastMessageSeq: '1', readThroughSeq: '0', unreadCount: 0, ...overrides,
});
const message = (seq: string): DirectMessage => ({
  id: `m-${seq}`, conversationId: resource.id, seq, kind: 'text',
  authorPublicPlayerId: 'public-b', createdAt: '2026-11-14T00:00:00Z', contentState: 'live', text: 'hi',
});
const page: InboxPage = { counts, nextCursor: null, items: [] };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function setup(overrides: Partial<MessagesPort> = {}) {
  let serial = 0;
  const sent: MessagePacket[] = [];
  const port: MessagesPort = {
    inbox: async () => page, counts: async () => counts, identity: async () => 'public-a',
    direct: async () => header(),
    game: async () => { throw Error('unexpected'); }, members: async () => [],
    invitation: async () => { throw Error('unexpected'); },
    managed: async () => ({ items: [], nextCursor: null }),
    history: async () => ({ items: [message('1')], nextCursor: null }),
    send: async p => { sent.push(p); return {}; },
    ...overrides,
  };
  const owner = new MessagesCoordinator(port, () => `random-${++serial}`);
  owner.setActor(actor);
  return { owner, sent };
}

test('#522 NATIVE67: safeProfileReturnPath accepts only canonical /messages/direct/:id', () => {
  assert.equal(safeProfileReturnPath('/messages/direct/thread-1'), '/messages/direct/thread-1');
  assert.equal(safeProfileReturnPath('/messages/direct/thread_A-9'), '/messages/direct/thread_A-9');
  assert.equal(profileReturnBackTitle('/messages/direct/thread-1'), '← К переписке');
  assert.equal(profileReturnBackTitle('/players'), '← Все игроки');
  assert.equal(profileReturnParam(['/messages/direct/thread-1', 'extra']), '/messages/direct/thread-1');
  assert.equal(profileReturnParam(undefined), undefined);
});

test('#522 NATIVE67: forged / external / non-direct return targets fall back to /players', () => {
  const rejects = [
    null, undefined, '', '/players', '/games',
    '/messages?conversation=thread-1',
    '/messages/direct/thread-1?to=peer',
    '/messages/direct/thread-1#x',
    '/messages/direct/thread-1/extra',
    '/messages/direct/',
    '/messages/direct/%61',
    '/messages/game/thread-1',
    '/messages/invitations/thread-1',
    '/messages/direct/../thread-1',
    '//evil.example/messages/direct/thread-1',
    'https://evil.example/messages/direct/thread-1',
    '/messages/direct/thread-1\\x',
    '/messages/direct/thread 1',
  ];
  for (const raw of rejects) {
    assert.equal(safeProfileReturnPath(raw as string | null | undefined), '/players', String(raw));
  }
});

test('#522 NATIVE67: profileFromConversationPath builds bounded native destination', () => {
  const dest = profileFromConversationPath('peer-one', 'thread-one');
  assert.deepEqual(dest, {
    pathname: '/players/[publicPlayerId]',
    params: { publicPlayerId: 'peer-one', returnTo: '/messages/direct/thread-one' },
  });
  assert.equal(safeProfileReturnPath(dest!.params.returnTo), '/messages/direct/thread-one');
  assert.equal(profileFromConversationPath('browse', 'thread-one'), null);
  assert.equal(profileFromConversationPath('peer', 'bad id'), null);
  assert.equal(profileFromConversationPath('../x', 'thread-one'), null);
});

test('#522 NATIVE67: mayOpenDmPeerProfile requires ready matching direct + captured view/foreground', async () => {
  const { owner } = setup();
  owner.focus(resource); await tick();
  const ctx = { peerId: 'public-b', conversationId: 'thread-a' };
  const view = owner.getSnapshot().viewGeneration;
  const life = owner.foregroundLifecycle();
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, view, life), true);
  assert.equal(owner.mayOpenDmPeerProfile({ ...ctx, peerId: 'other' }, actor, view, life), false);
  assert.equal(owner.mayOpenDmPeerProfile({ ...ctx, conversationId: 'other' }, actor, view, life), false);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, { ...actor, generation: 2 }, view, life), false);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, view + 1, life), false);
});

test('#522 NATIVE67: pending and accepted DM headers both permit peer profile open', async () => {
  for (const requestState of ['pending', 'accepted'] as const) {
    const { owner } = setup({ direct: async () => header({ requestState }) });
    owner.focus(resource); await tick();
    const view = owner.getSnapshot().viewGeneration;
    const life = owner.foregroundLifecycle();
    assert.equal(
      owner.mayOpenDmPeerProfile({ peerId: 'public-b', conversationId: 'thread-a' }, actor, view, life),
      true,
      requestState,
    );
  }
});

test('#522 NATIVE67: blur/refocus and background retire captured profile permits; drafts/UNKNOWN retained', async () => {
  const { owner } = setup({
    send: async () => { throw new Error('network'); },
  });
  owner.focus(resource); await tick();
  owner.draft(resource, 'keep-draft');
  await owner.act(resource, 'send');
  assert.equal(owner.getSnapshot().pending['direct:thread-a']?.state, 'unknown');
  assert.equal(owner.getSnapshot().drafts['direct:thread-a'], 'keep-draft');

  const view = owner.getSnapshot().viewGeneration;
  const life = owner.foregroundLifecycle();
  const ctx = { peerId: 'public-b', conversationId: 'thread-a' };
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, view, life), true);

  owner.setForeground(false);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, view, life), false);
  owner.setForeground(true); await tick();
  assert.notEqual(owner.foregroundLifecycle(), life);
  assert.equal(owner.getSnapshot().viewGeneration, view);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, view, life), false);
  const resumedLife = owner.foregroundLifecycle();
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, view, resumedLife), true);

  const beforeBlur = { view: owner.getSnapshot().viewGeneration, life: owner.foregroundLifecycle() };
  owner.focus(null);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, beforeBlur.view, beforeBlur.life), false);
  owner.focus(resource); await tick();
  assert.notEqual(owner.getSnapshot().viewGeneration, beforeBlur.view);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, beforeBlur.view, beforeBlur.life), false);
  // UNKNOWN pending blocks beginRead detail GET; fresh permit stays false with no stale grant.
  assert.equal(owner.getSnapshot().detail, null);
  assert.equal(
    owner.mayOpenDmPeerProfile(ctx, actor, owner.getSnapshot().viewGeneration, owner.foregroundLifecycle()),
    false,
  );
  assert.equal(owner.getSnapshot().drafts['direct:thread-a'], 'keep-draft');
  assert.equal(owner.getSnapshot().pending['direct:thread-a']?.state, 'unknown');
});

test('#522 NATIVE67: ready refocus without pending yields a fresh permit', async () => {
  const { owner } = setup();
  owner.focus(resource); await tick();
  const ctx = { peerId: 'public-b', conversationId: 'thread-a' };
  const beforeBlur = { view: owner.getSnapshot().viewGeneration, life: owner.foregroundLifecycle() };
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, beforeBlur.view, beforeBlur.life), true);
  owner.focus(null);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, beforeBlur.view, beforeBlur.life), false);
  owner.focus(resource); await tick();
  assert.notEqual(owner.getSnapshot().viewGeneration, beforeBlur.view);
  assert.equal(owner.mayOpenDmPeerProfile(ctx, actor, beforeBlur.view, beforeBlur.life), false);
  assert.equal(
    owner.mayOpenDmPeerProfile(ctx, actor, owner.getSnapshot().viewGeneration, owner.foregroundLifecycle()),
    true,
  );
});

test('#522 NATIVE67: game focus never satisfies DM peer profile permit', async () => {
  const chat = {
    id: 'chat-a', gameId: 'game-a', kind: 'game' as const, lifecycleState: 'active' as const, version: 1,
    lastMessageSeq: '0', readThroughSeq: '0', unreadCount: 0, memberRole: 'member' as const,
  };
  const { owner } = setup({
    game: async () => chat,
    history: async () => ({ items: [], nextCursor: null }),
  });
  owner.focus({ kind: 'game', id: 'game-a' }); await tick();
  const view = owner.getSnapshot().viewGeneration;
  const life = owner.foregroundLifecycle();
  assert.equal(
    owner.mayOpenDmPeerProfile({ peerId: 'public-b', conversationId: 'thread-a' }, actor, view, life),
    false,
  );
});

test('#522 NATIVE67: DM profile return dismissTo existing conversation; direct-link falls back to replace', async () => {
  const { stripTypeScriptTypes } = await import('node:module');
  const { runInNewContext } = await import('node:vm');
  const route = readFileSync(new URL('../app/players/[publicPlayerId].tsx', import.meta.url), 'utf8');
  const callback = route.slice(route.indexOf('  const back ='), route.indexOf('  const viewScope')) + '\nreturn back;';
  const dmReturn = '/messages/direct/thread-a';

  const dismissals: unknown[] = [];
  const replaces: unknown[] = [];
  const backs: unknown[] = [];
  const fromStack = runInNewContext(stripTypeScriptTypes(`(function(){${callback}})()`), {
    returnPath: dmReturn,
    router: {
      canGoBack: () => true,
      dismissTo: (target: unknown) => dismissals.push(target),
      replace: (target: unknown) => replaces.push(target),
      back: () => backs.push('back'),
    },
  }) as () => void;
  fromStack();
  assert.deepEqual(dismissals, [dmReturn]);
  assert.equal(replaces.length, 0);
  assert.equal(backs.length, 0);

  const fallback: unknown[] = [];
  const directLink = runInNewContext(stripTypeScriptTypes(`(function(){${callback}})()`), {
    returnPath: dmReturn,
    router: {
      canGoBack: () => false,
      dismissTo: (target: unknown) => fallback.push(['dismiss', target]),
      replace: (target: unknown) => fallback.push(['replace', target]),
      back: () => fallback.push('back'),
    },
  }) as () => void;
  directLink();
  assert.deepEqual(fallback, [['replace', dmReturn]]);

  const catalog: unknown[] = [];
  const catalogBack = runInNewContext(stripTypeScriptTypes(`(function(){${callback}})()`), {
    returnPath: '/players',
    router: {
      canGoBack: () => true,
      dismissTo: (target: unknown) => catalog.push(['dismiss', target]),
      replace: (target: unknown) => catalog.push(['replace', target]),
      back: () => catalog.push('back'),
    },
  }) as () => void;
  catalogBack();
  assert.deepEqual(catalog, ['back']);
});
