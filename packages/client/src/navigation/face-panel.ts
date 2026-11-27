// Panel facing (hall-view design.md, "Navigation and picking"): the camera pose that faces the
// Front_Panel or the Rear_Panel of an Equipment item from within Interaction_Distance
// (Requirement 2, criteria 7, 8; Requirement 4, criterion 17; Requirement 5, criterion 9;
// Requirement 9, criterion 12), and the choice of the face that the Next_Issue_Control turns to
// (Requirement 2, criterion 8; Requirement 4, criterion 22). Pure: no `three`, no DOM.
//
// The pose stands in the aisle in front of the face, on the face's normal through the centre of
// the Equipment item, at the eye height, and looks along the reverse of the normal. It stands at
// the middle of the aisle, and never farther from the face than PANEL_STANDOFF_MAX, so the
// distance from the eye to the centre of the face stays within Interaction_Distance whatever the
// aisle width and the height of the Equipment item. Every face of a Rack borders an aisle at least
// the aisle width deep (place-hall.ts), so the pose lies in the Walkable_Area; `clampToWalkable`
// guards it all the same.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthState,
  KindName,
  PanelFace,
} from "@rackwalk/contract";
import {
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  type Pose,
} from "../geometry/place-hall.js";
import { headingOf, vec2, vec3 } from "../geometry/vec.js";
import { type DisplayedState, isComponentResolved } from "../state/displayed-state.js";

/** The default Interaction_Distance, in metres at real-world scale (product glossary). */
export const INTERACTION_DISTANCE = 3;

/**
 * The farthest that a panel pose stands from the face. With the eye at 1.6 m and the face centre
 * between 0 m and 2 m, the eye is then at most hypot(1.5, 1.6) ≈ 2.19 m from the face centre.
 */
export const PANEL_STANDOFF_MAX = 1.5;

/**
 * The camera pose that faces the Front_Panel (`face` "front") or the Rear_Panel (`face` "rear")
 * of the Equipment item of the entity, or undefined when the geometry places no such Equipment.
 */
export function facePanel(
  geometry: HallGeometry,
  equipment: EntityKey,
  face: PanelFace,
): Pose | undefined {
  const placed = geometry.equipment.get(equipment);
  if (placed === undefined) return undefined;
  const panel = face === "front" ? placed.frontFace : placed.rearFace;
  const standoff = Math.min(geometry.options.aisleWidth / 2, PANEL_STANDOFF_MAX);
  const floor = clampToWalkable(
    geometry,
    vec2(panel.center.x + panel.normal.x * standoff, panel.center.z + panel.normal.z * standoff),
  );
  return {
    position: vec3(floor.x, EYE_HEIGHT, floor.z),
    heading: headingOf({ x: -panel.normal.x, z: -panel.normal.z }),
  };
}

/**
 * The face that the Navigation_Controller turns to for the Equipment item of the entity
 * (Requirement 2, criterion 8): the Rear_Panel exactly when a Component whose Panel_Face is rear
 * determines the Equipment item's Health_State, and the Front_Panel otherwise.
 *
 * As the Introduction of requirements.md defines it, a rear Component determines the Health_State
 * when it counts toward the Equipment (its Component_Kind's `countsTowardEquipment`) and has the
 * Equipment item's Health_State, and neither the entity that the Equipment represents nor any
 * counted front Component has that Health_State. The answer reads neither the View_Layers nor the
 * draw set, so it is the same whichever View_Layers are on (Requirement 4, criterion 22).
 */
export function whichFace(
  state: DisplayedState,
  decls: readonly ExtensionDeclarationPublic[],
  equipment: EntityKey,
): PanelFace {
  const equipmentState = state.health.equipment[equipment]?.state;
  if (equipmentState === undefined) return "front";
  if (state.health.items[equipment]?.state === equipmentState) return "front";

  const counted = countedKinds(decls);
  let rear = false;
  for (const key of state.componentsByEntity.get(equipment) ?? []) {
    if (!countsWithState(state, counted, key, equipmentState)) continue;
    const component = state.components.get(key);
    if (component?.panelFace === "front") return "front";
    rear = true;
  }
  return rear ? "rear" : "front";
}

/** The Component_Kinds whose Components count toward their Equipment. */
function countedKinds(decls: readonly ExtensionDeclarationPublic[]): Set<KindName> {
  const kinds = new Set<KindName>();
  for (const decl of decls) {
    for (const kind of decl.componentKinds) {
      if (kind.countsTowardEquipment) kinds.add(kind.name);
    }
  }
  return kinds;
}

/** Whether the Component is resolved, counts toward its Equipment, and has the Health_State. */
function countsWithState(
  state: DisplayedState,
  counted: ReadonlySet<KindName>,
  key: ComponentKey,
  health: HealthState,
): boolean {
  const component = state.components.get(key);
  return (
    component !== undefined &&
    isComponentResolved(state, key) &&
    counted.has(component.kind) &&
    state.health.items[key]?.state === health
  );
}
