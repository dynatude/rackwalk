// The time sources of the Cloud_Adapters: a clock, one-shot timers, and the ticker that drives the
// Simulated_Adapter's Change_Events (design.md, "Simulated_Adapter" and Error Handling,
// "Rate-limit response"). The adapter factory and the read gate take them injected, so tests run
// on a fake clock and fake timers; this file holds the production defaults in one place.
//
// Production: the system clock (`Date.now`), `setTimeout` for the read gate's pause, and a
// `setInterval` ticker with a period of one second for the Simulated_Adapter. Every real timer is
// `unref`ed, so a paused read or an open Change_Event subscription never keeps the process alive
// on its own; the HTTP server does that.
import type { SimulationTicker } from "./simulated/simulated-adapter.js";

/** Gives the current time in integer epoch milliseconds. */
export interface Clock {
  now(): number;
}

/**
 * Starts one-shot timers. `setTimeout` calls `callback` once, about `delay` milliseconds later,
 * unless the returned function is called first.
 */
export interface Timers {
  setTimeout(callback: () => void, delay: number): () => void;
}

/** The time sources that the adapter factory hands to each Cloud_Adapter and its read gate. */
export interface AdapterRuntime {
  readonly clock: Clock;
  /** The read gate's timers (Req 6.2). */
  readonly timers: Timers;
  /** Drives the Simulated_Adapter's Change_Events while a subscription is open (Req 1.13). */
  readonly ticker: SimulationTicker;
}

/** The period of the production ticker of the Simulated_Adapter: one second. */
export const SIMULATION_TICK_PERIOD_MS = 1_000;

/** The system clock. */
export const SYSTEM_CLOCK: Clock = Object.freeze({ now: () => Date.now() });

/** One-shot timers on `setTimeout`, `unref`ed. A negative delay counts as 0. */
export const SYSTEM_TIMERS: Timers = Object.freeze({
  setTimeout(callback: () => void, delay: number): () => void {
    const handle = setTimeout(callback, Math.max(0, delay));
    handle.unref();
    return () => clearTimeout(handle);
  },
});

/** A ticker on `setInterval` with the given period, `unref`ed; each start is its own interval. */
export function intervalTicker(periodMs: number = SIMULATION_TICK_PERIOD_MS): SimulationTicker {
  return Object.freeze({
    start(onTick: () => void): () => void {
      const handle = setInterval(onTick, periodMs);
      handle.unref();
      return () => clearInterval(handle);
    },
  });
}

/** The production time sources: the system clock, `setTimeout`, and a one-second ticker. */
export function systemAdapterRuntime(): AdapterRuntime {
  return Object.freeze({
    clock: SYSTEM_CLOCK,
    timers: SYSTEM_TIMERS,
    ticker: intervalTicker(),
  });
}
