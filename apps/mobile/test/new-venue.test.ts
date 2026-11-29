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

test('#522 NATIVE63 source wires: principal createVenue, UI, contract, no confirm-distinct write', () => {
  assert.match(read('../src/auth-coordinator.ts'), /readonly newVenue: NewVenueCoordinator/);
  assert.match(read('../src/auth-coordinator.ts'), /this\.newVenue\.setActor/);
  assert.match(read('../src/auth-coordinator.ts'), /this\.newVenue\.forget/);
  assert.match(read('../src/auth-coordinator.ts'), /createVenue/);
  assert.match(read('../src/native-api.ts'), /createVenue:/);
  assert.match(read('../src/native-api.ts'), /parseDuplicateCandidates/);
  assert.match(read('../src/game-management.ts'), /admitVenueResult/);
  assert.match(read('../src/components/create-game.tsx'), /NewVenuePanel/);
  assert.match(read('../src/components/create-game.tsx'), /newVenue\.bindView/);
  assert.match(read('../src/components/create-game-controls.tsx'), /Добавить площадку/);
  assert.match(read('../src/components/new-venue.tsx'), /NEW_VENUE_COPY/);
  assert.doesNotMatch(read('../src/new-venue.ts'), /venue-proposals\/confirm-distinct|confirmDistinctToken|confirmDistinct\(/);
  assert.doesNotMatch(read('../src/components/new-venue.tsx'), /venue-proposals\/confirm-distinct|confirmDistinct/);
  assert.doesNotMatch(read('../src/native-api.ts'), /venue-proposals\/confirm-distinct|confirmDistinct/);
  assert.match(read('../../../apps/api/src/venues/venues.controller.ts'),
    /@Post\("venues"\)[\s\S]*requirePrincipalMutation/);
  assert.match(read('../../../packages/contracts/openapi.json'), /"operationId": "createVenue"[\s\S]*"NativeBearer"/);
  assert.match(read('../../../docs/product/NATIVE_UI_BEHAVIOR_CONTRACT.md'), /R-26|NATIVE63|new venue/i);
  assert.match(read('../README.md'), /NATIVE63|new venue|Новая площадка/i);
});

test('new-venue parsers: coords, wire, 200/201 created, 409 candidates', () => {
  assert.equal(canSubmitNewVenue(emptyNewVenueDraft()), false);
  assert.equal(canSubmitNewVenue({ name: 'A', address: 'B', latitude: '55.7', longitude: '37.6' }), true);
  assert.equal(parseNewVenueCoords('91', '0'), null);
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
  assert.match(admitted[0]!.notice, /не прошла проверку|бронирование/i);
  assert.equal(o.getSnapshot().mode, 'idle');
  assert.equal(o.getSnapshot().lastAdmittedId, venueId);
  assert.equal(o.getSnapshot().command, undefined);
  release();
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
