import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import {
  VenuePhotoCandidateCoordinator, VenuePhotoCandidateError, VENUE_CANDIDATE_COPY,
  VENUE_CANDIDATE_RIGHTS, admitCandidateUpload, candidateEvidenceHeaders, emptyCandidateEvidence,
  isCandidateEvidence, isVenuePhotoCandidate, parseVenuePhotoCandidate,
  type CandidateEvidence, type VenuePhotoCandidate, type VenuePhotoCandidatePacket,
} from '../src/venue-photo-candidate.ts';
import type { AvatarDerivative } from '../src/profile-avatar.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const actor = { actorId: 'actor', sessionId: 'session', generation: 1 };
const venueId = 'b0000000-0000-4000-8000-000000000010';
const candidateId = 'c0000000-0000-4000-8000-000000000020';

const evidence = (): CandidateEvidence => Object.freeze({
  creditKind: 'photo' as const,
  creditText: 'Фото: Автор Тест',
  creditUrl: 'https://example.com/credit',
  sourceUrl: 'https://example.com/source',
  permissionBasis: 'Собственные права автора на публикацию',
  sourceAuthor: 'Автор Тест',
});

const derivative = (): AvatarDerivative => Object.freeze({
  mime: 'image/png' as const,
  bytes: new Uint8Array([1, 2, 3, 4]),
});

const receipt = (status: VenuePhotoCandidate['status'] = 'awaiting_review'): VenuePhotoCandidate => Object.freeze({
  id: candidateId,
  venueId,
  status,
  version: status === 'awaiting_review' ? 1 : 2,
  width: 1200 as const,
  height: 400 as const,
  evidence: evidence(),
  previewPath: status === 'awaiting_review' ? `/v1/me/venue-photo-candidates/${candidateId}/content` : null,
});

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, bad) => { resolve = ok; reject = bad; });
  return { promise, resolve, reject };
};

function setup(opts: {
  upload?: (packet: VenuePhotoCandidatePacket, permit: () => boolean) => Promise<VenuePhotoCandidate>;
  status?: (id: string, permit: () => boolean) => Promise<VenuePhotoCandidate>;
  content?: (candidate: VenuePhotoCandidate, permit: () => boolean) => Promise<Uint8Array>;
  withdraw?: (id: string, key: string, permit: () => boolean) => Promise<VenuePhotoCandidate>;
} = {}) {
  const uploaded: VenuePhotoCandidatePacket[] = [];
  let keySeq = 0;
  const o = new VenuePhotoCandidateCoordinator({
    upload: async (packet, _authority, permit) => {
      uploaded.push(packet);
      if (opts.upload) return opts.upload(packet, permit);
      if (!permit()) throw new VenuePhotoCandidateError('network');
      return receipt();
    },
    status: async (id, _authority, permit) => {
      if (opts.status) return opts.status(id, permit);
      if (!permit()) throw new VenuePhotoCandidateError('network');
      return receipt();
    },
    content: async (candidate, _authority, permit) => {
      if (opts.content) return opts.content(candidate, permit);
      if (!permit()) throw new VenuePhotoCandidateError('network');
      return new Uint8Array([137, 80, 78, 71]);
    },
    withdraw: async (id, key, _authority, permit) => {
      if (opts.withdraw) return opts.withdraw(id, key, permit);
      if (!permit()) throw new VenuePhotoCandidateError('network');
      return receipt('withdrawn');
    },
  }, () => `photo-key-${++keySeq}`);
  o.setActor(actor);
  o.bumpHost('city:new');
  const release = o.bindView();
  o.setForeground(true);
  return { o, uploaded, release };
}

function confirmPrepared(o: VenuePhotoCandidateCoordinator) {
  o.setPrepared(derivative());
  o.updateEvidence(evidence());
  o.setRights(true);
  assert.equal(o.confirm(), true);
}

async function waitUntil(
  o: VenuePhotoCandidateCoordinator,
  pred: (s: ReturnType<VenuePhotoCandidateCoordinator['getSnapshot']>) => boolean,
  label: string,
  turns = 80,
) {
  for (let i = 0; i < turns; i++) {
    if (pred(o.getSnapshot())) return;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok(pred(o.getSnapshot()), label + ' got ' + o.getSnapshot().stage);
}

async function waitStage(o: VenuePhotoCandidateCoordinator, stage: string) {
  await waitUntil(o, s => s.stage === stage, `stage=${stage}`);
}

test('#522 NATIVE64 wires: principal photo-candidate routes, UI, no game-cover coupling', () => {
  assert.match(read('../src/auth-coordinator.ts'), /readonly venuePhotoCandidate: VenuePhotoCandidateCoordinator/);
  assert.match(read('../src/auth-coordinator.ts'), /submitForVenue/);
  assert.match(read('../src/auth-coordinator.ts'), /afterCreate/);
  assert.match(read('../src/native-api.ts'), /uploadVenuePhotoCandidate/);
  assert.match(read('../src/native-api.ts'), /venuePhotoCandidateStatus/);
  assert.match(read('../src/native-api.ts'), /venuePhotoCandidateContent/);
  assert.match(read('../src/native-api.ts'), /withdrawVenuePhotoCandidate/);
  assert.match(read('../src/components/new-venue.tsx'), /VenuePhotoCandidateField/);
  assert.match(read('../src/components/venue-photo-candidate.tsx'), /VENUE_CANDIDATE_COPY/);
  assert.match(read('../src/venue-photo-candidate-runtime.ts'), /prepareOwnCoverDerivative/);
  assert.doesNotMatch(read('../src/venue-photo-candidate.ts'), /gameCover|mutateGameCover|GAME_COVER/);
  assert.doesNotMatch(read('../src/venue-photo-candidate.ts'), /comment-photo|PHOTO_RIGHTS|comment_attachment/);
  assert.match(read('../../../apps/api/src/venues/venue-photo-candidates.ts'), /requirePrincipalMutation/);
  assert.match(read('../../../packages/contracts/openapi.json'), /uploadOwnVenuePhotoCandidate[\s\S]*NativeBearer/);
});

test('evidence + receipt parsers match accepted web contract', () => {
  assert.equal(isCandidateEvidence(evidence()), true);
  assert.equal(isCandidateEvidence({ ...evidence(), creditText: 'bad' }), false);
  assert.equal(isCandidateEvidence({ ...evidence(), creditUrl: 'http://insecure.example' }), false);
  assert.equal(isCandidateEvidence({ ...evidence(), permissionBasis: 'ok' }), false);
  assert.equal(isVenuePhotoCandidate(receipt(), venueId, candidateId), true);
  assert.equal(isVenuePhotoCandidate({ ...receipt(), previewPath: null }, venueId), false);
  assert.equal(isVenuePhotoCandidate(receipt('withdrawn'), venueId), true);
  assert.equal(parseVenuePhotoCandidate(receipt('withdrawn'), venueId).previewPath, null);
  assert.equal(admitCandidateUpload(derivative()).mime, 'image/png');
  assert.throws(() => admitCandidateUpload({ mime: 'image/png', bytes: new Uint8Array(0) }));
  const headers = candidateEvidenceHeaders(evidence());
  assert.equal(headers['X-Photo-Rights'], VENUE_CANDIDATE_RIGHTS);
  assert.equal(headers['X-Gallery-Credit-Text'], encodeURIComponent('Фото: Автор Тест'));
  assert.deepEqual(emptyCandidateEvidence().creditKind, 'photo');
});

test('confirm then submitForVenue uploads once with exact key; 404 keeps venue; no auto replay', async () => {
  const gate = deferred<VenuePhotoCandidate>();
  const { o, uploaded } = setup({
    upload: async (packet, permit) => {
      if (!permit()) throw new VenuePhotoCandidateError('network');
      assert.equal(packet.venueId, venueId);
      assert.equal(packet.key, 'photo-key-1');
      return gate.promise;
    },
  });
  confirmPrepared(o);
  assert.equal(o.getSnapshot().stage, 'confirmed');
  o.submitForVenue(venueId);
  assert.equal(o.getSnapshot().stage, 'sending');
  assert.equal(o.getSnapshot().canonicalVenueId, venueId);
  gate.resolve(receipt());
  await waitStage(o, 'settled');
  assert.equal(uploaded.length, 1);
  assert.equal(o.getSnapshot().receipt?.status, 'awaiting_review');

  const failed = setup({
    upload: async () => { throw new VenuePhotoCandidateError('business', 404, 'PHOTO_CANDIDATE_UNAVAILABLE'); },
  });
  confirmPrepared(failed.o);
  failed.o.submitForVenue(venueId);
  await waitStage(failed.o, 'failed');
  assert.equal(failed.o.getSnapshot().notice, VENUE_CANDIDATE_COPY.unavailable);
  assert.equal(failed.o.getSnapshot().canonicalVenueId, venueId);
});

test('UNKNOWN holds exact packet; retry reuses key; actor/host fence hides private state', async () => {
  const gate = deferred<VenuePhotoCandidate>();
  let calls = 0;
  const { o, uploaded } = setup({
    upload: async (packet, permit) => {
      calls++;
      if (!permit()) throw new VenuePhotoCandidateError('network');
      if (calls === 1) return gate.promise;
      return receipt();
    },
  });
  confirmPrepared(o);
  o.submitForVenue(venueId);
  gate.reject(new VenuePhotoCandidateError('network'));
  await waitStage(o, 'unknown');
  assert.equal(uploaded[0]?.key, 'photo-key-1');
  o.retry();
  await waitStage(o, 'settled');
  assert.equal(uploaded.length, 2);
  assert.equal(uploaded[1]?.key, 'photo-key-1');

  o.bumpHost('other-city:new');
  assert.equal(o.getSnapshot().stage, 'empty');
  assert.equal(o.getSnapshot().receipt, null);
  assert.equal(o.getSnapshot().canonicalVenueId, '');
});

test('withdraw pending uses frozen key; selectCandidate path must not auto-upload', async () => {
  let withdrawKey = '';
  const { o } = setup({
    upload: async () => receipt(),
    withdraw: async (_id, key) => {
      withdrawKey = key;
      return receipt('withdrawn');
    },
  });
  confirmPrepared(o);
  o.submitForVenue(venueId);
  await waitStage(o, 'settled');
  o.withdraw();
  await waitUntil(o, s => s.receipt?.status === 'withdrawn', 'withdrawn');
  const firstKey = withdrawKey;
  o.retry(); // stage settled, not unknown — no-op
  assert.equal(withdrawKey, firstKey);

  // 409 catalog select never calls afterCreate in NewVenueCoordinator — photo stays without venue.
  const idle = setup();
  confirmPrepared(idle.o);
  assert.equal(idle.o.getSnapshot().canonicalVenueId, '');
  assert.equal(idle.uploaded.length, 0);
});

test('new-venue afterCreate wires submitForVenue only after POST admit', () => {
  const newVenue = read('../src/new-venue.ts');
  assert.match(newVenue, /afterCreate\?/);
  assert.match(newVenue, /this\.port\.afterCreate\?\.\(created, admitLive\)/);
  assert.doesNotMatch(newVenue, /selectCandidate[\s\S]{0,400}afterCreate/);
  const auth = read('../src/auth-coordinator.ts');
  assert.match(auth, /afterCreate: \(created, live\) => \{[\s\S]*submitForVenue\(created\.id\)/);
});

test('#522 repair1: local permit survives AppState; host/actor retire; deferred prepare cannot revive', async () => {
  const { o, release } = setup();
  const permit = o.captureLocalPermit();
  assert.ok(permit);
  assert.equal(o.localPermitPending(permit!), true);
  assert.equal(o.localPermitLive(permit!), true);

  o.setForeground(false);
  assert.equal(o.localPermitPending(permit!), true, 'OS picker may background without retiring pending');
  assert.equal(o.localPermitLive(permit!), false);
  o.setForeground(true);
  assert.equal(o.localPermitLive(permit!), true);

  o.markPreparing(permit!);
  assert.equal(o.getSnapshot().stage, 'preparing');
  const gate = deferred<void>();
  void gate.promise.then(() => {
    o.setPrepared(derivative(), false, permit!);
  });
  o.bumpHost('other-city:new');
  gate.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(o.getSnapshot().stage, 'empty');
  assert.equal(o.getSnapshot().prepared, null);
  assert.equal(o.localPermitPending(permit!), false);

  const settled = o.captureLocalPermit();
  assert.ok(settled);
  o.markPreparing(settled!);
  o.setPrepared(derivative(), false, settled!);
  assert.equal(o.getSnapshot().stage, 'prepared');
  o.setPrepared(derivative(), false, settled!);
  assert.equal(o.getSnapshot().stage, 'prepared', 'prepared stage stays settled for same permit');

  const beforeActor = o.captureLocalPermit()!;
  o.setActor({ actorId: 'other', sessionId: 'session-2', generation: 2 });
  const releaseCurrent = o.bindView();
  o.setForeground(true);
  o.setPrepared(derivative(), false, beforeActor);
  assert.equal(o.getSnapshot().prepared, null);
  assert.equal(o.localPermitPending(beforeActor), false);

  release();
  assert.ok(o.captureLocalPermit(), 'retired host release must not retire the current bound host');
  releaseCurrent();
  const afterRelease = o.captureLocalPermit();
  assert.equal(afterRelease, null);
});
