// The refresh scheduler (design.md, "State_Sync" and Error Handling; decisions.md items 10 and 69;
// Req 1.15, 4.9, 5.1, 5.8, 6.1, 6.3, 8.7). The timer part of the State_Sync shell: it drives the
// Inventory_Service's `tick` for every Cloud_Connection once per Refresh_Interval, feeds each
// result to the State_Sync pipeline, keeps the Cloud_Connection_Status current, and recomputes the
// Health_States on every interval tick. Time comes from the injected clock and one-shot timers.
//
// Timer alignment: fixed rate. Each Cloud_Connection has its own interval timer, and its interval
// ticks fall at `start + k × Refresh_Interval`, where `start` is the time of `start()`. The first
// interval tick runs at once in `start()`, because the first authentication of a Cloud_Connection
// happens in its first `tick` (Req 1.4, 2.1). Fixed rate gives one full refresh per Refresh_Interval
// whatever a refresh takes (Req 5.1); a fixed delay after each completion would let the period
// grow by the time of every read. A timer that fires late is followed by the next boundary that
// still lies ahead, so a late timer never makes a burst of ticks.
//
// A refresh is the attempts of one Refresh_Interval. At each interval tick:
// 1. The Health_States are recomputed at the current time (`recomputeNow`), also when the refresh
//    is then skipped or fails, so items turn Unknown past the Staleness_Threshold even when no data
//    arrives (Req 4.9). The interval ticks give the granularity: an item turns Unknown at the
//    first interval tick, applied Change_Event, read on request, or status change after its
//    Health_Signals passed the threshold.
// 2. Where an attempt of the previous refresh still runs, the refresh that falls due is skipped
//    (Req 5.8; decisions.md item 69), so at most one `tick` of a Cloud_Connection runs at a time,
//    which the Inventory_Service relies on. The next refresh starts at the next interval tick.
// 3. Otherwise a new refresh starts with its first attempt.
//
// Retries (Req 6.1). A `read-failed` result (a provider error or a rate-limit response) is retried
// with exponential backoff from 1 second: the retry after the n-th failed attempt waits
// 1 s × 2^(n−1), that is 1, 2, 4, and 8 seconds, measured from the time the failed attempt
// returned. A refresh makes at most 5 attempts (the first and 4 retries), and makes no attempt at
// or after the next interval tick: a retry that would fall due then is not made, and the refresh
// has failed. An attempt that is still running at the next interval tick is the last one of its
// refresh. A rate-limit response counts as one failed attempt like a provider error; the read gate
// already holds the reads while its pause lasts (Req 6.2, `adapters/read-gate.ts`), so the retry
// waits there and the scheduler needs no rate-limit logic of its own. A `tick` that throws, which
// it does not do for a registered Cloud_Connection, counts as a failed attempt and is recorded.
//
// Unavailable (Req 1.15, 6.3). An `unavailable` result ends the refresh without retries: the
// Inventory_Service makes its authentication attempt (with the Secret_References read again) once
// per Refresh_Interval, at the next interval tick. The other Cloud_Connections have their own
// timers and attempts and never wait on this one. A `no-reader` result (a Quick_Connect
// Cloud_Connection without a Reading_Cloud_Identity; keyless-connections design choice 8) is
// handled the same way: the status is set, no retry is made, and `readRequestsFailing` stays.
//
// Immediate refreshes (keyless-connections design choice 7). `refreshNow(connectionId)` starts a
// new refresh at once, whose attempts end at the next interval tick, and cancels a pending retry.
// Where an attempt runs, the new refresh starts when it has returned, so at most one `tick` of a
// Cloud_Connection still runs at a time.
//
// The Cloud_Connection_Status (Req 8.7; decisions.md item 10):
// - `lastSuccessfulRefresh`: the time at which a `refreshed` result was applied.
// - `refreshInterval`: the Refresh_Interval of the Cloud_Connection.
// - `readRequestsFailing`: true once a refresh has failed after its retries, that is, its last
//   attempt returned `read-failed` and no further attempt is allowed; false again at the next
//   `refreshed` result. A failed attempt that will be retried leaves it as it is, and so does an
//   `unavailable` result, whose state the Unavailable mark reports.
// - `unavailable` and `unavailableError`, with the errors of the mark: from the availability that
//   every `tick` result carries.
// - `noReader`: present, as `true`, only while the availability carries it, so the status of every
//   other Cloud_Connection stays as it was.
// A `refreshed` result and its status go to the pipeline in one step and one update
// (`applyFullRefresh`, Req 8.10). After any other result, the status is set (`updateStatus`) only
// where it or the errors of the mark changed, so an unchanged failure sends nothing.
//
// Activity updates (hall-polish Req 26.11; decisions item 50, option A). From `start()`, one
// timer of its own fires once per second at fixed rate, `start + k × 1 s`, and calls the
// State_Sync's `sendActivity` for every scheduled Cloud_Connection, which sends at most
// MAX_ACTIVITY_ITEMS_PER_UPDATE items of each Data_Hall's `ActivityQueue` as that Data_Hall's
// update. A Data_Hall with nothing pending sends nothing. The Inventory_Service offers the values
// of its activity reads to the State_Sync (`offerActivity`) on its own timer, through
// `activitySink`, which also sets `lastActivityRead` in the Cloud_Connection_Status.
//
// `stop()` cancels every timer, starts no new attempt, and resolves once the attempts in flight
// have returned and their results have been applied; a result that arrives after `stop()` is
// applied but not retried.
//
// Runtime changes (administration design choice 17; administration Req 1.3, 1.6). The set of
// Cloud_Connections can change while the scheduler runs, and each change touches one
// Cloud_Connection's timers only:
// - `addConnection(scheduled)` schedules a Cloud_Connection that is not scheduled yet. After
//   `start()`, its first interval tick falls one Refresh_Interval after the add, and its ticks
//   follow at fixed rate from there. The add makes no attempt at once, because the
//   AdministrationService runs the immediate refresh of a new Cloud_Connection itself (Req 1.3).
// - `removeConnection(connectionId)` cancels the Cloud_Connection's interval timer and pending
//   retry. An attempt in flight is left to return, and its result is dropped: no State_Sync call,
//   no status change, no retry, and no recorded problem. Removing a Cloud_Connection that is not
//   scheduled does nothing, so a rollback can call it safely.
// - `replaceConnection(scheduled)` is a removal followed by an add with the new Refresh_Interval,
//   for a change of the Refresh_Interval. The result of an attempt in flight is dropped as for a
//   removal, and the new entry skips each interval tick while that attempt still runs, so at most
//   one `tick` of a Cloud_Connection runs at a time, as the Inventory_Service relies on.
// Before `start()`, the three calls change only the list of Cloud_Connections that `start()`
// ticks; after `stop()`, they change the list and start no timer. `stop()` also waits for the
// attempts whose results were dropped.
import type { CloudConnectionError, CloudConnectionStatus, ConnectionId } from "@rackwalk/contract";
import type { Clock, Timers } from "../adapters/runtime.js";
import type {
  ActivitySink,
  ConnectionAvailability,
  InventoryService,
  TickResult,
} from "../inventory/inventory-service.js";
import type { ConnectionStatusChange, StateSync } from "./state-sync.js";

/** The wait before the first retry of a failed read (Req 6.1): 1 second. */
export const FIRST_RETRY_DELAY_MS = 1_000;

/** The most attempts that one refresh makes in one Refresh_Interval (Req 6.1). */
export const MAX_ATTEMPTS_PER_INTERVAL = 5;

/** The wait before the retry that follows the given number of failed attempts: 1, 2, 4, 8 s. */
export function retryDelay(failedAttempts: number): number {
  return FIRST_RETRY_DELAY_MS * 2 ** (failedAttempts - 1);
}

/** The period of the activity updates (hall-polish Req 26.11): 1 second. */
export const ACTIVITY_SEND_INTERVAL_MS = 1_000;

/** The most items with Activity_Values in one update of one Data_Hall (hall-polish Req 26.11). */
export const MAX_ACTIVITY_ITEMS_PER_UPDATE = 1_000;

/**
 * The sink of the Inventory_Service's activity reads, where it meets the State_Sync (file header,
 * "Activity updates"; hall-polish Req 26.11, 26.14): each successful read's values join the
 * `ActivityQueue`s (`offerActivity`), which the activity timer above sends, and the
 * Cloud_Connection_Status gains the read's time as `lastActivityRead`, with everything else of it
 * and the errors of the Unavailable mark as they are. A Cloud_Connection that the State_Sync does
 * not hold, such as one removed while its read ran, is left out.
 */
export function activitySink(
  sync: Pick<StateSync, "offerActivity" | "updateStatus" | "state">,
): ActivitySink {
  return {
    read(connectionId, values, at) {
      const current = sync.state(connectionId)?.connectionStatus;
      if (current === undefined) {
        return;
      }
      sync.offerActivity(connectionId, values);
      sync.updateStatus(connectionId, { status: { ...current, lastActivityRead: at } });
    },
  };
}

/** One Cloud_Connection that the scheduler refreshes. */
export interface ScheduledConnection {
  readonly connectionId: ConnectionId;
  /** The Refresh_Interval of the Cloud_Connection, in milliseconds. */
  readonly refreshInterval: number;
}

/** A problem that the scheduler records; none holds a credential value. */
export interface SchedulerProblem {
  /** `tick-threw`: the Inventory_Service threw; `apply-failed`: a State_Sync call threw. */
  readonly kind: "tick-threw" | "apply-failed";
  readonly connectionId: ConnectionId;
  readonly problem: string;
}

export interface RefreshSchedulerOptions {
  readonly inventory: Pick<InventoryService, "tick">;
  readonly sync: Pick<
    StateSync,
    "applyFullRefresh" | "updateStatus" | "recomputeNow" | "state" | "sendActivity"
  >;
  readonly clock: Clock;
  readonly timers: Timers;
  /** The Cloud_Connections to refresh, each of which the State_Sync holds. */
  readonly connections: readonly ScheduledConnection[];
  /** Receives every problem as it is recorded, for example to log it. */
  readonly onProblem?: (problem: SchedulerProblem) => void;
}

/** The attempts of one Refresh_Interval. */
interface Refresh {
  /** The next interval tick; no attempt of this refresh starts at or after it. */
  readonly deadline: number;
  attempts: number;
}

/** The scheduler's state of one Cloud_Connection. */
interface Entry {
  readonly connectionId: ConnectionId;
  readonly interval: number;
  cancelInterval: (() => void) | undefined;
  /** Cancels the pending retry; absent while none is pending. */
  cancelRetry: (() => void) | undefined;
  /** The attempt that runs; absent while none runs. */
  inFlight: Promise<void> | undefined;
  /** The availability of the last `tick` result; none before the first. */
  availability: ConnectionAvailability | undefined;
  /** The next interval tick; undefined while no interval timer is set. */
  nextDue: number | undefined;
  /** Whether `refreshNow` asked for a refresh while an attempt ran. */
  refreshWanted: boolean;
}

/** @throws RangeError when the Refresh_Interval is not a positive number of milliseconds. */
function checkInterval({ connectionId, refreshInterval }: ScheduledConnection): void {
  if (!Number.isFinite(refreshInterval) || refreshInterval <= 0) {
    throw new RangeError(
      `The Refresh_Interval of Cloud_Connection ${connectionId} must be a positive number of milliseconds`,
    );
  }
}

/** A short, secret-free description of a thrown value: its error code or name, never its message. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
  }
  return "a non-error value";
}

function sameStatus(a: CloudConnectionStatus, b: CloudConnectionStatus): boolean {
  return (
    a.lastSuccessfulRefresh === b.lastSuccessfulRefresh &&
    a.refreshInterval === b.refreshInterval &&
    a.readRequestsFailing === b.readRequestsFailing &&
    a.unavailable === b.unavailable &&
    a.unavailableError === b.unavailableError &&
    a.noReader === b.noReader
  );
}

function sameErrors(
  a: readonly CloudConnectionError[],
  b: readonly CloudConnectionError[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class RefreshScheduler {
  readonly #inventory: Pick<InventoryService, "tick">;
  readonly #sync: RefreshSchedulerOptions["sync"];
  readonly #clock: Clock;
  readonly #timers: Timers;
  readonly #onProblem: ((problem: SchedulerProblem) => void) | undefined;
  /** The scheduled Cloud_Connections, in the order in which they were added. */
  readonly #entries = new Map<ConnectionId, Entry>();
  /** Every attempt that runs, including those whose results are dropped; `stop()` awaits them. */
  readonly #running = new Set<Promise<void>>();
  #started = false;
  #stopped = false;
  /** Cancels the timer of the next activity update; absent before `start()` and after `stop()`. */
  #cancelActivity: (() => void) | undefined;

  /**
   * @throws RangeError when a Refresh_Interval is not a positive number of milliseconds.
   * @throws Error when a Cloud_Connection is listed twice.
   */
  constructor(options: RefreshSchedulerOptions) {
    this.#inventory = options.inventory;
    this.#sync = options.sync;
    this.#clock = options.clock;
    this.#timers = options.timers;
    this.#onProblem = options.onProblem;
    for (const scheduled of options.connections) {
      this.addConnection(scheduled);
    }
  }

  /**
   * Ticks every Cloud_Connection at once and then once per its Refresh_Interval (file header).
   *
   * @throws Error when the scheduler was started before.
   */
  start(): void {
    if (this.#started) {
      throw new Error("The refresh scheduler was started before");
    }
    this.#started = true;
    const now = this.#clock.now();
    for (const entry of this.#entries.values()) {
      this.#onInterval(entry, now);
    }
    const due = now + ACTIVITY_SEND_INTERVAL_MS;
    this.#cancelActivity = this.#timers.setTimeout(
      () => this.#onActivity(due),
      ACTIVITY_SEND_INTERVAL_MS,
    );
  }

  /** Cancels every timer and waits for the attempts in flight (file header). */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#cancelActivity?.();
    this.#cancelActivity = undefined;
    for (const entry of this.#entries.values()) {
      this.#cancelTimers(entry);
    }
    await Promise.all([...this.#running]);
  }

  /**
   * Schedules a Cloud_Connection; after `start()`, its first interval tick falls one
   * Refresh_Interval from now (file header, "Runtime changes").
   *
   * @throws RangeError when the Refresh_Interval is not a positive number of milliseconds.
   * @throws Error when the Cloud_Connection is scheduled already.
   */
  addConnection(scheduled: ScheduledConnection): void {
    if (this.#entries.has(scheduled.connectionId)) {
      throw new Error(`Cloud_Connection ${scheduled.connectionId} is scheduled already`);
    }
    this.#add(scheduled, undefined);
  }

  /**
   * Stops refreshing a Cloud_Connection and drops the result of its attempt in flight; does
   * nothing for a Cloud_Connection that is not scheduled (file header, "Runtime changes").
   */
  removeConnection(connectionId: ConnectionId): void {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      return;
    }
    this.#cancelTimers(entry);
    this.#entries.delete(connectionId);
  }

  /**
   * Replaces a scheduled Cloud_Connection's entry with one of the new Refresh_Interval (file
   * header, "Runtime changes").
   *
   * @throws RangeError when the Refresh_Interval is not a positive number of milliseconds.
   * @throws Error when the Cloud_Connection is not scheduled.
   */
  replaceConnection(scheduled: ScheduledConnection): void {
    const old = this.#entries.get(scheduled.connectionId);
    if (old === undefined) {
      throw new Error(`Cloud_Connection ${scheduled.connectionId} is not scheduled`);
    }
    checkInterval(scheduled);
    this.#cancelTimers(old);
    this.#entries.delete(scheduled.connectionId);
    this.#add(scheduled, old.inFlight);
  }

  /**
   * Starts a refresh of the Cloud_Connection at once, for a change of the Reading_Cloud_Identity
   * of a Quick_Connect Cloud_Connection (file header, "Immediate refreshes"). Does nothing before
   * `start()`, after `stop()`, or for a Cloud_Connection that is not scheduled.
   */
  refreshNow(connectionId: ConnectionId): void {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined || !this.#started || this.#stopped) {
      return;
    }
    if (entry.inFlight !== undefined) {
      entry.refreshWanted = true; // Started when the attempt that runs has returned.
      return;
    }
    // A pending retry belongs to the refresh that this one replaces.
    entry.cancelRetry?.();
    entry.cancelRetry = undefined;
    const deadline = entry.nextDue ?? this.#clock.now() + entry.interval;
    this.#attempt(entry, { deadline, attempts: 0 });
  }

  // -------------------------------------------------------------------------------------------

  /** Adds an entry and, while the scheduler runs, starts its interval timer. */
  #add(scheduled: ScheduledConnection, inFlight: Promise<void> | undefined): void {
    checkInterval(scheduled);
    const entry: Entry = {
      connectionId: scheduled.connectionId,
      interval: scheduled.refreshInterval,
      cancelInterval: undefined,
      cancelRetry: undefined,
      inFlight,
      availability: undefined,
      nextDue: undefined,
      refreshWanted: false,
    };
    this.#entries.set(entry.connectionId, entry);
    if (this.#started && !this.#stopped) {
      const due = this.#clock.now() + entry.interval;
      entry.nextDue = due;
      entry.cancelInterval = this.#timers.setTimeout(
        () => this.#onInterval(entry, due),
        entry.interval,
      );
    }
  }

  #cancelTimers(entry: Entry): void {
    entry.cancelInterval?.();
    entry.cancelInterval = undefined;
    entry.cancelRetry?.();
    entry.cancelRetry = undefined;
  }

  /** Whether the entry is still the scheduled one of its Cloud_Connection. */
  #isCurrent(entry: Entry): boolean {
    return this.#entries.get(entry.connectionId) === entry;
  }

  /** One interval tick, standing for the boundary `due` (file header, steps 1 to 3). */
  #onInterval(entry: Entry, due: number): void {
    entry.cancelInterval = undefined;
    if (this.#stopped || !this.#isCurrent(entry)) {
      return;
    }
    const now = this.#clock.now();
    let next = due + entry.interval;
    while (next <= now) {
      next += entry.interval;
    }
    entry.nextDue = next;
    entry.cancelInterval = this.#timers.setTimeout(() => this.#onInterval(entry, next), next - now);

    this.#apply(entry, () => this.#sync.recomputeNow(entry.connectionId));

    if (entry.inFlight !== undefined) {
      return; // Req 5.8: the refresh that falls due is skipped.
    }
    if (entry.cancelRetry !== undefined) {
      // A retry that a late timer left pending: its refresh ends here, having failed.
      entry.cancelRetry();
      entry.cancelRetry = undefined;
      this.#setStatus(entry, entry.availability, true);
    }
    this.#attempt(entry, { deadline: next, attempts: 0 });
  }

  /**
   * One activity tick, standing for the boundary `due` (file header, "Activity updates"): each
   * scheduled Cloud_Connection sends up to MAX_ACTIVITY_ITEMS_PER_UPDATE pending items of each of
   * its Data_Halls.
   */
  #onActivity(due: number): void {
    this.#cancelActivity = undefined;
    if (this.#stopped) {
      return;
    }
    const now = this.#clock.now();
    let next = due + ACTIVITY_SEND_INTERVAL_MS;
    while (next <= now) {
      next += ACTIVITY_SEND_INTERVAL_MS;
    }
    this.#cancelActivity = this.#timers.setTimeout(() => this.#onActivity(next), next - now);
    for (const entry of this.#entries.values()) {
      this.#apply(entry, () =>
        this.#sync.sendActivity(entry.connectionId, MAX_ACTIVITY_ITEMS_PER_UPDATE),
      );
    }
  }

  /** Starts one attempt of the refresh. */
  #attempt(entry: Entry, refresh: Refresh): void {
    entry.cancelRetry = undefined;
    refresh.attempts += 1;
    // Assigned before the body passes its first `await`, which is the only place it is read.
    let run!: Promise<void>;
    run = (async () => {
      let result: TickResult | undefined;
      let threw: unknown;
      let failed = false;
      try {
        result = await this.#inventory.tick(entry.connectionId);
      } catch (error) {
        failed = true;
        threw = error;
      }
      this.#running.delete(run);
      // The entry that waits on this attempt: this one, or the one that replaced it.
      const current = this.#entries.get(entry.connectionId);
      if (current?.inFlight === run) {
        current.inFlight = undefined;
      }
      entry.inFlight = undefined;
      if (current !== entry) {
        return; // Removed or replaced while in flight: the result is dropped.
      }
      if (failed) {
        this.#problem({
          kind: "tick-threw",
          connectionId: entry.connectionId,
          problem: `A refresh attempt failed unexpectedly (${describe(threw)}).`,
        });
      }
      this.#settle(entry, refresh, result);
      if (entry.refreshWanted) {
        entry.refreshWanted = false;
        this.refreshNow(entry.connectionId);
      }
    })();
    this.#running.add(run);
    entry.inFlight = run;
  }

  /** Feeds one attempt's result to the pipeline and decides on a retry (file header). */
  #settle(entry: Entry, refresh: Refresh, result: TickResult | undefined): void {
    if (result !== undefined) {
      entry.availability = result.availability;
    }
    if (result?.outcome === "refreshed") {
      const { refresh: fullRefresh } = result;
      const change = this.#statusChange(entry, result.availability, false, true);
      this.#apply(entry, () =>
        this.#sync.applyFullRefresh(entry.connectionId, fullRefresh, change),
      );
      return;
    }
    if (result?.outcome === "unavailable" || result?.outcome === "no-reader" || this.#stopped) {
      this.#setStatus(entry, entry.availability, undefined);
      return;
    }
    // A failed read (or a `tick` that threw).
    const delay = retryDelay(refresh.attempts);
    const retryAt = this.#clock.now() + delay;
    if (refresh.attempts < MAX_ATTEMPTS_PER_INTERVAL && retryAt < refresh.deadline) {
      this.#setStatus(entry, entry.availability, undefined);
      entry.cancelRetry = this.#timers.setTimeout(() => this.#attempt(entry, refresh), delay);
      return;
    }
    this.#setStatus(entry, entry.availability, true);
  }

  /**
   * The new Cloud_Connection_Status: the current one with the given availability, the
   * Refresh_Interval, `readRequestsFailing` where given, and the time of a successful refresh.
   * Undefined where the State_Sync does not hold the Cloud_Connection.
   */
  #statusChange(
    entry: Entry,
    availability: ConnectionAvailability | undefined,
    failing: boolean | undefined,
    refreshed: boolean,
  ): ConnectionStatusChange | undefined {
    const current = this.#sync.state(entry.connectionId)?.connectionStatus;
    if (current === undefined) {
      return undefined;
    }
    const unavailable = availability?.unavailable ?? current.unavailable;
    const unavailableError =
      availability === undefined ? current.unavailableError : availability.unavailableError;
    const noReader =
      availability === undefined ? current.noReader === true : availability.noReader === true;
    const status: CloudConnectionStatus = {
      lastSuccessfulRefresh: refreshed ? this.#clock.now() : current.lastSuccessfulRefresh,
      refreshInterval: entry.interval,
      readRequestsFailing: failing ?? current.readRequestsFailing,
      unavailable,
      ...(unavailable && unavailableError !== undefined ? { unavailableError } : {}),
      // The activity reads have a timer of their own (hall-polish Req 26.14); kept as they are.
      lastActivityRead: current.lastActivityRead ?? null,
      activityIntervalSeconds: current.activityIntervalSeconds ?? 0,
      // Only a Quick_Connect Cloud_Connection in the No_Reader state carries it (design choice 8).
      ...(noReader ? { noReader: true as const } : {}),
    };
    return availability === undefined
      ? { status }
      : { status, connectionErrors: availability.connectionErrors };
  }

  /** Sets the Cloud_Connection_Status where it or the errors of the mark changed. */
  #setStatus(
    entry: Entry,
    availability: ConnectionAvailability | undefined,
    failing: boolean | undefined,
  ): void {
    const state = this.#sync.state(entry.connectionId);
    const change = this.#statusChange(entry, availability, failing, false);
    if (state === undefined || change === undefined) {
      return;
    }
    if (
      sameStatus(state.connectionStatus, change.status) &&
      (change.connectionErrors === undefined ||
        sameErrors(state.problems.connectionErrors, change.connectionErrors))
    ) {
      return;
    }
    this.#apply(entry, () => this.#sync.updateStatus(entry.connectionId, change));
  }

  /** Runs one State_Sync call; a throw is recorded and does not stop the scheduler. */
  #apply(entry: Entry, call: () => unknown): void {
    try {
      call();
    } catch (error) {
      this.#problem({
        kind: "apply-failed",
        connectionId: entry.connectionId,
        problem: `The State_Sync could not apply a refresh step (${describe(error)}).`,
      });
    }
  }

  #problem(problem: SchedulerProblem): void {
    this.#onProblem?.(problem);
  }
}
