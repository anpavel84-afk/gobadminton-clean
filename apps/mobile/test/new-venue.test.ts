import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  NewVenueCoordinator, NewVenueError, NEW_VENUE_COPY, canSubmitNewVenue, emptyNewVenueDraft,
  newVenueWire, parseCreatedVenue, parseDuplicateCandidates, parseNewVenueCoords,
  type NewVenueCreated, type NewVenuePacket,
} from '../src/new-venue.ts';
import type { Venue } from '../src/game-management.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const actor = { actorId: 'actor', sessionId: 'session', generation: 1 };
const cityId = 'a0000000-0000-4000-8000-000000000001';
const venueId = 'b0000000-0000-4000-8000-000000000010';
const otherId = 'b0000000-0000-4000-8000-000000000011';
const timezone = 'Europe/Moscow';

const createdDto = (id = venueId, status: 200 | 201 = 201): NewVenueCreated => ({
  id, name: 'Зал', address: 'Адрес 1', cityId, timezone,
  lifecycleState: 'unverified',
  outcome: status === 200 ? 'reused' : 'created',
});

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, bad) => { resolve = ok; reject = bad; });
  return { promise, resolve, reject };
};

function setup(opts: {
  send?: (packet: NewVenuePacket, permit: () => boolean) => Promise<NewVenueCreated>;
  admit?: (venue: Venue, notice: string, live: () => boolean) => boolean;
} = {}) {
  const sent: NewVenuePacket[] = [];
  const admitted: Array<{ venue: Venue; notice: string }> = [];
  let keySeq = 0;
  const o = new NewVenueCoordinator({
    send: async (packet, _authority, permit) => {
      sent.push(packet);
      if (opts.send) return opts.send(packet, permit);
      if (!permit()) throw new NewVenueError('stale');
      return createdDto();
    },
    admit: (venue, notice, live) => {
      if (opts.admit) return opts.admit(venue, notice, live);
      if (!live()) return false;
      admitted.push({ venue, notice });
      return true;
    },
  }, () => `key-${++keySeq}`);
  o.setActor(actor);
  const release = o.bindView();
  o.setForeground(true);
  return { o, sent, admitted, release };
}

test('#522 NATIVE63/64 source wires: principal createVenue + photo candidate, UI, no confirm-distinct write', () => {
  assert.match(read('../src/auth-coordinator.ts'), /readonly newVenue: NewVenueCoordinator/);
  assert.match(read('../src/auth-coordinator.ts'), /readonly venuePhotoCandidate: VenuePhotoCandidateCoordinator/);
  assert.match(read('../src/auth-coordinator.ts'), /this\.newVenue\.setActor/);
  assert.match(read('../src/auth-coordinator.ts'), /this\.newVenue\.forget/);
  assert.match(read('../src/auth-coordinator.ts'), /createVenue/);
  assert.match(read('../src/native-api.ts'), /createVenue:/);
  assert.match(read('../src/native-api.ts'), /uploadVenuePhotoCandidate/);
  assert.match(read('../src/native-api.ts'), /parseDuplicateCandidates/);
  assert.match(read('../src/game-management.ts'), /admitVenueResult/);
  assert.match(read('../src/components/create-game.tsx'), /NewVenuePanel/);
  assert.match(read('../src/components/create-game.tsx'), /newVenue\.bindView/);
  assert.match(read('../src/components/create-game-controls.tsx'), /Добавить площадку/);
  assert.match(read('../src/components/new-venue.tsx'), /NEW_VENUE_COPY/);
  assert.match(read('../src/components/new-venue.tsx'), /VenuePhotoCandidateField/);
  assert.doesNotMatch(read('../src/new-venue.ts'), /venue-proposals\/confirm-distinct|confirmDistinctToken|confirmDistinct\(/);
  assert.doesNotMatch(read('../src/components/new-venue.tsx'), /venue-proposals\/confirm-distinct|confirmDistinct/);
  assert.doesNotMatch(read('../src/native-api.ts'), /venue-proposals\/confirm-distinct|confirmDistinct/);
  assert.match(read('../../../apps/api/src/venues/venues.controller.ts'),
    /@Post\("venues"\)[\s\S]*requirePrincipalMutation/);
  assert.match(read('../../../packages/contracts/openapi.json'), /"operationId": "createVenue"[\s\S]*"NativeBearer"/);
  assert.match(read('../../../docs/product/NATIVE_UI_BEHAVIOR_CONTRACT.md'), /R-26|NATIVE63|new venue/i);
  assert.match(read('../README.md'), /NATIVE63|NATIVE64|new venue|Новая площадка|photo candidate/i);
});

test('new-venue parsers: coords, wire, 200/201 created, 409 candidates', () => {
  assert.equal(canSubmitNewVenue(emptyNewVenueDraft()), false);
  assert.equal(canSubmitNewVenue({ name: 'A', address: 'B', latitude: '55.7', longitude: '37.6' }), true);
  assert.equal(parseNewVenueCoords('91', '0'), null);
  assert.equal(parseNewVenueCoords('', ''), null);
  assert.equal(parseNewVenueCoords('   ', '37.6'), null);
  assert.equal(parseNewVenueCoords('55.7', '  '), null);
  assert.equal(parseNewVenueCoords('', '0'), null);
  assert.deepEqual(parseNewVenueCoords('0', '0'), { latitude: 0, longitude: 0 });
  assert.deepEqual(parseNewVenueCoords('55.75', '37.62'), { latitude: 55.75, longitude: 37.62 });
  assert.deepEqual(newVenueWire({
    cityId, name: 'Зал', address: 'Адрес', timezone, latitude: 55.75, longitude: 37.62,
  }), {
    cityId, name: 'Зал', address: 'Адрес', timezone, latitude: 55.75, longitude: 37.62,
  });
  const created = parseCreatedVenue({
    id: venueId, name: 'Зал', address: 'Адрес', cityId, timezone,
    lifecycleState: 'unverified', dataStatus: 'unverified', provenance: 'user_submitted',
    latitude: 55.75, longitude: 37.62, identityDiscriminator: '',
  }, cityId, 201);
  assert.equal(created.outcome, 'created');
  assert.equal(parseCreatedVenue({
    id: venueId, name: 'Зал', address: 'Адрес', cityId, timezone, lifecycleState: 'verified',
  }, cityId, 200).outcome, 'reused');
  assert.throws(() => parseCreatedVenue({
    id: venueId, name: 'Зал', address: 'Адрес', cityId, timezone, lifecycleState: 'retired',
  }, cityId, 201), NewVenueError);
  const candidates = parseDuplicateCandidates({
    code: 'VENUE_POSSIBLE_DUPLICATE',
    candidates: [
      { id: venueId, name: 'A', address: '1', cityId, timezone, lifecycleState: 'unverified' },
      { id: otherId, name: 'B', address: '2', cityId, timezone, lifecycleState: 'verified' },
      { id: venueId, name: 'dup', address: '1', cityId, timezone, lifecycleState: 'unverified' },
    ],
  }, cityId);
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0]!.id, venueId);
});

test('new-venue 201 admits into draft; preserves compose fences; no auto publish packet', async () => {
  const { o, sent, admitted, release } = setup();
  assert.equal(o.open({ cityId, timezone }), true);
  o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  await o.submit();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.body.cityId, cityId);
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0]!.venue.id, venueId);
  assert.match(admitted[0]!.notice, /Новая площадка не прошла проверку/);
  assert.equal(o.getSnapshot().mode, 'idle');
  assert.equal(o.getSnapshot().lastAdmittedId, venueId);
  assert.equal(o.getSnapshot().command, undefined);
  release();
});

test('new-venue 200 reused verified admits with truthful selection copy (not new/unverified)', async () => {
  const { o, admitted } = setup({
    send: async (_p, permit) => {
      if (!permit()) throw new NewVenueError('stale');
      return {
        id: venueId, name: 'Зал', address: 'Адрес 1', cityId, timezone,
        lifecycleState: 'verified', outcome: 'reused',
      };
    },
  });
  assert.equal(o.open({ cityId, timezone }), true);
  o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  await o.submit();
  assert.equal(admitted.length, 1);
  assert.doesNotMatch(admitted[0]!.notice, /Новая площадка не прошла проверку/);
  assert.match(admitted[0]!.notice, /Бронирование корта/);
  assert.equal(o.getSnapshot().lastAdmittedId, venueId);
});

test('new-venue 409 shows candidates; explicit select admits; edit returns to compose; no confirm-distinct', async () => {
  const candidate = {
    id: otherId, name: 'Каталог', address: 'Ул. 2', cityId, timezone, lifecycleState: 'unverified' as const,
  };
  const { o, admitted } = setup({
    send: async () => {
      throw new NewVenueError('duplicate', 409, 'VENUE_POSSIBLE_DUPLICATE', [candidate]);
    },
  });
  assert.equal(o.open({ cityId, timezone }), true);
  o.updateDraft({ name: 'Зал 2', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  await o.submit();
  assert.equal(o.getSnapshot().mode, 'duplicate');
  assert.equal(o.getSnapshot().candidates.length, 1);
  assert.equal(o.selectCandidate(otherId), true);
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0]!.venue.id, otherId);
  assert.match(admitted[0]!.notice, /каталога/i);
  assert.equal(o.getSnapshot().mode, 'idle');

  const again = setup({
    send: async () => {
      throw new NewVenueError('duplicate', 409, 'VENUE_POSSIBLE_DUPLICATE', [candidate]);
    },
  });
  again.o.open({ cityId, timezone });
  again.o.updateDraft({ name: 'Зал 2', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  await again.o.submit();
  again.o.editAfterDuplicate();
  assert.equal(again.o.getSnapshot().mode, 'compose');
  assert.equal(again.o.getSnapshot().candidates.length, 0);
});

test('new-venue UNKNOWN holds exact packet; no auto replay; reconcile resends same key', async () => {
  let calls = 0;
  const pending = deferred<NewVenueCreated>();
  const { o, sent } = setup({
    send: async (packet, permit) => {
      calls++;
      if (!permit()) throw new NewVenueError('stale');
      if (calls === 1) throw new NewVenueError('network');
      return createdDto(venueId, 200);
    },
  });
  o.open({ cityId, timezone });
  o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  await o.submit();
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet.key, 'key-1');
  assert.equal(NEW_VENUE_COPY.unknown, o.getSnapshot().notice);
  await o.reconcile();
  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.key, sent[1]!.key);
  assert.equal(o.getSnapshot().mode, 'idle');
  assert.equal(o.getSnapshot().lastAdmittedId, venueId);
  void pending;
});

test('new-venue actor/view/background/context fences retire late admit', async () => {
  const gateBg = deferred<NewVenueCreated>();
  const bg = setup({
    send: async (_p, permit) => {
      if (!permit()) throw new NewVenueError('stale');
      return gateBg.promise;
    },
  });
  bg.o.open({ cityId, timezone });
  bg.o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const workBg = bg.o.submit();
  bg.o.setForeground(false);
  gateBg.resolve(createdDto());
  await workBg;
  assert.equal(bg.admitted.length, 0);
  assert.equal(bg.o.getSnapshot().command?.status, 'unknown');

  const gateView = deferred<NewVenueCreated>();
  const view = setup({
    send: async (_p, permit) => {
      if (!permit()) throw new NewVenueError('stale');
      return gateView.promise;
    },
  });
  view.o.open({ cityId, timezone });
  view.o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const workView = view.o.submit();
  view.release();
  gateView.resolve(createdDto());
  await workView;
  assert.equal(view.admitted.length, 0);
  assert.equal(view.o.getSnapshot().command?.status, 'unknown');
  assert.equal(view.o.getSnapshot().cityId, cityId);
  assert.equal(view.o.getSnapshot().timezone, timezone);
});

test('new-venue navigate-away UNKNOWN: refocus explicit reconcile; changed context refuses without discard/auto-resend', async () => {
  const gate = deferred<NewVenueCreated>();
  let calls = 0;
  const { o, sent, admitted, release } = setup({
    send: async (_p, permit) => {
      calls++;
      if (calls === 1) return gate.promise;
      if (!permit()) throw new NewVenueError('stale');
      return createdDto(venueId, 200);
    },
  });
  o.bumpContext(`${cityId}:actor:session:1`);
  o.open({ cityId, timezone });
  o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const pending = o.submit();
  assert.equal(o.getSnapshot().command?.status, 'sending');
  const packetKey = o.getSnapshot().command!.packet.key;
  const packetBody = { ...o.getSnapshot().command!.packet.body };
  release();
  gate.resolve(createdDto());
  await pending;
  assert.equal(admitted.length, 0);
  assert.equal(o.getSnapshot().command?.status, 'unknown');
  assert.equal(o.getSnapshot().command?.packet.key, packetKey);
  assert.deepEqual(o.getSnapshot().command?.packet.body, packetBody);
  assert.equal(o.getSnapshot().cityId, cityId);
  assert.equal(o.getSnapshot().timezone, timezone);
  assert.equal(calls, 1);

  // Same create-game identity remount — no spurious fence; explicit reconcile recovers.
  o.bumpContext(`${cityId}:actor:session:1`);
  const refocus = o.bindView();
  o.setForeground(true);
  await o.reconcile();
  assert.equal(calls, 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.key, sent[1]!.key);
  assert.deepEqual(sent[1]!.body, packetBody);
  assert.equal(admitted.length, 1);
  assert.equal(o.getSnapshot().command, undefined);
  refocus();

  // Fresh UNKNOWN then changed city/session — refuse, keep packet, no auto resend.
  const gate2 = deferred<NewVenueCreated>();
  calls = 0;
  const again = setup({
    send: async (_p, permit) => {
      calls++;
      if (calls === 1) return gate2.promise;
      if (!permit()) throw new NewVenueError('stale');
      return createdDto();
    },
  });
  again.o.bumpContext(`${cityId}:actor:session:1`);
  again.o.open({ cityId, timezone });
  again.o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const pending2 = again.o.submit();
  const heldKey = again.o.getSnapshot().command!.packet.key;
  again.release();
  gate2.resolve(createdDto());
  await pending2;
  assert.equal(again.o.getSnapshot().command?.status, 'unknown');
  const otherCity = 'a0000000-0000-4000-8000-000000000099';
  again.o.bumpContext(`${otherCity}:actor:session:1`);
  const refocus2 = again.o.bindView();
  again.o.setForeground(true);
  const before = calls;
  await again.o.reconcile();
  assert.equal(calls, before, 'changed context must not resend');
  assert.equal(again.o.getSnapshot().command?.status, 'unknown');
  assert.equal(again.o.getSnapshot().command?.packet.key, heldKey);
  assert.equal(again.admitted.length, 0);
  // Must not rewrite live/state city to packet city to bypass the fence.
  assert.equal(again.o.getSnapshot().cityId, cityId);
  refocus2();
});

test('new-venue 401/422 definite refuse; draft fields stay editable', async () => {
  for (const err of [
    new NewVenueError('authority', 401),
    new NewVenueError('business', 422, 'VENUE_INPUT_INVALID'),
  ]) {
    const { o } = setup({ send: async () => { throw err; } });
    o.open({ cityId, timezone });
    o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
    await o.submit();
    assert.equal(o.getSnapshot().command, undefined);
    assert.equal(o.getSnapshot().mode, 'compose');
    assert.equal(o.getSnapshot().draft.name, 'Зал');
    assert.ok(o.getSnapshot().notice);
  }
});

test('new-venue overlap: blur UNKNOWN + explicit same-packet resend; retired completion cannot corrupt newer attempt', async () => {
  // request1 still unresolved when blur→UNKNOWN→refocus reconcile starts request2 (exact packet).
  const gate1 = deferred<NewVenueCreated>();
  const gate2 = deferred<NewVenueCreated>();
  let calls = 0;
  const { o, sent, admitted, release } = setup({
    send: async (_p, permit) => {
      calls++;
      if (calls === 1) return gate1.promise;
      if (!permit()) throw new NewVenueError('stale');
      return gate2.promise;
    },
  });
  o.bumpContext(`${cityId}:actor:session:1`);
  o.open({ cityId, timezone });
  o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const work1 = o.submit();
  assert.equal(o.getSnapshot().command?.status, 'sending');
  const packetKey = o.getSnapshot().command!.packet.key;
  const packetBody = { ...o.getSnapshot().command!.packet.body };
  release();
  assert.equal(o.getSnapshot().command?.status, 'unknown');

  o.bumpContext(`${cityId}:actor:session:1`);
  const refocus = o.bindView();
  o.setForeground(true);
  const work2 = o.reconcile();
  assert.equal(o.getSnapshot().command?.status, 'sending');
  assert.equal(o.getSnapshot().command?.packet.key, packetKey);
  assert.deepEqual(o.getSnapshot().command?.packet.body, packetBody);
  assert.equal(calls, 2);
  assert.equal(sent[0]!.key, sent[1]!.key);

  // Old success must not holdIfRetired the newer sending → UNKNOWN.
  gate1.resolve(createdDto(venueId, 201));
  await work1;
  assert.equal(o.getSnapshot().command?.status, 'sending');
  assert.equal(o.getSnapshot().command?.packet.key, packetKey);
  assert.equal(admitted.length, 0);

  gate2.resolve(createdDto(venueId, 200));
  await work2;
  assert.equal(admitted.length, 1);
  assert.equal(o.getSnapshot().command, undefined);
  assert.equal(o.getSnapshot().lastAdmittedId, venueId);
  refocus();

  // Same overlap, old stale/error must not clear newer sending; request2 ambiguous → UNKNOWN retained.
  const stale1 = deferred<NewVenueCreated>();
  const amb2 = deferred<NewVenueCreated>();
  calls = 0;
  const again = setup({
    send: async (_p, permit) => {
      calls++;
      if (calls === 1) return stale1.promise;
      if (!permit()) throw new NewVenueError('stale');
      return amb2.promise;
    },
  });
  again.o.bumpContext(`${cityId}:actor:session:1`);
  again.o.open({ cityId, timezone });
  again.o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const pending1 = again.o.submit();
  const heldKey = again.o.getSnapshot().command!.packet.key;
  again.release();
  again.o.bumpContext(`${cityId}:actor:session:1`);
  const refocus2 = again.o.bindView();
  again.o.setForeground(true);
  const pending2 = again.o.reconcile();
  assert.equal(again.o.getSnapshot().command?.status, 'sending');
  assert.equal(calls, 2);

  stale1.reject(new NewVenueError('stale'));
  await pending1;
  assert.equal(again.o.getSnapshot().command?.status, 'sending', 'old stale must not clear newer sending');
  assert.equal(again.o.getSnapshot().command?.packet.key, heldKey);
  assert.equal(again.admitted.length, 0);

  amb2.reject(new NewVenueError('network'));
  await pending2;
  assert.equal(again.o.getSnapshot().command?.status, 'unknown');
  assert.equal(again.o.getSnapshot().command?.packet.key, heldKey);
  assert.equal(NEW_VENUE_COPY.unknown, again.o.getSnapshot().notice);
  assert.equal(again.admitted.length, 0);
  refocus2();

  // Reverse completion order: request2 admits first; late request1 success must not reopen/overwrite.
  const late1 = deferred<NewVenueCreated>();
  const early2 = deferred<NewVenueCreated>();
  calls = 0;
  const reverse = setup({
    send: async (_p, permit) => {
      calls++;
      if (calls === 1) return late1.promise;
      if (!permit()) throw new NewVenueError('stale');
      return early2.promise;
    },
  });
  reverse.o.bumpContext(`${cityId}:actor:session:1`);
  reverse.o.open({ cityId, timezone });
  reverse.o.updateDraft({ name: 'Зал', address: 'Адрес', latitude: '55.75', longitude: '37.62' });
  const r1 = reverse.o.submit();
  reverse.release();
  reverse.o.bumpContext(`${cityId}:actor:session:1`);
  const refocus3 = reverse.o.bindView();
  reverse.o.setForeground(true);
  const r2 = reverse.o.reconcile();
  early2.resolve(createdDto(venueId, 200));
  await r2;
  assert.equal(reverse.admitted.length, 1);
  assert.equal(reverse.o.getSnapshot().command, undefined);
  assert.equal(reverse.o.getSnapshot().lastAdmittedId, venueId);
  late1.resolve(createdDto(otherId, 201));
  await r1;
  assert.equal(reverse.admitted.length, 1, 'late retired success must not admit again');
  assert.equal(reverse.o.getSnapshot().lastAdmittedId, venueId);
  assert.equal(reverse.o.getSnapshot().command, undefined);
  refocus3();
});
