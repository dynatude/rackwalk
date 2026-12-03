// Feature: generic-resources, Property 16: Re-placing former Generic_Equipment moves nothing else.
// For all Inventories, Layout_Definitions, and Previous_Layouts in which the Previous_Layout holds
// as Generic_Equipment the Equipment of entities that the Inventory holds as Storage_Resources, the
// Layout places each such entity's Storage_Equipment in a Storage_Rack within one of the entity's
// allowed Rows. Every other Equipment item of the Previous_Layout whose entity keeps its
// Equipment_Kind, and that no exception of hall-model Requirement 3, criterion 30 moves, keeps its
// Rack_Slots. Every Rack of the Previous_Layout that no such exception removes keeps its Row and
// position, a Generic_Rack left without Equipment included.
//
// **Validates: Requirements 11.6, 11.7, 11.11**
//
// The cases come from `arbFormerGenericLayoutInput`: the Previous_Layout is the Layout of the same
// Inventory with a generated subset of its Storage_Resources standing as Generic_Resources, and the
// current mapping carries, two times in three, a Layout_Definition of one Data_Hall generated
// against the current Inventory. The oracle of what must stay is the one of hall-model Property 12
// (`src/layout/map-layout.stability.property.test.ts`), worked out from the input alone:
// - A placement keeps its Data_Hall, Row, Rack, and Rack_Slots where the current Inventory holds
//   its entity in the Data_Hall's Region with the same Equipment_Kind and height, its Rack has a
//   Rack_Kind that holds the Equipment, lies within the Racks_Per_Row in effect, and holds the
//   Equipment within the number of Rack_Slots in effect (Req 3.23), in an allowed Row of the entity.
//   The exceptions: the Layout_Definition lists, at the Rack's position, a Rack of another
//   Rack_Kind (administration Req 3.27), or an applied entry places the entity or takes one of its
//   Rack_Slots (Req 3.21). A former Generic_Equipment item changes its Equipment_Kind, so it is not
//   required to stay (Req 11.6). In a Rack whose Rack_Slot count differs from the count in
//   effect, a kept placement keeps its Rack but not always its Rack_Slots (hall-polish Req 24.5,
//   40.3).
// - A Rack within the Racks_Per_Row in effect and not replaced keeps its identifier, Row, and
//   position, unless a Layout_Definition that lists Rows does not list it (administration
//   Req 3.28). A Generic_Rack that the re-placement leaves without Equipment is one of these.
// - Every Row or Rack identifier of the Previous_Layout that the Layout holds still names a Row at
//   the same position, or a Rack at the same position of the same Row with the same Rack_Kind.
import type {
  DataHall,
  Entity,
  EntityKey,
  EquipmentPlacement,
  KindName,
  LayoutDefinition,
  LayoutDefinitionRack,
  LayoutDefinitionRow,
  LayoutOptions,
  Rack,
  Row,
} from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dataHallId } from "../src/core/keys.js";
import {
  dataHallAvailabilityZones,
  equipmentKindOf,
  isAllowedRow,
} from "../src/layout/allowed-rows.js";
import { mapLayout } from "../src/layout/map-layout.js";
import { slotCountIn } from "../src/layout/options.js";
import {
  type LayoutDefinitionCase,
  type LayoutMapperInput,
  placementsIn,
} from "./support/arb/layout.js";
import {
  arbFormerGenericLayoutInput,
  type FormerGenericLayoutCase,
  STORAGE_REGISTRY,
} from "./support/arb/storage.js";

const NUM_RUNS = 100;

/** Each case maps the Layout several times; slower under `npm test`. */
const TEST_TIMEOUT_MS = 180_000;

const registry = STORAGE_REGISTRY;

/** The Layout_Definition case where its Layout_Definition names the Data_Hall. */
function definitionOf(
  definition: LayoutDefinitionCase | undefined,
  input: LayoutMapperInput,
  hall: DataHall,
): LayoutDefinitionCase | undefined {
  if (definition === undefined) {
    return undefined;
  }
  const { connectionId, regionName } = definition.layoutDefinition;
  return connectionId === input.inventory.connectionId &&
    dataHallId(connectionId, regionName) === hall.id
    ? definition
    : undefined;
}

function listedRowAt(
  definition: LayoutDefinition,
  position: number,
): LayoutDefinitionRow | undefined {
  return definition.rows.find((row) => row.position === position);
}

/** The listed Row at the position where it stands in the Layout (administration Req 3.26). */
function standingListedRowAt(
  definition: LayoutDefinition,
  position: number,
  stands: (rack: LayoutDefinitionRack) => boolean,
): LayoutDefinitionRow | undefined {
  const row = listedRowAt(definition, position);
  const racks = definition.racks.filter(({ rowPosition }) => rowPosition === position);
  return row !== undefined && (racks.length === 0 || racks.some(stands)) ? row : undefined;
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

function overlaps(firstA: number, spanA: number, firstB: number, spanB: number): boolean {
  return firstA <= firstB + spanB - 1 && firstB <= firstA + spanA - 1;
}

const heightOf = (equipmentKind: KindName): number => {
  const kind = registry.kind(equipmentKind);
  return kind?.category === "equipment" ? kind.decl.height : 1;
};

/** Whether a placement in a kept Rack must keep its Rack_Slots (Req 3.12, 3.21, 3.23). */
function mustKeep(
  placement: EquipmentPlacement,
  entity: Entity | undefined,
  hallRegion: string,
  rack: Rack,
  slotCount: number,
  allowed: (entity: Entity) => boolean,
  overridden: (entity: Entity) => boolean,
): boolean {
  if (entity === undefined || entity.region !== hallRegion) {
    return false;
  }
  const rackKind = registry.kind(rack.rackKind);
  const equipment = equipmentKindOf(entity, registry);
  if (
    rackKind?.category !== "rack" ||
    equipment === undefined ||
    equipment.name !== placement.equipmentKind ||
    equipment.decl.height !== placement.slotSpan ||
    !equipment.decl.rackKinds.includes(rack.rackKind) ||
    !rackKind.decl.equipmentKinds.includes(equipment.name)
  ) {
    return false;
  }
  if (placement.firstSlot < 1 || placement.firstSlot + placement.slotSpan - 1 > slotCount) {
    return false;
  }
  return allowed(entity) && !overridden(entity);
}

interface Counts {
  /** Former Generic_Equipment items placed again as Storage_Equipment. */
  readonly replaced: number;
  /** Other placements required to keep their Rack_Slots. */
  readonly kept: number;
  /** Generic_Racks of the Previous_Layout that the re-placement left without Equipment. */
  readonly emptiedGenericRacks: number;
}

function expectReplacement(c: FormerGenericLayoutCase): Counts {
  const { input, formerGeneric } = c;
  const definitionCase = c.layoutCase.definition;
  const layout = mapLayout(input).layout;
  const previous = input.previousLayout;

  const currentEntities = new Map<EntityKey, Entity>();
  for (const entity of input.inventory.entities) {
    if (!currentEntities.has(entity.key)) {
      currentEntities.set(entity.key, entity);
    }
  }
  const declaredRackKinds = new Set(
    registry.declarations.flatMap(({ rackKinds }) => rackKinds.map(({ name }) => name)),
  );
  const isAvailable = (rackKind: KindName): boolean => declaredRackKinds.has(rackKind);

  const placed = new Map(placementsIn(layout).map((item) => [item.placement.entityKey, item]));
  const rowsById = new Map<string, { readonly hall: DataHall; readonly row: Row }>();
  const racksById = new Map<
    string,
    { readonly hall: DataHall; readonly row: Row; readonly rack: Rack }
  >();
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      rowsById.set(row.id, { hall, row });
      for (const rack of row.racks) {
        racksById.set(rack.id, { hall, row, rack });
      }
    }
  }

  // 1. Each former Generic_Equipment item stands as Storage_Equipment in a Storage_Rack within one
  //    of the entity's allowed Rows (Req 11.6).
  let replaced = 0;
  const previousPlacements = placementsIn(previous);
  for (const key of formerGeneric) {
    const entity = currentEntities.get(key);
    expect(entity?.kind).toBe(GENERIC_KINDS.storageResource);
    const before = previousPlacements.find(({ placement }) => placement.entityKey === key);
    expect(before?.placement.equipmentKind).toBe(GENERIC_KINDS.equipment);
    expect(before?.rack.rackKind).toBe(GENERIC_KINDS.rack);
    const now = placed.get(key);
    expect(now, `the Storage_Equipment of ${key}`).toBeDefined();
    if (entity === undefined || now === undefined) {
      continue;
    }
    expect(now.placement.equipmentKind).toBe(GENERIC_KINDS.storageEquipment);
    expect(now.rack.rackKind).toBe(GENERIC_KINDS.storageRack);
    const zones = dataHallAvailabilityZones(input.inventory, now.dataHall.regionName);
    expect(
      isAllowedRow(
        entity,
        registry,
        { regionName: now.dataHall.regionName, availabilityZones: zones },
        now.row,
      ),
    ).toBe(true);
    replaced += 1;
  }

  // 2. Every other placement, Rack, and Row of the Previous_Layout that no exception moves stays
  //    (Req 11.7, 11.11).
  let kept = 0;
  let emptiedGenericRacks = 0;
  const regionNames = new Set(input.inventory.regions.map(({ name }) => name));
  for (const hall of previous.dataHalls) {
    for (const row of hall.rows) {
      const now = rowsById.get(row.id);
      if (now !== undefined) {
        expect(now.hall.id).toBe(hall.id);
        expect(now.row.position).toBe(row.position);
      }
      for (const rack of row.racks) {
        const rackNow = racksById.get(rack.id);
        if (rackNow !== undefined) {
          expect(rackNow.row.id).toBe(row.id);
          expect(rackNow.rack.position).toBe(rack.position);
          expect(rackNow.rack.rackKind).toBe(rack.rackKind);
        }
      }
    }

    if (!regionNames.has(hall.regionName)) {
      continue;
    }
    const definition = definitionOf(definitionCase, input, hall);
    const options: LayoutOptions = definition?.inEffectOptions ?? input.options;
    const zones = dataHallAvailabilityZones(input.inventory, hall.regionName);
    const hallZones = { regionName: hall.regionName, availabilityZones: zones };
    const applied = definition?.entries.filter(({ label }) => label === "valid") ?? [];
    const listsRows = definition !== undefined && definition.layoutDefinition.rows.length > 0;
    const stands = (rack: LayoutDefinitionRack): boolean =>
      isAvailable(rack.rackKind) && rack.position <= options.racksPerRow;

    for (const row of hall.rows) {
      const listedRow =
        definition === undefined
          ? undefined
          : standingListedRowAt(definition.layoutDefinition, row.position, stands);
      const zoneInEffect =
        listedRow === undefined ? row.availabilityZone : listedRow.availabilityZone;

      for (const rack of row.racks) {
        const listed =
          definition === undefined
            ? undefined
            : listedRackAt(definition.layoutDefinition, row.position, rack.position);
        const standing = listed !== undefined && stands(listed) ? listed : undefined;
        const rackKind = registry.kind(rack.rackKind);
        if (
          rackKind?.category !== "rack" ||
          !isAvailable(rack.rackKind) ||
          rack.position > options.racksPerRow ||
          (standing !== undefined && standing.rackKind !== rack.rackKind)
        ) {
          continue;
        }

        if (!(listsRows && standing === undefined)) {
          const now = racksById.get(rack.id);
          expect(now, `Rack ${rack.id} of the Previous_Layout`).toBeDefined();
          expect(now?.hall.id).toBe(hall.id);
          expect(now?.row.id).toBe(row.id);
          expect(now?.row.position).toBe(row.position);
          expect(now?.rack.position).toBe(rack.position);
          if (
            rack.rackKind === GENERIC_KINDS.rack &&
            rack.placements.length > 0 &&
            now?.rack.placements.length === 0
          ) {
            emptiedGenericRacks += 1;
          }
        }

        const slotCount = slotCountIn(options, rack.rackKind) ?? rackKind.slotCount;
        for (const placement of rack.placements) {
          const keep = mustKeep(
            placement,
            currentEntities.get(placement.entityKey),
            hall.regionName,
            rack,
            slotCount,
            (entity) =>
              isAllowedRow(entity, registry, hallZones, { availabilityZone: zoneInEffect }),
            (entity) =>
              applied.some(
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
              ),
          );
          if (!keep) {
            continue;
          }
          const now = placed.get(placement.entityKey);
          expect(now, `the Equipment of ${placement.entityKey}`).toBeDefined();
          // A Rack whose Rack_Slot count changed is re-placed within itself once (hall-polish
          // Req 24.5, 40.3), so its Equipment keeps the Rack but not always its Rack_Slots.
          const countChanged = rack.slotCount !== slotCount;
          expect({
            dataHall: now?.dataHall.id,
            row: now?.row.id,
            rack: now?.rack.id,
            rackPosition: now?.rack.position,
            firstSlot: countChanged ? undefined : now?.placement.firstSlot,
            slotSpan: now?.placement.slotSpan,
          }).toEqual({
            dataHall: hall.id,
            row: row.id,
            rack: rack.id,
            rackPosition: rack.position,
            firstSlot: countChanged ? undefined : placement.firstSlot,
            slotSpan: placement.slotSpan,
          });
          kept += 1;
        }
      }
    }
  }
  return { replaced, kept, emptiedGenericRacks };
}

describe("Feature: generic-resources, Property 16: Re-placing former Generic_Equipment moves nothing else", () => {
  it(
    "places former Generic_Equipment in Storage_Racks of allowed Rows and keeps every other placement and Rack",
    () => {
      let replaced = 0;
      let kept = 0;
      let emptied = 0;
      fc.assert(
        fc.property(arbFormerGenericLayoutInput(), (c) => {
          const counts = expectReplacement(c);
          replaced += counts.replaced;
          kept += counts.kept;
          emptied += counts.emptiedGenericRacks;
        }),
        { numRuns: NUM_RUNS },
      );
      // The cases re-place former Generic_Equipment, keep other Equipment, and empty Generic_Racks.
      expect(replaced).toBeGreaterThan(0);
      expect(kept).toBeGreaterThan(0);
      expect(emptied).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
