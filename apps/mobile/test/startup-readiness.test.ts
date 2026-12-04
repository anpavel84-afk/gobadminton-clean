import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialGamesReady, initialShellReady } from '../src/startup-readiness.ts';

test('cold games wait for cities and the selected city feed, including honest error and empty states', () => {
  const pending = { hydrated: true, cityStatus: 'loading', selectedCityId: null, gamesStatus: 'ready', gamesKey: 'none', expectedGamesKey: 'none' };
  assert.equal(initialGamesReady(pending), false);
  assert.equal(initialGamesReady({...pending, cityStatus: 'error'}), true);
  assert.equal(initialGamesReady({...pending, cityStatus: 'ready'}), true);
  const city = {...pending, cityStatus: 'ready', selectedCityId: 'city', expectedGamesKey: 'city-feed'};
  assert.equal(initialGamesReady(city), false);
  assert.equal(initialGamesReady({...city, gamesKey: 'city-feed', gamesStatus: 'loading'}), false);
  assert.equal(initialGamesReady({...city, gamesKey: 'city-feed', gamesStatus: 'ready'}), true);
  assert.equal(initialGamesReady({...city, gamesKey: 'city-feed', gamesStatus: 'error'}), true);
  assert.equal(initialGamesReady({...city, hydrated: false}), false);
});

test('current resource publishes offline failure and ignores a late previous city response', async () => {
  const { LatestResource } = await import('../src/resource.ts');
  const resource = new LatestResource<string>();
  let finishOld!: (value: string) => void;
  const old = resource.load('old-city', () => new Promise(resolve => { finishOld = resolve; }));
  const current = resource.load('new-city', async () => { throw new Error('offline'); });
  await current;
  assert.equal(resource.state.key, 'new-city');
  assert.equal(resource.state.status, 'error');
  finishOld('stale');
  await old;
  assert.equal(resource.state.key, 'new-city');
  assert.equal(resource.state.status, 'error');
});


test('cold shell cannot expose a guest placeholder before auth and preferences settle', () => {
  const ready = {hydrated: true, storageError: false, authStatus: 'authenticated', path: '/games'};
  assert.equal(initialShellReady(ready), true);
  assert.equal(initialShellReady({...ready, hydrated: false}), false);
  assert.equal(initialShellReady({...ready, storageError: true}), false);
  assert.equal(initialShellReady({...ready, authStatus: 'hydrating'}), false);
  assert.equal(initialShellReady({...ready, path: '/'}), false);
  assert.equal(initialShellReady({...ready, authStatus: 'unverifiable'}), true);
});
