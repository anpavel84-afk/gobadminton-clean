import type { City } from './public-api.ts';

export type CitiesSnapshot = { status: 'idle' | 'loading' | 'ready' | 'error'; data?: City[]; error?: unknown };
/** One public catalogue per app process. Request generation, not a component, owns acceptance. */
export class GamesCities {
  private state: CitiesSnapshot = { status: 'idle' };
  private generation = 0;
  private abort?: AbortController;
  private listeners = new Set<() => void>();
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private show(state: CitiesSnapshot) { this.state = state; this.listeners.forEach(fn => fn()); }
  start(task: (signal: AbortSignal) => Promise<City[]>) {
    this.abort?.abort();
    const generation = ++this.generation, controller = new AbortController();
    this.abort = controller;
    const data = this.state.data;
    this.show({ status: 'loading', data });
    const done = (async () => {
      try {
        const cities = await task(controller.signal);
        if (generation === this.generation) this.show({status: 'ready', data: cities});
      } catch (error) {
        if (generation === this.generation) this.show({status: 'error', data, error});
      }
    })();
    return { done, cancel: () => { if (generation === this.generation) { ++this.generation; controller.abort(); } } };
  }
}
export const gamesCities = new GamesCities();
