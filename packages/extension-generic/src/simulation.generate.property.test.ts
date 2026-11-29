// Feature: generic-resources, Property 4: The simulation generates the configured resources.
// For all counts within their ranges and all `compute` inputs of Regions and Availability_Zones,
// the generator produces, in each Data_Hall, exactly `resourcesPerAvailabilityZone`
// Generic_Resources for each Availability_Zone and exactly `resourcesPerDataHallWithoutZone`
// Generic_Resources with no single Availability_Zone, in the order of design choice 13; resource `i`
// of a Data_Hall has the provider type `PROVIDER_TYPES[i mod 5]`; resource `i` reports no status
// exactly where `floor((i + 1) × p / 100) > floor(i × p / 100)` for `p = percentWithoutStatus`, so
// exactly `floor(n × p / 100)` of the Data_Hall's `n` resources report none, and every other
// resource reports `status: ok`; and the generator draws no number from its random source.
//
// **Validates: Requirements 6.2, 6.3, 6.4, 6.6**
//
// The counts are kept small (up to 60 per zone and per Data_Hall without a zone) so that inputs of
// several Regions and zones stay fast; the rules do not depend on the size, and 0 per zone, 0
// without a zone, and 0 and 100 percent are generated often. The `compute` inputs hold several
// Regions, Regions without zones, and zones of different Regions interleaved in their order. The
// random source throws on any draw, so a passing run shows the generator draws nothing.
import {
  type AvailabilityZone,
  type ComputeItems,
  type RawFallbackResource,
  type Region,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { noDrawRandom } from "../test/support/no-draw-random.js";
import { GENERIC_COUNTS } from "./declaration.js";
import { GENERIC_SIMULATION, PROVIDER_TYPES } from "./simulation.js";

const arbCount = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 60 }));
const arbPercent = fc.oneof(fc.constant(0), fc.constant(100), fc.integer({ min: 0, max: 100 }));

const arbCompute: fc.Arbitrary<ComputeItems> = fc
  .uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/), { minLength: 0, maxLength: 4 })
  .chain((regionNames) => {
    const regions: Region[] = regionNames.map((name) => ({ name }));
    const arbZoneRegions =
      regionNames.length === 0
        ? fc.constant<string[]>([])
        : fc.array(fc.constantFrom(...regionNames), { maxLength: 8 });
    return arbZoneRegions.map((zoneRegions) => {
      // Zone names are unique; the order interleaves the zones of different Regions.
      const availabilityZones: AvailabilityZone[] = zoneRegions.map((region, k) => ({
        name: `${region}-z${k}`,
        region,
      }));
      return { regions, availabilityZones, entities: [] };
    });
  });

interface Expected {
  region: string;
  availabilityZone: string;
  i: number;
}

/** The order of design choice 13: Regions in order, their zones in order, then the resources without a zone. */
function expectedOrder(compute: ComputeItems, perZone: number, withoutZone: number): Expected[] {
  const expected: Expected[] = [];
  for (const { name: region } of compute.regions) {
    let i = 0;
    for (const zone of compute.availabilityZones.filter((z) => z.region === region)) {
      for (let n = 0; n < perZone; n += 1) {
        expected.push({ region, availabilityZone: zone.name, i });
        i += 1;
      }
    }
    for (let n = 0; n < withoutZone; n += 1) {
      expected.push({ region, availabilityZone: "none", i });
      i += 1;
    }
  }
  return expected;
}

function reportsNoStatus(resource: RawFallbackResource): boolean {
  return resource.healthSignals.length === 0;
}

describe("Property 4: The simulation generates the configured resources", () => {
  it("generates the configured resources in order, with the provider types and statuses of design choice 13, drawing nothing", () => {
    fc.assert(
      fc.property(
        arbCompute,
        arbCount,
        arbCount,
        arbPercent,
        (compute, perZone, withoutZone, percent) => {
          const items = GENERIC_SIMULATION.generate({
            compute,
            counts: {
              [GENERIC_COUNTS.resourcesPerAvailabilityZone]: perZone,
              [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: withoutZone,
              [GENERIC_COUNTS.percentWithoutStatus]: percent,
            },
            random: noDrawRandom,
          });
          const resources = items.fallbackResources ?? [];
          const expected = expectedOrder(compute, perZone, withoutZone);

          // Exactly the configured resources, in the order of design choice 13.
          expect(
            resources.map((r) => ({ region: r.region, availabilityZone: r.availabilityZone })),
          ).toEqual(expected.map(({ region, availabilityZone }) => ({ region, availabilityZone })));

          const withoutStatusPerHall = new Map<string, number>();
          const sizePerHall = new Map<string, number>();
          resources.forEach((resource, position) => {
            const { region, i } = expected[position] as Expected;
            sizePerHall.set(region, (sizePerHall.get(region) ?? 0) + 1);

            expect(resource.providerType).toBe(PROVIDER_TYPES[i % 5]);

            const shouldLackStatus =
              Math.floor(((i + 1) * percent) / 100) > Math.floor((i * percent) / 100);
            if (shouldLackStatus) {
              expect(reportsNoStatus(resource)).toBe(true);
              withoutStatusPerHall.set(region, (withoutStatusPerHall.get(region) ?? 0) + 1);
            } else {
              expect(resource.healthSignals).toEqual([{ name: STATUS_SIGNAL, value: "ok" }]);
            }
          });

          // Per Data_Hall: n = zones × perZone + withoutZone, and floor(n × p / 100) report no status.
          for (const { name: region } of compute.regions) {
            const zones = compute.availabilityZones.filter((z) => z.region === region).length;
            const n = zones * perZone + withoutZone;
            expect(sizePerHall.get(region) ?? 0).toBe(n);
            expect(withoutStatusPerHall.get(region) ?? 0).toBe(Math.floor((n * percent) / 100));
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
