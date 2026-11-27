// The read gate (design.md, Error Handling, "Rate-limit response"; Req 6.2; decisions.md item 70).
// It wraps the Cloud_Adapter of one Cloud_Connection, so that a rate-limit response from the
// provider pauses the read requests of that Cloud_Connection for the retry period that the
// provider indicates, or for 10 seconds where it indicates none. The adapter factory wraps every
// Cloud_Adapter in a gate of its own, so the pause of one Cloud_Connection never holds back the
// reads of another (Req 2.8, 6.3).
//
// What "pauses the reads" means for a caller:
// - A read request made while the pause lasts waits, and goes to the provider once the pause ends.
//   It is held, not refused: the caller's promise settles with the provider's answer, only later.
//   The refresh scheduler therefore needs no rate-limit logic of its own. Its skip of a refresh
//   that falls due while the previous one still runs (Req 5.8) keeps held refreshes from piling
//   up, and its backoff (Req 6.1) sees a rate-limit response as one failed attempt, whose retry
//   then waits here until the pause ends.
// - The read that receives the rate-limit response returns it unchanged; the gate never retries
//   on its own, so each call makes at most one provider request, and retries stay with the
//   State_Sync (Req 6.1).
// - A rate-limit response that arrives while a pause lasts, from a read that was already under
//   way, extends the pause where its period ends later, and never shortens it.
// - When the pause ends, every held read goes to the provider. Should one of them meet a new
//   rate-limit response, the reads made after it are held again.
// - A retry period that is not a finite number of 0 or more milliseconds counts as none, so the
//   pause lasts 10 seconds. A period of 0 asks for no pause.
//
// Which calls are reads. `retrieveInventory` and `readOne` are the read requests of the contract
// (`AdapterResult`, "the result of a read request"), and only they are held. `authenticate` is not
// held, because the Inventory_Service retries a failed authentication on its own schedule
// (Req 1.15), but a rate-limit response to it comes from the same provider and credentials, so it
// starts or extends the pause of the reads like any other. Every other member passes through
// unchanged, including `capabilitySet`, `cloudSignIn`, `subscribeChangeEvents` (absent stays
// absent), the members of a particular adapter such as the Simulated_Adapter's `tick`, and the
// Operations that vm-operations adds to the interface: Operations are never held back.
//
// Time comes from the injected clock and timers, so tests run without real timers.
import type { AdapterResult, AuthResult, CloudAdapter } from "@rackwalk/contract";
import type { Clock, Timers } from "./runtime.js";

/** The pause after a rate-limit response that indicates no retry period: 10 seconds (Req 6.2). */
export const DEFAULT_RATE_LIMIT_PAUSE_MS = 10_000;

/** The read requests of the `CloudAdapter` interface, which the gate holds while it pauses. */
export const GATED_READS = [
  "retrieveInventory",
  "readOne",
] as const satisfies readonly (keyof CloudAdapter)[];

export interface ReadGateOptions {
  readonly clock: Clock;
  readonly timers: Timers;
}

/** The state of one Cloud_Connection's read gate, for status and tests. */
export interface ReadGate {
  /** Epoch ms at which the current pause ends, or undefined while reads are not paused. */
  pausedUntil(): number | undefined;
  /** The number of read requests that wait for the pause to end. */
  heldReads(): number;
}

/** An adapter behind its read gate. */
export interface GatedAdapter<A extends CloudAdapter> {
  /** The adapter, with its read requests held while the gate pauses. */
  readonly adapter: A;
  readonly gate: ReadGate;
}

/** The length of the pause that a rate-limit response asks for (Req 6.2). */
export function pauseLengthOf(retryPeriod: number | undefined): number {
  return retryPeriod !== undefined && Number.isFinite(retryPeriod) && retryPeriod >= 0
    ? retryPeriod
    : DEFAULT_RATE_LIMIT_PAUSE_MS;
}

/** The pause of one Cloud_Connection's reads, with the reads that wait for its end. */
class ReadPause implements ReadGate {
  readonly #clock: Clock;
  readonly #timers: Timers;
  /** Epoch ms at which the pause ends; reads are paused while it lies after the clock's time. */
  #until = Number.NEGATIVE_INFINITY;
  #waiters: (() => void)[] = [];
  #cancelTimer: (() => void) | undefined;
  /** The end of the pause for which the running timer was set. */
  #timerFor: number | undefined;

  constructor(options: ReadGateOptions) {
    this.#clock = options.clock;
    this.#timers = options.timers;
  }

  pausedUntil(): number | undefined {
    return this.#until > this.#clock.now() ? this.#until : undefined;
  }

  heldReads(): number {
    return this.#waiters.length;
  }

  /** Resolves at once while reads are not paused, else when the pause ends. */
  wait(): Promise<void> {
    if (this.pausedUntil() === undefined) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.#waiters.push(resolve);
      this.#arm();
    });
  }

  /** Starts or extends the pause where the provider answered with a rate-limit response. */
  observe(result: AdapterResult<unknown> | AuthResult): void {
    if (result.outcome !== "rate-limited") {
      return;
    }
    const end = this.#clock.now() + pauseLengthOf(result.retryPeriod);
    if (end > this.#until) {
      this.#until = end;
      if (this.#waiters.length > 0) {
        this.#arm();
      }
    }
  }

  /** Sets the timer for the end of the pause, unless one is set for it already. */
  #arm(): void {
    if (this.#timerFor === this.#until) {
      return;
    }
    this.#cancelTimer?.();
    this.#timerFor = this.#until;
    this.#cancelTimer = this.#timers.setTimeout(
      () => this.#wake(),
      this.#until - this.#clock.now(),
    );
  }

  /** Releases the held reads once the pause has ended; a timer that fires early sets a new one. */
  #wake(): void {
    this.#cancelTimer = undefined;
    this.#timerFor = undefined;
    if (this.pausedUntil() !== undefined) {
      this.#arm();
      return;
    }
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const release of waiters) {
      release();
    }
  }
}

type AnyFunction = (...args: never[]) => unknown;

/**
 * Wraps `adapter` in a read gate (Req 6.2). The returned adapter has the type and every member of
 * `adapter`; only its read requests change, as the file comment describes.
 */
export function gateReads<A extends CloudAdapter>(
  adapter: A,
  options: ReadGateOptions,
): GatedAdapter<A> {
  const pause = new ReadPause(options);

  const retrieveInventory: CloudAdapter["retrieveInventory"] = async () => {
    await pause.wait();
    const result = await adapter.retrieveInventory();
    pause.observe(result);
    return result;
  };
  const readOne: CloudAdapter["readOne"] = async (key) => {
    await pause.wait();
    const result = await adapter.readOne(key);
    pause.observe(result);
    return result;
  };
  const authenticate: CloudAdapter["authenticate"] = async () => {
    const result = await adapter.authenticate();
    pause.observe(result);
    return result;
  };
  const replaced: ReadonlyMap<PropertyKey, unknown> = new Map<PropertyKey, unknown>([
    ["retrieveInventory", retrieveInventory],
    ["readOne", readOne],
    ["authenticate", authenticate],
  ]);

  // Every other method is bound to the adapter itself, so that its private state stays reachable,
  // and each is bound once, so that reading it twice gives the same function.
  const bound = new WeakMap<AnyFunction, AnyFunction>();
  const gated = new Proxy(adapter, {
    get(target, property) {
      if (replaced.has(property)) {
        return replaced.get(property);
      }
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") {
        return value;
      }
      const method = value as AnyFunction;
      let binding = bound.get(method);
      if (binding === undefined) {
        binding = method.bind(target) as AnyFunction;
        bound.set(method, binding);
      }
      return binding;
    },
  });

  return { adapter: gated, gate: pause };
}
