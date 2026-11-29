// Feature: hall-model, Property 4: Fault recovery is a round trip.
// For all generated items and faults, the item's input Health_Signals after the Simulated_Adapter
// recovers the fault equal the item's input Health_Signals immediately before the fault was applied.
//
// **Validates: Requirements 1.8, 1.9**
//
// Each case takes Simulated_Adapter settings from `arbSimSettings` (all three registries), then
// forces a positive Fault_Rate and a Fault_Duration and draws a Migration_Rate, so that faults
// happen, recover, and interleave with migrations. Some cases also make the world small with at
// least two Hosts per Availability_Zone, so that migrations often move a VM that has a fault. The
// schedule advances from the load time over a horizon that reaches past the first fault's recovery,
// in steps split at random times, so that faults also carry over from one `advance` call to the
// next.
//
// The test replays the Change_Events of the changes, in order, over the generated world: each event
// carries the item's whole value (Req 1.13), so the replay is the item's reported state after every
// change, and the test checks that the replay ends at the schedule's final world. For each fault,
// the item's Health_Signals immediately before the fault are its replayed Health_Signals just before
// the fault's event, and those after the recovery are its replayed Health_Signals just after the
// recovery's event. The test checks:
// - a fault only hits an item without a fault (Req 1.8), and each recovery comes exactly
//   Fault_Duration after its fault, for every fault whose Fault_Duration ends within the horizon,
//   and for no other (Req 1.9);
// - the item's own Health_Signals after the recovery equal those immediately before the fault,
//   name, value, and order, also where a migration moved the VM during its fault (Req 1.9).
// The schedule reports raw Health_Signals, which carry no receipt time: the Inventory_Service stamps
// the receipt time when it normalizes a read (Req 2.9). So the own-signal comparison has no stamps
// to leave out.
//
// Input Health_Signals. Where the item's kind declares related-signal inputs (Req 4.17 to 4.20), its
// input Health_Signals also hold the own Health_Signals of related Hall_Items, which other faults,
// other recoveries, and migrations may change while the fault lasts. The property then holds as
// stated only where nothing touched the related Hall_Items in between, so the test reads it as
// follows: for up to two recovered faults per case, preferring items of the fixture kinds that
// declare related inputs (Fixture_Appliance, Fixture_Segment, Fixture_Port, Fixture_Cable), it
// normalizes the replayed world immediately before the fault and right after the recovery, both
// with the same receipt time, and assembles the item's input Health_Signals (`buildHealthInputIndex`)
// from each. Where no change between the fault and the recovery touched the item or any Hall_Item in
// either set of its related inputs, the two assembled inputs must be equal, own and related. A fault
// or a recovery touches its item; a migration touches the VM and both of its Hosts, the only items
// whose relationships it changes, and the VM's Components: the inputs of a Host and of a Host's
// Components leave out the VMs that the Host runs and those VMs' Components (Req 4.6, 4.18), so a
// migration can add a VM's Component to, or drop it from, the related inputs of a Component of
// either Host, such as a co-member of a group entity, without changing that Component's values.
// Because the two normalizations share one receipt time, the
// stamps are equal and the comparison includes them. The cases where some change did touch a
// related Hall_Item are counted, not checked, because there the inputs may differ by design.
//
// The coverage test samples cases with a fixed seed and checks that faults of every kind that
// declares fault values occur, Critical and Degraded, that recoveries occur, also of faults that an
// `advance` step boundary splits, that migrations move VMs with a fault before those faults recover,
// and that the input check runs with related inputs present and is also skipped for interaction.
//
// Runtime. The horizon is at most the first fault time plus the Fault_Duration plus two minutes,
// with the Fault_Duration at most 180 seconds, so a case at 1,000 faults and migrations per minute
// makes about 10,000 changes. The input check normalizes at most four worlds per case.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type FeatureId,
  type ItemKey,
  type KindName,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawInventory,
  type RawLink,
  type SimSettings,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import {
  arbSimRegistry,
  arbSimSettings,
  type SimSettingsCase,
} from "../../../test/support/arb/sim-settings.js";
import { FIXTURE_KINDS } from "../../../test/support/fixture-extension.js";
import { entityKey } from "../../core/keys.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { buildHealthInputIndex, type HealthInputs } from "../../health/inputs.js";
import { normalize } from "../../inventory/normalize.js";
import { simulatedCapabilitySet } from "./capabilities.js";
import { generateWorld, type SimWorld } from "./generate.js";
import {
  advance,
  createSchedule,
  type FaultChange,
  itemKey,
  type RecoveryChange,
  type ScheduleChange,
  type SimCollection,
} from "./schedule.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1_000;
const MAX_FAULT_DURATION_SECONDS = 180;
const MAX_EXTRA_MS = 120_000;
/** The recovered faults per case whose assembled input Health_Signals the test compares. */
const MAX_INPUT_CHECKS = 2;

/** The fixture kinds whose declarations take related Health_Signals as inputs (Req 4.17 to 4.20). */
const RELATED_INPUT_KINDS: ReadonlySet<KindName> = new Set([
  FIXTURE_KINDS.appliance,
  FIXTURE_KINDS.segment,
  FIXTURE_KINDS.port,
  FIXTURE_KINDS.cable,
]);

/** What a case takes of the generated settings case; a regression case gives only these. */
type RecoveryBase = Pick<
  SimSettingsCase,
  "registry" | "seed" | "loadedAt" | "capabilityRemovals"
> & {
  readonly connectionConfig: Pick<SimSettingsCase["connectionConfig"], "id">;
};

interface RecoveryCase {
  readonly base: RecoveryBase;
  readonly settings: SimSettings;
  readonly capabilityRemovals: readonly FeatureId[];
  /** The end of the run, in ms after the load time. */
  readonly horizon: number;
  /** The times, in ms after the load time, at which the run splits into `advance` steps. */
  readonly cuts: readonly number[];
}

const arbFaultRate: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 60 }), weight: 4 },
  { arbitrary: fc.double({ min: 0.5, max: 60, noNaN: true }), weight: 2 },
  { arbitrary: fc.integer({ min: 61, max: 1_000 }), weight: 1 },
  { arbitrary: fc.constant(1_000), weight: 1 },
);

const arbMigrationRate: fc.Arbitrary<number | undefined> = fc.oneof(
  { arbitrary: fc.constant(undefined), weight: 1 },
  { arbitrary: fc.integer({ min: 1, max: 120 }), weight: 3 },
  { arbitrary: fc.double({ min: 0.5, max: 60, noNaN: true }), weight: 1 },
  { arbitrary: fc.constant(1_000), weight: 1 },
);

const arbFaultDurationMs: fc.Arbitrary<number> = fc
  .oneof(
    { arbitrary: fc.constant(1), weight: 1 },
    { arbitrary: fc.integer({ min: 1, max: 30 }), weight: 3 },
    { arbitrary: fc.integer({ min: 1, max: MAX_FAULT_DURATION_SECONDS }), weight: 2 },
  )
  .map((seconds) => seconds * MS_PER_SECOND);

/** Small worlds with at least two Hosts per Availability_Zone, where migrations hit faulted VMs. */
const arbDenseCounts = fc.record({
  regionCount: fc.constant(1),
  availabilityZonesPerRegion: fc.integer({ min: 1, max: 2 }),
  hostsPerAvailabilityZone: fc.integer({ min: 2, max: 4 }),
  vmsPerAvailabilityZone: fc.integer({ min: 1, max: 4 }),
});

const arbRecoveryCase: fc.Arbitrary<RecoveryCase> = fc
  .record({
    base: arbSimSettings({ registry: arbSimRegistry }),
    faultRate: arbFaultRate,
    faultDuration: arbFaultDurationMs,
    migrationRate: arbMigrationRate,
    dense: fc.option(arbDenseCounts, { nil: undefined, freq: 2 }),
    extra: fc.integer({ min: 0, max: MAX_EXTRA_MS }),
    // Millionths of the horizon; `fc.double` would put most cuts at the ends.
    cutFractions: fc.array(fc.integer({ min: 0, max: 1_000_000 }), { maxLength: 4 }),
  })
  .map(({ base, faultRate, faultDuration, migrationRate, dense, extra, cutFractions }) => {
    const { migrationRate: _drawnMigrationRate, ...others } = base.settings;
    const settings: SimSettings = { ...others, faultRate, faultDuration };
    if (migrationRate !== undefined) {
      settings.migrationRate = migrationRate;
    }
    if (dense !== undefined) {
      Object.assign(settings, dense, { hideHosts: false });
    }
    // The first fault is due at ceil(60,000 / Fault_Rate); its recovery Fault_Duration later.
    const horizon = Math.ceil(MS_PER_MINUTE / faultRate) + faultDuration + extra;
    const cuts = cutFractions
      .map((millionths) => Math.floor((millionths * horizon) / 1_000_000))
      .sort((a, b) => a - b);
    return {
      base,
      settings,
      capabilityRemovals: dense === undefined ? base.capabilityRemovals : [],
      horizon,
      cuts,
    };
  });

// ---------------------------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------------------------

type AnyRawItem = RawEntity | RawComponent | RawLink | RawFallbackResource;

interface Slot {
  readonly collection: SimCollection;
  item: AnyRawItem;
}

/** The replayed state: each item of the world by key, in the world's order. */
type Replay = Map<ItemKey, Slot>;

interface Run {
  readonly registry: ExtensionRegistry;
  readonly connectionId: ConnectionId;
  readonly capabilitySet: ReturnType<typeof simulatedCapabilitySet>;
  readonly world: SimWorld;
  readonly finalWorld: SimWorld;
  readonly changes: readonly ScheduleChange[];
  /** The index in `changes` of the first change of each `advance` step after the first. */
  readonly stepStarts: readonly number[];
  readonly end: number;
}

function runCase(c: RecoveryCase): Run {
  const { base, settings } = c;
  // `arbSimSettings` always gives the Cloud_Connection an identifier; the schema leaves it optional.
  const connectionId = base.connectionConfig.id;
  if (connectionId === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  const capabilitySet = simulatedCapabilitySet(base.registry, {
    simSettings: settings,
    capabilityRemovals: c.capabilityRemovals,
  });
  const world = generateWorld(settings, base.registry.declarations, base.seed, {
    capabilitySet,
    excludedResourceTypes: [],
    startTime: base.loadedAt,
  });
  let state = createSchedule(world, settings, base.registry.declarations, connectionId);
  const changes: ScheduleChange[] = [];
  const stepStarts: number[] = [];
  for (const offset of [...c.cuts, c.horizon]) {
    if (changes.length > 0) {
      stepStarts.push(changes.length);
    }
    const step = advance(state, base.loadedAt + offset);
    state = step.state;
    changes.push(...step.changes);
  }
  return {
    registry: base.registry,
    connectionId,
    capabilitySet,
    world,
    finalWorld: state.world,
    changes,
    stepStarts,
    end: base.loadedAt + c.horizon,
  };
}

const COLLECTIONS: readonly SimCollection[] = [
  "hosts",
  "vms",
  "entities",
  "components",
  "links",
  "fallbackResources",
];

function replayOf(connectionId: ConnectionId, world: SimWorld): Replay {
  const replay: Replay = new Map();
  for (const collection of COLLECTIONS) {
    const list: readonly AnyRawItem[] = world[collection];
    for (const item of list) {
      replay.set(itemKey(connectionId, collection, item.providerId), { collection, item });
    }
  }
  return replay;
}

/** Applies one change's Change_Event to the replay; returns the item's slot. */
function applyEvent(replay: Replay, change: ScheduleChange): Slot {
  const { event } = change;
  const slot = replay.get(event.key);
  expect(slot, `The event's key ${event.key} names an item of the world`).toBeDefined();
  const { category: _category, ...item } = event.item;
  (slot as Slot).item = item as AnyRawItem;
  return slot as Slot;
}

/** The raw full read of a replayed world, as the Simulated_Adapter reports it. */
function rawInventoryOf(world: SimWorld, replay: Replay): RawInventory {
  const lists: Record<SimCollection, AnyRawItem[]> = {
    hosts: [],
    vms: [],
    entities: [],
    components: [],
    links: [],
    fallbackResources: [],
  };
  for (const { collection, item } of replay.values()) {
    lists[collection].push(item);
  }
  return {
    order: { basis: "sequence", value: 0 },
    regions: world.regions.map((region) => ({ ...region })),
    availabilityZones: world.availabilityZones.map((zone) => ({ ...zone })),
    entities: [...lists.hosts, ...lists.vms, ...lists.entities] as RawEntity[],
    components: lists.components as RawComponent[],
    links: lists.links as RawLink[],
    fallbackResources: lists.fallbackResources as RawFallbackResource[],
    incompleteReads: [],
  };
}

function inputsAt(run: Run, replay: Replay, key: ItemKey): HealthInputs | undefined {
  const { inventory } = normalize({
    raw: rawInventoryOf(run.world, replay),
    topology: [],
    registry: run.registry,
    capabilitySet: run.capabilitySet,
    connectionId: run.connectionId,
    receivedAt: run.end,
  });
  return buildHealthInputIndex(inventory, run.registry.declarations).inputsOf(key);
}

/** The keys of the Components of each entity of the world, by the entity's provider identifier. */
type ComponentsOf = ReadonlyMap<string, readonly ItemKey[]>;

function componentsOfEntities(connectionId: ConnectionId, world: SimWorld): ComponentsOf {
  const byEntity = new Map<string, ItemKey[]>();
  for (const component of world.components) {
    const keys = byEntity.get(component.entityProviderId) ?? [];
    keys.push(itemKey(connectionId, "components", component.providerId));
    byEntity.set(component.entityProviderId, keys);
  }
  return byEntity;
}

/**
 * The keys of the items whose values or relationships a change sets and, for a migration, of the
 * VM's Components, whose place in the related inputs of either Host's Components follows the VM's
 * Hosting_Association (Req 4.6, 4.18).
 */
function touchedBy(
  connectionId: ConnectionId,
  componentsOf: ComponentsOf,
  change: ScheduleChange,
): ItemKey[] {
  if (change.type !== "migration") {
    return [change.event.key];
  }
  const keys = [
    change.event.key,
    entityKey(connectionId, change.toHost),
    ...(componentsOf.get(change.vm) ?? []),
  ];
  if (change.fromHost !== null) {
    keys.push(entityKey(connectionId, change.fromHost));
  }
  return keys;
}

interface Stats {
  readonly faultKinds: Set<KindName>;
  readonly severities: Set<string>;
  recoveries: number;
  recoveriesAcrossSteps: number;
  migrationsOnFaultedVms: number;
  recoveriesAfterMigration: number;
  inputChecks: number;
  inputChecksWithRelated: number;
  inputChecksSkipped: number;
}

function emptyStats(): Stats {
  return {
    faultKinds: new Set(),
    severities: new Set(),
    recoveries: 0,
    recoveriesAcrossSteps: 0,
    migrationsOnFaultedVms: 0,
    recoveriesAfterMigration: 0,
    inputChecks: 0,
    inputChecksWithRelated: 0,
    inputChecksSkipped: 0,
  };
}

interface FaultSpan {
  readonly faultIndex: number;
  readonly recoveryIndex: number;
  readonly fault: FaultChange;
  readonly recovery: RecoveryChange;
}

/** Pairs each recovery with its fault by fault slot. */
function faultSpans(changes: readonly ScheduleChange[]): FaultSpan[] {
  const open = new Map<number, { index: number; fault: FaultChange }>();
  const spans: FaultSpan[] = [];
  for (const [index, change] of changes.entries()) {
    if (change.type === "fault") {
      open.set(change.fault.slot, { index, fault: change });
    } else if (change.type === "recovery") {
      const start = open.get(change.fault.slot);
      expect(start, `Recovery of fault slot ${change.fault.slot} follows its fault`).toBeDefined();
      if (start !== undefined) {
        open.delete(change.fault.slot);
        spans.push({
          faultIndex: start.index,
          recoveryIndex: index,
          fault: start.fault,
          recovery: change,
        });
      }
    }
  }
  return spans;
}

/** The recovered faults whose assembled inputs are compared, related-input kinds first. */
function inputCandidates(spans: readonly FaultSpan[]): FaultSpan[] {
  const related = spans.filter((span) => RELATED_INPUT_KINDS.has(span.fault.fault.kind));
  const others = spans.filter((span) => !RELATED_INPUT_KINDS.has(span.fault.fault.kind));
  return [...related, ...others].slice(0, MAX_INPUT_CHECKS);
}

function relatedKeys(inputs: HealthInputs | undefined): ItemKey[] {
  return (inputs?.related ?? []).map((related) => related.key);
}

function checkCase(c: RecoveryCase, stats: Stats): void {
  const run = runCase(c);
  const { changes, connectionId } = run;
  const duration = c.settings.faultDuration as number;
  const spans = faultSpans(changes);
  const candidates = inputCandidates(spans);
  // The change indexes around which the input check needs the replayed world.
  const snapshotAt = new Set(candidates.flatMap((span) => [span.faultIndex, span.recoveryIndex]));
  // The generated world's Components; neither faults nor migrations add or remove one.
  const componentsOf = componentsOfEntities(connectionId, run.world);

  // Replay every change's Change_Event, keeping the signals around each fault and recovery.
  const replay = replayOf(connectionId, run.world);
  const beforeFault = new Map<number, readonly RawHealthSignal[]>();
  const afterRecovery = new Map<number, readonly RawHealthSignal[]>();
  const faultedNow = new Map<ItemKey, number>();
  const migratedDuring = new Set<number>();
  const snapshots = new Map<number, Replay>();
  const copy = (): Replay => new Map([...replay].map(([key, slot]) => [key, { ...slot }]));
  for (const [index, change] of changes.entries()) {
    if (change.type === "fault" && snapshotAt.has(index)) {
      snapshots.set(index, copy());
    }
    const priorSignals = replay.get(change.event.key)?.item.healthSignals;
    const slot = applyEvent(replay, change);
    if (change.type === "fault") {
      expect(faultedNow.has(change.event.key), "A fault only hits an item without a fault").toBe(
        false,
      );
      faultedNow.set(change.event.key, change.fault.slot);
      beforeFault.set(change.fault.slot, priorSignals ?? []);
      // The schedule's own record of the signals before agrees with the reported state.
      expect(change.before).toStrictEqual(priorSignals);
      expect(slot.item.healthSignals).toStrictEqual(change.after);
      stats.faultKinds.add(change.fault.kind);
      stats.severities.add(change.fault.severity);
    } else if (change.type === "recovery") {
      faultedNow.delete(change.event.key);
      afterRecovery.set(change.fault.slot, slot.item.healthSignals);
      if (snapshotAt.has(index)) {
        snapshots.set(index, copy());
      }
    } else {
      const faultSlot = faultedNow.get(change.event.key);
      if (faultSlot !== undefined) {
        migratedDuring.add(faultSlot);
        stats.migrationsOnFaultedVms += 1;
      }
    }
  }

  // The replayed Change_Events end at the schedule's world.
  expect(rawInventoryOf(run.world, replay)).toStrictEqual(
    rawInventoryOf(run.world, replayOf(connectionId, run.finalWorld)),
  );

  // Req 1.9: every fault whose Fault_Duration ends within the horizon recovers exactly then.
  const recoveredSlots = new Set(spans.map((span) => span.fault.fault.slot));
  for (const change of changes) {
    if (change.type === "fault") {
      const endsAt = change.at + duration;
      expect(change.fault.endsAt).toBe(endsAt);
      expect(recoveredSlots.has(change.fault.slot)).toBe(endsAt <= run.end);
    }
  }

  // Property 4, own Health_Signals.
  for (const span of spans) {
    const slot = span.fault.fault.slot;
    expect(span.recovery.at).toBe(span.fault.at + duration);
    expect(span.recovery.event.key).toBe(span.fault.event.key);
    expect(afterRecovery.get(slot), `Health_Signals after recovering fault ${slot}`).toStrictEqual(
      beforeFault.get(slot),
    );
    stats.recoveries += 1;
    if (run.stepStarts.some((start) => span.faultIndex < start && start <= span.recoveryIndex)) {
      stats.recoveriesAcrossSteps += 1;
    }
    if (migratedDuring.has(slot)) {
      stats.recoveriesAfterMigration += 1;
    }
  }

  // Property 4, assembled input Health_Signals, where nothing touched the related Hall_Items.
  for (const span of candidates) {
    const key = span.fault.event.key;
    const before = snapshots.get(span.faultIndex);
    const after = snapshots.get(span.recoveryIndex);
    if (before === undefined || after === undefined) {
      throw new Error(`No snapshot around fault ${span.fault.fault.slot}`);
    }
    const inputsBefore = inputsAt(run, before, key);
    const inputsAfter = inputsAt(run, after, key);
    const watched = new Set([key, ...relatedKeys(inputsBefore), ...relatedKeys(inputsAfter)]);
    const touched = changes
      .slice(span.faultIndex + 1, span.recoveryIndex)
      .some((change) =>
        touchedBy(connectionId, componentsOf, change).some((touchedKey) => watched.has(touchedKey)),
      );
    if (touched) {
      stats.inputChecksSkipped += 1;
      continue;
    }
    expect(inputsAfter, `Input Health_Signals of ${key} after recovery`).toStrictEqual(
      inputsBefore,
    );
    stats.inputChecks += 1;
    if ((inputsBefore?.related.length ?? 0) > 0) {
      stats.inputChecksWithRelated += 1;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** A case runs up to about 10,000 changes and four normalizations; files run in parallel. */
const TEST_TIMEOUT_MS = 120_000;

const NUM_RUNS = 100;

/** The kinds that declare fault values: the Compute_Extension's and the fixture Extension's. */
const FAULT_KINDS: readonly KindName[] = [
  COMPUTE_KINDS.host,
  COMPUTE_KINDS.vm,
  FIXTURE_KINDS.appliance,
  FIXTURE_KINDS.resource,
  FIXTURE_KINDS.segment,
  FIXTURE_KINDS.interface,
  FIXTURE_KINDS.port,
  FIXTURE_KINDS.cable,
];

describe("Feature: hall-model, Property 4: Fault recovery is a round trip", () => {
  it(
    "restores each recovered item's Health_Signals, and its input Health_Signals where nothing else touched them, to those immediately before the fault",
    () => {
      fc.assert(
        fc.property(arbRecoveryCase, (c) => {
          checkCase(c, emptyStats());
        }),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  // Regression: the counterexample of fc.assert seed -30397076 (path
  // "320:0:0:0:0:0:0:0:0:1:3:5:5:5:5:5:5:5:0:0:2:0:2:0:2:1:1"). One Region and Availability_Zone with
  // two Hosts and one VM, one segment whose members are the Hosts' ports and the VM's interface.
  // The world seed was 0 until the fault pool left out the items that report none of their fault's
  // signals (generic-resources design.md, design choice 6); that changed the item that the fault
  // slot draws, and seed 16 gives the same scenario again with the same settings.
  // The fault at 60 s hits port 0 of Host 0; at 60.984 s the VM, which ran on Host 0, migrates to
  // Host 1; the port recovers at 61 s. The other members of a group entity are no inputs of a
  // Component (Req 9.37), so the port's inputs hold the VM's interface neither before nor after
  // the migration: the migration leaves them as they are, the input check is made, and the
  // port's inputs round-trip. Before Req 9.37 the migration put the interface among the port's
  // inputs, and the check had to be skipped.
  it("checks the inputs where a migration moves a VM off the faulted Component's Host", () => {
    const stats = emptyStats();
    checkCase(
      {
        base: {
          registry: FIXTURE_REGISTRY,
          connectionConfig: { id: "sim-1" as ConnectionId },
          seed: 16,
          loadedAt: Date.UTC(2020, 0, 1),
          capabilityRemovals: [],
        },
        settings: {
          hideHosts: false,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 2,
          vmsPerAvailabilityZone: 1,
          extensionCounts: {
            Fixture: {
              appliancesPerRegion: 0,
              resourcesPerRegion: 0,
              segmentsPerRegion: 1,
              cablesPerRegion: 1,
            },
          },
          faultRate: 1,
          faultDuration: 1_000,
          migrationRate: 61,
        },
        capabilityRemovals: [],
        horizon: 61_000,
        cuts: [],
      },
      stats,
    );
    expect(stats.recoveries).toBe(1);
    expect(stats.inputChecks).toBe(1);
    expect(stats.inputChecksSkipped).toBe(0);
  });

  it(
    "samples faults of every kind and both severities, recoveries across steps, migrations of faulted VMs, and input checks with related inputs",
    () => {
      const stats = emptyStats();
      for (const c of fc.sample(arbRecoveryCase, { numRuns: 200, seed: 10_009 })) {
        checkCase(c, stats);
      }
      expect([...stats.faultKinds].sort()).toEqual([...FAULT_KINDS].sort());
      expect([...stats.severities].sort()).toEqual(["Critical", "Degraded"]);
      expect(stats.recoveries).toBeGreaterThan(0);
      expect(stats.recoveriesAcrossSteps).toBeGreaterThan(0);
      expect(stats.migrationsOnFaultedVms).toBeGreaterThan(0);
      expect(stats.recoveriesAfterMigration).toBeGreaterThan(0);
      expect(stats.inputChecks).toBeGreaterThan(0);
      expect(stats.inputChecksWithRelated).toBeGreaterThan(0);
      expect(stats.inputChecksSkipped).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
