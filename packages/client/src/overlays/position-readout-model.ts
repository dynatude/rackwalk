// The content of the Position_Readout (hall-polish tasks.md, task 21.4; Requirement 10,
// criteria 14 and 15). Pure: no DOM, no timers.
//
// The place where the camera stands comes from the Hall geometry and the camera's floor point,
// checked in this order:
// - inside a `decoration.temperatureAisles` rect: the Cold_Aisle or Hot_Aisle, with the
//   Short_Row_Names of its two Rows;
// - inside `crossAisle`: the cross aisle, with the Rows whose ends it passes (the Rows whose
//   footprint spans the camera's z, near column first);
// - over a Row with its Cooling_Unit (only the Overhead_View lets the camera there): above that Row;
// - inside an aisle segment of one Row only, along the Row's length: the outer aisle beside it;
// - anywhere else in the column: an end aisle, with the Rows whose segments or ends the camera
//   stands by (between the Row ends and the side wall, or past the Racks of a shared aisle);
// - outside the bounds: no place, and the readout names the Region alone.
//
// Before all of these, a Block_Aisle (hall-polish task 45.1, design choice 34): its side part, with
// the Rows whose face looks onto that part and whose x extent holds the camera, or its crossing
// with the cross aisle. `blockAt` names the block or the Block_Aisle at the point, and the readout
// puts that name before the place.
import type { DataHallId, RowId } from "@rackwalk/contract";
import {
  type BlockAisle,
  type BlockPlacement,
  blockOfRow,
  type HallGeometry,
  type HallSide,
  type RowPlacement,
} from "../geometry/place-hall.js";
import { rectContains, type Vec2 } from "../geometry/vec.js";
import { shortRowName } from "../render-model/short-names.js";
import { rowNameWithZone, zoneLabelText } from "../render-model/zone-label.js";

/** The kinds of place that the Position_Readout names. */
export type PositionPlaceKind =
  | "cold"
  | "hot"
  | "outer"
  | "end"
  | "cross"
  | "above-row"
  | "block-aisle"
  | "none";

export interface PositionReadout {
  dataHall: DataHallId;
  regionName: string;
  place: PositionPlaceKind;
  /**
   * The Rows beside the camera, in hall order: each Short_Row_Name with the Zone_Label of its Row
   * beside it, such as `row-3 (westeurope zone 2)` (hall-polish Requirement 41, criterion 6).
   */
  rows: readonly string[];
  /**
   * The block part: `blockText` of a block (`Zone us-east-1d`, `westeurope zone 2`, or
   * `No Availability Zone`), `Block aisle between <block> and <block>` for a Block_Aisle (the block nearer the Hall_Entrance first); null
   * outside the bounds or without Rows.
   */
  block: string | null;
  /** True in the crossing of a Block_Aisle and the cross aisle. */
  crossing: boolean;
}

/** The block or the Block_Aisle at a floor point (design choice 34). */
export type BlockAt =
  | { kind: "block"; block: BlockPlacement }
  | { kind: "block-aisle"; aisle: BlockAisle; crossing: boolean };

/**
 * `Zone <Zone_Label>` for a Zone_Block, the Zone_Label alone where it already holds the word
 * "zone" (`westeurope zone 2`), and `No Availability Zone` for the Regional_Block (hall-polish
 * Requirement 41, criteria 7 and 8; decisions item 105).
 */
export function blockText(block: Pick<BlockPlacement, "zoneLabel">): string {
  return zoneLabelText(block.zoneLabel);
}

/** The distance along the hall (z) from `z` to the Row's footprint. */
function distanceAlong(row: RowPlacement, z: number): number {
  return Math.max(0, row.footprint.minZ - z, z - row.footprint.maxZ);
}

/**
 * The Block_Aisle at `p`, or else the block of the Row nearest `p` along the hall (ties to the
 * lower block index, then the lower `indexInBlock`); null outside the bounds or without Rows.
 */
export function blockAt(geometry: HallGeometry, p: Vec2): BlockAt | null {
  if (!rectContains(geometry.bounds, p)) return null;
  for (const aisle of geometry.blockAisles) {
    if (rectContains(aisle.rect, p)) {
      return { kind: "block-aisle", aisle, crossing: rectContains(aisle.crossing, p) };
    }
  }
  let nearest: { row: RowPlacement; block: BlockPlacement; d: number } | null = null;
  for (const row of geometry.rows.values()) {
    const block = blockOfRow(geometry, row.id);
    if (block === undefined) continue;
    const d = distanceAlong(row, p.z);
    if (
      nearest === null ||
      d < nearest.d ||
      (d === nearest.d &&
        (block.index < nearest.block.index ||
          (block.index === nearest.block.index && row.indexInBlock < nearest.row.indexInBlock)))
    ) {
      nearest = { row, block, d };
    }
  }
  return nearest === null ? null : { kind: "block", block: nearest.block };
}

/** The block part of the readout for a `blockAt` result. */
function blockAtText(geometry: HallGeometry, at: BlockAt): string {
  if (at.kind === "block") return blockText(at.block);
  const [first, second] = at.aisle.between.map((id) => {
    const block = geometry.blocks.find((b) => b.id === id);
    return block === undefined ? "" : blockText(block);
  });
  return `Block aisle between ${first} and ${second}`;
}

/** The index of the block that holds `row`, 0 at the wall behind the Hall_Entrance. */
function blockIndex(geometry: HallGeometry, row: RowPlacement): number {
  return blockOfRow(geometry, row.id)?.index ?? 0;
}

/** The Rows of one side in hall order: block index, then `indexOnSide`. */
function columnRows(geometry: HallGeometry, side: HallSide): RowPlacement[] {
  return [...geometry.rows.values()].filter((row) => row.side === side).sort(byHallOrder(geometry));
}

/** The x extent of a Row with its Cooling_Unit; null for a Row without Racks. */
function rowExtentX(geometry: HallGeometry, row: RowPlacement): readonly [number, number] | null {
  if (row.racks.length === 0) return null;
  const unit = geometry.decoration.coolingUnits.find((u) => u.row === row.id);
  return [
    Math.min(row.footprint.minX, unit?.box.min.x ?? row.footprint.minX),
    Math.max(row.footprint.maxX, unit?.box.max.x ?? row.footprint.maxX),
  ];
}

function withinX(extent: readonly [number, number] | null, x: number): boolean {
  return extent !== null && x >= extent[0] && x <= extent[1];
}

function inBand(row: RowPlacement, z: number): boolean {
  return z >= row.footprint.minZ && z <= row.footprint.maxZ;
}

/** Hall order of Rows: side (near first), then block index, then `indexOnSide`. */
function byHallOrder(geometry: HallGeometry): (a: RowPlacement, b: RowPlacement) => number {
  const side = (row: RowPlacement): number => (row.side === "near" ? 0 : 1);
  return (a, b) =>
    side(a) - side(b) ||
    blockIndex(geometry, a) - blockIndex(geometry, b) ||
    a.indexOnSide - b.indexOnSide;
}

/** The place kind and the Rows beside the camera at the floor point `p`. */
export function placeOf(
  geometry: HallGeometry,
  p: Vec2,
): { place: PositionPlaceKind; rows: RowId[] } {
  if (!rectContains(geometry.bounds, p)) return { place: "none", rows: [] };
  for (const blockAisle of geometry.blockAisles) {
    if (!rectContains(blockAisle.rect, p)) continue;
    if (rectContains(blockAisle.crossing, p)) return { place: "block-aisle", rows: [] };
    const beside = columnRows(geometry, p.x < geometry.crossAisle.minX ? "near" : "far").filter(
      (row) =>
        [row.frontAisle, row.rearAisle].some(
          (segment) => segment.kind === "block" && rectContains(segment.rect, p),
        ) && withinX(rowExtentX(geometry, row), p.x),
    );
    return { place: "block-aisle", rows: beside.map((row) => row.id) };
  }
  for (const aisle of geometry.decoration.temperatureAisles) {
    if (rectContains(aisle.rect, p)) return { place: aisle.kind, rows: [...aisle.rows] };
  }
  if (rectContains(geometry.crossAisle, p)) {
    const beside = [...geometry.rows.values()]
      .filter((row) => row.racks.length > 0 && inBand(row, p.z))
      .sort(byHallOrder(geometry));
    return { place: "cross", rows: beside.map((row) => row.id) };
  }
  const rows = columnRows(geometry, p.x < geometry.crossAisle.minX ? "near" : "far");
  const above = rows.find((row) => inBand(row, p.z) && withinX(rowExtentX(geometry, row), p.x));
  if (above !== undefined) return { place: "above-row", rows: [above.id] };

  const bySegment = rows.filter(
    (row) => rectContains(row.frontAisle.rect, p) || rectContains(row.rearAisle.rect, p),
  );
  const [only] = bySegment;
  if (bySegment.length === 1 && only !== undefined && withinX(rowExtentX(geometry, only), p.x)) {
    return { place: "outer", rows: [only.id] };
  }
  if (bySegment.length > 0) return { place: "end", rows: bySegment.map((row) => row.id) };
  const byEnd = rows.filter((row) => inBand(row, p.z));
  // Past the last Row of a column that holds fewer Rows than the other: open floor by the outer aisle.
  if (byEnd.length === 0) return { place: "outer", rows: [] };
  return { place: "end", rows: byEnd.map((row) => row.id) };
}

/** The Position_Readout of the camera's floor point `p` in the Data_Hall of `geometry`. */
export function positionReadout(
  geometry: HallGeometry,
  p: Vec2,
  regionName: string,
): PositionReadout {
  const { place, rows } = placeOf(geometry, p);
  const at = place === "none" ? null : blockAt(geometry, p);
  return {
    dataHall: geometry.dataHallId,
    regionName,
    place,
    rows: rows.map((row) => {
      const name = shortRowName(row, geometry.dataHallId);
      const placed = geometry.rows.get(row);
      return placed === undefined ? name : rowNameWithZone(name, placed.zoneLabel);
    }),
    block: at === null ? null : blockAtText(geometry, at),
    crossing: at?.kind === "block-aisle" && at.crossing,
  };
}

const PLACE_NAMES: Readonly<Record<Exclude<PositionPlaceKind, "none">, string>> = {
  cold: "Cold aisle",
  hot: "Hot aisle",
  outer: "Outer aisle",
  end: "End aisle",
  cross: "Cross aisle",
  "above-row": "Above",
  "block-aisle": "Block aisle",
};

function rowList(rows: readonly string[]): string {
  if (rows.length <= 1) return rows.join("");
  return `${rows.slice(0, -1).join(", ")} and ${rows.at(-1)}`;
}

/** The place part of the readout, such as `Cold aisle between row-1 and row-2`; "" for none. */
export function placeText(readout: PositionReadout): string {
  const { place, rows } = readout;
  if (place === "none") return "";
  if (place === "block-aisle") {
    if (readout.crossing) return "in the cross aisle";
    return rows.length === 0 ? "" : `by ${rowList(rows)}`;
  }
  const name = PLACE_NAMES[place];
  if (place === "above-row") return `${name} ${rowList(rows)}`;
  if (rows.length === 0) return name;
  const preposition = place === "outer" ? "beside" : place === "end" ? "by" : "between";
  return `${name} ${rows.length === 1 && preposition === "between" ? "by" : preposition} ${rowList(rows)}`;
}

/**
 * The parts after the Region name: the block and the place, or for a Block_Aisle one part, the
 * Block_Aisle with its Rows or its crossing after a comma (design choice 34).
 */
function readoutParts(readout: PositionReadout): string[] {
  const place = placeText(readout);
  if (readout.place === "block-aisle" && readout.block !== null) {
    return [place === "" ? readout.block : `${readout.block}, ${place}`];
  }
  return [readout.block, place].filter((part): part is string => part !== null && part !== "");
}

/** The line that the Position_Readout shows: the Region name, the block, then the place. */
export function positionReadoutText(readout: PositionReadout): string {
  return [readout.regionName, ...readoutParts(readout)].join(" · ");
}

/** The text that the Screen_Reader_Live_Region speaks for the `r` key (criterion 15). */
export function positionAnnouncement(readout: PositionReadout): string {
  return `Position: ${[readout.regionName, ...readoutParts(readout)].join(", ")}.`;
}
