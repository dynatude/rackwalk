// Panel facing (hall-view design.md, "Navigation and picking"): the camera pose that faces the
// Front_Panel or the Rear_Panel of an Equipment item from within Interaction_Distance
// (Requirement 2, criteria 7, 8; Requirement 4, criterion 17; Requirement 5, criterion 9;
// Requirement 9, criterion 12), and the choice of the face that the Next_Issue_Control turns to
// (Requirement 2, criterion 8; Requirement 4, criterion 22). Pure: no `three`, no DOM.
//
// The pose stands in the aisle in front of the face, on the face's normal through the centre of
// the Equipment item, at the eye height, with its heading along the reverse of the normal. It
// stands at the middle of the aisle, and never farther from the face than PANEL_STANDOFF_MAX, so
// the distance from the eye to the centre of the face stays within Interaction_Distance whatever
// the aisle width and the height of the Equipment item. Every face of a Rack borders an aisle at
// least the aisle width deep (place-hall.ts), and the standoff is at least half of the narrowest
// aisle, 0.6 m, so the pose lies in the Walkable_Area and keeps the Camera_Body (0.3 m);
// `clampToWalkable` guards it all the same.
//
// The pose is pitched to aim at the centre of the panel (user decision, bugfix
// `low-equipment-not-visible`), so a panel in a low or a high Rack_Slot lies in the view. With
// the default 2.0 m aisles the standoff is a / 2 = 1.0 m and the aim runs from about −56°
// (Rack_Slot 1 of 48) to about +15° (Rack_Slot 48 of 48), within ±PITCH_LIMIT, so the panel
// centre lies on the view axis; the eye is then about 1.8 m from the panel of Rack_Slot 1. In a 1.2 m aisle the standoff is 0.6 m, and the aim at the lowest panels (down to
// about −69°) is clamped to −60°, where the lower edge of the 60° view is straight down and the
// panel still lies in the view. Every panel-facing move (Go_To_Control, search results, the
// Next_Issue_Control, the Rear_Panel control, the face-the-other-panel key, Tab) takes this pose.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  HealthState,
  ItemKey,
  KindName,
  LinkKey,
  PanelFace,
} from "@rackwalk/contract";
import {
  CAMERA_BODY,
  clampPitch,
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  type Pose,
} from "../geometry/place-hall.js";
import { headingOf, vec2, vec3 } from "../geometry/vec.js";
import {
  type DisplayedState,
  isComponentResolved,
  isEquipmentResolved,
} from "../state/displayed-state.js";

/** The default Interaction_Distance, in metres at real-world scale (product glossary). */
export const INTERACTION_DISTANCE = 3;

/**
 * The farthest that a panel pose stands from the face; in aisles of 3.0 m or wider the pose
 * stands at this distance, and in the default 2.0 m aisles at a / 2 = 1.0 m. With the eye at
 * 1.6 m and the face centre between 0 m and 2 m, the eye is then at most hypot(1.5, 1.6) ≈ 2.19 m from the face centre, within Interaction_Distance, and
 * the aim at the face centre is at most atan(1.6 / 1.5) ≈ 46.8° down, within ±PITCH_LIMIT.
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
    CAMERA_BODY,
  );
  const horizontal = Math.hypot(panel.center.x - floor.x, panel.center.z - floor.z);
  return {
    position: vec3(floor.x, EYE_HEIGHT, floor.z),
    heading: headingOf({ x: -panel.normal.x, z: -panel.normal.z }),
    pitch: clampPitch(Math.atan2(panel.center.y - EYE_HEIGHT, horizontal)),
  };
}

/**
 * The Equipment item and the face that a camera move to the Hall_Item faces, as the Go_To_Control
 * of the Association_Panel faces it (Requirement 5, criterion 9): the Front_Panel of an Equipment
 * item, the panel of a Component's Panel_Face on its Equipment, and for a Link that of its first
 * resolved Component; undefined where the state cannot place the item. The Off_Screen_Cues and
 * the Floor_Guide use it (hall-polish task 20.3).
 */
export function panelTargetOf(
  state: DisplayedState,
  key: ItemKey,
): { equipment: EntityKey; face: PanelFace } | undefined {
  if (state.placements.has(key as EntityKey)) {
    return isEquipmentResolved(state, key as EntityKey)
      ? { equipment: key as EntityKey, face: "front" }
      : undefined;
  }
  const componentTarget = (
    c: ComponentKey,
  ): { equipment: EntityKey; face: PanelFace } | undefined => {
    const component = state.components.get(c);
    if (component === undefined || !isComponentResolved(state, c)) return undefined;
    if (!isEquipmentResolved(state, component.entityKey)) return undefined;
    return {
      equipment: component.entityKey,
      face: component.panelFace === "rear" ? "rear" : "front",
    };
  };
  if (state.components.has(key as ComponentKey)) return componentTarget(key as ComponentKey);
  const link = state.links.get(key as LinkKey);
  if (link === undefined) return undefined;
  return componentTarget(link.endpoints[0]) ?? componentTarget(link.endpoints[1]);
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
