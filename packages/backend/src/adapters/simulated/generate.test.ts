import {
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type FeatureId,
  type LeftOutCheck,
  type ProviderId,
  type RawVm,
  type SimSettings,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
} from "../../../test/support/arb/inventory.js";
import {
  FIXTURE_APPLIANCE_RESOURCE_TYPE,
  FIXTURE_EXTENSION_NAME,
  FIXTURE_FEATURES,
  FIXTURE_KINDS,
} from "../../../test/support/fixture-extension.js";
import type { ExtensionRegistry } from "../../extensions/registry.js";
import { generateWorld, MAX_SIMULATED_TAGS, SIMULATED_TAGS, type SimWorld } from "./generate.js";

const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const SEED = 20_261_125;

function settings(overrides: Partial<SimSettings> = {}): SimSettings {
  return {
    regionCount: 2,
    availabilityZonesPerRegion: 2,
    hostsPerAvailabilityZone: 3,
    vmsPerAvailabilityZone: 5,
    extensionCounts: {},
    ...overrides,
  };
}

/** Change_Events and every feature of the registry's declarations, minus `removed`. */
function capabilitySetOf(registry: ExtensionRegistry, removed: FeatureId[] = []): CapabilitySet {
  const features = registry.declarations.flatMap((declaration) => declaration.features);
  return [CHANGE_EVENTS_FEATURE, ...new Set(features)].filter(
    (feature) => !removed.includes(feature),
  );
}

interface Options {
  registry?: ExtensionRegistry;
  removed?: FeatureId[];
  excludedResourceTypes?: string[];
  seed?: number;
}

function generate(simSettings: SimSettings, options: Options = {}): SimWorld {
  const registry = options.registry ?? FIXTURE_REGISTRY;
  const removed = [...(options.removed ?? [])];
  if (simSettings.hideHosts === true) {
    removed.push(COMPUTE_FEATURES.hosts);
  }
  return generateWorld(simSettings, registry.declarations, options.seed ?? SEED, {
    capabilitySet: capabilitySetOf(registry, removed),
    excludedResourceTypes: options.excludedResourceTypes ?? [],
    startTime: START,
  });
}

function hostOf(vm: RawVm): ProviderId[] | undefined {
  return vm.pairAssociations?.[COMPUTE_KINDS.hostingAssociation];
}

/** Zero to three `name=value` entries of distinct fixed names, in name order (hall-polish Req 25.2, 25.5). */
function expectSimulatedTags(tags: readonly string[] | undefined): void {
  expect(tags).toBeDefined();
  const entries = tags ?? [];
  expect(entries.length).toBeLessThanOrEqual(MAX_SIMULATED_TAGS);
  const names = entries.map((entry) => entry.slice(0, entry.indexOf("=")));
  for (const [index, entry] of entries.entries()) {
    const name = names[index] ?? "";
    expect(SIMULATED_TAGS[name]).toContain(entry.slice(name.length + 1));
  }
  expect(new Set(names).size).toBe(names.length);
  expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generateWorld", () => {
  it("gives an equal world for the same inputs and other values for another seed", () => {
    const first = generate(settings());
    expect(generate(settings())).toEqual(first);
    const other = generate(settings(), { seed: SEED + 1 });
    expect(other.vms.map((vm) => vm.fields)).not.toEqual(first.vms.map((vm) => vm.fields));
  });

  it("never reads Math.random or the clock", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    generate(settings({ hideHosts: false }));
    expect(random).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  it("generates the configured Regions, Availability_Zones, Hosts, and VMs", () => {
    const world = generate(settings(), { registry: COMPUTE_REGISTRY });
    expect(world.regions.map((region) => region.name)).toEqual(["sim-region-1", "sim-region-2"]);
    expect(world.availabilityZones).toHaveLength(4);
    expect(world.hosts).toHaveLength(12);
    expect(world.vms).toHaveLength(20);
    const ids = [...world.hosts, ...world.vms].map((entity) => entity.providerId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const zone of world.availabilityZones) {
      expect(world.hosts.filter((host) => host.availabilityZone === zone.name)).toHaveLength(3);
      expect(world.vms.filter((vm) => vm.availabilityZone === zone.name)).toHaveLength(5);
    }
    expect(world.seed).toBe(SEED);
    expect(world.startTime).toBe(START);
  });

  it("reports every Host and VM value of Req 2.2 to 2.6 and 2.9", () => {
    const world = generate(settings(), { registry: COMPUTE_REGISTRY });
    const zones = new Set(world.availabilityZones.map((zone) => zone.name));
    for (const vm of world.vms) {
      expect(vm.kind).toBe(COMPUTE_KINDS.vm);
      expect(vm.name).not.toBe("");
      expect(zones.has(vm.availabilityZone)).toBe(true);
      expect(vm.region).toBe(vm.availabilityZone.replace(/-az\d+$/, ""));
      expect(vm.healthSignals).toEqual([{ name: STATUS_SIGNAL, value: "ok" }]);
      expect(["Running", "Stopped", "Suspended"]).toContain(vm.fields.powerState);
      expect(vm.fields.vcpuCount).toBeGreaterThan(0);
      expect(vm.fields.memoryBytes).toBeGreaterThan(0);
      expect(vm.fields.ipAddresses.length).toBeGreaterThan(0);
      expect(vm.fields.lastPowerChange).toBeLessThanOrEqual(START);
      expect(vm.fields.canSuspend).toBe(true);
      expect(hostOf(vm)).toHaveLength(1);
      expectSimulatedTags(vm.fields.tags);
    }
    for (const host of world.hosts) {
      expect(host.kind).toBe(COMPUTE_KINDS.host);
      expect(zones.has(host.availabilityZone)).toBe(true);
      expect(host.healthSignals).toEqual([{ name: STATUS_SIGNAL, value: "ok" }]);
      expect(host.fields.maintenanceMode).toBe(false);
      expect(host.fields.cpuUtilization).toBeGreaterThanOrEqual(0);
      expect(host.fields.memoryUtilization).toBeLessThanOrEqual(100);
      expectSimulatedTags(host.fields.tags);
    }
  });

  it("gives Hosts and VMs zero to three tags from the fixed list (hall-polish Req 25.5)", () => {
    const world = generate(settings({ vmsPerAvailabilityZone: 40 }), {
      registry: COMPUTE_REGISTRY,
    });
    const counts = new Set(
      [...world.hosts, ...world.vms].map((entity) => entity.fields.tags?.length),
    );
    expect([...counts].sort()).toEqual([0, 1, 2, 3]);
    expect(new Set(world.vms.map((vm) => vm.fields.tags?.join(","))).size).toBeGreaterThan(1);
  });

  it("draws the tags from a stream of their own, so the other values stay as without them", () => {
    const world = generate(settings(), { registry: COMPUTE_REGISTRY });
    // The Hosts' tags are drawn from their own sub-stream: with the Hosts hidden, the VMs keep
    // their tags, and changing the count of Hosts leaves every VM value unchanged.
    const hidden = generate(settings({ hideHosts: true }), { registry: COMPUTE_REGISTRY });
    expect(hidden.vms.map((vm) => vm.fields)).toEqual(world.vms.map((vm) => vm.fields));
    const moreHosts = generate(settings({ hostsPerAvailabilityZone: 7 }), {
      registry: COMPUTE_REGISTRY,
    });
    expect(moreHosts.vms.map((vm) => vm.fields)).toEqual(world.vms.map((vm) => vm.fields));
    expect(moreHosts.hosts.slice(0, 3).map((host) => host.fields)).toEqual(
      world.hosts.slice(0, 3).map((host) => host.fields),
    );
  });

  it("leaves out canSuspend and Maintenance_Mode where their features are not in the Capability_Set", () => {
    const world = generate(settings({ vmsPerAvailabilityZone: 40 }), {
      registry: COMPUTE_REGISTRY,
      removed: [COMPUTE_FEATURES.suspend, COMPUTE_FEATURES.hostMaintenance],
    });
    for (const vm of world.vms) {
      expect("canSuspend" in vm.fields).toBe(false);
      expect(vm.fields.powerState).not.toBe("Suspended");
    }
    for (const host of world.hosts) {
      expect("maintenanceMode" in host.fields).toBe(false);
    }
  });

  it("assigns each VM to a Host of its own Availability_Zone", () => {
    const world = generate(settings());
    const hostZones = new Map(world.hosts.map((host) => [host.providerId, host.availabilityZone]));
    for (const vm of world.vms) {
      const hosts = hostOf(vm) ?? [];
      expect(hosts).toHaveLength(1);
      expect(hostZones.get(hosts[0] as ProviderId)).toBe(vm.availabilityZone);
    }
  });

  it("accepts counts of 0", () => {
    const noHosts = generate(settings({ hostsPerAvailabilityZone: 0 }));
    expect(noHosts.hosts).toEqual([]);
    expect(noHosts.vms).toHaveLength(20);
    expect(noHosts.vms.every((vm) => hostOf(vm) === undefined)).toBe(true);

    const noVms = generate(settings({ vmsPerAvailabilityZone: 0 }));
    expect(noVms.regions).toHaveLength(2);
    expect(noVms.vms).toEqual([]);
    expect(noVms.hosts).toHaveLength(12);

    const noZones = generate(settings({ availabilityZonesPerRegion: 0 }));
    expect(noZones.regions).toHaveLength(2);
    expect([...noZones.availabilityZones, ...noZones.hosts, ...noZones.vms]).toEqual([]);

    const nothing = generate(settings({ regionCount: 0 }));
    expect(nothing.regions).toEqual([]);
    expect(nothing.entities).toEqual([]);
    expect(nothing.components).toEqual([]);
  });

  it("generates no Host, no Component of a Host, and no Link to one while the Hosts are hidden", () => {
    const shown = generate(settings());
    const hidden = generate(settings({ hideHosts: true }));
    expect(hidden.hosts).toEqual([]);
    expect(hidden.vms.every((vm) => hostOf(vm) === undefined)).toBe(true);
    const owners = new Set<string>(
      hidden.components.map((component) => component.entityProviderId),
    );
    expect([...owners].some((owner) => owner.startsWith("sim:host:"))).toBe(false);
    const hostPorts = new Set(
      shown.components
        .filter((component) => component.entityProviderId.startsWith("sim:host:"))
        .map((component) => component.providerId),
    );
    expect(hostPorts.size).toBeGreaterThan(0);
    for (const link of hidden.links) {
      expect(hostPorts.has(link.endpoints[0]) || hostPorts.has(link.endpoints[1])).toBe(false);
    }
    // The VMs' own values come from sub-streams that the Hosts do not touch.
    expect(hidden.vms.map((vm) => vm.fields)).toEqual(shown.vms.map((vm) => vm.fields));
  });

  it("generates Regions and Availability_Zones but no Host and no VM while the Compute_Extension is disabled", () => {
    const world = generate(settings(), { registry: EMPTY_REGISTRY });
    expect(world.regions).toHaveLength(2);
    expect(world.availabilityZones).toHaveLength(4);
    expect([...world.hosts, ...world.vms, ...world.entities]).toEqual([]);
  });

  it("generates each Extension's items in the configured counts or the declared defaults", () => {
    const configured = generate(
      settings({ extensionCounts: { [FIXTURE_EXTENSION_NAME]: { appliancesPerRegion: 3 } } }),
    );
    const appliances = configured.entities.filter(
      (entity) => entity.kind === FIXTURE_KINDS.appliance,
    );
    expect(appliances).toHaveLength(6);
    const defaults = generate(settings());
    expect(
      defaults.entities.filter((entity) => entity.kind === FIXTURE_KINDS.appliance),
    ).toHaveLength(4);
    expect(defaults.fallbackResources).toHaveLength(12);
    expect(defaults.components.some((component) => component.kind === FIXTURE_KINDS.port)).toBe(
      true,
    );
    expect(defaults.links.length).toBeGreaterThan(0);
  });

  it("gives every generator a Left_Out_Check of exactly the listed types (Req 10.10)", () => {
    const checks: (LeftOutCheck | undefined)[] = [];
    const declarations = FIXTURE_REGISTRY.declarations.map((resolved) => {
      const generator = resolved.module.simulation;
      if (generator === undefined) {
        return resolved;
      }
      return {
        ...resolved,
        module: {
          ...resolved.module,
          simulation: {
            ...generator,
            generate: (input: Parameters<typeof generator.generate>[0]) => {
              checks.push(input.isLeftOut);
              return generator.generate(input);
            },
          },
        },
      };
    });
    const generators = declarations.filter((resolved) => resolved.module.simulation !== undefined);
    generateWorld(settings(), declarations, SEED, {
      capabilitySet: capabilitySetOf(FIXTURE_REGISTRY),
      excludedResourceTypes: ["fixture::disk", "AWS::EC2::Volume"],
      startTime: START,
    });
    expect(generators.length).toBeGreaterThan(0);
    expect(checks).toHaveLength(generators.length);
    for (const isLeftOut of checks) {
      if (isLeftOut === undefined) {
        throw new Error("a generator received no Left_Out_Check");
      }
      expect(isLeftOut("fixture::disk")).toBe(true);
      expect(isLeftOut("AWS::EC2::Volume")).toBe(true);
      expect(isLeftOut("FIXTURE::DISK")).toBe(false);
      expect(isLeftOut(FIXTURE_APPLIANCE_RESOURCE_TYPE)).toBe(false);
    }
  });

  it("passes the fallback-kind resources through the classifier with the excluded types", () => {
    const world = generate(settings(), { excludedResourceTypes: ["fixture::disk"] });
    const types = world.fallbackResources.map((resource) => resource.providerType);
    expect(types).not.toContain("fixture::disk");
    expect(types).not.toContain(FIXTURE_APPLIANCE_RESOURCE_TYPE);
    // No relationship refers to a resource that the classifier left out.
    const all = generate(settings());
    const kept = new Set(world.fallbackResources.map((resource) => resource.providerId));
    const excluded = all.fallbackResources
      .map((resource) => resource.providerId)
      .filter((id) => !kept.has(id));
    expect(excluded.length).toBeGreaterThan(0);
    const holders = [...world.vms, ...world.entities, ...world.components];
    for (const holder of holders) {
      for (const ends of Object.values(holder.pairAssociations ?? {})) {
        expect(ends.some((end) => excluded.includes(end))).toBe(false);
      }
    }
  });

  it("folds the relationships that generators report for VMs into the VMs", () => {
    const world = generate(settings());
    for (const vm of world.vms) {
      expect(hostOf(vm)).toHaveLength(1);
      expect(vm.pairAssociations?.[FIXTURE_KINDS.dependency]).toHaveLength(1);
    }
  });

  it("keeps only the items and relationships of the features in the Capability_Set", () => {
    const world = generate(settings(), {
      removed: [FIXTURE_FEATURES.interfaces, FIXTURE_FEATURES.dependencies],
    });
    expect(world.components.some((component) => component.kind === FIXTURE_KINDS.interface)).toBe(
      false,
    );
    const holders = [...world.vms, ...world.entities, ...world.components];
    expect(holders.some((holder) => holder.pairAssociations?.[FIXTURE_KINDS.dependency])).toBe(
      false,
    );
    expect(world.vms.every((vm) => hostOf(vm)?.length === 1)).toBe(true);

    const noVms = generate(settings(), { removed: [COMPUTE_FEATURES.virtualMachines] });
    expect(noVms.vms).toEqual([]);
    expect(noVms.hosts).toHaveLength(12);
  });
});
