import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { URL } from 'node:url';
import ts from 'typescript';
import * as entry from '../src/entry.ts';
import * as links from '../src/public-links.ts';
import { publicGamesIntent } from '../src/maps.ts';
import * as authProtocol from '../src/native-auth-protocol.ts';

type Element = { type: unknown; props: Record<string, unknown> };
const jsx = (type: unknown, props: Record<string, unknown>): Element => ({ type, props });
const ui = Object.fromEntries(['BrandLockup', 'Label', 'Loading', 'Page', 'TextButton', 'Header', 'BackLink', 'CityRow', 'OutlineButton', 'ErrorState', 'PrimaryButton', 'ScreenFrame', 'TrajectoryArtwork'].map(name => [name, name]));
const tick = () => new Promise<void>(done => setImmediate(done));
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
function hooks() {
  const values: unknown[] = []; let cursor = 0;
  const effects: (() => void)[] = [];
  return {
    start: () => { cursor = 0; }, finish: () => { for (const effect of effects.splice(0)) effect(); },
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!(index in values)) values[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
      return [values[index] as T, (value: T | ((old: T) => T)) => { values[index] = typeof value === 'function' ? (value as (old: T) => T)(values[index] as T) : value; }] as const;
    },
    useRef<T>(initial: T) { const index = cursor++; if (!(index in values)) values[index] = { current: initial }; return values[index] as { current: T }; },
    useCallback<T>(callback: T) { return callback; },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const index = cursor++, before = values[index] as { deps: unknown[]; cleanup?: () => void } | undefined;
      if (!before || deps.some((value, i) => value !== before.deps[i])) effects.push(() => {
        before?.cleanup?.(); const cleanup = effect(); values[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      });
    },
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    createContext: () => ({ Provider: 'PreferencesProvider' }), useContext: () => null,
  };
}
function component(path: string, modules: Record<string, unknown>) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports: Record<string, unknown> = {};
  runInNewContext(code, { exports, require: (id: string) => {
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (!(id in modules)) throw Error('Unmocked production import: ' + id);
    return modules[id];
  }, URL, Date, Promise, JSON, Set, console });
  return exports;
}
function children(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(children);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element; return [element, ...children(element.props.children)];
}
function button(tree: Element, title: string) { const found = children(tree).find(n => n.props.title === title); assert.ok(found, title); return found.props.onPress as () => Promise<void> | void; }
function resetInbox() { const incoming = links.getPublicLink(); if (incoming) links.retirePublicLink(incoming.goal.id); }
let admissionOwner: () => links.PublicEntryOwnership = () => ({ ready: true, owned: false, revision: 'guest-1', route: '/profile', epoch: 0 });
function fixture(raw: string | null = null, initialReadFailure = false) {
  resetInbox(); let stored = raw, readFailure = initialReadFailure, writeFailure = false;
  let writeGate: Promise<void> | null = null; let gatedStatus: string | null = null, failedStatus: string | null = null;
  const writes: string[] = [], routes: string[] = [];
  let authority = { ready: true, owned: false, revision: 'guest-1', route: '/profile', epoch: 0 };
  admissionOwner = () => authority;
  let livePath: string | null = null;
  let authState: { status: string; me: { id: string; session: { id: string } } | null; returnPath: string | null } = { status: 'guest', me: null, returnPath: null };
  const nativeAuth = { getPublicEntryOwnership: () => authority, getActiveEntryReturnPath: () => livePath };
  const store = { getItem: async () => { if (readFailure) throw Error('locked'); return stored; }, setItem: async (_key: string, value: string) => { if (writeGate && (!gatedStatus || JSON.parse(value).publicGoal?.status === gatedStatus)) await writeGate; if (writeFailure || JSON.parse(value).publicGoal?.status === failedStatus) throw Error('locked'); stored = value; writes.push(value); } };
  const providerHooks = hooks();
  const provider = component('../src/state.tsx', { react: providerHooks, '@react-native-async-storage/async-storage': { __esModule: true, default: store }, './entry.ts': entry });
  const renderProvider = () => { providerHooks.start(); const tree = (provider.PreferencesProvider as (props: unknown) => Element)({ children: null }); providerHooks.finish(); return tree.props.value as {
    preferences: entry.Preferences; hydrated: boolean; storageError: boolean; publicStorageReady: boolean;
    finishStory: () => void; chooseCity: (id: string) => void; retryHydration: () => void;
    claimPublicGoal: (goal: links.PublicGoal, permit: () => boolean, authRevision: string) => Promise<boolean>;
    publicGoalRevision: (id: string) => string | null;
    consumePublicGoal: (id: string, permit: () => boolean, city?: string) => Promise<string | null>;
    cancelPublicGoal: (id: string) => Promise<boolean>;
  }; };
  let prefs = renderProvider();
  const common = { '../src/state.tsx': { usePreferences: () => prefs }, '../src/auth-runtime.ts': { nativeAuth }, '../src/entry.ts': entry, '../src/public-links.ts': links, '../src/components/ui.tsx': { ...ui, styles: {} }, 'expo-router': { Redirect: 'Redirect', useRouter: () => ({ replace: (path: string) => routes.push(path), canGoBack: () => false, back: () => routes.push('BACK') }), useFocusEffect: () => {}, usePreventRemove: () => {} } };
  function mountEntry() {
    const h = hooks(); const mod = component('../app/index.tsx', { ...common, react: h, '../src/auth.tsx': { useAuth: () => authState } });
    return () => { prefs = renderProvider(); h.start(); const tree = (mod.default as () => Element)(); h.finish(); return tree; };
  }
  function mountCity() {
    const h = hooks(); const mod = component('../app/city.tsx', { ...common, react: h,
      'react-native': { Keyboard: { dismiss: () => {} }, Platform: { OS: 'android' }, TextInput: 'TextInput', View: 'View' },
      '../src/startup.tsx': { useStartupContent: () => {} }, '../src/public-api.ts': { publicApi: { cities: () => { throw Error('No network'); } } },
      '../src/hooks.ts': { useResource: () => ({ state: { status: 'ready', data: [{ id: 'city-a', nameRu: 'Казань', nameEn: 'Kazan' }] }, retry: () => {} }) },
      '../src/components/city-row.tsx': { CityRow: 'CityRow' }, '../src/theme.ts': { colors: {} },
    }); return () => { prefs = renderProvider(); h.start(); const tree = (mod.default as () => Element)(); h.finish(); return tree; };
  }
  function mountStory() {
    const h = hooks(); const mod = component('../app/story.tsx', { ...common, react: h,
      'react-native': { BackHandler: {}, Platform: { OS: 'android' }, ScrollView: 'ScrollView', StyleSheet: { create: (v: unknown) => v }, View: 'View', useWindowDimensions: () => ({ width: 393, height: 777, fontScale: 1 }) },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }, '../src/ios-back.ts': { bindIosBack: () => () => {} },
      '../src/theme.ts': { colors: {} }, '../src/layout.ts': { contentWidth: () => 393, introArtworkSize: () => 200 },
    }); return () => { prefs = renderProvider(); h.start(); const tree = (mod.default as () => Element)(); h.finish(); return tree; };
  }
  const receiveModule = component('../app/+native-intent.tsx', { '../src/maps.ts': { publicGamesIntent }, '../src/auth-runtime.ts': { nativeAuth }, '../src/native-auth-protocol.ts': authProtocol, '../src/public-links.ts': links });
  const receive = (path: string, initial = false) => (receiveModule.redirectSystemPath as (arg: unknown) => Promise<string>)({ path, initial });
  return { receive, authenticated: () => { authState = { status: 'authenticated', me: { id: 'actor-a', session: { id: 'session-a' } }, returnPath: null }; }, mountEntry, mountCity, mountStory, prefs: () => (prefs = renderProvider()), stored: () => stored, writes, routes,
    readFail: (value: boolean) => { readFailure = value; }, writeFail: (value: boolean) => { writeFailure = value; },
    gate: (value: Promise<void> | null, status: string | null = null) => { writeGate = value; gatedStatus = status; }, failStatus: (value: string | null) => { failedStatus = value; }, owner: (value: Omit<typeof authority, 'epoch'> & { epoch?: number }) => { authority = { ...value, epoch: value.epoch ?? authority.epoch }; }, live: (path: string | null) => { livePath = path; } };
}
const completed = JSON.stringify({ storyCompleted: true, cityId: 'city-a' });
const admit = (path: links.PublicPath) => { const owner = admissionOwner(); links.stagePublicLink(path, owner.owned, owner.revision, owner.ready, owner.epoch); return links.getPublicLink()!.goal; };

test('closed raw public classifier rejects normalization/action/authority tricks and reserved detail routes', () => {
  for (const path of ['/games/game_A-1', '/players/peer_2', '/games/' + 'a'.repeat(128)]) assert.deepEqual(links.classifyPublicLink('https://dev.gobadminton.ru' + path), { kind: 'target', path });
  for (const raw of ['http://dev.gobadminton.ru/games/a', 'https://dev.gobadminton.ru:443/games/a', 'https://evil.test/games/a', '//dev.gobadminton.ru/games/a', 'https://user@dev.gobadminton.ru/games/a', 'https://dev.gobadminton.ru/games/%61', 'https://dev.gobadminton.ru/games/../games/a', 'https://dev.gobadminton.ru/games/a%2Fb', 'https://dev.gobadminton.ru/games/%252e', 'https://dev.gobadminton.ru/games/a\\b', 'https://dev.gobadminton.ru/games/a?join=1', 'https://dev.gobadminton.ru/games/a#x', 'https://dev.gobadminton.ru/games/a/', 'https://dev.gobadminton.ru/games/a/extra', 'https://dev.gobadminton.ru/games/create', 'https://dev.gobadminton.ru/games/manage', 'https://dev.gobadminton.ru/players/browse', 'https://dev.gobadminton.ru/games/a\n', ' https://dev.gobadminton.ru/games/a', 'https://dev.gobadminton.ru/ga\tmes/a']) assert.equal(links.classifyPublicLink(raw).kind, 'invalid', raw);
  assert.equal(links.publicDetailPath('/games/a\n'), null);
  for (const path of ['/games/map', '/venues/a/create', '/players/browse']) assert.equal(links.classifyPublicLink(path).kind, 'unclaimed');
});
test('actual native intent keeps callback first and list/map/messages/internal owners; invalid external never raw-falls-through', async () => {
  resetInbox(); const calls: string[] = [];
  const nativeAuth = { callback: async (path: string) => { calls.push(path); return '/games/from-auth'; }, getSnapshot: () => ({ returnPath: null }), getPublicEntryOwnership: () => ({ ready: true, owned: false, revision: 'guest-1', route: '/profile', epoch: 0 }) };
  const protocol = await import('../src/native-auth-protocol.ts');
  const mod = component('../app/+native-intent.tsx', { '../src/maps.ts': { publicGamesIntent }, '../src/auth-runtime.ts': { nativeAuth }, '../src/native-auth-protocol.ts': protocol, '../src/public-links.ts': links });
  const dispatch = mod.redirectSystemPath as (arg: { path: string; initial: boolean }) => Promise<string>;
  const cb = 'https://dev.gobadminton.ru/auth/native/callback?code=x&state=y';
  assert.equal(await dispatch({ path: cb, initial: true }), '/games/from-auth'); assert.deepEqual(calls, [cb]);
  assert.equal(await dispatch({ path: 'https://dev.gobadminton.ru/games/game-a', initial: true }), '/'); assert.equal(links.getPublicLink()?.goal.path, '/games/game-a');
  for (const path of ['https://dev.gobadminton.ru/games/create', 'https://dev.gobadminton.ru/games/a?join=1', '//evil/games/a', 'https://dev.gobadminton.ru:443/games/a']) assert.equal(await dispatch({ path, initial: false }), '/games');
  for (const path of ['/games/map?cityId=city-a', 'https://dev.gobadminton.ru/games?cityId=city-a']) assert.equal(await dispatch({ path, initial: false }), publicGamesIntent(path));
  assert.equal(await dispatch({ path: '/messages', initial: false }), '/messages');
  assert.equal(await dispatch({ path: '/venues/a/create', initial: false }), '/venues/a/create'); resetInbox();
});
test('actual preferences Entry Story and City retain cold goal through intro Redirect and durably consume exact target once', async () => {
  const f = fixture(); admit('/games/game-a'); const render = f.mountEntry(); render(); await tick(); render(); await tick();
  assert.equal(render().props.href, '/story'); assert.equal(f.prefs().preferences.publicGoal?.status, 'pending');
  const story = f.mountStory(); await button(story(), 'Продолжить гостем')(); await tick();
  assert.equal(f.routes.at(-1), '/city'); assert.equal(story().props.href, '/city', 'actual completed Story Redirect');
  const city = f.mountCity(); const row = children(city()).find(n => n.type === 'CityRow'); assert.ok(row); await (row.props.onPress as () => Promise<void>)();
  assert.equal(f.routes.at(-1), '/games/game-a'); assert.equal(JSON.parse(f.stored()!).publicGoal.status, 'consumed');
  const restart = fixture(f.stored()); const ordinary = restart.mountEntry(); ordinary(); await tick(); assert.equal(ordinary().props.href, '/games');
});
test('warm completed Entry consumes durably, duplicate staged URL singleflights and later icon cannot resurrect', async () => {
  const f = fixture(completed); const goal = admit('/players/peer-a'); admit(goal.path); assert.equal(links.getPublicLink()?.goal.id, goal.id);
  const render = f.mountEntry(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, goal.path);
  assert.equal(f.writes.filter(raw => JSON.parse(raw).publicGoal?.status === 'consumed').length, 1);
  assert.equal(f.prefs().preferences.cityId, 'city-a'); const icon = f.mountEntry(); assert.equal(icon().props.href, '/games');
});
test('A to B while actual preference write awaits only routes B; stale A completion cannot consume or publish', async () => {
  const f = fixture(completed), gate = deferred<void>(); f.gate(gate.promise); const a = admit('/games/a'); const render = f.mountEntry(); render(); await tick(); render(); await tick();
  const b = admit('/players/b'); render(); gate.resolve(); await tick(); render(); await tick(); assert.equal(render().props.href, b.path);
  assert.equal(JSON.parse(f.stored()!).publicGoal.id, b.id); assert.equal(f.writes.some(raw => JSON.parse(raw).publicGoal?.id === a.id && JSON.parse(raw).publicGoal.status === 'consumed'), false);
});
test('public read claim consume and cancel storage failures fail closed with explicit retry and existing ordinary city save behavior', async () => {
  const f = fixture(completed, true); admit('/games/a'); const render = f.mountEntry(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, undefined);
  f.readFail(false); await button(render(), 'Повторить')(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, '/games/a');
  const failed = fixture(); admit('/games/b'); failed.writeFail(true); const entryRender = failed.mountEntry(); entryRender(); await tick(); entryRender(); await tick(); assert.equal(entryRender().props.href, undefined);
  failed.writeFail(false); await button(entryRender(), 'Повторить')(); entryRender(); await tick(); entryRender(); await tick(); assert.equal(entryRender().props.href, '/story');
  failed.prefs().finishStory(); await tick(); const city = failed.mountCity(); failed.writeFail(true); await button(city(), '← К играм')(); assert.equal(failed.routes.length, 0); assert.equal(failed.prefs().preferences.publicGoal?.status, 'pending');
  failed.writeFail(false); await button(city(), '← К играм')(); assert.equal(failed.routes.at(-1), '/games'); assert.equal(JSON.parse(failed.stored()!).publicGoal.status, 'cancelled');
  const ordinary = fixture(completed); await tick(); ordinary.writeFail(true); ordinary.prefs().chooseCity('city-b'); await tick(); assert.equal(ordinary.prefs().preferences.cityId, 'city-b'); assert.equal(ordinary.prefs().storageError, true);
});
test('auth ownership or revision change while real public consume awaits suppresses navigation and preserves original auth owner', async () => {
  const f = fixture(completed), gate = deferred<void>(); admit('/games/a'); const render = f.mountEntry(); render(); await tick();
  f.gate(gate.promise, 'consumed'); render(); await tick(); f.owner({ ready: true, owned: true, revision: 'login-2', route: '/profile' }); render(); gate.resolve(); await tick(); render(); await tick();
  assert.equal(render().props.href, undefined); assert.equal(links.getPublicLink()?.goal.path, '/games/a');
  assert.equal(JSON.parse(f.stored()!).publicGoal.status, 'cancelled');
  await button(render(), 'Продолжить текущее действие')(); assert.equal(render().props.href, '/profile');
});
test('restored pending intro/city goal survives preferences updates; corrupt/tombstoned goals and live auth origin preserve existing owners', async () => {
  const goal: links.PublicGoal = { version: 1, id: 'restored', path: '/players/peer-a', status: 'pending' };
  const f = fixture(JSON.stringify({ storyCompleted: true, cityId: null, publicGoal: goal })); const render = f.mountEntry(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, '/city');
  assert.equal(f.prefs().preferences.publicGoal?.id, goal.id);
  for (const corrupt of [{ ...goal, version: 2 }, { ...goal, path: '/games/create' }, { ...goal, token: 'discard' }, { ...goal, id: 'bad\n' }]) assert.equal(entry.parsePreferences(JSON.stringify({ publicGoal: corrupt })).publicGoal, undefined);
  const live = fixture(completed); await tick(); live.authenticated(); live.live('/players/peer-old'); const first = live.mountEntry(); assert.equal(first().props.href, '/players/peer-old'); live.live(null); assert.equal(first().props.href, '/players/peer-old'); assert.equal(live.mountEntry()().props.href, '/games');
});

test('empty preferences read retry re-enters actual Entry only after acknowledged successful hydration', async () => {
  const f = fixture(null, true); admit('/players/peer-a'); const render = f.mountEntry(); render(); await tick(); render(); await tick();
  assert.equal(render().props.href, undefined); f.readFail(false); await button(render(), 'Повторить')(); render(); await tick(); render(); await tick();
  assert.equal(render().props.href, '/story');
});
test('consume storage failure requires explicit retry; auth ABA during consume cannot publish the older target', async () => {
  const f = fixture(completed); f.failStatus('consumed'); admit('/games/a'); const render = f.mountEntry(); render(); await tick(); render(); await tick();
  assert.equal(render().props.href, undefined); assert.equal(JSON.parse(f.stored()!).publicGoal.status, 'pending');
  f.failStatus(null); await button(render(), 'Повторить')(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, '/games/a');
  const aba = fixture(completed), gate = deferred<void>(); aba.gate(gate.promise, 'consumed'); admit('/players/peer-b'); const view = aba.mountEntry(); view(); await tick(); view(); await tick();
  aba.owner({ ready: true, owned: false, revision: 'guest-after-account-switch', route: '/profile' }); view(); gate.resolve(); await tick(); view(); await tick(); assert.equal(view().props.href, undefined); assert.equal(JSON.parse(aba.stored()!).publicGoal.status, 'cancelled');
});
test('profile cold intro/city and game warm entry use the same actual owned completion path', async () => {
  const cold = fixture(); admit('/players/cold-peer'); const render = cold.mountEntry(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, '/story');
  const story = cold.mountStory(); await button(story(), 'Продолжить гостем')(); await tick(); const city = cold.mountCity(); const row = children(city()).find(n => n.type === 'CityRow'); assert.ok(row); await (row.props.onPress as () => Promise<void>)(); assert.equal(cold.routes.at(-1), '/players/cold-peer');
  const warm = fixture(completed); warm.authenticated(); admit('/games/warm-game'); const view = warm.mountEntry(); view(); await tick(); view(); await tick(); assert.equal(view().props.href, '/games/warm-game');
});

test('auth revision across actual Story and City completion cancels the old public goal without target navigation', async () => {
  const f = fixture(); admit('/games/before-login'); const render = f.mountEntry(); render(); await tick(); render(); await tick();
  const story = f.mountStory(); await button(story(), 'Продолжить гостем')(); await tick();
  f.owner({ ready: true, owned: false, revision: 'new-session-after-story', route: '/profile' });
  const city = f.mountCity(); const row = children(city()).find(n => n.type === 'CityRow'); assert.ok(row); await (row.props.onPress as () => Promise<void>)();
  assert.deepEqual(f.routes, ['/city']); assert.equal(JSON.parse(f.stored()!).publicGoal.status, 'cancelled');
});

test('new B link during actual City cancellation await fences old Back navigation', async () => {
  const f = fixture(); admit('/games/a'); const render = f.mountEntry(); render(); await tick(); render(); await tick(); const story = f.mountStory(); await button(story(), 'Продолжить гостем')(); await tick();
  const gate = deferred<void>(); f.gate(gate.promise, 'cancelled'); const city = f.mountCity(); const back = button(city(), '← К играм')(); await tick(); const b = admit('/players/new-b'); gate.resolve(); await back;
  assert.deepEqual(f.routes, ['/city']); const next = f.mountEntry(); next(); await tick(); next(); await tick(); assert.equal(next().props.href, '/city'); assert.equal(f.prefs().preferences.publicGoal?.id, b.id);
});

test('completed pending goal on ordinary remount needs explicit resume; auth change across remount cannot silently queue it', async () => {
  const restored = { version: 1, id: 'restore-completed', path: '/games/saved', status: 'pending' };
  const f = fixture(JSON.stringify({ storyCompleted: true, cityId: 'city-a', publicGoal: restored })); const render = f.mountEntry(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, undefined);
  await button(render(), 'Продолжить переход по ссылке')(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, '/games/saved');
  const switched = fixture(); admit('/players/old'); const first = switched.mountEntry(); first(); await tick(); first(); await tick(); assert.equal(first().props.href, '/story');
  switched.owner({ ready: true, owned: false, revision: 'new-actor', route: '/profile' }); const remount = switched.mountEntry(); remount(); await tick(); remount(); await tick(); assert.equal(remount().props.href, undefined); assert.equal(JSON.parse(switched.stored()!).publicGoal.status, 'cancelled');
});

test('one explicit native-intent reopen after auth finishes gets a fresh goal; blocked old target never auto-resumes', async () => {
  const f = fixture(); admit('/games/reopen'); const first = f.mountEntry(); first(); await tick(); first(); await tick(); assert.equal(first().props.href, '/story');
  f.owner({ ready: true, owned: false, revision: 'finished-new-login', route: '/profile' }); const blocked = f.mountEntry(); blocked(); await tick(); blocked(); await tick(); assert.equal(blocked().props.href, undefined);
  const old = links.getPublicLink()!.goal.id; assert.equal(JSON.parse(f.stored()!).publicGoal.status, 'cancelled');
  assert.equal(await f.receive('https://dev.gobadminton.ru/games/reopen'), '/'); assert.notEqual(links.getPublicLink()!.goal.id, old);
  const reopened = f.mountEntry(); reopened(); await tick(); reopened(); await tick(); assert.equal(reopened().props.href, '/story'); assert.equal(f.prefs().preferences.publicGoal?.status, 'pending');
});

test('QA01 ready incoming capture rejects account transition before first Entry mount and accepts explicit fresh reopen', async () => {
  const f = fixture(completed); await tick(); await f.receive('https://dev.gobadminton.ru/games/old-actor-target');
  f.owner({ ready: true, owned: false, revision: 'new-account-before-mount', route: '/profile', epoch: 1 });
  const render = f.mountEntry(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, undefined); assert.equal(f.writes.length, 0);
  const old = links.getPublicLink()!.goal.id; await f.receive('https://dev.gobadminton.ru/games/old-actor-target'); assert.notEqual(links.getPublicLink()!.goal.id, old);
  const fresh = f.mountEntry(); fresh(); await tick(); fresh(); await tick(); assert.equal(fresh().props.href, '/games/old-actor-target');
});
test('QA01 cold snapshot hydration advances revision without epoch change; intervening completed auth epoch is refused', async () => {
  for (const changedEpoch of [false, true]) {
    const f = fixture(completed); f.owner({ ready: false, owned: false, revision: 'initial-hydrating', route: '/profile', epoch: 0 });
    await f.receive('https://dev.gobadminton.ru/players/cold-target');
    f.owner({ ready: true, owned: false, revision: 'hydration-complete', route: '/profile', epoch: changedEpoch ? 1 : 0 });
    const render = f.mountEntry(); render(); await tick(); render(); await tick();
    assert.equal(render().props.href, changedEpoch ? undefined : '/players/cold-target');
    if (changedEpoch) assert.equal(f.writes.length, 0);
  }
});
test('QA02 restored consume retains exact goal through actual pending-write rerenders; failure remains explicitly retryable', async () => {
  const goal = { version: 1, id: 'restored-deferred', path: '/games/restored-target', status: 'pending' };
  for (const failed of [false, true]) {
    const f = fixture(JSON.stringify({ storyCompleted: true, cityId: 'city-a', publicGoal: goal })); const render = f.mountEntry(); render(); await tick(); render(); await tick();
    const gate = deferred<void>(); f.gate(gate.promise, 'consumed'); if (failed) f.failStatus('consumed');
    await button(render(), 'Продолжить переход по ссылке')(); render(); await tick();
    assert.equal(render().props.href, undefined); render(); await tick(); assert.equal(render().props.href, undefined);
    gate.resolve(); await tick(); render(); await tick();
    if (!failed) { assert.equal(render().props.href, goal.path); assert.equal(f.writes.filter(raw => JSON.parse(raw).publicGoal?.status === 'consumed').length, 1); }
    else { assert.equal(render().props.href, undefined); assert.equal(JSON.parse(f.stored()!).publicGoal.status, 'pending'); f.failStatus(null); f.gate(null); await button(render(), 'Повторить')(); render(); await tick(); render(); await tick(); assert.equal(render().props.href, goal.path); }
  }
});

test('ordinary initial framework root delegates to hydrated Entry and fresh actual Story then City without default city', async () => {
  const f=fixture();assert.equal(await f.receive('gobadminton-dev:///',true),'/');assert.equal(links.getPublicLink(),null);
  const render=f.mountEntry();assert.equal(render().props.href,'/story');await tick();render();await tick();assert.equal(render().props.href,'/story');assert.equal(f.prefs().preferences.cityId,null);
  const story=f.mountStory();await button(story(),'Продолжить гостем')();await tick();assert.equal(f.routes.at(-1),'/city');assert.equal(story().props.href,'/city');assert.equal(f.prefs().preferences.cityId,null);assert.equal(f.prefs().preferences.publicGoal,undefined);
});
test('ordinary initial root preserves returning preferences authenticated origin and management ownership through Entry',async()=>{
 const returning=fixture(completed);assert.equal(await returning.receive('gobadminton-dev:///',true),'/');const render=returning.mountEntry();render();await tick();assert.equal(render().props.href,'/games');assert.equal(returning.prefs().preferences.cityId,'city-a');
 const active=fixture(completed);await tick();active.authenticated();active.live('/players/peer-original');assert.equal(await active.receive('gobadminton-dev:///',true),'/');assert.equal(active.mountEntry()().props.href,'/players/peer-original');assert.equal(links.getPublicLink(),null);
 const owner=fixture(completed);owner.owner({ready:true,owned:true,revision:'email-unknown',route:'/profile'});assert.equal(await owner.receive('gobadminton-dev:///',true),'/');assert.equal(links.getPublicLink(),null);assert.equal(owner.writes.length,0);
});
test('framework launcher alias is exact initial-only and never opens custom callback public path or malformed root',async()=>{
 const f=fixture();assert.equal(JSON.parse(readFileSync(new URL('../app.json',import.meta.url),'utf8')).expo.scheme,'gobadminton-dev');
 for(const path of ['gobadminton-dev:///','gobadminton-dev://','gobadminton-dev:/','gobadminton-dev:////','gobadminton-dev:///?x=1','gobadminton-dev:///#x','gobadminton-dev:///games/game-a','gobadminton-dev:///players/peer-a','gobadminton-dev:///auth/native/callback?code=x','gobadminton-dev://user@/','gobadminton-dev://:443/','gobadminton-dev:///%2f','gobadminton-dev:///../','gobadminton-dev:///\n',' gobadminton-dev:///','GOBADMINTON-DEV:///','gobadminton:///','ru.gobadminton.mobile.dev:///']){
  assert.notEqual(await f.receive(path,false),'/');if(path!=='gobadminton-dev:///')assert.notEqual(await f.receive(path,true),'/');assert.equal(links.getPublicLink(),null);
 }
 assert.equal(await f.receive('/',true),'/');
});
