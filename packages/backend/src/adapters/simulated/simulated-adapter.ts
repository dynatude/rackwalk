// The Simulated_Adapter (design.md, "Cloud_Adapter" and "Simulated_Adapter"; Req 1.10 to 1.13,
// 1.25, 8.16, 8.17, 9.9). It implements `CloudAdapter` over the seeded world (`generateWorld`) and
// its event schedule (`createSchedule`, `advance`, `answerRead`), with an injected clock.
//
// Time. The adapter holds the schedule state privately. Before it answers any call, and on each
// `tick()`, it advances the schedule to the clock's `now()`, so every migration, fault, and recovery
// due by then has happened. A clock that goes back is treated as standing still, because the
// schedule cannot go back. The Cloud_Connection is loaded at the construction time (or the given
// `loadedAt`), from which the Authentication_Failure_Period and the rate-limit minutes count.
//
// Requests. `authenticate` fails exactly in the Authentication_Failure_Period (Req 1.25).
// `retrieveInventory` and `readOne` are read requests: each takes the next answer of the schedule,
// which is an authentication error in the Authentication_Failure_Period, then a provider error at
// the Read_Failure_Percentage, then a rate-limit response with the retry period
// `SIMULATED_RETRY_PERIOD_MS` at the Rate_Limit_Rate, else success (Req 1.10, 1.11, 1.25). A full
// read reports the world: the Extension items of the features that the Capability_Set includes
// only, because `generateWorld` keeps only those (Req 9.9), and no incomplete read (design
// choice 17). A read on request gives the item's current values with the relationships it holds,
// or not-found where the world does not report the item (Req 8.16, 8.17). Both report the provider
// order `currentOrder`, the basis of the Change_Events too.
//
// Change_Events (Req 1.13). `subscribeChangeEvents` is present exactly where the Capability_Set
// includes Change_Events. Each advance sends its Change_Events, in order, to every subscriber at
// that moment; changes made while no one subscribes reach the next full read only. Delivery happens
// when the adapter advances, which is on each call and on each `tick()`. The adapter itself starts
// no timer: where a `ticker` is injected, the adapter starts it while at least one subscription is
// open and stops it after the last one ends, and each tick of the ticker advances the adapter.
// Production wiring: the adapter factory (task 13.5) or the refresh scheduler (task 14.2) passes a
// ticker built on a real timer, such as `setInterval` with a period of one second, and a clock of
// `Date.now`. Tests pass a fake clock and either a fake ticker or call `tick()` directly.
//
// Operations (vm-operations Req 1.1, 1.2). `operations` is present exactly where the Capability_Set
// holds an Operation; `simulated-operations.ts` implements it over this adapter's world, and a
// successful Operation's change reaches the subscribers as one Change_Event.
//
// Activity (hall-polish Req 26.5, 26.8 to 26.10). `readActivity` is present exactly where the
// Capability_Set includes an activity feature, which `simulatedCapabilitySet` leaves out while the
// Activity_Interval is 0. Each call is a read request; on success it reports the walks of
// `measuredActivityAt` at the clock's time, stepped through `stepActivity`.
//
// A sink that throws does not stop the delivery to other sinks or the call that advanced the
// adapter: the error goes to `onSinkError`, which by default throws it again in a microtask so that
// it is not lost.
import {
  ACTIVITY_FEATURE_IDS,
  ACTIVITY_INTERVAL_DEFAULT_SECONDS,
  type ActivityRead,
  type ActivityValues,
  type AdapterOperations,
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  type ChangeEvent,
  type ChangeEventSink,
  type CloudAdapter,
  type CloudConnection,
  type CloudSignInDescriptor,
  type ItemKey,
  type OperationTarget,
  type ProviderId,
  type RawEntity,
  type RawInventory,
  type ReadResult,
  type SimulatedItemChange,
  type SimulatedOperationTarget,
  type Unsubscribe,
} from "@rackwalk/contract";
import { entityKey } from "../../core/keys.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { stepActivity } from "../activity-steps.js";
import { simulatedCapabilitySet } from "./capabilities.js";
import {
  generateWorld,
  type SimActivityItem,
  type SimWorld,
  simulatedActivityItems,
} from "./generate.js";
import {
  type ActivityWalk,
  advance,
  answerAuthentication,
  answerRead,
  createActivityWalk,
  createSchedule,
  currentOrder,
  measuredActivityAt,
  type ReadAnswer,
  rawItemOf,
  type ScheduleState,
  type SimCollection,
} from "./schedule.js";
import { chooseSimulationSeed, resolveSimulationSeed } from "./seed.js";
import { SIMULATED_CLOUD_SIGN_IN } from "./sign-in.js";
import {
  applyItemChange,
  type ChangeableCollection,
  type ChangeablePosition,
  createSimulatedOperations,
  type OperableCollection,
  type OperablePosition,
  type SimulationTimers,
} from "./simulated-operations.js";

export { SIMULATED_CLOUD_SIGN_IN };

/** Gives the current time in epoch milliseconds. Production passes `Date.now`. */
export interface SimulationClock {
  now(): number;
}

/**
 * Calls `onTick` repeatedly from `start` until the returned function is called. The adapter
 * starts it while a Change_Event subscription is open.
 */
export interface SimulationTicker {
  start(onTick: () => void): () => void;
}

/** The parts of a Cloud_Connection that the Simulated_Adapter reads. */
export type SimulatedConnection = Pick<
  CloudConnection,
  "id" | "simSettings" | "capabilityRemovals" | "excludedResourceTypes"
>;

export interface SimulatedAdapterOptions {
  /** The Cloud_Connection; its `simSettings` must be present. */
  readonly connection: SimulatedConnection;
  /** The Extension_Registry, which holds the enabled Extensions only. */
  readonly registry: Pick<ExtensionRegistry, "declarations">;
  readonly clock: SimulationClock;
  /** Epoch ms at which the Cloud_Connection is loaded or saved; `clock.now()` by default. */
  readonly loadedAt?: number;
  /** Chooses the seed where the settings configure none; `chooseSimulationSeed` by default. */
  readonly chooseSeed?: () => number;
  /** Drives the delivery of Change_Events while a subscription is open; none by default. */
  readonly ticker?: SimulationTicker;
  /** Receives the error of a sink that throws; by default it is thrown again in a microtask. */
  readonly onSinkError?: (error: unknown) => void;
  /** Starts the Operation_Delay timers of simulated Operations; the global `setTimeout` by default. */
  readonly timers?: SimulationTimers;
}

const OPERABLE: ReadonlySet<SimCollection> = new Set<OperableCollection>([
  "hosts",
  "vms",
  "entities",
  "components",
]);

/** The lists whose items a related change of a simulated Operation can change (design choice 18). */
const CHANGEABLE: ReadonlySet<SimCollection> = new Set<ChangeableCollection>([
  ...(OPERABLE as ReadonlySet<OperableCollection>),
  "links",
]);

/** The lists of the world in the order in which a read on request looks for a provider identifier. */
const LOOKUP_ORDER: readonly SimCollection[] = [
  "hosts",
  "vms",
  "entities",
  "components",
  "links",
  "fallbackResources",
];

interface Position {
  readonly collection: SimCollection;
  readonly index: number;
}

function itemAt(world: SimWorld, position: Position): { providerId: ProviderId } | undefined {
  const list: readonly { providerId: ProviderId }[] = world[position.collection];
  return list[position.index];
}

function rethrowLater(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

/** A simulated Cloud_Adapter for one Cloud_Connection. */
export class SimulatedAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet;
  readonly cloudSignIn: CloudSignInDescriptor = SIMULATED_CLOUD_SIGN_IN;
  /** Present exactly where the Capability_Set includes Change_Events (Req 1.13). */
  readonly subscribeChangeEvents?: (sink: ChangeEventSink) => Unsubscribe;
  /** The seed of the world: the configured one or the one chosen at construction (Req 1.6). */
  readonly seed: number;
  /** Present exactly where the Capability_Set holds an Operation (vm-operations Req 1.1). */
  readonly operations?: AdapterOperations;
  /**
   * Present exactly where the Capability_Set includes an activity feature, which holds while the
   * Activity_Interval is above 0 (hall-polish Req 26.5).
   */
  readonly readActivity?: () => Promise<AdapterResult<ActivityRead>>;

  readonly #connectionId: SimulatedConnection["id"];
  readonly #registry: Pick<ExtensionRegistry, "declarations">;
  /** The activity walks of the seed; built at the first activity read. */
  #activityWalk: ActivityWalk | undefined;
  /** The items with Activity_Values; the world's item set does not change, so built once. */
  #activityItems: readonly SimActivityItem[] | undefined;
  /** The stepped values last reported for each item, by category and provider identifier (Req 26.10). */
  readonly #reportedActivity = new Map<string, ActivityValues>();
  readonly #activityIntervalMs: number;
  readonly #clock: SimulationClock;
  readonly #ticker: SimulationTicker | undefined;
  readonly #onSinkError: (error: unknown) => void;
  readonly #sinks = new Set<ChangeEventSink>();
  #stopTicker: (() => void) | undefined;
  #state: ScheduleState;
  /**
   * Where each provider identifier sits in the world. The schedule replaces items in place, so the
   * positions stay valid; a lookup checks the identifier and rebuilds the index if it does not.
   */
  #positions: Map<ProviderId, Position> | undefined;

  constructor(options: SimulatedAdapterOptions) {
    const { connection, registry, clock } = options;
    const settings = connection.simSettings;
    if (settings === undefined) {
      throw new TypeError(
        `The Cloud_Connection ${connection.id} has no Simulated_Adapter settings`,
      );
    }
    this.#connectionId = connection.id;
    this.#registry = registry;
    this.#activityIntervalMs =
      settings.activityInterval ?? ACTIVITY_INTERVAL_DEFAULT_SECONDS.simulated * 1_000;
    this.#clock = clock;
    this.#ticker = options.ticker;
    this.#onSinkError = options.onSinkError ?? rethrowLater;
    this.capabilitySet = simulatedCapabilitySet(registry, connection);
    this.seed = resolveSimulationSeed(settings, options.chooseSeed ?? chooseSimulationSeed);
    const world = generateWorld(settings, registry.declarations, this.seed, {
      capabilitySet: this.capabilitySet,
      excludedResourceTypes: connection.excludedResourceTypes,
      startTime: options.loadedAt ?? clock.now(),
    });
    this.#state = createSchedule(world, settings, registry.declarations, connection.id);
    if (this.capabilitySet.includes(CHANGE_EVENTS_FEATURE)) {
      this.subscribeChangeEvents = (sink) => this.#subscribe(sink);
    }
    if (
      this.#activityIntervalMs > 0 &&
      ACTIVITY_FEATURE_IDS.some((id) => this.capabilitySet.includes(id))
    ) {
      this.readActivity = () => this.#readActivity();
    }
    const capabilities = new Set(this.capabilitySet);
    const hasOperation = registry.declarations.some((resolved) =>
      resolved.declaration.operations.some((operation) => capabilities.has(operation.feature)),
    );
    if (hasOperation) {
      this.operations = createSimulatedOperations({
        settings,
        seed: this.seed,
        changes: registry.declarations.flatMap(
          (resolved) => resolved.module.simulation?.operationChanges ?? [],
        ),
        world: {
          targetOf: (target) => this.#operationTarget(target),
          apply: (target, change) => this.#applyOperationChange(target, change),
          applyTo: (providerId, change) => this.#applyRelatedChange(providerId, change),
        },
        ...(options.timers === undefined ? {} : { timers: options.timers }),
      });
    }
  }

  /**
   * Advances the simulation to the clock's current time and sends the Change_Events of the changes
   * due by then to the subscribers. The ticker calls it; tests may call it directly.
   */
  tick(): void {
    this.#advance();
  }

  authenticate(): Promise<AuthResult> {
    const at = this.#advance();
    return Promise.resolve(answerAuthentication(this.#state, at));
  }

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    const answer = this.#read();
    if (answer.outcome !== "ok") {
      return Promise.resolve(answer);
    }
    const { world } = this.#state;
    const entities: RawEntity[] = [...world.hosts, ...world.vms];
    for (const entity of world.entities) {
      entities.push(entity);
    }
    return Promise.resolve({
      outcome: "ok",
      value: {
        order: currentOrder(this.#state),
        regions: world.regions.map((region) => ({ ...region })),
        availabilityZones: world.availabilityZones.map((zone) => ({ ...zone })),
        entities,
        components: [...world.components],
        links: [...world.links],
        fallbackResources: [...world.fallbackResources],
        incompleteReads: [],
      },
    });
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    const answer = this.#read();
    if (answer.outcome !== "ok") {
      return Promise.resolve(answer);
    }
    const order = currentOrder(this.#state);
    const position = this.#find(key);
    if (position === undefined) {
      return Promise.resolve({ outcome: "ok", value: { result: "not-found", key, order } });
    }
    const list: readonly Parameters<typeof rawItemOf>[1][] = this.#state.world[position.collection];
    const item = list[position.index];
    if (item === undefined) {
      return Promise.resolve({ outcome: "ok", value: { result: "not-found", key, order } });
    }
    return Promise.resolve({
      outcome: "ok",
      value: { result: "found", key, order, item: rawItemOf(position.collection, item) },
    });
  }

  // --- internals ---

  /**
   * One read of the Activity_Values (hall-polish Req 26.5, 26.8, 26.10). It is a read request, so it
   * takes the schedule's next answer like any other read (Req 1.10, 1.11, 1.25), and a failure
   * leaves the reported values as they were. On success it measures the walks of every item at the
   * clock's time and reports each through `stepActivity`, given the values it reported before.
   */
  #readActivity(): Promise<AdapterResult<ActivityRead>> {
    const answer = this.#read();
    if (answer.outcome !== "ok") {
      return Promise.resolve(answer);
    }
    this.#activityWalk ??= createActivityWalk(this.seed, this.#activityIntervalMs);
    this.#activityItems ??= simulatedActivityItems(
      this.#state.world,
      this.#registry.declarations,
      this.capabilitySet,
    );
    const measured = measuredActivityAt(this.#activityWalk, this.#activityItems, this.#state.time);
    const items = measured.map((raw) => {
      const key = `${raw.category}\u0000${raw.providerId}`;
      const values = stepActivity(raw, this.#reportedActivity.get(key));
      this.#reportedActivity.set(key, values);
      return { ...raw, values };
    });
    return Promise.resolve({ outcome: "ok", value: { items } });
  }

  /** Advances the schedule to the clock's time, sends its Change_Events, and returns that time. */
  #advance(): number {
    const at = Math.max(this.#clock.now(), this.#state.time);
    const { state, events } = advance(this.#state, at);
    this.#state = state;
    if (events.length > 0 && this.subscribeChangeEvents !== undefined) {
      this.#deliver(events);
    }
    return at;
  }

  /** Advances and takes the schedule's answer to the next read request. */
  #read(): ReadAnswer {
    const at = this.#advance();
    const { state, answer } = answerRead(this.#state, at);
    this.#state = state;
    return answer;
  }

  #deliver(events: readonly ChangeEvent[]): void {
    const sinks = [...this.#sinks];
    for (const event of events) {
      for (const sink of sinks) {
        try {
          sink(event);
        } catch (error) {
          this.#onSinkError(error);
        }
      }
    }
  }

  #subscribe(sink: ChangeEventSink): Unsubscribe {
    // Each subscription is its own entry, so the same function subscribed twice gets each event twice.
    const entry: ChangeEventSink = (event) => sink(event);
    this.#sinks.add(entry);
    if (this.#sinks.size === 1 && this.#ticker !== undefined) {
      this.#stopTicker = this.#ticker.start(() => this.tick());
    }
    return () => {
      if (!this.#sinks.delete(entry)) {
        return;
      }
      if (this.#sinks.size === 0 && this.#stopTicker !== undefined) {
        const stop = this.#stopTicker;
        this.#stopTicker = undefined;
        stop();
      }
    };
  }

  /** Where the world holds the Operation target, or undefined where it does not report it. */
  #operablePosition(target: OperationTarget): OperablePosition | undefined {
    this.#advance();
    const position = this.#position(target.providerId);
    if (position === undefined || !OPERABLE.has(position.collection)) {
      return undefined;
    }
    const list: readonly SimWorld[OperableCollection][number][] =
      this.#state.world[position.collection as OperableCollection];
    const item = list[position.index];
    if (item === undefined || item.kind !== target.kind) {
      return undefined;
    }
    if (
      target.entityProviderId !== undefined &&
      "entityProviderId" in item &&
      item.entityProviderId !== target.entityProviderId
    ) {
      return undefined;
    }
    return { collection: position.collection as OperableCollection, index: position.index };
  }

  #operationTarget(target: OperationTarget): SimulatedOperationTarget | undefined {
    const position = this.#operablePosition(target);
    if (position === undefined) {
      return undefined;
    }
    const list: readonly SimWorld[OperableCollection][number][] =
      this.#state.world[position.collection];
    const item = list[position.index];
    return item === undefined
      ? undefined
      : {
          providerId: item.providerId,
          kind: item.kind,
          fields: { ...item.fields },
          healthSignals: [...item.healthSignals],
        };
  }

  #applyOperationChange(target: OperationTarget, change: SimulatedItemChange): boolean {
    const position = this.#operablePosition(target);
    if (position === undefined) {
      return false;
    }
    this.#commitChange(position, change);
    return true;
  }

  /** Applies a related change to the entity, Component, or Link with the provider identifier (design choice 18). */
  #applyRelatedChange(providerId: ProviderId, change: SimulatedItemChange): boolean {
    this.#advance();
    const position = this.#position(providerId);
    if (position === undefined || !CHANGEABLE.has(position.collection)) {
      return false;
    }
    this.#commitChange(
      { collection: position.collection as ChangeableCollection, index: position.index },
      change,
    );
    return true;
  }

  #commitChange(position: ChangeablePosition, change: SimulatedItemChange): void {
    const { state, event } = applyItemChange(this.#state, position, change);
    this.#state = state;
    if (this.subscribeChangeEvents !== undefined) {
      this.#deliver([event]);
    }
  }

  /** Where the world holds the item of `key`, or undefined where it does not report the item. */
  #find(key: ItemKey): Position | undefined {
    const prefix = entityKey(this.#connectionId, "" as ProviderId);
    if (!key.startsWith(prefix)) {
      return undefined;
    }
    return this.#position(key.slice(prefix.length) as ProviderId);
  }

  /** Where the world holds the item with the provider identifier, or undefined. */
  #position(providerId: ProviderId): Position | undefined {
    const { world } = this.#state;
    const position = this.#index(false).get(providerId);
    if (position !== undefined && itemAt(world, position)?.providerId === providerId) {
      return position;
    }
    // The world moved an item since the index was built: rebuild it once.
    const rebuilt = this.#index(position !== undefined).get(providerId);
    return rebuilt !== undefined && itemAt(world, rebuilt)?.providerId === providerId
      ? rebuilt
      : undefined;
  }

  #index(rebuild: boolean): Map<ProviderId, Position> {
    if (this.#positions !== undefined && !rebuild) {
      return this.#positions;
    }
    const positions = new Map<ProviderId, Position>();
    const { world } = this.#state;
    for (const collection of LOOKUP_ORDER) {
      const list: readonly { providerId: ProviderId }[] = world[collection];
      for (const [index, item] of list.entries()) {
        if (!positions.has(item.providerId)) {
          positions.set(item.providerId, { collection, index });
        }
      }
    }
    this.#positions = positions;
    return positions;
  }
}
