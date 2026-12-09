import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeConfig, readNativeConfig, NATIVE_CONFIG_CACHE_KEY, NATIVE_CONFIG_CACHE_TTL_MS } from '../src/remote-config.ts';
const config = { version: 1, messages: { inboxCountsPollMs: 30000 } } as const;
const now = 10000000;
const cached = (savedAt = now - 1) => JSON.stringify({ version: 1, savedAt, config });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
function setup(raw: string | null = null) {
  const applied: number[] = [], writes: string[] = []; let live = true;
  const args = { store: { getItem: async (key: string) => { assert.equal(key, NATIVE_CONFIG_CACHE_KEY); return raw; }, setItem: async (key: string, value: string) => { assert.equal(key, NATIVE_CONFIG_CACHE_KEY); writes.push(value); } },
    meta: async (): Promise<{ nativeConfig?: typeof config }> => { throw Error('offline'); }, now: () => now, current: () => live, apply: (interval: 15000 | 30000) => { applied.push(interval); } };
  return { args, applied, writes, retire: () => { live = false; } };
}
test('public config parser strips unknown fields and accepts only version1 numeric finite allowlist', () => {
  assert.deepEqual(parseNativeConfig({ ...config, token: 'ignored', messages: { ...config.messages, url: 'ignored' } }), config);
  for (const value of [null, [], {}, { ...config, version: 2 }, ...[0, 14999, 30001, '30000', true, NaN, Infinity].map(inboxCountsPollMs => ({ version: 1, messages: { inboxCountsPollMs } }))]) assert.equal(parseNativeConfig(value), null);
});
test('unexpired validated cache survives offline; expired/future/malformed/storage failure use built-in15s', async () => {
  const valid = setup(cached()); await readNativeConfig(valid.args); assert.deepEqual(valid.applied, [30000]); assert.deepEqual(valid.writes, []);
  for (const raw of [null, '{', cached(now - NATIVE_CONFIG_CACHE_TTL_MS), cached(now + 1), cached(-1), JSON.stringify({ version: 2, savedAt: now, config }), JSON.stringify({ version: 1, savedAt: String(now), config }), JSON.stringify({ version: 1, savedAt: now, config: { version: 1, messages: { inboxCountsPollMs: 1 } } })]) {
    const s = setup(raw); await readNativeConfig(s.args); assert.ok(s.applied.length); assert.ok(s.applied.every(value => value === 15000)); assert.deepEqual(s.writes, []);
  }
  const s = setup(); s.args.store.getItem = async () => { throw Error('storage'); }; await readNativeConfig(s.args); assert.ok(s.applied.every(value => value === 15000));
});
test('valid network config stores allowlist only; absent/unsupported remote preserves valid cache; storage writes fail safely', async () => {
  const s = setup(); s.args.meta = async () => ({ nativeConfig: { ...config, token: 'ignored' } }); await readNativeConfig(s.args);
  assert.deepEqual(s.applied, [15000, 30000]); assert.deepEqual(JSON.parse(s.writes[0]!), { version: 1, savedAt: now, config });
  const old = setup(cached()); old.args.meta = async () => ({}); await readNativeConfig(old.args); assert.deepEqual(old.applied, [30000]);
  const writeError = setup(); writeError.args.meta = async () => ({ nativeConfig: config }); writeError.args.store.setItem = async () => { throw Error('storage'); }; await readNativeConfig(writeError.args); assert.equal(writeError.applied.at(-1), 15000);
});
test('close or cleanup retires late cache and meta replies without apply/write; no inbox await is needed', async () => {
  const storeReply = deferred<string | null>(), s = setup(); let fetches = 0;
  s.args.store.getItem = () => storeReply.promise; s.args.meta = async () => { fetches++; return { nativeConfig: config }; };
  const work = readNativeConfig(s.args); s.retire(); storeReply.resolve(cached()); await work;
  assert.equal(fetches, 0); assert.deepEqual(s.applied, []); assert.deepEqual(s.writes, []);
  const remoteReply = deferred<{ nativeConfig: typeof config }>(), remote = setup(); remote.args.meta = () => remoteReply.promise;
  const read = readNativeConfig(remote.args); await new Promise(done => setImmediate(done)); remote.retire();
  remoteReply.resolve({ nativeConfig: config }); await read; assert.deepEqual(remote.applied, [15000]); assert.deepEqual(remote.writes, []);
});
