// Re-placing the changed Rows of a Data_Hall after a State_Sync update (hall-view design.md, design
// choices 4 and 25; tasks.md, task 15.6; Requirement 6, criteria 1 and 2; Requirement 8,
// criterion 3). Pure: no `three`, no DOM, and the inputs are never changed.
//
// `placeHall` places a whole Data_Hall, and most of its work is the Equipment: up to 65,000 items
// at the scale target against about 1,100 Racks and 55 Rows. `rePlaceHall(previous, dataHall,
// changed)` returns geometry that equals `placeHall(dataHall, options)` while it places again only
// the Equipment of the Rows that changed:
//
// 1. The named Rows are placed again with their Equipment: the Rows of `changed.rows`, and the Rows
//    that hold a Rack of `changed.racks` now or held one in `previous`.
// 2. Every other Row is placed again without its Equipment, by `placeHall` over a copy of the
//    Layout whose unnamed Racks hold no placements; a Row's and its Racks' placements do not
//    depend on the Equipment, but for the Racks' `blankingSlots`, which are taken again from the
//    Layout's placements (`withLayoutBlanking`); the Rack_Core (`core`) is carried with the rest
//    of the Rack placement, as it does not depend on the Equipment. Such a Row keeps its previous Equipment geometry when its Row and
//    Rack placements equal the previous ones and every placement of its Racks matches the previous
//    Equipment geometry (Rack, Equipment_Kind, first Rack_Slot, and height in Rack_Slots), from
//    which the Equipment geometry follows. A Row that fails the check is placed again with its
//    Equipment in a second pass. The check finds every Row that a change moves, with no case of
//    its own for the blocks. A Row added to block b leaves the blocks before b in place, and b
//    keeps its index; when the Row changes L_b, every later block moves by one translation. A new
//    Zone_Block that makes ceil(k / 2) grow can also move one Zone_Block from beyond the
//    Regional_Block to before it (decisions item 45). Each side is W Racks wide, the longest
//    Row rounded up to a multiple of 5 (hall-polish design choice 48): a change that moves W
//    moves the cross aisle, the far wall, and every Row, which the check finds, and reports
//    `frameMoved`. A change of `options.racksPerRow` changes where the Free_Rack_Positions stop,
//    which is Decoration and so also reports `frameMoved`.
// 3. Each Row, Rack, Equipment, and frame value that equals its previous one by value is the
//    previous object, so readers that compare identity (the Component instances compare
//    `geometry.equipment.get(key)` with the one they were built from) keep their work, and a change
//    that moves nothing returns `previous` itself.
//
// The result therefore does not rely on `changed` naming every change: a named Row only skips the
// check of step 2. The `moved...` sets name exactly the Rows, Racks, and Equipment items whose
// placement was added, removed, or differs from `previous`, which the Hall_Renderer rebuilds.
import type { DataHall, EntityKey, Rack, RackId, RowId } from "@rackwalk/contract";
import {
  blankingSlotsOf,
  type GeometryOptions,
  type HallGeometry,
  placeHall,
  type TraySegment,
} from "./place-hall.js";

/** What a change set names of the Layout (`HallChangeSet.rows` and `HallChangeSet.racks`). */
export interface PlacementChanges {
  readonly rows: Iterable<RowId>;
  readonly racks: Iterable<RackId>;
}

export interface RePlacedHall {
  /** Equals `placeHall(dataHall, options)`; `previous` itself when nothing moved. */
  geometry: HallGeometry;
  /**
   * Whether W, the walls, the cross aisle, the cross tray, the Hall_Entrance, the options, or the
   * Decoration (with the outlines of the Free_Rack_Positions) moved.
   */
  frameMoved: boolean;
  /** Rows placed, removed, or whose placement differs from `previous`. */
  movedRows: Set<RowId>;
  /** Racks placed, removed, or whose placement differs from `previous`. */
  movedRacks: Set<RackId>;
  /** Equipment items placed, removed, or whose geometry differs from `previous`. */
  movedEquipment: Set<EntityKey>;
}

/**
 * Places `dataHall` again after a change (see the file header). Without a `previous` geometry of
 * the same Data_Hall, everything is placed and moved. The options default to those of `previous`.
 */
export function rePlaceHall(
  previous: HallGeometry | null,
  dataHall: DataHall,
  changed: PlacementChanges,
  options: Partial<GeometryOptions> = previous?.options ?? {},
): RePlacedHall {
  const prev = previous !== null && previous.dataHallId === dataHall.id ? previous : null;
  const layoutRacks = new Map<RackId, { rack: Rack; row: RowId }>();
  for (const row of dataHall.rows) {
    for (const rack of row.racks) layoutRacks.set(rack.id, { rack, row: row.id });
  }

  // The Rows placed with their Equipment: the named ones, or all without a previous geometry.
  const withEquipment = new Set<RowId>();
  if (prev === null) {
    for (const row of dataHall.rows) withEquipment.add(row.id);
  } else {
    for (const id of changed.rows) withEquipment.add(id);
    for (const id of changed.racks) {
      const now = layoutRacks.get(id)?.row;
      const before = prev.racks.get(id)?.row;
      if (now !== undefined) withEquipment.add(now);
      if (before !== undefined) withEquipment.add(before);
    }
  }

  let placed = withLayoutBlanking(
    placeHall(withoutEquipment(dataHall, withEquipment), options),
    layoutRacks,
    withEquipment,
  );
  if (prev !== null) {
    const shifted = dataHall.rows.filter(
      (row) => !withEquipment.has(row.id) && !keepsEquipment(prev, placed, row.id, row.racks),
    );
    if (shifted.length > 0) {
      for (const row of shifted) withEquipment.add(row.id);
      placed = withLayoutBlanking(
        placeHall(withoutEquipment(dataHall, withEquipment), options),
        layoutRacks,
        withEquipment,
      );
    }
  }

  const movedRows = new Set<RowId>();
  const movedRacks = new Set<RackId>();
  const movedEquipment = new Set<EntityKey>();
  const rows: HallGeometry["rows"] = new Map();
  const racks: HallGeometry["racks"] = new Map();
  const equipment: HallGeometry["equipment"] = new Map();
  const aisles: HallGeometry["aisles"] = [];
  // A Row's obstacle takes in its Cooling_Unit and does not depend on the Equipment.
  const obstacles: HallGeometry["obstacles"] = placed.obstacles;
  const cableTrays: TraySegment[] = [];

  // In the order that `placeHall` fills its maps and lists.
  for (const [rowId, after] of placed.rows) {
    const row = reuse(prev?.rows.get(rowId), after, movedRows, rowId);
    rows.set(rowId, row);
    aisles.push(row.frontAisle, row.rearAisle);
    cableTrays.push(row.tray);
    const kept = prev !== null && !withEquipment.has(rowId);
    for (const rackId of row.racks) {
      const rackAfter = placed.racks.get(rackId);
      if (rackAfter === undefined) continue;
      racks.set(rackId, reuse(prev?.racks.get(rackId), rackAfter, movedRacks, rackId));
      for (const { entityKey } of layoutRacks.get(rackId)?.rack.placements ?? []) {
        const before = prev?.equipment.get(entityKey);
        const geometry = kept
          ? before
          : reuseOptional(before, placed.equipment.get(entityKey), movedEquipment, entityKey);
        if (geometry !== undefined) equipment.set(entityKey, geometry);
      }
    }
  }

  const frame = { moved: prev === null };
  const crossAfter = placed.cableTrays.find((tray) => tray.kind === "cross");
  const crossBefore = prev?.cableTrays.find((tray) => tray.kind === "cross");
  if (crossAfter !== undefined) cableTrays.push(reuseFrame(crossBefore, crossAfter, frame));
  else if (crossBefore !== undefined) frame.moved = true;
  const geometry: HallGeometry = {
    dataHallId: placed.dataHallId,
    options: reuseOptions(prev?.options, placed.options, frame),
    // A change of W moves the cross aisle, the far wall, and every Row (design choice 48).
    sideRacks: reuseFrame(prev?.sideRacks, placed.sideRacks, frame),
    bounds: reuseFrame(prev?.bounds, placed.bounds, frame),
    entrance: reuseFrame(prev?.entrance, placed.entrance, frame),
    aisles,
    crossAisle: reuseFrame(prev?.crossAisle, placed.crossAisle, frame),
    // The blocks follow from the Rows, which the moved sets above already track.
    blocks: reuseIfSame(prev?.blocks, placed.blocks),
    blockAisles: reuseIfSame(prev?.blockAisles, placed.blockAisles),
    obstacles,
    racks,
    rows,
    equipment,
    cableTrays,
    // The Decoration follows from the Rows and Racks, not from the Equipment.
    decoration: reuseFrame(prev?.decoration, placed.decoration, frame),
  };

  if (prev !== null) {
    for (const id of prev.rows.keys()) if (!rows.has(id)) movedRows.add(id);
    for (const id of prev.racks.keys()) if (!racks.has(id)) movedRacks.add(id);
    for (const key of prev.equipment.keys()) if (!equipment.has(key)) movedEquipment.add(key);
  }
  const nothingMoved =
    prev !== null &&
    !frame.moved &&
    movedRows.size === 0 &&
    movedRacks.size === 0 &&
    movedEquipment.size === 0;
  return {
    geometry: nothingMoved ? prev : geometry,
    frameMoved: frame.moved,
    movedRows,
    movedRacks,
    movedEquipment,
  };
}

/** The Layout with no placements in the Racks of the Rows outside `keep`. */
function withoutEquipment(dataHall: DataHall, keep: ReadonlySet<RowId>): DataHall {
  if (dataHall.rows.every((row) => keep.has(row.id))) return dataHall;
  return {
    ...dataHall,
    rows: dataHall.rows.map((row) =>
      keep.has(row.id)
        ? row
        : {
            ...row,
            racks: row.racks.map((rack) =>
              rack.placements.length === 0 ? rack : { ...rack, placements: [] },
            ),
          },
    ),
  };
}

/**
 * `placed` with the `blankingSlots` of the Racks of the Rows outside `keep` taken from their
 * placements in the Layout: `withoutEquipment` emptied those Racks, so `placeHall` gave them a
 * Blanking_Panel in every Rack_Slot. Every other field of a Rack placement does not depend on the
 * Equipment.
 */
function withLayoutBlanking(
  placed: HallGeometry,
  layoutRacks: ReadonlyMap<RackId, { rack: Rack; row: RowId }>,
  keep: ReadonlySet<RowId>,
): HallGeometry {
  let racks: HallGeometry["racks"] | null = null;
  for (const [id, placement] of placed.racks) {
    const layout = layoutRacks.get(id);
    if (layout === undefined || keep.has(layout.row) || layout.rack.placements.length === 0) {
      continue;
    }
    racks ??= new Map(placed.racks);
    racks.set(id, { ...placement, blankingSlots: blankingSlotsOf(layout.rack) });
  }
  return racks === null ? placed : { ...placed, racks };
}

/**
 * Whether the Row keeps its previous Equipment geometry: its Row and Rack placements equal the
 * previous ones, and each placement of its Racks matches the previous Equipment geometry.
 */
function keepsEquipment(
  prev: HallGeometry,
  placed: HallGeometry,
  rowId: RowId,
  rowRacks: readonly Rack[],
): boolean {
  if (!sameData(prev.rows.get(rowId), placed.rows.get(rowId))) return false;
  for (const rack of rowRacks) {
    const before = prev.racks.get(rack.id);
    if (before === undefined || !sameData(before, placed.racks.get(rack.id))) return false;
    for (const p of rack.placements) {
      const e = prev.equipment.get(p.entityKey);
      if (
        e === undefined ||
        e.rack !== rack.id ||
        e.equipmentKind !== p.equipmentKind ||
        e.firstSlot !== p.firstSlot ||
        e.slotSpan !== p.slotSpan
      ) {
        return false;
      }
    }
  }
  return true;
}

/** `before` when it equals `after` by value; otherwise `after`, with `key` added to `moved`. */
function reuse<K, T>(before: T | undefined, after: T, moved: Set<K>, key: K): T {
  if (before !== undefined && sameData(before, after)) return before;
  moved.add(key);
  return after;
}

function reuseOptional<K, T>(
  before: T | undefined,
  after: T | undefined,
  moved: Set<K>,
  key: K,
): T | undefined {
  return after === undefined ? undefined : reuse(before, after, moved, key);
}

/**
 * `reuseFrame` for the options, with the face furniture table compared by identity: a table
 * keeps its data in closures and `Map`s, which `sameData` cannot see, so two different tables
 * would compare equal by value.
 */
function reuseOptions(
  before: GeometryOptions | undefined,
  after: GeometryOptions,
  frame: { moved: boolean },
): GeometryOptions {
  if (before !== undefined && before.faceFurniture !== after.faceFurniture) {
    frame.moved = true;
    return after;
  }
  return reuseFrame(before, after, frame);
}

function reuseIfSame<T>(before: T | undefined, after: T): T {
  return before !== undefined && sameData(before, after) ? before : after;
}

function reuseFrame<T>(before: T | undefined, after: T, frame: { moved: boolean }): T {
  if (before !== undefined && sameData(before, after)) return before;
  frame.moved = true;
  return after;
}

/**
 * Whether two values of plain geometry data are equal: numbers by `Object.is`, arrays element by
 * element, and objects key by key.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  for (const key of ka) {
    if (!Object.hasOwn(rb, key) || !sameData(ra[key], rb[key])) return false;
  }
  return true;
}
