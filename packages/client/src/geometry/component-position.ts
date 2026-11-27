// Component positions: where each Component sits on its Equipment (hall-view design.md, design
// choices 4, 5, and 11; Requirement 10, criteria 1, 7). Pure: no `three`, no DOM.
//
// A Component sits on the face of its Equipment item that its Panel_Face names: the front face or
// the rear face of the Equipment's Rack_Slots (`EquipmentGeometry.frontFace` / `rearFace`). The
// Components of one Equipment item on one face are spread over that face in a grid, in code-unit
// order of their keys, so the position of a Component depends only on the Layout and on which
// Components the Equipment item holds on that face, never on the order in which they arrived.
//
// The grid keeps a margin inside the face and fills it in reading order as a viewer in front of
// the face sees it: left to right along the face's `right`, then top to bottom along `-up`. The
// number of columns follows the face's aspect ratio, so the cells stay close to square: a 1U
// Equipment item with 0.6 by 0.05 m faces puts its Components in one line, a tall Equipment item
// spreads them over several lines. Each position stands `COMPONENT_FACE_OFFSET` off the face along
// its normal, so a Component drawn there is not hidden inside the Rack body.
//
// The positions are computed whether or not the draw set draws the Components (Requirement 10,
// criterion 7), so the Link routes, the draw set, and the picking all read the same positions.
import type { ComponentKey, EntityKey, PanelFace } from "@rackwalk/contract";
import { type DisplayedState, isComponentResolved } from "../state/displayed-state.js";
import type { EquipmentGeometry, HallGeometry } from "./place-hall.js";
import { add3, type PlaneRect, scale3, type Vec3 } from "./vec.js";

/** How far a Component position stands off its Equipment face, along the face normal, in metres. */
export const COMPONENT_FACE_OFFSET = 0.005;
/** The share of the face width that the Component grid spans; the rest is the side margins. */
export const COMPONENT_GRID_WIDTH_SHARE = 0.9;
/** The share of the face height that the Component grid spans; the rest is the top and bottom margins. */
export const COMPONENT_GRID_HEIGHT_SHARE = 0.8;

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

/** The point of `face` at the centre of the given grid cell, `offset` off the face. */
export function cellPoint(
  face: PlaneRect,
  cell: Pick<ComponentCell, "columns" | "rows" | "column" | "row">,
  offset: number = COMPONENT_FACE_OFFSET,
): Vec3 {
  const u = ((cell.column + 0.5) / cell.columns - 0.5) * face.width * COMPONENT_GRID_WIDTH_SHARE;
  const v = (0.5 - (cell.row + 0.5) / cell.rows) * face.height * COMPONENT_GRID_HEIGHT_SHARE;
  return add3(
    add3(face.center, scale3(face.right, u)),
    add3(scale3(face.up, v), scale3(face.normal, offset)),
  );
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
 * unresolved or its entity has no Equipment in the geometry.
 */
export function componentCell(
  geometry: HallGeometry,
  state: DisplayedState,
  componentKey: ComponentKey,
): ComponentCell | undefined {
  const placed = componentFace(geometry, state, componentKey);
  return placed === undefined ? undefined : cellOnFace(state, placed, componentKey);
}

function cellOnFace(
  state: DisplayedState,
  placed: { equipment: EquipmentGeometry; face: PlaneRect; panelFace: PanelFace },
  componentKey: ComponentKey,
): ComponentCell | undefined {
  const keys = faceComponents(state, placed.equipment.entityKey, placed.panelFace);
  const index = keys.indexOf(componentKey);
  if (index < 0) return undefined;
  const { columns, rows } = componentGrid(keys.length, placed.face.width, placed.face.height);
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
 * names, or undefined when the Component is unresolved (`isComponentResolved`) or its entity has
 * no Equipment in the geometry. Deterministic: see the file header.
 */
export function componentPosition(
  geometry: HallGeometry,
  state: DisplayedState,
  componentKey: ComponentKey,
): Vec3 | undefined {
  const placed = componentFace(geometry, state, componentKey);
  if (placed === undefined) return undefined;
  const cell = cellOnFace(state, placed, componentKey);
  return cell === undefined ? undefined : cellPoint(placed.face, cell);
}
