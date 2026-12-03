// The profiles of the scale hall (generic-resources tasks.md, task 9.2; design choice 16; and
// network-topology tasks.md, task 10.2; design choice 14). These tests check the configuration
// that each profile gives, and that the network profile's settings generate the network scale;
// they start no backend and run no benchmark.
//
// **Validates: Requirements 7.1, 7.2, 7.3** (generic-resources)
// **Validates: Requirements 12.1, 12.2, 12.3** (network-topology)
//
// The `virtual-switch` profile (network-topology tasks.md, task 19.2; design choice 24) is checked
// like the `all` profile: on its configuration, and on the totals and change round of one full
// read of its world.
//
// **Validates: Requirements 11.21, 11.29, 12.5** (network-topology)
//
// The `all` profile (hall-polish tasks.md, task 34.5; decisions item 47) is checked on its
// configuration, and its counts and change round on the full world: the configuration passes
// `validateConfig`, a Simulated_Adapter generates the world from it once, and the test counts the
// full read and builds one round of `ScaleChanges` from it. No backend starts. Task 46.4 adds the
// zone counts behind the five Zone_Blocks and the Regional_Block.
//
// **Validates: Requirements 27.1** (hall-polish)
import {
  ACTIVITY_INTERVAL_RANGES,
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type KindName,
  NETWORK_STATE,
  type RawInventory,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import {
  GENERIC_COUNTS,
  GENERIC_EXTENSION_NAME,
  GENERIC_KINDS,
  genericExtension,
} from "@rackwalk/extension-generic";
import {
  accessPortProviderId,
  NETWORK_COUNTS,
  NETWORK_EXTENSION_NAME,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_SIGNALS,
  networkExtension,
} from "@rackwalk/extension-network";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BENCH_PROFILE_VARIABLE,
  benchProfile,
  CHANGED_ITEMS,
  CONNECTION,
  type HallScale,
  SCALE_HALL_PROFILES,
  ScaleChanges,
  scaleExpectation,
  scaleHallConfig,
  scaleHallModules,
  scaleMismatches,
} from "../bench/support/scale-hall.js";
import { simulatedCapabilitySet } from "../src/adapters/simulated/capabilities.js";
import { generateWorld } from "../src/adapters/simulated/generate.js";
import { SimulatedAdapter } from "../src/adapters/simulated/simulated-adapter.js";
import { validateConfig } from "../src/config/validate-config.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_SCALE_COUNTS,
  fixtureExtension,
  SCALE_TARGET,
} from "./support/fixture-extension.js";

/** The names of the Extensions that the profile's configuration enables with its modules. */
function enabledExtensions(profile: (typeof SCALE_HALL_PROFILES)[number]) {
  const result = buildExtensionRegistry(scaleHallConfig({ profile }), scaleHallModules(profile));
  if (!result.ok) {
    throw new Error(`registry faults: ${JSON.stringify(result.faults)}`);
  }
  return result.registry;
}

const simulatedOf = (config: ReturnType<typeof scaleHallConfig>) => {
  const [connection] = config.cloudConnections;
  if (connection === undefined) {
    throw new Error("expected one Cloud_Connection");
  }
  return connection.simulated;
};

describe("the generic profile", () => {
  const config = scaleHallConfig({ profile: "generic" });

  it("enables exactly the Compute_Extension and the Generic_Extension", () => {
    expect(config.extensions).toEqual({ [GENERIC_EXTENSION_NAME]: { enabled: true } });
    expect(scaleHallModules("generic").map(({ declaration }) => declaration.name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
    ]);
    const registry = enabledExtensions("generic");
    expect(registry.declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
    ]);
  });

  it("generates one Region of 4 zones with 500 Hosts, 5,000 VMs, and the Generic counts", () => {
    expect(config.cloudConnections).toHaveLength(1);
    expect(simulatedOf(config)).toEqual({
      seed: 170_301,
      regionCount: 1,
      availabilityZonesPerRegion: 4,
      hostsPerAvailabilityZone: 500,
      vmsPerAvailabilityZone: 5_000,
      migrationRate: 0,
      faultRate: 0,
      extensionCounts: {
        [GENERIC_EXTENSION_NAME]: {
          [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 4_500,
          [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 2_000,
          [GENERIC_COUNTS.percentWithoutStatus]: 0,
        },
      },
    });
  });

  it("expects 2,000 Hosts, 20,000 VMs, 12,000 Generic_Resources, 8,000 Storage_Resources, and their Racks", () => {
    expect(scaleExpectation("generic")).toEqual({
      exact: { hosts: 2_000, vms: 20_000, genericResources: 12_000, storageResources: 8_000 },
      atLeast: { genericRacks: 302, storageRacks: 200 },
    });
    // The lower bounds follow from each Rack_Kind's Rack_Slots: one zone's resources never share
    // a Rack with another zone's or with the resources without a zone. 3 of the 5 provider types
    // in turn are no Storage_Type (design choice 30).
    const registry = enabledExtensions("generic");
    const slotsOf = (kind: KindName) => {
      const rack = registry.kind(kind);
      expect(rack?.category).toBe("rack");
      return rack?.category === "rack" ? rack.slotCount : Number.NaN;
    };
    const genericSlots = slotsOf(GENERIC_KINDS.rack);
    const storageSlots = slotsOf(GENERIC_KINDS.storageRack);
    expect(4 * Math.ceil(2_700 / genericSlots) + Math.ceil(1_200 / genericSlots)).toBe(302);
    expect(4 * Math.ceil(1_800 / storageSlots) + Math.ceil(800 / storageSlots)).toBe(200);
  });

  describe("on its full read", () => {
    const WORLD_TIMEOUT_MS = 120_000;
    let raw: RawInventory;

    beforeAll(async () => {
      raw = await fullRead("generic");
    }, WORLD_TIMEOUT_MS);

    it("holds the expected counts of both kinds", () => {
      const countOf = (items: readonly { readonly kind: string }[], kind: string) =>
        items.filter((item) => item.kind === kind).length;
      expect({
        hosts: countOf(raw.entities, COMPUTE_KINDS.host),
        vms: countOf(raw.entities, COMPUTE_KINDS.vm),
        genericResources: raw.fallbackResources.length,
        storageResources: countOf(raw.entities, GENERIC_KINDS.storageResource),
      }).toEqual(scaleExpectation("generic").exact);
    });

    it("changes 500 VMs, 250 Generic_Resources, and 250 Storage_Resources in each round", () => {
      const changes = new ScaleChanges(raw, "generic");
      const seen = new Set<string>();
      for (const round of [0, 1]) {
        const events = changes.round(round);
        expect(events).toHaveLength(CHANGED_ITEMS);
        expect(new Set(events.map(({ key }) => key)).size).toBe(CHANGED_ITEMS);
        const mix = new Map<string, number>();
        for (const event of events) {
          if (event.change !== "values") throw new Error("expected values");
          const { item } = event;
          const name = item.category === "fallback-resource" ? "generic-resource" : item.kind;
          mix.set(name, (mix.get(name) ?? 0) + 1);
          const status = item.healthSignals.find((signal) => signal.name === STATUS_SIGNAL)?.value;
          expect(status).toBe(name === COMPUTE_KINDS.vm ? "fault" : "warning");
          seen.add(event.key);
        }
        expect(Object.fromEntries(mix)).toEqual({
          [COMPUTE_KINDS.vm]: 500,
          "generic-resource": 250,
          [GENERIC_KINDS.storageResource]: 250,
        });
      }
      // Each round takes other items.
      expect(seen.size).toBe(2 * CHANGED_ITEMS);
    });
  });
});

describe("the network profile", () => {
  const config = scaleHallConfig({ profile: "network" });

  it("enables exactly the Compute_Extension and the Network_Extension", () => {
    expect(config.extensions).toEqual({ [NETWORK_EXTENSION_NAME]: { enabled: true } });
    expect(scaleHallModules("network")).toEqual([computeExtension, networkExtension]);
    expect(enabledExtensions("network").declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
  });

  it("generates one Region of 4 zones with 500 Hosts, 5,000 VMs, and the network counts", () => {
    expect(config.cloudConnections).toHaveLength(1);
    expect(simulatedOf(config)).toEqual({
      seed: 170_301,
      regionCount: 1,
      availabilityZonesPerRegion: 4,
      hostsPerAvailabilityZone: 500,
      vmsPerAvailabilityZone: 5_000,
      migrationRate: 0,
      faultRate: 0,
      extensionCounts: {
        [NETWORK_EXTENSION_NAME]: {
          [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
          [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
          [NETWORK_COUNTS.networkPortsPerHost]: 8,
          [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
          [NETWORK_COUNTS.networksPerZone]: 1_000,
          [NETWORK_COUNTS.virtualNetworksPerDataHall]: 0,
          [NETWORK_COUNTS.subnetsPerZone]: 0,
        },
      },
    });
  });

  it("expects the scale target and the network scale of Requirement 11, criterion 21", () => {
    expect(scaleExpectation("network")).toEqual({
      exact: {
        hosts: 2_000,
        vms: 20_000,
        switches: 416,
        networkPorts: 44_800,
        virtualInterfaces: 80_000,
        networkCables: 22_400,
        networks: 4_000,
      },
      atLeast: {},
    });
  });

  it("generates a world that holds the expected counts", () => {
    const registry = enabledExtensions("network");
    const simulated = simulatedOf(config);
    const world = generateWorld(simulated, registry.declarations, simulated.seed, {
      capabilitySet: simulatedCapabilitySet(registry, { capabilityRemovals: [] }),
      excludedResourceTypes: [],
      startTime: Date.UTC(2026, 10, 25, 12, 0, 0),
    });
    const countOf = (items: readonly { readonly kind: string }[], kind: string) =>
      items.filter((item) => item.kind === kind).length;
    expect({
      hosts: world.hosts.length,
      vms: world.vms.length,
      switches: countOf(world.entities, NETWORK_KINDS.switch),
      networkPorts: countOf(world.components, NETWORK_KINDS.networkPort),
      virtualInterfaces: countOf(world.components, NETWORK_KINDS.virtualInterface),
      networkCables: countOf(world.links, NETWORK_KINDS.networkCable),
      networks: countOf(world.entities, NETWORK_KINDS.network),
    }).toEqual(scaleExpectation("network").exact);
    // No subnets or virtual networks, so no derived items (network-topology design choice 24).
    expect(countOf(world.links, NETWORK_KINDS.virtualLink)).toBe(0);
    expect(
      world.entities.filter((entity) => entity.fields[NETWORK_FIELDS.represents] !== undefined),
    ).toHaveLength(0);
  });
});

/** Reads the profile's world once through a Simulated_Adapter, as the benchmarks' probe does. */
async function fullRead(profile: (typeof SCALE_HALL_PROFILES)[number]): Promise<RawInventory> {
  const loaded = validateConfig(scaleHallConfig({ profile }), scaleHallModules(profile), {
    plainHttpForTests: true,
  });
  if (!loaded.ok) {
    throw new Error(`config faults: ${JSON.stringify(loaded.faults)}`);
  }
  const [connection] = loaded.config.cloudConnections;
  if (connection === undefined) {
    throw new Error("expected one Cloud_Connection");
  }
  const adapter = new SimulatedAdapter({
    connection,
    registry: loaded.config.registry,
    clock: { now: () => Date.UTC(2026, 10, 25, 12, 0, 0) },
  });
  const read = await adapter.retrieveInventory();
  if (read.outcome !== "ok") {
    throw new Error(`expected a successful full read, got ${read.outcome}`);
  }
  return read.value;
}

describe("the virtual-switch profile", () => {
  const config = scaleHallConfig({ profile: "virtual-switch" });
  const WORLD_TIMEOUT_MS = 120_000;
  let raw: RawInventory;

  beforeAll(async () => {
    raw = await fullRead("virtual-switch");
  }, WORLD_TIMEOUT_MS);

  it("enables exactly the Compute_Extension and the Network_Extension", () => {
    expect(config.extensions).toEqual({ [NETWORK_EXTENSION_NAME]: { enabled: true } });
    expect(scaleHallModules("virtual-switch")).toEqual([computeExtension, networkExtension]);
    expect(enabledExtensions("virtual-switch").declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
    ]);
  });

  it("generates one Region of 4 zones with the counts of design choice 24", () => {
    expect(simulatedOf(config)).toEqual({
      seed: 170_301,
      regionCount: 1,
      availabilityZonesPerRegion: 4,
      hostsPerAvailabilityZone: 500,
      vmsPerAvailabilityZone: 5_000,
      migrationRate: 0,
      faultRate: 0,
      extensionCounts: {
        [NETWORK_EXTENSION_NAME]: {
          [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
          [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
          [NETWORK_COUNTS.networkPortsPerHost]: 8,
          [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
          [NETWORK_COUNTS.networksPerZone]: 1,
          [NETWORK_COUNTS.virtualNetworksPerDataHall]: 16,
          [NETWORK_COUNTS.subnetsPerZone]: 995,
        },
      },
    });
  });

  it("expects the totals of design choice 24", () => {
    expect(scaleExpectation("virtual-switch")).toEqual({
      exact: {
        hosts: 2_000,
        vms: 20_000,
        switches: 4_412,
        virtualSwitches: 3_996,
        networkPorts: 132_760,
        virtualInterfaces: 80_000,
        networkCables: 26_380,
        virtualLinks: 80_000,
        networks: 4_000,
        memberships: 275_996,
      },
      atLeast: {},
    });
  });

  it("generates a world whose full read holds the expected totals", () => {
    const countOf = (items: readonly { readonly kind: string }[], kind: string) =>
      items.filter((item) => item.kind === kind).length;
    const membershipsOf = (items: readonly { readonly groupEntities?: readonly unknown[] }[]) =>
      items.reduce((sum, item) => sum + (item.groupEntities?.length ?? 0), 0);
    const virtualSwitches = raw.entities.filter(
      (entity) =>
        entity.kind === NETWORK_KINDS.switch &&
        entity.fields[NETWORK_FIELDS.represents] !== undefined,
    );
    expect({
      hosts: countOf(raw.entities, COMPUTE_KINDS.host),
      vms: countOf(raw.entities, COMPUTE_KINDS.vm),
      switches: countOf(raw.entities, NETWORK_KINDS.switch),
      virtualSwitches: virtualSwitches.length,
      networkPorts: countOf(raw.components, NETWORK_KINDS.networkPort),
      virtualInterfaces: countOf(raw.components, NETWORK_KINDS.virtualInterface),
      networkCables: countOf(raw.links, NETWORK_KINDS.networkCable),
      virtualLinks: countOf(raw.links, NETWORK_KINDS.virtualLink),
      networks: countOf(raw.entities, NETWORK_KINDS.network),
      memberships:
        membershipsOf(raw.entities) + membershipsOf(raw.components) + membershipsOf(raw.links),
    }).toEqual(scaleExpectation("virtual-switch").exact);
    // The Network_Representation memberships: each Virtual_Switch in the Network it represents.
    expect(membershipsOf(virtualSwitches)).toBe(3_996);
  });

  it("changes 500 Virtual_Interfaces and their 500 access ports in each round, every change set", () => {
    const changes = new ScaleChanges(raw, "virtual-switch");
    for (const round of [0, 1]) {
      const events = changes.round(round);
      expect(events).toHaveLength(CHANGED_ITEMS);
      expect(new Set(events.map(({ key }) => key)).size).toBe(CHANGED_ITEMS);
      const items = events.map((event) => {
        if (event.change !== "values") throw new Error("expected values");
        return event.item;
      });
      const signalOf = (item: (typeof items)[number], name: string) =>
        item.healthSignals.find((signal) => signal.name === name)?.value;
      const ofKind = (kind: string) =>
        items.filter((item) => item.category === "component" && item.kind === kind);
      const interfaces = ofKind(NETWORK_KINDS.virtualInterface);
      const ports = ofKind(NETWORK_KINDS.networkPort);
      expect(interfaces.length + ports.length).toBe(CHANGED_ITEMS);
      expect(interfaces).toHaveLength(500);
      expect(ports).toHaveLength(500);
      for (const item of interfaces) {
        expect(item.fields[NETWORK_FIELDS.connectionState]).toBe(
          NETWORK_STATE.connectionState.disconnected,
        );
        expect(signalOf(item, NETWORK_SIGNALS.connectionState)).toBe(
          NETWORK_STATE.connectionState.disconnected,
        );
      }
      for (const item of ports) {
        expect(item.fields[NETWORK_FIELDS.linkState]).toBe(NETWORK_STATE.linkState.down);
        expect(signalOf(item, NETWORK_SIGNALS.linkState)).toBe(NETWORK_STATE.linkState.down);
        expect(item.fields[NETWORK_FIELDS.administrativeState]).toBe(
          NETWORK_STATE.administrativeState.down,
        );
        expect(signalOf(item, NETWORK_SIGNALS.administrativeState)).toBe(
          NETWORK_STATE.administrativeState.down,
        );
      }
      // Each changed port is the access port of a changed interface, at the same position.
      expect(ports.map(({ providerId }) => providerId)).toEqual(
        interfaces.map(({ providerId }) => accessPortProviderId(providerId)),
      );
    }
  });
});

describe("the all profile", () => {
  const config = scaleHallConfig({ profile: "all" });
  /** The world takes seconds to generate; one generous limit covers it and the full read. */
  const WORLD_TIMEOUT_MS = 120_000;
  let raw: RawInventory;

  beforeAll(async () => {
    const loaded = validateConfig(config, scaleHallModules("all"), { plainHttpForTests: true });
    if (!loaded.ok) {
      throw new Error(`config faults: ${JSON.stringify(loaded.faults)}`);
    }
    const [connection] = loaded.config.cloudConnections;
    if (connection === undefined) {
      throw new Error("expected one Cloud_Connection");
    }
    const adapter = new SimulatedAdapter({
      connection,
      registry: loaded.config.registry,
      clock: { now: () => Date.UTC(2026, 10, 25, 12, 0, 0) },
    });
    const read = await adapter.retrieveInventory();
    if (read.outcome !== "ok") {
      throw new Error(`expected a successful full read, got ${read.outcome}`);
    }
    raw = read.value;
  }, WORLD_TIMEOUT_MS);

  it("enables exactly the Compute_Extension, the Network_Extension, and the Generic_Extension", () => {
    expect(config.extensions).toEqual({
      [NETWORK_EXTENSION_NAME]: { enabled: true },
      [GENERIC_EXTENSION_NAME]: { enabled: true },
    });
    expect(scaleHallModules("all")).toEqual([computeExtension, networkExtension, genericExtension]);
    expect(enabledExtensions("all").declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      NETWORK_EXTENSION_NAME,
      GENERIC_EXTENSION_NAME,
    ]);
  });

  it("generates one Region of 5 zones with the counts of task 34.1 and the default Activity_Interval", () => {
    expect(config.cloudConnections).toHaveLength(1);
    expect(simulatedOf(config)).toEqual({
      seed: 170_301,
      regionCount: 1,
      availabilityZonesPerRegion: 5,
      hostsPerAvailabilityZone: 400,
      vmsPerAvailabilityZone: 4_000,
      migrationRate: 0,
      faultRate: 0,
      extensionCounts: {
        [NETWORK_EXTENSION_NAME]: {
          [NETWORK_COUNTS.leafSwitchesPerZone]: 97,
          [NETWORK_COUNTS.spineSwitchesPerDataHall]: 15,
          [NETWORK_COUNTS.networkPortsPerHost]: 8,
          [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
          [NETWORK_COUNTS.networksPerZone]: 800,
          [NETWORK_COUNTS.virtualNetworksPerDataHall]: 0,
          [NETWORK_COUNTS.subnetsPerZone]: 0,
        },
        [GENERIC_EXTENSION_NAME]: {
          [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 3_600,
          [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 2_000,
          [GENERIC_COUNTS.percentWithoutStatus]: 0,
        },
      },
      activityIntervalSeconds: 60,
    });
    expect(ACTIVITY_INTERVAL_RANGES.simulated.default).toBe(60);
  });

  it("expects the counts of task 34.1, split into Generic_Resources and Storage_Resources, and their Racks", () => {
    expect(scaleExpectation("all")).toEqual({
      exact: {
        hosts: 2_000,
        vms: 20_000,
        switches: 500,
        networkPorts: 46_550,
        virtualInterfaces: 80_000,
        networkCables: 23_275,
        networks: 4_000,
        genericResources: 12_000,
        storageResources: 8_000,
        vmRackSlots: 30,
      },
      atLeast: { hostRacks: 100, vmRacks: 670, genericRacks: 300, storageRacks: 200 },
    });
    const registry = enabledExtensions("all");
    const slotsOf = (kind: KindName) => {
      const rack = registry.kind(kind);
      return rack?.category === "rack" ? rack.slotCount : Number.NaN;
    };
    const genericSlots = slotsOf(GENERIC_KINDS.rack);
    const storageSlots = slotsOf(GENERIC_KINDS.storageRack);
    expect(5 * Math.ceil(2_160 / genericSlots) + Math.ceil(1_200 / genericSlots)).toBe(300);
    expect(5 * Math.ceil(1_440 / storageSlots) + Math.ceil(800 / storageSlots)).toBe(200);
  });

  it("generates a world whose full read holds the expected counts", () => {
    const countOf = (items: readonly { readonly kind: string }[], kind: string) =>
      items.filter((item) => item.kind === kind).length;
    expect({
      hosts: countOf(raw.entities, COMPUTE_KINDS.host),
      vms: countOf(raw.entities, COMPUTE_KINDS.vm),
      switches: countOf(raw.entities, NETWORK_KINDS.switch),
      networkPorts: countOf(raw.components, NETWORK_KINDS.networkPort),
      virtualInterfaces: countOf(raw.components, NETWORK_KINDS.virtualInterface),
      networkCables: countOf(raw.links, NETWORK_KINDS.networkCable),
      networks: countOf(raw.entities, NETWORK_KINDS.network),
      genericResources: raw.fallbackResources.length,
      storageResources: countOf(raw.entities, GENERIC_KINDS.storageResource),
      // The Rack_Slot count of the VM_Racks is a Layout count, not one of the full read.
      vmRackSlots: scaleExpectation("all").exact.vmRackSlots,
    }).toEqual(scaleExpectation("all").exact);
    expect(countOf(raw.links, NETWORK_KINDS.virtualLink)).toBe(0);
    expect(
      raw.entities.filter((entity) => entity.fields[NETWORK_FIELDS.represents] !== undefined),
    ).toHaveLength(0);
  });

  it("places five Zone_Blocks and the Regional_Block: five zones, and 2,000 resources without one (task 46.4)", () => {
    const withoutZone = (zone: string | undefined) => zone === undefined || zone === "none";
    const equipmentEntities = raw.entities.filter(
      ({ kind }) =>
        kind === COMPUTE_KINDS.host ||
        kind === COMPUTE_KINDS.vm ||
        kind === GENERIC_KINDS.storageResource,
    );
    const zoned = [...equipmentEntities, ...raw.fallbackResources]
      .map(({ availabilityZone }) => availabilityZone)
      .filter((zone): zone is string => !withoutZone(zone));
    expect(new Set(zoned).size).toBe(5);
    // Every Host and VM has a zone; the Generic counts put 2,000 resources in no zone.
    for (const kind of [COMPUTE_KINDS.host, COMPUTE_KINDS.vm]) {
      const zones = new Set(
        raw.entities.filter((entity) => entity.kind === kind).map((e) => e.availabilityZone),
      );
      expect(zones.size).toBe(5);
      expect([...zones].some(withoutZone)).toBe(false);
    }
    const unzonedResources =
      raw.fallbackResources.filter(({ availabilityZone }) => withoutZone(availabilityZone)).length +
      raw.entities.filter(
        (entity) =>
          entity.kind === GENERIC_KINDS.storageResource && withoutZone(entity.availabilityZone),
      ).length;
    expect(unzonedResources).toBe(2_000);
  });

  it("mixes the three Extensions in each change round: 250 VMs, Network_Ports, Virtual_Interfaces, and Generic_Resources", () => {
    const changes = new ScaleChanges(raw, "all");
    for (const round of [0, 1]) {
      const events = changes.round(round);
      expect(events).toHaveLength(CHANGED_ITEMS);
      expect(new Set(events.map(({ key }) => key)).size).toBe(CHANGED_ITEMS);
      const mix = new Map<string, number>();
      for (const event of events) {
        const item = event.change === "values" ? event.item : undefined;
        const name =
          item === undefined
            ? "removal"
            : item.category === "fallback-resource"
              ? "generic-resource"
              : item.kind;
        mix.set(name, (mix.get(name) ?? 0) + 1);
      }
      expect(Object.fromEntries(mix)).toEqual({
        [COMPUTE_KINDS.vm]: 250,
        [NETWORK_KINDS.networkPort]: 250,
        [NETWORK_KINDS.virtualInterface]: 250,
        "generic-resource": 250,
      });
    }
  });
});

describe("the fixture profile", () => {
  it("is the default and gives the configuration that the benchmarks used before", () => {
    const options = { publicUrl: "http://127.0.0.1:4000", clientAssetsDir: "/client" };
    const before = {
      access: {
        ...TEST_ACCESS_CONFIG,
        sessionIdleTimeoutMinutes: CORE_SETTING_RANGES.sessionIdleTimeout.max,
        sessionMaxLifetimeHours: CORE_SETTING_RANGES.sessionMaxLifetime.max,
      },
      audit: TEST_AUDIT_CONFIG,
      refreshIntervalSeconds: 300,
      server: options,
      extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
      cloudConnections: [
        {
          id: CONNECTION,
          name: "Scale target",
          adapterType: "simulated",
          simulated: {
            seed: 170_301,
            regionCount: 1,
            availabilityZonesPerRegion: 4,
            hostsPerAvailabilityZone: SCALE_TARGET.hosts / 4,
            vmsPerAvailabilityZone: SCALE_TARGET.vms / 4,
            migrationRate: 0,
            faultRate: 0,
            extensionCounts: { [FIXTURE_EXTENSION_NAME]: FIXTURE_SCALE_COUNTS },
          },
        },
      ],
    };
    expect(scaleHallConfig({ ...options, profile: "fixture" })).toEqual(before);
    expect(scaleHallConfig(options)).toEqual(before);
    expect(scaleHallConfig()).toEqual({ ...before, server: {} });
  });

  it("enables the Compute_Extension and the fixture Extension and expects the scale target", () => {
    expect(scaleHallModules()).toEqual([computeExtension, fixtureExtension]);
    expect(enabledExtensions("fixture").declarations.map(({ name }) => name)).toEqual([
      COMPUTE_EXTENSION_NAME,
      FIXTURE_EXTENSION_NAME,
    ]);
    expect(scaleExpectation()).toEqual({ exact: { ...SCALE_TARGET }, atLeast: {} });
  });
});

describe("benchProfile", () => {
  it("is fixture where the variable is unset or empty", () => {
    expect(benchProfile({})).toBe("fixture");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: "" })).toBe("fixture");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: "  " })).toBe("fixture");
  });

  it("names each profile, ignoring case and surrounding spaces", () => {
    for (const profile of SCALE_HALL_PROFILES) {
      expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: profile })).toBe(profile);
    }
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: " Generic " })).toBe("generic");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: "network" })).toBe("network");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: "NETWORK " })).toBe("network");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: "all" })).toBe("all");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: " ALL " })).toBe("all");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: "virtual-switch" })).toBe("virtual-switch");
    expect(benchProfile({ [BENCH_PROFILE_VARIABLE]: " Virtual-Switch " })).toBe("virtual-switch");
  });

  it("knows exactly the five profiles", () => {
    expect(SCALE_HALL_PROFILES).toEqual(["fixture", "generic", "network", "all", "virtual-switch"]);
  });

  it("throws on an unknown profile", () => {
    expect(() => benchProfile({ [BENCH_PROFILE_VARIABLE]: "storage" })).toThrow(
      BENCH_PROFILE_VARIABLE,
    );
  });
});

describe("scaleMismatches", () => {
  const scale: HallScale = {
    hosts: 2_000,
    vms: 20_000,
    extensionEquipment: 20_000,
    entitiesWithoutEquipment: 0,
    components: 0,
    links: 0,
    memberships: 0,
    genericResources: 12_000,
    genericRacks: 302,
    storageResources: 8_000,
    storageRacks: 200,
    switches: 0,
    virtualSwitches: 0,
    networkRacks: 0,
    hostRacks: 100,
    vmRacks: 500,
    vmRackSlots: 40,
    networkPorts: 0,
    virtualInterfaces: 0,
    networkCables: 0,
    virtualLinks: 0,
    networks: 0,
    racks: 1_102,
    rows: 56,
  };

  it("is empty where the scale meets the generic expectation", () => {
    expect(scaleMismatches(scale, scaleExpectation("generic"))).toEqual([]);
  });

  it("names each exact count and lower bound that the scale misses", () => {
    expect(
      scaleMismatches(
        { ...scale, vms: 19_999, storageResources: 7_999, genericRacks: 301, storageRacks: 199 },
        scaleExpectation("generic"),
      ),
    ).toEqual([
      "vms: expected 20000, found 19999",
      "storageResources: expected 8000, found 7999",
      "genericRacks: expected at least 302, found 301",
      "storageRacks: expected at least 200, found 199",
    ]);
  });
});
