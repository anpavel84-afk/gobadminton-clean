import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GamesCities } from '../src/games-cities.ts';
import { selectedCity } from '../src/entry.ts';
import type { City } from '../src/public-api.ts';
const city: City = {id:'moscow',nameRu:'Москва',nameEn:'Moscow',countryCode:'RU',defaultTimezone:'Europe/Moscow'};
const deferred = <T>() => { let resolve!: (value:T)=>void, reject!: (error:unknown)=>void; const promise = new Promise<T>((a,b)=>{resolve=a;reject=b}); return {promise,resolve,reject}; };

test('accepted public cities survive remount refresh; newest response alone owns the city and timezone', async () => {
  const owner = new GamesCities(); assert.equal(owner.getSnapshot().data,undefined);
  await owner.start(async () => [city]).done;
  const old = deferred<City[]>(), fresh = deferred<City[]>();
  const first = owner.start(() => old.promise); const during = owner.getSnapshot();
  assert.equal(during.status,'loading'); assert.equal(selectedCity(during.data ?? [],city.id)?.defaultTimezone,'Europe/Moscow');
  first.cancel(); const next = owner.start(() => fresh.promise);
  old.resolve([{...city,nameRu:'Старое'}]); await first.done;
  assert.equal(owner.getSnapshot().data?.[0]?.nameRu,'Москва');
  fresh.resolve([]); await next.done; assert.equal(selectedCity(owner.getSnapshot().data ?? [],city.id),null);
  assert.equal(owner.getSnapshot().status,'ready');
});

test('failed city refresh retains last accepted catalogue with an honest error and retry replaces it', async () => {
  const owner = new GamesCities(); await owner.start(async()=>[city]).done;
  const failure = deferred<City[]>(); const work = owner.start(() => failure.promise);
  failure.reject(new Error('offline')); await work.done;
  assert.equal(owner.getSnapshot().status,'error'); assert.equal(owner.getSnapshot().data?.[0]?.id,city.id);
  await owner.start(async()=>[{...city,defaultTimezone:'Europe/Kaliningrad'}]).done;
  assert.equal(owner.getSnapshot().data?.[0]?.defaultTimezone,'Europe/Kaliningrad');
});
