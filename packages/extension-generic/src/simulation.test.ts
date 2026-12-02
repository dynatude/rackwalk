// Unit test of the Generic_Extension's simulation generator at the generic scale (generic-resources
// Req 6.6).
import type { RandomSource } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { GENERIC_COUNTS, GENERIC_KINDS } from "./declaration.js";
import { GENERIC_SIMULATION } from "./simulation.js";

const noDraw: RandomSource = {
  integer: () => {
    throw new Error("the generator must not draw");
  },
  fraction: () => {
    throw new Error("the generator must not draw");
  },
  fork: () => noDraw,
};

describe("GENERIC_SIMULATION", () => {
  it("gives 12,000 Generic_Resources and 8,000 Storage_Resources in one Data_Hall of 4 zones with 4,500 per zone and 2,000 without a zone", () => {
    const zones = ["eu-1a", "eu-1b", "eu-1c", "eu-1d"];
    const result = GENERIC_SIMULATION.generate({
      compute: {
        regions: [{ name: "eu-1" }],
        availabilityZones: zones.map((name) => ({ name, region: "eu-1" })),
        entities: [],
      },
      counts: {
        [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 4_500,
        [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 2_000,
        [GENERIC_COUNTS.percentWithoutStatus]: 0,
      },
      random: noDraw,
    });

    const resources = result.fallbackResources ?? [];
    const storage = result.entities ?? [];
    expect(resources).toHaveLength(12_000);
    expect(storage).toHaveLength(8_000);
    expect(storage.every((e) => e.kind === GENERIC_KINDS.storageResource)).toBe(true);
    expect(
      resources.every((r) => r.providerType !== "disk" && r.providerType !== "storage bucket"),
    ).toBe(true);
    const all = [...resources, ...storage];
    expect(all.every((r) => r.region === "eu-1")).toBe(true);
    expect(new Set(all.map((r) => r.providerId)).size).toBe(20_000);
    for (const zone of zones) {
      expect(resources.filter((r) => r.availabilityZone === zone)).toHaveLength(2_700);
      expect(storage.filter((e) => e.availabilityZone === zone)).toHaveLength(1_800);
    }
    expect(resources.filter((r) => r.availabilityZone === "none")).toHaveLength(1_200);
    expect(storage.filter((e) => e.availabilityZone === "none")).toHaveLength(800);
    expect(GENERIC_SIMULATION.operationChanges).toEqual([]);
  });
});
