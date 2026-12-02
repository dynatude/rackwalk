// Feature: generic-resources, Property 14: Storage Equipment stands only in Storage_Racks.
// For all Inventories, Layout_Definitions, and Previous_Layouts, including Previous_Layouts that
// hold as Generic_Equipment in Generic_Racks the Equipment of entities that the Inventory holds as
// Storage_Resources, the Equipment of every Storage_Resource stands in a Storage_Rack, and every
// Equipment item in a Storage_Rack is the Storage_Equipment of a Storage_Resource.
//
// **Validates: Requirements 11.1, 11.2, 11.9**
//
// The cases come from two sources under the Compute and Generic modules (`STORAGE_REGISTRY`):
// `arbLayoutInput` with Previous_Layouts from earlier mappings and generated Layout_Definitions,
// and `arbFormerGenericLayoutInput`, whose Previous_Layout holds a generated subset of the
// Storage_Resources as Generic_Equipment in Generic_Racks. The Layout comes from the real
// `mapLayout`.
import type { EntityKey, Inventory, Layout } from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutInput, type LayoutMapperInput, placementsIn } from "./support/arb/layout.js";
import { arbFormerGenericLayoutInput, STORAGE_REGISTRY } from "./support/arb/storage.js";

interface Seen {
  storageResources: number;
  formerGeneric: number;
}

/** Checks Property 14 on one mapping and counts what the case covered. */
function checkStorageRacks(input: LayoutMapperInput, seen: Seen): Layout {
  const { layout } = mapLayout(input);
  const inventory: Inventory = input.inventory;
  const kindOf = new Map<EntityKey, string>(inventory.entities.map((e) => [e.key, e.kind]));
  const placed = placementsIn(layout);
  const rackKindOf = new Map<EntityKey, string>();
  for (const { rack, placement } of placed) {
    rackKindOf.set(placement.entityKey, rack.rackKind);
    if (rack.rackKind === GENERIC_KINDS.storageRack) {
      expect(placement.equipmentKind).toBe(GENERIC_KINDS.storageEquipment);
      expect(kindOf.get(placement.entityKey)).toBe(GENERIC_KINDS.storageResource);
    }
    if (placement.equipmentKind === GENERIC_KINDS.storageEquipment) {
      expect(rack.rackKind).toBe(GENERIC_KINDS.storageRack);
    }
  }
  for (const entity of inventory.entities) {
    if (entity.kind !== GENERIC_KINDS.storageResource) {
      continue;
    }
    seen.storageResources += 1;
    expect(rackKindOf.get(entity.key)).toBe(GENERIC_KINDS.storageRack);
  }
  return layout;
}

describe("Property 14: Storage Equipment stands only in Storage_Racks", () => {
  it("places Storage_Resources only in Storage_Racks over generated inputs", () => {
    const seen: Seen = { storageResources: 0, formerGeneric: 0 };
    fc.assert(
      fc.property(
        arbLayoutInput({ registry: STORAGE_REGISTRY, mapper: mapLayout }),
        ({ input }) => {
          checkStorageRacks(input, seen);
        },
      ),
      { numRuns: 150 },
    );
    expect(seen.storageResources).toBeGreaterThan(0);
  });

  it("re-places former Generic_Equipment of Storage_Resources in Storage_Racks", () => {
    const seen: Seen = { storageResources: 0, formerGeneric: 0 };
    fc.assert(
      fc.property(arbFormerGenericLayoutInput(), ({ input, formerGeneric }) => {
        const previous = new Map(
          placementsIn(input.previousLayout).map(({ rack, placement }) => [
            placement.entityKey,
            rack.rackKind,
          ]),
        );
        for (const key of formerGeneric) {
          if (previous.get(key) === GENERIC_KINDS.rack) {
            seen.formerGeneric += 1;
          }
        }
        checkStorageRacks(input, seen);
      }),
      { numRuns: 150 },
    );
    expect(seen.storageResources).toBeGreaterThan(0);
    expect(seen.formerGeneric).toBeGreaterThan(0);
  });
});
