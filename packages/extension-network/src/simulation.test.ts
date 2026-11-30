// Unit tests of the Network_Extension's simulation generator: the scale example of Requirement 11,
// criterion 21, and the same seed giving the same output (hall-model Req 1.6).
import {
  COMPUTE_KINDS,
  type ComputeEntity,
  type ComputeItems,
  type RawExtensionItems,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { stubRandom } from "../test/support/stub-random.js";
import { NETWORK_COUNTS, NETWORK_KINDS } from "./declaration.js";
import { NETWORK_SIMULATION } from "./simulation.js";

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
