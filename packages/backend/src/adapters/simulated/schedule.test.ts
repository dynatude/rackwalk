import {
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_KINDS,
  type ConnectionId,
  type ProviderId,
  type RawHealthSignal,
  type RawVm,
  type SimSettings,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPUTE_REGISTRY, FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import { FIXTURE_KINDS, FIXTURE_SIGNALS } from "../../../test/support/fixture-extension.js";
import { componentKey, entityKey, linkKey } from "../../core/keys.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { generateWorld, type SimWorld } from "./generate.js";
import {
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
