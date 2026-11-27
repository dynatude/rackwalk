// Feature: hall-model, Property 5: Simulated migrations stay within the Availability_Zone.
// For all simulated migrations the Simulated_Adapter performs, the migrating VM's
// Availability_Zone after the migration equals its Availability_Zone before it (only the
// Hosting_Association changes).
//
// **Validates: Requirements 1.7**
//
// (tasks.md, task 10.10; design.md, "Simulated_Adapter", design choices 14 and 15; schedule.ts,
// "Migrations".)
//
// Cases. Each case is one `arbSimSettings` case, changed so that migrations happen. One case in
// four takes `arbSimRegistry` (the Compute_Extension with the fixture Extension, the
// Compute_Extension alone, and no Extension) and its counts unchanged; the hide-Hosts setting stays
// on in one of those in four only. The other cases take a registry with the Compute_Extension and
// are made eligible: at least one Region, one Availability_Zone per Region, two Hosts and one VM
// per Availability_Zone, Hosts shown, and no removal of `hosts` or `virtual-machines` from the
// Capability_Set. Without this, about one case in twenty-five of the unchanged arbitrary has a
// zone of two Hosts with a VM. In every case:
// - the Migration_Rate is the case's where it is positive, else a drawn positive rate, fractional
//   at times and up to 1,000 per minute;
// - where the case has no Fault_Rate, half the cases get one, so that faulted VMs migrate too;
// - the Read_Failure_Percentage, the Rate_Limit_Rate, and the Authentication_Failure_Period are
//   left out, because they decide read answers only, and `readOne` must succeed;
// - the seed is the case's seed, set in the settings, so the adapter uses it.
// The case's Hosts per Availability_Zone run from 0 to 4, so the cases hold zones with exactly two
// Hosts, zones with more, and zones with VMs but no Hosts (or Hosts hidden or not in the
// Capability_Set), where no migration can happen.
//
// Splits. The schedule advances from the load time to the end time in steps: at the case's request
// times up to the end time and at a few drawn times in between, so a migration may fall at a step's
// edge and the state passes from one `advance` to the next.
//
// Checks. The test keeps a model of every VM's value, starting from the generated world and
// updated by each change in order, and checks at every step that the model equals the schedule's
// world. So the model holds the VM's value just before each migration, also after a fault or a
// recovery on the same VM in the same step. For each migration:
// (a) the VM's Region and Availability_Zone, as the change and the Change_Event state them, equal
//     those before the migration;
// (b) the old Host is the VM's Hosting_Association before the migration; the new Host is a Host of
//     the same Region and Availability_Zone, differs from the old one, and the zone has at least
//     two Hosts;
// (c) the Change_Event names the VM's key and the next provider order, and carries the VM's whole
//     value, whose Hosting_Association is exactly the new Host and which equals the value before
//     the migration in every other field, Health_Signal, group entity, and pair relationship.
// Per case: the number of migrations is the number of due migration slots where some VM is in a zone
// with at least two Hosts, else 0 (Req 1.7, design choice 15).
// Through the `SimulatedAdapter`, with a fake clock set to each step's time and `tick()`: the
// Change_Events that the adapter sends, where its Capability_Set includes Change_Events, are exactly
// the schedule's; and `readOne` of each migrated VM at the end time returns the VM's value from the
// model with the new Hosting_Association.
//
// Runtime. The end time is cut so that each case has at most `MAX_SLOTS` migration and fault slots,
// and the checks of each change collect violations with `isDeepStrictEqual` instead of calling
// `expect` per change.

import { isDeepStrictEqual } from "node:util";
import {
  type ChangeEvent,
  type ChangeEventValues,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type FeatureId,
  type ProviderId,
  type RawItem,
  type RawVm,
  type SimSettings,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY, FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import {
  arbSimRegistry,
  arbSimSettings,
  DEFAULT_SIM_SETTINGS_SIZE,
  type SimSettingsCase,
} from "../../../test/support/arb/sim-settings.js";
import { entityKey } from "../../core/keys.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { simulatedCapabilitySet } from "./capabilities.js";
import { generateWorld } from "./generate.js";
import { advance, createSchedule, type MigrationChange, rawItemOf, slotTime } from "./schedule.js";
import { SimulatedAdapter, type SimulatedConnection } from "./simulated-adapter.js";

const HOSTING = COMPUTE_KINDS.hostingAssociation;

const NUM_RUNS = 200;

/**
 * Each case runs the schedule once and the adapter once, with up to `MAX_SLOTS` slots; while
 * `npm test` runs every test file in parallel, this can pass Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

/** The most migration and fault slots of one case. */
const MAX_SLOTS = 2_000;

const MS_PER_MINUTE = 60_000;

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface MigrationCase {
  readonly registry: ExtensionRegistry;
  readonly connection: SimulatedConnection;
  readonly settings: SimSettings;
  readonly seed: number;
  readonly loadedAt: number;
  /** The times to which the schedule advances, ascending; the last is the end time. */
  readonly steps: readonly number[];
}

const arbPositiveRate: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 60 }), weight: 4 },
  { arbitrary: fc.double({ min: 0.1, max: 60, noNaN: true }), weight: 2 },
  { arbitrary: fc.integer({ min: 61, max: 1_000 }), weight: 1 },
  { arbitrary: fc.constant(1_000), weight: 1 },
);

function connectionIdOf(c: SimSettingsCase): ConnectionId {
  const { id } = c.connectionConfig;
  if (id === undefined) {
    throw new Error("The generated Cloud_Connection has no identifier");
  }
  return id;
}

/** The Capability_Set items without which no VM can migrate. */
const MIGRATION_FEATURES: readonly FeatureId[] = [
  COMPUTE_FEATURES.hosts,
  COMPUTE_FEATURES.virtualMachines,
];

/**
 * The case's settings with migrations forced and without the settings that decide reads only.
 * Where `eligible` is set, every Availability_Zone has at least two Hosts and one VM.
 */
function settingsOf(
  c: SimSettingsCase,
  eligible: boolean,
  migrationRate: number,
  keepHideHosts: boolean,
  faultRate: number | undefined,
): SimSettings {
  const base = c.settings;
  const least = (count: number, min: number) => (eligible ? Math.max(min, count) : count);
  const settings: SimSettings = {
    seed: c.seed,
    hideHosts: !eligible && base.hideHosts === true && keepHideHosts,
    regionCount: least(base.regionCount, 1),
    availabilityZonesPerRegion: least(base.availabilityZonesPerRegion, 1),
    hostsPerAvailabilityZone: least(base.hostsPerAvailabilityZone, 2),
    vmsPerAvailabilityZone: least(base.vmsPerAvailabilityZone, 1),
    extensionCounts: base.extensionCounts,
    migrationRate:
      base.migrationRate !== undefined && base.migrationRate > 0
        ? base.migrationRate
        : migrationRate,
  };
  const fault = base.faultRate ?? faultRate;
  if (fault !== undefined) {
    settings.faultRate = fault;
  }
  if (base.faultDuration !== undefined) {
    settings.faultDuration = base.faultDuration;
  }
  return settings;
}

/**
 * The base case: one time in four an unchanged `arbSimSettings` case of `arbSimRegistry`, else one
 * of a registry with the Compute_Extension that `settingsOf` makes eligible for migrations.
 */
const arbBase = fc.oneof(
  {
    arbitrary: arbSimSettings({ registry: arbSimRegistry }).map((base) => ({
      base,
      eligible: false,
    })),
    weight: 1,
  },
  {
    arbitrary: arbSimSettings({
      registry: fc.constantFrom(FIXTURE_REGISTRY, COMPUTE_REGISTRY),
    }).map((base) => ({ base, eligible: true })),
    weight: 3,
  },
);

const arbCase: fc.Arbitrary<MigrationCase> = fc
  .record({
    drawn: arbBase,
    migrationRate: arbPositiveRate,
    keepHideHosts: fc.nat({ max: 3 }).map((n) => n === 0),
    faultRate: fc.option(arbPositiveRate, { nil: undefined }),
    endOffset: fc.integer({ min: 0, max: DEFAULT_SIM_SETTINGS_SIZE.maxHorizonMs }),
    extraSteps: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { maxLength: 4 }),
  })
  .map(({ drawn, migrationRate, keepHideHosts, faultRate, endOffset, extraSteps }) => {
    const { base, eligible } = drawn;
    const settings = settingsOf(base, eligible, migrationRate, keepHideHosts, faultRate);
    const capabilityRemovals = eligible
      ? base.capabilityRemovals.filter((feature) => !MIGRATION_FEATURES.includes(feature))
      : [...base.capabilityRemovals];
    const totalRate = (settings.migrationRate ?? 0) + (settings.faultRate ?? 0);
    const end = Math.min(endOffset, Math.floor((MAX_SLOTS * MS_PER_MINUTE) / totalRate));
    const offsets = [
      ...base.requests.map((request) => request.at - base.loadedAt).filter((at) => at <= end),
      ...extraSteps.map((share) => Math.floor(share * end)),
      end,
    ].sort((a, b) => a - b);
    return {
      registry: base.registry,
      connection: {
        id: connectionIdOf(base),
        simSettings: settings,
        capabilityRemovals,
        excludedResourceTypes: [],
      },
      settings,
      seed: base.seed,
      loadedAt: base.loadedAt,
      steps: offsets.map((offset) => base.loadedAt + offset),
    };
  });

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function zoneOf(item: { readonly region: string; readonly availabilityZone: string }): string {
  return `${item.region}\u0000${item.availabilityZone}`;
}

function hostingOf(item: RawItem | undefined): readonly ProviderId[] | undefined {
  return item !== undefined && "pairAssociations" in item
    ? item.pairAssociations?.[HOSTING]
    : undefined;
}

/**
 * The item without its Hosting_Association: every other property as it is, and the other pair
 * relationships, with `pairAssociations` left out where none remains.
 */
function withoutHosting(item: RawItem): Record<string, unknown> {
  const copy: Record<string, unknown> = Object.fromEntries(
    Object.entries(item).filter(([name]) => name !== "pairAssociations"),
  );
  const pairs = Object.entries(
    ("pairAssociations" in item ? item.pairAssociations : undefined) ?? {},
  ).filter(([kind]) => kind !== HOSTING);
  if (pairs.length > 0) {
    copy.pairAssociations = Object.fromEntries(pairs);
  }
  return copy;
}

/** The number of slots of the rate due by `endAt` (schedule.ts, "Timing"). */
function dueSlots(loadedAt: number, ratePerMinute: number, endAt: number): number {
  let slots = 0;
  while (slotTime(loadedAt, ratePerMinute, slots + 1) <= endAt) {
    slots += 1;
  }
  return slots;
}

class FakeClock {
  time: number;
  constructor(time: number) {
    this.time = time;
  }
  now(): number {
    return this.time;
  }
}

interface Seen {
  cases: number;
  casesWithMigrations: number;
  migrations: number;
  inZonesOfTwoHosts: number;
  inZonesOfMoreHosts: number;
  ofFaultedVms: number;
  noEligibleZoneWithDueSlots: number;
  readOneChecks: number;
  eventsCompared: number;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/** Runs the schedule of the case in steps and checks every migration; returns the end state. */
function checkSchedule(c: MigrationCase, seen: Seen) {
  const connectionId = c.connection.id;
  const capabilitySet = simulatedCapabilitySet(c.registry, c.connection);
  const world = generateWorld(c.settings, c.registry.declarations, c.seed, {
    capabilitySet,
    excludedResourceTypes: [],
    startTime: c.loadedAt,
  });
  const hostZones = new Map<ProviderId, string>();
  const hostsPerZone = new Map<string, number>();
  for (const host of world.hosts) {
    hostZones.set(host.providerId, zoneOf(host));
    hostsPerZone.set(zoneOf(host), (hostsPerZone.get(zoneOf(host)) ?? 0) + 1);
  }
  const model = new Map<ProviderId, RawItem>(
    world.vms.map((vm) => [vm.providerId, rawItemOf("vms", vm)]),
  );
  const faulted = new Set<ProviderId>();
  const migrations: MigrationChange[] = [];
  const events: ChangeEventValues[] = [];

  // The checks below run once per change, up to thousands per case, so they collect violations
  // instead of calling `expect` each time.
  const violations: string[] = [];
  const check = (holds: boolean, message: () => string) => {
    if (!holds) {
      violations.push(message());
    }
  };

  let state = createSchedule(world, c.settings, c.registry.declarations, connectionId);
  let order = 0;
  for (const step of c.steps) {
    const result = advance(state, step);
    check(
      result.events.length === result.changes.length &&
        result.changes.every((change, index) => result.events[index] === change.event),
      () => `the events of the step to ${step} are not those of its changes`,
    );
    for (const change of result.changes) {
      order += 1;
      const { event } = change;
      check(
        event.order.basis === "sequence" && event.order.value === order,
        () => `change ${order} has the provider order ${JSON.stringify(event.order)}`,
      );
      events.push(event);
      if (change.type !== "migration") {
        if (change.fault.collection === "vms") {
          // A fault or recovery on a VM: the model takes the VM's new value.
          check(
            event.key === entityKey(connectionId, change.fault.providerId),
            () => `the ${change.type} of ${change.fault.providerId} has the key ${event.key}`,
          );
          model.set(change.fault.providerId, event.item);
          if (change.type === "fault") {
            faulted.add(change.fault.providerId);
          } else {
            faulted.delete(change.fault.providerId);
          }
        }
        continue;
      }
      migrations.push(change);
      const vm = change.vm;
      const before = model.get(vm);
      if (before === undefined || before.category !== "entity") {
        violations.push(`the migrated VM ${vm} is no VM of the world`);
        continue;
      }
      const beforeVm = before as RawVm & { category: "entity" };
      const zone = zoneOf(beforeVm);
      const zoneHosts = hostsPerZone.get(zone) ?? 0;

      // (a) Region and Availability_Zone stay the same.
      check(
        change.region === beforeVm.region && change.availabilityZone === beforeVm.availabilityZone,
        () =>
          `the migration of ${vm} states ${change.region}/${change.availabilityZone}, not ${beforeVm.region}/${beforeVm.availabilityZone}`,
      );

      // (b) The new Host is another Host of the same zone, which has at least two Hosts.
      const fromHost = hostingOf(before)?.[0] ?? null;
      check(
        change.fromHost === fromHost,
        () => `the migration of ${vm} starts from ${change.fromHost}, not ${fromHost}`,
      );
      check(
        hostZones.get(change.toHost) === zone,
        () => `${vm} of ${zone} moves to ${change.toHost} of ${hostZones.get(change.toHost)}`,
      );
      check(change.toHost !== fromHost, () => `${vm} moves to its own Host ${fromHost}`);
      check(zoneHosts >= 2, () => `${vm} migrates in ${zone} with ${zoneHosts} Hosts`);

      // (c) The Change_Event carries the VM's whole value, changed in its Hosting_Association only.
      const after = event.item;
      check(event.key === entityKey(connectionId, vm), () => `${vm} has the key ${event.key}`);
      check(
        after.category === "entity" && after.providerId === vm,
        () => `the event of the migration of ${vm} carries ${after.category} ${after.providerId}`,
      );
      const afterVm = after as RawVm & { category: "entity" };
      check(
        afterVm.region === beforeVm.region &&
          afterVm.availabilityZone === beforeVm.availabilityZone,
        () =>
          `${vm} is in ${afterVm.region}/${afterVm.availabilityZone} after its migration, not ${beforeVm.region}/${beforeVm.availabilityZone}`,
      );
      check(
        isDeepStrictEqual(hostingOf(after), [change.toHost]),
        () => `${vm} has the Hosting_Association ${JSON.stringify(hostingOf(after))}`,
      );
      check(
        isDeepStrictEqual(withoutHosting(after), withoutHosting(before)),
        () =>
          `the migration of ${vm} changes more than its Hosting_Association: ${JSON.stringify(before)} became ${JSON.stringify(after)}`,
      );
      model.set(vm, after);

      seen.migrations += 1;
      if (zoneHosts === 2) {
        seen.inZonesOfTwoHosts += 1;
      } else {
        seen.inZonesOfMoreHosts += 1;
      }
      if (faulted.has(change.vm)) {
        seen.ofFaultedVms += 1;
      }
    }
    state = result.state;
    // The model is the schedule's world, so it held each VM's value just before its migration.
    check(state.world.vms.length === model.size, () => `the world's VMs changed at ${step}`);
    for (const vm of state.world.vms) {
      check(
        isDeepStrictEqual(model.get(vm.providerId), rawItemOf("vms", vm)),
        () => `the Change_Events up to ${step} do not give the value of ${vm.providerId}`,
      );
    }
  }
  expect(violations).toStrictEqual([]);

  // Migrations happen at the Migration_Rate exactly where some VM has another Host in its zone.
  const endAt = c.steps[c.steps.length - 1] ?? c.loadedAt;
  const due = dueSlots(c.loadedAt, c.settings.migrationRate ?? 0, endAt);
  const eligible = world.vms.some((vm) => (hostsPerZone.get(zoneOf(vm)) ?? 0) >= 2);
  expect(state.migrationSlots).toBe(due);
  expect(migrations).toHaveLength(eligible ? due : 0);
  if (!eligible && due > 0) {
    seen.noEligibleZoneWithDueSlots += 1;
  }
  if (migrations.length > 0) {
    seen.casesWithMigrations += 1;
  }
  seen.cases += 1;
  return { model, migrations, events };
}

/** Checks the same case through the `SimulatedAdapter`: its Change_Events and `readOne`. */
async function checkAdapter(
  c: MigrationCase,
  expected: ReturnType<typeof checkSchedule>,
  seen: Seen,
): Promise<void> {
  const clock = new FakeClock(c.loadedAt);
  const adapter = new SimulatedAdapter({
    connection: c.connection,
    registry: c.registry,
    clock,
    loadedAt: c.loadedAt,
    chooseSeed: () => {
      throw new Error("The settings configure the seed");
    },
  });
  expect(adapter.seed).toBe(c.seed);
  const delivered: ChangeEvent[] = [];
  const unsubscribe = adapter.subscribeChangeEvents?.((event) => {
    delivered.push(event);
  });
  for (const step of c.steps) {
    clock.time = step;
    adapter.tick();
  }
  if (unsubscribe !== undefined) {
    // `isDeepStrictEqual` first, because `toStrictEqual` over thousands of events is slow.
    if (!isDeepStrictEqual(delivered, expected.events)) {
      expect(delivered).toStrictEqual(expected.events);
    }
    unsubscribe();
    seen.eventsCompared += 1;
  }

  const lastHost = new Map<ProviderId, ProviderId>();
  for (const migration of expected.migrations) {
    lastHost.set(migration.vm, migration.toHost);
  }
  for (const [vm, host] of lastHost) {
    const key = entityKey(c.connection.id, vm);
    const result = await adapter.readOne(key);
    if (result.outcome !== "ok") {
      throw new Error(`readOne of ${key} failed: ${result.outcome}`);
    }
    const read = result.value;
    expect(read.result).toBe("found");
    if (read.result !== "found") {
      continue;
    }
    expect(hostingOf(read.item)).toStrictEqual([host]);
    expect(read.item).toStrictEqual(expected.model.get(vm));
    seen.readOneChecks += 1;
  }
}

describe("Feature: hall-model, Property 5: Simulated migrations stay within the Availability_Zone", () => {
  it(
    "moves each VM to another Host of its Availability_Zone and changes its Hosting_Association only",
    async () => {
      const seen: Seen = {
        cases: 0,
        casesWithMigrations: 0,
        migrations: 0,
        inZonesOfTwoHosts: 0,
        inZonesOfMoreHosts: 0,
        ofFaultedVms: 0,
        noEligibleZoneWithDueSlots: 0,
        readOneChecks: 0,
        eventsCompared: 0,
      };
      await fc.assert(
        fc.asyncProperty(arbCase, async (c) => {
          const expected = checkSchedule(c, seen);
          await checkAdapter(c, expected, seen);
        }),
        { numRuns: NUM_RUNS },
      );

      // The cases held migrations in zones of exactly two Hosts and of more, migrations of VMs
      // with a fault, and cases with due migration slots but no zone of two Hosts.
      expect(seen.casesWithMigrations, "cases with migrations").toBeGreaterThanOrEqual(
        NUM_RUNS / 4,
      );
      expect(seen.inZonesOfTwoHosts, "migrations in zones of exactly two Hosts").toBeGreaterThan(0);
      expect(seen.inZonesOfMoreHosts, "migrations in zones of more Hosts").toBeGreaterThan(0);
      expect(seen.ofFaultedVms, "migrations of VMs with a fault").toBeGreaterThan(0);
      expect(
        seen.noEligibleZoneWithDueSlots,
        "cases with due migration slots and no zone of two Hosts",
      ).toBeGreaterThan(0);
      expect(seen.readOneChecks, "reads on request of migrated VMs").toBeGreaterThan(0);
      expect(seen.eventsCompared, "cases with the adapter's Change_Events").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
