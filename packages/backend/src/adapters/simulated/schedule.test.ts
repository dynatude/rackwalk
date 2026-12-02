import {
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_KINDS,
  type ConnectionId,
  derivedProviderId,
  type ProviderId,
  type RawHealthSignal,
  type RawVm,
  type SimSettings,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { GENERIC_COUNTS, GENERIC_EXTENSION_NAME, GENERIC_KINDS } from "@rackwalk/extension-generic";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPUTE_REGISTRY, FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import { STORAGE_REGISTRY } from "../../../test/support/arb/storage.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  FIXTURE_SIGNALS,
} from "../../../test/support/fixture-extension.js";
import { componentKey, entityKey, linkKey } from "../../core/keys.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { generateWorld, type SimulationExtension, type SimWorld } from "./generate.js";
import {
  type ActiveFault,
  advance,
  answerAuthentication,
  answerRead,
  CRITICAL_FAULT_SHARE,
  createSchedule,
  type FaultChange,
  type MigrationChange,
  type ReadAnswer,
  type RecoveryChange,
  type ScheduleChange,
  type ScheduleState,
  SIMULATED_RETRY_PERIOD_MS,
  type SpreadChange,
  type SpreadRecoveryChange,
} from "./schedule.js";

const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const SEED = 20_261_125;
const CONNECTION = "sim-1" as ConnectionId;
const MINUTE = 60_000;
const HOSTING = COMPUTE_KINDS.hostingAssociation;

function settingsOf(overrides: Partial<SimSettings> = {}): SimSettings {
  return {
    regionCount: 2,
    availabilityZonesPerRegion: 2,
    hostsPerAvailabilityZone: 3,
    vmsPerAvailabilityZone: 5,
    extensionCounts: {},
    ...overrides,
  };
}

function capabilitySetOf(registry: ExtensionRegistry): CapabilitySet {
  const features = registry.declarations.flatMap((declaration) => declaration.features);
  return [CHANGE_EVENTS_FEATURE, ...new Set(features)];
}

function scheduleOf(
  overrides: Partial<SimSettings> = {},
  registry: ExtensionRegistry = FIXTURE_REGISTRY,
  seed = SEED,
): ScheduleState {
  const settings = settingsOf(overrides);
  const world = generateWorld(settings, registry.declarations, seed, {
    capabilitySet: capabilitySetOf(registry),
    excludedResourceTypes: [],
    startTime: START,
  });
  return createSchedule(world, settings, registry.declarations, CONNECTION);
}

function ofType<T extends ScheduleChange["type"]>(
  changes: readonly ScheduleChange[],
  type: T,
): Extract<ScheduleChange, { type: T }>[] {
  return changes.filter((change): change is Extract<ScheduleChange, { type: T }> => {
    return change.type === type;
  });
}

/** Every faultable item of the world with its Health_Signals, by provider identifier. */
function signalsById(world: SimWorld): Map<ProviderId, readonly RawHealthSignal[]> {
  const items = [
    ...world.hosts,
    ...world.vms,
    ...world.entities,
    ...world.components,
    ...world.links,
    ...world.fallbackResources,
  ];
  return new Map(items.map((item) => [item.providerId, item.healthSignals]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("advance: migrations (Req 1.7)", () => {
  it("makes Migration_Rate migrations per minute, each to another Host of the VM's zone", () => {
    const state = scheduleOf({ migrationRate: 10 });
    const { state: after, changes } = advance(state, START + 6 * MINUTE);
    const migrations = ofType(changes, "migration");
    expect(migrations).toHaveLength(60);
    expect(after.migrationSlots).toBe(60);
    const hostZone = new Map(state.world.hosts.map((host) => [host.providerId, host]));
    const vmBefore = new Map(state.world.vms.map((vm) => [vm.providerId, vm]));
    for (const migration of migrations) {
      const before = vmBefore.get(migration.vm);
      const toHost = hostZone.get(migration.toHost);
      expect(migration.toHost).not.toBe(migration.fromHost);
      expect(toHost?.availabilityZone).toBe(before?.availabilityZone);
      expect(toHost?.region).toBe(before?.region);
      const item = migration.event.item as RawVm & { category: "entity" };
      expect(item.availabilityZone).toBe(before?.availabilityZone);
      expect(item.pairAssociations?.[HOSTING]).toEqual([migration.toHost]);
    }
  });

  it("keeps the VM's other relationships in the migration's Change_Event", () => {
    const state = scheduleOf({ migrationRate: 30 });
    const { changes } = advance(state, START + MINUTE);
    const vmBefore = new Map(state.world.vms.map((vm) => [vm.providerId, vm]));
    const migrations = ofType(changes, "migration");
    expect(migrations.length).toBeGreaterThan(0);
    for (const migration of migrations) {
      const before = vmBefore.get(migration.vm);
      const { category, ...item } = migration.event.item;
      expect(category).toBe("entity");
      expect(item).toEqual({
        ...before,
        pairAssociations: { ...before?.pairAssociations, [HOSTING]: [migration.toHost] },
      });
    }
    // The fixture Extension gives VMs Fixture_Dependency relationships, which the events keep.
    expect(
      migrations.some((migration) => {
        const { item } = migration.event;
        const pairs = (item.category === "entity" ? item.pairAssociations : undefined) ?? {};
        return Object.keys(pairs).some((kind) => kind !== HOSTING);
      }),
    ).toBe(true);
  });

  it("makes no migration where no Availability_Zone has two Hosts", () => {
    for (const hostsPerAvailabilityZone of [0, 1]) {
      const state = scheduleOf({ migrationRate: 1_000, hostsPerAvailabilityZone });
      const { state: after, changes } = advance(state, START + 5 * MINUTE);
      expect(ofType(changes, "migration")).toEqual([]);
      expect(after.world.vms).toEqual(state.world.vms);
    }
  });
});

describe("advance: faults and recoveries (Req 1.8, 1.9)", () => {
  it("makes Fault_Rate faults per minute, each on an item without a fault", () => {
    const state = scheduleOf({ faultRate: 12 });
    const { state: after, changes } = advance(state, START + 5 * MINUTE);
    const faults = ofType(changes, "fault");
    expect(faults).toHaveLength(60);
    expect(new Set(faults.map((fault) => fault.fault.providerId)).size).toBe(60);
    expect(after.activeFaults).toHaveLength(60);
  });

  it("faults only items without a fault and passes the slot when every item has one", () => {
    const state = scheduleOf(
      { faultRate: 60, regionCount: 1, availabilityZonesPerRegion: 1 },
      COMPUTE_REGISTRY,
    );
    const poolSize = state.world.hosts.length + state.world.vms.length;
    const { state: after, changes } = advance(state, START + 2 * MINUTE);
    expect(after.faultSlots).toBe(120);
    expect(changes).toHaveLength(poolSize);
    expect(new Set(changes.map((change) => (change as FaultChange).fault.providerId)).size).toBe(
      poolSize,
    );
  });

  it("sets the declared values, three in ten Critical, spread over the kinds by count", () => {
    const state = scheduleOf({ faultRate: 1_000, faultDuration: 1_000 });
    const { changes } = advance(state, START + 3 * MINUTE);
    const faults = ofType(changes, "fault");
    expect(faults).toHaveLength(3_000);
    const critical = faults.filter((fault) => fault.fault.severity === "Critical").length;
    expect(critical / faults.length).toBeGreaterThan(CRITICAL_FAULT_SHARE - 0.04);
    expect(critical / faults.length).toBeLessThan(CRITICAL_FAULT_SHARE + 0.04);
    for (const fault of faults.filter((change) => change.fault.kind === COMPUTE_KINDS.vm)) {
      const status = fault.after.find((signal) => signal.name === STATUS_SIGNAL)?.value;
      expect(status).toBe(fault.fault.severity === "Critical" ? "fault" : "warning");
    }
    // Each kind's share of the faults follows its share of the items in the fault pool.
    const counts = pooledCounts(state);
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    for (const kind of [COMPUTE_KINDS.vm, FIXTURE_KINDS.port]) {
      const expected = (counts.get(kind) ?? 0) / total;
      const actual = faults.filter((fault) => fault.fault.kind === kind).length / faults.length;
      expect(Math.abs(actual - expected)).toBeLessThan(0.05);
    }
  });

  it("ends each fault after the Fault_Duration with the values from before the fault", () => {
    const state = scheduleOf({ faultRate: 6, faultDuration: 30_000 });
    const { changes } = advance(state, START + 10 * MINUTE);
    const faultsBySlot = new Map(
      ofType(changes, "fault").map((fault) => [fault.fault.slot, fault] as const),
    );
    expect(faultsBySlot.size).toBe(60);
    // A fault every 10 s; the three of the last 30 s end after the end time.
    const recoveries: RecoveryChange[] = ofType(changes, "recovery");
    expect(recoveries).toHaveLength(57);
    for (const recovery of recoveries) {
      const fault = faultsBySlot.get(recovery.fault.slot);
      expect(recovery.at).toBe((fault?.at ?? 0) + 30_000);
      expect(recovery.before).toEqual(fault?.after);
      expect(recovery.after).toEqual(fault?.before);
    }
  });

  it("gives back the world from before once every fault has ended", () => {
    // One fault at 60 s that ends at 90 s; the next fault comes at 120 s.
    const state = scheduleOf({ faultRate: 1, faultDuration: 30_000 });
    const { state: after, changes } = advance(state, START + 90_000);
    expect(changes.map((change) => change.type)).toEqual(["fault", "recovery"]);
    expect(after.activeFaults).toEqual([]);
    expect(signalsById(after.world)).toEqual(signalsById(state.world));
    expect(after.world).toEqual(state.world);
  });

  it("never ends a fault without a Fault_Duration", () => {
    const state = scheduleOf({ faultRate: 2 });
    const { changes } = advance(state, START + 60 * MINUTE);
    expect(ofType(changes, "recovery")).toEqual([]);
  });
});

describe("advance: the fault pool (generic-resources Req 6.4, 6.5; design choice 6)", () => {
  it("faults only the items that report one of their fault's signals", () => {
    const state = scheduleOf({ faultRate: 1_000, regionCount: 1, availabilityZonesPerRegion: 1 });
    const { world } = state;
    const silentResources = world.fallbackResources.filter(
      (item) => item.healthSignals.length === 0,
    );
    const reportingResources = world.fallbackResources.filter(
      (item) => item.healthSignals.length > 0,
    );
    const ports = world.components.filter((item) => item.kind === FIXTURE_KINDS.port);
    const uncabledPorts = ports.filter((item) => item.healthSignals.length === 0);
    expect(silentResources.length).toBeGreaterThan(0);
    expect(reportingResources.length).toBeGreaterThan(0);
    expect(uncabledPorts.length).toBeGreaterThan(0);
    expect(uncabledPorts.length).toBeLessThan(ports.length);

    // 2,000 slots without recoveries fault every item of the pool and then pass.
    const { state: after, changes } = advance(state, START + 2 * MINUTE);
    const faulted = new Set(ofType(changes, "fault").map((change) => change.fault.providerId));
    const poolSize = [...pooledCounts(state).values()].reduce((sum, count) => sum + count, 0);
    expect(after.faultSlots).toBe(2_000);
    expect(faulted.size).toBe(poolSize);
    expect(after.activeFaults).toHaveLength(poolSize);
    for (const item of [...silentResources, ...uncabledPorts]) {
      expect(faulted.has(item.providerId)).toBe(false);
    }
    for (const item of reportingResources) {
      expect(faulted.has(item.providerId)).toBe(true);
    }
    const silentIds = new Set(
      [...silentResources, ...uncabledPorts].map((item) => item.providerId),
    );
    expect(
      after.world.fallbackResources
        .filter((item) => silentIds.has(item.providerId))
        .every((item) => item.healthSignals.length === 0),
    ).toBe(true);
    expect(
      after.world.components
        .filter((item) => silentIds.has(item.providerId))
        .every((item) => item.healthSignals.length === 0),
    ).toBe(true);
  });

  it("adds a fault signal that the item does not report and removes it at recovery", () => {
    const base = scheduleOf({ faultRate: 1_000, faultDuration: 1_000 });
    // Every cabled Fixture_Port reports `linkState` only, one of its kind's two fault signals.
    const components = base.world.components.map((item) =>
      item.kind === FIXTURE_KINDS.port && item.healthSignals.length > 0
        ? {
            ...item,
            healthSignals: item.healthSignals.filter(
              (signal) => signal.name !== FIXTURE_SIGNALS.errorRate,
            ),
          }
        : item,
    );
    const state: ScheduleState = { ...base, world: { ...base.world, components } };
    const { changes } = advance(state, START + 3 * MINUTE);
    const portFaults = ofType(changes, "fault").filter(
      (change) => change.fault.kind === FIXTURE_KINDS.port,
    );
    const degraded = portFaults.filter((change) => change.fault.severity === "Degraded");
    expect(degraded.length).toBeGreaterThan(0);
    const recoveries = new Map(
      ofType(changes, "recovery").map((change) => [change.fault.slot, change] as const),
    );
    for (const fault of degraded) {
      expect(fault.before.map((signal) => signal.name)).toEqual([FIXTURE_SIGNALS.linkState]);
      expect(fault.fault.prior).toEqual([{ name: FIXTURE_SIGNALS.errorRate, absent: true }]);
      expect(fault.after).toEqual([
        ...fault.before,
        { name: FIXTURE_SIGNALS.errorRate, value: 100 },
      ]);
      const recovery = recoveries.get(fault.fault.slot);
      if (recovery === undefined) {
        continue;
      }
      expect(recovery.before).toEqual(fault.after);
      expect(recovery.after).toEqual(fault.before);
      const item = recovery.event.item;
      expect(item.healthSignals).toEqual(fault.before);
    }
    expect(degraded.some((fault) => recoveries.has(fault.fault.slot))).toBe(true);
  });
});

describe("advance: Storage_Resources in the fault pool (generic-resources Req 9.7)", () => {
  it("faults a Storage_Resource with a status to warning or fault, and never one without", () => {
    const state = scheduleOf(
      {
        faultRate: 1_000,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        extensionCounts: {
          [GENERIC_EXTENSION_NAME]: {
            [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 60,
            [GENERIC_COUNTS.percentWithoutStatus]: 50,
          },
        },
      },
      STORAGE_REGISTRY,
    );
    const storage = state.world.entities.filter(
      (item) => item.kind === GENERIC_KINDS.storageResource,
    );
    const reporting = storage.filter((item) => item.healthSignals.length > 0);
    const silent = storage.filter((item) => item.healthSignals.length === 0);
    expect(reporting.length).toBeGreaterThan(0);
    expect(silent.length).toBeGreaterThan(0);

    // 2,000 slots without recoveries fault every item of the pool and then pass.
    const { state: after, changes } = advance(state, START + 2 * MINUTE);
    const faults = new Map(
      ofType(changes, "fault").map((change) => [change.fault.providerId, change] as const),
    );
    for (const item of reporting) {
      const fault = faults.get(item.providerId);
      expect(fault?.fault.kind).toBe(GENERIC_KINDS.storageResource);
      const status = fault?.after.find((signal) => signal.name === STATUS_SIGNAL)?.value;
      expect(status).toBe(fault?.fault.severity === "Critical" ? "fault" : "warning");
    }
    for (const item of silent) {
      expect(faults.has(item.providerId)).toBe(false);
    }
    const silentIds = new Set(silent.map((item) => item.providerId));
    expect(
      after.world.entities
        .filter((item) => silentIds.has(item.providerId))
        .every((item) => item.healthSignals.length === 0),
    ).toBe(true);
  });
});

/**
 * The count, by kind, of the items in the fault pool: the items of a kind with fault values that
 * report at least one Health_Signal that the kind's fault values name (design choice 6).
 */
function pooledCounts(state: ScheduleState): Map<string, number> {
  const named = new Map<string, Set<string>>();
  for (const type of state.config.faultTypes) {
    named.set(
      type.kind,
      new Set([...Object.keys(type.degraded ?? {}), ...Object.keys(type.critical ?? {})]),
    );
  }
  const { world } = state;
  const fallbackKind = state.config.fallbackKind;
  const items: { readonly kind: string; readonly healthSignals: readonly { name: string }[] }[] = [
    ...world.hosts,
    ...world.vms,
    ...world.entities,
    ...world.components,
    ...world.links,
    ...(fallbackKind === null
      ? []
      : world.fallbackResources.map((resource) => ({ ...resource, kind: fallbackKind }))),
  ];
  const counts = new Map<string, number>();
  for (const item of items) {
    const signals = named.get(item.kind);
    if (signals !== undefined && item.healthSignals.some((signal) => signals.has(signal.name))) {
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
  }
  return counts;
}

describe("advance: Change_Events (Req 1.13)", () => {
  it("gives one Change_Event per change, with the item's key and an increasing order", () => {
    const state = scheduleOf({ migrationRate: 20, faultRate: 40, faultDuration: 20_000 });
    const { state: after, changes, events } = advance(state, START + 3 * MINUTE);
    expect(events).toHaveLength(changes.length);
    expect(changes.map((change) => change.type)).toEqual(
      expect.arrayContaining(["migration", "fault", "recovery"]),
    );
    expect(events.map((event) => event.order)).toEqual(
      events.map((_, index) => ({ basis: "sequence", value: index + 1 })),
    );
    expect(after.sequence).toBe(events.length);
    for (const event of events) {
      expect(event.change).toBe("values");
      const id = event.item.providerId;
      const key =
        event.item.category === "component"
          ? componentKey(CONNECTION, id)
          : event.item.category === "link"
            ? linkKey(CONNECTION, id)
            : entityKey(CONNECTION, id);
      expect(event.key).toBe(key);
    }
  });

  it("gives no change before the first slot is due", () => {
    const state = scheduleOf({ migrationRate: 1, faultRate: 1, faultDuration: 1_000 });
    const result = advance(state, START + MINUTE - 1);
    expect(result.changes).toEqual([]);
    expect(result.state.world).toBe(state.world);
  });
});

describe("advance: determinism (Req 1.6)", () => {
  const settings: Partial<SimSettings> = {
    migrationRate: 37.5,
    faultRate: 90,
    faultDuration: 45_000,
  };

  it("gives the same state and changes when split at any time", () => {
    const state = scheduleOf(settings);
    const end = START + 7 * MINUTE;
    const whole = advance(state, end);
    for (const cuts of [[START + 1], [START + 45_000, START + 45_000], [START + 61_234, end - 1]]) {
      let current = state;
      const changes: ScheduleChange[] = [];
      for (const cut of [...cuts, end]) {
        const step = advance(current, cut);
        current = step.state;
        changes.push(...step.changes);
      }
      expect(current).toEqual(whole.state);
      expect(changes).toEqual(whole.changes);
    }
  });

  it("repeats for the same seed and differs for another seed", () => {
    const first = advance(scheduleOf(settings), START + 5 * MINUTE);
    expect(advance(scheduleOf(settings), START + 5 * MINUTE)).toEqual(first);
    const other = advance(scheduleOf(settings, FIXTURE_REGISTRY, SEED + 1), START + 5 * MINUTE);
    expect(other.changes.map((change) => change.event.key)).not.toEqual(
      first.changes.map((change) => change.event.key),
    );
  });

  it("never reads Math.random or the clock and leaves the input state unchanged", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const state = scheduleOf(settings);
    const copy = structuredClone(state);
    let current = advance(state, START + 3 * MINUTE).state;
    current = answerRead(current, START + 3 * MINUTE).state;
    answerAuthentication(current, START + 3 * MINUTE);
    expect(state).toEqual(copy);
    expect(random).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  it("refuses to go back in time", () => {
    const state = advance(scheduleOf(settings), START + MINUTE).state;
    expect(() => advance(state, START)).toThrow(RangeError);
  });
});

describe("read requests and authentication attempts (Req 1.10, 1.11, 1.25)", () => {
  /** The answers to one read request at each of the times, in order. */
  function answersAt(state: ScheduleState, times: readonly number[]): ReadAnswer[] {
    let current = state;
    return times.map((at) => {
      const decision = answerRead(current, at);
      current = decision.state;
      return decision.answer;
    });
  }

  const everySecond = (minutes: number): number[] =>
    Array.from({ length: minutes * 60 }, (_, index) => START + index * 1_000);

  it("fails reads and authentication attempts during the Authentication_Failure_Period", () => {
    const state = scheduleOf({ authenticationFailurePeriod: { start: 60_000, length: 30_000 } });
    const times = [START, START + 59_999, START + 60_000, START + 89_999, START + 90_000];
    const expected = ["ok", "ok", "authentication-error", "authentication-error", "ok"];
    expect(times.map((at) => answerAuthentication(state, at).outcome)).toEqual(expected);
    expect(answersAt(state, times).map((answer) => answer.outcome)).toEqual(expected);
  });

  it("answers the Read_Failure_Percentage of reads with a provider error", () => {
    const times = everySecond(40);
    for (const percentage of [0, 25, 100]) {
      const answers = answersAt(scheduleOf({ readFailurePercentage: percentage }), times);
      const share =
        answers.filter((answer) => answer.outcome === "provider-error").length / times.length;
      expect(Math.abs(share - percentage / 100)).toBeLessThan(0.03);
      expect(answers.every((answer) => answer.outcome !== "rate-limited")).toBe(true);
    }
  });

  it("answers the first reads of each minute with Rate_Limit_Rate rate-limit responses", () => {
    const answers = answersAt(scheduleOf({ rateLimitRate: 3 }), everySecond(5));
    for (let minute = 0; minute < 5; minute += 1) {
      const outcomes = answers.slice(minute * 60, minute * 60 + 60).map((answer) => answer.outcome);
      expect(outcomes.slice(0, 3)).toEqual(["rate-limited", "rate-limited", "rate-limited"]);
      expect(outcomes.slice(3).every((outcome) => outcome === "ok")).toBe(true);
    }
    expect(answers[0]).toMatchObject({ retryPeriod: SIMULATED_RETRY_PERIOD_MS });
  });

  it("spreads a fractional Rate_Limit_Rate over the minutes", () => {
    const answers = answersAt(scheduleOf({ rateLimitRate: 1.5 }), everySecond(4));
    expect(answers.filter((answer) => answer.outcome === "rate-limited")).toHaveLength(6);
  });

  it("refuses reads before the load time or out of order", () => {
    const state = scheduleOf();
    expect(() => answerRead(state, START - 1)).toThrow(RangeError);
    const later = answerRead(state, START + 1_000).state;
    expect(() => answerRead(later, START + 999)).toThrow(RangeError);
  });
});

describe("change types", () => {
  it("reports a migration's zone and Hosts", () => {
    const { changes } = advance(scheduleOf({ migrationRate: 1 }), START + MINUTE);
    const [migration] = changes as MigrationChange[];
    expect(migration?.type).toBe("migration");
    expect(migration?.at).toBe(START + MINUTE);
    expect(migration?.fromHost).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// The spread of a Critical fault along Links (network-topology design choice 8; Req 11.16, 11.17)
// ---------------------------------------------------------------------------------------------

/**
 * The Extensions of `FIXTURE_REGISTRY`, with the fixture's Fixture_Port fault declaring
 * `criticalSpreadsAlong: [Fixture_Cable]`. Only these tests use it, so the fixture Extension and
 * the other tests stay as they are.
 */
const SPREAD_EXTENSIONS: readonly SimulationExtension[] = FIXTURE_REGISTRY.declarations.map(
  (entry): SimulationExtension => {
    const { simulation } = entry.declaration;
    if (entry.name !== FIXTURE_EXTENSION_NAME || simulation === undefined) {
      return entry;
    }
    const faults = (simulation.faults ?? []).map((fault) =>
      fault.kind === FIXTURE_KINDS.port
        ? { ...fault, criticalSpreadsAlong: [FIXTURE_KINDS.cable] }
        : fault,
    );
    return {
      ...entry,
      declaration: { ...entry.declaration, simulation: { ...simulation, faults } },
    };
  },
);

const LINK_STATE = FIXTURE_SIGNALS.linkState;
const ERROR_RATE = FIXTURE_SIGNALS.errorRate;

/** The Health_Signals of a cabled Fixture_Port without a fault, and with each fault. */
const PORT_SIGNALS: readonly RawHealthSignal[] = [
  { name: LINK_STATE, value: "up" },
  { name: ERROR_RATE, value: 0 },
];
const DOWN_SIGNALS: readonly RawHealthSignal[] = [
  { name: LINK_STATE, value: "down" },
  { name: ERROR_RATE, value: 0 },
];
const ERROR_SIGNALS: readonly RawHealthSignal[] = [
  { name: LINK_STATE, value: "up" },
  { name: ERROR_RATE, value: 100 },
];

/** A generated world of one Region and one Availability_Zone with the spread declaration. */
function spreadWorld(): SimWorld {
  return generateWorld(
    settingsOf({ regionCount: 1, availabilityZonesPerRegion: 1 }),
    SPREAD_EXTENSIONS,
    SEED,
    {
      capabilitySet: capabilitySetOf(FIXTURE_REGISTRY),
      excludedResourceTypes: [],
      startTime: START,
    },
  );
}

function spreadSchedule(world: SimWorld, overrides: Partial<SimSettings>): ScheduleState {
  return createSchedule(
    world,
    settingsOf({ regionCount: 1, availabilityZonesPerRegion: 1, ...overrides }),
    SPREAD_EXTENSIONS,
    CONNECTION,
  );
}

/** The two Fixture_Ports of the world's first Fixture_Cable. */
function cabledPair(world: SimWorld): readonly [ProviderId, ProviderId] {
  const cable = world.links.find((link) => link.kind === FIXTURE_KINDS.cable);
  if (cable === undefined) {
    throw new Error("The generated world holds no Fixture_Cable");
  }
  return [cable.endpoints[0], cable.endpoints[1]];
}

/** A Fixture_Port that no Link connects. */
function uncabledPort(world: SimWorld): ProviderId {
  const linked = new Set(world.links.flatMap((link) => [...link.endpoints]));
  const port = world.components.find(
    (item) => item.kind === FIXTURE_KINDS.port && !linked.has(item.providerId),
  );
  if (port === undefined) {
    throw new Error("The generated world holds no uncabled Fixture_Port");
  }
  return port.providerId;
}

/**
 * The world with no Health_Signal on any item except the given Components, which report the
 * Fixture_Port signals without a fault, so the fault pool holds exactly those Components.
 */
function onlyPorts(world: SimWorld, ports: readonly ProviderId[]): SimWorld {
  const kept = new Set(ports);
  const silent = <T extends { readonly healthSignals: readonly RawHealthSignal[] }>(
    item: T,
  ): T => ({
    ...item,
    healthSignals: [],
  });
  return {
    ...world,
    hosts: world.hosts.map(silent),
    vms: world.vms.map(silent),
    entities: world.entities.map(silent),
    components: world.components.map((item) =>
      kept.has(item.providerId) ? { ...item, healthSignals: [...PORT_SIGNALS] } : silent(item),
    ),
    links: world.links.map(silent),
    fallbackResources: world.fallbackResources.map(silent),
  };
}

/** The changes grouped by the time at which they were due, in order. */
function changesByTime(changes: readonly ScheduleChange[]): Map<number, ScheduleChange[]> {
  const groups = new Map<number, ScheduleChange[]>();
  for (const change of changes) {
    const group = groups.get(change.at);
    if (group === undefined) {
      groups.set(change.at, [change]);
    } else {
      group.push(change);
    }
  }
  return groups;
}

function signalsOf(world: SimWorld, id: ProviderId): readonly RawHealthSignal[] | undefined {
  return world.components.find((item) => item.providerId === id)?.healthSignals;
}

describe("advance: the spread of a Critical fault along Links (network-topology Req 11.16)", () => {
  /**
   * A world whose fault pool holds the two Fixture_Ports of one Fixture_Cable, one fault a minute
   * that lasts 30 s, so no two faults overlap, run for an hour and until the last recovery.
   */
  function pairRun() {
    const generated = spreadWorld();
    const [a, b] = cabledPair(generated);
    const state = spreadSchedule(onlyPorts(generated, [a, b]), {
      faultRate: 1,
      faultDuration: 30_000,
    });
    const result = advance(state, START + 60 * MINUTE + 30_000);
    return { state, a, b, result, groups: changesByTime(result.changes) };
  }

  it("sets a critical port fault's values on the cabled port too, and recovery restores both", () => {
    const { state, a, b, result, groups } = pairRun();
    let critical = 0;
    for (const [at, group] of groups) {
      const [fault, spread] = group;
      if (fault?.type !== "fault" || fault.fault.severity !== "Critical") {
        continue;
      }
      critical += 1;
      const other = fault.fault.providerId === a ? b : a;
      expect(group.map((change) => change.type)).toEqual(["fault", "spread"]);
      expect(fault.before).toEqual(PORT_SIGNALS);
      expect(fault.after).toEqual(DOWN_SIGNALS);
      expect(fault.fault.spread).toEqual([
        { providerId: other, prior: [{ name: LINK_STATE, value: "up" }] },
      ]);
      const touched = spread as SpreadChange;
      expect(touched.providerId).toBe(other);
      expect(touched.fault).toEqual(fault.fault);
      expect(touched.before).toEqual(PORT_SIGNALS);
      expect(touched.after).toEqual(DOWN_SIGNALS);
      expect(touched.event.key).toBe(componentKey(CONNECTION, other));
      expect(touched.event.item.healthSignals).toEqual(DOWN_SIGNALS);

      const recovery = groups.get(at + 30_000) ?? [];
      expect(recovery.map((change) => change.type)).toEqual(["recovery", "spread-recovery"]);
      const [own, far] = recovery as [RecoveryChange, SpreadRecoveryChange];
      expect(own.fault.providerId).toBe(fault.fault.providerId);
      expect(own.before).toEqual(DOWN_SIGNALS);
      expect(own.after).toEqual(PORT_SIGNALS);
      expect(far.providerId).toBe(other);
      expect(far.before).toEqual(DOWN_SIGNALS);
      expect(far.after).toEqual(PORT_SIGNALS);
      expect(far.event.item.healthSignals).toEqual(PORT_SIGNALS);
    }
    expect(critical).toBeGreaterThan(0);
    expect(result.state.activeFaults).toEqual([]);
    expect(result.state.world).toEqual(state.world);
  });

  it("changes one port only with a degraded fault", () => {
    const { a, b, groups } = pairRun();
    let degraded = 0;
    for (const [at, group] of groups) {
      const [fault] = group;
      if (fault?.type !== "fault" || fault.fault.severity !== "Degraded") {
        continue;
      }
      degraded += 1;
      const own = fault.fault.providerId;
      const other = own === a ? b : a;
      expect(group.map((change) => change.type)).toEqual(["fault"]);
      expect(fault.fault.spread).toBeUndefined();
      expect(fault.after).toEqual(ERROR_SIGNALS);
      const recovery = groups.get(at + 30_000) ?? [];
      expect(recovery.map((change) => change.type)).toEqual(["recovery"]);
      expect((recovery[0] as RecoveryChange).after).toEqual(PORT_SIGNALS);
      for (const change of [...group, ...recovery]) {
        expect(change.event.key).not.toBe(componentKey(CONNECTION, other));
      }
    }
    expect(degraded).toBeGreaterThan(0);
  });

  it("touches no other Component with an uncabled port's critical fault", () => {
    const generated = spreadWorld();
    const port = uncabledPort(generated);
    // The uncabled port reports the port signals, so it joins the pool of the generated world.
    const world: SimWorld = {
      ...generated,
      components: generated.components.map((item) =>
        item.providerId === port ? { ...item, healthSignals: [...PORT_SIGNALS] } : item,
      ),
    };
    const { changes } = advance(
      spreadSchedule(world, { faultRate: 1_000, faultDuration: 1_000 }),
      START + 3 * MINUTE,
    );
    const recoveredSlots = new Set<number>();
    let critical = 0;
    for (const [index, change] of changes.entries()) {
      if (change.type === "recovery" && change.fault.providerId === port) {
        recoveredSlots.add(change.fault.slot);
        expect(changes[index + 1]?.type).not.toBe("spread-recovery");
      }
      if (
        change.type !== "fault" ||
        change.fault.providerId !== port ||
        change.fault.severity !== "Critical"
      ) {
        continue;
      }
      critical += 1;
      expect(change.fault.spread).toBeUndefined();
      expect(change.after).toEqual(DOWN_SIGNALS);
      expect(changes[index + 1]?.type).not.toBe("spread");
    }
    expect(critical).toBeGreaterThan(0);
    expect(recoveredSlots.size).toBeGreaterThan(0);
    // The cabled ports of the same world do spread, so the declaration is in effect.
    expect(ofType(changes, "spread").length).toBeGreaterThan(0);
  });

  it("restores the signals from before the first of two overlapping faults on cabled ports", () => {
    // A port cabled to two others, so two Critical faults can spread to it at once.
    const generated = spreadWorld();
    const [a, b] = cabledPair(generated);
    const c = uncabledPort(generated);
    const cable = generated.links.find((link) => link.kind === FIXTURE_KINDS.cable);
    if (cable === undefined) {
      throw new Error("The generated world holds no Fixture_Cable");
    }
    const linked: SimWorld = {
      ...generated,
      links: [
        ...generated.links,
        { ...cable, providerId: "spread-test-cable" as ProviderId, endpoints: [b, c] },
      ],
    };
    const initial = spreadSchedule(onlyPorts(linked, [a, b, c]), {
      faultRate: 60,
      faultDuration: 2_500,
    });
    const ports = [a, b, c] as const;
    const neighbors = new Map<ProviderId, readonly ProviderId[]>([
      [a, [b]],
      [b, [a, c]],
      [c, [b]],
    ]);

    /** The port's signals that the faults in effect give: each value set while a fault sets it. */
    const expected = (id: ProviderId, active: readonly ActiveFault[]): RawHealthSignal[] => {
      const down = active.some(
        (fault) =>
          (fault.providerId === id && fault.severity === "Critical") ||
          fault.spread?.some((touch) => touch.providerId === id) === true,
      );
      const errors = active.some(
        (fault) => fault.providerId === id && fault.severity === "Degraded",
      );
      return [
        { name: LINK_STATE, value: down ? "down" : "up" },
        { name: ERROR_RATE, value: errors ? 100 : 0 },
      ];
    };

    let state = initial;
    let sharedDown = 0;
    let keptDownBySpread = 0;
    let keptDownOwn = 0;
    let cleared = 0;
    for (let at = START + 500; at <= START + 20 * MINUTE; at += 500) {
      const hadFaults = state.activeFaults.length > 0;
      const step = advance(state, at);
      state = step.state;
      for (const change of step.changes) {
        const linkState = change.type === "migration" ? undefined : change.after[0]?.value;
        if (change.type === "spread-recovery" && linkState === "down") {
          keptDownBySpread += 1;
        }
        if (change.type === "recovery" && linkState === "down") {
          keptDownOwn += 1;
        }
      }
      for (const fault of state.activeFaults) {
        const spreadTo = (fault.spread ?? []).map((touch) => touch.providerId).sort();
        expect(spreadTo).toEqual(
          fault.severity === "Critical" ? [...(neighbors.get(fault.providerId) ?? [])].sort() : [],
        );
      }
      for (const id of ports) {
        expect(signalsOf(state.world, id)).toEqual(expected(id, state.activeFaults));
        const setters = state.activeFaults.filter(
          (fault) =>
            (fault.providerId === id && fault.severity === "Critical") ||
            fault.spread?.some((touch) => touch.providerId === id) === true,
        );
        if (setters.length >= 2) {
          sharedDown += 1;
        }
      }
      if (hadFaults && state.activeFaults.length === 0) {
        cleared += 1;
        expect(state.world).toEqual(initial.world);
      }
    }
    // The run holds each shape of overlap: two faults setting one port's Link_State at once, a
    // spread that ends while another fault keeps the port down, and an own fault that ends while
    // a spread keeps it down.
    expect(sharedDown).toBeGreaterThan(0);
    expect(keptDownBySpread).toBeGreaterThan(0);
    expect(keptDownOwn).toBeGreaterThan(0);
    expect(cleared).toBeGreaterThan(0);
  });
});

describe("advance: derived items stay out of the fault pool (network-topology Req 11.16, 11.17)", () => {
  /**
   * The spread declaration's world with the two Fixture_Ports of one Fixture_Cable, the second
   * renamed to a derived provider identifier, as the access port that mirrors a Virtual_Interface
   * is (design choice 19). Both report the port signals, so only the derived identifier keeps the
   * second out of the pool.
   */
  function derivedPairRun() {
    const generated = spreadWorld();
    const [a, b] = cabledPair(generated);
    const derived = derivedProviderId("access-port", b);
    const rename = (id: ProviderId): ProviderId => (id === b ? derived : id);
    const pair = onlyPorts(generated, [a, b]);
    const world: SimWorld = {
      ...pair,
      components: pair.components.map((item) => ({ ...item, providerId: rename(item.providerId) })),
      links: pair.links.map((link) => ({
        ...link,
        endpoints: [rename(link.endpoints[0]), rename(link.endpoints[1])],
      })),
    };
    const { changes } = advance(
      spreadSchedule(world, { faultRate: 1, faultDuration: 30_000 }),
      START + 60 * MINUTE + 30_000,
    );
    return { a, derived, changes };
  }

  it("never faults a derived Component", () => {
    const { a, derived, changes } = derivedPairRun();
    const faults = ofType(changes, "fault");
    expect(faults.length).toBeGreaterThan(0);
    expect(faults.every((change) => change.fault.providerId === a)).toBe(true);
    for (const change of changes) {
      expect(change.event.key).not.toBe(componentKey(CONNECTION, derived));
    }
  });

  it("never spreads a critical fault along a Link to a derived Component", () => {
    const { changes } = derivedPairRun();
    const critical = ofType(changes, "fault").filter(
      (change) => change.fault.severity === "Critical",
    );
    expect(critical.length).toBeGreaterThan(0);
    expect(critical.every((change) => change.fault.spread === undefined)).toBe(true);
    expect(ofType(changes, "spread")).toEqual([]);
    expect(ofType(changes, "spread-recovery")).toEqual([]);
  });
});
