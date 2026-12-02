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
import type { DataHallId, RowId } from "@rackwalk/contract";
import type { HallGeometry, RowPlacement } from "../geometry/place-hall.js";
import { rectContains, type Vec2 } from "../geometry/vec.js";
import { shortRowName } from "../render-model/short-names.js";

/** The kinds of place that the Position_Readout names. */
export type PositionPlaceKind = "cold" | "hot" | "outer" | "end" | "cross" | "above-row" | "none";

export interface PositionReadout {
  dataHall: DataHallId;
  regionName: string;
  place: PositionPlaceKind;
  /** The Short_Row_Names of the Rows beside the camera, in hall order. */
  rows: readonly string[];
}

/** The Rows of one column, near wall first. */
function columnRows(geometry: HallGeometry, column: 0 | 1): RowPlacement[] {
  return [...geometry.rows.values()]
    .filter((row) => row.column === column)
    .sort((a, b) => a.indexInColumn - b.indexInColumn);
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

function byHallOrder(a: RowPlacement, b: RowPlacement): number {
  return a.column - b.column || a.indexInColumn - b.indexInColumn;
}

/** The place kind and the Rows beside the camera at the floor point `p`. */
export function placeOf(
  geometry: HallGeometry,
  p: Vec2,
): { place: PositionPlaceKind; rows: RowId[] } {
  if (!rectContains(geometry.bounds, p)) return { place: "none", rows: [] };
  for (const aisle of geometry.decoration.temperatureAisles) {
    if (rectContains(aisle.rect, p)) return { place: aisle.kind, rows: [...aisle.rows] };
  }
  if (rectContains(geometry.crossAisle, p)) {
    const beside = [...geometry.rows.values()]
      .filter((row) => row.racks.length > 0 && inBand(row, p.z))
      .sort(byHallOrder);
    return { place: "cross", rows: beside.map((row) => row.id) };
  }
  const rows = columnRows(geometry, p.x < geometry.crossAisle.minX ? 0 : 1);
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
  return {
    dataHall: geometry.dataHallId,
    regionName,
    place,
    rows: rows.map((row) => shortRowName(row, geometry.dataHallId)),
  };
}

const PLACE_NAMES: Readonly<Record<Exclude<PositionPlaceKind, "none">, string>> = {
  cold: "Cold aisle",
  hot: "Hot aisle",
  outer: "Outer aisle",
  end: "End aisle",
  cross: "Cross aisle",
  "above-row": "Above",
};

function rowList(rows: readonly string[]): string {
  if (rows.length <= 1) return rows.join("");
  return `${rows.slice(0, -1).join(", ")} and ${rows.at(-1)}`;
}

/** The place part of the readout, such as `Cold aisle between row-1 and row-2`; "" for none. */
export function placeText(readout: PositionReadout): string {
  const { place, rows } = readout;
  if (place === "none") return "";
  const name = PLACE_NAMES[place];
  if (place === "above-row") return `${name} ${rowList(rows)}`;
  if (rows.length === 0) return name;
  const preposition = place === "outer" ? "beside" : place === "end" ? "by" : "between";
  return `${name} ${rows.length === 1 && preposition === "between" ? "by" : preposition} ${rowList(rows)}`;
}

/** The line that the Position_Readout shows: the Region name, then the place. */
export function positionReadoutText(readout: PositionReadout): string {
  const place = placeText(readout);
  return place === "" ? readout.regionName : `${readout.regionName} · ${place}`;
}

/** The text that the Screen_Reader_Live_Region speaks for the `r` key (criterion 15). */
export function positionAnnouncement(readout: PositionReadout): string {
  const place = placeText(readout);
  return place === ""
    ? `Position: ${readout.regionName}.`
    : `Position: ${readout.regionName}, ${place}.`;
}
