import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import type { Game } from '@gobadminton/contracts/game-types';
import { ParticipationError, type Actor, type ManagedGame } from '../src/participation.ts';
import type { ManagementSnapshot } from '../src/game-management.ts';
import {
  InvitationAuthoringCoordinator,
  invitationCreateWire,
  invitationEligibilityBlockReason,
  invitationEligibilityNotice,
  invitationRouteProgressLabel,
  invitationRouteUnknownOwned,
  isGameOpenForInvitation,
  nextInvitationEligibilityBoundary,
  type InvitationCreatePacket,
} from '../src/invitation-authoring.ts';
import { MessagesCoordinator } from '../src/messages-coordinator.ts';
import type { MessagePacket, MessagesPort } from '../src/messages-coordinator.ts';
import type { Conversation, DirectMessage, GameInvitation, InboxPage } from '../src/messages.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const actor: Actor = { actorId: 'A', sessionId: 'session-A', generation: 1 };
const peer = 'peer-public-1';
const conversationId = 'dm-1';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

function managed(partial: Partial<ManagedGame> & Pick<ManagedGame, 'id'>): ManagedGame {
  const starts = Date.parse(partial.startsAt ?? '2027-06-01T15:00:00.000Z');
  const base = {
    id: partial.id,
    version: partial.version ?? 3,
    title: partial.title ?? 'Evening doubles',
    status: partial.status ?? 'published',
    visibility: partial.visibility ?? 'public',
    organizer: { id: 'org', displayName: 'Host', publicContact: 'telegram:@h' },
    venue: { id: 'v', name: 'Court', address: 'Addr', cityId: 'city', timezone: 'Europe/Moscow' },
    startsAt: partial.startsAt ?? '2027-06-01T15:00:00.000Z',
    endsAt: partial.endsAt ?? new Date(starts + 7200000).toISOString(),
    applicationDeadlineAt: partial.applicationDeadlineAt ?? new Date(starts - 86400000).toISOString(),
    timezone: partial.timezone ?? 'Europe/Moscow',
    capacity: 4, confirmedCount: 1, externalReservedCount: 0, availablePlaces: 3,
    formatKey: 'doubles',
    levelRule: { scaleId: 'ntrp', scaleVersion: 1, allowedLevelIds: ['3.0'] },
    settlement: { mode: 'external' as const, purpose: 'no_trainer_fee' as const, priceMinor: null, currency: null, terms: 'Outside' },
    activityKind: 'regular' as const, trainingDescription: null, trainer: null,
    management: { role: 'owner' as const, createdByMe: true },
  };
  return { ...base, ...partial, management: partial.management ?? base.management } as ManagedGame;
}

function inviteReceipt(gameId: string, invitee = peer): GameInvitation {
  return {
    id: 'inv-1', gameId, status: 'pending', version: 1,
    inviterPublicPlayerId: 'public-a', inviteePublicPlayerId: invitee,
    expiresAt: null, participationId: null,
  };
}

function setup(overrides: {
  managed?: (cursor?: string) => Promise<{ items: ManagedGame[]; nextCursor: string | null }>;
  game?: (id: string) => Promise<Game>;
  send?: (
    packet: InvitationCreatePacket,
    authority: Actor,
    permit: () => boolean,
  ) => Promise<GameInvitation>;
  /** When set, send awaits this before evaluating permit (token/refresh seam). */
  beforePermit?: () => Promise<void>;
  held?: Set<string>;
  clock?: { now: number };
} = {}) {
  const sent: InvitationCreatePacket[] = [];
  const permits: boolean[] = [];
  let keys = 0;
  const held = overrides.held ?? new Set<string>();
  const clock = overrides.clock ?? { now: Date.parse('2026-11-24T10:00:00.000Z') };
  const games = [managed({ id: 'game-open' }), managed({ id: 'game-later', startsAt: '2027-07-01T15:00:00.000Z', applicationDeadlineAt: '2027-06-30T15:00:00.000Z', version: 2 })];
  const owner = new InvitationAuthoringCoordinator({
    managed: async cursor => overrides.managed ? overrides.managed(cursor) : ({ items: cursor ? [] : games, nextCursor: cursor ? null : 'c1' }),
    game: async id => {
      if (overrides.game) return overrides.game(id);
      const row = games.find(g => g.id === id) ?? managed({ id });
      return row;
    },
    send: async (packet, authority, permit) => {
      if (overrides.beforePermit) await overrides.beforePermit();
      const allowed = permit();
      permits.push(allowed);
      if (!allowed) throw new ParticipationError('stale');
      sent.push(packet);
      if (overrides.send) return overrides.send(packet, authority, permit);
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: id => held.has(id),
  }, () => `invite-key-${++keys}xxxxxxxx`, () => clock.now);
  owner.setActor(actor);
  return { owner, sent, permits, held, clock, get keyCount() { return keys; } };
}

test('eligibility helpers mirror accepted-web publish/start/deadline gates', () => {
  const now = Date.parse('2026-11-24T12:00:00.000Z');
  assert.equal(isGameOpenForInvitation({ status: 'published', startsAt: '2026-11-25T12:00:00.000Z', applicationDeadlineAt: '2026-11-24T18:00:00.000Z' }, now), true);
  assert.equal(invitationEligibilityBlockReason({ status: 'draft', startsAt: '2026-11-25T12:00:00.000Z', applicationDeadlineAt: '2026-11-24T18:00:00.000Z' }, now), 'unpublished');
  assert.equal(invitationEligibilityBlockReason({ status: 'published', startsAt: '2026-11-24T11:00:00.000Z', applicationDeadlineAt: '2026-11-24T10:00:00.000Z' }, now), 'started');
  assert.equal(invitationEligibilityBlockReason({ status: 'published', startsAt: '2026-11-25T12:00:00.000Z', applicationDeadlineAt: '2026-11-24T11:00:00.000Z' }, now), 'deadline');
  assert.equal(invitationEligibilityBlockReason({ status: 'published', startsAt: 'bad', applicationDeadlineAt: '2026-11-24T18:00:00.000Z' }, now), 'invalid');
  assert.match(invitationEligibilityNotice('deadline'), /закрыта/);
  assert.equal(nextInvitationEligibilityBoundary([
    { status: 'published', startsAt: '2026-11-25T12:00:00.000Z', applicationDeadlineAt: '2026-11-24T18:00:00.000Z' },
  ], now), Date.parse('2026-11-24T18:00:00.000Z') + 1);
  assert.deepEqual(invitationCreateWire({ inviteePublicPlayerId: peer, expectedGameVersion: 4 }), {
    inviteePublicPlayerId: peer, expectedGameVersion: 4,
  });
});

test('open→load→explicit invite with fresh version; cancel keeps draft surface clear; no auto-send', async () => {
  const s = setup();
  assert.equal(s.sent.length, 0);
  s.owner.open(conversationId, peer);
  await s.owner.load();
  assert.equal(s.owner.getSnapshot().listStatus, 'ready');
  assert.equal(s.owner.getSnapshot().games.length, 2);
  assert.equal(s.owner.getSnapshot().nextCursor, 'c1');
  await s.owner.load(true);
  assert.equal(s.owner.getSnapshot().nextCursor, null);

  await s.owner.invite('game-open');
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.gameId, 'game-open');
  assert.equal(s.sent[0]!.peerId, peer);
  assert.equal(s.sent[0]!.origin.kind, 'direct');
  assert.equal(s.sent[0]!.origin.kind === 'direct' ? s.sent[0]!.origin.conversationId : '', conversationId);
  assert.equal(s.sent[0]!.body.expectedGameVersion, 3);
  assert.equal(s.sent[0]!.body.inviteePublicPlayerId, peer);
  assert.equal(s.owner.getSnapshot().receipt?.id, 'inv-1');
  assert.equal(s.owner.getSnapshot().command, undefined);

  const taken = s.owner.takeReceiptForSurface(conversationId, peer);
  assert.equal(taken?.id, 'inv-1');
  assert.equal(s.owner.getSnapshot().receipt, null);

  s.owner.open(conversationId, peer);
  await s.owner.load();
  s.owner.close();
  assert.equal(s.owner.getSnapshot().surface, null);
  assert.equal(s.sent.length, 1);
});

test('safety-held peer cannot open/send; different peer ignores late receipt', async () => {
  const s = setup({ held: new Set([peer]) });
  s.owner.open(conversationId, peer);
  assert.match(s.owner.getSnapshot().notice ?? '', /недоступно/);
  assert.equal(s.owner.getSnapshot().surface, null);
  await s.owner.load();
  assert.equal(s.owner.getSnapshot().listStatus, 'idle');

  s.held.delete(peer);
  s.owner.open(conversationId, peer);
  await s.owner.load();
  s.held.add(peer);
  await s.owner.invite('game-open');
  assert.equal(s.sent.length, 0);
  assert.match(s.owner.getSnapshot().notice ?? '', /недоступно/);
});

test('interrupted GET/refresh and late receipt after surface close are ignored', async () => {
  const gate = deferred<Game>();
  const s = setup({
    game: async id => gate.promise.then(() => managed({ id, version: 9 })),
  });
  s.owner.open(conversationId, peer);
  await s.owner.load();
  const invite = s.owner.invite('game-open');
  s.owner.close();
  gate.resolve(managed({ id: 'game-open', version: 9 }));
  await invite;
  assert.equal(s.sent.length, 0);
  assert.equal(s.owner.getSnapshot().checking, false);
});

test('#522 lease release cancels pending fresh GET; older release cannot close newer surface; zero sends', async () => {
  const gate = deferred<Game>();
  const s = setup({
    game: async id => gate.promise.then(() => managed({ id, version: 9 })),
  });
  const releaseA = s.owner.open(conversationId, peer);
  await s.owner.load();
  const invite = s.owner.invite('game-open');
  assert.equal(s.owner.getSnapshot().checking, true);
  // Actual exposed lifecycle seam (chooser unmount / blur release), not close() alone.
  releaseA();
  assert.equal(s.owner.getSnapshot().surface, null);
  gate.resolve(managed({ id: 'game-open', version: 9 }));
  await invite;
  assert.equal(s.sent.length, 0);
  assert.equal(s.owner.getSnapshot().checking, false);
  assert.equal(s.owner.getSnapshot().command, undefined);

  const releaseOld = s.owner.open(conversationId, peer);
  const genOld = s.owner.getSnapshot().surface!.surfaceGen;
  const releaseNew = s.owner.open('dm-2', 'peer-public-2');
  const genNew = s.owner.getSnapshot().surface!.surfaceGen;
  assert.notEqual(genOld, genNew);
  releaseOld();
  assert.equal(s.owner.getSnapshot().surface?.surfaceGen, genNew);
  assert.equal(s.owner.getSnapshot().surface?.origin.peerId, 'peer-public-2');
  releaseNew();
  assert.equal(s.owner.getSnapshot().surface, null);
  assert.equal(s.sent.length, 0);
});

test('#522 fresh GET identity mismatch fails closed before mutation; zero sends', async () => {
  const s = setup({
    game: async () => managed({ id: 'game-other', version: 3 }),
  });
  s.owner.open(conversationId, peer);
  await s.owner.load();
  await s.owner.invite('game-open');
  assert.equal(s.sent.length, 0);
  assert.equal(s.owner.getSnapshot().command, undefined);
  assert.equal(s.owner.getSnapshot().checking, false);
  assert.match(s.owner.getSnapshot().notice ?? '', /недоступна/);
});

test('#522 post-token permit: surface end / peer hold cancel initial send; UNKNOWN exact retry retained', async () => {
  const tokenGate = deferred<void>();
  const s = setup({ beforePermit: () => tokenGate.promise });
  s.owner.open(conversationId, peer);
  await s.owner.load();
  const invite = s.owner.invite('game-open');
  await new Promise(r => setImmediate(r));
  assert.equal(s.sent.length, 0);
  assert.equal(s.owner.getSnapshot().command?.status, 'sending');
  s.owner.close();
  tokenGate.resolve();
  await invite;
  assert.equal(s.sent.length, 0);
  assert.equal(s.permits.includes(false), true);
  assert.equal(s.owner.getSnapshot().command, undefined);
  assert.equal(s.owner.getSnapshot().checking, false);

  // Peer hold after token await on a fresh initial send — zero wire, no stranded sending.
  const holdGate = deferred<void>();
  const held = setup({ beforePermit: () => holdGate.promise, held: new Set<string>() });
  held.owner.open(conversationId, peer);
  await held.owner.load();
  const heldInvite = held.owner.invite('game-open');
  await new Promise(r => setImmediate(r));
  held.held.add(peer);
  holdGate.resolve();
  await heldInvite;
  assert.equal(held.sent.length, 0);
  assert.equal(held.owner.getSnapshot().command, undefined);

  // Explicit UNKNOWN: surface may close; deliberate retry keeps exact packet after token seam.
  let phase: 'network' | 'ok' = 'network';
  const retryGate = deferred<void>();
  let gateOpen = false;
  const u = setup({
    beforePermit: async () => { if (gateOpen) await retryGate.promise; },
    send: async (packet) => {
      if (phase === 'network') throw new ParticipationError('network');
      return inviteReceipt(packet.gameId, packet.peerId);
    },
  });
  u.owner.open(conversationId, peer);
  await u.owner.load();
  await u.owner.invite('game-open');
  assert.equal(u.owner.getSnapshot().command?.status, 'unknown');
  const key = u.owner.getSnapshot().command!.packet.key;
  const body = u.owner.getSnapshot().command!.packet.body;
  u.owner.close();
  assert.equal(u.owner.getSnapshot().surface, null);
  assert.equal(u.owner.getSnapshot().command?.status, 'unknown');
  phase = 'ok';
  gateOpen = true;
  const retry = u.owner.retry();
  await new Promise(r => setImmediate(r));
  retryGate.resolve();
  await retry;
  assert.equal(u.sent.length, 2);
  assert.equal(u.sent[1]!.key, key);
  assert.deepEqual(u.sent[1]!.body, body);
});

test('UNKNOWN exact retry same packet; terminal denial clears command; stale 409 refreshes without auto-resend', async () => {
  let phase: 'network' | 'stale' | 'ok' = 'network';
  const s = setup({
    send: async (packet) => {
      if (phase === 'network') throw new ParticipationError('network');
      if (phase === 'stale') throw new ParticipationError('business', 409, 'GAME_VERSION_CHANGED');
      return inviteReceipt(packet.gameId, packet.peerId);
    },
  });
  s.owner.open(conversationId, peer);
  await s.owner.load();
  await s.owner.invite('game-open');
  assert.equal(s.owner.getSnapshot().command?.status, 'unknown');
  assert.equal(s.sent.length, 1);
  const key = s.sent[0]!.key;
  const body = s.sent[0]!.body;

  phase = 'ok';
  await s.owner.retry();
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[1]!.key, key);
  assert.deepEqual(s.sent[1]!.body, body);
  assert.equal(s.owner.getSnapshot().receipt?.gameId, 'game-open');

  phase = 'stale';
  s.owner.open(conversationId, peer);
  await s.owner.load();
  await s.owner.invite('game-open');
  assert.equal(s.owner.getSnapshot().command, undefined);
  assert.match(s.owner.getSnapshot().notice ?? '', /изменилась/);
  assert.equal(s.sent.length, 3);
});

test('same-actor remount restores UNKNOWN; different actor clears private packet', async () => {
  const s = setup({
    send: async () => { throw new ParticipationError('network'); },
  });
  s.owner.open(conversationId, peer);
  await s.owner.load();
  await s.owner.invite('game-open');
  assert.equal(s.owner.getSnapshot().command?.status, 'unknown');
  const packet = s.owner.getSnapshot().command!.packet;

  s.owner.setActor({ actorId: 'A', sessionId: 'session-A', generation: 2 });
  assert.equal(s.owner.getSnapshot().command?.status, 'unknown');
  assert.equal(s.owner.getSnapshot().command?.packet.key, packet.key);
  assert.equal(s.owner.getSnapshot().command?.packet.actor.generation, 2);

  s.owner.setActor({ actorId: 'B', sessionId: 'session-B', generation: 1 });
  assert.equal(s.owner.getSnapshot().command, undefined);
  assert.equal(s.owner.getSnapshot().games.length, 0);
  s.owner.forget();
  assert.equal(s.owner.getSnapshot().actor, null);
});

test('#522 APK45 source wiring: DM chooser, create opt-in (create retained; revoke APK46)', () => {
  const authoring = read('../src/invitation-authoring.ts');
  assert.match(authoring, /InvitationAuthoringCoordinator/);
  assert.match(authoring, /isGameOpenForInvitation/);
  assert.match(authoring, /invitationCreateWire/);
  assert.match(authoring, /releaseSurface/);
  assert.match(authoring, /closeOwnedOrigin/);
  assert.match(authoring, /fresh\.id !== gameId/);
  assert.match(authoring, /permit:\s*\(\)\s*=>\s*boolean/);
  assert.match(authoring, /openNewContact/);
  assert.match(authoring, /kind: 'new-contact'/);
  assert.match(authoring, /mayInitialOrigin/);
  assert.match(authoring, /invitationRouteProgressLabel/);
  assert.match(authoring, /invitationRouteUnknownOwned/);

  const chooser = read('../src/components/invitation-chooser.tsx');
  assert.match(chooser, /Пригласить на игру/);
  assert.match(chooser, /Приглашение не резервирует место/);
  assert.match(chooser, /Отправить приглашение/);
  assert.match(chooser, /Нет предстоящих игр, открытых для приглашений/);
  assert.match(chooser, /nativeAuth\.invitationAuthoring/);
  assert.match(chooser, /\+ Создать новую игру/);
  assert.match(chooser, /const release = owner\.openOrigin\(/);
  assert.match(chooser, /return \(\) => \{\s*opened\.current = false;\s*release\(\);\s*\};/);
  assert.match(chooser, /origin: InvitationOrigin/);

  const messages = read('../src/components/messages.tsx');
  assert.match(messages, /InvitationChooser/);
  assert.match(messages, /Пригласить на игру/);
  assert.match(messages, /canInvite/);
  assert.match(messages, /inviteEligible/);
  assert.match(messages, /inviteEligible = !!direct/);
  assert.doesNotMatch(messages, /inviteEligible = !!direct && \(direct\.requestState === 'pending'/);
  assert.match(messages, /mayOpenDmInvitationChooser/);
  assert.match(messages, /onOpenInviteChooser/);
  assert.match(messages, /isPeerSafetyHeld\(peerId\)/);
  assert.match(messages, /liveInvite\.checking \|\| liveInvite\.command\?\.status === 'sending'/);
  assert.match(messages, /nativeAuth\.invitationAuthoring\.close\(\)/);
  // Ordinary send remains accepted-only; chooser open never calls accept.
  assert.match(messages, /canSend = direct \? direct\.requestState === 'accepted'/);
  assert.doesNotMatch(messages, /onOpenInviteChooser[\s\S]{0,400}act\(resource,\s*'accept'/);
  // P2 QA: outside-chooser sending progress (UNKNOWN retry / tokenrefresh / POST) + focus via kept-mounted visible=
  assert.match(messages, /inviteOutsideProgress/);
  assert.match(messages, /inviteAuthoring\.checking \? 'Проверяем игру…'/);
  assert.match(messages, /inviteAuthoring\.command\?\.status === 'sending' \? 'Отправляем…'/);
  assert.match(messages, /direct && !safetyHeld \? <InvitationChooser/);
  assert.match(messages, /kind: 'direct'/);
  assert.doesNotMatch(messages, /direct && chooser && !safetyHeld/);
  const coordinator = read('../src/messages-coordinator.ts');
  assert.match(coordinator, /mayOpenDmInvitationChooser/);
  assert.doesNotMatch(coordinator, /requestState === 'pending' \|\| detail\.header\.requestState === 'accepted'/);
  assert.match(coordinator, /detail\.header\.peer\.publicPlayerId === context\.peerId/);

  const editor = read('../src/components/contact-editor.tsx');
  assert.match(editor, /Пригласить на игру/);
  assert.match(editor, /InvitationChooser/);
  assert.match(editor, /kind: 'new-contact'/);
  assert.match(editor, /mayInviteFromDirectory/);
  assert.match(editor, /retireDirectoryInviteAuthority/);
  // P2 QA address3: ownership-scoped lease release — never global close from first-contact host.
  assert.match(editor, /closeOwnedOrigin/);
  assert.match(editor, /inviteLeaseRef/);
  assert.match(editor, /releaseOwnedInvite/);
  assert.doesNotMatch(editor, /invitationAuthoring\.close\(\)/);
  assert.match(editor, /type ComponentRef \} from 'react'/);
  // UNKNOWN/progress recovery must render outside the loading-only branch.
  assert.match(editor, /inviteRecovery/);
  assert.ok(editor.indexOf('{inviteRecovery}') < editor.indexOf('Загружаем профиль'));
  // Address4: ContactEditor consumes production route-scoped progress/UNKNOWN seam (not global busy).
  assert.match(editor, /invitationRouteProgressLabel\(inviteAuthoring, target, state\.actor\)/);
  assert.match(editor, /invitationRouteUnknownOwned\(inviteAuthoring, target, state\.actor\)/);
  assert.match(editor, /useFocusEffect\(useCallback\(\(\) => \{[\s\S]*AppState\.addEventListener/);
  assert.doesNotMatch(editor, /inviteAuthoring\.checking \? 'Проверяем игру…'/);

  const contact = read('../src/contact-coordinator.ts');
  assert.match(contact, /mayInviteFromDirectory/);
  assert.match(contact, /retireDirectoryInviteAuthority/);
  assert.match(contact, /radarEntry \|\| this\.radarContext/);

  const auth = read('../src/auth-coordinator.ts');
  assert.match(auth, /InvitationAuthoringCoordinator/);
  assert.match(auth, /this\.invitationAuthoring\.setActor/);
  assert.match(auth, /this\.invitationAuthoring\.forget/);
  assert.match(auth, /createInvitation/);
  assert.match(auth, /mayInitialOrigin/);
  assert.match(auth, /mayInviteFromDirectory/);
  assert.match(auth, /if \(!permit\(\)\) throw new ParticipationError\('stale'\);\s*return deps\.api\.createInvitation/);

  const api = read('../src/native-api.ts');
  assert.match(api, /createInvitation/);
  assert.match(api, /invitationCreateWire/);

  const controller = read('../../api/src/invitations/invitations.controller.ts');
  const createBlock = controller.slice(controller.indexOf('async create('), controller.indexOf('async listForGame('));
  assert.match(createBlock, /requirePrincipalMutation\(request\)/);
  assert.doesNotMatch(createBlock, /requireCookieMutation\(request\)/);
  // APK46: revoke opts into requirePrincipalMutation; organizer list GET remains cookie-only.
  assert.match(controller, /Outgoing GET game invitations remain cookie-only/);
  const revokeBlock = controller.slice(controller.indexOf('async revoke('), controller.length);
  assert.match(revokeBlock, /requirePrincipalMutation\(request\)/);
  assert.doesNotMatch(revokeBlock, /requireCookieMutation\(request\)/);

  assert.equal(JSON.parse(read('../app.json')).expo.android.versionCode, 105);
});

test('#522 directory first-contact: open/load do not send; explicit invite fresh version; cancel keeps surface clear', async () => {
  const viewGeneration = 7;
  const sent: InvitationCreatePacket[] = [];
  const directoryOk = true;
  const owner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => managed({ id, version: 11 }),
    send: async (packet, _authority, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      sent.push(packet);
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: () => false,
    mayInitialOrigin: origin => {
      if (origin.kind !== 'new-contact') return true;
      return directoryOk && origin.peerId === peer && origin.viewGeneration === viewGeneration;
    },
  }, () => 'invite-key-nc-xxxxxxxx', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner.setActor(actor);
  assert.equal(sent.length, 0);
  owner.openNewContact(peer, viewGeneration);
  await owner.load();
  assert.equal(owner.getSnapshot().listStatus, 'ready');
  assert.equal(sent.length, 0);
  await owner.invite('game-open');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.origin.kind, 'new-contact');
  assert.equal(sent[0]!.body.expectedGameVersion, 11);
  assert.equal(sent[0]!.body.inviteePublicPlayerId, peer);
  assert.equal(owner.getSnapshot().receipt?.id, 'inv-1');
  const taken = owner.takeReceiptForOrigin({ kind: 'new-contact', peerId: peer, viewGeneration });
  assert.equal(taken?.id, 'inv-1');
  owner.openNewContact(peer, viewGeneration);
  await owner.load();
  await owner.invite('game-open');
  assert.equal(owner.takeReceiptForOrigin({ kind: 'new-contact', peerId: peer, viewGeneration: 99 }), null);
  assert.equal(owner.takeReceiptForSurface(conversationId, peer), null);
  owner.close();
  assert.equal(owner.getSnapshot().surface, null);
  assert.equal(sent.length, 2);
});

test('#522 address3: old new-contact lease cleanup cannot close newer DM surface; matching lease still retires', async () => {
  const viewGeneration = 5;
  const owner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => managed({ id, version: 2 }),
    send: async (packet, _a, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: () => false,
    mayInitialOrigin: () => true,
  }, () => 'invite-key-lease-xxx', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner.setActor(actor);
  const oldLease = Object.freeze({ kind: 'new-contact' as const, peerId: peer, viewGeneration });
  owner.openNewContact(peer, viewGeneration);
  const oldGen = owner.getSnapshot().surface!.surfaceGen;
  // Newer DM surface (production seam after navigating away from first-contact).
  owner.open(conversationId, peer);
  const dmGen = owner.getSnapshot().surface!.surfaceGen;
  assert.notEqual(oldGen, dmGen);
  assert.equal(owner.getSnapshot().surface?.origin.kind, 'direct');
  // Blurred ContactEditor cleanup with captured first-contact lease must not global-close DM.
  owner.closeOwnedOrigin(oldLease);
  assert.equal(owner.getSnapshot().surface?.surfaceGen, dmGen);
  assert.equal(owner.getSnapshot().surface?.origin.kind, 'direct');
  // Stale other-peer / other-view leases are also no-ops against the live DM.
  owner.closeOwnedOrigin({ kind: 'new-contact', peerId: 'other-peer', viewGeneration });
  owner.closeOwnedOrigin({ kind: 'new-contact', peerId: peer, viewGeneration: viewGeneration + 1 });
  assert.equal(owner.getSnapshot().surface?.surfaceGen, dmGen);
  // Matching live new-contact lease still retires only that surface.
  owner.openNewContact(peer, viewGeneration);
  const ncGen = owner.getSnapshot().surface!.surfaceGen;
  owner.closeOwnedOrigin(oldLease);
  assert.equal(owner.getSnapshot().surface, null);
  assert.notEqual(ncGen, dmGen);
});

test('#522 address4: route-scoped progress seam — A pending not on B; own A under loading; UNKNOWN retry; actor fence', async () => {
  const viewGeneration = 6;
  const otherPeer = 'peer-public-B';
  const gameGate = deferred<ReturnType<typeof managed>>();
  const sendGate = deferred<GameInvitation>();
  const owner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => gameGate.promise.then(() => managed({ id, version: 2 })),
    send: async (packet, _a, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      return sendGate.promise;
    },
    isPeerHeld: () => false,
    mayInitialOrigin: () => true,
  }, () => 'invite-key-scope-xxx', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner.setActor(actor);
  owner.openNewContact(peer, viewGeneration);
  await owner.load();
  const invite = owner.invite('game-open');
  await new Promise(r => setImmediate(r));
  // Checking uses live surface origin — foreign first-contact B must show no progress.
  assert.equal(owner.getSnapshot().checking, true);
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), peer, actor), 'Проверяем игру…');
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), otherPeer, actor), null);
  // Own progress remains addressable while directory projection would be loading (same peer, actor present or not).
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), peer, null), 'Проверяем игру…');
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), peer, { actorId: 'B', sessionId: 'x', generation: 1 }), null);

  gameGate.resolve(managed({ id: 'game-open', version: 2 }));
  await new Promise(r => setImmediate(r));
  assert.equal(owner.getSnapshot().command?.status, 'sending');
  // Sending keys off immutable packet peer/actor — B still blank; own A still visible.
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), peer, actor), 'Отправляем…');
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), otherPeer, actor), null);
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), peer, null), 'Отправляем…');
  assert.equal(invitationRouteProgressLabel(owner.getSnapshot(), peer, { actorId: 'B', sessionId: 'x', generation: 1 }), null);
  sendGate.resolve(inviteReceipt('game-open', peer));
  await invite;

  // UNKNOWN via network reject — closed origin still owns retry for A; B does not.
  const failOwner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => managed({ id, version: 2 }),
    send: async (_p, _a, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      throw new ParticipationError('network');
    },
    isPeerHeld: () => false,
    mayInitialOrigin: () => true,
  }, () => 'invite-key-unk-scope', () => Date.parse('2026-11-24T10:00:00.000Z'));
  failOwner.setActor(actor);
  failOwner.openNewContact(peer, viewGeneration);
  await failOwner.load();
  await failOwner.invite('game-open');
  assert.equal(failOwner.getSnapshot().command?.status, 'unknown');
  failOwner.closeOwnedOrigin({ kind: 'new-contact', peerId: peer, viewGeneration });
  assert.equal(failOwner.getSnapshot().surface, null);
  assert.equal(invitationRouteUnknownOwned(failOwner.getSnapshot(), peer, actor), true);
  assert.equal(invitationRouteUnknownOwned(failOwner.getSnapshot(), otherPeer, actor), false);
  assert.equal(invitationRouteUnknownOwned(failOwner.getSnapshot(), peer, null), true);
  assert.equal(invitationRouteUnknownOwned(failOwner.getSnapshot(), peer, { actorId: 'B', sessionId: 'x', generation: 1 }), false);
  assert.equal(invitationRouteProgressLabel(failOwner.getSnapshot(), peer, actor), null);
  // Actor replacement drops prior packet; route helper must not claim foreign UNKNOWN.
  failOwner.setActor({ actorId: 'B', sessionId: 'session-B', generation: 1 });
  assert.equal(failOwner.getSnapshot().command, undefined);
  assert.equal(invitationRouteUnknownOwned(failOwner.getSnapshot(), peer, { actorId: 'B', sessionId: 'session-B', generation: 1 }), false);

  // ContactEditor must wire the production helpers (source seam, not mirrored predicate).
  const editor = read('../src/components/contact-editor.tsx');
  assert.match(editor, /invitationRouteProgressLabel\(inviteAuthoring, target, state\.actor\)/);
  assert.match(editor, /invitationRouteUnknownOwned\(inviteAuthoring, target, state\.actor\)/);
});

test('#522 address3: UNKNOWN exact retry retained across directory retire→loading (no new-send authority)', async () => {
  const viewGeneration = 4;
  let phase: 'network' | 'ok' = 'network';
  const sent: InvitationCreatePacket[] = [];
  const owner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => managed({ id, version: 2 }),
    send: async (packet, _a, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      sent.push(packet);
      if (phase === 'network') throw new ParticipationError('network');
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: () => false,
    mayInitialOrigin: origin => origin.kind === 'new-contact'
      && origin.viewGeneration === viewGeneration && origin.peerId === peer,
  }, () => 'invite-key-load-unk', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner.setActor(actor);
  owner.openNewContact(peer, viewGeneration);
  await owner.load();
  await owner.invite('game-open');
  assert.equal(owner.getSnapshot().command?.status, 'unknown');
  const key = owner.getSnapshot().command!.packet.key;
  const body = owner.getSnapshot().command!.packet.body;
  // Chooser close + lost directory permit (ContactCoordinator retire → loading) — packet stays.
  owner.closeOwnedOrigin({ kind: 'new-contact', peerId: peer, viewGeneration });
  assert.equal(owner.getSnapshot().surface, null);
  assert.equal(owner.getSnapshot().command?.status, 'unknown');
  assert.equal(owner.getSnapshot().command?.packet.peerId, peer);
  // Exact retry does not require live directory-read / surface authority.
  phase = 'ok';
  await owner.retry();
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.key, key);
  assert.deepEqual(sent[1]!.body, body);
});

test('#522 directory first-contact: deferred fresh GET + permit retirement / same-target reopen → zero POST', async () => {
  const viewGeneration = 3;
  let directoryOk = true;
  const gate = deferred<ReturnType<typeof managed>>();
  const sent: InvitationCreatePacket[] = [];
  const owner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => gate.promise.then(() => managed({ id, version: 5 })),
    send: async (packet, _a, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      sent.push(packet);
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: () => false,
    mayInitialOrigin: origin => origin.kind === 'new-contact' && directoryOk
      && origin.viewGeneration === viewGeneration && origin.peerId === peer,
  }, () => 'invite-key-defer-xxxx', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner.setActor(actor);
  const releaseA = owner.openNewContact(peer, viewGeneration);
  await owner.load();
  const invite = owner.invite('game-open');
  directoryOk = false;
  releaseA();
  gate.resolve(managed({ id: 'game-open', version: 5 }));
  await invite;
  assert.equal(sent.length, 0);
  assert.equal(owner.getSnapshot().command, undefined);

  // Same-target reopen: older release cannot close newer surface; retired permit → zero POST.
  directoryOk = true;
  const tokenGate = deferred<void>();
  const owner2 = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => managed({ id, version: 5 }),
    send: async (packet, _a, permit) => {
      await tokenGate.promise;
      if (!permit()) throw new ParticipationError('stale');
      sent.push(packet);
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: () => false,
    mayInitialOrigin: origin => origin.kind === 'new-contact' && directoryOk
      && origin.viewGeneration === viewGeneration && origin.peerId === peer,
  }, () => 'invite-key-aba-xxxxx', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner2.setActor(actor);
  const releaseOld = owner2.openNewContact(peer, viewGeneration);
  await owner2.load();
  const mid = owner2.invite('game-open');
  await new Promise(r => setImmediate(r));
  const releaseNew = owner2.openNewContact(peer, viewGeneration);
  const genNew = owner2.getSnapshot().surface!.surfaceGen;
  releaseOld();
  assert.equal(owner2.getSnapshot().surface?.surfaceGen, genNew);
  directoryOk = false;
  tokenGate.resolve();
  await mid;
  assert.equal(sent.length, 0);
  releaseNew();
});

test('#522 directory first-contact UNKNOWN: exact retry; closed chooser keeps packet; stale receipt no nav', async () => {
  const viewGeneration = 4;
  let phase: 'network' | 'ok' = 'network';
  const sent: InvitationCreatePacket[] = [];
  const owner = new InvitationAuthoringCoordinator({
    managed: async () => ({ items: [managed({ id: 'game-open' })], nextCursor: null }),
    game: async id => managed({ id, version: 2 }),
    send: async (packet, _a, permit) => {
      if (!permit()) throw new ParticipationError('stale');
      sent.push(packet);
      if (phase === 'network') throw new ParticipationError('network');
      return inviteReceipt(packet.gameId, packet.peerId);
    },
    isPeerHeld: () => false,
    mayInitialOrigin: origin => origin.kind === 'new-contact'
      && origin.viewGeneration === viewGeneration && origin.peerId === peer,
  }, () => 'invite-key-unk-xxxxx', () => Date.parse('2026-11-24T10:00:00.000Z'));
  owner.setActor(actor);
  owner.openNewContact(peer, viewGeneration);
  await owner.load();
  await owner.invite('game-open');
  assert.equal(owner.getSnapshot().command?.status, 'unknown');
  const key = owner.getSnapshot().command!.packet.key;
  const body = owner.getSnapshot().command!.packet.body;
  owner.close();
  assert.equal(owner.getSnapshot().surface, null);
  assert.equal(owner.getSnapshot().command?.status, 'unknown');
  phase = 'ok';
  await owner.retry();
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.key, key);
  assert.deepEqual(sent[1]!.body, body);
  // Receipt without matching live surface must not navigate (surface closed before ACK).
  assert.equal(owner.takeReceiptForOrigin({ kind: 'new-contact', peerId: peer, viewGeneration }), null);
  owner.openNewContact(peer, viewGeneration + 1);
  assert.equal(owner.getSnapshot().receipt, null);
});

const dmActor = { actorId: 'internal-a', sessionId: 'session-a', generation: 1 };
const dmResource = { kind: 'direct' as const, id: 'thread-a' };
const dmCounts = { pendingRequestCount: 0, pendingInvitationCount: 0, dmUnread: 0, gameChatUnread: 0 };
const dmHeader = (overrides: Partial<Conversation> = {}): Conversation => ({
  id: dmResource.id, kind: 'direct', requestState: 'accepted', version: 7,
  peer: { publicPlayerId: 'public-b', displayName: 'Peer' }, role: 'recipient',
  lastMessageSeq: '1', readThroughSeq: '0', unreadCount: 0, ...overrides,
});
const dmMessage = (seq: string): DirectMessage => ({
  id: `m-${seq}`, conversationId: dmResource.id, seq, kind: 'text',
  authorPublicPlayerId: 'public-b', createdAt: '2026-11-14T00:00:00Z', contentState: 'live', text: 'hi',
});
const dmPage: InboxPage = { counts: dmCounts, nextCursor: null, items: [] };
const dmTick = () => new Promise<void>(resolve => setImmediate(resolve));

function setupDm(overrides: Partial<MessagesPort> = {}) {
  let serial = 0;
  const sent: MessagePacket[] = [];
  const port: MessagesPort = {
    inbox: async () => dmPage, counts: async () => dmCounts, identity: async () => 'public-a',
    direct: async () => dmHeader(),
    game: async () => { throw Error('unexpected'); }, members: async () => [],
    invitation: async () => { throw Error('unexpected'); },
    managed: async () => ({ items: [], nextCursor: null }),
    history: async () => ({ items: [dmMessage('1')], nextCursor: null }),
    send: async p => { sent.push(p); return {}; },
    ...overrides,
  };
  const owner = new MessagesCoordinator(port, () => `random-${++serial}`);
  owner.setActor(dmActor);
  return { owner, sent };
}

test('#522 NATIVE68: mayOpenDmInvitationChooser admits any ready readable DM requestState', async () => {
  for (const [requestState, role] of [
    ['pending', 'initiator'],
    ['pending', 'recipient'],
    ['accepted', 'recipient'],
    ['declined', 'recipient'],
    ['expired', 'recipient'],
    ['closed', 'recipient'],
  ] as const) {
    const { owner } = setupDm({ direct: async () => dmHeader({ requestState, role }) });
    owner.focus(dmResource); await dmTick();
    const view = owner.getSnapshot().viewGeneration;
    const life = owner.foregroundLifecycle();
    assert.equal(
      owner.mayOpenDmInvitationChooser({ peerId: 'public-b', conversationId: 'thread-a' }, dmActor, view, life),
      true,
      `${requestState}/${role}`,
    );
  }
});

test('#522 NATIVE68: mayOpenDmInvitationChooser refuses mismatched context', async () => {
  const { owner } = setupDm();
  owner.focus(dmResource); await dmTick();
  const view = owner.getSnapshot().viewGeneration;
  const life = owner.foregroundLifecycle();
  const ctx = { peerId: 'public-b', conversationId: 'thread-a' };
  assert.equal(owner.mayOpenDmInvitationChooser({ ...ctx, peerId: 'other' }, dmActor, view, life), false);
  assert.equal(owner.mayOpenDmInvitationChooser({ ...ctx, conversationId: 'other' }, dmActor, view, life), false);
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, { ...dmActor, generation: 2 }, view, life), false);
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, view + 1, life), false);
});

test('#522 NATIVE68: blur/background retire invite permit; live safety + message pending refuse open path', async () => {
  const { owner } = setupDm({
    send: async () => { throw new Error('network'); },
  });
  owner.focus(dmResource); await dmTick();
  const ctx = { peerId: 'public-b', conversationId: 'thread-a' };
  const view = owner.getSnapshot().viewGeneration;
  const life = owner.foregroundLifecycle();
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, view, life), true);

  owner.setForeground(false);
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, view, life), false);
  owner.setForeground(true); await dmTick();
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, view, life), false);
  const resumedLife = owner.foregroundLifecycle();
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, view, resumedLife), true);

  const beforeBlur = { view: owner.getSnapshot().viewGeneration, life: owner.foregroundLifecycle() };
  owner.focus(null);
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, beforeBlur.view, beforeBlur.life), false);
  owner.focus(dmResource); await dmTick();
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, beforeBlur.view, beforeBlur.life), false);
  assert.equal(
    owner.mayOpenDmInvitationChooser(ctx, dmActor, owner.getSnapshot().viewGeneration, owner.foregroundLifecycle()),
    true,
  );

  // Live safety-held peer: surface refuses open; captured permit also retires via view bump.
  const openView = owner.getSnapshot().viewGeneration;
  const openLife = owner.foregroundLifecycle();
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, openView, openLife), true);
  owner.setPeerSafety('public-b', true, 'thread-a');
  assert.equal(owner.isPeerSafetyHeld('public-b'), true);
  assert.equal(owner.mayOpenDmInvitationChooser(ctx, dmActor, openView, openLife), false);
  owner.setPeerSafety('public-b', false, 'thread-a');
  assert.equal(owner.isPeerSafetyHeld('public-b'), false);

  // Fresh accepted ready DM for UNKNOWN pending — isolate from safety-reread/focus lane race.
  const { owner: pendingOwner } = setupDm({
    send: async () => { throw new Error('network'); },
  });
  pendingOwner.focus(dmResource); await dmTick();
  assert.equal(pendingOwner.getSnapshot().detail?.status, 'ready');
  const pendingHeader = pendingOwner.getSnapshot().detail?.header;
  assert.ok(pendingHeader && 'requestState' in pendingHeader);
  assert.equal(pendingHeader.requestState, 'accepted');
  const pendingView = pendingOwner.getSnapshot().viewGeneration;
  const pendingLife = pendingOwner.foregroundLifecycle();
  assert.equal(pendingOwner.mayOpenDmInvitationChooser(ctx, dmActor, pendingView, pendingLife), true);
  pendingOwner.draft(dmResource, 'keep-draft');
  await pendingOwner.act(dmResource, 'send');
  assert.equal(pendingOwner.getSnapshot().pending['direct:thread-a']?.state, 'unknown');
  assert.equal(pendingOwner.getSnapshot().drafts['direct:thread-a'], 'keep-draft');
  // Coordinator permit may still hold; live snapshot.pending is what press refuses.
  assert.equal(pendingOwner.mayOpenDmInvitationChooser(ctx, dmActor, pendingView, pendingLife), true);
  assert.ok(pendingOwner.getSnapshot().pending['direct:thread-a']);
  assert.equal(pendingOwner.getSnapshot().drafts['direct:thread-a'], 'keep-draft');
});

function publishedContinuationGame(id: string) {
  return {actor,created:{id,status:'published'},creationReference:{id},command:{status:'settled',packet:{kind:'publish',gameId:id,actor}}} as unknown as ManagementSnapshot;
}

test('create continuation binds originating actor, peer and newly created game without automatic send', async () => {
  const s=setup();const origin={kind:'direct' as const,conversationId,peerId:peer};
  s.owner.openOrigin(origin);const token=s.owner.beginCreateContinuation(origin,'old-game');assert.ok(token);
  s.owner.close();assert.equal(s.sent.length,0);
  assert.equal(s.owner.claimCreateContinuation('wrong'),null);
  const next=s.owner.claimCreateContinuation(token);assert.ok(next);assert.equal(next.priorGameId,'old-game');assert.equal(s.owner.claimCreateContinuation(token),null);
  assert.equal(s.owner.bindContinuationGame(token,publishedContinuationGame('old-game')),false);
  const unconfirmed=publishedContinuationGame('game-open');
  assert.equal(s.owner.bindContinuationGame(token,{...unconfirmed,created:{...unconfirmed.created!,status:'draft'}}),false);
  assert.equal(s.owner.bindContinuationGame(token,{...unconfirmed,actor:{...actor,sessionId:'foreign'}}),false);
  assert.equal(s.owner.bindContinuationGame(token,publishedContinuationGame('game-open')),true);
  assert.equal(s.owner.bindContinuationGame(token,publishedContinuationGame('game-later')),false);
  s.owner.openOrigin(next.origin);await s.owner.load();
  await s.owner.invite('game-later');assert.equal(s.sent.length,0);
  await s.owner.invite('game-open');assert.equal(s.sent.length,1);assert.equal(s.sent[0]!.peerId,peer);assert.equal(s.sent[0]!.gameId,'game-open');assert.equal(s.sent[0]!.body.expectedGameVersion,3);
  s.owner.retireCreateContinuation(token);
});

test('create continuation retires on account change, competing origin and stale post-token permit',async()=>{
  const origin={kind:'direct' as const,conversationId,peerId:peer};
  const cancelled=setup();cancelled.owner.openOrigin(origin);const cancelledToken=cancelled.owner.beginCreateContinuation(origin,null)!;cancelled.owner.close();cancelled.owner.claimCreateContinuation(cancelledToken);cancelled.owner.retireCreateContinuation(cancelledToken);assert.equal(cancelled.owner.bindContinuationGame(cancelledToken,publishedContinuationGame('game-open')),false);assert.equal(cancelled.sent.length,0);
  const s=setup();s.owner.openOrigin(origin);
  const superseded=s.owner.beginCreateContinuation(origin,null)!;s.owner.open('other-dm','other-peer');assert.equal(s.owner.claimCreateContinuation(superseded),null);s.owner.openOrigin(origin);
  const token=s.owner.beginCreateContinuation(origin,null)!;s.owner.close();const next=s.owner.claimCreateContinuation(token)!;
  assert.equal(s.owner.bindContinuationGame(token,publishedContinuationGame('game-open')),true);s.owner.openOrigin(next.origin);await s.owner.load();
  s.owner.setActor({...actor,sessionId:'different'});await s.owner.invite('game-open');assert.equal(s.sent.length,0);assert.equal(s.owner.claimCreateContinuation(token),null);
  const gate=deferred<void>(),late=setup({beforePermit:()=>gate.promise});late.owner.openOrigin(origin);const t=late.owner.beginCreateContinuation(origin,null)!;late.owner.close();const c=late.owner.claimCreateContinuation(t)!;late.owner.bindContinuationGame(t,publishedContinuationGame('game-open'));late.owner.openOrigin(c.origin);await late.owner.load();
  const action=late.owner.invite('game-open');await new Promise(done=>setImmediate(done));late.owner.open('other-dm','other-peer');gate.resolve();await action;assert.equal(late.sent.length,0);assert.equal(late.owner.bindContinuationGame(t,publishedContinuationGame('game-open')),false);
});
