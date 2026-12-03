// Hall geometry: the pure mapping from a Data_Hall Layout to world coordinates (hall-view
// design.md, design choices 4, 11, and 12). Pure: no `three`, no DOM. The world frame and the
// heading convention are described in `vec.ts`.
//
// Arrangement (design choices 11, 29, 30, and 31):
// - Rows run along x. `assignBlocks` groups the Rows into blocks: one Zone_Block per
//   Availability_Zone and one Regional_Block for the Rows without one. The blocks follow one
//   another along +z in hall order from the wall behind the Hall_Entrance, starting at z = a,
//   with a Block_Aisle of 1.5 a (`BLOCK_AISLE_FACTOR`) between each two. a is the aisle width
//   (DEFAULT_AISLE_WIDTH, 2.0 m, unless the options set another width; options below the 1.2 m
//   minimum are raised to 1.2 m), so each Block_Aisle is 3.0 m wide at the default (hall-view
//   Requirement 11, criterion 8, in the proposed wording of hall-polish decisions item 114). An
//   outer aisle of width a lies before the first block and after the last, at the walls.
// - One cross aisle of width c runs along z through every block, from wall to wall. Each side of
//   it is S = a + 0.6 + 0.6 W wide, where W is the longest Row's Rack count rounded up to a
//   multiple of 5 and at least 5 (hall-polish design choice 48), so the cross aisle and the side
//   walls stand where W, a, and c put them.
// - Row i of a block (from 0, in position order) stands on the near side (smaller x) when i is
//   even and on the far side when i is odd, at index j = floor(i / 2) on its side, in the z band
//   from z_b + j (1.0 + a) to that plus 1.0. It faces -z when j is even and +z when j is odd, so
//   neighbouring Rows on one side of one block share a front-to-front or a back-to-back aisle.
// - Racks stand side by side along +x in `position` order, 0.6 m wide, 1.0 m deep, 2.0 m tall.
//   Every Row's inner end is at the cross aisle; its Cooling_Unit stands at its outer end, and an
//   end aisle of a + 0.6 (W - r) lies between it and the side wall. The Free_Rack_Positions of
//   a Row with Racks lie in that end aisle, from the Cooling_Unit's outer face outward, up to the
//   lesser of W and Racks_Per_Row (`Decoration.freeRackPositions`).
// - Each Rack is a Rack_Frame (hall-polish design.md, design choices 3 and 11; `RACK_FRAME`):
//   side panels, a fitting channel and a post at each side of the front and the rear, a plinth of
//   0.08 m, and a top cap from 1.88 m to 2.0 m. The Rack's `frontFace` and `rearFace` stay on the
//   outer plane of the posts, the footprint edge.
// - Rack_Slot 1 is at the bottom of the Rack_Slots; the Rack_Slots fill the 1.80 m from the plinth
//   top (0.08 m) to the top-cap bottom (1.88 m), each 1.80 / slotCount m tall.
// - Each Equipment item is a box between the posts with 2 mm at each side (0.480 m wide), 16 mm
//   behind the outer plane at the front and the rear, with 2 mm off each end of its Rack_Slots,
//   so 4 mm lie between neighbouring boxes. Its `frontFace` and `rearFace` lie on its own box
//   planes, as wide as the box.
// - The Rack_Core (`RackPlacement.core`; design choice 41) fills the space between the posts'
//   inner edges, the plinth top, the top-cap bottom, and the front and rear planes of the
//   Equipment boxes, so the gaps around the units show it and nothing behind the Rack.
// - The rear fitting channels hold a cable manager (at the rear opening) and a power strip (in
//   front of it); `cableManagerLanes` gives the riser lanes of the front and rear channels.
// - Nothing of a Rack but the Rack_Beacon rises above 2.0 m (decisions item 16).
// - A Rack_Beacon is a mast of radius 0.075 m on the centre of the Rack top, from 2.0 m to 2.6 m,
//   with its light band from 2.45 m to 2.6 m.
// - Cable_Trays have their bottom at 2.8 m. One tray runs along each Row, over the Row's centre
//   line, from the Row's outer end to the spine (the centre of the cross aisle); one cross tray
//   runs along the spine through every block and Block_Aisle and joins the trays of every Row.
// - A Row sign hangs on each end face of a Row, centred at the eye height of 1.6 m; at the outer
//   end of a Row with Racks, on the end face of its Cooling_Unit.
// - Decoration (hall-polish design choices 7 and 12; decisions items 27 and 28): a Cooling_Unit,
//   0.6 m long, as deep as the Row, and 1.9 m tall, stands at the outer end of each Row with
//   Racks (the smaller x on the near side, the larger x on the far side). Each side's width S
//   includes its length, so the end aisle is at least a wide, and each Row's obstacle takes in
//   its Cooling_Unit. The walls stand outside the bounds, the ceiling is at
//   3.4 m, the door is in the near wall on the Hall_Entrance's line, a Light_Fixture runs at 3.1 m
//   along the centre line of every front, rear, outer, and cross aisle, and an aisle sign with its
//   lower edge at 2.7 m hangs above each end of each Cold_Aisle (a front aisle between two Rows)
//   and Hot_Aisle (a rear aisle between two Rows).
//
// Walkable_Area: the floor inside `bounds` (the walls) and outside the footprints of the Rows
// (`obstacles`), edges included. placeHall keeps every footprint at least the aisle width away
// from every wall and from every other footprint, which is what makes `clampToWalkable` exact and
// keeps the Walkable_Area connected, so every aisle is reachable from the Hall_Entrance. The
// camera keeps the Camera_Body (`CAMERA_BODY`, 0.3 m) inside it: `isWalkable` and
// `clampToWalkable` take the body as an inset from the walls and the obstacles.
import {
  CORE_SETTING_RANGES,
  type DataHall,
  type DataHallId,
  type EntityKey,
  type KindName,
  type PanelFace,
  type Rack,
  type RackId,
  type Row,
  type RowId,
} from "@rackwalk/contract";
import { shortRowName } from "../render-model/short-names.js";
import { zoneLabel } from "../render-model/zone-label.js";
import { assignBlocks, type BlockAssignment, type BlockId, byPositionThenId } from "./blocks.js";
import type { FaceFurnitureTable } from "./face-layout.js";
import {
  type Box3,
  clampToRect,
  type Mat4,
  mat4FromBasis,
  nearestOnRectBoundary,
  type PlaneRect,
  type Rect,
  rect,
  rectContains,
  rectContainsStrict,
  type Vec2,
  type Vec3,
  vec3,
} from "./vec.js";

// ---- Dimensions (design choice 11) -----------------------------------------------------------

export const RACK_WIDTH = 0.6;
/**
 * The Rack depth, front outer plane to rear outer plane (hall-polish Requirement 39, criterion 1;
 * design choice 39; decisions item 93). Each Equipment box is RACK_DEPTH − 2 × 0.016 = 0.968 m
 * deep, and the Row pitch on one side of one block is RACK_DEPTH + a.
 */
export const RACK_DEPTH = 1.0;
export const RACK_HEIGHT = 2.0;

/**
 * The Rack_Frame dimensions, in metres (hall-polish design.md, design choice 11 and its width
 * table). Across the width, from each side inward: side panel, fitting channel, post, gap, and
 * the 0.480 m Equipment box: 2 × (0.010 + 0.020 + 0.028 + 0.002) + 0.480 = 0.600.
 */
export const RACK_FRAME = {
  sidePanelThickness: 0.01,
  channelWidth: 0.02,
  /** The width of a post on the face. */
  postWidth: 0.028,
  /** The depth of a post from the outer plane inward. */
  postDepth: 0.015,
  /** The open space between a post and an Equipment box. */
  equipmentSideGap: 0.002,
  /** The width of every Equipment box and face: a 19-inch equipment face. */
  equipmentWidth: 0.48,
  /** How far each Equipment box sits behind the posts' outer plane, at the front and the rear. */
  equipmentSetBack: 0.016,
  /** The open space between the boxes of neighbouring Rack_Slots. */
  slotGap: 0.004,
  plinthHeight: 0.08,
  topCapHeight: 0.12,
  /** The bottom of Rack_Slot 1: the plinth top. */
  slotsBottom: 0.08,
  /** The top of the highest Rack_Slot: the top-cap bottom. */
  slotsTop: 1.88,
  /** The margin of the Rack label at each side of the top cap. */
  topCapLabelMargin: 0.02,
  cableManagerWidth: 0.02,
  /** The depth of a cable manager from the rear outer plane. */
  cableManagerDepth: 0.1,
  powerStripWidth: 0.02,
  /** The depth of a power strip, directly in front of its cable manager. */
  powerStripDepth: 0.06,
  cableManagerLanesAcross: 2,
  cableManagerLanesDeep: 10,
} as const;

/** The width between the posts' inner edges, which the Blanking_Panels span: 0.484 m. */
export const BETWEEN_POSTS_WIDTH = RACK_FRAME.equipmentWidth + 2 * RACK_FRAME.equipmentSideGap;
/** The height that the Rack_Slots fill: 1.80 m. */
export const SLOTS_HEIGHT = 1.8;
/** The narrowest aisle that Requirement 1, criterion 9 allows. */
export const MIN_AISLE_WIDTH = 1.2;
/**
 * The default width of every front, rear, outer, and end aisle, in metres: 2.0 m (user decision,
 * 2026-12-03; hall-polish Requirement 39, criterion 2, decisions item 111), so the hall is smaller
 * and the Row pitch on one side of one block is 1.0 + 2.0 = 3.0 m. A level view no longer reaches
 * the foot of a Rack face from within the aisle, so the whole face, Rack_Slot 1 included, is seen
 * with the view tilted down by 15°: from every point 1.6 to 2.0 m from a face, a view pitched
 * −15° shows the face from 0 to 2.0 m, within the 3 m Interaction_Distance (hall-polish
 * decisions item 112, bugfix `low-equipment-not-visible`, criterion 2.2). The end aisles take
 * the same width; the cross aisle stays 2.4 m and the Block_Aisle 1.5 a, 3.0 m at the default.
 */
export const DEFAULT_AISLE_WIDTH = 2.0;
/** The step, and the least value, of W, the width of each side in Racks (design choice 48). */
export const SIDE_WIDTH_STEP = 5;
/** The width of each Block_Aisle as a multiple of the aisle width: g = 1.5 a (design choice 30). */
export const BLOCK_AISLE_FACTOR = 1.5;
/** The camera height of the Hall_Entrance and of the beacon viewpoints. */
export const EYE_HEIGHT = 1.6;
/**
 * The pitch of the Hall_Entrance pose: −12 degrees (−π / 15), so that the cross-aisle name of the
 * nearest block lies inside the view from the Hall_Entrance at the default aisle width of 2.0 m
 * (hall-polish Requirement 28, criterion 7; design choice 51; decisions item 113, option A). The
 * Benchmark_Walk and the pose after leaving the Overhead_View stay level.
 */
export const ENTRANCE_PITCH = -Math.PI / 15;
export const BEACON_RADIUS = 0.075;
export const BEACON_BASE_HEIGHT = RACK_HEIGHT;
export const BEACON_TOP_HEIGHT = 2.6;
export const BEACON_BAND_BOTTOM_HEIGHT = 2.45;
export const TRAY_BOTTOM_HEIGHT = 2.8;
export const TRAY_THICKNESS = 0.1;
export const TRAY_WIDTH = 0.4;
/**
 * The Row sign plate: at least 1.0 m wide (hall-polish Requirement 9, criterion 4), within the
 * 1.0 m depth of a Row (it fills the Cooling_Unit's end face, Requirement 39, criterion 4), and
 * tall enough for a Zone_Label broken over two lines of up to 120 mm above the 80 mm
 * Short_Row_Name with 40 mm margins (hall-polish Requirement 41, criterion 2; design choice 45);
 * centred at eye height, its top at 1.83 m stays below the 1.9 m top of the Cooling_Unit whose end
 * face carries it.
 */
export const ROW_SIGN_WIDTH = 1.0;
export const ROW_SIGN_HEIGHT = 0.46;
/** How far a Row sign stands off the Row's end face. */
export const ROW_SIGN_OFFSET = 0.01;

// ---- Decoration (hall-polish design.md, design choices 7 and 12; decisions items 27 and 28) ----

/** The side of a square floor tile (hall-polish Requirement 5, criterion 1). */
export const FLOOR_TILE_SIZE = 0.6;
/** The width of the joint between two floor tiles. */
export const FLOOR_JOINT_WIDTH = 0.004;
/** The height of the ceiling above the whole floor (Requirement 5, criterion 5: at least 3.4 m). */
export const CEILING_HEIGHT = 3.4;
/** The thickness of each wall, which stands outside `bounds`, so it takes no floor. */
export const WALL_THICKNESS = 0.2;
export const DOOR_WIDTH = 1.0;
export const DOOR_HEIGHT = 2.2;
/** How far the door stands proud of the wall plane on each side of it. */
export const DOOR_DEPTH = 0.02;
/** The lower face of each Light_Fixture (Requirement 6, criterion 1: at least 2.7 m). */
export const LIGHT_FIXTURE_HEIGHT = 3.1;
export const LIGHT_FIXTURE_WIDTH = 0.2;
export const LIGHT_FIXTURE_THICKNESS = 0.05;
/** How far each Light_Fixture stops short of a wall. */
export const LIGHT_FIXTURE_END_INSET = 0.3;
/**
 * The length of a Cooling_Unit along its Row; decisions item 28 calls it the unit's depth, by
 * which the floor grows at each side that holds Racks. Across the Row it is as deep as the Row.
 */
export const COOLING_UNIT_LENGTH = 0.6;
/**
 * The height of a Cooling_Unit: no taller than a Rack (Requirement 5, criterion 7), and below the
 * Rack top, so that it stays out of the beacon sight lines from the Row-end viewpoints
 * (Requirement 5, criterion 13).
 */
export const COOLING_UNIT_HEIGHT = 1.9;
/** The lower edge of each aisle sign (Requirement 5, criterion 4: at least 2.7 m). */
export const AISLE_SIGN_BOTTOM_HEIGHT = 2.7;
export const AISLE_SIGN_WIDTH = 1.0;
/**
 * Tall enough for the title, the Zone_Label line, and the Short_Row_Names line (hall-polish
 * Requirement 41, criterion 4); its top at 3.1 m stays below the 3.4 m ceiling.
 */
export const AISLE_SIGN_HEIGHT = 0.4;
/**
 * The depth of the space in front of each Equipment face, into the aisle in front of that face,
 * in which no Decoration stands (hall-polish Requirement 1, criterion 7). That space is the face
 * rectangle swept 1.5 m along its normal, within the aisle: the floor below the face, the walls
 * and the door outside `bounds` (beyond the aisle's end), and a Cooling_Unit in a neighbouring
 * Row's band lie outside it; the Light_Fixtures and aisle signs hang above it.
 */
export const DECORATION_CLEARANCE = 1.5;

const UP: Vec3 = { x: 0, y: 1, z: 0 };

// ---- Types (design, Components and Data Models) ----------------------------------------------

export interface GeometryOptions {
  /** The width of every front, rear, outer, and end aisle, in metres; at least 1.2. */
  aisleWidth: number;
  /** The width of the cross aisle between the two columns, in metres; at least 1.2. */
  crossAisleWidth: number;
  /**
   * The Racks_Per_Row of the Data_Hall, a whole number from 1 to 50 (`CORE_SETTING_RANGES`);
   * `resolveOptions` puts 20 in place of any other value (design choice 31).
   */
  racksPerRow: number;
  /**
   * The face furniture of each Equipment_Kind, from which the Component area of each face
   * follows (bugfix `component-labels-and-marker-overlap`). Without it, readers use
   * `DEFAULT_FACE_FURNITURE`. It moves no Row, Rack, or Equipment item.
   */
  faceFurniture?: FaceFurnitureTable;
}

export const DEFAULT_GEOMETRY_OPTIONS: GeometryOptions = {
  aisleWidth: DEFAULT_AISLE_WIDTH,
  crossAisleWidth: 2.4,
  racksPerRow: CORE_SETTING_RANGES.racksPerRow.default,
};

/** A camera pose: the eye position, the heading, and the pitch (see `vec.ts`, `viewBasis`). */
export interface Pose {
  position: Vec3;
  heading: number;
  /**
   * The tilt of the view, in radians: 0 is level, positive looks up, negative looks down. Always
   * within ±`PITCH_LIMIT` (user decision, bugfix `low-equipment-not-visible`).
   */
  pitch: number;
}

/**
 * The largest tilt of the view, up or down: 60 degrees. At -60 degrees the lower edge of the 60
 * degree view is straight down, so a steeper pitch would show nothing more; the forward direction
 * keeps a horizontal part of at least cos 60° = 0.5, so the heading stays defined.
 */
export const PITCH_LIMIT = Math.PI / 3;

/** `pitch` held within ±`PITCH_LIMIT`. */
export function clampPitch(pitch: number): number {
  return Math.min(Math.max(pitch, -PITCH_LIMIT), PITCH_LIMIT);
}

/** The z direction of a Row's or Rack's front normal: -1 faces the near wall, +1 the far wall. */
export type Facing = -1 | 1;

/** `near`: the smaller x, on the right of a User at the Hall_Entrance; `far`: the larger x. */
export type HallSide = "near" | "far";

/**
 * The kind of the aisle along one face of one Row: `shared` between two Rows on one side of one
 * block, `outer` at the wall behind the Hall_Entrance, at the far wall, or before the open Row
 * band of a far side that holds one Row fewer, and `block` where the aisle is the Row side's part
 * of a Block_Aisle (Requirement 11, criterion 9).
 */
export type AisleKind = "shared" | "outer" | "block";

/** The aisle along one face of one Row. A shared aisle appears once for each of its two Rows. */
export interface AisleSegment {
  rect: Rect;
  row: RowId;
  face: PanelFace;
  kind: AisleKind;
}

/** One block in the geometry, in hall order (design choice 30). */
export interface BlockPlacement extends BlockAssignment {
  /**
   * The Zone_Label of the block's Availability_Zone, or the statement of hall-view Requirement 1,
   * criterion 3 for the Regional_Block (hall-polish Requirement 41, criteria 1, 7, and 8).
   */
  zoneLabel: string;
  /** 0 at the wall behind the Hall_Entrance. */
  index: number;
  /** The Rows on the near side, in position order (indexOnSide 0, 1, ...). */
  near: RowId[];
  far: RowId[];
  /** x from 0 to bounds.maxX; z from z_b to z_b + L_b. */
  rowsSpan: Rect;
  /** Between the centre lines of the Block_Aisles around it (Requirement 11, criterion 2). */
  band: Rect;
  /** a / 2 inside the side walls, a / 2 beyond `rowsSpan` along the hall. */
  outline: Rect;
  /** The spine at `outline.minZ` and at `outline.maxZ`. */
  crossEntries: readonly [Vec2, Vec2];
}

/** The aisle between two neighbouring blocks (criterion 8). Neither a Cold_Aisle nor a Hot_Aisle. */
export interface BlockAisle {
  /** From side wall to side wall, 1.5 a along the hall. */
  rect: Rect;
  /** The parts on the near and the far side. */
  near: Rect;
  far: Rect;
  /** The part inside the cross aisle. */
  crossing: Rect;
  /** The block nearer the Hall_Entrance first. */
  between: readonly [BlockId, BlockId];
}

/** A Cable_Tray segment: along one Row (`row`), or along the cross aisle (`cross`). */
export interface TraySegment {
  kind: "row" | "cross";
  /** The Row that the tray runs along; null for the cross tray. */
  row: RowId | null;
  box: Box3;
  /** The ends of the tray's centre line, halfway up the tray. */
  from: Vec3;
  to: Vec3;
}

/** One Row sign on one end face of a Row (Requirement 1, criterion 3). */
export interface RowSign {
  /** `start` is the end at the smaller x, `end` the end at the larger x. */
  end: "start" | "end";
  face: PlaneRect;
  /**
   * The Zone_Label of the Row, or the statement for a Row without an Availability_Zone
   * (hall-polish Requirement 41, criteria 1 and 8).
   */
  zoneLabel: string;
}

/**
 * The parts of a Rack_Frame as world boxes. Left and right are as seen by a viewer facing the
 * face that the post stands on.
 */
export interface RackFrame {
  /** The side panels at the smaller and the larger x: the full depth, from the floor to the top cap. */
  sidePanels: readonly [Box3, Box3];
  /** The posts, from the plinth top to the top-cap bottom, 0.015 m deep from the outer plane. */
  posts: {
    frontLeft: Box3;
    frontRight: Box3;
    rearLeft: Box3;
    rearRight: Box3;
  };
  /** The full width and depth of the Rack, from 1.88 m to 2.0 m. */
  topCap: Box3;
  /** Between the side panels, the full depth, from the floor to 0.08 m. */
  plinth: Box3;
}

/** The fittings in the rear channels, left and right as seen from the rear. */
export interface RearFittings {
  /** At the rear opening, 0.020 m wide and 0.10 m deep, from the plinth top to the top-cap bottom. */
  cableManagers: readonly [Box3, Box3];
  /** Directly in front of each cable manager, 0.020 m wide and 0.06 m deep. */
  powerStrips: readonly [Box3, Box3];
}

/**
 * One cable manager channel: the front or rear fitting channel at one side, left or right as seen
 * from that face. A lane (i across, j deep) is the vertical line at x = acrossFrom + (i + 0.5) /
 * across × (acrossTo − acrossFrom) and z = deepFrom + (j + 0.5) / deep × (deepTo − deepFrom),
 * from `bottom` to `top`.
 */
export interface CableChannel {
  face: PanelFace;
  side: "left" | "right";
  /** The world x of the channel's edge at the post. */
  acrossFrom: number;
  /** The world x of the channel's edge at the side panel. */
  acrossTo: number;
  /** The world z of the channel on the outer plane. */
  deepFrom: number;
  /** The world z of the channel 0.10 m inward from the outer plane. */
  deepTo: number;
  bottom: number;
  top: number;
}

/** The riser lanes of the cable managers (hall-polish Requirement 8, criterion 2). */
export interface CableManagerLanes {
  /** Lanes across each channel: 2. */
  across: number;
  /** Lanes in the depth of each channel: 10. */
  deep: number;
  /** Front left, front right, rear left, rear right. */
  channels: readonly CableChannel[];
}

/** The centre line of lane (`i` across, `j` deep) of `channel`, from its bottom to its top. */
export function cableManagerLane(
  lanes: CableManagerLanes,
  channel: CableChannel,
  i: number,
  j: number,
): { from: Vec3; to: Vec3 } {
  const x =
    channel.acrossFrom + ((i + 0.5) / lanes.across) * (channel.acrossTo - channel.acrossFrom);
  const z = channel.deepFrom + ((j + 0.5) / lanes.deep) * (channel.deepTo - channel.deepFrom);
  return { from: vec3(x, channel.bottom, z), to: vec3(x, channel.top, z) };
}

export interface RackPlacement {
  id: RackId;
  row: RowId;
  position: number;
  rackKind: KindName;
  slotCount: number;
  /** The height of one Rack_Slot: 1.80 / slotCount. */
  slotHeight: number;
  /** The posts, side panels, top cap, and plinth. */
  frame: RackFrame;
  rearFittings: RearFittings;
  /** The Rack_Slots, ascending, that no Equipment item occupies: each holds a Blanking_Panel. */
  blankingSlots: readonly number[];
  /**
   * The Rack_Core (hall-polish design choice 41; Requirement 38, criterion 1): the dark
   * Decoration box that closes the Rack, across the 0.484 m between the posts' inner edges and
   * the 1.80 m of the Rack_Slots, from the front plane to the rear plane of the Rack's Equipment
   * boxes, 16 mm behind each outer plane. It does not depend on the Equipment.
   */
  core: Box3;
  cableManagerLanes: CableManagerLanes;
  facing: Facing;
  footprint: Rect;
  box: Box3;
  /** Rack-local to world: origin at the footprint centre on the floor, local +z the front normal. */
  transform: Mat4;
  /** On the outer plane of the posts (the footprint edge), 0.6 m wide and 2.0 m tall. */
  frontFace: PlaneRect;
  /** On the outer plane of the rear posts, 0.6 m wide and 2.0 m tall. */
  rearFace: PlaneRect;
  /** The base of the Rack_Beacon mast, on the centre of the Rack top. */
  beacon: Vec3;
}

export interface RowPlacement {
  id: RowId;
  position: number;
  availabilityZone: string | null;
  /**
   * The Zone_Label of the Row's Availability_Zone, or the statement of hall-view Requirement 1,
   * criterion 3 for a Row without one (hall-polish Requirement 41, criteria 1, 6, and 8).
   */
  zoneLabel: string;
  block: BlockId;
  /** Near when `indexInBlock` is even (Requirement 11, criterion 6). */
  side: HallSide;
  /** The Row's order in its block, from 0, by position. */
  indexInBlock: number;
  /** floor(indexInBlock / 2); facing is -1 when it is even (criterion 7). */
  indexOnSide: number;
  facing: Facing;
  /** The floor area of the Row's Racks; zero length when the Row holds no Rack. */
  footprint: Rect;
  frontAisle: AisleSegment;
  rearAisle: AisleSegment;
  signs: readonly [RowSign, RowSign];
  tray: TraySegment;
  /** The Row's Racks in `position` order. */
  racks: RackId[];
}

/** The world placement of one Equipment item in its Rack_Slots. */
export interface EquipmentGeometry {
  entityKey: EntityKey;
  equipmentKind: KindName;
  rack: RackId;
  firstSlot: number;
  slotSpan: number;
  /** Between the posts, 16 mm behind the outer planes, 2 mm off each end of its Rack_Slots. */
  box: Box3;
  /** On the front plane of `box`, 0.480 m wide. */
  frontFace: PlaneRect;
  /** On the rear plane of `box`, 0.480 m wide. */
  rearFace: PlaneRect;
}

/** The tiled floor of the Data_Hall: square tiles from the corner at `rect.minX`, `rect.minZ`. */
export interface DecorationFloor {
  rect: Rect;
  tileSize: number;
  jointWidth: number;
}

/** The kind of aisle that a Light_Fixture runs along (Requirement 6, criterion 1). */
export type LightedAisleKind = "front" | "rear" | "outer" | "cross" | "block";

/** A Light_Fixture: a strip along the centre line of one aisle, its lower face lit. */
export interface LightFixture {
  aisle: LightedAisleKind;
  box: Box3;
  /** The ends of the centre line of the lower face. */
  from: Vec3;
  to: Vec3;
}

/** A Cooling_Unit at the outer end of one Row that holds Racks (decisions item 28). */
export interface CoolingUnit {
  row: RowId;
  /** The end of the Row at which it stands: `start` at the smaller x, `end` at the larger x. */
  end: "start" | "end";
  box: Box3;
  /** The end face away from the Row, which carries the Row sign of that end. */
  endFace: PlaneRect;
}

/** `cold` for a front aisle, `hot` for a rear aisle (design choice 12; decisions item 27). */
export type TemperatureAisleKind = "cold" | "hot";

/**
 * A Cold_Aisle or Hot_Aisle: the aisle between two neighbouring Rows on one side of the cross aisle
 * within one block, at least one of which holds Racks, along their length. The outer, block, end,
 * and cross aisles are neither.
 */
export interface TemperatureAisle {
  kind: TemperatureAisleKind;
  /** Perforated tiles in a Cold_Aisle, plain tiles in a Hot_Aisle (Requirement 5, criterion 2). */
  pattern: "perforated" | "plain";
  rect: Rect;
  /** The Rows on both sides, the one at the smaller z first. */
  rows: readonly [RowId, RowId];
}

/**
 * The temperature class of one aisle: `cold` for a shared front aisle, `hot` for a shared rear
 * aisle, and null for an outer aisle or a Block_Aisle, which are neither (design choice 33).
 */
export function temperatureAisleKind(aisle: AisleSegment): TemperatureAisleKind | null {
  if (aisle.kind !== "shared") return null;
  return aisle.face === "front" ? "cold" : "hot";
}

/** An aisle sign above one end of one Cold_Aisle or Hot_Aisle (Requirement 5, criterion 4). */
export interface AisleSign {
  kind: TemperatureAisleKind;
  end: "start" | "end";
  /** Facing out of the aisle, toward a User who enters it at that end. */
  face: PlaneRect;
  title: "Cold aisle" | "Hot aisle";
  /**
   * The Zone_Label of the Rows on both sides, once: both lie in one block (hall-polish
   * Requirement 41, criterion 4).
   */
  zoneLabel: string;
  /** The Short_Row_Names of the Rows on both sides, in the order of `TemperatureAisle.rows`. */
  rowNames: readonly [string, string];
}

/**
 * The room around the Racks (hall-polish design choice 7). Decoration takes no tooltip, highlight,
 * focus, or pick, and none of it stands in the space in front of an Equipment face
 * (`DECORATION_CLEARANCE`).
 */
export interface Decoration {
  floor: DecorationFloor;
  /** The ceiling over the whole floor, at `height`. */
  ceiling: { rect: Rect; height: number };
  /** Along the bounds, outside them, from the floor to the ceiling: near, far, start, end. */
  walls: readonly [Box3, Box3, Box3, Box3];
  /** In the wall behind the Hall_Entrance, centred on the line of its heading. */
  door: { box: Box3; face: PlaneRect };
  lightFixtures: LightFixture[];
  coolingUnits: CoolingUnit[];
  temperatureAisles: TemperatureAisle[];
  aisleSigns: AisleSign[];
  /**
   * The floor outlines of the Free_Rack_Positions of each Row that holds Racks (hall-polish
   * Requirement 44, criterion 5), in Row order and, within a Row, by position.
   */
  freeRackPositions: FreeRackPosition[];
}

/**
 * One Free_Rack_Position of a Row (hall-polish Requirement 44, criterion 5; decisions item 108):
 * a Rack position beyond the Row's last Rack, up to the lesser of W and the Racks_Per_Row in
 * effect. The k-th one beyond the last Rack lies k Rack widths beyond the outer face of the Row's
 * Cooling_Unit, as the Cooling_Unit moves out by one Rack width for each added Rack.
 */
export interface FreeRackPosition {
  row: RowId;
  /** The Rack position in the Row, from 0 at the inner end: the Row's Rack count and above. */
  position: number;
  /** One Rack footprint on the floor, 0.6 m along the Row and as deep as the Row. */
  footprint: Rect;
}

export interface HallGeometry {
  dataHallId: DataHallId;
  options: GeometryOptions;
  /**
   * W, the width of each side of the cross aisle in Racks (`sideWidthRacks`; hall-polish
   * Requirement 44, criterion 1): S = a + 0.6 + 0.6 W.
   */
  sideRacks: number;
  /** The floor inside the walls: x from 0 to 2 S + c, z from 0 to Z (design choice 30). */
  bounds: Rect;
  /** The Hall_Entrance (design choice 12). */
  entrance: Pose;
  /** The front and rear aisle of every Row. */
  aisles: AisleSegment[];
  crossAisle: Rect;
  /** In hall order (Requirement 11, criteria 1 to 5; design choices 29 and 30). */
  blocks: BlockPlacement[];
  /** Between each two neighbouring blocks (Requirement 11, criterion 8). */
  blockAisles: BlockAisle[];
  /**
   * The footprints of the Rows that hold Racks, each with its Cooling_Unit; the Walkable_Area is
   * `bounds` minus these.
   */
  obstacles: Rect[];
  racks: Map<RackId, RackPlacement>;
  rows: Map<RowId, RowPlacement>;
  equipment: Map<EntityKey, EquipmentGeometry>;
  cableTrays: TraySegment[];
  /** The floor, walls, ceiling, door, Light_Fixtures, Cooling_Units, and aisle markings. */
  decoration: Decoration;
}

// ---- placeHall --------------------------------------------------------------------------------

/**
 * Places the Rows, Racks, Equipment, aisles, Cable_Trays, Row signs, and the Hall_Entrance of one
 * Data_Hall. Pure and deterministic: the same Layout and options give the same geometry.
 */
export function placeHall(
  dataHall: DataHall,
  options: Partial<GeometryOptions> = {},
): HallGeometry {
  const opts = resolveOptions(options);
  const a = opts.aisleWidth;
  const rows = [...dataHall.rows].sort(byPositionThenId);
  const racksOf = new Map<RowId, Rack[]>(
    rows.map((row) => [row.id, [...row.racks].sort(byPositionThenId)]),
  );
  const rowOf = new Map<RowId, Row>(rows.map((row) => [row.id, row]));
  const D = RACK_DEPTH;
  const g = BLOCK_AISLE_FACTOR * a;

  // Across the hall (hall-polish design choice 48; Requirement 44, criterion 1): each side is W
  // Racks wide, the longest Row rounded up to a multiple of 5 and at least 5, so no Row crosses
  // the cross aisle.
  const longest = Math.max(0, ...rows.map((row) => racksOf.get(row.id)?.length ?? 0));
  const W = sideWidthRacks(longest);
  const S = a + COOLING_UNIT_LENGTH + W * RACK_WIDTH;
  const freeUpTo = Math.min(W, opts.racksPerRow);
  const freeRackPositions: FreeRackPosition[] = [];
  const crossEnd = S + opts.crossAisleWidth;
  const maxX = 2 * S + opts.crossAisleWidth;
  const spineX = S + opts.crossAisleWidth / 2;

  // Along the hall: z_0 = a, z_(b+1) = z_b + L_b + g, and the far wall at Z.
  const assignments = assignBlocks(rows);
  const spans: { z: number; length: number; nearCount: number; farCount: number }[] = [];
  let zNext = a;
  for (const block of assignments) {
    const nearCount = Math.ceil(block.rows.length / 2);
    const length = nearCount * D + (nearCount - 1) * a;
    spans.push({ z: zNext, length, nearCount, farCount: block.rows.length - nearCount });
    zNext += length + g;
  }
  const lastSpan = spans[spans.length - 1];
  const depth = lastSpan === undefined ? a : lastSpan.z + lastSpan.length + a;
  const bounds = rect(0, 0, maxX, depth);
  const crossAisle = rect(S, 0, crossEnd, depth);
  const trayY = TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS / 2;
  const sideMinX = (side: HallSide): number => (side === "near" ? 0 : crossEnd);
  const sideMaxX = (side: HallSide): number => (side === "near" ? S : maxX);

  const aisles: AisleSegment[] = [];
  const obstacles: Rect[] = [];
  const racks = new Map<RackId, RackPlacement>();
  const rowPlacements = new Map<RowId, RowPlacement>();
  const equipment = new Map<EntityKey, EquipmentGeometry>();
  const cableTrays: TraySegment[] = [];
  const coolingUnits: CoolingUnit[] = [];
  const blocks: BlockPlacement[] = [];
  const blockAisles: BlockAisle[] = [];
  /** The Row placements of each side of each block, for `placeDecoration`. */
  const sideLists: { side: HallSide; rows: RowPlacement[] }[] = [];

  assignments.forEach((block, b) => {
    const span = spans[b];
    if (span === undefined) return;
    const zb = span.z;
    const spanEnd = zb + span.length;
    const prevSpan = spans[b - 1];
    const nextSpan = spans[b + 1];
    const nearList: RowPlacement[] = [];
    const farList: RowPlacement[] = [];
    block.rows.forEach((rowId, indexInBlock) => {
      const row = rowOf.get(rowId);
      if (row === undefined) return;
      const side: HallSide = indexInBlock % 2 === 0 ? "near" : "far";
      const indexOnSide = Math.floor(indexInBlock / 2);
      const sideCount = side === "near" ? span.nearCount : span.farCount;
      const rowRacks = racksOf.get(row.id) ?? [];
      const length = rowRacks.length * RACK_WIDTH;
      const minZ = zb + indexOnSide * (D + a);
      const maxZ = minZ + D;
      const centreZ = minZ + D / 2;
      const facing: Facing = indexOnSide % 2 === 0 ? -1 : 1;
      // The inner end at the cross aisle (Requirement 11, criterion 21).
      const startX = side === "near" ? S - length : crossEnd;
      const endX = startX + length;
      const footprint = rect(startX, minZ, endX, maxZ);
      // The outer end: the smaller x on the near side, the larger x on the far side.
      const cooling =
        rowRacks.length > 0 ? placeCoolingUnit(row.id, side, startX, endX, minZ, maxZ) : null;
      if (cooling !== null) {
        coolingUnits.push(cooling);
        obstacles.push(
          rect(Math.min(startX, cooling.box.min.x), minZ, Math.max(endX, cooling.box.max.x), maxZ),
        );
        // The Free_Rack_Positions, from the Cooling_Unit's outer face outward (Requirement 44,
        // criterion 5; decisions item 108): position r .. min(W, Racks_Per_Row) - 1.
        for (let position = rowRacks.length; position < freeUpTo; position++) {
          const k = position - rowRacks.length;
          const minX =
            side === "near"
              ? cooling.box.min.x - (k + 1) * RACK_WIDTH
              : cooling.box.max.x + k * RACK_WIDTH;
          freeRackPositions.push({
            row: row.id,
            position,
            footprint: rect(minX, minZ, minX + RACK_WIDTH, maxZ),
          });
        }
      }

      // The aisles run from the side wall to the cross aisle, so they join it (design choice 30,
      // "The aisle of each face").
      const aisleMinX = sideMinX(side);
      const aisleMaxX = sideMaxX(side);
      const low: { minZ: number; maxZ: number; kind: AisleKind } =
        indexOnSide > 0
          ? { minZ: minZ - a, maxZ: minZ, kind: "shared" }
          : prevSpan === undefined
            ? { minZ: 0, maxZ: zb, kind: "outer" }
            : { minZ: prevSpan.z + prevSpan.length, maxZ: zb, kind: "block" };
      const high: { minZ: number; maxZ: number; kind: AisleKind } =
        indexOnSide < sideCount - 1
          ? { minZ: maxZ, maxZ: maxZ + a, kind: "shared" }
          : sideCount < span.nearCount || nextSpan === undefined
            ? // A far side with one Row fewer, before its open Row band, or the far wall.
              { minZ: maxZ, maxZ: maxZ + a, kind: "outer" }
            : { minZ: spanEnd, maxZ: nextSpan.z, kind: "block" };
      const lowAisle = rect(aisleMinX, low.minZ, aisleMaxX, low.maxZ);
      const highAisle = rect(aisleMinX, high.minZ, aisleMaxX, high.maxZ);
      const frontAisle: AisleSegment = {
        rect: facing === -1 ? lowAisle : highAisle,
        row: row.id,
        face: "front",
        kind: facing === -1 ? low.kind : high.kind,
      };
      const rearAisle: AisleSegment = {
        rect: facing === -1 ? highAisle : lowAisle,
        row: row.id,
        face: "rear",
        kind: facing === -1 ? high.kind : low.kind,
      };
      aisles.push(frontAisle, rearAisle);

      const rackIds: RackId[] = [];
      rowRacks.forEach((rack, k) => {
        const placement = placeRack(
          rack,
          row.id,
          startX + k * RACK_WIDTH,
          startX + (k + 1) * RACK_WIDTH,
          minZ,
          maxZ,
          facing,
        );
        racks.set(rack.id, placement);
        rackIds.push(rack.id);
        for (const p of rack.placements) {
          equipment.set(
            p.entityKey,
            placeEquipment(placement, p.entityKey, p.equipmentKind, p.firstSlot, p.slotSpan),
          );
        }
      });

      const trayMinX = side === "near" ? startX : spineX;
      const trayMaxX = side === "near" ? spineX : endX;
      const tray: TraySegment = {
        kind: "row",
        row: row.id,
        box: {
          min: vec3(trayMinX, TRAY_BOTTOM_HEIGHT, centreZ - TRAY_WIDTH / 2),
          max: vec3(trayMaxX, TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS, centreZ + TRAY_WIDTH / 2),
        },
        from: vec3(trayMinX, trayY, centreZ),
        to: vec3(trayMaxX, trayY, centreZ),
      };
      cableTrays.push(tray);

      // The Row sign of the outer end hangs on the Cooling_Unit's end face (Requirement 5,
      // criterion 7); the other on the Row's end face.
      const signStartX = cooling?.end === "start" ? cooling.box.min.x : startX;
      const signEndX = cooling?.end === "end" ? cooling.box.max.x : endX;
      const signZone = zoneLabel(dataHall.regionName, row.availabilityZone);
      const signs: readonly [RowSign, RowSign] = [
        {
          end: "start",
          face: verticalFace(
            vec3(signStartX - ROW_SIGN_OFFSET, EYE_HEIGHT, centreZ),
            vec3(-1, 0, 0),
            ROW_SIGN_WIDTH,
            ROW_SIGN_HEIGHT,
          ),
          zoneLabel: signZone,
        },
        {
          end: "end",
          face: verticalFace(
            vec3(signEndX + ROW_SIGN_OFFSET, EYE_HEIGHT, centreZ),
            vec3(1, 0, 0),
            ROW_SIGN_WIDTH,
            ROW_SIGN_HEIGHT,
          ),
          zoneLabel: signZone,
        },
      ];

      const placed: RowPlacement = {
        id: row.id,
        position: row.position,
        availabilityZone: row.availabilityZone,
        zoneLabel: signZone,
        block: block.id,
        side,
        indexInBlock,
        indexOnSide,
        facing,
        footprint,
        frontAisle,
        rearAisle,
        signs,
        tray,
        racks: rackIds,
      };
      rowPlacements.set(row.id, placed);
      (side === "near" ? nearList : farList).push(placed);
    });
    sideLists.push({ side: "near", rows: nearList }, { side: "far", rows: farList });

    // The floor band runs between the centre lines of the Block_Aisles around the block.
    const bandMinZ = prevSpan === undefined ? 0 : (prevSpan.z + prevSpan.length + zb) / 2;
    const bandMaxZ = nextSpan === undefined ? depth : (spanEnd + nextSpan.z) / 2;
    const outline = rect(a / 2, zb - a / 2, maxX - a / 2, spanEnd + a / 2);
    blocks.push({
      ...block,
      zoneLabel: zoneLabel(dataHall.regionName, block.availabilityZone),
      rows: [...block.rows],
      index: b,
      near: nearList.map((r) => r.id),
      far: farList.map((r) => r.id),
      rowsSpan: rect(0, zb, maxX, spanEnd),
      band: rect(0, bandMinZ, maxX, bandMaxZ),
      outline,
      crossEntries: [
        { x: spineX, z: outline.minZ },
        { x: spineX, z: outline.maxZ },
      ],
    });
    const nextBlock = assignments[b + 1];
    if (nextSpan !== undefined && nextBlock !== undefined) {
      blockAisles.push({
        rect: rect(0, spanEnd, maxX, nextSpan.z),
        near: rect(0, spanEnd, S, nextSpan.z),
        far: rect(crossEnd, spanEnd, maxX, nextSpan.z),
        crossing: rect(S, spanEnd, crossEnd, nextSpan.z),
        between: [block.id, nextBlock.id],
      });
    }
  });

  const firstSpan = spans[0];
  if (firstSpan !== undefined && lastSpan !== undefined) {
    // The cross tray runs along the spine from the first Row band of the first block to the
    // last Row band of the last, through every Block_Aisle, so every Row tray meets it.
    const firstZ = firstSpan.z + D / 2;
    const lastZ = lastSpan.z + lastSpan.length - D / 2;
    cableTrays.push({
      kind: "cross",
      row: null,
      box: {
        min: vec3(spineX - TRAY_WIDTH / 2, TRAY_BOTTOM_HEIGHT, firstZ - TRAY_WIDTH / 2),
        max: vec3(
          spineX + TRAY_WIDTH / 2,
          TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS,
          lastZ + TRAY_WIDTH / 2,
        ),
      },
      from: vec3(spineX, trayY, firstZ),
      to: vec3(spineX, trayY, lastZ),
    });
  }

  // On the cross aisle at the near end, facing along it toward the far wall, looking down by
  // ENTRANCE_PITCH (design choices 12 and 51).
  const entrance: Pose = {
    position: vec3(spineX, EYE_HEIGHT, a / 2),
    heading: 0,
    pitch: ENTRANCE_PITCH,
  };
  return {
    dataHallId: dataHall.id,
    options: opts,
    sideRacks: W,
    bounds,
    entrance,
    aisles,
    crossAisle,
    blocks,
    blockAisles,
    obstacles,
    racks,
    rows: rowPlacements,
    equipment,
    cableTrays,
    decoration: placeDecoration(
      dataHall.id,
      dataHall.regionName,
      bounds,
      crossAisle,
      entrance,
      sideLists,
      blockAisles,
      coolingUnits,
      freeRackPositions,
    ),
  };
}

/**
 * W, the width of each side of the cross aisle in Racks (hall-polish Requirement 44, criterion 1;
 * design choice 48): the longest Row's Rack count rounded up to a multiple of 5, and at least 5.
 */
export function sideWidthRacks(longestRow: number): number {
  return Math.max(SIDE_WIDTH_STEP, Math.ceil(longestRow / SIDE_WIDTH_STEP) * SIDE_WIDTH_STEP);
}

/** The block that holds `row`, or undefined for a Row that the geometry does not hold. */
export function blockOfRow(geometry: HallGeometry, row: RowId): BlockPlacement | undefined {
  const id = geometry.rows.get(row)?.block;
  return id === undefined ? undefined : geometry.blocks.find((block) => block.id === id);
}

// ---- Decoration ---------------------------------------------------------------------------------

function placeCoolingUnit(
  row: RowId,
  side: HallSide,
  startX: number,
  endX: number,
  minZ: number,
  maxZ: number,
): CoolingUnit {
  const end = side === "near" ? "start" : "end";
  const minX = end === "start" ? startX - COOLING_UNIT_LENGTH : endX;
  const maxX = minX + COOLING_UNIT_LENGTH;
  const outerX = end === "start" ? minX : maxX;
  return {
    row,
    end,
    box: { min: vec3(minX, 0, minZ), max: vec3(maxX, COOLING_UNIT_HEIGHT, maxZ) },
    endFace: verticalFace(
      vec3(outerX, COOLING_UNIT_HEIGHT / 2, (minZ + maxZ) / 2),
      vec3(end === "start" ? -1 : 1, 0, 0),
      RACK_DEPTH,
      COOLING_UNIT_HEIGHT,
    ),
  };
}

/** The x extent of a Row with its Cooling_Unit; null for a Row without Racks. */
function rowExtentX(
  row: RowPlacement,
  units: ReadonlyMap<RowId, CoolingUnit>,
): [number, number] | null {
  if (row.racks.length === 0) return null;
  const unit = units.get(row.id);
  const minX = Math.min(row.footprint.minX, unit?.box.min.x ?? row.footprint.minX);
  const maxX = Math.max(row.footprint.maxX, unit?.box.max.x ?? row.footprint.maxX);
  return [minX, maxX];
}

/**
 * Places the room (design choices 7 and 12): the tiled floor, the walls and ceiling over
 * `bounds`, the door behind the Hall_Entrance on the spine, a Light_Fixture along every front,
 * rear, and outer aisle, one along each Block_Aisle on each side of the cross aisle, and one
 * along the spine, the Cold_Aisles and Hot_Aisles between neighbouring Rows of one side of one
 * block with an aisle sign above each end, and the Cooling_Units. `sides` holds the Row
 * placements of each side of each block, nearest the Hall_Entrance first.
 */
function placeDecoration(
  dataHallId: DataHallId,
  regionName: string,
  bounds: Rect,
  crossAisle: Rect,
  entrance: Pose,
  sides: readonly { side: HallSide; rows: readonly RowPlacement[] }[],
  blockAisles: readonly BlockAisle[],
  coolingUnits: CoolingUnit[],
  freeRackPositions: FreeRackPosition[],
): Decoration {
  const t = WALL_THICKNESS;
  const h = CEILING_HEIGHT;
  const walls: readonly [Box3, Box3, Box3, Box3] = [
    { min: vec3(bounds.minX - t, 0, bounds.minZ - t), max: vec3(bounds.maxX + t, h, bounds.minZ) },
    { min: vec3(bounds.minX - t, 0, bounds.maxZ), max: vec3(bounds.maxX + t, h, bounds.maxZ + t) },
    { min: vec3(bounds.minX - t, 0, bounds.minZ), max: vec3(bounds.minX, h, bounds.maxZ) },
    { min: vec3(bounds.maxX, 0, bounds.minZ), max: vec3(bounds.maxX + t, h, bounds.maxZ) },
  ];

  // The Hall_Entrance faces +z (heading 0), so the wall behind it is the near wall.
  const doorX = entrance.position.x;
  const door = {
    box: {
      min: vec3(doorX - DOOR_WIDTH / 2, 0, bounds.minZ - DOOR_DEPTH),
      max: vec3(doorX + DOOR_WIDTH / 2, DOOR_HEIGHT, bounds.minZ + DOOR_DEPTH),
    },
    face: verticalFace(
      vec3(doorX, DOOR_HEIGHT / 2, bounds.minZ + DOOR_DEPTH),
      vec3(0, 0, 1),
      DOOR_WIDTH,
      DOOR_HEIGHT,
    ),
  };

  const units = new Map(coolingUnits.map((u) => [u.row, u]));
  const lightFixtures: LightFixture[] = [];
  const temperatureAisles: TemperatureAisle[] = [];
  const aisleSigns: AisleSign[] = [];
  const light = (aisle: LightedAisleKind, from: Vec3, to: Vec3): void => {
    const w = LIGHT_FIXTURE_WIDTH / 2;
    const alongX = from.z === to.z;
    lightFixtures.push({
      aisle,
      from,
      to,
      box: {
        min: vec3(
          Math.min(from.x, to.x) - (alongX ? 0 : w),
          LIGHT_FIXTURE_HEIGHT,
          Math.min(from.z, to.z) - (alongX ? w : 0),
        ),
        max: vec3(
          Math.max(from.x, to.x) + (alongX ? 0 : w),
          LIGHT_FIXTURE_HEIGHT + LIGHT_FIXTURE_THICKNESS,
          Math.max(from.z, to.z) + (alongX ? w : 0),
        ),
      },
    });
  };

  /** Along the centre line of `r`, from the side wall (inset) to the cross aisle. */
  const lightAlong = (aisle: LightedAisleKind, side: HallSide, r: Rect): void => {
    const z = (r.minZ + r.maxZ) / 2;
    const wallEnd =
      side === "near" ? r.minX + LIGHT_FIXTURE_END_INSET : r.maxX - LIGHT_FIXTURE_END_INSET;
    const innerEnd = side === "near" ? r.maxX : r.minX;
    light(
      aisle,
      vec3(Math.min(wallEnd, innerEnd), LIGHT_FIXTURE_HEIGHT, z),
      vec3(Math.max(wallEnd, innerEnd), LIGHT_FIXTURE_HEIGHT, z),
    );
  };

  for (const { side, rows } of sides) {
    rows.forEach((row, k) => {
      // The aisle on the smaller-z side of `row`, between it and the Row before it on this side
      // of this block, and after the last Row the aisle on its larger-z side.
      const bands: { aisle: AisleSegment; before: RowPlacement | null }[] = [
        { aisle: row.facing === -1 ? row.frontAisle : row.rearAisle, before: rows[k - 1] ?? null },
      ];
      if (k === rows.length - 1) {
        bands.push({ aisle: row.facing === -1 ? row.rearAisle : row.frontAisle, before: null });
      }
      for (const { aisle, before } of bands) {
        // A Block_Aisle takes its own Light_Fixtures below, none for the Rows beside it.
        if (aisle.kind === "block") continue;
        const r = aisle.rect;
        const z = (r.minZ + r.maxZ) / 2;
        lightAlong(aisle.kind === "outer" ? "outer" : aisle.face, side, r);
        // Only a shared aisle pairs two Rows, never a Block_Aisle or an outer aisle.
        const kind = temperatureAisleKind(aisle);
        if (before === null || kind === null) continue;
        const extents = [rowExtentX(before, units), rowExtentX(row, units)].filter(
          (e) => e !== null,
        );
        if (extents.length === 0) continue;
        const minX = Math.min(...extents.map((e) => e[0]));
        const maxX = Math.max(...extents.map((e) => e[1]));
        const pair: readonly [RowId, RowId] = [before.id, row.id];
        temperatureAisles.push({
          kind,
          pattern: kind === "cold" ? "perforated" : "plain",
          rect: rect(minX, r.minZ, maxX, r.maxZ),
          rows: pair,
        });
        const rowNames: readonly [string, string] = [
          shortRowName(before.id, dataHallId),
          shortRowName(row.id, dataHallId),
        ];
        const signY = AISLE_SIGN_BOTTOM_HEIGHT + AISLE_SIGN_HEIGHT / 2;
        for (const end of ["start", "end"] as const) {
          aisleSigns.push({
            kind,
            end,
            face: verticalFace(
              vec3(end === "start" ? minX : maxX, signY, z),
              vec3(end === "start" ? -1 : 1, 0, 0),
              AISLE_SIGN_WIDTH,
              AISLE_SIGN_HEIGHT,
            ),
            title: kind === "cold" ? "Cold aisle" : "Hot aisle",
            zoneLabel: zoneLabel(regionName, row.availabilityZone),
            rowNames,
          });
        }
      }
    });
  }

  for (const blockAisle of blockAisles) {
    lightAlong("block", "near", blockAisle.near);
    lightAlong("block", "far", blockAisle.far);
  }

  // The cross fixture runs the length of the spine, through every Block_Aisle.
  if (sides.some(({ rows }) => rows.length > 0)) {
    const x = (crossAisle.minX + crossAisle.maxX) / 2;
    light(
      "cross",
      vec3(x, LIGHT_FIXTURE_HEIGHT, crossAisle.minZ + LIGHT_FIXTURE_END_INSET),
      vec3(x, LIGHT_FIXTURE_HEIGHT, crossAisle.maxZ - LIGHT_FIXTURE_END_INSET),
    );
  }

  return {
    floor: { rect: bounds, tileSize: FLOOR_TILE_SIZE, jointWidth: FLOOR_JOINT_WIDTH },
    ceiling: { rect: bounds, height: CEILING_HEIGHT },
    walls,
    door,
    lightFixtures,
    coolingUnits,
    temperatureAisles,
    aisleSigns,
    freeRackPositions,
  };
}

// ---- The Walkable_Area -------------------------------------------------------------------------

/**
 * The Camera_Body (hall-polish Requirement 45, criterion 1; design choice 49; decisions items 85
 * and 89, the latter open and built as proposed): the least distance, in metres, that the
 * Navigation_Controller keeps between the camera's floor position and every Rack footprint, every
 * Cooling_Unit, and every wall, outside the Overhead_View and the Arrival_Transition. Every aisle
 * is at least MIN_AISLE_WIDTH = 1.2 m wide, so a corridor of at least 0.6 m stays open, and the
 * camera sees from 0.05 m (`CAMERA_NEAR`), so a Rack face stays beyond the near plane.
 */
export const CAMERA_BODY = 0.3;

/**
 * The floor area that keeps `body` metres from the walls and from every Row obstacle (the Row's
 * Rack footprints with its Cooling_Unit): `bounds` inset by `body` and each obstacle grown by
 * `body` on every side. Growing the rectangles square keeps at least `body` from every footprint,
 * and `body` × √2 at its corners, and keeps the area a rectangle minus axis-aligned rectangles, so
 * `clampToWalkable` stays exact and `floorGuide` keeps its corner graph. With `body` 0 it is the
 * Walkable_Area itself.
 */
export interface BodyArea {
  bounds: Rect;
  obstacles: readonly Rect[];
}

const cameraBodyAreas = new WeakMap<HallGeometry, BodyArea>();

/** The `BodyArea` of `body` metres; memoized per geometry for the Camera_Body. */
export function bodyArea(geometry: HallGeometry, body = 0): BodyArea {
  if (!(body > 0)) return { bounds: geometry.bounds, obstacles: geometry.obstacles };
  const memo = body === CAMERA_BODY;
  const cached = memo ? cameraBodyAreas.get(geometry) : undefined;
  if (cached !== undefined) return cached;
  const b = geometry.bounds;
  const area: BodyArea = {
    bounds: rect(b.minX + body, b.minZ + body, b.maxX - body, b.maxZ - body),
    obstacles: geometry.obstacles.map((o) =>
      rect(o.minX - body, o.minZ - body, o.maxX + body, o.maxZ + body),
    ),
  };
  if (memo) cameraBodyAreas.set(geometry, area);
  return area;
}

/**
 * Whether the floor point `p` lies in the Walkable_Area, edges included, and, with `body`, keeps
 * `body` metres from the walls and from every Row obstacle (`bodyArea`). Camera positions pass
 * CAMERA_BODY; the floor test of a pick passes nothing.
 */
export function isWalkable(geometry: HallGeometry, p: Vec2, body = 0): boolean {
  const area = bodyArea(geometry, body);
  return rectContains(area.bounds, p) && !area.obstacles.some((o) => rectContainsStrict(o, p));
}

/**
 * Returns `p` when it lies in the Walkable_Area (with `body`, in its `bodyArea`), and otherwise
 * the nearest point of that area to `p` (Requirement 2, criterion 3; Requirement 6, criterion 9;
 * hall-polish Requirement 45, criterion 1). Exact because every Row footprint keeps at least the
 * aisle width (at least 1.2 m) from the walls and from every other footprint, so with a body of up
 * to 0.3 m every grown obstacle still keeps at least 0.6 m from the inset walls and from every
 * other grown obstacle: a point outside the inset walls is nearest to its clamp onto them, which
 * no grown obstacle touches, and a point inside a grown obstacle is nearest to its boundary.
 */
export function clampToWalkable(geometry: HallGeometry, p: Vec2, body = 0): Vec2 {
  const area = bodyArea(geometry, body);
  const inBounds = clampToRect(area.bounds, p);
  for (const obstacle of area.obstacles) {
    if (rectContainsStrict(obstacle, inBounds)) return nearestOnRectBoundary(obstacle, inBounds);
  }
  return inBounds;
}

// ---- Helpers ----------------------------------------------------------------------------------

function resolveOptions(options: Partial<GeometryOptions>): GeometryOptions {
  const resolved: GeometryOptions = {
    aisleWidth: atLeastMinimum(options.aisleWidth, DEFAULT_GEOMETRY_OPTIONS.aisleWidth),
    crossAisleWidth: atLeastMinimum(
      options.crossAisleWidth,
      DEFAULT_GEOMETRY_OPTIONS.crossAisleWidth,
    ),
    racksPerRow: wholeRacksPerRow(options.racksPerRow),
  };
  // Copied only when given, so the options of callers without a table keep their three keys.
  if (options.faceFurniture !== undefined) resolved.faceFurniture = options.faceFurniture;
  return resolved;
}

/**
 * A whole Racks_Per_Row within `CORE_SETTING_RANGES.racksPerRow`, else the default 20 for an
 * absent, non-finite, fractional, or out-of-range value (design choice 31; Error Handling).
 */
function wholeRacksPerRow(value: number | undefined): number {
  const { min, max } = CORE_SETTING_RANGES.racksPerRow;
  return value !== undefined && Number.isInteger(value) && value >= min && value <= max
    ? value
    : DEFAULT_GEOMETRY_OPTIONS.racksPerRow;
}

function atLeastMinimum(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(MIN_AISLE_WIDTH, value)
    : fallback;
}

/**
 * A vertical face with a horizontal `normal`, whose `right` is the right of a viewer looking at it
 * along `-normal`: (-normal) × up = (normal.z, 0, -normal.x), written without negative zeros.
 */
function verticalFace(center: Vec3, normal: Vec3, width: number, height: number): PlaneRect {
  return { center, normal, right: vec3(normal.z, 0, 0 - normal.x), up: UP, width, height };
}

function placeRack(
  rack: Rack,
  row: RowId,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  facing: Facing,
): RackPlacement {
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const slotCount = Math.max(1, rack.slotCount);
  const front = vec3(0, 0, facing);
  const local = localBoxer(cx, cz, facing);
  const F = RACK_FRAME;
  const halfW = RACK_WIDTH / 2;
  const halfD = RACK_DEPTH / 2;
  // Local x runs to the right of a viewer at the front; local z toward the front.
  const sideIn = halfW - F.sidePanelThickness; // inner face of a side panel: 0.290
  const postOut = sideIn - F.channelWidth; // outer edge of a post: 0.270
  const postIn = postOut - F.postWidth; // inner edge of a post: 0.242
  const bottom = F.slotsBottom;
  const top = F.slotsTop;
  const post = (x0: number, x1: number, zOuter: number, inward: number) =>
    local(x0, x1, bottom, top, zOuter, zOuter + inward * F.postDepth);
  const frame: RackFrame = {
    sidePanels: sortedByX(
      local(-halfW, -sideIn, 0, top, -halfD, halfD),
      local(sideIn, halfW, 0, top, -halfD, halfD),
    ),
    posts: {
      frontLeft: post(-postOut, -postIn, halfD, -1),
      frontRight: post(postIn, postOut, halfD, -1),
      // Seen from the rear, the viewer's left is local +x.
      rearLeft: post(postIn, postOut, -halfD, 1),
      rearRight: post(-postOut, -postIn, -halfD, 1),
    },
    topCap: local(-halfW, halfW, top, RACK_HEIGHT, -halfD, halfD),
    plinth: local(-sideIn, sideIn, 0, F.plinthHeight, -halfD, halfD),
  };
  const managerIn = -halfD + F.cableManagerDepth;
  const rearFittings: RearFittings = {
    cableManagers: [
      local(postOut, sideIn, bottom, top, -halfD, managerIn),
      local(-sideIn, -postOut, bottom, top, -halfD, managerIn),
    ],
    powerStrips: [
      local(postOut, sideIn, bottom, top, managerIn, managerIn + F.powerStripDepth),
      local(-sideIn, -postOut, bottom, top, managerIn, managerIn + F.powerStripDepth),
    ],
  };
  const channel = (face: PanelFace, side: "left" | "right", sign: 1 | -1): CableChannel => {
    // `sign` is the local x side of the channel; `out` the local z of the face's outer plane.
    const out = face === "front" ? halfD : -halfD;
    const inward = face === "front" ? -1 : 1;
    return {
      face,
      side,
      acrossFrom: cx + facing * sign * postOut,
      acrossTo: cx + facing * sign * sideIn,
      deepFrom: cz + facing * out,
      deepTo: cz + facing * (out + inward * F.cableManagerDepth),
      bottom,
      top,
    };
  };
  const blankingSlots = blankingSlotsOf(rack);
  return {
    id: rack.id,
    row,
    position: rack.position,
    rackKind: rack.rackKind,
    slotCount: rack.slotCount,
    slotHeight: SLOTS_HEIGHT / slotCount,
    frame,
    rearFittings,
    blankingSlots,
    core: local(
      -postIn,
      postIn,
      bottom,
      top,
      -halfD + F.equipmentSetBack,
      halfD - F.equipmentSetBack,
    ),
    cableManagerLanes: {
      across: F.cableManagerLanesAcross,
      deep: F.cableManagerLanesDeep,
      channels: [
        channel("front", "left", -1),
        channel("front", "right", 1),
        channel("rear", "left", 1),
        channel("rear", "right", -1),
      ],
    },
    facing,
    footprint: rect(minX, minZ, maxX, maxZ),
    box: { min: vec3(minX, 0, minZ), max: vec3(maxX, RACK_HEIGHT, maxZ) },
    transform: mat4FromBasis(vec3(facing, 0, 0), UP, front, vec3(cx, 0, cz)),
    frontFace: verticalFace(
      vec3(cx, RACK_HEIGHT / 2, cz + (facing * RACK_DEPTH) / 2),
      front,
      RACK_WIDTH,
      RACK_HEIGHT,
    ),
    rearFace: verticalFace(
      vec3(cx, RACK_HEIGHT / 2, cz - (facing * RACK_DEPTH) / 2),
      vec3(0, 0, -facing),
      RACK_WIDTH,
      RACK_HEIGHT,
    ),
    beacon: vec3(cx, BEACON_BASE_HEIGHT, cz),
  };
}

function placeEquipment(
  rack: RackPlacement,
  entityKey: EntityKey,
  equipmentKind: KindName,
  firstSlot: number,
  slotSpan: number,
): EquipmentGeometry {
  const F = RACK_FRAME;
  const minY = F.slotsBottom + (firstSlot - 1) * rack.slotHeight + F.slotGap / 2;
  const maxY = F.slotsBottom + (firstSlot - 1 + slotSpan) * rack.slotHeight - F.slotGap / 2;
  const midY = (minY + maxY) / 2;
  const height = maxY - minY;
  const halfD = RACK_DEPTH / 2 - F.equipmentSetBack;
  const cx = rack.frontFace.center.x;
  const cz = (rack.footprint.minZ + rack.footprint.maxZ) / 2;
  const box = localBoxer(cx, cz, rack.facing)(
    -F.equipmentWidth / 2,
    F.equipmentWidth / 2,
    minY,
    maxY,
    -halfD,
    halfD,
  );
  return {
    entityKey,
    equipmentKind,
    rack: rack.id,
    firstSlot,
    slotSpan,
    box,
    frontFace: {
      ...rack.frontFace,
      center: vec3(cx, midY, cz + rack.facing * halfD),
      width: F.equipmentWidth,
      height,
    },
    rearFace: {
      ...rack.rearFace,
      center: vec3(cx, midY, cz - rack.facing * halfD),
      width: F.equipmentWidth,
      height,
    },
  };
}

/**
 * A function from a Rack-local box (x to the right of a viewer at the front, y up, z toward the
 * front, origin at the footprint centre on the floor) to the world box of a Rack centred at
 * (cx, cz) that faces `facing`.
 */
function localBoxer(
  cx: number,
  cz: number,
  facing: Facing,
): (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => Box3 {
  return (x0, x1, y0, y1, z0, z1) => {
    const ax = cx + facing * x0;
    const bx = cx + facing * x1;
    const az = cz + facing * z0;
    const bz = cz + facing * z1;
    return {
      min: vec3(Math.min(ax, bx), Math.min(y0, y1), Math.min(az, bz)),
      max: vec3(Math.max(ax, bx), Math.max(y0, y1), Math.max(az, bz)),
    };
  };
}

/** The Rack_Slots of `rack`, ascending, that none of its placements occupies. */
export function blankingSlotsOf(rack: Rack): number[] {
  const occupied = new Set<number>();
  for (const p of rack.placements) {
    for (let s = p.firstSlot; s < p.firstSlot + p.slotSpan; s++) occupied.add(s);
  }
  const slots: number[] = [];
  for (let s = 1; s <= Math.max(1, rack.slotCount); s++) if (!occupied.has(s)) slots.push(s);
  return slots;
}

function sortedByX(a: Box3, b: Box3): readonly [Box3, Box3] {
  return a.min.x <= b.min.x ? [a, b] : [b, a];
}
