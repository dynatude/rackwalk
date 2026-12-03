// Feature: hall-polish, Property 33: Middle_Out_Order fills from the middle and keeps the invariants.
// For all Inventories mapped with an empty Previous_Layout and no Layout_Definition, in each Rack
// whose Equipment items all have height 1 the occupied Rack_Slots form one run of consecutive
// Rack_Slots whose middle lies within one Rack_Slot of the Rack's middle; and for all Inventories,
// Layout_Definitions, and Previous_Layouts that carry the Middle_Out_Order marker of design
// choice 24, being empty or the result of a mapping in the Middle_Out_Order, hall-model
// Requirement 3, criteria 10, 11, 12, 24, and 25 hold with the Middle_Out_Order.
//
// **Validates: Requirements 24.1, 24.2, 24.3, 24.4**
//
// (tasks.md, task 24.4; design.md, design choice 24 and Property 33.)
//
// 1. From the middle (Req 24.3). `arbInventory` gives the Inventories of one to three
//    Cloud_Connections over any registry of `arbInventoryRegistry`; each is mapped alone with an
//    empty Previous_Layout, no Layout_Definition, options of `arbLayoutOptions`, and, where it holds
//    no Host, `hostsAbsent` at times. N of a Rack is the number of Rack_Slots in effect for its
//    Rack_Kind under those options. A Rack that holds Equipment taller than 1 Rack_Slot is not
//    judged. The middle of the run from a to b is (a + b) / 2, and that of the Rack (N + 1) / 2.
// 2. The invariants (Req 24.4). `arbPreviousLayout(mapLayout)` gives the current state with a
//    Previous_Layout from 0 to 2 earlier mappings with the real `mapLayout`, which places in the
//    Middle_Out_Order, so every Previous_Layout is empty or the result of a mapping in the
//    Middle_Out_Order; two cases in three add a Layout_Definition of `arbLayoutDefinition` for one
//    of its Data_Halls. Every Data_Hall of the Previous_Layout carries the Middle_Out_Order marker
//    of task 24.5, given explicitly as `previousMiddleOut`: the test builds the Previous_Layouts
//    only from `mapLayout`, never by hand, so they are those that the marker marks, and no
//    mapping here re-places (`rePlaced` stays empty). The test checks:
//    - Req 3.10: every Equipment item names an entity with Equipment of the Inventory, no entity has
//      two placements, no Rack_Slot holds two Equipment items, and every entity with Equipment has a
//      placement, unless no Rack_Kind of the mapping lists its Equipment_Kind (a Host_Server while
//      `hostsAbsent` leaves out every Host_Rack, Req 3.35).
//    - Req 3.24: each Equipment item spans as many Rack_Slots as its Equipment_Kind's height.
//    - Req 3.25: each Rack gives the number of Rack_Slots in effect, and each Equipment item lies
//      within Rack_Slots 1 to N.
//    - Req 3.11: mapping the same input again, and mapping a structured clone of its data, gives an
//      identical Layout.
//    - Req 3.12: the Equipment of every entity that the Previous_Layout holds in one of its allowed
//      Rows keeps its Data_Hall, Row, Rack, and Rack_Slots, except where the exceptions that the
//      criterion names apply: an applied Layout_Definition entry places the entity or takes one of
//      its Rack_Slots (Req 3.21), the Rack_Slots or the Rack lie past the range in effect
//      (Req 3.23), or the Layout_Definition lists a Rack of another Rack_Kind at the Rack's position
//      (administration Req 3.27). The exception of hall-polish Req 24.5 is the re-placement of an
//      unmarked Previous_Layout, which Property 34 covers. The rules for the Rack_Kinds that the
//      mapping may have, the Region of the Data_Hall, and the Availability_Zone in effect of a Row
//      that the Layout_Definition lists follow the general stability oracle of Property 12
//      (`map-layout.stability.property.test.ts`): the applied entries are those labeled `valid`,
//      and a listed Row that stands in the Layout gives the Row its listed Availability_Zone.
//
// Each check collects every violation of a case, each naming its criterion and the place, so that a
// counterexample reports all of them at once.
import {
  COMPUTE_KINDS,
  type DataHall,
  type Entity,
  type EntityKey,
  type Inventory,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type LayoutOptions,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventory, arbInventoryRegistry } from "../../test/support/arb/inventory.js";
import {
  arbLayoutDefinition,
  arbLayoutOptions,
  arbPreviousLayout,
  emptyLayout,
  type LayoutDefinitionCase,
  type LayoutInputCase,
  type LayoutMapperInput,
  layoutDefinitionsOf,
  placementsIn,
} from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { dataHallAvailabilityZones, equipmentKindOf, isAllowedRow } from "./allowed-rows.js";
import { mapLayout } from "./map-layout.js";
import { slotCountIn } from "./options.js";

const NUM_RUNS = 200;

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

function hasHost(inventory: Inventory): boolean {
  return inventory.entities.some(({ kind }) => kind === COMPUTE_KINDS.host);
}

/** N of a Rack of the Rack_Kind under the options, or undefined for a Rack_Kind of no declaration. */
function slotCountOf(
  registry: ExtensionRegistry,
  options: LayoutOptions,
  rackKind: KindName,
): number | undefined {
  const kind = registry.kind(rackKind);
  if (kind?.category !== "rack") {
    return undefined;
  }
  return slotCountIn(options, rackKind) ?? kind.slotCount;
}

/** Whether a Rack_Kind is one that the mapping may have (Req 3.35). */
function isAvailableRackKind(
  registry: ExtensionRegistry,
  hostsAbsent: boolean,
  rackKind: KindName,
): boolean {
  return (
    registry.kind(rackKind)?.category === "rack" &&
    !(hostsAbsent && rackKind === COMPUTE_KINDS.hostRack)
  );
}

function firstEntities(inventory: Inventory): Map<EntityKey, Entity> {
  const entities = new Map<EntityKey, Entity>();
  for (const entity of inventory.entities) {
    if (!entities.has(entity.key)) {
      entities.set(entity.key, entity);
    }
  }
  return entities;
}

function overlaps(firstA: number, spanA: number, firstB: number, spanB: number): boolean {
  return firstA <= firstB + spanB - 1 && firstB <= firstA + spanA - 1;
}

// ---------------------------------------------------------------------------------------------
// Part 1: from the middle
// ---------------------------------------------------------------------------------------------

interface FreshCase {
  readonly registry: ExtensionRegistry;
  readonly inputs: readonly LayoutMapperInput[];
}

const arbFreshCase: fc.Arbitrary<FreshCase> = arbInventoryRegistry.chain((registry) =>
  fc
    .record({
      inventories: arbInventory({ registry }),
      options: arbLayoutOptions(registry),
      absent: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
    })
    .map(({ inventories, options, absent }) => ({
      registry,
      inputs: inventories.inventories.map(
        (inventory, index): LayoutMapperInput => ({
          inventory,
          layoutDefinitions: [],
          previousLayout: emptyLayout(),
          options,
          declarations: [...registry.declarations],
          hostsAbsent: !hasHost(inventory) && absent[index % absent.length] === true,
        }),
      ),
    })),
);

/** Every violation of part 1 in the Layout; `judged` counts the Racks that it judged. */
function middleViolations(
  registry: ExtensionRegistry,
  input: LayoutMapperInput,
  layout: Layout,
  judged: { count: number },
): string[] {
  const violations: string[] = [];
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      for (const rack of row.racks) {
        const name = `${hall.id} Row ${row.position} Rack ${rack.position} (${rack.rackKind})`;
        if (
          rack.placements.length === 0 ||
          rack.placements.some(({ slotSpan }) => slotSpan !== 1)
        ) {
          continue;
        }
        const slotCount = slotCountOf(registry, input.options, rack.rackKind);
        if (slotCount === undefined) {
          violations.push(`${name} has no Rack_Kind of the enabled declarations`);
          continue;
        }
        judged.count += 1;
        const slots = rack.placements.map(({ firstSlot }) => firstSlot).sort((a, b) => a - b);
        const first = slots[0] ?? 0;
        const last = slots.at(-1) ?? 0;
        if (slots.some((slot, index) => slot !== first + index)) {
          violations.push(
            `Req 24.3: ${name} occupies Rack_Slots ${slots.join(", ")}, not one consecutive run`,
          );
          continue;
        }
        const runMiddle = (first + last) / 2;
        const rackMiddle = (slotCount + 1) / 2;
        if (Math.abs(runMiddle - rackMiddle) > 1) {
          violations.push(
            `Req 24.3: ${name} occupies Rack_Slots ${first} to ${last}, middle ${runMiddle}, the Rack's middle is ${rackMiddle} (N = ${slotCount})`,
          );
        }
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// Part 2: the invariants
// ---------------------------------------------------------------------------------------------

/** The current state with a Previous_Layout from `mapLayout`, and two times in three a definition. */
const arbMarkedCase: fc.Arbitrary<LayoutInputCase> = arbInventoryRegistry.chain((registry) =>
  arbPreviousLayout(mapLayout, { registry }).chain((previous) =>
    fc
      .oneof(
        { arbitrary: fc.constant<LayoutDefinitionCase | undefined>(undefined), weight: 1 },
        {
          arbitrary: arbLayoutDefinition({
            inventory: previous.input.inventory,
            registry,
            options: previous.input.options,
          }),
          weight: 2,
        },
      )
      .map(
        (definition): LayoutInputCase => ({
          registry,
          input: {
            ...previous.input,
            layoutDefinitions: layoutDefinitionsOf(definition?.layoutDefinition),
            // Every Previous_Layout is a mapping in the Middle_Out_Order, so it carries the marker.
            previousMiddleOut: new Set(previous.input.previousLayout.dataHalls.map(({ id }) => id)),
          },
          previous,
          definition,
        }),
      ),
  ),
);

/** The Layout_Definition case of the input where its Layout_Definition names the Data_Hall. */
function definitionOf(
  c: LayoutInputCase,
  hall: Pick<DataHall, "id">,
): LayoutDefinitionCase | undefined {
  const definition = c.definition;
  if (definition === undefined) {
    return undefined;
  }
  const { connectionId, regionName } = definition.layoutDefinition;
  return connectionId === c.input.inventory.connectionId &&
    dataHallId(connectionId, regionName) === hall.id
    ? definition
    : undefined;
}

function optionsOf(c: LayoutInputCase, hall: Pick<DataHall, "id">): LayoutOptions {
  return definitionOf(c, hall)?.inEffectOptions ?? c.input.options;
}

/** Every violation of Req 3.10, 3.24, and 3.25 in the Layout. */
function placementViolations(c: LayoutInputCase, layout: Layout): string[] {
  const { registry, input } = c;
  const violations: string[] = [];
  const entities = firstEntities(input.inventory);
  const placedIn = new Map<EntityKey, string>();

  for (const hall of layout.dataHalls) {
    const options = optionsOf(c, hall);
    for (const row of hall.rows) {
      for (const rack of row.racks) {
        const rackName = `${hall.id} Row ${row.position} Rack ${rack.position} (${rack.rackKind})`;
        const slotCount = slotCountOf(registry, options, rack.rackKind);
        if (slotCount === undefined) {
          violations.push(`Req 3.25: ${rackName} has no Rack_Kind of the enabled declarations`);
          continue;
        }
        if (rack.slotCount !== slotCount) {
          violations.push(
            `Req 3.25: ${rackName} gives ${rack.slotCount} Rack_Slots, ${slotCount} are in effect`,
          );
        }
        const holders = new Map<number, EntityKey>();
        for (const { entityKey, firstSlot, slotSpan } of rack.placements) {
          const item = `${entityKey} in ${rackName}`;
          const earlier = placedIn.get(entityKey);
          if (earlier !== undefined) {
            violations.push(`Req 3.10: ${entityKey} is placed in ${earlier} and in ${rackName}`);
          } else {
            placedIn.set(entityKey, rackName);
          }
          const entity = entities.get(entityKey);
          const equipment = entity === undefined ? undefined : equipmentKindOf(entity, registry);
          if (equipment === undefined) {
            violations.push(`Req 3.10: ${item} names no entity with Equipment of the Inventory`);
            continue;
          }
          const { height } = equipment.decl;
          if (slotSpan !== height) {
            violations.push(
              `Req 3.24: ${item} spans ${slotSpan} Rack_Slots, ${equipment.name} has height ${height}`,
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
    const equipment = equipmentKindOf(entity, registry);
    if (equipment === undefined || placedIn.has(entity.key)) {
      continue;
    }
    const holdable = equipment.decl.rackKinds.some((name) => {
      const kind = registry.kind(name);
      return (
        isAvailableRackKind(registry, input.hostsAbsent, name) &&
        kind?.category === "rack" &&
        kind.decl.equipmentKinds.includes(equipment.name)
      );
    });
    if (holdable) {
      violations.push(`Req 3.10: ${entity.key} (${equipment.name}) has no placement`);
    }
  }
  return violations;
}

function listedRowAt(
  definition: LayoutDefinition,
  position: number,
): LayoutDefinitionRow | undefined {
  return definition.rows.find((row) => row.position === position);
}

function listedRackAt(
  definition: LayoutDefinition,
  rowPosition: number,
  position: number,
): LayoutDefinitionRack | undefined {
  return listedRowAt(definition, rowPosition) === undefined
    ? undefined
    : definition.racks.find(
        (rack) => rack.rowPosition === rowPosition && rack.position === position,
      );
}

/**
 * Every violation of Req 3.12 in the Layout; `kept` counts the placements of the Previous_Layout
 * that had to stay.
 */
function stabilityViolations(
  c: LayoutInputCase,
  layout: Layout,
  kept: { count: number },
): string[] {
  const { registry, input } = c;
  const violations: string[] = [];
  const regionNames = new Set(input.inventory.regions.map(({ name }) => name));
  const entities = firstEntities(input.inventory);
  const placed = new Map(placementsIn(layout).map((item) => [item.placement.entityKey, item]));
  const heightOf = (equipmentKind: KindName): number => {
    const kind = registry.kind(equipmentKind);
    return kind?.category === "equipment" ? kind.decl.height : 1;
  };

  for (const hall of input.previousLayout.dataHalls) {
    if (!regionNames.has(hall.regionName)) {
      continue;
    }
    const definition = definitionOf(c, hall);
    const options = optionsOf(c, hall);
    const zones = dataHallAvailabilityZones(input.inventory, hall.regionName);
    const hallZones = { regionName: hall.regionName, availabilityZones: zones };
    const applied = definition?.entries.filter(({ label }) => label === "valid") ?? [];
    const stands = (rack: LayoutDefinitionRack): boolean =>
      isAvailableRackKind(registry, input.hostsAbsent, rack.rackKind) &&
      rack.position <= options.racksPerRow;

    for (const row of hall.rows) {
      const listedRow =
        definition === undefined
          ? undefined
          : listedRowAt(definition.layoutDefinition, row.position);
      const listedRacks =
        definition?.layoutDefinition.racks.filter(
          ({ rowPosition }) => rowPosition === row.position,
        ) ?? [];
      const standingRow =
        listedRow !== undefined && (listedRacks.length === 0 || listedRacks.some(stands))
          ? listedRow
          : undefined;
      const zoneInEffect =
        standingRow === undefined ? row.availabilityZone : standingRow.availabilityZone;

      for (const rack of row.racks) {
        const listed =
          definition === undefined
            ? undefined
            : listedRackAt(definition.layoutDefinition, row.position, rack.position);
        const replacing = listed !== undefined && stands(listed) ? listed : undefined;
        const rackKind = registry.kind(rack.rackKind);
        if (
          rackKind?.category !== "rack" ||
          !isAvailableRackKind(registry, input.hostsAbsent, rack.rackKind) ||
          rack.position > options.racksPerRow ||
          (replacing !== undefined && replacing.rackKind !== rack.rackKind)
        ) {
          // Left out (Req 3.23, 3.35) or replaced (administration Req 3.27).
          continue;
        }
        const slotCount = slotCountIn(options, rack.rackKind) ?? rackKind.slotCount;

        for (const placement of rack.placements) {
          const entity = entities.get(placement.entityKey);
          if (entity === undefined || entity.region !== hall.regionName) {
            continue;
          }
          const equipment = equipmentKindOf(entity, registry);
          if (
            equipment === undefined ||
            equipment.name !== placement.equipmentKind ||
            equipment.decl.height !== placement.slotSpan ||
            !equipment.decl.rackKinds.includes(rack.rackKind) ||
            !rackKind.decl.equipmentKinds.includes(equipment.name)
          ) {
            continue;
          }
          if (
            placement.firstSlot < 1 ||
            placement.firstSlot + placement.slotSpan - 1 > slotCount // Req 3.23
          ) {
            continue;
          }
          if (!isAllowedRow(entity, registry, hallZones, { availabilityZone: zoneInEffect })) {
            continue; // Req 3.14
          }
          const overridden = applied.some(
            ({ entityKey, entry }) =>
              entityKey === entity.key ||
              (entry.rowPosition === row.position &&
                entry.rackPosition === rack.position &&
                overlaps(
                  entry.firstSlot,
                  heightOf(entry.equipmentKind),
                  placement.firstSlot,
                  placement.slotSpan,
                )),
          );
          if (overridden) {
            continue; // Req 3.21
          }
          kept.count += 1;
          const now = placed.get(placement.entityKey);
          // A Rack whose Rack_Slot count changed is re-placed within itself once (hall-polish
          // Req 24.5, 40.3), so its Equipment keeps the Rack but not always its Rack_Slots.
          const slotsOf = (firstSlot: number): string =>
            rack.slotCount === slotCount ? `${firstSlot}` : "any";
          const was = `${hall.id} Row ${row.position} (${row.id}) Rack ${rack.position} (${rack.id}) Rack_Slots ${slotsOf(placement.firstSlot)}+${placement.slotSpan}`;
          const is =
            now === undefined
              ? "no placement"
              : `${now.dataHall.id} Row ${now.row.position} (${now.row.id}) Rack ${now.rack.position} (${now.rack.id}) Rack_Slots ${slotsOf(now.placement.firstSlot)}+${now.placement.slotSpan}`;
          if (is !== was) {
            violations.push(`Req 3.12: ${placement.entityKey} was in ${was}, is in ${is}`);
          }
        }
      }
    }
  }
  return violations;
}

/** A copy of the input's data, sharing nothing with it; the declarations are the same objects. */
function clonedInput(input: LayoutMapperInput): LayoutMapperInput {
  return {
    inventory: structuredClone(input.inventory),
    layoutDefinitions: structuredClone(input.layoutDefinitions),
    previousLayout: structuredClone(input.previousLayout),
    options: structuredClone(input.options),
    declarations: [...input.declarations],
    hostsAbsent: input.hostsAbsent,
    ...(input.previousMiddleOut !== undefined
      ? { previousMiddleOut: new Set(input.previousMiddleOut) }
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 33: Middle_Out_Order fills from the middle and keeps the invariants", () => {
  it("fills each Rack of height-1 Equipment, mapped from nothing, as one run around the Rack's middle", () => {
    const judged = { count: 0 };
    fc.assert(
      fc.property(arbFreshCase, ({ registry, inputs }) => {
        const violations = inputs.flatMap((input) =>
          middleViolations(registry, input, mapLayout(input).layout, judged),
        );
        expect(violations).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
    // The cases hold Racks of height-1 Equipment, so the property is not vacuous.
    expect(judged.count).toBeGreaterThan(0);
  });

  it("keeps hall-model Req 3.10, 3.11, 3.12, 3.24, and 3.25 over Previous_Layouts mapped in the Middle_Out_Order", () => {
    const kept = { count: 0 };
    fc.assert(
      fc.property(arbMarkedCase, (c) => {
        const mapped = mapLayout(c.input);
        const { layout } = mapped;
        // Marked Previous_Layouts are not re-placed (hall-polish Req 24.6), apart from the Racks
        // whose Rack_Slot count changed (Req 24.5, 40.3), which each record names.
        expect(
          mapped.rePlaced.filter(({ slotCountChanges }) => slotCountChanges === undefined),
        ).toEqual([]);
        expect(placementViolations(c, layout)).toEqual([]);
        expect(stabilityViolations(c, layout, kept)).toEqual([]);
        // Req 3.11: the same input, and a copy of its data, map to an identical Layout.
        expect(mapLayout(c.input).layout).toEqual(layout);
        expect(mapLayout(clonedInput(c.input)).layout).toEqual(layout);
      }),
      { numRuns: NUM_RUNS },
    );
    // The cases hold Previous_Layout placements that had to stay, so Req 3.12 is not vacuous.
    expect(kept.count).toBeGreaterThan(0);
  });
});
