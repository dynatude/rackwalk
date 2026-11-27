// Unit tests of the Simulated_Adapter end to end, on fixed seeds (task 10.11; Req 1.10, 1.11, 1.13,
// 1.25, 2.2 to 2.6, 2.9, 8.16, 8.17). Every check goes through the `CloudAdapter` surface that the
// Inventory_Service uses: `authenticate`, `retrieveInventory`, `readOne`, and
// `subscribeChangeEvents`. generate.test.ts and schedule.test.ts test the generator and the
// schedule on their own, and simulated-adapter.test.ts tests the adapter's wiring.
//
// "readOne returns not-found after a removal". The simulation itself never removes an item. The
// requirements give it migrations, faults, fault recoveries, read failures, and rate-limit
// responses (Req 1.6 to 1.11, 1.25), creating and deleting VMs is out of scope (product Out of
// Scope), and the State_Sync removal path is tested on generated Change_Event sequences (tasks 9.5
// and 9.9). What the simulated provider reports is the seeded world of the Cloud_Connection's
// settings, so an item stops being reported when the Cloud_Connection is saved again with settings
// under which the world no longer holds it: a lower VM count, hidden Hosts, excluded resource
// types, or a feature removed from the Capability_Set. Each such save gives an adapter of the saved
// settings with the same seed. The tests below read, from that adapter, every key that the adapter
// of the earlier settings reported, and expect not-found exactly for the keys that the saved
// settings no longer report (Req 8.17), and the current values for the others (Req 8.16).
import {
  type AdapterResult,
  type ChangeEvent,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type FeatureId,
  type ItemKey,
  type ProviderId,
  type RawEntity,
  type RawInventory,
  type RawItem,
  type SimSettings,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY, FIXTURE_REGISTRY } from "../../../test/support/arb/inventory.js";
import { FIXTURE_RESOURCE_TYPES } from "../../../test/support/fixture-extension.js";
import { componentKey, entityKey, linkKey } from "../../core/keys.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { normalize } from "../../inventory/normalize.js";
import { SIMULATED_RETRY_PERIOD_MS } from "./schedule.js";
import { SimulatedAdapter } from "./simulated-adapter.js";

const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const CONNECTION = "sim-1" as ConnectionId;
const HOSTING = COMPUTE_KINDS.hostingAssociation;
/** The fixed seeds on which every test runs. */
const SEEDS = [1, 42, 20_261_125] as const;

const POWER_STATES = ["Running", "Stopped", "Suspended", "Pending", "Unknown"];
const STATUS_VALUES = ["ok", "warning", "fault"];
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

class FakeClock {
  time = START;
  now(): number {
    return this.time;
  }
}

interface Setup {
  readonly seed?: number;
  readonly settings?: Partial<SimSettings>;
  readonly removals?: readonly FeatureId[];
  readonly excludedResourceTypes?: readonly string[];
  readonly registry?: ExtensionRegistry;
}

function adapterOf(setup: Setup = {}): { adapter: SimulatedAdapter; clock: FakeClock } {
  const clock = new FakeClock();
  const adapter = new SimulatedAdapter({
    connection: {
      id: CONNECTION,
      simSettings: {
        seed: setup.seed ?? SEEDS[0],
        regionCount: 1,
        availabilityZonesPerRegion: 2,
        hostsPerAvailabilityZone: 3,
        vmsPerAvailabilityZone: 4,
        extensionCounts: {},
        ...setup.settings,
      },
      capabilityRemovals: [...(setup.removals ?? [])],
      excludedResourceTypes: [...(setup.excludedResourceTypes ?? [])],
    },
    registry: setup.registry ?? FIXTURE_REGISTRY,
    clock,
  });
  return { adapter, clock };
}

function ok<T>(result: AdapterResult<T>): T {
  if (result.outcome !== "ok") {
    throw new Error(`Expected a successful read, got ${result.outcome}`);
  }
  return result.value;
}

function ofKind(raw: RawInventory, kind: string): RawEntity[] {
  return raw.entities.filter((entity) => entity.kind === kind);
}

function hostingOf(entity: RawEntity): ProviderId[] | undefined {
  return entity.pairAssociations?.[HOSTING];
}

/** Every item that a full read reports, by its key, as a read on request gives it. */
function reportedItems(raw: RawInventory): Map<ItemKey, RawItem> {
  const items = new Map<ItemKey, RawItem>();
  for (const entity of raw.entities) {
    items.set(entityKey(CONNECTION, entity.providerId), { ...entity, category: "entity" });
  }
  for (const component of raw.components) {
    items.set(componentKey(CONNECTION, component.providerId), {
      ...component,
      category: "component",
    });
  }
  for (const link of raw.links) {
    items.set(linkKey(CONNECTION, link.providerId), { ...link, category: "link" });
  }
  for (const resource of raw.fallbackResources) {
    items.set(entityKey(CONNECTION, resource.providerId), {
      ...resource,
      category: "fallback-resource",
    });
  }
  return items;
}

/** The outcome of each of `count` read requests, alternating full reads and reads on request. */
async function readOutcomes(
  adapter: SimulatedAdapter,
  clock: FakeClock,
  count: number,
  spacing: number,
): Promise<string[]> {
  const key = entityKey(CONNECTION, "sim:vm:none" as ProviderId);
  const outcomes: string[] = [];
  for (let request = 0; request < count; request += 1) {
    clock.time = START + request * spacing;
    const result =
      request % 2 === 0 ? await adapter.retrieveInventory() : await adapter.readOne(key);
    if (result.outcome === "rate-limited") {
      expect(result.retryPeriod).toBe(SIMULATED_RETRY_PERIOD_MS);
    }
    outcomes.push(result.outcome);
  }
  return outcomes;
}

function countOf(outcomes: readonly string[], outcome: string): number {
  return outcomes.filter((value) => value === outcome).length;
}

describe("Host and VM values (Req 2.2 to 2.6, 2.9, 8.16)", () => {
  it.each(SEEDS)(
    "reports every value of each VM and Host, in full reads and on request (seed %i)",
    async (seed) => {
      // Faults on the Hosts and VMs only, so that `status` takes all three values.
      const { adapter, clock } = adapterOf({
        seed,
        registry: COMPUTE_REGISTRY,
        settings: { faultRate: 120, faultDuration: 20 * SECOND, migrationRate: 30 },
      });
      expect(adapter.capabilitySet).toContain(COMPUTE_FEATURES.suspend);
      expect(adapter.capabilitySet).toContain(COMPUTE_FEATURES.hostMaintenance);
      clock.time = START + MINUTE;
      const raw = ok(await adapter.retrieveInventory());
      const zoneRegion = new Map(raw.availabilityZones.map((zone) => [zone.name, zone.region]));
      const vms = ofKind(raw, COMPUTE_KINDS.vm);
      const hosts = ofKind(raw, COMPUTE_KINDS.host);
      expect(vms).toHaveLength(8);
      expect(hosts).toHaveLength(6);
      const hostById = new Map(hosts.map((host) => [host.providerId, host]));
      const ids = [...vms, ...hosts].map((entity) => entity.providerId);
      expect(new Set(ids).size).toBe(ids.length);

      for (const vm of vms) {
        expect(vm.providerId).not.toBe("");
        expect(vm.name).not.toBe("");
        expect(vm.availabilityZone).toBeDefined();
        expect(vm.region).toBe(zoneRegion.get(vm.availabilityZone ?? ""));
        expect(POWER_STATES).toContain(vm.fields.powerState);
        expect(Number.isInteger(vm.fields.vcpuCount)).toBe(true);
        expect(vm.fields.vcpuCount).toBeGreaterThan(0);
        expect(vm.fields.memoryBytes).toBeGreaterThan(0);
        const addresses = vm.fields.ipAddresses;
        expect(Array.isArray(addresses) && addresses.length > 0).toBe(true);
        for (const address of Array.isArray(addresses) ? addresses : []) {
          const octets = IPV4.exec(String(address))?.slice(1).map(Number) ?? [];
          expect(octets).toHaveLength(4);
          expect(octets.every((octet) => octet <= 255)).toBe(true);
        }
        expect(Number.isInteger(vm.fields.lastPowerChange)).toBe(true);
        expect(vm.fields.lastPowerChange).toBeLessThanOrEqual(START);
        // Suspend is in the Capability_Set, so every VM reports whether it can be suspended.
        expect(vm.fields.canSuspend).toBe(true);
        // Req 2.3: the one Host that runs the VM, in the VM's Availability_Zone.
        const hosting = hostingOf(vm) ?? [];
        expect(hosting).toHaveLength(1);
        const host = hostById.get(hosting[0] as ProviderId);
        expect(host?.availabilityZone).toBe(vm.availabilityZone);
      }
      for (const host of hosts) {
        expect(host.providerId).not.toBe("");
        expect(host.name).not.toBe("");
        expect(host.region).toBe(zoneRegion.get(host.availabilityZone ?? ""));
        expect(host.fields.maintenanceMode).toBe(false);
        for (const utilization of [host.fields.cpuUtilization, host.fields.memoryUtilization]) {
          expect(utilization).toBeGreaterThanOrEqual(0);
          expect(utilization).toBeLessThanOrEqual(100);
        }
      }
      // Req 2.9: each Host and VM reports `status` as ok, warning, or fault; the faults give the
      // other two values.
      const statuses = [...vms, ...hosts].map((entity) => {
        const signals = entity.healthSignals.filter((signal) => signal.name === STATUS_SIGNAL);
        expect(signals).toHaveLength(1);
        return signals[0]?.value;
      });
      for (const status of statuses) {
        expect(STATUS_VALUES).toContain(status);
      }
      expect(statuses.some((status) => status !== "ok")).toBe(true);

      // Req 8.16: a read on request gives the same values with the relationships.
      for (const entity of [...vms, ...hosts]) {
        const key = entityKey(CONNECTION, entity.providerId);
        expect(ok(await adapter.readOne(key))).toEqual({
          result: "found",
          key,
          order: raw.order,
          item: { ...entity, category: "entity" },
        });
      }
    },
  );

  it.each(SEEDS)(
    "leaves out canSuspend and Maintenance_Mode once their features are removed (seed %i)",
    async (seed) => {
      const { adapter } = adapterOf({
        seed,
        settings: { vmsPerAvailabilityZone: 20 },
        removals: [COMPUTE_FEATURES.suspend, COMPUTE_FEATURES.hostMaintenance],
      });
      expect(adapter.capabilitySet).not.toContain(COMPUTE_FEATURES.suspend);
      expect(adapter.capabilitySet).not.toContain(COMPUTE_FEATURES.hostMaintenance);
      const raw = ok(await adapter.retrieveInventory());
      const vms = ofKind(raw, COMPUTE_KINDS.vm);
      expect(vms).toHaveLength(40);
      for (const vm of vms) {
        expect("canSuspend" in vm.fields).toBe(false);
        expect(vm.fields.powerState).not.toBe("Suspended");
      }
      for (const host of ofKind(raw, COMPUTE_KINDS.host)) {
        expect("maintenanceMode" in host.fields).toBe(false);
        expect(host.fields.cpuUtilization).toBeDefined();
      }
    },
  );
});

describe("counts of 0 (design choice 15)", () => {
  it.each(SEEDS)(
    "gives Regions without VMs for 0 VMs per Availability_Zone (seed %i)",
    async (seed) => {
      const { adapter } = adapterOf({
        seed,
        settings: { regionCount: 2, vmsPerAvailabilityZone: 0 },
      });
      const raw = ok(await adapter.retrieveInventory());
      expect(raw.regions.map((region) => region.name)).toHaveLength(2);
      expect(ofKind(raw, COMPUTE_KINDS.vm)).toEqual([]);
      for (const region of raw.regions) {
        const hosts = ofKind(raw, COMPUTE_KINDS.host).filter((host) => host.region === region.name);
        expect(hosts).toHaveLength(6);
      }
      // The Inventory keeps both Regions, so each gets a Data_Hall without a VM (Req 2.10).
      const { inventory } = normalize({
        raw,
        topology: [],
        registry: FIXTURE_REGISTRY,
        capabilitySet: adapter.capabilitySet,
        connectionId: CONNECTION,
        receivedAt: START,
      });
      expect(inventory.regions).toHaveLength(2);
      expect(inventory.entities.some((entity) => entity.kind === COMPUTE_KINDS.vm)).toBe(false);
    },
  );

  it.each(SEEDS)(
    "gives VMs without a Hosting_Association for 0 Hosts, also after migrations are due (seed %i)",
    async (seed) => {
      const { adapter, clock } = adapterOf({
        seed,
        settings: { regionCount: 2, hostsPerAvailabilityZone: 0, migrationRate: 60 },
      });
      const events: ChangeEvent[] = [];
      adapter.subscribeChangeEvents?.((event) => events.push(event));
      clock.time = START + MINUTE;
      adapter.tick();
      // A migration needs two Hosts in the VM's Availability_Zone, so none happens.
      expect(events).toEqual([]);
      const raw = ok(await adapter.retrieveInventory());
      expect(ofKind(raw, COMPUTE_KINDS.host)).toEqual([]);
      const vms = ofKind(raw, COMPUTE_KINDS.vm);
      expect(vms).toHaveLength(16);
      for (const vm of vms) {
        expect(hostingOf(vm)).toBeUndefined();
        const read = ok(await adapter.readOne(entityKey(CONNECTION, vm.providerId)));
        expect(read.result).toBe("found");
        if (read.result === "found" && read.item.category === "entity") {
          expect(hostingOf(read.item)).toBeUndefined();
        }
      }
    },
  );
});

describe("readOne after a removal (Req 8.16, 8.17)", () => {
  const savedAgain: readonly {
    readonly name: string;
    readonly saved: Setup;
    readonly gone: (item: RawItem) => boolean;
  }[] = [
    {
      name: "a lower VM count",
      saved: { settings: { vmsPerAvailabilityZone: 2 } },
      gone: (item) => item.category === "entity" && /^sim:vm:.*:[23]$/.test(item.providerId),
    },
    {
      name: "hidden Hosts",
      saved: { settings: { hideHosts: true } },
      gone: (item) => item.category === "entity" && item.kind === COMPUTE_KINDS.host,
    },
    {
      // Every generated resource type, since a seed may generate no resource of a given type.
      name: "excluded resource types",
      saved: { excludedResourceTypes: FIXTURE_RESOURCE_TYPES },
      gone: (item) =>
        item.category === "fallback-resource" &&
        (FIXTURE_RESOURCE_TYPES as readonly string[]).includes(item.providerType),
    },
    {
      name: "virtual-machines removed from the Capability_Set",
      saved: { removals: [COMPUTE_FEATURES.virtualMachines] },
      gone: (item) => item.category === "entity" && item.kind === COMPUTE_KINDS.vm,
    },
  ];

  for (const { name, saved, gone } of savedAgain) {
    it.each(SEEDS)(
      `answers not-found for what ${name} no longer reports (seed %i)`,
      async (seed) => {
        const before = reportedItems(ok(await adapterOf({ seed }).adapter.retrieveInventory()));
        const { adapter } = adapterOf({ ...saved, seed });
        const after = reportedItems(ok(await adapter.retrieveInventory()));

        const expectedGone = [...before.values()].filter(gone);
        expect(expectedGone.length).toBeGreaterThan(0);
        const notFound = new Set<ItemKey>();
        for (const key of before.keys()) {
          const read = ok(await adapter.readOne(key));
          const current = after.get(key);
          if (current === undefined) {
            expect(read).toEqual({
              result: "not-found",
              key,
              order: { basis: "sequence", value: 0 },
            });
            notFound.add(key);
          } else {
            expect(read).toEqual({
              result: "found",
              key,
              order: { basis: "sequence", value: 0 },
              item: current,
            });
          }
        }
        for (const item of expectedGone) {
          const key =
            item.category === "component"
              ? componentKey(CONNECTION, item.providerId)
              : item.category === "link"
                ? linkKey(CONNECTION, item.providerId)
                : entityKey(CONNECTION, item.providerId);
          expect(notFound.has(key)).toBe(true);
        }
      },
    );
  }

  it.each(SEEDS)(
    "reports the VMs without a Hosting_Association once the Hosts are hidden (seed %i)",
    async (seed) => {
      const { adapter } = adapterOf({ seed, settings: { hideHosts: true } });
      const raw = ok(await adapter.retrieveInventory());
      for (const vm of ofKind(raw, COMPUTE_KINDS.vm)) {
        const read = ok(await adapter.readOne(entityKey(CONNECTION, vm.providerId)));
        expect(read).toMatchObject({ result: "found", item: { providerId: vm.providerId } });
        if (read.result === "found" && read.item.category === "entity") {
          expect(hostingOf(read.item)).toBeUndefined();
        }
      }
    },
  );
});

describe("the Authentication_Failure_Period (Req 1.25)", () => {
  const period = { start: 10 * SECOND, length: 5 * SECOND };
  const inPeriod = (at: number) =>
    at >= START + period.start && at < START + period.start + period.length;

  it.each(SEEDS)(
    "fails every authentication attempt and read request in the period only (seed %i)",
    async (seed) => {
      const { adapter, clock } = adapterOf({
        seed,
        settings: { authenticationFailurePeriod: period },
      });
      const key = entityKey(CONNECTION, "sim:vm:sim-region-1-az1:0" as ProviderId);
      let failed = 0;
      for (let at = START; at <= START + 20 * SECOND; at += 250) {
        clock.time = at;
        const expected = inPeriod(at) ? "authentication-error" : "ok";
        expect((await adapter.authenticate()).outcome).toBe(expected);
        expect((await adapter.retrieveInventory()).outcome).toBe(expected);
        expect((await adapter.readOne(key)).outcome).toBe(expected);
        failed += inPeriod(at) ? 1 : 0;
      }
      // 10.000 s up to, not including, 15.000 s in steps of 250 ms.
      expect(failed).toBe(20);
    },
  );

  it.each(SEEDS)(
    "answers with an authentication error ahead of provider errors and rate limits (seed %i)",
    async (seed) => {
      const { adapter, clock } = adapterOf({
        seed,
        settings: {
          authenticationFailurePeriod: period,
          readFailurePercentage: 100,
          rateLimitRate: 60,
        },
      });
      for (let at = START; at <= START + 20 * SECOND; at += 500) {
        clock.time = at;
        const read = (await adapter.retrieveInventory()).outcome;
        const auth = (await adapter.authenticate()).outcome;
        if (inPeriod(at)) {
          expect(read).toBe("authentication-error");
          expect(auth).toBe("authentication-error");
        } else {
          expect(read).toBe("provider-error");
          expect(auth).toBe("ok");
        }
      }
    },
  );
});

describe("the shares of failed reads (Req 1.10, 1.11)", () => {
  it.each(SEEDS)(
    "answers the Read_Failure_Percentage of read requests with a provider error (seed %i)",
    async (seed) => {
      // 2,400 requests: at 50% one standard deviation of the share is about 0.01.
      const requests = 2_400;
      const tolerance = 0.03;
      for (const percentage of [0, 10, 50, 90, 100]) {
        const { adapter, clock } = adapterOf({
          seed,
          settings: { readFailurePercentage: percentage },
        });
        const outcomes = await readOutcomes(adapter, clock, requests, 25);
        const share = countOf(outcomes, "provider-error") / requests;
        expect(Math.abs(share - percentage / 100)).toBeLessThanOrEqual(tolerance);
        expect(countOf(outcomes, "provider-error") + countOf(outcomes, "ok")).toBe(requests);
      }
    },
  );

  it.each(SEEDS)(
    "answers exactly Rate_Limit_Rate read requests of each minute with a rate-limit response (seed %i)",
    async (seed) => {
      const perMinute = async (rateLimitRate: number, minutes: number): Promise<number[]> => {
        const { adapter, clock } = adapterOf({ seed, settings: { rateLimitRate } });
        const outcomes = await readOutcomes(adapter, clock, minutes * 60, SECOND);
        expect(countOf(outcomes, "rate-limited") + countOf(outcomes, "ok")).toBe(outcomes.length);
        return Array.from({ length: minutes }, (_, minute) =>
          countOf(outcomes.slice(minute * 60, minute * 60 + 60), "rate-limited"),
        );
      };
      expect(await perMinute(5, 10)).toEqual(Array.from({ length: 10 }, () => 5));
      expect(await perMinute(60, 3)).toEqual([60, 60, 60]);
      // A fractional rate: the quotas of the minutes add up to 2.5 per minute.
      expect(await perMinute(2.5, 4)).toEqual([2, 3, 2, 3]);
    },
  );

  it.each(SEEDS)("keeps both shares where both settings are configured (seed %i)", async (seed) => {
    const minutes = 20;
    const { adapter, clock } = adapterOf({
      seed,
      settings: { readFailurePercentage: 20, rateLimitRate: 5 },
    });
    const outcomes = await readOutcomes(adapter, clock, minutes * 60, SECOND);
    for (let minute = 0; minute < minutes; minute += 1) {
      expect(countOf(outcomes.slice(minute * 60, minute * 60 + 60), "rate-limited")).toBe(5);
    }
    const share = countOf(outcomes, "provider-error") / outcomes.length;
    expect(Math.abs(share - 0.2)).toBeLessThanOrEqual(0.04);
  });
});

describe("Change_Events (Req 1.13)", () => {
  it.each(SEEDS)(
    "sends one Change_Event per change, which together turn the first full read into the last (seed %i)",
    async (seed) => {
      // Over 60 s: a migration every 5 s (12), a fault every 10 s (6), and the recoveries of the
      // faults at 10 s to 40 s, which end 15 s later (4).
      const { adapter, clock } = adapterOf({
        seed,
        settings: { migrationRate: 12, faultRate: 6, faultDuration: 15 * SECOND },
      });
      const first = ok(await adapter.retrieveInventory());
      const events: ChangeEvent[] = [];
      adapter.subscribeChangeEvents?.((event) => events.push(event));
      for (let second = 1; second <= 60; second += 1) {
        clock.time = START + second * SECOND;
        adapter.tick();
      }
      const last = ok(await adapter.retrieveInventory());

      expect(events).toHaveLength(22);
      expect(events.map((event) => event.order)).toEqual(
        events.map((_, index) => ({ basis: "sequence", value: index + 1 })),
      );
      expect(last.order).toEqual({ basis: "sequence", value: 22 });

      const state = reportedItems(first);
      let hostingChanges = 0;
      let healthChanges = 0;
      for (const event of events) {
        if (event.change !== "values") {
          throw new Error("The simulation removes no item");
        }
        const previous = state.get(event.key);
        expect(previous).toBeDefined();
        if (previous === undefined) {
          continue;
        }
        // Each Change_Event carries exactly one change: the Hosting_Association or the Health_Signals.
        const { healthSignals: beforeSignals, ...beforeRest } = previous;
        const { healthSignals: afterSignals, ...afterRest } = event.item;
        const healthChanged = JSON.stringify(beforeSignals) !== JSON.stringify(afterSignals);
        const restChanged = JSON.stringify(beforeRest) !== JSON.stringify(afterRest);
        expect(healthChanged !== restChanged).toBe(true);
        if (restChanged) {
          expect(event.item.category === "entity" && event.item.kind).toBe(COMPUTE_KINDS.vm);
          const vmBefore = previous as RawEntity;
          const vmAfter = event.item as RawEntity;
          expect(hostingOf(vmAfter)).not.toEqual(hostingOf(vmBefore));
          expect({ ...vmAfter, pairAssociations: {} }).toEqual({
            ...vmBefore,
            pairAssociations: {},
          });
          hostingChanges += 1;
        } else {
          healthChanges += 1;
        }
        state.set(event.key, event.item);
      }
      expect(hostingChanges).toBe(12);
      expect(healthChanges).toBe(10);
      // No change went without its Change_Event: the events turn the first read into the last.
      expect(state).toEqual(reportedItems(last));
    },
  );
});
