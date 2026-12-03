// The Camera_Side_Face of a highlighted Equipment item and the one outline that each Equipment
// item carries (hall-polish tasks.md, task 63.1; design.md, design choice 47; Requirement 42,
// criteria 1 and 2; Requirement 43, criterion 2; decisions items 73, 76, 106, and 107).
// Pure: no `three`, no DOM.
//
// - `cameraSideFace` gives the face of an Equipment item on the camera's side of the plane halfway
//   between the item's front and rear faces. The plane is parallel to both faces, so the choice is
//   the same in the aisles, at the Row ends, and in the Overhead_View, and it changes only where
//   the camera crosses the plane, with no jump elsewhere. A camera on the plane gets the front.
// - `outlineFor` gives at most one of the outlines of Requirement 43, criterion 2, in its order:
//   the heavier Selected_Item highlight, the Selected_Item highlight, the Focus_Outline, and the
//   Hover_Outline. The Association_Highlights, the Selected_Group_Entity member highlights, the
//   Health_Summary highlight, and the Change_Pulse are not outlines of this rule and draw beside it
//   (Requirement 43, criterion 5).
import type { EntityKey } from "@rackwalk/contract";
import type { EquipmentGeometry } from "../geometry/place-hall.js";
import { add3, dot3, scale3, sub3, type Vec3 } from "../geometry/vec.js";
import type { Selection } from "../selection/types.js";
import type { OutlineTarget } from "./highlight-instances.js";

export type CameraSideFace = "front" | "rear";

/**
 * The face of `equipment` on the side of the plane halfway between its faces where the camera
 * lies: "front" where the camera is on the front side or on the plane, else "rear"
 * (Requirement 42, criteria 1 and 2).
 */
export function cameraSideFace(
  equipment: Pick<EquipmentGeometry, "frontFace" | "rearFace">,
  cameraPosition: Vec3,
): CameraSideFace {
  const middle = scale3(add3(equipment.frontFace.center, equipment.rearFace.center), 0.5);
  const side = dot3(sub3(cameraPosition, middle), equipment.frontFace.normal);
  return side >= 0 ? "front" : "rear";
}

/** The one outline of an Equipment item (Requirement 43, criterion 2), or none. */
export type UnitOutline = "selected-heavy" | "selected" | "focus" | "hover";

/**
 * The one outline that the Equipment item `item` carries (Requirement 43, criterion 2):
 * - "selected-heavy" while it is the Selected_Item and one of its faces has keyboard focus with
 *   Keyboard_Focus_Visible set;
 * - "selected" while it is the Selected_Item otherwise, also under the pointer;
 * - "focus" while it is not the Selected_Item and one of its faces has keyboard focus with
 *   Keyboard_Focus_Visible set, also under the pointer;
 * - "hover" while it is under the pointer and none of the above applies;
 * - null otherwise.
 * A Selected_Group_Entity is no Selected_Item, so its members take no selected outline here.
 */
export function outlineFor(
  item: EntityKey,
  pointer: OutlineTarget | null,
  focus: OutlineTarget | null,
  keyboardFocusVisible: boolean,
  selected: Selection,
): UnitOutline | null {
  const isSelected = selected.kind === "item" && selected.key === item;
  const focusShown = keyboardFocusVisible && focus !== null && focus.key === item;
  if (isSelected) return focusShown ? "selected-heavy" : "selected";
  if (focusShown) return "focus";
  if (pointer !== null && pointer.key === item) return "hover";
  return null;
}
