// The Layout_Mapper (design.md, "Layout_Mapper (pure)", design choices 5, 6, 8, 10, and 16;
// Req 3.1 to 3.17, 3.20 to 3.35, 9.17, 9.19, 9.36; administration Requirement 3, criteria 15, 16,
// 20, and 25 to 28). A pure function, no I/O.
//
// `mapLayout` maps the Inventory of one Cloud_Connection to one Data_Hall per Region (Req 3.1). In
// each Data_Hall it builds the Layout in these steps:
//
// 1. Rows and Racks of the Previous_Layout and of the Layout_Definition. Each Row keeps its
//    identifier, position, and Availability_Zone or none, and each Rack its identifier, position,
//    and Rack_Kind, with the number of Rack_Slots now in effect (Req 3.29, 3.30). The mapper drops
//    the Racks of a Rack_Kind that no enabled declaration declares (Req 9.19), every Rack whose
//    position exceeds the Racks_Per_Row in effect (Req 3.23), and, while `hostsAbsent` is set, every
//    Host_Rack (Req 3.35). The Layout_Definition's listed Rows and Racks that stand
//    (layout-definition.ts) are created at their positions (administration Requirement 3,
//    criterion 20): a standing listed Row gives the Row at its position its listed
//    Availability_Zone, or none, and a listed Rack keeps the Rack of the Previous_Layout at its
//    position where that Rack has the listed Rack_Kind, and otherwise replaces it with a new Rack
//    (administration Requirement 3, criterion 27). A listed Row stands where it lists no Rack or
//    one of its listed Racks stands. A listed Row whose listed Racks all stay out of the Layout
//    goes (administration Requirement 3, criterion 26; Req 3.35) and counts as not listed in every
//    step: the Row of the Previous_Layout at its position keeps its own Availability_Zone and its
//    Racks, and step 5 treats that Row as not listed. A Row stays while it holds a Rack, and a
//    standing listed Row that lists no Rack stays too, so each Row that held only dropped Racks
//    goes (Req 3.35, 9.19; administration Requirement 3, criterion 26). The other Racks keep their
//    positions, which can leave gaps (decisions.md item 24), and a Rack that holds no Equipment
//    stays (design choice 5) until step 5.
// 2. Entries of the Layout_Definition. `checkLayoutEntries` skips and records the entries that the
//    mapper cannot honor (Req 3.16, 3.17, 3.31), and the Equipment of each other entry goes first
//    into the entry's Rack, in the consecutive Rack_Slots from the entry's first Rack_Slot
//    (Req 3.15). The Previous_Layout is disregarded for those entities and Rack_Slots (Req 3.21).
// 3. Placements of the Previous_Layout. The Equipment of an entity that no entry places keeps its
//    Rack_Slots where the Previous_Layout places it in a kept Rack of a Rack_Kind that holds its
//    Equipment_Kind, in one of the entity's allowed Rows, within the number of Rack_Slots in effect,
//    in Rack_Slots that no entry takes (Req 3.12, 3.13, 3.21). Every other entity with Equipment is
//    placed as new: the Equipment of a removed or replaced Rack, past the in-effect ranges, or in
//    Rack_Slots that an entry takes, as if absent from the Previous_Layout (Req 3.20, 3.21, 3.23;
//    administration Requirement 3, criterion 27), and the Equipment in a Row outside the entity's
//    allowed Rows in a Rack of the same Rack_Kind (Req 3.14).
// 3a. The one-time re-placement (hall-polish Req 24.5, 24.6; design choice 24). Where the
//    Previous_Layout of the Data_Hall lacks the Middle_Out_Order marker (`previousMiddleOut`),
//    `rePlaceWithinRack` places the Equipment that step 3 kept again within each kept Rack, in the
//    order of the previous first Rack_Slots, each in the free run first in the Middle_Out_Order.
//    No Equipment item changes its Rack, and no Rack its Row or position. The result carries the
//    marker, so later mappings keep its Rack_Slots (Req 3.12), and `rePlaced` records the
//    re-placement for Administrators. The same re-placement runs, in a marked Data_Hall too, for
//    each kept Rack whose Rack_Slot count in the Previous_Layout differs from the count in effect
//    for its Rack_Kind (hall-polish Req 24.5, 40.3; design choice 40; decisions item 74), after
//    step 3 has left out the Equipment above the new count (hall-model Req 3.23) and
//    `checkLayoutEntries` has skipped the entries above it (hall-model Req 3.31). The Layout stores
//    the new count with the Rack, so this happens once per change (Req 24.6), and the record names
//    each such Rack with its old and new counts.
// 4. New and displaced Equipment, in the order below. Each item takes a free run of as many
//    consecutive Rack_Slots as its height (Req 3.24, 3.25) in the first of the existing Racks of
//    its allowed Rows, in Row and then Rack position order, that has one; else a new Rack after
//    the last Rack of the first allowed Row with room under Racks_Per_Row; else a new Row after
//    the last Row of the Data_Hall (design choice 6), whose Availability_Zone
//    `newRowAvailabilityZone` gives. Within the Rack, existing or new, the item takes the free run
//    that comes first in the Middle_Out_Order (middle-out.ts; hall-polish Req 24.1, 24.2).
// 5. Where the Layout_Definition lists Rows, each Rack that it does not list and that holds no
//    Equipment goes, and then each Row that it does not list and that holds no Rack (administration
//    Requirement 3, criterion 28; design choice 5).
//
// The order of step 4 makes the new Racks of every Row stand in the order of the positions that
// their Rack_Kinds declare, first, middle, then last, and by Rack_Kind name within one position,
// whichever Racks the Row holds (Req 3.32 to 3.34, 3.36): each item has the Rack_Kind that a new
// Rack for it would have, and the items are placed in the order of that Rack_Kind, then of their
// entity keys. All new Racks of a Rack_Kind are therefore made before any new Rack of a Rack_Kind
// that stands after it, and a Row gains new Racks only at its end. Every iteration runs over Rows
// and Racks in position order and over entities in key order, so equal inputs give equal Layouts
// (Req 3.11; design choice 8).
//
// Each Row and Rack keeps the identifier of the Previous_Layout. A new Row or Rack takes the
// identifier that `rowId` or `rackId` derives from its position, or, where the Data_Hall of the
// Previous_Layout or of this mapping already holds that identifier, from the next higher position
// whose identifier it does not hold, so no identifier names two Rows or Racks of one Data_Hall.
//
// Choices where the requirements are silent:
// - The Data_Halls are those of the Regions in `inventory.regions`, which hold the Region of every
//   entity (Req 2.10), in code-unit order of the Region names. The Previous_Layout's Data_Halls of
//   other Regions go.
// - The Rack_Kind of a new Rack is the first, in the order above, of the Rack_Kinds that hold the
//   Equipment_Kind and have at least as many Rack_Slots as its height. Equipment that leaves a Row
//   outside its allowed Rows takes the Rack_Kind of its previous Rack, where that Rack_Kind is
//   still available and still holds the Equipment_Kind (Req 3.14).
// - Equipment for which no Rack_Kind is available gets no placement: the Host_Servers while
//   `hostsAbsent` is set, which the State_Sync sets only while no Host is reported, and Equipment
//   taller than every Rack_Kind that holds it, which the startup check of Req 9.8 rules out.
// - The Previous_Layout is the mapper's own output, read back from storage. Where it is not valid,
//   the first Row of a position or identifier, the first Rack of a position in a Row or of an
//   identifier in the Data_Hall, and the first placement of an entity or of a Rack_Slot are kept,
//   by position, then Rack_Slot, then entity key; the rest are placed as new.
// - An entity whose key repeats one already in the Inventory is mapped once, as the first.
//
// The Layout_Definition (task 6.3):
// - A Layout_Definition is of one Data_Hall, which it names by Cloud_Connection identifier and
//   Region name, and applies to that Data_Hall only (administration Requirement 3, criterion 17).
//   The input holds at most one per Data_Hall (administration design choice 7); where two name the
//   same Data_Hall, the first applies. Each one's option values apply in its Data_Hall through
//   `withLayoutDefinitionOptions` (Req 3.22), and a Data_Hall without one uses `options` as given.
//   A Layout_Definition of another Cloud_Connection has no effect and gives no record. Where the mapping has no Data_Hall of the named Region, for which
//   the Layout_Mapper creates no Data_Hall (Req 3.1), every entry is recorded as unmatched, because
//   the named Data_Hall holds none of its entities (Req 3.16; administration Requirement 3,
//   criterion 15).
// - The Row at the position of a standing listed Row is the Row of the Previous_Layout at that
//   position, with the listed Availability_Zone, so it keeps its identifier and the Racks that the
//   Layout_Definition does not list. administration Requirement 3, criterion 27 replaces a Rack of
//   another Rack_Kind and states no such rule for a Row. Equipment that the Row's new
//   Availability_Zone leaves outside the entity's allowed Rows moves to a Rack of the same
//   Rack_Kind in an allowed Row (Req 3.14). A listed Row or Rack that the Previous_Layout lacks
//   takes a new identifier, as the Rows and Racks of step 4 do.
// - A Rack of the Previous_Layout at a listed position whose listed Rack stays out of the Layout,
//   such as a Rack of an undeclared Rack_Kind, counts as not listed: nothing replaces it, so it
//   stays, unless step 5 removes it.
// - A Row of the Previous_Layout at the position of a listed Row that goes counts as not listed in
//   the same way: it keeps its Availability_Zone and its Racks, unless step 5 removes them. Were it
//   to take the listed Availability_Zone, its Equipment could move out and leave it empty, and the
//   next mapping would drop it, so mapping a Layout again with the same input would change it
//   (Req 3.11, 3.12).
// - Step 5 applies where the Layout_Definition lists at least one Row, because a Layout_Definition
//   lists Racks only in its listed Rows (layout-definition.ts). A listed Row that goes counts here
//   too: administration Requirement 3, criterion 28 applies where the Layout_Definition lists Rows
//   and Racks, whether or not they stand.
//
// The contract's Layout lists no Components and no Links: the Components of a Data_Hall are those
// of the entities whose Equipment it places (Req 9.13), its Links connect two of those Components
// (Req 9.14), and the hall data assembles them. While no Extension is enabled, no kind is declared,
// so the Layout holds no Rack and no Equipment and thereby no Component and no Link (Req 9.36).
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type Entity,
  type EntityKey,
  type EquipmentPlacement,
  type Inventory,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutOptions,
  type LayoutRePlaced,
  type LayoutSlotCountChange,
  type ProviderId,
  type Rack,
  type RackId,
  type RackPosition,
  type Row,
  type RowId,
} from "@rackwalk/contract";
import { dataHallId, rackId, rowId } from "../core/keys.js";
import type {
  ExtensionRegistry,
  ResolvedDeclaration,
  ResolvedEquipmentKind,
  ResolvedKind,
} from "../extensions/registry.js";
import {
  type AllowedRowsRule,
  allowedRowsRuleOf,
  dataHallAvailabilityZones,
  equipmentKindOf,
  isRowAllowedBy,
  newRowAvailabilityZone,
} from "./allowed-rows.js";
import {
  type AppliedEntry,
  checkLayoutEntries,
  type ListedLayout,
  type ListedRack,
  type ListedRow,
  listedLayoutOf,
  type SkippedEntry,
  unmatchedEntry,
} from "./layout-definition.js";
import { middleOutOrder } from "./middle-out.js";
import { slotCountIn, withLayoutDefinitionOptions } from "./options.js";

// ---------------------------------------------------------------------------------------------
// Input and result
// ---------------------------------------------------------------------------------------------

export type { SkippedEntry } from "./layout-definition.js";

/** The input of `mapLayout` (design.md, "Layout_Mapper (pure)"). */
export interface MapLayoutInput {
  /** The normalized Inventory of one Cloud_Connection. */
  readonly inventory: Inventory;
  /**
   * The Layout_Definitions in effect, at most one per Data_Hall, which administration supplies;
   * empty in hall-model (administration design choice 7).
   */
  readonly layoutDefinitions: readonly LayoutDefinition[];
  /** The stored Layout of the Cloud_Connection; empty `dataHalls` when none is stored (Req 3.20). */
  readonly previousLayout: Layout;
  /**
   * The layout options of the mapping without the Layout_Definition's values, which the mapper
   * applies for the Data_Hall that the Layout_Definition names (Req 3.22).
   */
  readonly options: LayoutOptions;
  /** The enabled declarations, as the Extension_Registry resolves them. */
  readonly declarations: readonly ResolvedDeclaration[];
  /** Set from a full refresh that reports no Host until a Host is reported again (Req 3.35). */
  readonly hostsAbsent: boolean;
  /**
   * The Data_Halls of the Previous_Layout that carry the Middle_Out_Order marker (hall-polish
   * design choice 24). Each other Data_Hall of the Previous_Layout was placed before the
   * Middle_Out_Order, and this mapping re-places it within its Racks (`rePlaceWithinRack`; hall-polish
   * Req 24.5). Absent: every Data_Hall of the Previous_Layout carries the marker, as every Layout of
   * this mapper does. Every Data_Hall of the result carries the marker.
   */
  readonly previousMiddleOut?: ReadonlySet<DataHallId> | undefined;
}

/** The output of `mapLayout`. */
export interface MapLayoutResult {
  readonly layout: Layout;
  /**
   * The Layout_Definition entries skipped, with the unmatched identifiers, in the order of the
   * entries (Req 3.16, 3.17, 3.31).
   */
  readonly skipped: readonly SkippedEntry[];
  /**
   * The Data_Halls that this mapping re-placed because their Previous_Layout lacks the
   * Middle_Out_Order marker or holds a Rack whose Rack_Slot count changed, one record per Data_Hall,
   * in Data_Hall order (hall-polish Req 24.5, 40.3).
   */
  readonly rePlaced: readonly LayoutRePlaced[];
}

// ---------------------------------------------------------------------------------------------
// The state of one mapping
// ---------------------------------------------------------------------------------------------

/** Where the Racks of each position stand among the new Racks of a Row (Req 3.32, 3.33). */
const POSITION_RANK: Readonly<Record<RackPosition, number>> = { first: 0, middle: 1, last: 2 };

/** A Rack_Kind that the Racks of this mapping may have, with its number of Rack_Slots in effect. */
interface RackKindInEffect {
  readonly name: KindName;
  readonly slotCount: number;
  /** The rank of the declared position: first 0, middle 1, last 2. */
  readonly rank: number;
  /** The Equipment_Kinds that the Rack_Kind lists. */
  readonly equipmentKinds: ReadonlySet<KindName>;
}

/** What one mapping reads from its input. */
interface MappingContext {
  readonly kinds: Pick<ExtensionRegistry, "kind">;
  /** Racks_Per_Row in effect, or 0 for a value that is no whole number from 1. */
  readonly racksPerRow: number;
  /** The Rack_Kinds that Racks may have: those declared, less Host_Rack while hosts are absent. */
  readonly rackKinds: ReadonlyMap<KindName, RackKindInEffect>;
  /** The Rack_Kinds that can hold each Equipment_Kind, in new-Rack order, memoized. */
  readonly holders: Map<KindName, readonly RackKindInEffect[]>;
}

/** An entity with Equipment in its Data_Hall. */
interface Placeable {
  readonly key: EntityKey;
  readonly equipmentKind: KindName;
  readonly height: number;
  readonly rule: AllowedRowsRule;
  /** The Rack_Kinds that can hold the Equipment, in new-Rack order; empty when none can. */
  readonly rackKinds: readonly RackKindInEffect[];
}

interface RackState {
  readonly id: RackId;
  readonly position: number;
  readonly kind: RackKindInEffect;
  /** One entry per Rack_Slot, from Rack_Slot 1: 1 where Equipment occupies it. */
  readonly occupied: Uint8Array;
  /** The number of free Rack_Slots. */
  free: number;
  readonly placements: EquipmentPlacement[];
}

interface RowState {
  readonly id: RowId;
  readonly position: number;
  readonly availabilityZone: string | null;
  /** In position order; new Racks are added at the end only. */
  readonly racks: RackState[];
  /**
   * For each placement class, the index of the first Rack that may still hold Equipment of the
   * class. A Rack never gains free Rack_Slots during a mapping, so the index only moves forward.
   */
  readonly cursors: Map<string, number>;
}

interface HallState {
  readonly id: DataHallId;
  /** In position order; new Rows are added at the end only. */
  readonly rows: RowState[];
  /** The Row and Rack identifiers that the Previous_Layout and this mapping hold. */
  readonly usedIds: Set<string>;
}

/** A Rack kept from the Previous_Layout with its Row and its previous form. */
interface KeptRack {
  readonly row: RowState;
  readonly rack: RackState;
  readonly previous: Rack;
}

/** An item of step 4 with the Rack_Kinds it may take. */
interface PendingItem {
  readonly item: Placeable;
  /** The Rack_Kinds that may hold the Equipment, in new-Rack order; the first is that of a new Rack. */
  readonly candidates: readonly [RackKindInEffect, ...RackKindInEffect[]];
  /** Identifies the Equipment_Kind and the candidates, for the cursors of the Rows. */
  readonly classKey: string;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether a value is a whole number from 1, as positions, heights, and slot counts are. */
function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/** New-Rack order: by declared position, then by Rack_Kind name (Req 3.32 to 3.34). */
function compareRackKinds(a: RackKindInEffect, b: RackKindInEffect): number {
  return a.rank - b.rank || compareCodeUnits(a.name, b.name);
}

/** The items with a valid position, in position order; the sort is stable. */
function byPosition<T extends { readonly position: number }>(items: readonly T[]): T[] {
  return items.filter(({ position }) => isCount(position)).sort((a, b) => a.position - b.position);
}

/** The identifier derived from `position`, or from the next higher position whose one is unused. */
function freshId<T extends string>(
  used: Set<string>,
  position: number,
  derive: (position: number) => T,
): T {
  let creation = position;
  let id = derive(creation);
  while (used.has(id)) {
    creation += 1;
    id = derive(creation);
  }
  used.add(id);
  return id;
}

/** What one mapping reads from its input, with `options` in effect for the Data_Hall. */
function contextOf(
  input: Pick<MapLayoutInput, "declarations" | "hostsAbsent">,
  options: LayoutOptions,
): MappingContext {
  const kinds = new Map<KindName, ResolvedKind>();
  const rackKinds = new Map<KindName, RackKindInEffect>();
  for (const declaration of input.declarations) {
    for (const kind of [
      ...declaration.entityKinds,
      ...declaration.equipmentKinds,
      ...declaration.rackKinds,
      ...declaration.componentKinds,
      ...declaration.linkKinds,
      ...declaration.associationKinds,
    ]) {
      kinds.set(kind.name, kind);
    }
    for (const rackKind of declaration.rackKinds) {
      if (input.hostsAbsent && rackKind.name === COMPUTE_KINDS.hostRack) {
        continue;
      }
      const slotCount = slotCountIn(options, rackKind.name) ?? rackKind.slotCount;
      if (!isCount(slotCount)) {
        continue;
      }
      rackKinds.set(rackKind.name, {
        name: rackKind.name,
        slotCount,
        rank: POSITION_RANK[rackKind.position],
        equipmentKinds: new Set(rackKind.decl.equipmentKinds),
      });
    }
  }
  const { racksPerRow } = options;
  return {
    kinds: { kind: (name) => kinds.get(name) },
    racksPerRow: isCount(racksPerRow) ? racksPerRow : 0,
    rackKinds,
    holders: new Map(),
  };
}

/** The Rack_Kinds that can hold Equipment of the kind, in new-Rack order. */
function holdersOf(
  equipment: ResolvedEquipmentKind,
  context: MappingContext,
): readonly RackKindInEffect[] {
  const memoized = context.holders.get(equipment.name);
  if (memoized !== undefined) {
    return memoized;
  }
  const { height } = equipment.decl;
  const holders: RackKindInEffect[] = [];
  if (isCount(height)) {
    for (const name of new Set(equipment.decl.rackKinds)) {
      const rackKind = context.rackKinds.get(name);
      if (rackKind?.equipmentKinds.has(equipment.name) && rackKind.slotCount >= height) {
        holders.push(rackKind);
      }
    }
  }
  holders.sort(compareRackKinds);
  context.holders.set(equipment.name, holders);
  return holders;
}

function placeableOf(
  entity: Entity,
  context: MappingContext,
  zones: readonly string[],
): Placeable | undefined {
  const equipment = equipmentKindOf(entity, context.kinds);
  const rule = allowedRowsRuleOf(entity, context.kinds, zones);
  if (equipment === undefined || rule === undefined) {
    return undefined;
  }
  return {
    key: entity.key,
    equipmentKind: equipment.name,
    height: equipment.decl.height,
    rule,
    rackKinds: holdersOf(equipment, context),
  };
}

// ---------------------------------------------------------------------------------------------
// Rack_Slots
// ---------------------------------------------------------------------------------------------

function newRack(id: RackId, position: number, kind: RackKindInEffect): RackState {
  return {
    id,
    position,
    kind,
    occupied: new Uint8Array(kind.slotCount),
    free: kind.slotCount,
    placements: [],
  };
}

/** Whether Rack_Slots `firstSlot` to `firstSlot + height - 1` lie in the Rack and are all free. */
function isFreeRun(rack: RackState, firstSlot: number, height: number): boolean {
  if (!isCount(firstSlot) || firstSlot + height - 1 > rack.occupied.length) {
    return false;
  }
  for (let slot = firstSlot; slot < firstSlot + height; slot += 1) {
    if (rack.occupied[slot - 1] !== 0) {
      return false;
    }
  }
  return true;
}

/** The Middle_Out_Order of each slot count and height, memoized; the order is pure. */
const middleOutOrders = new Map<string, readonly number[]>();

/** The Middle_Out_Order for a Rack of `slotCount` Rack_Slots and Equipment of `height`. */
function middleOutOrderOf(slotCount: number, height: number): readonly number[] {
  const key = `${slotCount}\u0000${height}`;
  let order = middleOutOrders.get(key);
  if (order === undefined) {
    order = middleOutOrder(slotCount, height);
    middleOutOrders.set(key, order);
  }
  return order;
}

/**
 * The first Rack_Slot of the free run of `height` Rack_Slots that comes first in the
 * Middle_Out_Order (hall-polish Req 24.1), or undefined.
 */
function middleOutFreeRun(rack: RackState, height: number): number | undefined {
  if (rack.free < height) {
    return undefined;
  }
  for (const firstSlot of middleOutOrderOf(rack.occupied.length, height)) {
    if (isFreeRun(rack, firstSlot, height)) {
      return firstSlot;
    }
  }
  return undefined;
}

/** Places the Equipment in the free run from `firstSlot`. */
function place(rack: RackState, item: Placeable, firstSlot: number): void {
  rack.occupied.fill(1, firstSlot - 1, firstSlot - 1 + item.height);
  rack.free -= item.height;
  rack.placements.push({
    entityKey: item.key,
    equipmentKind: item.equipmentKind,
    firstSlot,
    slotSpan: item.height,
  });
}

// ---------------------------------------------------------------------------------------------
// Step 1: Rows and Racks of the Previous_Layout and of the Layout_Definition
// ---------------------------------------------------------------------------------------------

/** The Rows and Racks of a Data_Hall after step 1. */
interface HallStructure {
  readonly hall: HallState;
  /** The Racks kept from the Previous_Layout, in Row and then Rack position order. */
  readonly keptRacks: readonly KeptRack[];
  /** The Rows at the positions of the Layout_Definition's listed Rows that stand in the Layout. */
  readonly listedRows: ReadonlySet<RowState>;
  /** The Rack that stands for each standing listed Rack of the Layout_Definition. */
  readonly listedRacks: ReadonlyMap<ListedRack<RackKindInEffect>, RackState>;
}

/** A listed Rack that stands in the Layout. */
type StandingRack = ListedRack<RackKindInEffect> & { readonly kind: RackKindInEffect };

/** The listed Racks of a listed Row that stand in the Layout, in position order. */
function standingRacksOf(listedRow: ListedRow<RackKindInEffect>): StandingRack[] {
  return [...listedRow.racks.values()]
    .filter((rack): rack is StandingRack => rack.kind !== undefined)
    .sort((a, b) => a.position - b.position);
}

/**
 * Whether a listed Row stands in the Layout: it lists no Rack, or one of its listed Racks stands.
 * A listed Row whose listed Racks all stay out of the Layout goes (administration Req 3.26;
 * Req 3.35) and counts as not listed.
 */
function standsInLayout(listedRow: ListedRow<RackKindInEffect>): boolean {
  return listedRow.racks.size === 0 || standingRacksOf(listedRow).length > 0;
}

/**
 * Step 1: the Rows and Racks of the Previous_Layout that stay, merged with the Rows and Racks that
 * the Layout_Definition lists and that stand, and the kept Racks of the Previous_Layout in order.
 */
function structureOf(
  id: DataHallId,
  previous: DataHall | undefined,
  context: MappingContext,
  listed: ListedLayout<RackKindInEffect> | undefined,
): HallStructure {
  const hall: HallState = { id, rows: [], usedIds: new Set() };
  const keptRacks: KeptRack[] = [];
  const listedRows = new Set<RowState>();
  const listedRacks = new Map<ListedRack<RackKindInEffect>, RackState>();
  // The listed Rows that stand in the Layout and that no Row of the Previous_Layout has taken yet.
  // A listed Row that goes gives no Row its Availability_Zone and keeps no Row in step 5.
  const listedLeft = new Map(
    [...(listed?.rows ?? [])].filter(([, listedRow]) => standsInLayout(listedRow)),
  );

  /** Adds the standing listed Racks that the Row does not hold yet; the Row's Racks in order. */
  const addListedRacks = (row: RowState, listedRow: ListedRow<RackKindInEffect>): void => {
    for (const rack of standingRacksOf(listedRow)) {
      let state = row.racks.find(({ position }) => position === rack.position);
      if (state === undefined) {
        state = newRack(
          freshId(hall.usedIds, rack.position, (creation) => rackId(row.id, creation)),
          rack.position,
          rack.kind,
        );
        row.racks.push(state);
      }
      listedRacks.set(rack, state);
    }
    row.racks.sort((a, b) => a.position - b.position);
  };

  if (previous !== undefined) {
    for (const row of previous.rows) {
      hall.usedIds.add(row.id);
      for (const rack of row.racks) {
        hall.usedIds.add(rack.id);
      }
    }

    const rowPositions = new Set<number>();
    const rowIds = new Set<string>();
    const rackIds = new Set<string>();
    for (const row of byPosition(previous.rows)) {
      if (rowPositions.has(row.position) || rowIds.has(row.id)) {
        continue;
      }
      const listedRow = listedLeft.get(row.position);
      const state: RowState = {
        id: row.id,
        position: row.position,
        availabilityZone:
          listedRow === undefined ? row.availabilityZone : listedRow.availabilityZone,
        racks: [],
        cursors: new Map(),
      };
      // The positions of the Racks kept or replaced; the first Rack of a position counts.
      const rackPositions = new Set<number>();
      for (const rack of byPosition(row.racks)) {
        const kind = context.rackKinds.get(rack.rackKind);
        if (
          kind === undefined ||
          rack.position > context.racksPerRow ||
          rackPositions.has(rack.position) ||
          rackIds.has(rack.id)
        ) {
          continue;
        }
        rackPositions.add(rack.position);
        // A listed Rack of another Rack_Kind replaces the Rack (administration Req 3.27).
        const listedKind = listedRow?.racks.get(rack.position)?.kind;
        if (listedKind !== undefined && listedKind !== kind) {
          continue;
        }
        const rackState = newRack(rack.id, rack.position, kind);
        rackIds.add(rack.id);
        state.racks.push(rackState);
        keptRacks.push({ row: state, rack: rackState, previous: rack });
      }
      if (listedRow !== undefined) {
        addListedRacks(state, listedRow);
      }
      // A Row stays while it holds a Rack (Req 3.35, 9.19), and a listed Row that lists no Rack
      // stays too (administration Req 3.20).
      if (state.racks.length > 0 || listedRow?.racks.size === 0) {
        rowPositions.add(row.position);
        rowIds.add(row.id);
        hall.rows.push(state);
        if (listedRow !== undefined) {
          listedRows.add(state);
          listedLeft.delete(row.position);
        }
      }
    }
  }

  // The standing listed Rows that the Previous_Layout lacks, in position order.
  for (const listedRow of [...listedLeft.values()].sort((a, b) => a.position - b.position)) {
    const state: RowState = {
      id: freshId(hall.usedIds, listedRow.position, (creation) => rowId(id, creation)),
      position: listedRow.position,
      availabilityZone: listedRow.availabilityZone,
      racks: [],
      cursors: new Map(),
    };
    addListedRacks(state, listedRow);
    hall.rows.push(state);
    listedRows.add(state);
  }
  hall.rows.sort((a, b) => a.position - b.position);
  return { hall, keptRacks, listedRows, listedRacks };
}

// ---------------------------------------------------------------------------------------------
// Steps 2 and 3: the Layout_Definition's entries and the Previous_Layout's placements
// ---------------------------------------------------------------------------------------------

/** Step 2: places the Equipment of each applied entry (Req 3.15) and returns the placed entities. */
function placeEntries(
  applied: readonly AppliedEntry<RackKindInEffect, Placeable>[],
  listedRacks: ReadonlyMap<ListedRack<RackKindInEffect>, RackState>,
): ReadonlySet<EntityKey> {
  const placed = new Set<EntityKey>();
  for (const { entry, entity, rack } of applied) {
    const state = listedRacks.get(rack);
    // `checkLayoutEntries` gives Racks that stand and Rack_Slots that are free and in range.
    if (state !== undefined && isFreeRun(state, entry.firstSlot, entity.height)) {
      place(state, entity, entry.firstSlot);
      placed.add(entity.key);
    }
  }
  return placed;
}

/**
 * Step 3: keeps each placement of the Previous_Layout that stays valid (Req 3.12, 3.13, 3.21) and
 * returns the kept entities, the entities that step 2 placed among them, with the Rack_Kind of each
 * entity whose Equipment leaves a Row outside its allowed Rows (Req 3.14).
 */
function keepPlacements(
  keptRacks: readonly KeptRack[],
  placeables: ReadonlyMap<EntityKey, Placeable>,
  placedByEntries: ReadonlySet<EntityKey>,
): {
  readonly kept: ReadonlySet<EntityKey>;
  readonly sameKind: ReadonlyMap<EntityKey, RackKindInEffect>;
} {
  // The Previous_Layout is disregarded for the entities that an entry places (Req 3.21).
  const kept = new Set<EntityKey>(placedByEntries);
  const sameKind = new Map<EntityKey, RackKindInEffect>();
  for (const { row, rack, previous } of keptRacks) {
    const placements = [...previous.placements].sort(
      (a, b) => a.firstSlot - b.firstSlot || compareCodeUnits(a.entityKey, b.entityKey),
    );
    for (const placement of placements) {
      const item = placeables.get(placement.entityKey);
      if (
        item === undefined ||
        kept.has(item.key) ||
        placement.equipmentKind !== item.equipmentKind ||
        placement.slotSpan !== item.height ||
        !item.rackKinds.includes(rack.kind)
      ) {
        continue;
      }
      if (!isRowAllowedBy(item.rule, row)) {
        // Equipment past the in-effect ranges is placed as if absent (Req 3.23), else in a Rack of
        // the same Rack_Kind (Req 3.14).
        const inRange =
          isCount(placement.firstSlot) &&
          placement.firstSlot + item.height - 1 <= rack.kind.slotCount;
        if (inRange && !sameKind.has(item.key)) {
          sameKind.set(item.key, rack.kind);
        }
        continue;
      }
      if (isFreeRun(rack, placement.firstSlot, item.height)) {
        place(rack, item, placement.firstSlot);
        kept.add(item.key);
      }
    }
  }
  return { kept, sameKind };
}

/**
 * Step 3a, the one-time re-placement of a Data_Hall whose Previous_Layout lacks the
 * Middle_Out_Order marker (hall-polish Req 24.5, 24.6; design choice 24). Within one kept Rack, the
 * Equipment items that step 3 kept, which are those that no Layout_Definition entry places, are
 * placed again one by one in the order of their previous first Rack_Slots, each in the free run
 * that comes first in the Middle_Out_Order around the Rack_Slots that step 2's entries take. Every
 * item stays in the Rack, and the Rack keeps its Row and position. Returns how many items took
 * other Rack_Slots.
 *
 * A Rack whose items do not all fit this way, which only Equipment taller than one Rack_Slot can
 * cause (a run that the earlier items leave too short for a later, taller item), keeps its previous
 * placements, so that no item leaves its Rack; the function then returns 0.
 */
function rePlaceWithinRack(rack: RackState, placedByEntries: ReadonlySet<EntityKey>): number {
  const fixed: EquipmentPlacement[] = [];
  const movable: EquipmentPlacement[] = [];
  for (const placement of rack.placements) {
    (placedByEntries.has(placement.entityKey) ? fixed : movable).push(placement);
  }
  if (movable.length === 0) {
    return 0;
  }
  movable.sort((a, b) => a.firstSlot - b.firstSlot || compareCodeUnits(a.entityKey, b.entityKey));

  // A scratch Rack with the entries' Rack_Slots only, filled in the order of the previous slots.
  const scratch = newRack(rack.id, rack.position, rack.kind);
  for (const placement of fixed) {
    scratch.occupied.fill(1, placement.firstSlot - 1, placement.firstSlot - 1 + placement.slotSpan);
    scratch.free -= placement.slotSpan;
  }
  const placed: EquipmentPlacement[] = [];
  for (const placement of movable) {
    const firstSlot = middleOutFreeRun(scratch, placement.slotSpan);
    if (firstSlot === undefined) {
      return 0;
    }
    scratch.occupied.fill(1, firstSlot - 1, firstSlot - 1 + placement.slotSpan);
    scratch.free -= placement.slotSpan;
    placed.push({ ...placement, firstSlot });
  }

  rack.occupied.set(scratch.occupied);
  rack.placements.length = 0;
  rack.placements.push(...fixed, ...placed);
  let moved = 0;
  for (const [index, placement] of placed.entries()) {
    if (placement.firstSlot !== movable[index]?.firstSlot) {
      moved += 1;
    }
  }
  return moved;
}

/**
 * Step 3a for one Data_Hall: re-places within their Racks every kept Rack where `allRacks` is set
 * (the Previous_Layout lacks the Middle_Out_Order marker; hall-polish Req 24.5, first case), and
 * otherwise each kept Rack whose Rack_Slot count in the Previous_Layout differs from the count in
 * effect for its Rack_Kind (Req 24.5, second case; Req 40.3; decisions item 74). A Rack whose count
 * is unchanged is not touched in the second case. Step 3 has already left out the Equipment above
 * the new count, which step 4 places as new (hall-model Req 3.23), and `checkLayoutEntries` has
 * skipped and recorded each entry above it (hall-model Req 3.31), so only the Equipment that keeps
 * its Rack is re-placed here. The Layout stores the new count with each Rack, so the next mapping
 * finds the counts equal and re-places nothing (Req 24.6). Returns the record, or undefined where
 * nothing was re-placed.
 */
function rePlaceKeptRacks(
  connectionId: ConnectionId,
  dataHall: DataHallId,
  keptRacks: readonly KeptRack[],
  placedByEntries: ReadonlySet<EntityKey>,
  allRacks: boolean,
): LayoutRePlaced | undefined {
  const slotCountChanges: LayoutSlotCountChange[] = [];
  let moved = 0;
  for (const { rack, previous } of keptRacks) {
    const changed = previous.slotCount !== rack.kind.slotCount;
    if (changed) {
      slotCountChanges.push({
        rackId: rack.id,
        previousSlotCount: previous.slotCount,
        slotCount: rack.kind.slotCount,
      });
    }
    if (allRacks || changed) {
      moved += rePlaceWithinRack(rack, placedByEntries);
    }
  }
  if (!allRacks && slotCountChanges.length === 0) {
    return undefined;
  }

  const items = `${moved} Equipment ${moved === 1 ? "item" : "items"} took other Rack_Slots in ${moved === 1 ? "its own Rack" : "their own Racks"}`;
  const causes: string[] = [];
  if (allRacks) {
    causes.push(
      `the stored Layout of Data_Hall ${dataHall} was placed before the Middle_Out_Order, so the ` +
        "Layout_Mapper placed its Equipment again from the middle of each Rack, once",
    );
  }
  if (slotCountChanges.length > 0) {
    const racks = slotCountChanges
      .map(
        ({ rackId: changedRack, previousSlotCount, slotCount }) =>
          `${changedRack} from ${previousSlotCount} to ${slotCount}`,
      )
      .join(", ");
    causes.push(
      `the Rack_Slot count of ${slotCountChanges.length === 1 ? "a Rack" : "Racks"} of Data_Hall ${dataHall} changed (${racks}), ` +
        `so the Layout_Mapper placed the Equipment of ${slotCountChanges.length === 1 ? "that Rack" : "each of those Racks"} again from the middle of the new count, once`,
    );
  }
  const text = `${causes.join("; and ")}: ${items}, and no Equipment item changed its Rack.`;
  return {
    kind: "layout-re-placed",
    connectionId,
    dataHall,
    moved,
    ...(slotCountChanges.length > 0 ? { slotCountChanges } : {}),
    problem: `${text.charAt(0).toUpperCase()}${text.slice(1)}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Step 4: new and displaced Equipment
// ---------------------------------------------------------------------------------------------

/** The items of step 4, in new-Rack order of their first candidate, then in entity key order. */
function pendingItems(
  placeables: ReadonlyMap<EntityKey, Placeable>,
  kept: ReadonlySet<EntityKey>,
  sameKind: ReadonlyMap<EntityKey, RackKindInEffect>,
): PendingItem[] {
  const pending: PendingItem[] = [];
  for (const item of placeables.values()) {
    if (kept.has(item.key)) {
      continue;
    }
    const previousKind = sameKind.get(item.key);
    const candidates = previousKind !== undefined ? [previousKind] : item.rackKinds;
    const [first, ...rest] = candidates;
    if (first === undefined) {
      continue;
    }
    pending.push({
      item,
      candidates: [first, ...rest],
      classKey: `${item.equipmentKind}\u0000${previousKind?.name ?? ""}`,
    });
  }
  return pending.sort(
    (a, b) =>
      compareRackKinds(a.candidates[0], b.candidates[0]) ||
      compareCodeUnits(a.item.key, b.item.key),
  );
}

/** Adds a new Rack at the end of the Row. */
function addRack(
  hall: HallState,
  row: RowState,
  position: number,
  kind: RackKindInEffect,
): RackState {
  const rack = newRack(
    freshId(hall.usedIds, position, (creation) => rackId(row.id, creation)),
    position,
    kind,
  );
  row.racks.push(rack);
  return rack;
}

/** Places one item of step 4; false where no Rack can hold it. */
function placeNew(hall: HallState, pending: PendingItem, context: MappingContext): boolean {
  const { item, candidates, classKey } = pending;

  // The first free fit in the existing Racks of an allowed Row.
  for (const row of hall.rows) {
    if (!isRowAllowedBy(item.rule, row)) {
      continue;
    }
    let cursor = row.cursors.get(classKey) ?? 0;
    for (; cursor < row.racks.length; cursor += 1) {
      const rack = row.racks[cursor];
      if (rack === undefined || !candidates.includes(rack.kind)) {
        continue;
      }
      const firstSlot = middleOutFreeRun(rack, item.height);
      if (firstSlot !== undefined) {
        row.cursors.set(classKey, cursor);
        place(rack, item, firstSlot);
        return true;
      }
    }
    row.cursors.set(classKey, cursor);
  }

  // A new Rack after the last Rack of an allowed Row. Its first Equipment item takes the run that
  // comes first in the Middle_Out_Order too (hall-polish Req 24.1). Every candidate holds at least
  // `item.height` Rack_Slots (`holdersOf`), so the order is not empty.
  const [kind] = candidates;
  const newRackSlot = middleOutOrderOf(kind.slotCount, item.height)[0];
  if (newRackSlot === undefined) {
    return false;
  }
  for (const row of hall.rows) {
    const position = (row.racks.at(-1)?.position ?? 0) + 1;
    if (isRowAllowedBy(item.rule, row) && position <= context.racksPerRow) {
      place(addRack(hall, row, position, kind), item, newRackSlot);
      return true;
    }
  }

  // A new Row after the last Row of the Data_Hall (design choice 6).
  if (context.racksPerRow < 1) {
    return false;
  }
  const position = (hall.rows.at(-1)?.position ?? 0) + 1;
  const row: RowState = {
    id: freshId(hall.usedIds, position, (creation) => rowId(hall.id, creation)),
    position,
    availabilityZone: newRowAvailabilityZone(item.rule),
    racks: [],
    cursors: new Map(),
  };
  hall.rows.push(row);
  place(addRack(hall, row, 1, kind), item, newRackSlot);
  return true;
}

// ---------------------------------------------------------------------------------------------
// The mapping
// ---------------------------------------------------------------------------------------------

/** The Rows of the Data_Hall, less what step 5 leaves out where `prune` is set. */
function rowsOf(structure: HallStructure, prune: boolean): Row[] {
  const listedRacks = new Set(structure.listedRacks.values());
  const rows: Row[] = [];
  for (const row of structure.hall.rows) {
    // Step 5 (administration Req 3.28): an unlisted Rack without Equipment goes, and then an
    // unlisted Row without a Rack.
    const racks = prune
      ? row.racks.filter((rack) => rack.placements.length > 0 || listedRacks.has(rack))
      : row.racks;
    if (prune && racks.length === 0 && !structure.listedRows.has(row)) {
      continue;
    }
    rows.push({
      id: row.id,
      position: row.position,
      availabilityZone: row.availabilityZone,
      racks: racks.map((rack) => ({
        id: rack.id,
        position: rack.position,
        rackKind: rack.kind.name,
        slotCount: rack.kind.slotCount,
        placements: rack.placements.sort((a, b) => a.firstSlot - b.firstSlot),
      })),
    });
  }
  return rows;
}

function mapDataHall(
  context: MappingContext,
  inventory: Inventory,
  regionName: string,
  entities: readonly Entity[],
  previous: DataHall | undefined,
  definition: LayoutDefinition | null,
  rePlace: boolean,
): {
  readonly dataHall: DataHall;
  readonly skipped: readonly SkippedEntry[];
  readonly rePlaced: LayoutRePlaced | undefined;
} {
  const id = dataHallId(inventory.connectionId, regionName);
  const zones = dataHallAvailabilityZones(inventory, regionName);
  const placeables = new Map<EntityKey, Placeable>();
  const byProviderId = new Map<ProviderId, Placeable>();
  for (const entity of entities) {
    const item = placeableOf(entity, context, zones);
    if (item !== undefined) {
      placeables.set(item.key, item);
      if (!byProviderId.has(entity.providerId)) {
        byProviderId.set(entity.providerId, item);
      }
    }
  }

  const listed =
    definition === null
      ? undefined
      : listedLayoutOf(definition, context.rackKinds, context.racksPerRow);
  const structure = structureOf(id, previous, context, listed);
  const entries =
    definition === null || listed === undefined
      ? { applied: [], skipped: [] }
      : checkLayoutEntries({
          connectionId: inventory.connectionId,
          dataHall: id,
          entries: definition.entries,
          listed,
          entities: byProviderId,
        });
  const placed = placeEntries(entries.applied, structure.listedRacks);
  const { kept, sameKind } = keepPlacements(structure.keptRacks, placeables, placed);
  // Step 3a: the one-time re-placements, before step 4 places new Equipment around them. Every kept
  // Rack where the Previous_Layout lacks the Middle_Out_Order marker, and each kept Rack whose
  // Rack_Slot count changed (hall-polish Req 24.5, 40.3), is re-placed once in this mapping.
  const rePlaced =
    previous === undefined
      ? undefined
      : rePlaceKeptRacks(inventory.connectionId, id, structure.keptRacks, placed, rePlace);
  for (const pending of pendingItems(placeables, kept, sameKind)) {
    placeNew(structure.hall, pending, context);
  }

  return {
    dataHall: {
      id,
      connectionId: inventory.connectionId,
      regionName,
      rows: rowsOf(structure, listed !== undefined && listed.rows.size > 0),
    },
    skipped: entries.skipped,
    rePlaced,
  };
}

/**
 * The Layout_Definition in effect for a Data_Hall (Req 3.17, 3.22): the first of `definitions` of
 * the Cloud_Connection `connectionId` whose Cloud_Connection identifier and Region name give
 * `dataHall`, or null. `mapLayout` and `racksPerRowOf` both use it, so the mapping and the served
 * Racks_Per_Row cannot disagree (design choice 18).
 */
export function layoutDefinitionFor(
  definitions: readonly LayoutDefinition[],
  connectionId: ConnectionId,
  dataHall: DataHallId,
): LayoutDefinition | null {
  for (const definition of definitions) {
    if (
      definition.connectionId === connectionId &&
      dataHallId(definition.connectionId, definition.regionName) === dataHall
    ) {
      return definition;
    }
  }
  return null;
}

/**
 * Maps the Inventory of one Cloud_Connection to its Layout: one Data_Hall per Region, with the
 * Equipment of every entity of a declared kind with Equipment in Rack_Slots of one Rack of an
 * allowed Row, applying the Layout_Definition of each Data_Hall that has one and keeping the
 * Previous_Layout where it stays valid. The file header describes the steps and the choices.
 */
export function mapLayout(input: MapLayoutInput): MapLayoutResult {
  const context = contextOf(input, input.options);
  const { inventory } = input;

  // Each Layout_Definition applies to the Data_Hall it names, with its option values (Req 3.17,
  // 3.22). The first definition that names a Data_Hall is the one in effect there
  // (`layoutDefinitionFor`); this map holds the same choice for the Data_Halls that the mapping
  // lacks.
  const definitions = new Map<DataHallId, LayoutDefinition>();
  for (const definition of input.layoutDefinitions) {
    if (definition.connectionId !== inventory.connectionId) {
      continue;
    }
    const id = dataHallId(definition.connectionId, definition.regionName);
    if (!definitions.has(id)) {
      definitions.set(id, definition);
    }
  }

  const previousHalls = new Map<DataHallId, DataHall>();
  for (const dataHall of input.previousLayout.dataHalls) {
    if (!previousHalls.has(dataHall.id)) {
      previousHalls.set(dataHall.id, dataHall);
    }
  }

  const entitiesByRegion = new Map<string, Entity[]>();
  const seen = new Set<EntityKey>();
  for (const entity of inventory.entities) {
    if (seen.has(entity.key)) {
      continue;
    }
    seen.add(entity.key);
    const ofRegion = entitiesByRegion.get(entity.region);
    if (ofRegion === undefined) {
      entitiesByRegion.set(entity.region, [entity]);
    } else {
      ofRegion.push(entity);
    }
  }

  const regionNames = [...new Set(inventory.regions.map(({ name }) => name))].sort(
    compareCodeUnits,
  );
  const dataHalls: DataHall[] = [];
  const skipped: SkippedEntry[] = [];
  const rePlaced: LayoutRePlaced[] = [];
  for (const regionName of regionNames) {
    const id = dataHallId(inventory.connectionId, regionName);
    const definition = layoutDefinitionFor(input.layoutDefinitions, inventory.connectionId, id);
    const previous = previousHalls.get(id);
    const result = mapDataHall(
      definition === null
        ? context
        : contextOf(
            input,
            withLayoutDefinitionOptions(input.options, definition, input.declarations),
          ),
      inventory,
      regionName,
      entitiesByRegion.get(regionName) ?? [],
      previous,
      definition,
      previous !== undefined && input.previousMiddleOut?.has(id) === false,
    );
    dataHalls.push(result.dataHall);
    for (const record of result.skipped) {
      skipped.push(record);
    }
    if (result.rePlaced !== undefined) {
      rePlaced.push(result.rePlaced);
    }
  }

  // A Data_Hall that the mapping lacks holds none of the entities (Req 3.16).
  for (const [id, definition] of definitions) {
    if (!dataHalls.some((dataHall) => dataHall.id === id)) {
      for (const entry of definition.entries) {
        skipped.push(unmatchedEntry(inventory.connectionId, id, entry));
      }
    }
  }
  return { layout: { dataHalls }, skipped, rePlaced };
}
