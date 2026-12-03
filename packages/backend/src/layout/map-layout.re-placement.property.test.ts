// Feature: hall-polish, Property 34: The one-time re-placement keeps Racks and Rows.
// For all stored Layouts placed before the Middle_Out_Order, the re-placement keeps every Equipment
// item that no Layout_Definition entry places in its Rack and every Rack in its Row and position,
// places those items within each Rack in the free run first in the Middle_Out_Order in the order of
// their previous first Rack_Slots, and mapping the resulting Layout again changes nothing.
//
// **Validates: Requirements 24.5, 24.6**
//
// (tasks.md, task 24.6; design.md, design choice 24 and Property 34.)
//
// Inputs. The Previous_Layouts come from `arbLayoutInput`, two times in three hand-built (any valid
// placement, the bottom-filled Layouts of the lowest-free-run mapper among them) and otherwise from
// earlier mappings with `mapLayout` (a Layout already in the Middle_Out_Order but stored without
// the marker is re-placed too). The registry is mostly the fixture registry, whose appliance
// Equipment has a height of 2, and at times any registry of `arbInventoryRegistry`. The
// Layout_Definitions are of two sorts:
// - two times in five, none or one of `arbLayoutDefinition` for one Data_Hall, with valid and
//   labeled invalid entries and option values, as Property 12 uses them;
// - three times in five, one derived from a stored Data_Hall: it lists that Data_Hall's Rows with
//   their Availability_Zones and its Racks with their Rack_Kinds, sets no option, and places a part
//   of the Data_Hall's keepers (below) at their previous Rack_Slots. These entries are valid, so
//   the re-placement places the other keepers of the same Racks around them, which generated
//   Layout_Definitions reach only rarely.
// `previousMiddleOut` leaves every Data_Hall of the Previous_Layout unmarked two times in three, and
// otherwise marks a part of them.
//
// The test works out from the input alone which Racks and placements of the Previous_Layout stay,
// with the general stability oracle of Property 12 (`map-layout.stability.property.test.ts`): a
// Rack that the mapping may have, within the Racks_Per_Row in effect and not replaced by a listed
// Rack of another Rack_Kind (administration Req 3.27), and in it the keepers: the placements of
// entities that the Inventory still holds with the same Equipment_Kind and height, within the
// Rack_Slots in effect (Req 3.23), in an allowed Row (Req 3.14), and not placed or overlapped by an
// applied entry (Req 3.21). The applied entries are those labeled `valid`. Then:
// - Every such Rack keeps its identifier, Row, Row position, position, and Rack_Kind, unless a
//   Layout_Definition that lists Rows leaves it unlisted and it holds no keeper (administration
//   Req 3.28).
// - In an unmarked Data_Hall (Req 24.5), every keeper stays in its Rack with its height. The test
//   fills a copy of the Rack: first the Rack_Slots of the Equipment that applied entries place in
//   the Rack, then each keeper in the order of its previous first Rack_Slot, in the free run that
//   comes first in the Middle_Out_Order, restated here from the glossary. Each keeper must take
//   that run. Where a keeper finds no free run, the Rack keeps its previous Rack_Slots (task 24.5);
//   the test then requires every keeper at its previous Rack_Slots and a keeper taller than 1
//   Rack_Slot, the only cause.
// - In a marked Data_Hall (Req 24.6), every keeper keeps its Rack_Slots (hall-model Req 3.12).
// - The mapping records one `layout-re-placed` record per unmarked Data_Hall of the
//   Previous_Layout, in Data_Hall order, whose `moved` counts the keepers whose first Rack_Slot
//   changed, and none for a marked one (Req 24.5).
// - Mapping the same input again with the result as the Previous_Layout, every Data_Hall marked as
//   the mapping leaves it, gives the same Layout and re-places nothing (Req 24.6).
import {
  COMPUTE_KINDS,
  type DataHall,
  type DataHallId,
  type Entity,
  type EntityKey,
  type EquipmentPlacement,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type LayoutOptions,
  type Rack,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventoryRegistry, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  type LabeledLayoutEntry,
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
// The stability oracle of Property 12: the Racks and keepers of a stored Data_Hall
// ---------------------------------------------------------------------------------------------

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function definitionOf(c: LayoutInputCase, hall: DataHall): LayoutDefinitionCase | undefined {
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

function listedRowAt(
  definition: LayoutDefinition,
  position: number,
): LayoutDefinitionRow | undefined {
  return definition.rows.find((row) => row.position === position);
}

/** The listed Row at the position where it stands in the Layout (as in Property 12). */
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

/** A Rack of a stored Data_Hall that the mapping keeps, with its keepers. */
interface KeptRackInfo {
  readonly row: Row;
  readonly rack: Rack;
  /** Whether step 5 may leave the Rack out where it ends up without Equipment. */
  readonly prunable: boolean;
  /** In the order of their previous first Rack_Slots. */
  readonly keepers: readonly EquipmentPlacement[];
  /** The number of Rack_Slots in effect for the Rack's Rack_Kind. */
  readonly slotCount: number;
}

/** The Racks of the stored Data_Hall that the mapping keeps, and the keepers in each. */
function keptRacksOf(c: LayoutInputCase, hall: DataHall): KeptRackInfo[] {
  const { registry, input } = c;
  const entities = new Map<EntityKey, Entity>();
  for (const entity of input.inventory.entities) {
    if (!entities.has(entity.key)) {
      entities.set(entity.key, entity);
    }
  }
  const declaredRackKinds = new Set(
    registry.declarations.flatMap(({ rackKinds }) => rackKinds.map(({ name }) => name)),
  );
  const isAvailable = (rackKind: KindName): boolean =>
    declaredRackKinds.has(rackKind) && !(input.hostsAbsent && rackKind === COMPUTE_KINDS.hostRack);
  const heightOf = (equipmentKind: KindName): number => {
    const kind = registry.kind(equipmentKind);
    return kind?.category === "equipment" ? kind.decl.height : 1;
  };

  const definition = definitionOf(c, hall);
  const options: LayoutOptions = definition?.inEffectOptions ?? input.options;
  const zones = dataHallAvailabilityZones(input.inventory, hall.regionName);
  const hallZones = { regionName: hall.regionName, availabilityZones: zones };
  const applied = definition?.entries.filter(({ label }) => label === "valid") ?? [];
  const listsRows = definition !== undefined && definition.layoutDefinition.rows.length > 0;
  const stands = (rack: LayoutDefinitionRack): boolean =>
    isAvailable(rack.rackKind) && rack.position <= options.racksPerRow;

  const kept: KeptRackInfo[] = [];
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
        continue; // Left out (Req 3.23, 3.35) or replaced (administration Req 3.27).
      }
      const slotCount = slotCountIn(options, rack.rackKind) ?? rackKind.slotCount;
      const keepers = rack.placements
        .filter((placement) => {
          const entity = entities.get(placement.entityKey);
          if (entity === undefined || entity.region !== hall.regionName) {
            return false;
          }
          const equipment = equipmentKindOf(entity, registry);
          return (
            equipment !== undefined &&
            equipment.name === placement.equipmentKind &&
            equipment.decl.height === placement.slotSpan &&
            equipment.decl.rackKinds.includes(rack.rackKind) &&
            rackKind.decl.equipmentKinds.includes(equipment.name) &&
            placement.firstSlot >= 1 &&
            placement.firstSlot + placement.slotSpan - 1 <= slotCount &&
            isAllowedRow(entity, registry, hallZones, { availabilityZone: zoneInEffect }) &&
            !applied.some(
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
            )
          );
        })
        .sort((a, b) => a.firstSlot - b.firstSlot || compareCodeUnits(a.entityKey, b.entityKey));
      kept.push({ row, rack, prunable: listsRows && standing === undefined, keepers, slotCount });
    }
  }
  return kept;
}

function storedHallsOf(c: LayoutInputCase): DataHall[] {
  const regionNames = new Set(c.input.inventory.regions.map(({ name }) => name));
  return c.input.previousLayout.dataHalls.filter(({ regionName }) => regionNames.has(regionName));
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 1 },
);

function arbStored(registry: ExtensionRegistry, layoutDefinition: boolean) {
  return fc.oneof(
    { arbitrary: arbLayoutInput({ registry, layoutDefinition }), weight: 2 },
    { arbitrary: arbLayoutInput({ mapper: mapLayout, registry, layoutDefinition }), weight: 1 },
  );
}

/**
 * The case with a Layout_Definition derived from one stored Data_Hall: its Rows and Racks, and
 * entries that place the keepers that `picks` selects at their previous Rack_Slots.
 */
function withDerivedDefinition(
  c: LayoutInputCase,
  hallIndex: number,
  picks: readonly boolean[],
): LayoutInputCase {
  const halls = storedHallsOf(c);
  const hall = halls[hallIndex % Math.max(1, halls.length)];
  if (hall === undefined) {
    return c;
  }
  const providerIds = new Map(c.input.inventory.entities.map((e) => [e.key, e.providerId]));
  const keepers = keptRacksOf({ ...c, definition: undefined }, hall).flatMap(
    ({ row, rack, keepers }) => keepers.map((placement) => ({ row, rack, placement })),
  );
  const entries: LabeledLayoutEntry[] = [];
  keepers.forEach(({ row, rack, placement }, index) => {
    const providerId = providerIds.get(placement.entityKey);
    if (picks[index % picks.length] !== true || providerId === undefined) {
      return;
    }
    entries.push({
      label: "valid",
      providerId,
      entityKey: placement.entityKey,
      entry: {
        providerId,
        equipmentKind: placement.equipmentKind,
        rowPosition: row.position,
        rackPosition: rack.position,
        firstSlot: placement.firstSlot,
      },
    });
  });
  const layoutDefinition: LayoutDefinition = {
    connectionId: hall.connectionId,
    regionName: hall.regionName,
    rows: hall.rows.map(({ position, availabilityZone }) => ({ position, availabilityZone })),
    racks: hall.rows.flatMap((row) =>
      row.racks.map(({ position, rackKind }) => ({
        rowPosition: row.position,
        position,
        rackKind,
      })),
    ),
    entries: entries.map(({ entry }) => entry),
  };
  const definition: LayoutDefinitionCase = {
    layoutDefinition,
    entries,
    inEffectOptions: c.input.options,
    outOfRangeOptions: [],
    ignored: [],
    layoutDefinitions: [layoutDefinition],
  };
  return {
    ...c,
    input: { ...c.input, layoutDefinitions: layoutDefinitionsOf(definition.layoutDefinition) },
    definition,
  };
}

const arbDerivedCase: fc.Arbitrary<LayoutInputCase> = arbRegistry.chain((registry) =>
  fc
    .record({
      c: arbStored(registry, false),
      hallIndex: fc.nat({ max: 7 }),
      picks: fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }),
    })
    .map(({ c, hallIndex, picks }) => withDerivedDefinition(c, hallIndex, picks)),
);

/** The input, with every, or two times in three all but a part, of its stored Data_Halls unmarked. */
const arbCase: fc.Arbitrary<LayoutInputCase> = fc
  .oneof(
    { arbitrary: arbRegistry.chain((registry) => arbStored(registry, true)), weight: 2 },
    { arbitrary: arbDerivedCase, weight: 3 },
  )
  .chain((c) => {
    const ids = c.input.previousLayout.dataHalls.map(({ id }) => id);
    return fc
      .oneof(
        { arbitrary: fc.constant<DataHallId[]>([]), weight: 2 },
        { arbitrary: fc.subarray(ids), weight: 1 },
      )
      .map(
        (marked): LayoutInputCase => ({
          ...c,
          input: { ...c.input, previousMiddleOut: new Set(marked) },
        }),
      );
  });

// ---------------------------------------------------------------------------------------------
// The expected re-placement
// ---------------------------------------------------------------------------------------------

/**
 * The Middle_Out_Order, restated from the glossary: the first Rack_Slots s from 1 to N − h + 1 by
 * the distance between s + (h − 1) / 2 and (N + 1) / 2, nearest first, the higher s first on a tie.
 */
function middleOutReference(slotCount: number, height: number): number[] {
  const middle = (slotCount + 1) / 2;
  const distance = (s: number): number => Math.abs(s + (height - 1) / 2 - middle);
  return Array.from({ length: Math.max(0, slotCount - height + 1) }, (_, index) => index + 1).sort(
    (a, b) => distance(a) - distance(b) || b - a,
  );
}

/**
 * The first Rack_Slots of the keepers after the re-placement, in their order, or undefined where a
 * keeper finds no free run.
 */
function expectedSlots(
  slotCount: number,
  fixed: readonly EquipmentPlacement[],
  keepers: readonly EquipmentPlacement[],
): number[] | undefined {
  const occupied = new Array<boolean>(slotCount).fill(false);
  const occupy = (first: number, span: number): void => {
    for (let slot = first; slot < first + span; slot += 1) {
      occupied[slot - 1] = true;
    }
  };
  for (const { firstSlot, slotSpan } of fixed) {
    occupy(firstSlot, slotSpan);
  }
  const slots: number[] = [];
  for (const { slotSpan } of keepers) {
    const first = middleOutReference(slotCount, slotSpan).find((s) =>
      occupied.slice(s - 1, s - 1 + slotSpan).every((taken) => !taken),
    );
    if (first === undefined) {
      return undefined;
    }
    occupy(first, slotSpan);
    slots.push(first);
  }
  return slots;
}

/** What the cases reached, so that the property is not vacuous. */
interface Counts {
  unmarkedHalls: number;
  markedHalls: number;
  keepers: number;
  moved: number;
  /** Re-placed Racks with a keeper and Equipment that an applied entry places. */
  withEntries: number;
  /** Racks that kept their previous Rack_Slots because a keeper found no free run. */
  unchanged: number;
}

function spans(placements: readonly EquipmentPlacement[]): string {
  return placements.map(({ firstSlot, slotSpan }) => `${firstSlot}+${slotSpan}`).join(", ");
}

/** Every violation of Property 34 in the mapping of the case. */
function violationsOf(c: LayoutInputCase, counts: Counts): string[] {
  const { input } = c;
  const result = mapLayout(input);
  const { layout } = result;
  const violations: string[] = [];
  const marked = input.previousMiddleOut ?? new Set<DataHallId>();

  const placed = new Map(placementsIn(layout).map((item) => [item.placement.entityKey, item]));
  const racksById = new Map<string, { hall: DataHall; row: Row; rack: Rack }>();
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      for (const rack of row.racks) {
        racksById.set(rack.id, { hall, row, rack });
      }
    }
  }

  const expectedRecords: { dataHall: DataHallId; moved: number }[] = [];
  for (const hall of storedHallsOf(c)) {
    const rePlaced = !marked.has(hall.id);
    if (rePlaced) {
      counts.unmarkedHalls += 1;
    } else {
      counts.markedHalls += 1;
    }
    const appliedKeys = new Set(
      (definitionOf(c, hall)?.entries ?? []).flatMap(({ label, entityKey }) =>
        label === "valid" && entityKey !== undefined ? [entityKey] : [],
      ),
    );
    let hallMoved = 0;
    // A Rack whose Rack_Slot count changed is re-placed in a marked Data_Hall too, and its
    // Data_Hall gets a record (hall-polish Req 24.5, 40.3).
    let countChanged = false;

    for (const { row, rack, prunable, keepers, slotCount } of keptRacksOf(c, hall)) {
      const rackRePlaced = rePlaced || rack.slotCount !== slotCount;
      countChanged ||= rack.slotCount !== slotCount;
      const was = `${hall.id} Row ${row.position} (${row.id}) Rack ${rack.position} (${rack.rackKind})`;
      // The Rack keeps its identifier, Row, and position (Req 24.5), unless step 5 may prune it.
      const now = racksById.get(rack.id);
      if (!prunable || keepers.length > 0) {
        const is =
          now === undefined
            ? "no Rack"
            : `${now.hall.id} Row ${now.row.position} (${now.row.id}) Rack ${now.rack.position} (${now.rack.rackKind})`;
        if (is !== was) {
          violations.push(`Req 24.5: Rack ${rack.id} was ${was}, is ${is}`);
          continue;
        }
      }
      if (keepers.length === 0 || now === undefined) {
        continue;
      }
      counts.keepers += keepers.length;

      // Every keeper stays in its Rack with its height (Req 24.5, 3.12).
      let inRack = true;
      for (const keeper of keepers) {
        const at = placed.get(keeper.entityKey);
        if (at?.rack.id !== rack.id || at.placement.slotSpan !== keeper.slotSpan) {
          const is =
            at === undefined
              ? "no Rack"
              : `Rack ${at.rack.id} Rack_Slots ${at.placement.firstSlot}+${at.placement.slotSpan}`;
          violations.push(
            `Req 24.5: ${keeper.entityKey} was in ${was} Rack_Slots ${keeper.firstSlot}+${keeper.slotSpan}, is in ${is}`,
          );
          inRack = false;
        }
      }
      if (!inRack) {
        continue;
      }
      const slotsNow = keepers.map((keeper) => placed.get(keeper.entityKey)?.placement.firstSlot);
      const previousSlots = keepers.map(({ firstSlot }) => firstSlot);
      const keys = keepers.map(({ entityKey }) => entityKey).join(", ");

      if (!rackRePlaced) {
        // A marked Data_Hall keeps every keeper's Rack_Slots (Req 24.6, hall-model Req 3.12).
        if (slotsNow.some((slot, index) => slot !== previousSlots[index])) {
          violations.push(
            `Req 24.6: marked ${was} moved ${keys} from Rack_Slots ${previousSlots.join(", ")} to ${slotsNow.join(", ")}`,
          );
        }
        continue;
      }

      // The Equipment that applied entries place in this Rack, read from the Layout.
      const fixed = now.rack.placements.filter(({ entityKey }) => appliedKeys.has(entityKey));
      if (fixed.length > 0) {
        counts.withEntries += 1;
      }
      const expected = expectedSlots(now.rack.slotCount, fixed, keepers);
      const situation = `${was}, N = ${now.rack.slotCount}, entries at [${spans(fixed)}], keepers ${keys} were at [${spans(keepers)}]`;
      if (expected === undefined) {
        counts.unchanged += 1;
        if (slotsNow.some((slot, index) => slot !== previousSlots[index])) {
          violations.push(
            `Req 24.5: ${situation}; they cannot all be re-placed in order, so they keep their Rack_Slots, but are at ${slotsNow.join(", ")}`,
          );
        }
        if (keepers.every(({ slotSpan }) => slotSpan === 1)) {
          violations.push(`Req 24.5: ${situation}; a keeper of height 1 found no free run`);
        }
        continue;
      }
      if (slotsNow.some((slot, index) => slot !== expected[index])) {
        violations.push(
          `Req 24.5: ${situation}, expected at ${expected.join(", ")}, are at ${slotsNow.join(", ")}`,
        );
      }
      hallMoved += expected.filter((slot, index) => slot !== previousSlots[index]).length;
    }
    if (rePlaced || countChanged) {
      expectedRecords.push({ dataHall: hall.id, moved: hallMoved });
      counts.moved += hallMoved;
    }
  }

  // One record per unmarked Data_Hall, in Data_Hall order (Req 24.5).
  const order = new Map(layout.dataHalls.map(({ id }, index) => [id, index]));
  expectedRecords.sort((a, b) => (order.get(a.dataHall) ?? 0) - (order.get(b.dataHall) ?? 0));
  const records = JSON.stringify(
    result.rePlaced.map(({ kind, connectionId, dataHall, moved }) => ({
      kind,
      connectionId,
      dataHall,
      moved,
    })),
  );
  const expectedText = JSON.stringify(
    expectedRecords.map(({ dataHall, moved }) => ({
      kind: "layout-re-placed",
      connectionId: input.inventory.connectionId,
      dataHall,
      moved,
    })),
  );
  if (records !== expectedText) {
    violations.push(`Req 24.5: records ${records}, expected ${expectedText}`);
  }

  // Mapping the result again, marked as the mapping leaves it, changes nothing (Req 24.6).
  const again: LayoutMapperInput = {
    ...input,
    previousLayout: layout,
    previousMiddleOut: new Set(layout.dataHalls.map(({ id }) => id)),
  };
  const second = mapLayout(again);
  if (second.rePlaced.length > 0) {
    violations.push(`Req 24.6: the second mapping re-placed ${JSON.stringify(second.rePlaced)}`);
  }
  if (JSON.stringify(second.layout) !== JSON.stringify(layout)) {
    const before = new Map(placementsIn(layout).map((item) => [item.placement.entityKey, item]));
    const changed = placementsIn(second.layout)
      .filter(({ placement, rack }) => {
        const was = before.get(placement.entityKey);
        return was?.rack.id !== rack.id || was.placement.firstSlot !== placement.firstSlot;
      })
      .map(({ placement, rack }) => {
        const was = before.get(placement.entityKey);
        return `${placement.entityKey} at ${rack.id} ${placement.firstSlot} (was ${was?.rack.id} ${was?.placement.firstSlot})`;
      });
    violations.push(
      `Req 24.6: mapping the result again changed the Layout${changed.length > 0 ? `: ${changed.join("; ")}` : " (Rows or Racks)"}`,
    );
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 34: The one-time re-placement keeps Racks and Rows", () => {
  it("re-places each unmarked Data_Hall once within its Racks, from the middle, in the order of the previous Rack_Slots", () => {
    const counts: Counts = {
      unmarkedHalls: 0,
      markedHalls: 0,
      keepers: 0,
      moved: 0,
      withEntries: 0,
      unchanged: 0,
    };
    fc.assert(
      fc.property(arbCase, (c) => {
        expect(violationsOf(c, counts)).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
    // The cases re-place and keep Data_Halls, move Equipment, and re-place around applied entries.
    expect(counts.unmarkedHalls).toBeGreaterThan(0);
    expect(counts.markedHalls).toBeGreaterThan(0);
    expect(counts.keepers).toBeGreaterThan(0);
    expect(counts.moved).toBeGreaterThan(0);
    expect(counts.withEntries).toBeGreaterThan(0);
  });
});
