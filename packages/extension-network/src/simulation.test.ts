// Unit tests of the Network_Extension's simulation generator: the scale example of Requirement 11,
// criteria 21 and 29, the subnets and virtual networks (criteria 25, 26, 28), and the same seed
// giving the same output (hall-model Req 1.6).
import {
  COMPUTE_KINDS,
  type ComputeEntity,
  type ComputeItems,
  isDerivedProviderId,
  NETWORK_STATE,
  type RawExtensionItems,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { stubRandom } from "../test/support/stub-random.js";
import {
  NETWORK_COUNTS,
  NETWORK_FIELDS,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
  NETWORK_SIGNALS,
} from "./declaration.js";
import { NETWORK_SIMULATION } from "./simulation.js";
import { accessPortProviderId } from "./virtual-switches.js";

interface RegionPlan {
  readonly region: string;
  readonly zones: readonly string[];
  readonly hostsPerZone: number;
  readonly vmsPerZone: number;
}

/**
 * The Regions, zones, Hosts, and VMs of the plans. Each VM carries IP addresses in its fields, as
 * the Simulated_Adapter's `compute` items do, though `ComputeEntity` does not type them.
 */
function computeOf(plans: readonly RegionPlan[]): ComputeItems {
  const entities: ComputeEntity[] = [];
  for (const { region, zones, hostsPerZone, vmsPerZone } of plans) {
    for (const zone of zones) {
      for (let index = 0; index < hostsPerZone; index += 1) {
        entities.push({
          providerId: `host:${zone}:${index}`,
          kind: COMPUTE_KINDS.host,
          name: `${zone}-host-${index}`,
          region,
          availabilityZone: zone,
        });
      }
      for (let index = 0; index < vmsPerZone; index += 1) {
        const vm = {
          providerId: `vm:${zone}:${index}`,
          kind: COMPUTE_KINDS.vm,
          name: `${zone}-vm-${index}`,
          region,
          availabilityZone: zone,
          fields: { ipAddresses: [`10.${zones.indexOf(zone)}.${index >> 8}.${index & 0xff}`] },
        };
        entities.push(vm);
      }
    }
  }
  return {
    regions: plans.map(({ region }) => ({ name: region })),
    availabilityZones: plans.flatMap(({ region, zones }) =>
      zones.map((name) => ({ name, region })),
    ),
    entities,
  };
}

function countByKind(items: readonly { kind: string }[] | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { kind } of items ?? []) {
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

describe("NETWORK_SIMULATION", () => {
  it("generates the network of Requirement 11, criterion 21 in one Data_Hall", () => {
    const zones = ["eu-1a", "eu-1b", "eu-1c", "eu-1d"];
    const result = NETWORK_SIMULATION.generate({
      compute: computeOf([{ region: "eu-1", zones, hostsPerZone: 500, vmsPerZone: 5_000 }]),
      counts: {
        [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
        [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
        [NETWORK_COUNTS.networkPortsPerHost]: 8,
        [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
        [NETWORK_COUNTS.networksPerZone]: 1_000,
        [NETWORK_COUNTS.virtualNetworksPerDataHall]: 0,
        [NETWORK_COUNTS.subnetsPerZone]: 0,
      },
      random: stubRandom(2026),
    });

    expect(countByKind(result.entities)).toEqual({
      [NETWORK_KINDS.switch]: 416,
      [NETWORK_KINDS.network]: 4_000,
    });
    expect(countByKind(result.components)).toEqual({
      [NETWORK_KINDS.networkPort]: 44_800,
      [NETWORK_KINDS.virtualInterface]: 80_000,
    });
    expect(countByKind(result.links)).toEqual({ [NETWORK_KINDS.networkCable]: 22_400 });

    // One Data_Hall: every entity is in the one Region; 100 leaf Switches per zone and 16 spines.
    const entities = result.entities ?? [];
    expect(entities.every((entity) => entity.region === "eu-1")).toBe(true);
    const switches = entities.filter((entity) => entity.kind === NETWORK_KINDS.switch);
    for (const zone of zones) {
      expect(switches.filter((s) => s.availabilityZone === zone)).toHaveLength(100);
    }
    expect(switches.filter((s) => s.availabilityZone === "none")).toHaveLength(16);
  });

  it("generates the network of Requirement 11, criterion 29 in one Data_Hall", () => {
    const zones = ["eu-1a", "eu-1b", "eu-1c", "eu-1d"];
    const result = NETWORK_SIMULATION.generate({
      compute: computeOf([{ region: "eu-1", zones, hostsPerZone: 500, vmsPerZone: 5_000 }]),
      counts: {
        [NETWORK_COUNTS.leafSwitchesPerZone]: 100,
        [NETWORK_COUNTS.spineSwitchesPerDataHall]: 16,
        [NETWORK_COUNTS.networkPortsPerHost]: 8,
        [NETWORK_COUNTS.virtualInterfacesPerVm]: 4,
        [NETWORK_COUNTS.networksPerZone]: 1,
        [NETWORK_COUNTS.virtualNetworksPerDataHall]: 16,
        [NETWORK_COUNTS.subnetsPerZone]: 995,
      },
      random: stubRandom(2026),
    });

    expect(countByKind(result.entities)).toEqual({
      [NETWORK_KINDS.switch]: 4_412,
      [NETWORK_KINDS.network]: 4_000,
    });
    const virtualSwitches = (result.entities ?? []).filter(
      (entity) => entity.fields[NETWORK_FIELDS.represents] !== undefined,
    );
    expect(virtualSwitches).toHaveLength(3_996);
    expect(countByKind(result.components)).toEqual({
      [NETWORK_KINDS.networkPort]: 132_760,
      [NETWORK_KINDS.virtualInterface]: 80_000,
    });
    expect(countByKind(result.links)).toEqual({
      [NETWORK_KINDS.networkCable]: 26_380,
      [NETWORK_KINDS.virtualLink]: 80_000,
    });
  });

  it("generates no subnet and no Virtual_Switch with 0 virtual networks", () => {
    const result = NETWORK_SIMULATION.generate({
      compute: computeOf([{ region: "eu-1", zones: ["eu-1a"], hostsPerZone: 2, vmsPerZone: 6 }]),
      counts: {
        [NETWORK_COUNTS.virtualNetworksPerDataHall]: 0,
        [NETWORK_COUNTS.subnetsPerZone]: 5,
      },
      random: stubRandom(3),
    });
    const kinds = (result.entities ?? []).map(
      (entity) => entity.fields[NETWORK_FIELDS.networkKind],
    );
    expect(kinds).not.toContain(NETWORK_STATE.networkKind.subnet);
    expect(kinds).not.toContain(NETWORK_STATE.networkKind.virtualNetwork);
    expect(
      (result.entities ?? []).some((e) => e.fields[NETWORK_FIELDS.represents] !== undefined),
    ).toBe(false);
    expect(countByKind(result.links)[NETWORK_KINDS.virtualLink]).toBeUndefined();
  });

  it("keeps every item of the earlier counts for a seed when the new counts are added", () => {
    const compute = computeOf([
      { region: "eu-1", zones: ["eu-1a", "eu-1b"], hostsPerZone: 4, vmsPerZone: 10 },
      { region: "us-2", zones: ["us-2a"], hostsPerZone: 2, vmsPerZone: 5 },
    ]);
    const generate = (virtualNetworks: number, subnets: number): RawExtensionItems =>
      NETWORK_SIMULATION.generate({
        compute,
        counts: {
          [NETWORK_COUNTS.virtualNetworksPerDataHall]: virtualNetworks,
          [NETWORK_COUNTS.subnetsPerZone]: subnets,
        },
        random: stubRandom(11),
      });
    const without = generate(0, 0);
    const withDefaults = generate(1, 2);

    // The new items: subnets, virtual networks, and everything derived from them.
    const isNew = (id: string) =>
      isDerivedProviderId(id) ||
      id.startsWith("sim:network:vnet:") ||
      id.startsWith("sim:network:subnet:");
    expect((withDefaults.entities ?? []).some((e) => isNew(e.providerId))).toBe(true);

    const earlier = {
      entities: (withDefaults.entities ?? []).filter((e) => !isNew(e.providerId)),
      components: (withDefaults.components ?? [])
        .filter((c) => !isNew(c.providerId))
        .map((c) =>
          c.groupEntities === undefined
            ? c
            : { ...c, groupEntities: c.groupEntities.filter((id) => !isNew(id)) },
        ),
      links: (withDefaults.links ?? []).filter((l) => !isNew(l.providerId)),
    };
    expect(earlier.entities).toEqual(without.entities ?? []);
    expect(earlier.components).toEqual(without.components ?? []);
    expect(earlier.links).toEqual(without.links ?? []);
  });

  it("gives the access port Down and Down on a Disconnect, as a related change", () => {
    const change = NETWORK_SIMULATION.operationChanges.find(
      (c) => c.operation === NETWORK_OPERATIONS.disconnect,
    );
    const related = change?.applyRelated?.({
      providerId: "sim:network:vif:1",
      kind: NETWORK_KINDS.virtualInterface,
      fields: {},
      healthSignals: [],
    });
    expect(related).toEqual([
      {
        providerId: accessPortProviderId("sim:network:vif:1"),
        fields: {
          [NETWORK_FIELDS.linkState]: NETWORK_STATE.linkState.down,
          [NETWORK_FIELDS.administrativeState]: NETWORK_STATE.administrativeState.down,
        },
        healthSignals: [
          { name: NETWORK_SIGNALS.linkState, value: NETWORK_STATE.linkState.down },
          {
            name: NETWORK_SIGNALS.administrativeState,
            value: NETWORK_STATE.administrativeState.down,
          },
        ],
      },
    ]);
  });

  describe("with the same seed", () => {
    const compute = computeOf([
      { region: "eu-1", zones: ["eu-1a", "eu-1b"], hostsPerZone: 6, vmsPerZone: 20 },
      { region: "us-2", zones: ["us-2a"], hostsPerZone: 3, vmsPerZone: 8 },
    ]);
    const counts = {
      [NETWORK_COUNTS.leafSwitchesPerZone]: 3,
      [NETWORK_COUNTS.spineSwitchesPerDataHall]: 2,
      [NETWORK_COUNTS.networkPortsPerHost]: 2,
      [NETWORK_COUNTS.virtualInterfacesPerVm]: 2,
      [NETWORK_COUNTS.networksPerZone]: 5,
      [NETWORK_COUNTS.percentBlock]: 30,
      [NETWORK_COUNTS.percentDetach]: 50,
    };
    const generate = (seed: number): RawExtensionItems =>
      NETWORK_SIMULATION.generate({ compute, counts, random: stubRandom(seed) });

    it("gives the same output", () => {
      const first = generate(42);
      expect(first.components?.length).toBeGreaterThan(0);
      expect(generate(42)).toEqual(first);
    });

    it("gives another output for another seed", () => {
      expect(generate(7)).not.toEqual(generate(42));
    });
  });
});
