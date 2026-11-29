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
  type AdapterFailure,
  type AuthenticationFailurePeriod,
  type AuthResult,
  type ChangeEventValues,
  COMPUTE_KINDS,
  type ConnectionId,
  type FieldValue,
  type ItemKey,
  type KindName,
  type ProviderId,
  type ProviderOrder,
  type RandomSource,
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
import type { SimulationExtension, SimWorld } from "./generate.js";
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

/** One change that the schedule made. */
export type ScheduleChange = MigrationChange | FaultChange | RecoveryChange;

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
      faultTypes.push({
        kind: fault.kind,
        ...(fault.degraded === undefined ? {} : { degraded: fault.degraded }),
        ...(fault.critical === undefined ? {} : { critical: fault.critical }),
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

/** Sets the fault values on the signals and records the values from before. */
function applyFault(
  signals: readonly RawHealthSignal[],
  values: Readonly<Record<string, FieldValue>>,
): { signals: RawHealthSignal[]; prior: PriorSignal[] } {
  const next = [...signals];
  const prior: PriorSignal[] = [];
  for (const [name, value] of Object.entries(values)) {
    const index = next.findIndex((signal) => signal.name === name);
    const current = next[index];
    if (current === undefined) {
      prior.push({ name, absent: true });
      next.push({ name, value });
    } else {
      prior.push({ name, value: current.value });
      next[index] = { name, value };
    }
  }
  return { signals: next, prior };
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
  sequence: number;
  readonly changes: ScheduleChange[] = [];

  constructor(state: ScheduleState) {
    this.#config = state.config;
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

  // --- the fault pool ---

  /**
   * The pool of faultable items: each item of a kind with fault values that reports at least one
   * Health_Signal that the kind's `degraded` or `critical` values name. Items that report none of
   * them stay out, so that a fault never gives health to an item that reports none; the weighting
   * by kind counts the items in the pool (generic-resources design.md, design choice 6, amending
   * hall-model design choice 12).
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
        if (kind === null || faultType === undefined) {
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
      this.activeFaults().map((fault) => poolKey(fault.collection, fault.providerId)),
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

  recover(fault: ActiveFault, at: number): void {
    this.#activeHead += 1;
    const index = this.#indexOf(fault.collection, fault.providerId);
    const item = index === undefined ? undefined : this.#lists[fault.collection][index];
    if (index === undefined || item === undefined) {
      return;
    }
    const after = restoreSignals(item.healthSignals, fault.prior);
    const next = { ...item, healthSignals: after };
    this.#replace(fault.collection, index, next);
    const position = this.#pool?.positions.get(poolKey(fault.collection, fault.providerId));
    if (position !== undefined) {
      this.#pool?.tree.add(position, 1);
    }
    this.changes.push({
      type: "recovery",
      at,
      fault,
      before: item.healthSignals,
      after,
      event: this.#event(fault.collection, next),
    });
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
    const { signals: after, prior } = applyFault(item.healthSignals, values);
    const next = { ...item, healthSignals: after };
    this.#replace(entry.collection, entry.index, next);
    pool.tree.add(position, -1);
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
    };
    this.#active.push(fault);
    this.changes.push({
      type: "fault",
      at,
      fault,
      before: item.healthSignals,
      after,
      event: this.#event(entry.collection, next),
    });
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
