// Component positions: where each Component sits on its Equipment (hall-view design.md, design
// choices 4, 5, and 11; Requirement 10, criteria 1, 7). Pure: no `three`, no DOM.
//
// A Component sits on the face of its Equipment item that its Panel_Face names: the front face or
// the rear face of the Equipment's Rack_Slots (`EquipmentGeometry.frontFace` / `rearFace`). The
// Components of one Equipment item on one face are spread over that face in a grid, in code-unit
// order of their keys, so the position of a Component depends only on the Layout and on which
// Components the Equipment item holds on that face, never on the order in which they arrived.
//
// The grid fills the Component area of the face (`componentArea`, from `faceLayout`): the widest
// part of the face that the plate, Status_LED, icon, VM_Marker, Power_Indicator, face label, and
// shape features leave free, with `COMPONENT_CLEARANCE` around each, inside the edge margins, over
// `COMPONENT_GRID_HEIGHT_SHARE` of the face height. Where nothing is free the area is empty, and
// the Components of that face get no position and are not drawn (hall-polish task 7.2). It fills the area in reading order as a viewer
// in front of the face sees it: left to right along the face's `right`, then top to bottom along
// `-up`. The number of columns follows the area's aspect ratio, so the cells stay close to square:
// on a 1U Equipment item the Components sit in one line, a tall Equipment item spreads them over
// several lines. Every position reader (draw set, marker instances, highlights, picking, Link
// routes) reads the cells through `componentArea`, `cellPoint`, `cellRect`, and `cellAt`. Each position stands `COMPONENT_FACE_OFFSET` off the face along
// its normal, so a Component drawn there is not hidden inside the Rack body.
//
// The positions are computed whether or not the draw set draws the Components (Requirement 10,
// criterion 7), so the Link routes, the draw set, and the picking all read the same positions.
import type { ComponentKey, EntityKey, PanelFace } from "@rackwalk/contract";
import { type DisplayedState, isComponentResolved } from "../state/displayed-state.js";
import {
  COMPONENT_GRID_HEIGHT_SHARE,
  type ComponentArea,
  type ComponentAreaRange,
  DEFAULT_FACE_FURNITURE,
  type FaceFurnitureTable,
  faceLayout,
} from "./face-layout.js";
import type { EquipmentGeometry, HallGeometry } from "./place-hall.js";
import { add3, type PlaneRect, scale3, type Vec3 } from "./vec.js";

/** How far a Component position stands off its Equipment face, along the face normal, in metres. */
export const COMPONENT_FACE_OFFSET = 0.005;
export type { ComponentArea };
export { COMPONENT_GRID_HEIGHT_SHARE };

/** The cell of one Component in the grid of its Equipment face. */
export interface ComponentCell {
  /** The index of the Component among the Components of its Equipment on its face, from 0. */
  index: number;
  /** The number of Components of the Equipment on that face. */
  count: number;
  columns: number;
  rows: number;
  column: number;
  row: number;
}

/**
 * The Components that the entity's Equipment item holds on the face, in code-unit order of their
 * keys: the order that `componentPosition` spreads them in.
 */
export function faceComponents(
  state: DisplayedState,
  entityKey: EntityKey,
  face: PanelFace,
): ComponentKey[] {
  const keys = state.componentsByEntity.get(entityKey);
  if (keys === undefined) return [];
  const onFace: ComponentKey[] = [];
  for (const key of keys) {
    if (state.components.get(key)?.panelFace === face) onFace.push(key);
  }
  return onFace.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The grid of `count` Components on a face of the given width and height: the number of columns
 * that keeps the cells closest to square, at most `count`, and the rows needed to hold them.
 */
export function componentGrid(
  count: number,
  width: number,
  height: number,
): { columns: number; rows: number } {
  if (count <= 0) return { columns: 0, rows: 0 };
  const aspect = height > 0 ? width / height : count;
  const columns = Math.min(count, Math.max(1, Math.ceil(Math.sqrt(count * aspect))));
  return { columns, rows: Math.ceil(count / columns) };
}

type GridCell = Pick<ComponentCell, "columns" | "rows" | "column" | "row">;

// Memo of the Component area ranges: per table, then per kind, face, width, and height; null for
// an empty area.
const areaMemo = new WeakMap<FaceFurnitureTable, Map<string, ComponentAreaRange | null>>();

/**
 * The Component area of the Equipment item's front or rear face: the rectangle that
 * `faceLayout` leaves free of the face furniture, for the geometry's face furniture table
 * (`DEFAULT_FACE_FURNITURE` when none is given), or undefined where the area is empty, so that
 * no Component of that face gets a position. Memoized per table, kind, face, width, and height.
 */
export function componentArea(
  geometry: HallGeometry,
  equipment: EquipmentGeometry,
  face: PanelFace,
): ComponentArea | undefined {
  const table = geometry.options.faceFurniture ?? DEFAULT_FACE_FURNITURE;
  const rect = face === "front" ? equipment.frontFace : equipment.rearFace;
  let byKey = areaMemo.get(table);
  if (byKey === undefined) {
    byKey = new Map();
    areaMemo.set(table, byKey);
  }
  const key = `${equipment.equipmentKind}\u0000${face}\u0000${rect.width}\u0000${rect.height}`;
  let range = byKey.get(key);
  if (range === undefined) {
    range =
      faceLayout(
        { width: rect.width, height: rect.height },
        table.of(equipment.equipmentKind, face),
        table.measure,
      ).area ?? null;
    byKey.set(key, range);
  }
  if (range === null) return undefined;
  return { face: rect, u0: range.u0, u1: range.u1, v0: range.v0, v1: range.v1 };
}

/** The face-local rectangle of the given grid cell of the area. */
export function cellRect(area: ComponentAreaRange, cell: GridCell): ComponentAreaRange {
  const cellWidth = (area.u1 - area.u0) / cell.columns;
  const cellHeight = (area.v1 - area.v0) / cell.rows;
  const u0 = area.u0 + cell.column * cellWidth;
  const v1 = area.v1 - cell.row * cellHeight;
  return { u0, u1: u0 + cellWidth, v0: v1 - cellHeight, v1 };
}

/** The point of the area's face at the centre of the given grid cell, `offset` off the face. */
export function cellPoint(
  area: ComponentArea,
  cell: GridCell,
  offset: number = COMPONENT_FACE_OFFSET,
): Vec3 {
  const u = area.u0 + ((cell.column + 0.5) / cell.columns) * (area.u1 - area.u0);
  const v = area.v1 - ((cell.row + 0.5) / cell.rows) * (area.v1 - area.v0);
  const { face } = area;
  return add3(
    add3(face.center, scale3(face.right, u)),
    add3(scale3(face.up, v), scale3(face.normal, offset)),
  );
}

/**
 * The grid cell of a `columns` × `rows` grid over the area that holds the face-local point (u, v),
 * or undefined when the point is outside the area. The inverse of `cellPoint`. A point on the edge
 * between two cells belongs to the earlier cell, whose Component key comes first in code-unit order;
 * the outer edges belong to the first and last cells.
 */
export function cellAt(
  area: ComponentAreaRange,
  columns: number,
  rows: number,
  u: number,
  v: number,
): { column: number; row: number } | undefined {
  const width = area.u1 - area.u0;
  const height = area.v1 - area.v0;
  if (!(width > 0 && height > 0) || columns <= 0 || rows <= 0) return undefined;
  const column = cellIndex(((u - area.u0) / width) * columns, columns);
  const row = cellIndex(((area.v1 - v) / height) * rows, rows);
  return column === undefined || row === undefined ? undefined : { column, row };
}

function cellIndex(coordinate: number, count: number): number | undefined {
  if (!(coordinate >= 0 && coordinate <= count)) return undefined;
  return Math.max(0, Math.ceil(coordinate) - 1);
}

/** The Equipment geometry and the face of a resolved Component, or undefined. */
export function componentFace(
  geometry: HallGeometry,
  state: DisplayedState,
  componentKey: ComponentKey,
): { equipment: EquipmentGeometry; face: PlaneRect; panelFace: PanelFace } | undefined {
  if (!isComponentResolved(state, componentKey)) return undefined;
  const component = state.components.get(componentKey);
  if (component === undefined) return undefined;
  const equipment = geometry.equipment.get(component.entityKey);
  if (equipment === undefined) return undefined;
  const panelFace = component.panelFace;
  return {
    equipment,
    face: panelFace === "front" ? equipment.frontFace : equipment.rearFace,
    panelFace,
  };
}

/**
 * The grid cell of a resolved Component on its Equipment face, or undefined when the Component is
 * unresolved, its entity has no Equipment in the geometry, or the face's Component area is empty.
 */
export function componentCell(
  geometry: HallGeometry,
  state: DisplayedState,
  componentKey: ComponentKey,
): ComponentCell | undefined {
  const placed = componentFace(geometry, state, componentKey);
  if (placed === undefined) return undefined;
  const area = componentArea(geometry, placed.equipment, placed.panelFace);
  return area === undefined ? undefined : cellOnFace(state, placed, area, componentKey);
}

function cellOnFace(
  state: DisplayedState,
  placed: { equipment: EquipmentGeometry; panelFace: PanelFace },
  area: ComponentAreaRange,
  componentKey: ComponentKey,
): ComponentCell | undefined {
  const keys = faceComponents(state, placed.equipment.entityKey, placed.panelFace);
  const index = keys.indexOf(componentKey);
  if (index < 0) return undefined;
  const { columns, rows } = componentGrid(keys.length, area.u1 - area.u0, area.v1 - area.v0);
  return {
    index,
    count: keys.length,
    columns,
    rows,
    column: index % columns,
    row: Math.floor(index / columns),
  };
}

/**
 * The world position of a Component on its Equipment's front or rear face, as its Panel_Face
 * names, or undefined when the Component is unresolved (`isComponentResolved`), its entity has
 * no Equipment in the geometry, or the face's Component area is empty. Deterministic: see the
 * file header.
 */
export function componentPosition(
  geometry: HallGeometry,
  state: DisplayedState,
  componentKey: ComponentKey,
): Vec3 | undefined {
  const placed = componentFace(geometry, state, componentKey);
  if (placed === undefined) return undefined;
  const area = componentArea(geometry, placed.equipment, placed.panelFace);
  if (area === undefined) return undefined;
  const cell = cellOnFace(state, placed, area, componentKey);
  return cell === undefined ? undefined : cellPoint(area, cell);
}
