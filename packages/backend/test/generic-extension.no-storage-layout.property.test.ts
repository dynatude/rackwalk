// Feature: generic-resources, Property 15: Without Storage_Resources the Layout is the Layout of
// today.
// For all Inventories that hold no Storage_Resource, and all Layout_Definitions and Previous_Layouts
// that hold no Storage_Rack and no Storage_Equipment, `mapLayout` with the Generic_Extension's
// declaration equals `mapLayout` with a variant of that declaration that declares no
// Storage_Resource, no Storage_Equipment, and no Storage_Rack.
//
// **Validates: Requirements 11.10**
//
// The cases come from `arbLayoutInput` over the registry of the Compute_Extension with the variant
// without storage (`test/support/generic-without-storage.ts`), so the Inventory, the
// Layout_Definition, and the Previous_Layout (from earlier mappings or hand-built) hold only kinds
// of that variant. Each case is mapped twice: once with the variant's declarations and options, and
// once with the compiled declarations (`STORAGE_REGISTRY`), whose options also carry a generated
// number of Rack_Slots for the Storage_Rack, as `resolveLayoutOptions` gives one for every declared
// Rack_Kind. Both mappings must give the same result: the same Layout and the same skipped entries.
import { RACK_SLOT_COUNT_RANGE } from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapLayout } from "../src/layout/map-layout.js";
import { arbLayoutInput, minimumSlotCount, placementsIn } from "./support/arb/layout.js";
import { STORAGE_REGISTRY } from "./support/arb/storage.js";
import { GENERIC_WITHOUT_STORAGE_REGISTRY } from "./support/generic-without-storage.js";

const STORAGE_KINDS: ReadonlySet<string> = new Set([
  GENERIC_KINDS.storageResource,
  GENERIC_KINDS.storageEquipment,
  GENERIC_KINDS.storageRack,
]);

const arbCase = fc.record({
  layoutCase: fc
    .boolean()
    .chain((fromMapper) =>
      arbLayoutInput(
        fromMapper
          ? { registry: GENERIC_WITHOUT_STORAGE_REGISTRY, mapper: mapLayout }
          : { registry: GENERIC_WITHOUT_STORAGE_REGISTRY },
      ),
    ),
  storageSlots: fc.integer({
    min: minimumSlotCount(STORAGE_REGISTRY, GENERIC_KINDS.storageRack),
    max: RACK_SLOT_COUNT_RANGE.max,
  }),
});

/** Each case maps one Layout twice; slower under `npm test`. */
const TEST_TIMEOUT_MS = 180_000;

describe("Feature: generic-resources, Property 15: Without Storage_Resources the Layout is the Layout of today", () => {
  it(
    "maps an input without storage items alike with and without the Storage_Resource kinds declared",
    () => {
      expect(STORAGE_REGISTRY.kind(GENERIC_KINDS.storageRack)).toBeDefined();
      expect(GENERIC_WITHOUT_STORAGE_REGISTRY.kind(GENERIC_KINDS.storageRack)).toBeUndefined();
      let genericPlacements = 0;
      fc.assert(
        fc.property(arbCase, ({ layoutCase, storageSlots }) => {
          const { input } = layoutCase;
          // The input holds no storage item.
          expect(input.inventory.entities.some(({ kind }) => STORAGE_KINDS.has(kind))).toBe(false);
          const previous = placementsIn(input.previousLayout);
          expect(previous.some(({ rack }) => STORAGE_KINDS.has(rack.rackKind))).toBe(false);

          const without = mapLayout({
            ...input,
            declarations: GENERIC_WITHOUT_STORAGE_REGISTRY.declarations,
          });
          const withStorage = mapLayout({
            ...input,
            declarations: STORAGE_REGISTRY.declarations,
            options: {
              ...input.options,
              rackKindSlots: {
                ...input.options.rackKindSlots,
                [GENERIC_KINDS.storageRack]: storageSlots,
              },
            },
          });
          expect(withStorage).toStrictEqual(without);

          genericPlacements += placementsIn(without.layout).filter(
            ({ placement }) => placement.equipmentKind === GENERIC_KINDS.equipment,
          ).length;
        }),
        { numRuns: 100 },
      );
      // The cases reach Generic_Equipment.
      expect(genericPlacements).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
