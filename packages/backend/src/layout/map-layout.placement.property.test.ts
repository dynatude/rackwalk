// Feature: hall-model, Property 9: Layout placement validity.
// For all Inventories, Layout_Definitions, Previous_Layouts, layout options, and enabled
// Extension_Declarations, every Equipment item in the produced Layout occupies as many consecutive
// Rack_Slots of exactly one Rack as its Equipment_Kind's height, numbered within 1..N for that
// Rack's in-effect slot count, in a Rack whose Rack_Kind lists the Equipment_Kind, with at most one
// Equipment item per Rack_Slot, at most the Rack_Kind's slot count of Equipment per Rack, and at
// most Racks_Per_Row Racks per Row.
//
// **Validates: Requirements 3.3, 3.6, 3.7, 3.8, 3.10, 3.24, 3.25**
//
// The cases come from `arbLayoutInput` (task 6.4) over every kind of registry that
// `arbInventoryRegistry` gives: the Compute_Extension with the fixture Extension, whose
// Fixture_Equipment is 2 Rack_Slots tall, the Compute_Extension alone, generated declaration sets
// with Equipment up to 48 Rack_Slots tall, and no Extension at all. Half of the cases build the
// Previous_Layout from earlier mappings with the real `mapLayout`, with shrunk and grown slot and
// Rack ranges, entities that move to other Availability_Zones, and Hosts that disappear; the other
// half hand-build it. Two cases in three carry a Layout_Definition of one Data_Hall with valid
// entries, entries that the mapper skips (missing entity, out-of-zone, wrong Rack_Kind, past the
// last Rack_Slot, overlapping), and, at times, option values in and out of their allowed ranges.
//
// The oracle reads the in-effect values from the input, not from the Layout:
// - The options in effect in a Data_Hall are the mapping's options, except in the Data_Hall that
//   the Layout_Definition names, where `optionsWithDefinition` of the arbitraries puts each value
//   that the Layout_Definition sets in its allowed range in place of the mapping's (Req 3.22). The
//   arbitraries never set a number of Rack_Slots below the height of an Equipment_Kind that the
//   Rack_Kind holds, so the rule of options.ts that drops such a value never applies here.
// - N for a Rack is Host_Slots_Per_Rack for a Host_Rack, VM_Slots_Per_Rack for a VM_Rack, and the
//   `rackKindSlots` value of every other Rack_Kind, under those options. The Rack's own `slotCount`
//   must equal N.
// - The Equipment_Kind of an entity, its height, and the Rack_Kinds that list it come from the
//   registry.
//
// Req 3.10 is checked both ways: no entity has two placements, and every entity of the Inventory
// with Equipment has one, unless no Rack_Kind can hold its Equipment, which is the case only for a
// Host_Server while `hostsAbsent` leaves out every Host_Rack (Req 3.35). The arbitraries keep each
// number of Rack_Slots at least as large as the tallest Equipment of the Rack_Kind, as the startup
// check of Req 9.8 does for the Backend_Configuration, so every other Equipment item fits.
//
// The test collects every violation of a case, each naming its criterion and the place, so that a
// counterexample reports all of them at once.
import {
  COMPUTE_KINDS,
  type DataHall,
  type Entity,
  type EntityKey,
  type KindName,
  type Layout,
  type LayoutOptions,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventoryRegistry } from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  type LayoutInputCase,
  optionsWithDefinition,
  soleLayoutDefinition,
} from "../../test/support/arb/layout.js";
import type { ExtensionRegistry, ResolvedEquipmentKind } from "../extensions/registry.js";
import { mapLayout } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// The oracle's in-effect values, from the input
// ---------------------------------------------------------------------------------------------

/**
 * The options in effect in a Data_Hall: with the Layout_Definition's values in the Data_Hall that
 * it names (Req 3.22), else the options of the mapping.
 */
function optionsInEffect(
  c: LayoutInputCase,
  hall: Pick<DataHall, "connectionId" | "regionName">,
): LayoutOptions {
  const definition = soleLayoutDefinition(c.input);
  return definition !== null &&
    definition.connectionId === hall.connectionId &&
    definition.regionName === hall.regionName
    ? optionsWithDefinition(c.input.options, definition)
    : c.input.options;
}

/** N for a Rack of the Rack_Kind under the options, or undefined for a Rack_Kind they lack. */
function slotCountOf(options: LayoutOptions, rackKind: KindName): number | undefined {
  if (rackKind === COMPUTE_KINDS.hostRack) {
    return options.hostSlotsPerRack;
  }
  if (rackKind === COMPUTE_KINDS.vmRack) {
    return options.vmSlotsPerRack;
  }
  return Object.hasOwn(options.rackKindSlots, rackKind)
    ? options.rackKindSlots[rackKind]
    : undefined;
}

/** The Equipment_Kind that represents the entity, or undefined for an entity without Equipment. */
function equipmentKindOf(
  registry: ExtensionRegistry,
  entity: Pick<Entity, "kind">,
): ResolvedEquipmentKind | undefined {
  const entityKind = registry.kind(entity.kind);
  if (entityKind?.category !== "entity" || entityKind.equipmentKind === undefined) {
    return undefined;
  }
  const equipmentKind = registry.kind(entityKind.equipmentKind);
  return equipmentKind?.category === "equipment" ? equipmentKind : undefined;
}

/** The Equipment_Kinds that a Rack_Kind of the enabled declarations lists, or undefined. */
function listedEquipmentKinds(
  registry: ExtensionRegistry,
  rackKind: KindName,
): readonly KindName[] | undefined {
  const kind = registry.kind(rackKind);
  return kind?.category === "rack" ? kind.decl.equipmentKinds : undefined;
}

/**
 * Whether a Rack of the mapping can hold the Equipment: a Rack_Kind of the enabled declarations
 * lists it, other than Host_Rack while `hostsAbsent` leaves out every Host_Rack (Req 3.35).
 */
function hasRackKindFor(
  registry: ExtensionRegistry,
  equipmentKind: ResolvedEquipmentKind,
  hostsAbsent: boolean,
): boolean {
  return equipmentKind.decl.rackKinds.some(
    (name) =>
      !(hostsAbsent && name === COMPUTE_KINDS.hostRack) &&
      listedEquipmentKinds(registry, name)?.includes(equipmentKind.name) === true,
  );
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/** Every violation of Property 9 in the Layout mapped from the case's input. */
function placementViolations(c: LayoutInputCase, layout: Layout): string[] {
  const { registry } = c;
  const violations: string[] = [];
  const entities = new Map<EntityKey, Entity>();
  for (const entity of c.input.inventory.entities) {
    if (!entities.has(entity.key)) {
      entities.set(entity.key, entity);
    }
  }
  /** The Rack that holds each placed entity's Equipment. */
  const placedIn = new Map<EntityKey, string>();

  for (const hall of layout.dataHalls) {
    const options = optionsInEffect(c, hall);
    for (const row of hall.rows) {
      const rowName = `${hall.id} Row ${row.position}`;
      if (row.racks.length > options.racksPerRow) {
        violations.push(
          `Req 3.8: ${rowName} holds ${row.racks.length} Racks, Racks_Per_Row is ${options.racksPerRow}`,
        );
      }
      for (const rack of row.racks) {
        const rackName = `${rowName} Rack ${rack.position} (${rack.rackKind})`;
        const listed = listedEquipmentKinds(registry, rack.rackKind);
        const slotCount = slotCountOf(options, rack.rackKind);
        if (listed === undefined || slotCount === undefined) {
          violations.push(`Req 3.3: ${rackName} has no Rack_Kind of the enabled declarations`);
          continue;
        }
        if (rack.slotCount !== slotCount) {
          violations.push(
            `Req 3.25: ${rackName} gives ${rack.slotCount} Rack_Slots, ${slotCount} are in effect`,
          );
        }
        if (rack.placements.length > slotCount) {
          violations.push(
            `Req 3.6, 3.7: ${rackName} holds ${rack.placements.length} Equipment items in ${slotCount} Rack_Slots`,
          );
        }
        const holders = new Map<number, EntityKey>();
        for (const placement of rack.placements) {
          const { entityKey, firstSlot, slotSpan } = placement;
          const item = `${entityKey} in ${rackName}`;
          const earlier = placedIn.get(entityKey);
          if (earlier !== undefined) {
            violations.push(`Req 3.10: ${entityKey} is placed in ${earlier} and in ${rackName}`);
          } else {
            placedIn.set(entityKey, rackName);
          }
          const entity = entities.get(entityKey);
          const equipmentKind =
            entity === undefined ? undefined : equipmentKindOf(registry, entity);
          if (equipmentKind === undefined) {
            violations.push(`Req 3.10: ${item} names no entity with Equipment of the Inventory`);
            continue;
          }
          if (placement.equipmentKind !== equipmentKind.name) {
            violations.push(
              `Req 3.3: ${item} is placed as ${placement.equipmentKind}, its Equipment_Kind is ${equipmentKind.name}`,
            );
          }
          if (!listed.includes(equipmentKind.name)) {
            violations.push(
              `Req 3.3: ${item}: ${rack.rackKind} does not list ${equipmentKind.name}`,
            );
          }
          const { height } = equipmentKind.decl;
          if (slotSpan !== height) {
            violations.push(
              `Req 3.24: ${item} spans ${slotSpan} Rack_Slots, ${equipmentKind.name} has height ${height}`,
            );
          }
          const lastSlot = firstSlot + height - 1;
          if (!Number.isInteger(firstSlot) || firstSlot < 1 || lastSlot > slotCount) {
            violations.push(
              `Req 3.25: ${item} occupies Rack_Slots ${firstSlot} to ${lastSlot}, N is ${slotCount}`,
            );
            continue;
          }
          for (let slot = firstSlot; slot <= lastSlot; slot += 1) {
            const holder = holders.get(slot);
            if (holder !== undefined) {
              violations.push(
                `Req 3.10: Rack_Slot ${slot} of ${rackName} holds ${holder} and ${entityKey}`,
              );
            }
            holders.set(slot, entityKey);
          }
        }
      }
    }
  }

  for (const entity of entities.values()) {
    const equipmentKind = equipmentKindOf(registry, entity);
    if (
      equipmentKind !== undefined &&
      hasRackKindFor(registry, equipmentKind, c.input.hostsAbsent) &&
      !placedIn.has(entity.key)
    ) {
      violations.push(`Req 3.10: ${entity.key} (${equipmentKind.name}) has no placement`);
    }
  }
  return violations;
}

/** The cases: a registry of any kind, with a Previous_Layout from `mapLayout` or hand-built. */
const arbCase: fc.Arbitrary<LayoutInputCase> = arbInventoryRegistry.chain((registry) =>
  fc.oneof(arbLayoutInput({ registry, mapper: mapLayout }), arbLayoutInput({ registry })),
);

describe("Feature: hall-model, Property 9: Layout placement validity", () => {
  it("places every Equipment item once, in as many consecutive in-range Rack_Slots of a listing Rack_Kind as its height, within the Rack and Row limits", () => {
    fc.assert(
      fc.property(arbCase, (c) => {
        const { layout } = mapLayout(c.input);
        expect(placementViolations(c, layout)).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });
});
