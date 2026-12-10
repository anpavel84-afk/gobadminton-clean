/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayerSearchStatusClearance } from '../src/components/consumer/pages/PlayersDirectoryPage';

let frames: Map<number, FrameRequestCallback>, frameId: number, y: number;
let titleTop: number, titleHeight: number, helperBottom: number, inputTop: number, zoneTop: number;
let list: HTMLElement, dock: HTMLDivElement, input: HTMLInputElement;
const rect = (top: number, bottom: number) => ({ top, bottom, left: 16, right: 377, width: 361, height: bottom - top, x: 16, y: top, toJSON: () => ({}) });
const flush = () => act(() => { const work = [...frames.values()]; frames.clear(); work.forEach(fn => fn(0)); });
beforeEach(() => {
  frames = new Map(); frameId = 0; y = 0; titleTop = 660; titleHeight = 32; helperBottom = 0; inputTop = 340; zoneTop = 620;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 777 });
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: { offsetTop: 0, height: 777 } });
  document.body.innerHTML = '<header class="gb-topbar"></header><div class="gb-player-browse"><input><section id="list"><section class="profile-state" data-state="loading"><h2>Ищем игроков…</h2></section></section><div id="dock"></div></div>';
  list = document.querySelector('#list')!; dock = document.querySelector('#dock')!; input = document.querySelector('input')!;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    if (this === dock) return rect(zoneTop, 700);
    if (this === input) return rect(inputTop - y, inputTop + 44 - y);
    if (this.matches('.gb-topbar')) return rect(0, 72);
    if (this.matches('h2')) return rect(titleTop - y, titleTop + titleHeight - y);
    if (this.matches('p')) return rect(titleTop + titleHeight + 8 - y, helperBottom - y);
    return rect(0, 0);
  });
  vi.spyOn(window, 'scrollBy').mockImplementation(options => { y += (options as ScrollToOptions).top ?? 0; window.dispatchEvent(new Event('scroll')); });
  input.value = 'zzqa97nobody'; input.focus(); input.setSelectionRange(3, 5);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });
function harness() {
  return renderHook(({ mobile, scope, state }) => usePlayerSearchStatusClearance(mobile, scope, state, { current: list }, { current: dock }), { initialProps: { mobile: true, scope: 'A', state: 'loading' } });
}
function start(h: ReturnType<typeof harness>, scope = 'B') {
  act(() => h.result.current.arm(scope));
  h.rerender({ mobile: true, scope, state: 'loading' });
  act(() => h.result.current.start(scope));
}
describe('#458 explicit Players status clearance', () => {
  it('does nothing on mount, typing before dispatch, or an unarmed request; dispatched loading clears once and preserves caret', () => {
    const h = harness(); flush(); act(() => h.result.current.start('A')); flush();
    act(() => h.result.current.arm('B')); h.rerender({ mobile: true, scope: 'B', state: 'loading' }); flush();
    expect(window.scrollBy).not.toHaveBeenCalled();
    act(() => h.result.current.start('B')); flush();
    expect(window.scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 80, behavior: 'auto' });
    expect(document.activeElement).toBe(input); expect([input.selectionStart, input.selectionEnd]).toEqual([3, 5]);
    act(() => h.result.current.start('B')); flush(); expect(window.scrollBy).toHaveBeenCalledTimes(1);
  });
  it('makes only the necessary settled-empty text adjustment, including the optional taller map zone', () => {
    const h = harness(); start(h); flush();
    list.querySelector('.profile-state')!.setAttribute('data-state', 'empty'); list.querySelector('.profile-state')!.insertAdjacentHTML('beforeend', '<p>Попробуйте изменить фильтры.</p>');
    helperBottom = 752; zoneTop = 590;
    h.rerender({ mobile: true, scope: 'B', state: 'empty' }); flush();
    expect(window.scrollBy).toHaveBeenLastCalledWith({ top: 90, behavior: 'auto' });
    h.rerender({ mobile: true, scope: 'B', state: 'empty' }); flush(); expect(window.scrollBy).toHaveBeenCalledTimes(2);
  });
  it.each(['wheel', 'touchmove', 'popstate', 'pagehide'])('cancels a queued reveal and later settlement on %s', event => {
    const h = harness(); start(h); act(() => window.dispatchEvent(new Event(event))); flush();
    expect(window.scrollBy).not.toHaveBeenCalled();
    list.querySelector('.profile-state')!.setAttribute('data-state', 'empty'); h.rerender({ mobile: true, scope: 'B', state: 'empty' }); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
  });
  it('cancels on keyboard/scrollbar navigation but typing and caret arrows do not cancel', () => {
    const h = harness(); start(h); act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))); flush(); expect(window.scrollBy).toHaveBeenCalledTimes(1);
    start(h, 'C'); act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))); flush(); expect(window.scrollBy).toHaveBeenCalledTimes(1);
    start(h, 'D'); y += 20; act(() => window.dispatchEvent(new Event('scroll'))); flush(); expect(window.scrollBy).toHaveBeenCalledTimes(1);
  });
  it('retires old queries, cards/desktop views, map links and unmount frames', () => {
    const h = harness(); start(h); h.rerender({ mobile: true, scope: 'C', state: 'loading' }); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
    start(h, 'D'); h.rerender({ mobile: false, scope: 'D', state: 'loading' }); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
    h.rerender({ mobile: true, scope: 'D', state: 'loading' }); start(h, 'E'); const a = document.createElement('a'); a.href = '/players/radar'; a.addEventListener('click', event => event.preventDefault()); document.body.append(a); act(() => a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
    start(h, 'F'); h.unmount(); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
  });
  it('never pulls offscreen results, moves clear text, or hides the focused input in a short keyboard viewport', () => {
    const h = harness(); titleTop = 800; start(h); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
    titleTop = 550; start(h, 'C'); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
    titleTop = 660; inputTop = 100; start(h, 'D'); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
    inputTop = 340; Object.defineProperty(window, 'visualViewport', { configurable: true, value: { offsetTop: 0, height: 300 } }); start(h, 'E'); flush(); expect(window.scrollBy).not.toHaveBeenCalled();
  });
});
