// Unit test of the Generic_Extension's simulation generator at the generic scale (generic-resources
// Req 6.6).
import type { RandomSource } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { GENERIC_COUNTS } from "./declaration.js";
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
  it("gives 20,000 Generic_Resources in one Data_Hall of 4 zones with 4,500 per zone and 2,000 without a zone", () => {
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
    expect(resources).toHaveLength(20_000);
    expect(resources.every((r) => r.region === "eu-1")).toBe(true);
    expect(new Set(resources.map((r) => r.providerId)).size).toBe(20_000);
    for (const zone of zones) {
      expect(resources.filter((r) => r.availabilityZone === zone)).toHaveLength(4_500);
    }
    expect(resources.filter((r) => r.availabilityZone === "none")).toHaveLength(2_000);
    expect(GENERIC_SIMULATION.operationChanges).toEqual([]);
  });
});
