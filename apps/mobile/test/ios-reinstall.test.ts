import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { IOS_INSTALL_MARKER, createReinstallGuard, guardSessionStore } from '../src/ios-reinstall.ts';
import type { ReinstallGuardDeps } from '../src/ios-reinstall.ts';
import { AuthCoordinator } from '../src/auth-coordinator.ts';
import { createNativeApi } from '../src/native-api.ts';
import { SECURE_AUTH_KEY } from '../src/native-auth-protocol.ts';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function fakes(os: string, marker: boolean, overrides: (calls: string[]) => Partial<ReinstallGuardDeps> = () => ({})) {
  const calls: string[] = [];
  let present = marker;
  const deps: ReinstallGuardDeps = {
    os,
    markerExists: () => { calls.push('exists'); return present; },
    writeMarker: async () => { calls.push('write'); present = true; },
    deleteSession: async () => { calls.push('delete'); },
    ...overrides(calls),
  };
  return { guard: createReinstallGuard(deps), calls };
}

test('iOS fresh install: marker absent deletes the stored session, then writes the marker once', async () => {
  const { guard, calls } = fakes('ios', false);
  await guard();
  assert.deepEqual(calls, ['exists', 'delete', 'write']);
});

test('iOS existing install: marker present leaves the stored session untouched', async () => {
  const { guard, calls } = fakes('ios', true);
  await guard();
  assert.deepEqual(calls, ['exists']);
});

test('Android (and any non-iOS platform) is a no-op that never touches marker or store', async () => {
  for (const os of ['android', 'web']) {
    const { guard, calls } = fakes(os, false);
    await guard();
    await guard();
    assert.deepEqual(calls, []);
  }
});

test('guard is memoised: concurrent and later calls share one run', async () => {
  const { guard, calls } = fakes('ios', false);
  const first = guard();
  assert.equal(guard(), first);
  await Promise.all([first, guard()]);
  await guard();
  assert.deepEqual(calls, ['exists', 'delete', 'write']);
});

test('marker write failure resolves without throwing after the delete', async () => {
  const { guard, calls } = fakes('ios', false, log => ({ writeMarker: () => { log.push('write'); throw new Error('read-only'); } }));
  await guard();
  assert.deepEqual(calls, ['exists', 'delete', 'write']);
});

test('unreadable marker fails closed by deleting the stored session', async () => {
  const unreadable = fakes('ios', true, log => ({ markerExists: () => { log.push('exists'); throw new Error('no fs'); } }));
  await unreadable.guard();
  assert.deepEqual(unreadable.calls, ['exists', 'delete', 'write']);
});

test('failed Keychain deletion blocks production store/coordinator access; a later confirmed deletion can recover', async () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  const calls: string[] = [];
  let marker = false;
  let unlocked = false;
  let rejectDelete: (error: Error) => void = () => { throw new Error('delete not started'); };
  const oldEnvelope = JSON.stringify({ version: 1, generation: 'g'.repeat(43), returnPath: null, session: {
    refreshToken: 'r'.repeat(43), sessionId: 'old-session', actorId: 'old-actor',
    refreshExpiresAt: new Date(now + 604800000).toISOString(),
    refreshAbsoluteExpiresAt: new Date(now + 2592000000).toISOString(),
  } });
  let stored: string | null = oldEnvelope;
  const guard = createReinstallGuard({
    os: 'ios',
    markerExists: () => { calls.push('exists'); return marker; },
    deleteSession: async () => {
      calls.push('delete');
      if (!unlocked) await new Promise<void>((_resolve, reject) => { rejectDelete = reject; });
      stored = null;
    },
    writeMarker: () => { calls.push('marker'); marker = true; },
  });
  // The actual auth-runtime adapter, with synthetic Keychain/HTTP only.
  const store = guardSessionStore(guard, {
    getItem: async () => { calls.push('read'); return stored; },
    setItem: async (_key, value) => { calls.push('write'); stored = value; },
  });
  const api = createNativeApi(async url => {
    const path = String(url).replace('https://dev.gobadminton.ru/v1', '');
    calls.push(path);
    return new Response(JSON.stringify(path === '/me' ? {
      id: 'old-actor', displayName: 'Synthetic account', locale: 'ru', linkedProviders: ['vk'],
      session: { id: 'old-session', audience: 'consumer_native', transport: 'bearer' },
    } : {
      accessToken: 'a'.repeat(43), refreshToken: 'b'.repeat(43), tokenType: 'Bearer', expiresIn: 600,
      refreshExpiresAt: new Date(now + 604800000).toISOString(),
      refreshAbsoluteExpiresAt: new Date(now + 2592000000).toISOString(), sessionId: 'old-session',
    }));
  });
  const coordinator = () => new AuthCoordinator({ api, store, random: () => 'n'.repeat(43),
    challenge: async () => 'c'.repeat(43), now: () => now });
  const auth = coordinator();
  const first = guard();
  assert.equal(guard(), first);
  const pending = Promise.allSettled([
    auth.hydrate(), store.getItem(SECURE_AUTH_KEY), store.setItem(SECURE_AUTH_KEY, 'replacement'), first,
  ]);
  await Promise.resolve();
  assert.deepEqual(calls, ['exists', 'delete'], 'no store access while deletion is in flight');
  rejectDelete(new Error('Keychain locked'));
  assert.deepEqual((await pending).map(result => result.status), ['fulfilled', 'rejected', 'rejected', 'rejected']);
  assert.equal(auth.getSnapshot().status, 'unverifiable');
  assert.equal(auth.getSnapshot().notice, 'storage');
  assert.equal(auth.getSnapshot().me, null);
  assert.equal(stored, oldEnvelope);
  assert.equal(marker, false);
  assert.deepEqual(calls, ['exists', 'delete'], 'no old read, write, refresh or /me after failed deletion');

  // A later call retries rather than reading through the prior rejection.
  const retry = assert.rejects(store.getItem(SECURE_AUTH_KEY), /Keychain still locked/);
  await Promise.resolve();
  rejectDelete(new Error('Keychain still locked'));
  await retry;
  assert.deepEqual(calls, ['exists', 'delete', 'exists', 'delete']);
  assert.equal(stored, oldEnvelope);
  assert.equal(marker, false);

  // The guard is reusable in this process; the existing coordinator keeps its first hydrate result.
  unlocked = true;
  const recovered = coordinator();
  await recovered.hydrate();
  assert.equal(recovered.getSnapshot().status, 'guest');
  assert.equal(recovered.getSnapshot().me, null);
  assert.equal(stored, null);
  assert.equal(marker, true);
  assert.deepEqual(calls, ['exists', 'delete', 'exists', 'delete', 'exists', 'delete', 'marker', 'read']);
  await store.setItem(SECURE_AUTH_KEY, 'new envelope');
  assert.equal(stored, 'new envelope');
  assert.deepEqual(calls.slice(-2), ['read', 'write'], 'successful guard stays memoised');
});

test('live adapter checks a marker File in Paths.document and loads expo-file-system lazily', () => {
  const text = source('../src/ios-reinstall.ts');
  assert.equal(IOS_INSTALL_MARKER, 'gobadminton.install-marker.v1');
  assert.match(text, /^import type \* as ExpoFileSystemModule from 'expo-file-system';$/m);
  assert.doesNotMatch(text, /^import (?!type ).*expo-file-system/m);
  assert.match(text, /require\('expo-file-system'\)/);
  assert.match(text, /new File\(Paths\.document, IOS_INSTALL_MARKER\)/);
  assert.match(text, /markerExists: \(\) => marker\(\)\.exists/);
  assert.match(text, /writeMarker: \(\) => marker\(\)\.write\('1'\)/);
});

test('auth-runtime wires the guard only for iOS and keeps Android store and setItem options exact', () => {
  const text = source('../src/auth-runtime.ts');
  assert.match(text, /const iosReinstallGuard = Platform\.OS === 'ios'\n {2}\? createExpoReinstallGuard\(Platform\.OS, \(\) => SecureStore\.deleteItemAsync\(SECURE_AUTH_KEY\)\)\n {2}: null;/);
  assert.ok(text.includes('store: iosReinstallGuard ? guardSessionStore(iosReinstallGuard, {'));
  assert.ok(text.includes(`  }) : {
    getItem: key => SecureStore.getItemAsync(key),
    setItem: (key, value) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  },`), 'Android store must stay the direct SecureStore calls');
  assert.equal(text.match(/SecureStore\.setItemAsync\(key, value, \{ keychainAccessible: SecureStore\.WHEN_UNLOCKED_THIS_DEVICE_ONLY \}\)/g)?.length, 2);
  assert.equal(text.match(/deleteItemAsync/g)?.length, 1);
  assert.match(source('../src/native-auth-protocol.ts'), /^export const SECURE_AUTH_KEY = 'gobadminton\.mobile\.auth\.v1';$/m);
});
