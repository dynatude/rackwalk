// Feature: network-topology, Property 7: Hidden Hosts leave only interfaces and networks.
// For all simulation counts within their ranges with the hide-Hosts setting enabled, the generated
// data holds, of the Network_Extension's kinds, only Virtual_Interfaces, Networks, and the
// memberships of Virtual_Interfaces in Networks, and no Switch, Network_Port, or Network_Cable.
//
// **Validates: Requirements 11.15**
//
// Every count is drawn from its full declared range, including the Switch and Network_Port counts
// that hide-Hosts must make ineffective. The `compute` inputs hold no Host, as the
// Simulated_Adapter's `compute` items leave hidden Hosts out (hall-model Req 1.14): several
// Regions, Regions without zones, and VMs in configured zones, in zones only the VM names, or with
// no zone, some carrying IP addresses in their fields. Beyond the kinds, the test checks that the
// memberships are those of Virtual_Interfaces in generated Networks only, that every Virtual_Interface
// is still generated, and that every generated Network has a Virtual_Interface member.
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  type ComputeEntity,
  type ComputeItems,
  type Region,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stubRandom } from "../test/support/stub-random.js";
import { NETWORK_COUNTS, NETWORK_DECLARATION, NETWORK_KINDS } from "./declaration.js";
import { NETWORK_SIMULATION } from "./simulation.js";

/** One value from each declared count's range, its bounds generated often. */
const arbCounts: fc.Arbitrary<Record<string, number>> = fc.record(
  Object.fromEntries(
    (NETWORK_DECLARATION.simulation?.counts ?? []).map(({ name, min, max }) => [
      name,
      fc.oneof(fc.constant(min), fc.constant(max), fc.integer({ min, max })),
    ]),
  ),
);

interface VmPlan {
  readonly region: number;
  /** A configured zone of the Region by index, a zone only the VM names, or no zone. */
  readonly zone: number | "unlisted" | "none";
  readonly ipCount: number;
}

const arbCompute: fc.Arbitrary<ComputeItems> = fc
  .uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/), { minLength: 1, maxLength: 3 })
  .chain((regionNames) =>
    fc
      .tuple(
        fc.array(fc.integer({ min: 0, max: regionNames.length - 1 }), { maxLength: 6 }),
        fc.array(
          fc.record({
            region: fc.integer({ min: 0, max: regionNames.length - 1 }),
            zone: fc.oneof(
              fc.integer({ min: 0, max: 5 }),
              fc.constant<"unlisted">("unlisted"),
              fc.constant<"none">("none"),
            ),
            ipCount: fc.integer({ min: 0, max: 3 }),
          }),
          { maxLength: 30 },
        ),
      )
      .map(([zoneRegions, vmPlans]) => {
        const regions: Region[] = regionNames.map((name) => ({ name }));
        const availabilityZones: AvailabilityZone[] = zoneRegions.map((region, k) => ({
          name: `${regionNames[region]}-z${k}`,
          region: regionNames[region] ?? "",
        }));
        const entities: ComputeEntity[] = vmPlans.map((plan: VmPlan, index) => {
          const region = regionNames[plan.region] ?? "";
          const zonesOfRegion = availabilityZones.filter((zone) => zone.region === region);
          const zone =
            plan.zone === "none"
              ? "none"
              : plan.zone === "unlisted" || zonesOfRegion.length === 0
                ? `${region}-only-vm`
                : (zonesOfRegion[plan.zone % zonesOfRegion.length]?.name ?? "none");
          const vm = {
            providerId: `vm:${index}`,
            kind: COMPUTE_KINDS.vm,
            name: `vm-${index}`,
            region,
            availabilityZone: zone,
            fields: {
              ipAddresses: Array.from(
                { length: plan.ipCount },
                (_, a) => `10.${index >> 8}.${index & 0xff}.${a + 1}`,
              ),
            },
          };
          return vm;
        });
        return { regions, availabilityZones, entities };
      }),
  );

describe("Property 7: Hidden Hosts leave only interfaces and networks", () => {
  it("generates only Virtual_Interfaces, Networks, and their memberships with hide-Hosts on", () => {
    fc.assert(
      fc.property(arbCompute, arbCounts, fc.integer(), (compute, counts, seed) => {
        const items = NETWORK_SIMULATION.generate({
          compute,
          counts,
          random: stubRandom(seed),
          hideHosts: true,
        });
        const entities = items.entities ?? [];
        const components = items.components ?? [];

        // Of the Network_Extension's kinds, only Networks and Virtual_Interfaces; no Network_Cable.
        expect(entities.every((entity) => entity.kind === NETWORK_KINDS.network)).toBe(true);
        expect(
          components.every((component) => component.kind === NETWORK_KINDS.virtualInterface),
        ).toBe(true);
        expect(items.links ?? []).toEqual([]);
        expect(items.computeRelationships ?? []).toEqual([]);
        expect(items.fallbackResources ?? []).toEqual([]);

        // The only memberships are those of Virtual_Interfaces in generated Networks.
        const networkIds = new Set(entities.map((entity) => entity.providerId));
        for (const entity of entities) {
          expect(entity.groupEntities ?? []).toEqual([]);
          expect(entity.pairAssociations ?? {}).toEqual({});
        }
        const members = new Set<string>();
        for (const component of components) {
          expect(component.pairAssociations ?? {}).toEqual({});
          for (const network of component.groupEntities ?? []) {
            expect(networkIds.has(network)).toBe(true);
            members.add(network);
          }
        }

        // Hiding Hosts keeps every Virtual_Interface and every Network that has a member.
        const perVm = counts[NETWORK_COUNTS.virtualInterfacesPerVm] ?? 0;
        expect(components).toHaveLength(compute.entities.length * perVm);
        expect([...networkIds].every((network) => members.has(network))).toBe(true);
      }),
    );
  });
});
