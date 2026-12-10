/* global process, console, URL, WebSocket, Buffer, fetch, setTimeout, clearTimeout */
/** #458 focused rendering check: actual local Next Players page, intercepted GET fixtures only.
 * Uses the existing cached Chromium and Node WebSocket; no provider/live API or auth credentials.
 * Run with --base-url http://127.0.0.1:PORT --evidence /private/path [--expect-overlap]. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2), option = name => args[args.indexOf(name) + 1];
const base = new URL(option('--base-url'));
assert.equal(base.protocol, 'http:'); assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname), 'local app only');
const out = resolve(option('--evidence')), source = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
assert.ok(out !== source && !out.startsWith(source + '/'), 'evidence must be outside source');
const expectOverlap = args.includes('--expect-overlap');
await mkdir(out, { recursive: true, mode: 0o700 });
const profile = await mkdtemp(join(tmpdir(), 'gb458-status-'));
const chrome = spawn('/opt/gobadminton-qa/chromium-headless-1243/chrome-headless-shell', ['--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const receipt = { scope: '#458 local actual Players rendering; not DEV/Owner UAT', expectOverlap, viewport: [393, 777], dpr: 2.75, api: 'intercepted synthetic GET only', fonts: 'existing local Onest assets via Next test mock', blocked: [], requests: [], states: {}, pass: false, limits: ['Real signed-in Radar/map and physical soft keyboard NOT_TESTED; unchanged map gate has separate focused unit coverage.'] };
let socket, pending = new Map(), id = 0, held = [], errors = [];
receipt.interceptionFailures = []; receipt.networkFailures = []; receipt.fulfilledSearches = [];
const intercepted = new Map(), networkPaths = new Map();
const delay = ms => new Promise(r => setTimeout(r, ms));
function call(method, params = {}) {
  const requestId = ++id;
  return new Promise((resolveCall, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`CDP timeout: ${method}`)); }, 30000);
    pending.set(requestId, { resolve: value => { clearTimeout(timer); resolveCall(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
}
const evaluate = async expression => {
  const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails)); return result.result.value;
};
async function until(fn, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await delay(50); }
  throw new Error(`Timed out: ${label}`);
}
const fixtures = Array.from({ length: 14 }, (_, i) => ({ publicPlayerId: `fixture-player-${i}`, displayName: `TEST local player ${i}`, cityId: null, areaKey: null, level: null, bio: 'Synthetic local rendering fixture', trainer: false, lookingForGame: true }));
async function fulfill(requestId, payload, responseCode = 200) {
  await call('Fetch.fulfillRequest', { requestId, responseCode, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Cache-Control', value: 'no-store' }], body: Buffer.from(JSON.stringify(payload)).toString('base64') });
  const request = intercepted.get(requestId);
  if (request?.path === '/v1/players') receipt.fulfilledSearches.push({ requestId, name: request.name, responseCode, itemCount: payload.items.length });
}
async function intercept(event) {
  const url = new URL(event.request.url), method = event.request.method;
  intercepted.set(event.requestId, { path: url.pathname, name: url.searchParams.get('name') });
  if (method !== 'GET' || url.origin !== base.origin) {
    receipt.blocked.push({ method, kind: url.origin === base.origin ? 'non-read' : 'external' });
    await call('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }); return;
  }
  if (!url.pathname.startsWith('/v1/')) { await call('Fetch.continueRequest', { requestId: event.requestId }); return; }
  if (url.pathname === '/v1/players') {
    const name = url.searchParams.get('name'); receipt.requests.push({ name });
    if (name) { held.push(event.requestId); return; }
    await fulfill(event.requestId, { items: fixtures, nextCursor: null }); return;
  }
  if (/^\/v1\/players\/fixture-player-\d+$/.test(url.pathname)) { await fulfill(event.requestId, fixtures[Number(url.pathname.split('-').at(-1))]); return; }
  if (url.pathname === '/v1/cities') { await fulfill(event.requestId, { items: [] }); return; }
  await fulfill(event.requestId, { code: 'UNAUTHENTICATED' }, 401);
}
const metrics = `(() => {
 const rect = n => { if (!n) return null; const r=n.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height}; };
 const panel=document.querySelector('.players-list .profile-state'), heading=panel?.querySelector('h2'), input=document.querySelector('input[aria-label="Найти игрока"]'), zone=document.querySelector('.pb-mobile-finder-zone');
 return {title:heading?.textContent,state:panel?.dataset.state,heading:rect(heading),helper:rect(panel?.querySelector('p')),input:rect(input),zone:rect(zone),nav:rect(document.querySelector('.gb-bottom-nav')),chrome:rect(document.querySelector('.gb-topbar')),fixed:zone?getComputedStyle(zone).position:null,scrollY:window.scrollY,focus:document.activeElement===input,caret:input?[input.selectionStart,input.selectionEnd]:null,fonts:document.fonts.status,horizontalOverflow:document.documentElement.scrollWidth>window.innerWidth+1,scrollCalls:window.__clearanceScrolls||0,scrollDelays:window.__clearanceDelays||[]};
})()`;
function overlap(m) { return m.heading.top < m.zone.bottom && m.heading.bottom > m.zone.top; }
function clear(m) {
  assert.equal(m.fixed, 'fixed'); assert.equal(m.focus, true); assert.equal(m.fonts, 'loaded'); assert.equal(m.horizontalOverflow, false);
  assert.ok(m.heading.bottom + 7 <= m.zone.top, `heading clearance: ${JSON.stringify(m)}`);
  if (m.helper) assert.ok(m.helper.bottom + 7 <= m.zone.top, 'helper clearance');
  assert.ok(m.input.top >= (m.chrome?.bottom ?? 0) + 7, 'focused input below chrome');
  assert.ok(m.input.bottom <= 777, 'focused input visible'); assert.ok(m.zone.bottom <= m.nav.top + 1, 'dock above nav');
}
async function capture(name) { const result = await call('Page.captureScreenshot', { format: 'png' }); await writeFile(join(out, name + '.png'), Buffer.from(result.data, 'base64')); const m = await evaluate(metrics); receipt.states[name] = m; return m; }
async function type(text) {
  await evaluate(`(() => { const n=document.querySelector('input[aria-label="Найти игрока"]'); n.focus({preventScroll:true}); n.select(); })()`);
  await call('Input.insertText', { text });
}
try {
  let debug = '';
  // The listening line may already be buffered while the first async setup completes.
  chrome.stderr.on('data', chunk => { debug += chunk.toString(); });
  await until(() => /DevTools listening on (ws:\/\/[^\s]+)/.test(debug), 'Chromium debug endpoint', 10000);
  const debugUrl = new URL(debug.match(/DevTools listening on (ws:\/\/[^\s]+)/)[1]);
  const tabs = await (await fetch(`http://127.0.0.1:${debugUrl.port}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((yes, no) => { socket.addEventListener('open', yes, { once: true }); socket.addEventListener('error', no, { once: true }); });
  socket.addEventListener('message', raw => {
    const message = JSON.parse(String(raw.data));
    if (message.id) { const waiter = pending.get(message.id); pending.delete(message.id); if (message.error) waiter?.reject(new Error(message.error.message)); else waiter?.resolve(message.result); }
    else if (message.method === 'Fetch.requestPaused') void intercept(message.params).catch(error => { const path = new URL(message.params.request.url).pathname; receipt.interceptionFailures.push({ requestId: message.params.requestId, networkId: message.params.networkId, path, resourceType: message.params.resourceType, error: String(error) }); errors.push(String(error) + ' at ' + path); });
    else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push('console.error: ' + message.params.args.map(arg => arg.value ?? arg.description).join(' '));
    else if (message.method === 'Network.requestWillBeSent') networkPaths.set(message.params.requestId, new URL(message.params.request.url).pathname);
    else if (message.method === 'Network.loadingFailed') receipt.networkFailures.push({ ...message.params, path: networkPaths.get(message.params.requestId) });
  });
  await call('Page.enable'); await call('Runtime.enable'); await call('Network.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 393, height: 777, deviceScaleFactor: 2.75, mobile: true });
  await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await call('Page.navigate', { url: new URL('/players', base).href });
  await until(() => evaluate("document.querySelectorAll('.players-list .player-card').length===14"), 'actual Players hydration', 60000);
  await evaluate('document.fonts.ready');
  assert.equal(await evaluate('window.scrollY'), 0, 'mount has no new scroll');
  await evaluate(`window.__clearanceScrolls=0; window.__clearanceDelays=[]; document.querySelector('input[aria-label="Найти игрока"]').addEventListener('input',()=>{window.__lastFilterInput=performance.now()}); window.__originalScrollBy=window.scrollBy; window.scrollBy=function(...a){window.__clearanceScrolls++;window.__clearanceDelays.push(performance.now()-window.__lastFilterInput);return window.__originalScrollBy.apply(window,a)}`);
  await type('zzqa97nobody');
  await until(() => held.length === 1, 'held search GET'); await delay(100);
  const loading = await capture('loading'); assert.equal(loading.title, 'Ищем игроков…');
  if (expectOverlap) { assert.ok(overlap(loading), 'base reproduces actual visible overlap'); assert.equal(loading.scrollCalls, 0); } else { clear(loading); assert.ok(loading.scrollDelays[0]>=190, 'in-page debounce clock precedes reveal'); }
  await fulfill(held.shift(), { items: [], nextCursor: null });
  await until(() => evaluate("document.querySelector('.players-list .profile-state h2')?.textContent==='Никого не нашли'"), 'settled empty'); await delay(100);
  const empty = await capture('settled-empty');
  if (expectOverlap) assert.ok(overlap(empty), 'base settled-empty overlap'); else { clear(empty); assert.ok(empty.scrollCalls <= 2); assert.equal(empty.caret[0], 'zzqa97nobody'.length); assert.equal(empty.caret[1], 'zzqa97nobody'.length); }
  if (!expectOverlap) {
    await evaluate('window.scrollTo(0,0); window.__clearanceScrolls=0'); await delay(80);
    const requestCount = receipt.requests.length;
    await type('ty'); await delay(35); await type('typ'); await delay(35); await type('typing-search');
    await until(() => held.length === 1, 'coalesced typing GET'); await delay(80);
    assert.deepEqual(receipt.requests.slice(requestCount).map(row => row.name), ['typing-search'], 'continuous typing coalesces through existing debounce');
    assert.ok((await evaluate('window.__clearanceScrolls')) <= 1, 'one loading adjustment for the current typing episode');
    await fulfill(held.shift(), { items: [], nextCursor: null }); await delay(120);
    receipt.continuousTyping = 'PASS';
    await evaluate('window.scrollTo(0,0); window.__clearanceScrolls=0'); await delay(80);
    await type('manual-search'); await delay(100);
    await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 430, deltaY: 28, deltaX: 0 });
    await until(() => held.length === 1, 'manual interrupted search'); await delay(100);
    assert.equal(await evaluate('window.__clearanceScrolls'), 0, 'manual wheel cancels loading reveal');
    await fulfill(held.shift(), { items: [], nextCursor: null }); await delay(150);
    assert.equal(await evaluate('window.__clearanceScrolls'), 0, 'manual wheel cancels settlement');
    receipt.manualScrollCancellation = 'PASS';
    // Same-value reset/filter cannot create a new episode; cards return keeps its old owner.
    await evaluate("document.querySelector('.players-list__heading button').click()");
    await until(() => evaluate("document.querySelectorAll('.players-list .player-card').length===14"), 'reset ready');
    await evaluate('window.scrollTo(0,180)'); await delay(80);
    const before = await evaluate('window.scrollY');
    await evaluate("document.querySelector('.pb-finder-cta').click()");
    await until(() => evaluate("document.querySelector('.pb-mobile-fs')?.open===true"), 'Swipe dialog');
    await evaluate('window.history.back()');
    await until(() => evaluate("!document.querySelector('.pb-mobile-fs')"), 'Swipe Back'); await delay(100);
    assert.ok(Math.abs((await evaluate('window.scrollY')) - before) <= 1, 'cards Back restores window scroll');
    receipt.cardsBackRestoration = { pass: true, scrollY: before };
  }
  assert.ok(receipt.fulfilledSearches.some(row => row.name === 'zzqa97nobody' && row.responseCode === 200 && row.itemCount === 0), 'main held search GET was actually fulfilled');
  assert.deepEqual(errors, []); assert.deepEqual(receipt.blocked.filter(item => item.kind === 'non-read'), []);
  receipt.pass = true;
} catch (error) { receipt.error = String(error.stack || error); process.exitCode = 1; }
finally {
  receipt.errors = errors; await writeFile(join(out, 'RECEIPT.json'), JSON.stringify(receipt, null, 2) + '\n');
  socket?.close(); chrome.kill('SIGTERM'); await new Promise(resolveExit => { if (chrome.exitCode !== null) resolveExit(); else { chrome.once('exit', resolveExit); setTimeout(() => { chrome.kill('SIGKILL'); resolveExit(); }, 2000).unref(); } });
  await rm(profile, { recursive: true, force: true });
}
console.log(JSON.stringify({ pass: receipt.pass, expectOverlap, evidence: out, error: receipt.error }));
