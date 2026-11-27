// A fake clock and fake timers for the adapter runtime (`src/adapters/runtime.ts`), so tests of
// the read gate, the adapter factory, and the refresh scheduler run without real timers. Time
// moves only through `advance` and `advanceTo`, which fire every timer due by the new time, in the
// order of their due times, with the clock set to each due time as it fires.
import type { AdapterRuntime, Clock, Timers } from "../../src/adapters/runtime.js";
import type { SimulationTicker } from "../../src/adapters/simulated/simulated-adapter.js";

interface FakeTimer {
  readonly id: number;
  readonly due: number;
  readonly callback: () => void;
}

/** A clock with timers whose time moves only when a test moves it. */
export class FakeTime implements Clock, Timers {
  #now: number;
  #nextId = 1;
  #timers: FakeTimer[] = [];

  constructor(start = 0) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  setTimeout(callback: () => void, delay: number): () => void {
    const timer: FakeTimer = {
      id: this.#nextId++,
      due: this.#now + Math.max(0, delay),
      callback,
    };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter(({ id }) => id !== timer.id);
    };
  }

  /** The number of timers that have not fired and were not cancelled. */
  pendingTimers(): number {
    return this.#timers.length;
  }

  /** Moves the clock forward by `ms`, firing each timer due by then. */
  advance(ms: number): void {
    this.advanceTo(this.#now + ms);
  }

  /** Moves the clock to `time`, firing each timer due by then; never moves it back. */
  advanceTo(time: number): void {
    for (;;) {
      const next = this.#timers
        .filter(({ due }) => due <= time)
        .sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (next === undefined) {
        break;
      }
      this.#timers = this.#timers.filter(({ id }) => id !== next.id);
      this.#now = Math.max(this.#now, next.due);
      next.callback();
    }
    this.#now = Math.max(this.#now, time);
  }
}

/** A ticker that never ticks on its own; `tick` calls every running tick function. */
export class FakeTicker implements SimulationTicker {
  #running = new Set<() => void>();

  start(onTick: () => void): () => void {
    const entry = () => onTick();
    this.#running.add(entry);
    return () => {
      this.#running.delete(entry);
    };
  }

  running(): number {
    return this.#running.size;
  }

  tick(): void {
    for (const onTick of [...this.#running]) {
      onTick();
    }
  }
}

/** An adapter runtime on one fake time and a fake ticker. */
export function fakeAdapterRuntime(start = 0): {
  runtime: AdapterRuntime;
  time: FakeTime;
  ticker: FakeTicker;
} {
  const time = new FakeTime(start);
  const ticker = new FakeTicker();
  return { runtime: { clock: time, timers: time, ticker }, time, ticker };
}
