// The State_Sync pipeline (design.md, "State_Sync"; design choices 3, 7, 8, and 13; Req 3.18, 5.2,
// 8.8, 8.10, 8.11, 8.16 to 8.18). The impure shell around the pure reducers: it holds the
// WorldState of every Cloud_Connection, applies each input as one step, stores the Layouts that a
// step changed, and hands each step's `StateSyncUpdate` to an update sink. I/O stays at the edges:
// the Cloud_Adapter (reads on request and Change_Event subscriptions), the `Storage`, and the sink.
// Time comes from the injected clock and timers only.
//
// Steps. Every input of a Cloud_Connection becomes one step: the reducer runs on the current
// WorldState, the result replaces it, the changed Layouts are stored, and `diff(prev, next)` gives
// the one update of the step. The kinds of step are:
// - `full-refresh`: one full refresh, applied at once, one update (Req 8.10). The refresh
//   scheduler (task 14.2) calls `applyFullRefresh` with the result of the Inventory_Service's
//   `tick` and, optionally, the new Cloud_Connection_Status, so the refresh and its status change
//   go out in the same update.
// - `change-events`: the Change_Events of one grouping window (Req 8.11). The first Change_Event
//   that arrives while nothing is buffered opens a window of one second (CHANGE_EVENT_WINDOW_MS);
//   every Change_Event that arrives before it closes joins the buffer, and when it closes the
//   buffer is applied in order of receipt, each Change_Event with its own receipt time, as one step
//   and one update, which maps the Layout and computes the Health_States once (Req 7.2). A window
//   that closes before the first full refresh of the Cloud_Connection has been applied is held
//   (see "Change_Events before the first full refresh" below).
// - `read-result`: one read on request (`requestCurrentState`, Req 8.16, 8.17), applied at once as
//   its own step and update (see "Reads on request" below).
// - `status`: a new Cloud_Connection_Status, with the errors of the Unavailable mark, from the
//   scheduler (Req 8.7, 8.8), with the Health_States recomputed.
// - `recompute`: the Health_States recomputed at the current time, which the scheduler runs on
//   every tick, so items turn Unknown past the Staleness_Threshold even when no data arrives
//   (Req 4.9).
// - `definitions`: the applied Layout_Definitions of the Cloud_Connection changed (administration
//   Req 3.13, 3.17; administration design, "State_Sync change"). `applyDefinitions` reads them
//   from the injected `layoutDefinitions` source, swaps the WorldState's `WorldSettings` for one
//   that holds them, and maps the Layout and computes the Health_States again. The Layout is a
//   pure function of the Inventory and the settings, so the step makes no provider request.
// - `rename`: the name of the Cloud_Connection changed (administration Req 1.3; administration
//   design, "What administration adds to the existing flows", item 2). `renameConnection` sets the
//   WorldState's `connectionName`, so the `data-hall-list` part carries the new name of each of
//   its Data_Halls (hall-model Req 8.9).
// - `removal`: the Cloud_Connection is deleted (administration Req 1.6). `removeConnection` with
//   `announce` first empties the WorldState's Inventory and Layout in one step, so the update
//   removes every Data_Hall of the Cloud_Connection from the Data_Hall list of every client
//   (hall-model Req 8.9), and then drops the Cloud_Connection.
// - `operations`: the Operation_Service adds, replaces, or removes active Operations
//   (`applyOperations`; vm-operations Req 5.8, 5.15, 5.17, design choice 4). Only the WorldState's
//   `operations` change; the step's update comes from the reducer (`apply-operations.ts`).
// - `activity`: up to a given number of the pending Activity_Values of one Data_Hall folded into
//   the fields of its entities and Components (hall-polish Req 26.11; decisions item 50, option
//   A). The Inventory_Service offers the changed values of each activity read (`offerActivity`),
//   which wait in one `ActivityQueue` per Data_Hall, the latest value winning; the refresh
//   scheduler calls `sendActivity` once per second, which runs one `activity` step per Data_Hall
//   with pending values, so each update holds at most the given number of items of one Data_Hall.
//   The step's update comes from the reducer (`apply-activity.ts`).
// After every step that applied, the `onStep` listener receives the WorldState, after the sink
// (vm-operations design choice 5).
// A step whose reducer returns the WorldState unchanged, for example a window of Change_Events
// that are all not newer than the displayed state (Req 5.3), stores nothing and sends nothing. A
// step whose update has no part, because nothing that the clients receive changed, sends nothing.
//
// Serialization. The reducers, the storage (`better-sqlite3` is synchronous), the diff, and the
// sink all run synchronously, and each step runs from start to end in one synchronous call, so two
// steps of a Cloud_Connection never interleave and each one starts from the WorldState that the
// step before left. The only waits are outside steps: a full read in the Inventory_Service and a
// read on request at the Cloud_Adapter. Their results are applied as steps when they arrive.
//
// A full refresh while Change_Events are buffered. The refresh is applied at once as its own step,
// and the buffer stays open until its window closes; its Change_Events are then applied on top of
// the refresh. The reducers discard each Change_Event that is not newer than the last applied
// value of its item, which the refresh records for every item it reports or no longer reports
// (Req 5.3; design choice 13), so a buffered Change_Event older than the refresh changes nothing,
// and one newer than the refresh is kept. Applying the buffer first and the refresh after it would
// instead let the refresh overwrite a Change_Event newer than the refresh until the next refresh.
// Each update still holds the changes of exactly one refresh or of one window (Req 8.10, 8.11).
//
// Change_Events before the first full refresh (Req 5.2, 3.12, 3.19). Until the first full refresh
// has been applied, the state holds no Inventory that a Change_Event could change, so applying a
// window would show a Data_Hall of only the items that it names. A window that closes then is not
// applied but held, in order of receipt, up to MAX_HELD_CHANGE_EVENTS Change_Events. Right after
// the first full refresh is applied, the held Change_Events are applied on top of it as one
// `change-events` step, so each update still holds one refresh or one group of Change_Events
// (Req 8.10, 8.11). The reducers discard each held Change_Event that is not newer than the refresh
// (Req 5.3), and keep each one that the provider sent after taking the refresh's snapshot, which
// the refresh does not hold. Beyond the cap, the oldest held Change_Events are dropped and one
// `change-events-dropped` problem is recorded; the next full refresh gives their state.
//
// Reads on request (Req 8.16 to 8.18). `requestCurrentState(key)` finds the Cloud_Connection of
// the key (every key begins with its Cloud_Connection's encoded identifier, `core/keys.ts`), calls
// the Cloud_Adapter's `readOne`, and applies the result with `applyReadResult`: by the same rules
// as a Change_Event of the item, with the same ordering, and a not-found result as the removal of
// the item. Req 8.18 asks for the rules of a Change_Event; the one-second window of Req 8.11 groups
// Change_Events that the provider sends, and vm-operations reads on request to learn the result of
// an Operation, so the result is applied at once as its own step instead of waiting in the window.
// A Change_Event of the item that is still buffered is applied afterwards and discarded where it is
// not newer than the read. A failed read changes nothing and is returned to the caller.
//
// Storing the Layout (Req 3.18; design choice 3). After each step, the pipeline stores the Layout
// of every Data_Hall that differs from the Layout last stored for it, compared by reference and
// then by value, so a step that only changes health or fields stores nothing. The Layouts last
// stored start as the stored Layout that the initial WorldState carries, which the caller loads
// from storage at startup (`storedLayoutOf`), so a restart stores nothing until a Layout changes.
// A save that throws does not stop the State_Sync: the step's update is still sent, the failure is
// recorded as a `layout-not-stored` problem, and the next step tries the Data_Hall again because
// its Layout still differs from the one last stored. A Data_Hall that leaves the Layout keeps its
// stored row, which is its Previous_Layout should its Region return. A Data_Hall whose stored
// Layout lacks the Middle_Out_Order marker is stored once after the first full refresh even where
// its Layout is unchanged, so the stored row gains the marker and the one-time re-placement of
// hall-polish Requirement 24, criterion 5 is not repeated after the next restart (criterion 6).
//
// Failures inside a step. A reducer that throws (a Change_Event or read result that gives the
// values of another key, or a refresh of another Cloud_Connection) leaves the WorldState as it was
// and is recorded as a `step-failed` problem; in a window, only the failing Change_Event is left
// out. A sink that throws is recorded as `sink-failed`; the step stays applied. No problem text
// holds a credential value or the content of an event.
import type {
  ActivityValues,
  AdapterFailure,
  AdapterResult,
  ChangeEvent,
  CloudAdapter,
  CloudConnectionError,
  CloudConnectionStatus,
  ConnectionId,
  DataHall,
  DataHallId,
  ItemKey,
  LayoutDefinition,
  ReadResult,
  StateSyncUpdate,
  Unsubscribe,
} from "@rackwalk/contract";
import type { Clock, Timers } from "../adapters/runtime.js";
import { entityKey } from "../core/keys.js";
import type { Storage } from "../storage/storage.js";
import { ActivityQueue } from "./activity-queue.js";
import { activityHallOf, applyActivity, lastSentActivity } from "./apply-activity.js";
import { applyReadResult, type ReductionDraft, reduceChangeEvent } from "./apply-event.js";
import { applyOperations, type OperationsChange } from "./apply-operations.js";
import { applyRefresh, type FullRefresh } from "./apply-refresh.js";
import { diff } from "./diff.js";
import {
  EMPTY_REVERSE_INDEX,
  emptyHealth,
  emptyInventory,
  recompute,
  type WorldState,
} from "./world-state.js";

/** The grouping window of Change_Events, from the first buffered Change_Event (Req 8.11). */
export const CHANGE_EVENT_WINDOW_MS = 1_000;

/**
 * The most Change_Events that the State_Sync holds for a Cloud_Connection before its first full
 * refresh has been applied (file header). At the scale target, one full read of about 200,000
 * items and a provider sending tens of Change_Events per second stay far below it.
 */
export const MAX_HELD_CHANGE_EVENTS = 100_000;

/** The kind of a pipeline step (file header). */
export type StepKind =
  | "full-refresh"
  | "change-events"
  | "read-result"
  | "status"
  | "recompute"
  | "definitions"
  | "rename"
  | "removal"
  | "operations"
  | "activity";

/**
 * The applied Layout_Definitions of a Cloud_Connection, at most one per Data_Hall, which the
 * administration `DefinitionStore` supplies (administration design choice 7).
 */
export type LayoutDefinitionSource = (connectionId: ConnectionId) => readonly LayoutDefinition[];

/** What the pipeline hands to the update sink after a step whose update has parts. */
export interface StateSyncEmission {
  readonly step: StepKind;
  /** The changes of the step (Req 8.8 to 8.11); the hub projects it for each client. */
  readonly update: StateSyncUpdate;
  /** The WorldState after the step, from which the hall data of Req 8.2 is served. */
  readonly state: WorldState;
}

/** Receives each update; the update hub (task 14.3) fans it out to the Rackwalk_Clients. */
export type UpdateSink = (emission: StateSyncEmission) => void;

/** The parts of a Cloud_Adapter that the pipeline uses. */
export type StateSyncAdapter = Pick<CloudAdapter, "readOne" | "subscribeChangeEvents">;

/** A problem that the pipeline records; none holds a credential value. */
export type StateSyncProblem =
  | {
      /** The Layout of a Data_Hall could not be stored; the next step tries again (Req 3.18). */
      readonly kind: "layout-not-stored";
      readonly connectionId: ConnectionId;
      readonly dataHall: DataHallId;
      readonly problem: string;
    }
  | {
      /** A reducer threw; the WorldState stayed as it was (or the Change_Event was left out). */
      readonly kind: "step-failed";
      readonly connectionId: ConnectionId;
      readonly step: StepKind;
      readonly problem: string;
    }
  | {
      /**
       * More Change_Events arrived before the first full refresh than the State_Sync holds; the
       * oldest were dropped, and the next full refresh gives their state (file header).
       */
      readonly kind: "change-events-dropped";
      readonly connectionId: ConnectionId;
      readonly dropped: number;
      readonly problem: string;
    }
  | {
      /** The update sink threw; the step stays applied. */
      readonly kind: "sink-failed";
      readonly connectionId: ConnectionId;
      readonly step: StepKind;
      readonly problem: string;
    };

export interface StateSyncOptions {
  readonly clock: Clock;
  readonly timers: Timers;
  /** Where the Layout of each Data_Hall is stored (Req 3.18). */
  readonly storage: Pick<Storage, "saveLayout">;
  readonly sink: UpdateSink;
  /** Receives every problem as it is recorded, for example to log it. */
  readonly onProblem?: (problem: StateSyncProblem) => void;
  /**
   * The applied Layout_Definitions that `applyDefinitions` reads. Absent: no Cloud_Connection has
   * an applied Layout_Definition, as in hall-model.
   */
  readonly layoutDefinitions?: LayoutDefinitionSource;
  /**
   * Called after every step that applied, after the sink, with the WorldState after the step, so
   * the Operation_Service can compare the provider-reported state of each tracked target with the
   * expected result (vm-operations Req 5.4; design choice 5). It may start a step of its own.
   */
  readonly onStep?: StepListener;
}

/** The listener of `StateSyncOptions.onStep`. */
export type StepListener = (connectionId: ConnectionId, state: WorldState) => void;

/** A new Cloud_Connection_Status, which the refresh scheduler gives (Req 8.7). */
export interface ConnectionStatusChange {
  readonly status: CloudConnectionStatus;
  /**
   * The errors of the Unavailable mark (Req 1.4, 1.23), which replace those that the WorldState
   * records. Absent: the recorded errors stay.
   */
  readonly connectionErrors?: readonly CloudConnectionError[];
}

/** The result of `requestCurrentState`. */
export type CurrentStateResult =
  | {
      /** The read result was applied (Req 8.18). */
      readonly outcome: "applied";
      readonly result: ReadResult;
      /** The update of the step; absent where nothing that the clients receive changed. */
      readonly update: StateSyncUpdate | undefined;
    }
  | {
      /** The read failed; nothing was applied. */
      readonly outcome: "read-failed";
      readonly failure: AdapterFailure;
    }
  | {
      /** The reducer rejected the result (a `step-failed` problem); nothing was applied. */
      readonly outcome: "rejected";
      readonly result: ReadResult;
    }
  | {
      /** The Cloud_Connection was removed while the read ran; nothing was applied. */
      readonly outcome: "connection-removed";
    };

/** The pipeline's state of one Cloud_Connection. */
interface Entry {
  readonly connectionId: ConnectionId;
  /** The prefix of every key of the Cloud_Connection: its encoded identifier and `:`. */
  readonly keyPrefix: string;
  readonly adapter: StateSyncAdapter;
  state: WorldState;
  /** The Layout last stored for each Data_Hall, or loaded from storage at startup. */
  readonly stored: Map<DataHallId, DataHall>;
  /**
   * The Data_Halls of `stored` whose stored Layout lacks the Middle_Out_Order marker (hall-polish
   * design choice 24). Each is stored again after its first mapping, with the marker, even where
   * the re-placement left its Layout as it was, so that it is re-placed at most once (Req 24.6).
   */
  readonly unmarked: Set<DataHallId>;
  /** The outstanding `layout-not-stored` problems, by Data_Hall. */
  readonly storeProblems: Map<DataHallId, StateSyncProblem>;
  /** The Change_Events of the open grouping window, in order of receipt. */
  buffer: ReceivedChangeEvent[];
  /** The Change_Events of the windows that closed before the first full refresh (file header). */
  held: ReceivedChangeEvent[];
  /** Cancels the timer that closes the open grouping window; absent while none is open. */
  cancelWindow: (() => void) | undefined;
  unsubscribe: Unsubscribe | undefined;
  /** The pending Activity_Values of each Data_Hall (file header, `activity`). */
  readonly activity: Map<DataHallId, ActivityQueue>;
}

type StepOutcome =
  | { readonly ok: false }
  | { readonly ok: true; readonly update?: StateSyncUpdate };

/** Whether two JSON values are equal: same primitives, same arrays in order, same object keys. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) && a.length === b.length && a.every((value, i) => sameData(value, b[i]))
    );
  }
  if (Array.isArray(b)) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameData(left[key], right[key]))
  );
}

/** A short, secret-free description of a thrown value: its error code or name, never its message. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
  }
  return "a non-error value";
}

export class StateSync {
  readonly #clock: Clock;
  readonly #timers: Timers;
  readonly #storage: Pick<Storage, "saveLayout">;
  readonly #sink: UpdateSink;
  readonly #onProblem: ((problem: StateSyncProblem) => void) | undefined;
  readonly #layoutDefinitions: LayoutDefinitionSource;
  readonly #onStep: StepListener | undefined;
  readonly #entries = new Map<ConnectionId, Entry>();

  constructor(options: StateSyncOptions) {
    this.#clock = options.clock;
    this.#timers = options.timers;
    this.#storage = options.storage;
    this.#sink = options.sink;
    this.#onProblem = options.onProblem;
    this.#layoutDefinitions = options.layoutDefinitions ?? (() => []);
    this.#onStep = options.onStep;
  }

  /** The identifiers of the Cloud_Connections that the pipeline holds, in the order added. */
  get connectionIds(): ConnectionId[] {
    return [...this.#entries.keys()];
  }

  /** The current WorldState of a Cloud_Connection, or undefined. */
  state(connectionId: ConnectionId): WorldState | undefined {
    return this.#entries.get(connectionId)?.state;
  }

  /** The outstanding problems of a Cloud_Connection: the Layouts not stored yet (Req 3.18). */
  recordedProblems(connectionId: ConnectionId): StateSyncProblem[] {
    return [...(this.#entries.get(connectionId)?.storeProblems.values() ?? [])];
  }

  /**
   * Adds a Cloud_Connection with its initial WorldState (`createWorldState`, with the stored Layout
   * from storage and the configured name) and its Cloud_Adapter behind its read gate, and
   * subscribes to the adapter's Change_Events where it offers them (Req 5.2). Sends nothing.
   *
   * @throws RangeError when the pipeline already holds the Cloud_Connection.
   */
  addConnection(initial: WorldState, adapter: StateSyncAdapter): void {
    const { connectionId } = initial;
    if (this.#entries.has(connectionId)) {
      throw new RangeError(`The State_Sync already holds Cloud_Connection ${connectionId}`);
    }
    const stored = new Map<DataHallId, DataHall>();
    const unmarked = new Set<DataHallId>();
    for (const hall of (initial.storedLayout ?? initial.layout).dataHalls) {
      stored.set(hall.id, hall);
      if (initial.storedLayout !== null && !initial.storedMiddleOut.has(hall.id)) {
        unmarked.add(hall.id);
      }
    }
    const entry: Entry = {
      connectionId,
      keyPrefix: entityKey(connectionId, ""),
      adapter,
      state: initial,
      stored,
      unmarked,
      storeProblems: new Map(),
      buffer: [],
      held: [],
      cancelWindow: undefined,
      unsubscribe: undefined,
      activity: new Map(),
    };
    this.#entries.set(connectionId, entry);
    entry.unsubscribe = adapter.subscribeChangeEvents?.((event) => this.#receive(entry, event));
  }

  /**
   * Removes a Cloud_Connection: ends its Change_Event subscription and drops its open grouping
   * window. With `announce`, a `removal` step first empties its Inventory and Layout, so the update
   * removes its Data_Halls from every client's Data_Hall list (file header). Does nothing for a
   * Cloud_Connection that the pipeline does not hold.
   */
  removeConnection(
    connectionId: ConnectionId,
    options: { readonly announce?: boolean } = {},
  ): void {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      return;
    }
    if (options.announce === true) {
      this.#step(entry, "removal", (state) =>
        state.layout.dataHalls.length === 0 && state.inventory.entities.length === 0
          ? state
          : {
              ...state,
              inventory: emptyInventory(connectionId),
              layout: { dataHalls: [] },
              health: emptyHealth(),
              reverseIndex: EMPTY_REVERSE_INDEX,
            },
      );
    }
    this.#entries.delete(connectionId);
    entry.unsubscribe?.();
    entry.cancelWindow?.();
    entry.cancelWindow = undefined;
    entry.buffer = [];
    entry.held = [];
    entry.activity.clear();
  }

  /** Removes every Cloud_Connection. */
  close(): void {
    for (const connectionId of this.connectionIds) {
      this.removeConnection(connectionId);
    }
  }

  /**
   * Applies one full refresh as one step (Req 5.1, 8.10), with the Cloud_Connection_Status of the
   * refresh where given, so both go out in one update. After the first full refresh, the
   * Change_Events held until then are applied as a step of their own (file header). Returns the
   * update of the refresh, or undefined where nothing was sent.
   *
   * @throws RangeError for a Cloud_Connection that the pipeline does not hold.
   */
  applyFullRefresh(
    connectionId: ConnectionId,
    refresh: FullRefresh,
    status?: ConnectionStatusChange,
  ): StateSyncUpdate | undefined {
    const entry = this.#entry(connectionId);
    const outcome = this.#step(entry, "full-refresh", (state, now) =>
      applyRefresh(status === undefined ? state : withStatus(state, status), refresh, now),
    );
    if (entry.state.fullRefreshApplied && entry.held.length > 0) {
      const held = entry.held;
      entry.held = [];
      this.#applyWindow(entry, held);
    }
    return outcome.ok ? outcome.update : undefined;
  }

  /**
   * Sets the Cloud_Connection_Status and recomputes the Health_States as one step (Req 8.7, 8.8).
   *
   * @throws RangeError for a Cloud_Connection that the pipeline does not hold.
   */
  updateStatus(
    connectionId: ConnectionId,
    change: ConnectionStatusChange,
  ): StateSyncUpdate | undefined {
    const entry = this.#entry(connectionId);
    const outcome = this.#step(entry, "status", (state, now) =>
      recompute(withStatus(state, change), now),
    );
    return outcome.ok ? outcome.update : undefined;
  }

  /**
   * Recomputes the Health_States at the current time as one step, so that items whose
   * Health_Signals are older than the Staleness_Threshold turn Unknown (Req 4.9).
   *
   * @throws RangeError for a Cloud_Connection that the pipeline does not hold.
   */
  recomputeNow(connectionId: ConnectionId): StateSyncUpdate | undefined {
    const entry = this.#entry(connectionId);
    const outcome = this.#step(entry, "recompute", (state, now) => recompute(state, now));
    return outcome.ok ? outcome.update : undefined;
  }

  /**
   * Sets the name of a Cloud_Connection as one `rename` step, so the update carries the new name
   * of each of its Data_Halls (file header). Returns the update, or undefined where nothing was
   * sent.
   *
   * @throws RangeError for a Cloud_Connection that the pipeline does not hold.
   */
  renameConnection(connectionId: ConnectionId, name: string): StateSyncUpdate | undefined {
    const entry = this.#entry(connectionId);
    const outcome = this.#step(entry, "rename", (state) =>
      state.connectionName === name ? state : { ...state, connectionName: name },
    );
    return outcome.ok ? outcome.update : undefined;
  }

  /**
   * Reads the applied Layout_Definitions of a Cloud_Connection from the `layoutDefinitions`
   * source, puts them in the WorldState's settings, and maps the Layout and computes the
   * Health_States again as one `definitions` step with one update (administration Req 3.13,
   * 3.17). Makes no provider request. A source that throws is a `step-failed` problem and changes
   * nothing. Returns the update, or undefined where nothing was sent.
   *
   * @throws RangeError for a Cloud_Connection that the pipeline does not hold.
   */
  applyDefinitions(connectionId: ConnectionId): StateSyncUpdate | undefined {
    const entry = this.#entry(connectionId);
    const outcome = this.#step(entry, "definitions", (state, now) => {
      const layoutDefinitions = [...this.#layoutDefinitions(connectionId)];
      return recompute({ ...state, settings: { ...state.settings, layoutDefinitions } }, now);
    });
    return outcome.ok ? outcome.update : undefined;
  }

  /**
   * Adds or replaces active Operations and removes ended ones as one `operations` step
   * (vm-operations Req 5.8, 5.15, 5.17; design choice 4). The Inventory, the Layout, and the
   * Health_States stay as they are; the update carries the active Operations and the records whose
   * pending overlay changed. The Operation_Service calls it. Returns the update, or undefined where
   * nothing was sent.
   *
   * @throws RangeError for a Cloud_Connection that the pipeline does not hold.
   */
  applyOperations(
    connectionId: ConnectionId,
    change: OperationsChange,
  ): StateSyncUpdate | undefined {
    const entry = this.#entry(connectionId);
    let update: StateSyncUpdate | undefined;
    const outcome = this.#step(
      entry,
      "operations",
      (state) => {
        const result = applyOperations(state, change);
        update = result.update;
        return result.state;
      },
      (prev, next) => update ?? diff(prev, next),
    );
    return outcome.ok ? outcome.update : undefined;
  }

  /**
   * Offers the changed Activity_Values of one activity read (hall-polish Req 26.11; file header,
   * `activity`): each item joins the `ActivityQueue` of its Data_Hall, where a later read replaces
   * an unsent value and an item whose values equal those last sent, which its fields hold in the
   * WorldState, leaves the queue. An item that the WorldState does not hold is left out; the full
   * refresh that adds it carries its values. Sends nothing; `sendActivity` does. Does nothing for
   * a Cloud_Connection that the pipeline does not hold, such as one removed while its read ran.
   */
  offerActivity(connectionId: ConnectionId, values: ReadonlyMap<ItemKey, ActivityValues>): void {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      return;
    }
    const byHall = new Map<DataHallId, Map<ItemKey, ActivityValues>>();
    for (const [key, itemValues] of values) {
      const hall = activityHallOf(entry.state, key);
      if (hall === undefined) {
        continue;
      }
      let changes = byHall.get(hall);
      if (changes === undefined) {
        changes = new Map();
        byHall.set(hall, changes);
      }
      changes.set(key, itemValues);
    }
    const lastSent = lastSentActivity(entry.state);
    for (const [hall, changes] of byHall) {
      let queue = entry.activity.get(hall);
      if (queue === undefined) {
        queue = new ActivityQueue();
        entry.activity.set(hall, queue);
      }
      queue.offer(changes, lastSent);
    }
  }

  /** The number of items with unsent Activity_Values of a Cloud_Connection, over its Data_Halls. */
  activityPending(connectionId: ConnectionId): number {
    let pending = 0;
    for (const queue of this.#entries.get(connectionId)?.activity.values() ?? []) {
      pending += queue.pending;
    }
    return pending;
  }

  /**
   * Takes up to `max` items from the `ActivityQueue` of each Data_Hall of the Cloud_Connection and
   * applies each Data_Hall's items as one `activity` step with one update (file header). The
   * refresh scheduler calls it once per second. Returns the updates sent, in code-unit order of the
   * Data_Hall identifiers. Does nothing for a Cloud_Connection that the pipeline does not hold.
   */
  sendActivity(connectionId: ConnectionId, max: number): StateSyncUpdate[] {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      return [];
    }
    const updates: StateSyncUpdate[] = [];
    const halls = [...entry.activity.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const hall of halls) {
      const queue = entry.activity.get(hall) as ActivityQueue;
      if (!entry.state.layout.dataHalls.some(({ id }) => id === hall)) {
        entry.activity.delete(hall); // The Data_Hall left the Layout; its values go nowhere.
        continue;
      }
      if (queue.pending === 0) {
        continue;
      }
      const taken = queue.take(max);
      let update: StateSyncUpdate | undefined;
      const outcome = this.#step(
        entry,
        "activity",
        (state) => {
          const result = applyActivity(state, hall, taken);
          update = result.update;
          return result.state;
        },
        (prev, next) => update ?? diff(prev, next),
      );
      if (outcome.ok && outcome.update !== undefined) {
        updates.push(outcome.update);
      }
    }
    return updates;
  }

  /**
   * Reads the current state of one entity, Component, or Link from its Cloud_Adapter (Req 8.16,
   * 8.17) and applies the result as one step (Req 8.18; file header). vm-operations calls it.
   *
   * @throws RangeError when the key belongs to no Cloud_Connection that the pipeline holds.
   */
  async requestCurrentState(key: ItemKey): Promise<CurrentStateResult> {
    const entry = [...this.#entries.values()].find(({ keyPrefix }) => key.startsWith(keyPrefix));
    if (entry === undefined) {
      throw new RangeError(`No Cloud_Connection of the State_Sync holds the key ${key}`);
    }
    let answer: AdapterResult<ReadResult>;
    try {
      answer = await entry.adapter.readOne(key);
    } catch {
      answer = { outcome: "provider-error", problem: "The read request failed unexpectedly." };
    }
    if (answer.outcome !== "ok") {
      return { outcome: "read-failed", failure: answer };
    }
    if (this.#entries.get(entry.connectionId) !== entry) {
      return { outcome: "connection-removed" };
    }
    const result = answer.value;
    if (result.key !== key) {
      return {
        outcome: "read-failed",
        failure: { outcome: "provider-error", problem: "The read answered for another item." },
      };
    }
    const outcome = this.#step(entry, "read-result", (state, now) =>
      applyReadResult(state, result, now),
    );
    return outcome.ok
      ? { outcome: "applied", result, update: outcome.update }
      : { outcome: "rejected", result };
  }

  // -------------------------------------------------------------------------------------------

  #entry(connectionId: ConnectionId): Entry {
    const entry = this.#entries.get(connectionId);
    if (entry === undefined) {
      throw new RangeError(`The State_Sync holds no Cloud_Connection ${connectionId}`);
    }
    return entry;
  }

  /** Buffers one Change_Event, opening a grouping window where none is open (Req 8.11). */
  #receive(entry: Entry, event: ChangeEvent): void {
    if (this.#entries.get(entry.connectionId) !== entry) {
      return;
    }
    entry.buffer.push({ event, receivedAt: this.#clock.now() });
    if (entry.cancelWindow === undefined) {
      entry.cancelWindow = this.#timers.setTimeout(
        () => this.#closeWindow(entry),
        CHANGE_EVENT_WINDOW_MS,
      );
    }
  }

  /**
   * Applies the Change_Events of the window that closes as one step, or holds them where the first
   * full refresh of the Cloud_Connection has not been applied yet (file header).
   */
  #closeWindow(entry: Entry): void {
    entry.cancelWindow = undefined;
    const batch = entry.buffer;
    entry.buffer = [];
    if (this.#entries.get(entry.connectionId) !== entry || batch.length === 0) {
      return;
    }
    if (!entry.state.fullRefreshApplied) {
      this.#hold(entry, batch);
      return;
    }
    this.#applyWindow(entry, batch);
  }

  /** Holds the Change_Events of a window until the first full refresh, up to the cap. */
  #hold(entry: Entry, batch: readonly ReceivedChangeEvent[]): void {
    entry.held.push(...batch);
    const dropped = entry.held.length - MAX_HELD_CHANGE_EVENTS;
    if (dropped > 0) {
      entry.held.splice(0, dropped);
      this.#problem({
        kind: "change-events-dropped",
        connectionId: entry.connectionId,
        dropped,
        problem: `${dropped} Change_Events that arrived before the first full refresh were dropped; the next full refresh gives their state.`,
      });
    }
  }

  /** Applies a group of Change_Events as one `change-events` step (Req 8.11). */
  #applyWindow(entry: Entry, batch: readonly ReceivedChangeEvent[]): void {
    this.#step(entry, "change-events", (start) =>
      applyChangeEventWindow(start, batch, (error) =>
        this.#problem({
          kind: "step-failed",
          connectionId: entry.connectionId,
          step: "change-events",
          problem: `A Change_Event was left out because it could not be applied (${describe(error)}).`,
        }),
      ),
    );
  }

  /**
   * One step (file header): reduce, keep, store the changed Layouts, diff, send, and call the step
   * listener. `updateOf` gives the update of the step; `diff` unless the reducer computed it.
   */
  #step(
    entry: Entry,
    step: StepKind,
    reduce: (state: WorldState, now: number) => WorldState,
    updateOf: (prev: WorldState, next: WorldState) => StateSyncUpdate = diff,
  ): StepOutcome {
    const prev = entry.state;
    let next: WorldState;
    try {
      next = reduce(prev, this.#clock.now());
    } catch (error) {
      this.#problem({
        kind: "step-failed",
        connectionId: entry.connectionId,
        step,
        problem: `The ${step} step could not be applied and changed nothing (${describe(error)}).`,
      });
      return { ok: false };
    }
    if (next === prev) {
      this.#notifyStep(entry, step);
      return { ok: true };
    }
    entry.state = next;
    this.#storeChangedLayouts(entry);
    const update = updateOf(prev, next);
    if (update.parts.length > 0) {
      try {
        this.#sink({ step, update, state: next });
      } catch (error) {
        this.#problem({
          kind: "sink-failed",
          connectionId: entry.connectionId,
          step,
          problem: `The update sink failed for a ${step} step (${describe(error)}).`,
        });
      }
    }
    this.#notifyStep(entry, step);
    return update.parts.length > 0 ? { ok: true, update } : { ok: true };
  }

  /**
   * Calls the step listener with the current WorldState (vm-operations design choice 5), also
   * after a step that changed nothing, so a read that repeats the expected result is still seen.
   * A listener that throws is recorded as `sink-failed`; the step stays applied.
   */
  #notifyStep(entry: Entry, step: StepKind): void {
    if (this.#onStep === undefined || this.#entries.get(entry.connectionId) !== entry) {
      return;
    }
    try {
      this.#onStep(entry.connectionId, entry.state);
    } catch (error) {
      this.#problem({
        kind: "sink-failed",
        connectionId: entry.connectionId,
        step,
        problem: `The step listener failed for a ${step} step (${describe(error)}).`,
      });
    }
  }

  /**
   * Stores the Layout of every Data_Hall that differs from the one last stored (Req 3.18). Nothing
   * is stored before the first full refresh of the Cloud_Connection has been applied: a Layout
   * from before it holds at most the items of single reads, and storing it would replace the
   * Layout stored before the restart, which is the Previous_Layout of that refresh (Req 3.19).
   */
  #storeChangedLayouts(entry: Entry): void {
    if (!entry.state.fullRefreshApplied) {
      return;
    }
    for (const hall of entry.state.layout.dataHalls) {
      const last = entry.stored.get(hall.id);
      // A stored Layout without the Middle_Out_Order marker is stored again with it (Req 24.6).
      const marked = !entry.unmarked.has(hall.id);
      if (marked && last === hall) {
        continue;
      }
      if (marked && last !== undefined && sameData(last, hall)) {
        entry.stored.set(hall.id, hall);
        continue;
      }
      try {
        // Every Layout of the Layout_Mapper is placed in the Middle_Out_Order.
        this.#storage.saveLayout(hall);
        entry.stored.set(hall.id, hall);
        entry.unmarked.delete(hall.id);
        entry.storeProblems.delete(hall.id);
      } catch (error) {
        const problem: StateSyncProblem = {
          kind: "layout-not-stored",
          connectionId: entry.connectionId,
          dataHall: hall.id,
          problem: `The Layout of Data_Hall ${hall.id} could not be stored (${describe(error)}); the next update tries again.`,
        };
        entry.storeProblems.set(hall.id, problem);
        this.#onProblem?.(problem);
      }
    }
  }

  #problem(problem: StateSyncProblem): void {
    this.#onProblem?.(problem);
  }
}

/** One received Change_Event with its receipt time, as a grouping window holds it. */
export interface ReceivedChangeEvent {
  readonly event: ChangeEvent;
  /** Epoch ms. */
  readonly receivedAt: number;
}

/**
 * The reduction of one closed grouping window (Req 8.11): the Change_Events applied in order of
 * receipt, each with its own receipt time, and then the Layout mapped and the Health_States
 * computed once for the whole window, at the receipt time of the last Change_Event that changed
 * the state (Req 7.2). A Change_Event that cannot be applied is left out and reported through
 * `onFailure`; the others still apply. The same object where no Change_Event changed the state.
 * Pure apart from `onFailure`. The State_Sync runs it as the `change-events` step, and the
 * Requirement 7 benchmark times it.
 */
export function applyChangeEventWindow(
  start: WorldState,
  batch: readonly ReceivedChangeEvent[],
  onFailure: (error: unknown) => void,
): WorldState {
  let state = start;
  let changedAt: number | undefined;
  // Only the last state of the window is kept, so its reductions may share working data.
  const draft: ReductionDraft = {};
  for (const { event, receivedAt } of batch) {
    try {
      const next = reduceChangeEvent(state, event, receivedAt, draft);
      if (next !== state) {
        state = next;
        changedAt = receivedAt;
      }
    } catch (error) {
      onFailure(error);
    }
  }
  return changedAt === undefined ? start : recompute(state, changedAt);
}

/** The WorldState with the new Cloud_Connection_Status and, where given, the Unavailable errors. */
function withStatus(state: WorldState, change: ConnectionStatusChange): WorldState {
  return {
    ...state,
    connectionStatus: change.status,
    problems:
      change.connectionErrors === undefined
        ? state.problems
        : { ...state.problems, connectionErrors: [...change.connectionErrors] },
  };
}
