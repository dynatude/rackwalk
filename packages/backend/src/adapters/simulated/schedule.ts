// The event schedule of the Simulated_Adapter (design.md, "Simulated_Adapter", design choices 11,
// 12, and 14; Req 1.6 to 1.11, 1.13, 1.25). Pure: no I/O, no `Math.random`, no clock. The caller
// passes every time, and the schedule's state is a value that each function takes and returns.
//
// `createSchedule` wraps a generated `SimWorld` in a `ScheduleState`. `advance(state, toTime)`
// makes every migration, fault, and fault recovery that is due up to `toTime` and returns the new
// state with one Change_Event per change. `answerRead` and `answerAuthentication` decide the answer
// to one read request or authentication attempt. The `SimulatedAdapter` (task 10.4) calls
// `advance` with its clock before it answers a request, and sends the Change_Events while its
// Capability_Set includes Change_Events (decisions.md item 6); the schedule returns them always.
//
// Timing. Each rate is a sequence of numbered slots, spaced exactly by the rate: slot `i` (from 1)
// of a rate of `r` per minute is due at `loadedAt + ceil(i * 60,000 / r)` milliseconds, so by
// any time `t`, about `floor(r * (t - loadedAt) / 60,000)` slots are due, also for fractional
// rates, and a rate of 0 or an unset rate has no slot. The state records how many slots of each
// rate are done, and `advance` handles the due events in order of time; at one time, recoveries come
// first, then migrations, then new faults, each in slot order. Each slot draws its random choices
// from its own sub-stream, `fork("schedule:migrations").fork(i)` or `fork("schedule:faults")
// .fork(i)` of the seed's root source, which depends only on the seed and the slot number. So
// `advance(advance(s, t1).state, t2)` gives the state and the changes of `advance(s, t2)` for
// every `t1 <= t2` (Req 1.6).
//
// Migrations (Req 1.7). A migration slot moves one VM to another Host of its Availability_Zone: the
// VM is drawn uniformly from the VMs whose Availability_Zone has at least two Hosts, and its new
// Host uniformly from the other Hosts of that zone. Where no VM is in such a zone, the slot passes
// without a change. The VM keeps its Region, its Availability_Zone, and every other relationship;
// only its Hosting_Association changes, and its Change_Event carries its whole value with all its
// relationships, which replace those displayed (design choice 14).
//
// Faults (Req 1.8, 1.9; design choices 11 and 12). The fault pool holds every item of a kind for
// which an enabled Extension's simulation definition declares fault values, the Hosts and VMs of the
// Compute_Extension among them, and the fallback-kind resources where the fallback kind declares
// fault values, where the item reports at least one of the Health_Signals that the kind's
// `degraded` or `critical` values name. An item that reports none of them, such as a fallback
// resource without a status or a port without a cable, stays out of the pool, so that no fault adds
// a signal to an item that reports no health (generic-resources design.md, design choice 6, which
// amends design choice 12). A fault slot draws one item uniformly from the pool's items that have
// no fault at that moment. That is the draw of a kind weighted by the count of its items without a fault,
// followed by a uniform draw of an item of that kind. Where every item has a fault, the slot passes
// without a change. A fault is Critical with probability 0.3 and Degraded otherwise; a kind that
// declares only one of the two takes that one. The fault sets the declared Health_Signal values,
// adding each signal the item does not report yet, and records the values from before. After the
// Fault_Duration the fault ends: each changed signal gets its value from before back, and each added
// signal is removed again, so the item's Health_Signals equal those from before the fault (Property
// 4). Without a configured Fault_Duration, faults never end (decisions.md item 6).
//
// Spread along Links (network-topology design.md, design choice 8, which amends design choice 12;
// network-topology Req 11.16, 11.17). Where a Component kind's fault declares
// `criticalSpreadsAlong`, a Critical fault on a Component of that kind also sets the `critical`
// values on each other Component that a Link of a named Link_Kind connects to the faulted
// Component, such as the far port of a cable, where that Component reports at least one of the
// signals that the values name (the rule of generic-resources design choice 6). The `degraded`
// values never spread. The fault records the values from before of every Component it touched, and
// its recovery restores them all, so the fault's own item and every touched Component get their
// Health_Signals from before the fault back. A touched Component counts as an item with a fault
// while any fault touches it, so no fault slot draws it. A Critical fault can still spread to a
// Component whose own fault, or another spread, runs. Then each fault that sets a signal on the
// Component keeps, for that signal, the value from before the first of them, and a recovery while
// another of them still sets the signal leaves the signal at the value of the latest of those that
// remain, so the last recovery restores the signals from before the first fault. Each touched
// Component's change is one more change, of the type `spread` after the fault and
// `spread-recovery` after the recovery, with its own Change_Event, so every Change_Event still
// carries one item's whole value.
//
// Derived items (network-topology design.md, design choice 19, which amends design choice 12 again;
// network-topology Req 11.16, 11.17). An item whose provider identifier `isDerivedProviderId`
// accepts, such as the access port that mirrors a Virtual_Interface, mirrors other items, so a fault
// on it would show a failure that no reported item has. The fault pool never holds such an item,
// and a Critical fault never spreads to one.
//
// Read requests (Req 1.10, 1.11, 1.25). Read requests are numbered from 1 in the order they come.
// The answer to read request `n` at time `t` is, in this order of precedence:
// 1. an authentication error while `t` lies in the Authentication_Failure_Period, which runs from
//    `loadedAt + start` up to, not including, `loadedAt + start + length` (decisions.md item 18);
// 2. a provider error where the draw of request `n`'s own sub-stream,
//    `fork("schedule:reads").fork(n).fraction()`, times 100 is below the Read_Failure_Percentage;
// 3. a rate-limit response while the rate-limit quota of the minute of `t` is not used up. Minute
//    `m` counts from the load time, and its quota is `floor(r * (m + 1)) - floor(r * m)` for a
//    Rate_Limit_Rate of `r`, so the quotas add up to `r` per minute also for fractional rates. The
//    first read requests of a minute that 1 and 2 leave use the quota;
// 4. otherwise success.
// So the Read_Failure_Percentage applies to the read requests outside the
// Authentication_Failure_Period, and each minute gives as many rate-limit responses as its quota,
// where it has that many read requests left after 1 and 2. A rate-limit response asks for a retry
// after `SIMULATED_RETRY_PERIOD_MS`. An authentication attempt fails exactly in the
// Authentication_Failure_Period and changes no state.
//
// Provider order. The schedule reports provider order as a sequence number that each change
// increases by 1, starting from 0 for the generated world, and `currentOrder` gives the order as of
// which the state holds. One Cloud_Adapter uses one basis for all its reports (`ProviderOrder`), so
// the `SimulatedAdapter` reports full reads and reads on request at `currentOrder` too.
import {
  ACTIVITY_PERCENT_FIELDS,
  ACTIVITY_VALUE_FIELDS,
  type ActivityValueField,
  type ActivityValues,
  type AdapterFailure,
  type AuthenticationFailurePeriod,
  type AuthResult,
  type ChangeEventValues,
  COMPUTE_KINDS,
  type ConnectionId,
  type FieldValue,
  type ItemKey,
  isDerivedProviderId,
  type KindName,
  type ProviderId,
  type ProviderOrder,
  type RandomSource,
  type RawActivity,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawHost,
  type RawItem,
  type RawLink,
  type RawVm,
  type SimSettings,
} from "@rackwalk/contract";
import { componentKey, entityKey, linkKey } from "../../core/keys.js";
import type { SimActivityItem, SimulationExtension, SimWorld } from "./generate.js";
import { createRandomSource } from "./random.js";

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** The milliseconds per minute, the unit of every rate. */
const MS_PER_MINUTE = 60_000;

/** The share of faults that are Critical (design choice 11); the others are Degraded. */
export const CRITICAL_FAULT_SHARE = 0.3;

/** The retry period that a simulated rate-limit response asks for, in milliseconds. */
export const SIMULATED_RETRY_PERIOD_MS = 1_000;

/** The list of the world that holds an item. */
export type SimCollection =
  | "hosts"
  | "vms"
  | "entities"
  | "components"
  | "links"
  | "fallbackResources";

/** The order in which the fault pool and every scan go through the lists of the world. */
const COLLECTIONS: readonly SimCollection[] = [
  "hosts",
  "vms",
  "entities",
  "components",
  "links",
  "fallbackResources",
];

/** The Health_Signal values that a fault of one kind sets, as a simulation definition declares them. */
export interface SimFaultType {
  readonly kind: KindName;
  readonly degraded?: Readonly<Record<string, FieldValue>>;
  readonly critical?: Readonly<Record<string, FieldValue>>;
  /**
   * For a Component kind with `critical` values: the Link_Kinds along which those values also
   * apply to the connected Components (network-topology design choice 8). Never empty where given.
   */
  readonly criticalSpreadsAlong?: readonly KindName[];
}

/** What the schedule reads of the settings and the Extensions; fixed for the schedule's life. */
export interface ScheduleConfig {
  /** The Cloud_Connection, whose identifier the keys of the Change_Events hold (Req 2.7). */
  readonly connectionId: ConnectionId;
  /** The seed of the world, from which every sub-stream of the schedule forks. */
  readonly seed: number;
  /** Epoch ms at which the Cloud_Connection is loaded: the world's start time. */
  readonly loadedAt: number;
  /** Migration_Rate per minute; 0 where unset. */
  readonly migrationRate: number;
  /** Fault_Rate per minute; 0 where unset. */
  readonly faultRate: number;
  /** Fault_Duration in milliseconds; null where unset, so faults never end. */
  readonly faultDuration: number | null;
  /** Read_Failure_Percentage, 0 to 100; 0 where unset. */
  readonly readFailurePercentage: number;
  /** Rate_Limit_Rate per minute; 0 where unset. */
  readonly rateLimitRate: number;
  /** In milliseconds from `loadedAt`; null where unset. */
  readonly authenticationFailurePeriod: AuthenticationFailurePeriod | null;
  /** The fault values of each kind, each kind once, in the order of the Extensions. */
  readonly faultTypes: readonly SimFaultType[];
  /** The fallback kind of the enabled Extensions, the kind of the fallback-kind resources. */
  readonly fallbackKind: KindName | null;
}

/** The value of one Health_Signal before a fault changed it, or its absence. */
export type PriorSignal =
  | { readonly name: string; readonly value: FieldValue }
  | { readonly name: string; readonly absent: true };

/** A fault on one item, from its start until its recovery. */
export interface ActiveFault {
  /** The fault slot that made the fault, from 1. */
  readonly slot: number;
  readonly collection: SimCollection;
  readonly providerId: ProviderId;
  readonly kind: KindName;
  readonly severity: "Degraded" | "Critical";
  readonly startedAt: number;
  /** When the fault ends: `startedAt` plus the Fault_Duration; null where none is configured. */
  readonly endsAt: number | null;
  /** The values from before the fault of the Health_Signals that it set, in the order it set them. */
  readonly prior: readonly PriorSignal[];
  /**
   * The other Components that the fault's critical values spread to, in the order the fault touched
   * them; absent where the fault touched no other Component (network-topology design choice 8).
   */
  readonly spread?: readonly SpreadTouch[];
}

/** A Component to which a Critical fault spread along a Link, with its values from before. */
export interface SpreadTouch {
  /** The provider identifier of the touched Component, an item of the world's `components`. */
  readonly providerId: ProviderId;
  /**
   * The values from before of the Health_Signals that the fault set on the Component, in the order
   * it set them. For a signal that an earlier fault still sets, the value from before that fault.
   */
  readonly prior: readonly PriorSignal[];
}

/** The read requests answered so far (Req 1.10, 1.11). */
export interface ReadCounters {
  /** The number of read requests answered so far. */
  readonly count: number;
  /** The time of the last read request; null before the first. */
  readonly lastAt: number | null;
  /** The minute from `loadedAt` of the last read request. */
  readonly minute: number;
  /** The rate-limit responses given in that minute. */
  readonly rateLimitedInMinute: number;
}

/** The state of the schedule of one simulated Cloud_Connection: a value, never changed in place. */
export interface ScheduleState {
  readonly config: ScheduleConfig;
  /** The current world, with every change made so far. */
  readonly world: SimWorld;
  /** The time up to which the schedule has advanced, in epoch ms. */
  readonly time: number;
  /** The provider order of the last change; 0 for the generated world. */
  readonly sequence: number;
  /** The migration slots done so far. */
  readonly migrationSlots: number;
  /** The fault slots done so far, also those that passed without a change. */
  readonly faultSlots: number;
  /** The faults that have not ended, in order of their slots, which is the order of `endsAt`. */
  readonly activeFaults: readonly ActiveFault[];
  readonly reads: ReadCounters;
}

interface ChangeCommon {
  /** The time at which the change was due. */
  readonly at: number;
  /** The Change_Event of the change, with the item's whole new value (Req 1.13). */
  readonly event: ChangeEventValues;
}

/** A VM moved to another Host of its Availability_Zone (Req 1.7). */
export interface MigrationChange extends ChangeCommon {
  readonly type: "migration";
  readonly vm: ProviderId;
  readonly region: string;
  readonly availabilityZone: string;
  /** The VM's Host before the migration; null where it had none. */
  readonly fromHost: ProviderId | null;
  readonly toHost: ProviderId;
}

/** A fault started on one item (Req 1.8). */
export interface FaultChange extends ChangeCommon {
  readonly type: "fault";
  readonly fault: ActiveFault;
  /** The item's Health_Signals immediately before the fault. */
  readonly before: readonly RawHealthSignal[];
  /** The item's Health_Signals with the fault. */
  readonly after: readonly RawHealthSignal[];
}

/** A fault ended on one item (Req 1.9). */
export interface RecoveryChange extends ChangeCommon {
  readonly type: "recovery";
  readonly fault: ActiveFault;
  /** The item's Health_Signals immediately before the recovery. */
  readonly before: readonly RawHealthSignal[];
  /** The item's Health_Signals after the recovery. */
  readonly after: readonly RawHealthSignal[];
}

/**
 * A Critical fault's values set on a Component that a Link connects to the faulted Component; it
 * follows the fault's change (network-topology design choice 8).
 */
export interface SpreadChange extends ChangeCommon {
  readonly type: "spread";
  /** The fault that spread, as it started. */
  readonly fault: ActiveFault;
  /** The provider identifier of the touched Component. */
  readonly providerId: ProviderId;
  /** The Component's Health_Signals immediately before the spread. */
  readonly before: readonly RawHealthSignal[];
  /** The Component's Health_Signals with the spread. */
  readonly after: readonly RawHealthSignal[];
}

/** The end of a spread on one Component; it follows the recovery of the fault that spread. */
export interface SpreadRecoveryChange extends ChangeCommon {
  readonly type: "spread-recovery";
  /** The fault that spread and has now ended. */
  readonly fault: ActiveFault;
  /** The provider identifier of the touched Component. */
  readonly providerId: ProviderId;
  /** The Component's Health_Signals immediately before the recovery. */
  readonly before: readonly RawHealthSignal[];
  /** The Component's Health_Signals after the recovery. */
  readonly after: readonly RawHealthSignal[];
}

/** One change that the schedule made. */
export type ScheduleChange =
  | MigrationChange
  | FaultChange
  | RecoveryChange
  | SpreadChange
  | SpreadRecoveryChange;

/** What `advance` returns. */
export interface AdvanceResult {
  readonly state: ScheduleState;
  /** The changes in the order they were made. */
  readonly changes: readonly ScheduleChange[];
  /** The Change_Event of each change, in the same order; provider order increases by 1 each. */
  readonly events: readonly ChangeEventValues[];
}

/** The answer to one read request: go ahead, or a simulated failure. */
export type ReadAnswer = { readonly outcome: "ok" } | AdapterFailure;

/** What `answerRead` returns. */
export interface ReadDecision {
  readonly state: ScheduleState;
  readonly answer: ReadAnswer;
}

// ---------------------------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------------------------

function checkRate(name: string, value: number | undefined, max: number): number {
  const rate = value ?? 0;
  if (!Number.isFinite(rate) || rate < 0 || rate > max) {
    throw new RangeError(`${name} must be a number from 0 to ${max}, not ${rate}`);
  }
  return rate;
}

function faultTypesOf(extensions: readonly Pick<SimulationExtension, "declaration">[]): {
  faultTypes: SimFaultType[];
  fallbackKind: KindName | null;
} {
  const faultTypes: SimFaultType[] = [];
  const seen = new Set<KindName>();
  let fallbackKind: KindName | null = null;
  for (const { declaration } of extensions) {
    fallbackKind ??= declaration.fallbackKind ?? null;
    for (const fault of declaration.simulation?.faults ?? []) {
      if (seen.has(fault.kind) || (fault.degraded === undefined && fault.critical === undefined)) {
        continue;
      }
      seen.add(fault.kind);
      const spreadsAlong = fault.critical === undefined ? [] : (fault.criticalSpreadsAlong ?? []);
      faultTypes.push({
        kind: fault.kind,
        ...(fault.degraded === undefined ? {} : { degraded: fault.degraded }),
        ...(fault.critical === undefined ? {} : { critical: fault.critical }),
        ...(spreadsAlong.length === 0 ? {} : { criticalSpreadsAlong: [...spreadsAlong] }),
      });
    }
  }
  return { faultTypes, fallbackKind };
}

/**
 * The schedule of one simulated Cloud_Connection at the world's start time, which is the time the
 * Cloud_Connection is loaded.
 *
 * @param world The generated world (`generateWorld`).
 * @param settings The Cloud_Connection's Simulated_Adapter settings, durations in milliseconds.
 * @param extensions The enabled Extensions that generated the world, in registry order; their
 *   simulation definitions give the fault values and the fallback kind.
 * @param connectionId The Cloud_Connection, for the keys of the Change_Events.
 */
export function createSchedule(
  world: SimWorld,
  settings: SimSettings,
  extensions: readonly Pick<SimulationExtension, "declaration">[],
  connectionId: ConnectionId,
): ScheduleState {
  const faultDuration = settings.faultDuration ?? null;
  if (faultDuration !== null && (!Number.isSafeInteger(faultDuration) || faultDuration < 1)) {
    throw new RangeError(`Fault_Duration must be whole milliseconds from 1, not ${faultDuration}`);
  }
  const period = settings.authenticationFailurePeriod ?? null;
  if (
    period !== null &&
    (!Number.isSafeInteger(period.start) ||
      period.start < 0 ||
      !Number.isSafeInteger(period.length) ||
      period.length < 1)
  ) {
    throw new RangeError("The Authentication_Failure_Period needs whole milliseconds");
  }
  const { faultTypes, fallbackKind } = faultTypesOf(extensions);
  const config: ScheduleConfig = {
    connectionId,
    seed: world.seed,
    loadedAt: world.startTime,
    migrationRate: checkRate("Migration_Rate", settings.migrationRate, 1_000),
    faultRate: checkRate("Fault_Rate", settings.faultRate, 1_000),
    faultDuration,
    readFailurePercentage: checkRate(
      "Read_Failure_Percentage",
      settings.readFailurePercentage,
      100,
    ),
    rateLimitRate: checkRate("Rate_Limit_Rate", settings.rateLimitRate, 60),
    authenticationFailurePeriod: period === null ? null : { ...period },
    faultTypes,
    fallbackKind,
  };
  return {
    config,
    world,
    time: world.startTime,
    sequence: 0,
    migrationSlots: 0,
    faultSlots: 0,
    activeFaults: [],
    reads: { count: 0, lastAt: null, minute: 0, rateLimitedInMinute: 0 },
  };
}

/** The provider order as of which the state holds: the sequence number of its last change. */
export function currentOrder(state: ScheduleState): ProviderOrder {
  return { basis: "sequence", value: state.sequence };
}

/** The time at which slot `slot` (from 1) of a rate per minute is due; Infinity for no rate. */
export function slotTime(loadedAt: number, ratePerMinute: number, slot: number): number {
  if (ratePerMinute <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const offset = Math.ceil((slot * MS_PER_MINUTE) / ratePerMinute);
  return Number.isFinite(offset) ? loadedAt + offset : Number.POSITIVE_INFINITY;
}

// ---------------------------------------------------------------------------------------------
// Items of the world
// ---------------------------------------------------------------------------------------------

interface ItemOf {
  hosts: RawHost;
  vms: RawVm;
  entities: RawEntity;
  components: RawComponent;
  links: RawLink;
  fallbackResources: RawFallbackResource;
}

type Lists = { [C in SimCollection]: readonly ItemOf[C][] };

/** What every item of the world has. */
type AnyItem = ItemOf[SimCollection];

/** The key of an item of the world's `collection` in the Cloud_Connection (Req 2.7). */
export function itemKey(
  connectionId: ConnectionId,
  collection: SimCollection,
  id: ProviderId,
): ItemKey {
  switch (collection) {
    case "components":
      return componentKey(connectionId, id);
    case "links":
      return linkKey(connectionId, id);
    default:
      return entityKey(connectionId, id);
  }
}

/** An item of the world's `collection` as a Change_Event or a read on request gives it. */
export function rawItemOf(collection: SimCollection, item: AnyItem): RawItem {
  switch (collection) {
    case "components":
      return { ...(item as RawComponent), category: "component" };
    case "links":
      return { ...(item as RawLink), category: "link" };
    case "fallbackResources":
      return { ...(item as RawFallbackResource), category: "fallback-resource" };
    default:
      return { ...(item as RawEntity), category: "entity" };
  }
}

function zoneKey(region: string, zone: string | undefined): string {
  return `${region}\u0000${zone ?? ""}`;
}

function poolKey(collection: SimCollection, id: ProviderId): string {
  return `${collection}\u0000${id}`;
}

/**
 * Sets the fault values on the signals and records the values from before. `heldPrior` gives, for
 * a signal that an earlier fault still sets on the item, that fault's value from before, which the
 * new fault keeps in place of the current value (network-topology design choice 8).
 */
function applyFault(
  signals: readonly RawHealthSignal[],
  values: Readonly<Record<string, FieldValue>>,
  heldPrior?: (name: string) => PriorSignal | undefined,
): { signals: RawHealthSignal[]; prior: PriorSignal[] } {
  const next = [...signals];
  const prior: PriorSignal[] = [];
  for (const [name, value] of Object.entries(values)) {
    const index = next.findIndex((signal) => signal.name === name);
    const current = next[index];
    const held = heldPrior?.(name);
    if (current === undefined) {
      prior.push(held ?? { name, absent: true });
      next.push({ name, value });
    } else {
      prior.push(held ?? { name, value: current.value });
      next[index] = { name, value };
    }
  }
  return { signals: next, prior };
}

/** The item of the world whose Health_Signals a fault set, with their values from before. */
interface Touch {
  readonly collection: SimCollection;
  readonly providerId: ProviderId;
  readonly prior: readonly PriorSignal[];
}

/** Every item that a fault touched: its own item first, then the Components it spread to. */
function touchesOf(fault: ActiveFault): Touch[] {
  const own: Touch = {
    collection: fault.collection,
    providerId: fault.providerId,
    prior: fault.prior,
  };
  if (fault.spread === undefined) {
    return [own];
  }
  return [
    own,
    ...fault.spread.map(
      (touch): Touch => ({
        collection: "components",
        providerId: touch.providerId,
        prior: touch.prior,
      }),
    ),
  ];
}

/** The values from before that a fault recorded for one item; undefined where it did not touch it. */
function priorOn(
  fault: ActiveFault,
  collection: SimCollection,
  id: ProviderId,
): readonly PriorSignal[] | undefined {
  if (fault.collection === collection && fault.providerId === id) {
    return fault.prior;
  }
  if (collection !== "components") {
    return undefined;
  }
  return fault.spread?.find((touch) => touch.providerId === id)?.prior;
}

/** Restores the values from before a fault, in the reverse order in which the fault set them. */
function restoreSignals(
  signals: readonly RawHealthSignal[],
  prior: readonly PriorSignal[],
): RawHealthSignal[] {
  const next = [...signals];
  for (let position = prior.length - 1; position >= 0; position -= 1) {
    const entry = prior[position];
    if (entry === undefined) {
      continue;
    }
    if ("absent" in entry) {
      const index = next.findLastIndex((signal) => signal.name === entry.name);
      if (index >= 0) {
        next.splice(index, 1);
      }
      continue;
    }
    const index = next.findIndex((signal) => signal.name === entry.name);
    if (index < 0) {
      next.push({ name: entry.name, value: entry.value });
    } else {
      next[index] = { name: entry.name, value: entry.value };
    }
  }
  return next;
}

// ---------------------------------------------------------------------------------------------
// The fault pool: a Fenwick tree over the faultable items, 1 for each item without a fault
// ---------------------------------------------------------------------------------------------

class FenwickTree {
  readonly #tree: Int32Array;
  readonly #size: number;
  #highBit = 1;

  constructor(flags: readonly number[]) {
    this.#size = flags.length;
    this.#tree = new Int32Array(this.#size + 1);
    for (let index = 1; index <= this.#size; index += 1) {
      this.#tree[index] = (this.#tree[index] ?? 0) + (flags[index - 1] ?? 0);
      const parent = index + (index & -index);
      if (parent <= this.#size) {
        this.#tree[parent] = (this.#tree[parent] ?? 0) + (this.#tree[index] ?? 0);
      }
    }
    while (this.#highBit * 2 <= this.#size) {
      this.#highBit *= 2;
    }
  }

  get total(): number {
    let sum = 0;
    for (let index = this.#size; index > 0; index -= index & -index) {
      sum += this.#tree[index] ?? 0;
    }
    return sum;
  }

  add(position: number, delta: number): void {
    for (let index = position + 1; index <= this.#size; index += index & -index) {
      this.#tree[index] = (this.#tree[index] ?? 0) + delta;
    }
  }

  /** The 0-based position of the item with 0-based rank `rank` among the items with flag 1. */
  find(rank: number): number {
    let position = 0;
    let remaining = rank + 1;
    for (let step = this.#highBit; step > 0; step >>= 1) {
      const next = position + step;
      const value = this.#tree[next] ?? 0;
      if (next <= this.#size && value < remaining) {
        position = next;
        remaining -= value;
      }
    }
    return position;
  }
}

interface PoolEntry {
  readonly collection: SimCollection;
  readonly index: number;
  readonly faultType: SimFaultType;
}

interface FaultPool {
  readonly entries: readonly PoolEntry[];
  readonly positions: ReadonlyMap<string, number>;
  readonly tree: FenwickTree;
}

interface MigrationPlan {
  /** The positions in `vms` of the VMs whose Availability_Zone has at least two Hosts. */
  readonly eligible: readonly number[];
  readonly hostsByZone: ReadonlyMap<string, readonly ProviderId[]>;
}

// ---------------------------------------------------------------------------------------------
// One run of `advance`
// ---------------------------------------------------------------------------------------------

/** The working state of one `advance` call: copies of the lists it changes, built when needed. */
class Run {
  readonly #config: ScheduleConfig;
  readonly #lists: Lists;
  readonly #copied = new Set<SimCollection>();
  readonly #indexes = new Map<SimCollection, Map<ProviderId, number>>();
  readonly #active: ActiveFault[];
  #activeHead = 0;
  #pool: FaultPool | undefined;
  #migration: MigrationPlan | undefined;
  readonly #root: RandomSource;
  #migrationRandom: RandomSource | undefined;
  #faultRandom: RandomSource | undefined;
  /** The fault values of each kind. */
  readonly #typeOf = new Map<KindName, SimFaultType>();
  /**
   * The faults that have not ended and touch each item, by `poolKey`, in slot order; built when
   * first needed. An item without an entry has no fault.
   */
  #holds: Map<string, ActiveFault[]> | undefined;
  /** For each Component, the Link_Kind and the other end of each Link that connects it. */
  #linkEnds: Map<ProviderId, { readonly kind: KindName; readonly other: ProviderId }[]> | undefined;
  sequence: number;
  readonly changes: ScheduleChange[] = [];

  constructor(state: ScheduleState) {
    this.#config = state.config;
    for (const faultType of state.config.faultTypes) {
      this.#typeOf.set(faultType.kind, faultType);
    }
    const { world } = state;
    this.#lists = {
      hosts: world.hosts,
      vms: world.vms,
      entities: world.entities,
      components: world.components,
      links: world.links,
      fallbackResources: world.fallbackResources,
    };
    this.#active = [...state.activeFaults];
    this.sequence = state.sequence;
    this.#root = createRandomSource(state.config.seed);
  }

  get lists(): Lists {
    return this.#lists;
  }

  /** The faults that have not ended, in slot order. */
  activeFaults(): ActiveFault[] {
    return this.#active.slice(this.#activeHead);
  }

  nextRecovery(): ActiveFault | undefined {
    return this.#active[this.#activeHead];
  }

  #replace<C extends SimCollection>(collection: C, index: number, item: ItemOf[C]): void {
    if (!this.#copied.has(collection)) {
      const lists: Record<SimCollection, readonly AnyItem[]> = this.#lists;
      lists[collection] = [...this.#lists[collection]];
      this.#copied.add(collection);
    }
    (this.#lists[collection] as ItemOf[C][])[index] = item;
  }

  #indexOf(collection: SimCollection, id: ProviderId): number | undefined {
    let index = this.#indexes.get(collection);
    if (index === undefined) {
      index = new Map();
      const list: readonly AnyItem[] = this.#lists[collection];
      for (const [position, item] of list.entries()) {
        index.set(item.providerId, position);
      }
      this.#indexes.set(collection, index);
    }
    return index.get(id);
  }

  #event(collection: SimCollection, item: AnyItem): ChangeEventValues {
    this.sequence += 1;
    return {
      change: "values",
      key: itemKey(this.#config.connectionId, collection, item.providerId),
      order: { basis: "sequence", value: this.sequence },
      item: rawItemOf(collection, item),
    };
  }

  #kindOf(collection: SimCollection, item: AnyItem): KindName | null {
    return collection === "fallbackResources"
      ? this.#config.fallbackKind
      : (item as RawEntity).kind;
  }

  // --- the faults that touch each item (network-topology design choice 8) ---

  /** The values that a fault sets on each item it touches. */
  #valuesOf(fault: ActiveFault): Readonly<Record<string, FieldValue>> {
    const faultType = this.#typeOf.get(fault.kind);
    return (fault.severity === "Critical" ? faultType?.critical : faultType?.degraded) ?? {};
  }

  #holdsIndex(): Map<string, ActiveFault[]> {
    if (this.#holds === undefined) {
      const holds = new Map<string, ActiveFault[]>();
      for (const fault of this.activeFaults()) {
        for (const touch of touchesOf(fault)) {
          const key = poolKey(touch.collection, touch.providerId);
          const list = holds.get(key);
          if (list === undefined) {
            holds.set(key, [fault]);
          } else {
            list.push(fault);
          }
        }
      }
      this.#holds = holds;
    }
    return this.#holds;
  }

  /** The earliest value from before that a fault still touching the item recorded for a signal. */
  static #heldPrior(
    held: readonly ActiveFault[],
    collection: SimCollection,
    id: ProviderId,
    name: string,
  ): PriorSignal | undefined {
    for (const fault of held) {
      const entry = priorOn(fault, collection, id)?.find((prior) => prior.name === name);
      if (entry !== undefined) {
        return entry;
      }
    }
    return undefined;
  }

  /**
   * What a recovery restores on one item it touched: the values from before, except for each
   * signal that a remaining fault still sets, which keeps the value of the latest such fault.
   */
  #restoration(touch: Touch, remaining: readonly ActiveFault[]): PriorSignal[] {
    return touch.prior.map((entry) => {
      for (let position = remaining.length - 1; position >= 0; position -= 1) {
        const other = remaining[position];
        if (
          other === undefined ||
          priorOn(other, touch.collection, touch.providerId)?.some(
            (prior) => prior.name === entry.name,
          ) !== true
        ) {
          continue;
        }
        const value = this.#valuesOf(other)[entry.name];
        if (value !== undefined) {
          return { name: entry.name, value };
        }
      }
      return entry;
    });
  }

  /**
   * The positions in `components` of the other Components that a Link of a named Link_Kind
   * connects to a Component, each once, in the order of the Links, where the Component reports at
   * least one of the signals named (the rule of generic-resources design choice 6) and is no
   * derived item (network-topology design choice 19).
   */
  #spreadTargets(id: ProviderId, along: readonly KindName[], names: ReadonlySet<string>): number[] {
    if (this.#linkEnds === undefined) {
      const ends = new Map<ProviderId, { kind: KindName; other: ProviderId }[]>();
      const add = (from: ProviderId, kind: KindName, other: ProviderId): void => {
        const list = ends.get(from);
        if (list === undefined) {
          ends.set(from, [{ kind, other }]);
        } else {
          list.push({ kind, other });
        }
      };
      for (const link of this.#lists.links) {
        const [first, second] = link.endpoints;
        add(first, link.kind, second);
        add(second, link.kind, first);
      }
      this.#linkEnds = ends;
    }
    const kinds = new Set(along);
    const seen = new Set<ProviderId>([id]);
    const targets: number[] = [];
    for (const { kind, other } of this.#linkEnds.get(id) ?? []) {
      if (!kinds.has(kind) || seen.has(other) || isDerivedProviderId(other)) {
        continue;
      }
      seen.add(other);
      const index = this.#indexOf("components", other);
      if (index === undefined) {
        continue;
      }
      const reports = this.#lists.components[index]?.healthSignals.some((signal) =>
        names.has(signal.name),
      );
      if (reports === true) {
        targets.push(index);
      }
    }
    return targets;
  }

  // --- the fault pool ---

  /**
   * The pool of faultable items: each item of a kind with fault values that reports at least one
   * Health_Signal that the kind's `degraded` or `critical` values name. Items that report none of
   * them stay out, so that a fault never gives health to an item that reports none; the weighting
   * by kind counts the items in the pool (generic-resources design.md, design choice 6, amending
   * hall-model design choice 12). An item counts as faulted while any fault touches it, also a
   * Component that a Critical fault spread to (network-topology design.md, design choice 8, which
   * amends hall-model design choice 12 again). A derived item, whose provider identifier
   * `isDerivedProviderId` accepts, stays out (network-topology design choice 19).
   */
  #faultPool(): FaultPool {
    if (this.#pool !== undefined) {
      return this.#pool;
    }
    const typeOf = new Map<KindName, SimFaultType>();
    const signalsOf = new Map<KindName, ReadonlySet<string>>();
    for (const faultType of this.#config.faultTypes) {
      typeOf.set(faultType.kind, faultType);
      signalsOf.set(
        faultType.kind,
        new Set([
          ...Object.keys(faultType.degraded ?? {}),
          ...Object.keys(faultType.critical ?? {}),
        ]),
      );
    }
    const byKind = new Map<KindName, PoolEntry[]>();
    for (const collection of COLLECTIONS) {
      const list: readonly AnyItem[] = this.#lists[collection];
      for (const [index, item] of list.entries()) {
        const kind = this.#kindOf(collection, item);
        const faultType = kind === null ? undefined : typeOf.get(kind);
        if (kind === null || faultType === undefined || isDerivedProviderId(item.providerId)) {
          continue;
        }
        const named = signalsOf.get(kind);
        if (!item.healthSignals.some((signal) => named?.has(signal.name) === true)) {
          continue;
        }
        let entries = byKind.get(kind);
        if (entries === undefined) {
          entries = [];
          byKind.set(kind, entries);
        }
        entries.push({ collection, index, faultType });
      }
    }
    const entries: PoolEntry[] = [];
    for (const faultType of this.#config.faultTypes) {
      for (const entry of byKind.get(faultType.kind) ?? []) {
        entries.push(entry);
      }
    }
    const faulted = new Set(
      this.activeFaults().flatMap((fault) =>
        touchesOf(fault).map((touch) => poolKey(touch.collection, touch.providerId)),
      ),
    );
    const positions = new Map<string, number>();
    const flags = entries.map((entry, position) => {
      const id = this.#lists[entry.collection][entry.index]?.providerId;
      const key = poolKey(entry.collection, id as ProviderId);
      positions.set(key, position);
      return faulted.has(key) ? 0 : 1;
    });
    this.#pool = { entries, positions, tree: new FenwickTree(flags) };
    return this.#pool;
  }

  // --- the three kinds of change ---

  /**
   * Ends a fault on its own item and on every Component it spread to, in the order it touched
   * them. An item that no other fault touches gets its values from before back and returns to the
   * pool; on an item that another fault still touches, each signal that one of them sets keeps the
   * value of the latest of them (network-topology design choice 8).
   */
  recover(fault: ActiveFault, at: number): void {
    this.#activeHead += 1;
    const holds = this.#holdsIndex();
    for (const [order, touch] of touchesOf(fault).entries()) {
      const key = poolKey(touch.collection, touch.providerId);
      const remaining = (holds.get(key) ?? []).filter((other) => other !== fault);
      if (remaining.length === 0) {
        holds.delete(key);
      } else {
        holds.set(key, remaining);
      }
      const index = this.#indexOf(touch.collection, touch.providerId);
      const item = index === undefined ? undefined : this.#lists[touch.collection][index];
      if (index === undefined || item === undefined) {
        continue;
      }
      const after = restoreSignals(item.healthSignals, this.#restoration(touch, remaining));
      const next = { ...item, healthSignals: after };
      this.#replace(touch.collection, index, next);
      const position = remaining.length === 0 ? this.#pool?.positions.get(key) : undefined;
      if (position !== undefined) {
        this.#pool?.tree.add(position, 1);
      }
      const event = this.#event(touch.collection, next);
      this.changes.push(
        order === 0
          ? { type: "recovery", at, fault, before: item.healthSignals, after, event }
          : {
              type: "spread-recovery",
              at,
              fault,
              providerId: touch.providerId,
              before: item.healthSignals,
              after,
              event,
            },
      );
    }
  }

  #migrationPlan(): MigrationPlan {
    if (this.#migration !== undefined) {
      return this.#migration;
    }
    const hostsByZone = new Map<string, ProviderId[]>();
    for (const host of this.#lists.hosts) {
      const key = zoneKey(host.region, host.availabilityZone);
      const hosts = hostsByZone.get(key) ?? [];
      hosts.push(host.providerId);
      hostsByZone.set(key, hosts);
    }
    const eligible: number[] = [];
    for (const [position, vm] of this.#lists.vms.entries()) {
      if ((hostsByZone.get(zoneKey(vm.region, vm.availabilityZone))?.length ?? 0) >= 2) {
        eligible.push(position);
      }
    }
    this.#migration = { eligible, hostsByZone };
    return this.#migration;
  }

  migrate(slot: number, at: number): void {
    const plan = this.#migrationPlan();
    if (plan.eligible.length === 0) {
      return;
    }
    this.#migrationRandom ??= this.#root.fork("schedule:migrations");
    const random = this.#migrationRandom.fork(String(slot));
    const position = plan.eligible[random.integer(0, plan.eligible.length - 1)];
    const vm = position === undefined ? undefined : this.#lists.vms[position];
    if (position === undefined || vm === undefined) {
      return;
    }
    const hosting = COMPUTE_KINDS.hostingAssociation;
    const fromHost = vm.pairAssociations?.[hosting]?.[0] ?? null;
    const candidates = (plan.hostsByZone.get(zoneKey(vm.region, vm.availabilityZone)) ?? []).filter(
      (host) => host !== fromHost,
    );
    const toHost = candidates[random.integer(0, candidates.length - 1)];
    if (toHost === undefined) {
      return;
    }
    const next: RawVm = {
      ...vm,
      pairAssociations: { ...(vm.pairAssociations ?? {}), [hosting]: [toHost] },
    };
    this.#replace("vms", position, next);
    this.changes.push({
      type: "migration",
      at,
      vm: vm.providerId,
      region: vm.region,
      availabilityZone: vm.availabilityZone,
      fromHost,
      toHost,
      event: this.#event("vms", next),
    });
  }

  fault(slot: number, at: number): void {
    const pool = this.#faultPool();
    const free = pool.tree.total;
    if (free === 0) {
      return;
    }
    this.#faultRandom ??= this.#root.fork("schedule:faults");
    const random = this.#faultRandom.fork(String(slot));
    const position = pool.tree.find(random.integer(0, free - 1));
    const entry = pool.entries[position];
    const item = entry === undefined ? undefined : this.#lists[entry.collection][entry.index];
    if (entry === undefined || item === undefined) {
      return;
    }
    const { faultType } = entry;
    const severity: ActiveFault["severity"] =
      faultType.critical === undefined
        ? "Degraded"
        : faultType.degraded === undefined || random.fraction() < CRITICAL_FAULT_SHARE
          ? "Critical"
          : "Degraded";
    const values = (severity === "Critical" ? faultType.critical : faultType.degraded) ?? {};
    const holds = this.#holdsIndex();
    const { signals: after, prior } = applyFault(item.healthSignals, values);
    const next = { ...item, healthSignals: after };
    this.#replace(entry.collection, entry.index, next);
    pool.tree.add(position, -1);

    // The spread of a Critical fault along the declared Links (network-topology design choice 8).
    const spread: SpreadTouch[] = [];
    const spreadItems: { readonly before: RawComponent; readonly next: RawComponent }[] = [];
    const along = faultType.criticalSpreadsAlong;
    if (severity === "Critical" && entry.collection === "components" && along !== undefined) {
      const names = new Set(Object.keys(values));
      for (const index of this.#spreadTargets(item.providerId, along, names)) {
        const target = this.#lists.components[index];
        if (target === undefined) {
          continue;
        }
        const key = poolKey("components", target.providerId);
        const held = holds.get(key) ?? [];
        const applied = applyFault(target.healthSignals, values, (name) =>
          Run.#heldPrior(held, "components", target.providerId, name),
        );
        const touched: RawComponent = { ...target, healthSignals: applied.signals };
        this.#replace("components", index, touched);
        spread.push({ providerId: target.providerId, prior: applied.prior });
        spreadItems.push({ before: target, next: touched });
        const targetPosition = held.length === 0 ? pool.positions.get(key) : undefined;
        if (targetPosition !== undefined) {
          pool.tree.add(targetPosition, -1);
        }
      }
    }

    const { faultDuration } = this.#config;
    const fault: ActiveFault = {
      slot,
      collection: entry.collection,
      providerId: item.providerId,
      kind: faultType.kind,
      severity,
      startedAt: at,
      endsAt: faultDuration === null ? null : at + faultDuration,
      prior,
      ...(spread.length === 0 ? {} : { spread }),
    };
    this.#active.push(fault);
    for (const touch of touchesOf(fault)) {
      const key = poolKey(touch.collection, touch.providerId);
      const list = holds.get(key);
      if (list === undefined) {
        holds.set(key, [fault]);
      } else {
        list.push(fault);
      }
    }
    this.changes.push({
      type: "fault",
      at,
      fault,
      before: item.healthSignals,
      after,
      event: this.#event(entry.collection, next),
    });
    for (const { before, next: touched } of spreadItems) {
      this.changes.push({
        type: "spread",
        at,
        fault,
        providerId: touched.providerId,
        before: before.healthSignals,
        after: touched.healthSignals,
        event: this.#event("components", touched),
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// advance
// ---------------------------------------------------------------------------------------------

/**
 * Makes every migration, fault, and recovery due after `state.time` up to and including `toTime`
 * (Req 1.7 to 1.9) and returns the new state with one Change_Event per change (Req 1.13). The input
 * state is not changed. `advance(advance(s, t1).state, t2)` equals `advance(s, t2)` in state and,
 * taken together, in changes, for `s.time <= t1 <= t2` (Req 1.6).
 */
export function advance(state: ScheduleState, toTime: number): AdvanceResult {
  if (!Number.isSafeInteger(toTime)) {
    throw new RangeError(`The time ${toTime} is not whole epoch milliseconds`);
  }
  if (toTime < state.time) {
    throw new RangeError(`The schedule is at ${state.time} and cannot go back to ${toTime}`);
  }
  const { config } = state;
  const run = new Run(state);
  let migrationSlots = state.migrationSlots;
  let faultSlots = state.faultSlots;
  for (;;) {
    const recovery = run.nextRecovery();
    const recoveryAt = recovery?.endsAt ?? Number.POSITIVE_INFINITY;
    const migrationAt = slotTime(config.loadedAt, config.migrationRate, migrationSlots + 1);
    const faultAt = slotTime(config.loadedAt, config.faultRate, faultSlots + 1);
    const at = Math.min(recoveryAt, migrationAt, faultAt);
    if (at > toTime) {
      break;
    }
    if (recovery !== undefined && recoveryAt === at) {
      run.recover(recovery, at);
    } else if (migrationAt === at) {
      migrationSlots += 1;
      run.migrate(migrationSlots, at);
    } else {
      faultSlots += 1;
      run.fault(faultSlots, at);
    }
  }
  const { lists } = run;
  const world: SimWorld =
    run.changes.length === 0
      ? state.world
      : {
          ...state.world,
          hosts: lists.hosts,
          vms: lists.vms,
          entities: lists.entities,
          components: lists.components,
          links: lists.links,
          fallbackResources: lists.fallbackResources,
        };
  return {
    state: {
      ...state,
      world,
      time: toTime,
      sequence: run.sequence,
      migrationSlots,
      faultSlots,
      activeFaults: run.activeFaults(),
    },
    changes: run.changes,
    events: run.changes.map((change) => change.event),
  };
}

// ---------------------------------------------------------------------------------------------
// Read requests and authentication attempts
// ---------------------------------------------------------------------------------------------

/** Whether `at` lies in the Authentication_Failure_Period (Req 1.25; decisions.md item 18). */
export function inAuthenticationFailurePeriod(config: ScheduleConfig, at: number): boolean {
  const period = config.authenticationFailurePeriod;
  if (period === null) {
    return false;
  }
  const offset = at - config.loadedAt;
  return offset >= period.start && offset < period.start + period.length;
}

const AUTHENTICATION_ERROR: AdapterFailure = {
  outcome: "authentication-error",
  problem: "Simulated authentication error during the Authentication_Failure_Period",
};

/** The answer to an authentication attempt at `at` (Req 1.25). Changes no state. */
export function answerAuthentication(state: ScheduleState, at: number): AuthResult {
  return inAuthenticationFailurePeriod(state.config, at) ? AUTHENTICATION_ERROR : { outcome: "ok" };
}

/** The rate-limit quota of minute `minute` (from 0) for a rate per minute. */
export function rateLimitQuota(ratePerMinute: number, minute: number): number {
  return Math.floor(ratePerMinute * (minute + 1)) - Math.floor(ratePerMinute * minute);
}

/**
 * The answer to the next read request, at `at` (Req 1.10, 1.11, 1.25), as the module comment
 * states, with the state that counts it. Read requests come in order of time, from the load time.
 */
export function answerRead(state: ScheduleState, at: number): ReadDecision {
  const { config, reads } = state;
  if (!Number.isSafeInteger(at) || at < config.loadedAt) {
    throw new RangeError(`A read request at ${at} comes before the load time ${config.loadedAt}`);
  }
  if (reads.lastAt !== null && at < reads.lastAt) {
    throw new RangeError(`A read request at ${at} comes before the one at ${reads.lastAt}`);
  }
  const count = reads.count + 1;
  const minute = Math.floor((at - config.loadedAt) / MS_PER_MINUTE);
  let rateLimitedInMinute = minute === reads.minute ? reads.rateLimitedInMinute : 0;
  let answer: ReadAnswer;
  if (inAuthenticationFailurePeriod(config, at)) {
    answer = AUTHENTICATION_ERROR;
  } else if (
    createRandomSource(config.seed).fork("schedule:reads").fork(String(count)).fraction() * 100 <
    config.readFailurePercentage
  ) {
    answer = { outcome: "provider-error", problem: "Simulated provider error" };
  } else if (rateLimitedInMinute < rateLimitQuota(config.rateLimitRate, minute)) {
    rateLimitedInMinute += 1;
    answer = {
      outcome: "rate-limited",
      problem: "Simulated rate-limit response",
      retryPeriod: SIMULATED_RETRY_PERIOD_MS,
    };
  } else {
    answer = { outcome: "ok" };
  }
  return {
    state: { ...state, reads: { count, lastAt: at, minute, rateLimitedInMinute } },
    answer,
  };
}

// ---------------------------------------------------------------------------------------------
// Measured activity (hall-polish Req 26.8, 26.9)
// ---------------------------------------------------------------------------------------------
//
// The measured Activity_Values of the items that `simulatedActivityItems` names are random walks
// that depend on the seed and the read time only, so the same seed, Activity_Interval, and read time
// give the same values however many reads came before (Req 26.9). Each value of one item's field is
// a piecewise-linear walk through random knots: knot `j` lies at the epoch time `j × S`, where S is
// `ACTIVITY_KNOT_SPACING_INTERVALS` Activity_Intervals, and holds a uniform draw of [0, 1) from a
// hash of the activity salt, the item's provider identifier, the field, and `j`. Between two knots
// the value moves linearly, so it is continuous in time and needs no earlier state.
//
// A percentage is 100 times the walk, so it moves by at most 100 / 6, about 16.7, percentage points
// in any span of one Activity_Interval, within the 20 points of Req 26.8 also for a read that comes a
// little late. Traffic is 10 to the power of a walk over [2, 10], from 100 bits per second, which
// steps to 0, to 10,000,000,000. The values are measured, not stepped: the Simulated_Adapter
// reports them through `stepActivity` (Req 26.10).
//
// The salt is three words drawn from the root's fork `activity` of the seed, a stream of its own,
// so the activity leaves the draws of every other sub-stream, and so every earlier seed-pinned
// world and schedule, as they were.

/** The spacing of the knots of each activity walk, in Activity_Intervals. */
export const ACTIVITY_KNOT_SPACING_INTERVALS = 6;

/** The most percentage points that a simulated percentage moves in one Activity_Interval (Req 26.8). */
export const MAX_ACTIVITY_PERCENT_CHANGE = 20;

/** The range of the base-10 logarithm of simulated traffic in bits per second. */
export const SIMULATED_TRAFFIC_LOG10 = { min: 2, max: 10 } as const;

/** What the activity walks of one simulated Cloud_Connection depend on: the seed and the interval. */
export interface ActivityWalk {
  /** Three words from the root's fork `activity` of the seed. */
  readonly salt: readonly [number, number, number];
  /** The Activity_Interval in milliseconds, above 0. */
  readonly intervalMs: number;
}

/**
 * The activity walks of the seed for an Activity_Interval in milliseconds (Req 26.8).
 *
 * @throws RangeError where the interval is not whole milliseconds above 0.
 */
export function createActivityWalk(seed: number, intervalMs: number): ActivityWalk {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new RangeError(
      `The Activity_Interval must be whole milliseconds above 0, not ${intervalMs}`,
    );
  }
  const stream = createRandomSource(seed).fork("activity");
  const word = () => stream.integer(0, 0xffff_ffff) | 0;
  return { salt: [word(), word(), word()], intervalMs };
}

/** The finalizer of MurmurHash3: spreads every input bit over the 32-bit result. */
function mix32(value: number): number {
  let h = value | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h | 0;
}

/** A 32-bit hash of the UTF-16 code units of a string, FNV-1a with a final mix. */
function hashText(text: string, salt: number): number {
  let h = 0x811c9dc5 ^ salt;
  for (let index = 0; index < text.length; index += 1) {
    h = Math.imul(h ^ text.charCodeAt(index), 0x01000193);
  }
  return mix32(h);
}

/** The draw of [0, 1) at knot `knot` of the walk of one item's field. */
function knotDraw(walk: ActivityWalk, itemHash: number, field: number, knot: number): number {
  const [, s1, s2] = walk.salt;
  let h = mix32(itemHash ^ Math.imul(field + 1, 0x9e3779b9));
  h = mix32(h ^ s1 ^ Math.imul(knot | 0, 0x85ebca6b));
  h = mix32(h ^ s2 ^ Math.floor(knot / 0x1_0000_0000));
  return (h >>> 0) / 0x1_0000_0000;
}

/** The walk of one item's field at `at`, in [0, 1). */
function walkAt(walk: ActivityWalk, itemHash: number, field: number, at: number): number {
  const spacing = walk.intervalMs * ACTIVITY_KNOT_SPACING_INTERVALS;
  const knot = Math.floor(at / spacing);
  const along = (at - knot * spacing) / spacing;
  const from = knotDraw(walk, itemHash, field, knot);
  const to = knotDraw(walk, itemHash, field, knot + 1);
  return from + (to - from) * along;
}

/** The measured value of one Activity_Value field from its walk. */
function measuredValue(field: ActivityValueField, walkValue: number): number {
  if ((ACTIVITY_PERCENT_FIELDS as readonly ActivityValueField[]).includes(field)) {
    return 100 * walkValue;
  }
  const { min, max } = SIMULATED_TRAFFIC_LOG10;
  return 10 ** (min + (max - min) * walkValue);
}

/**
 * The measured Activity_Values of the items at the read time `at` (Req 26.8, 26.9): one
 * `RawActivity` per item, in the order of `items`, with a value for each of the item's fields. The
 * result depends only on the walk (the seed and the Activity_Interval), the items, and `at`.
 */
export function measuredActivityAt(
  walk: ActivityWalk,
  items: readonly SimActivityItem[],
  at: number,
): RawActivity[] {
  if (!Number.isSafeInteger(at)) {
    throw new RangeError(`The read time ${at} is not whole epoch milliseconds`);
  }
  return items.map((item): RawActivity => {
    const itemHash = hashText(item.providerId, walk.salt[0]);
    const values: ActivityValues = {};
    for (const field of item.fields) {
      const index = ACTIVITY_VALUE_FIELDS.indexOf(field);
      values[field] = measuredValue(field, walkAt(walk, itemHash, index, at));
    }
    return { category: item.category, kind: item.kind, providerId: item.providerId, values };
  });
}
