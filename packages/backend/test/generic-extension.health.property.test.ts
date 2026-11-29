// Feature: generic-resources, Property 1: Generic_Resource health is total over the status.
// For all Generic_Resources and all values of the `status` Health_Signal (`ok`, `warning`, `fault`,
// any other value, or none), with no configured Health_Rule for the Generic_Resource kind, the
// Health_Aggregator assigns the Generic_Resource exactly one Health_State: Critical for `fault`,
// Degraded for `warning`, Healthy for `ok`, and Unknown where the Generic_Resource reports no
// `status` or a value that no default rule matches.
//
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.6**
import {
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EquipmentPlacement,
  type HealthState,
  type Inventory,
  type Layout,
  type ProviderId,
  type RackId,
  type RowId,
  SEVERITY_ORDER,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { GENERIC_FIELDS, GENERIC_KINDS, genericExtension } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { entityKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { buildExtensionRegistry } from "../src/extensions/registry.js";
import { computeHealth } from "../src/health/compute-health.js";

const conn = "conn-generic-health" as ConnectionId;
const REGION = "region-1";
const ZONE = "az-1";
const NOW = 1_800_000_000_000;
const REFRESH_MS = 30_000;
const DEFAULT_STATUSES = ["ok", "warning", "fault"] as const;

const registry = buildExtensionRegistry({}, [computeExtension, genericExtension]);
if (!registry.ok) {
  throw new Error(registry.faults.map((fault) => fault.message).join("\n"));
}
const declarations = registry.registry.declarations;

/** The `status` of one generated Generic_Resource: a default value, another value, or none. */
type GenericStatusCase =
  | { readonly kind: "default"; readonly value: (typeof DEFAULT_STATUSES)[number] }
  | { readonly kind: "other"; readonly value: string }
  | { readonly kind: "none" };

const genericStatusCaseArb: fc.Arbitrary<GenericStatusCase> = fc.oneof(
  fc.constantFrom(...DEFAULT_STATUSES).map((value) => ({ kind: "default" as const, value })),
  fc
    .string({ maxLength: 12 })
    .filter((value) => !(DEFAULT_STATUSES as readonly string[]).includes(value))
    .map((value) => ({ kind: "other" as const, value })),
  fc.constant({ kind: "none" as const }),
);

const genericResourceCaseArb = fc.record({
  status: genericStatusCaseArb,
  zone: fc.constantFrom(ZONE, "none"),
});

function expectedState(status: GenericStatusCase): HealthState {
  if (status.kind !== "default") {
    return "Unknown";
  }
  return status.value === "fault"
    ? "Critical"
    : status.value === "warning"
      ? "Degraded"
      : "Healthy";
}

function resourceOf(index: number, zone: string, status: GenericStatusCase): Entity {
  const id = `generic-${index}`;
  return {
    key: entityKey(conn, id),
    providerId: id as ProviderId,
    kind: GENERIC_KINDS.resource,
    name: id,
    region: REGION,
    availabilityZone: zone,
    healthSignals:
      status.kind === "none" ? [] : [{ name: STATUS_SIGNAL, value: status.value, reportedAt: NOW }],
    fields: { [GENERIC_FIELDS.providerType]: "AWS::EC2::Volume" },
  };
}

function layoutOf(resources: readonly Entity[]): Layout {
  const placements: EquipmentPlacement[] = resources.map((resource, index) => ({
    entityKey: resource.key,
    equipmentKind: GENERIC_KINDS.equipment,
    firstSlot: index + 1,
    slotSpan: 1,
  }));
  return {
    dataHalls: [
      {
        id: `${conn}:${REGION}` as DataHallId,
        connectionId: conn,
        regionName: REGION,
        rows: [
          {
            id: "row-1" as RowId,
            position: 1,
            availabilityZone: ZONE,
            racks: [
              {
                id: "generic-rack-1" as RackId,
                position: 1,
                rackKind: GENERIC_KINDS.rack,
                slotCount: 40,
                placements,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("Property 1: Generic_Resource health is total over the status", () => {
  it("assigns Critical, Degraded, Healthy, or Unknown by the status, exactly once each", () => {
    fc.assert(
      fc.property(fc.array(genericResourceCaseArb, { minLength: 1, maxLength: 40 }), (cases) => {
        const resources = cases.map((item, index) => resourceOf(index, item.zone, item.status));
        const inventory: Inventory = {
          connectionId: conn,
          regions: [{ name: REGION }],
          availabilityZones: [{ name: ZONE, region: REGION }],
          entities: resources,
          components: [],
          links: [],
        };
        const result = computeHealth({
          inventory,
          layout: layoutOf(resources),
          configuredRules: [],
          declarations,
          now: NOW,
          refreshIntervalMs: REFRESH_MS,
        });

        expect(result.items.size).toBe(resources.length);
        cases.forEach((item, index) => {
          const resource = resources[index] as Entity;
          const entry = result.items.get(resource.key);
          expect(entry).toBeDefined();
          expect(SEVERITY_ORDER).toContain(entry?.state);
          expect(entry?.state).toBe(expectedState(item.status));
          // The Generic_Equipment item shows the Generic_Resource's Health_State.
          expect(result.equipment.get(resource.key)?.state).toBe(expectedState(item.status));
        });
      }),
      { numRuns: 200 },
    );
  });
});
