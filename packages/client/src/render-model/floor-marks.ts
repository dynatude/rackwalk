// The drawing tables of two floor marks (hall-polish design choices 48, 49, and 50; Requirements
// 44, 45, and 46). Pure: no `three`, no DOM.
//
// The layers that draw the marks (`renderer/decoration-layer.ts` for the Free_Rack_Position
// outlines, `renderer/landing-mark-layer.ts` for the Landing_Mark) and the Legend
// (`overlays/legend-model.ts`) read these same values, so the Legend sample cannot drift from the
// drawing (Requirement 46, criterion 2).
import { HIGHLIGHT_COLOURS } from "./highlight-instances.js";

/** The width of the outline band of a Free_Rack_Position, in metres. */
export const FREE_RACK_OUTLINE_WIDTH = 0.03;
/**
 * The gap between a Free_Rack_Position's footprint edge and its outline band, so neighbouring
 * positions show two outlines, not one double-width line.
 */
export const FREE_RACK_OUTLINE_INSET = 0.02;

/** The inner and outer radius of the Landing_Mark ring, in metres. */
export const LANDING_MARK_INNER_RADIUS = 0.2;
export const LANDING_MARK_OUTER_RADIUS = 0.28;
/** The colour of the Landing_Mark ring: the colour of the Selected_Item highlight. */
export const LANDING_MARK_COLOUR: string = HIGHLIGHT_COLOURS.selected;
