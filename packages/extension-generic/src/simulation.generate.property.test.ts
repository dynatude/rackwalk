// Feature: generic-resources, Property 4: The simulation generates the configured resources.
// For all counts within their ranges and all `compute` inputs of Regions and Availability_Zones,
// the generator produces, in each Data_Hall, exactly `resourcesPerAvailabilityZone` resources for
// each Availability_Zone and exactly `resourcesPerDataHallWithoutZone` resources with no single
// Availability_Zone, counting its fallback resources and its Storage_Resource entities together, in
// the order of design choice 13; resource `i` of a Data_Hall has the provider type
// `PROVIDER_TYPES[i mod 5]`; resource `i` reports no status exactly where
// `floor((i + 1) × p / 100) > floor(i × p / 100)` for `p = percentWithoutStatus`, so exactly
// `floor(n × p / 100)` of the Data_Hall's `n` resources report none, and every other resource
// reports `status: ok`; and the generator draws no number from its random source.
//
// **Validates: Requirements 6.2, 6.3, 6.4, 6.6**
//
// The counts are kept small (up to 60 per zone and per Data_Hall without a zone) so that inputs of
// several Regions and zones stay fast; the rules do not depend on the size, and 0 per zone, 0
// without a zone, and 0 and 100 percent are generated often. The `compute` inputs hold several
// Regions, Regions without zones, and zones of different Regions interleaved in their order. The
// random source throws on any draw, so a passing run shows the generator draws nothing.
//
// The generator splits its resources (design choice 25): resources of a Storage_Type come back as
// Storage_Resource entities, ordered by provider identifier, and the rest as fallback resources. The
// test joins both lists and puts them back in the order of design choice 13 by the index in the
// provider identifier `sim:generic:<region>:<i>` (design choice 13, "Values").
import {
  type AvailabilityZone,
  type ComputeItems,
  isStorageType,
  type RawHealthSignal,
  type Region,
  STATUS_SIGNAL,
  STORAGE_TYPES,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { noDrawRandom } from "../test/support/no-draw-random.js";
import { GENERIC_COUNTS, GENERIC_FIELDS, GENERIC_KINDS } from "./declaration.js";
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

/** One generated resource, from either list, with the values the property checks. */
interface Generated {
  providerId: string;
  region: string;
  availabilityZone: string | undefined;
  providerType: unknown;
  healthSignals: readonly RawHealthSignal[];
  storage: boolean;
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

          // The fallback resources and the Storage_Resource entities together.
          const generated: Generated[] = [
            ...(items.fallbackResources ?? []).map((r) => ({
              providerId: r.providerId,
              region: r.region,
              availabilityZone: r.availabilityZone,
              providerType: r.providerType,
              healthSignals: r.healthSignals,
              storage: false,
            })),
            ...(items.entities ?? []).map((e) => {
              expect(e.kind).toBe(GENERIC_KINDS.storageResource);
              return {
                providerId: e.providerId,
                region: e.region,
                availabilityZone: e.availabilityZone,
                providerType: e.fields[GENERIC_FIELDS.providerType],
                healthSignals: e.healthSignals,
                storage: true,
              };
            }),
          ];
          const byId = new Map(generated.map((g) => [g.providerId, g]));
          // No identifier appears twice across the two lists.
          expect(byId.size).toBe(generated.length);

          const expected = expectedOrder(compute, perZone, withoutZone);
          expect(generated.length).toBe(expected.length);

          const withoutStatusPerHall = new Map<string, number>();
          const sizePerHall = new Map<string, number>();
          for (const { region, availabilityZone, i } of expected) {
            const resource = byId.get(`sim:generic:${region}:${i}`);
            expect(resource).toBeDefined();
            if (resource === undefined) continue;
            sizePerHall.set(region, (sizePerHall.get(region) ?? 0) + 1);

            // Exactly the configured resources, in the order of design choice 13.
            expect(resource.region).toBe(region);
            expect(resource.availabilityZone).toBe(availabilityZone);

            const providerType = PROVIDER_TYPES[i % 5] as string;
            expect(resource.providerType).toBe(providerType);
            // The split puts each resource in the list of its type.
            expect(resource.storage).toBe(isStorageType(providerType, STORAGE_TYPES));

            const shouldLackStatus =
              Math.floor(((i + 1) * percent) / 100) > Math.floor((i * percent) / 100);
            if (shouldLackStatus) {
              expect(resource.healthSignals).toEqual([]);
              withoutStatusPerHall.set(region, (withoutStatusPerHall.get(region) ?? 0) + 1);
            } else {
              expect(resource.healthSignals).toEqual([{ name: STATUS_SIGNAL, value: "ok" }]);
            }
          }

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
