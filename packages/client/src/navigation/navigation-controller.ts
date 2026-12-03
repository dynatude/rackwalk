// The Navigation_Controller (hall-view design.md, "Navigation and picking (Navigation_Controller,
// mixed)" and design choice 12; tasks.md, task 16.1). It moves and orients the camera of the
// Hall_View:
// - walking at the Rackwalk_Settings walking speed while movement keys are held, kept inside the
//   Walkable_Area by `clampToWalkable` with the Camera_Body (`CAMERA_BODY`, 0.3 m from every Rack
//   footprint, Cooling_Unit, and wall in every walk, turn, move, clamp, Guided_Walk, View_Link
//   pose, and the pose after leaving the Overhead_View; hall-polish Requirement 45, criterion 1)
//   (Requirement 2, criteria 1 and 3), or running at 3 times
//   that speed, at most 8 metres per second, while Shift is held too (`setRunning`, `walkSpeed`;
//   hall-polish Requirement 15, criterion 9);
// - the hold-to-look Pointer_Look_Mode: between `beginLook` and `endLook` horizontal pointer
//   movement turns the camera and vertical pointer movement tilts it within ±PITCH_LIMIT. It never
//   uses the Pointer Lock API, so Escape stays free (Requirement 2, criterion 2; design choice 12);
// - the held look keys (`pressLook`, `releaseLook`), which tilt the view at
//   LOOK_KEY_RADIANS_PER_SECOND, and `levelView`, a camera move back to pitch 0 (user decision,
//   bugfix `low-equipment-not-visible`, Requirement 2.3). Walking, the Overview_Map move, and the
//   clamp keep the pitch; the Hall_Entrance looks down by ENTRANCE_PITCH (hall-polish design
//   choice 51), and the initial pose, the Benchmark_Walk, and the pose after leaving the
//   Overhead_View are level;
// - the held Turn_Keys (`pressTurn`, `releaseTurn`), which turn the heading at
//   TURN_KEY_RADIANS_PER_SECOND, 90° per second, left raising it and right lowering it, with both
//   held together cancelling out. A press ends a running animated move where it stands, and the
//   rate does not change with reduced motion. One frame composes walking, tilting, and turning
//   (user decision, spec `turning-needs-right-button`, Requirement 1);
// - `turnBy(radians)`, the Turn_Entry_Point that the Sideways_Scroll uses: it turns only the
//   heading, at once and whether or not Pointer_Look_Mode is active, and ends a running move at
//   its current pose. `look` still acts only inside Pointer_Look_Mode (spec
//   `turning-needs-right-button`, Requirement 6);
// - camera moves that follow the shortest walkable path of `floorGuide`, ease in and out, and last
//   0.4 seconds plus 1 second for each 15 metres of the path, at most 1 second (`moveDurationMs`;
//   hall-polish Requirement 10, criterion 5), or jump when the operating system or the
//   Rackwalk_Settings ask for reduced motion (Requirement 2, criterion 5; Requirement 9,
//   criterion 5; hall-polish Requirement 15, criterion 13);
// - the Hall_Entrance when a Data_Hall is opened (Requirement 1, criterion 8; Requirement 5,
//   criterion 29), and the moves of Go_To, search results, Next_Issue, the Rear_Panel control of
//   the details, and the face-the-other-panel key (Requirement 2, criteria 7 and 8; Requirement 4,
//   criterion 17; Requirement 5, criterion 9; Requirement 9, criterion 12). A move whose Data_Hall
//   is not open yet opens it first and is applied, without animation, when the geometry of that
//   Data_Hall arrives through `setGeometry`;
// - the Arrival_Transition (`arrive`; hall-polish Requirement 10, criteria 6 to 8, task 21.3):
//   from behind the door, outside the Walkable_Area and unclamped, to the Hall_Entrance within
//   1.5 seconds while `doorOpen` opens the door, ended at the Hall_Entrance by any input or camera
//   move, skipped under reduced motion or with `transition: false`, reported as the `arrival`
//   animation, not recorded in the Viewpoint_History, and followed by `onArrived`;
// - the clamp into the new Walkable_Area after a Layout change (Requirement 6, criterion 9);
// - the Viewpoint_History (`viewpoint-history.ts`; hall-polish Requirement 15, criteria 11 and
//   12): `recordedMove` is the one entry point that records the pose from before each move of
//   criterion 11, and `back` returns to the most recent recorded pose and removes it;
// - the zoom (hall-polish Requirement 15, criteria 6, 7, 14; task 19.9): `fovY` is the vertical
//   field of view of the base (`baseFovDegrees`, the Rackwalk_Settings field of view, read live;
//   60 degrees when absent) times the zoom factor. Holding the zoom key (`pressZoom`,
//   `releaseZoom`) narrows it to one third and the release returns to the base; each 100 vertical
//   Scroll_Pixels (`zoomByPixels`) narrows or widens it by one 10 percent step within one third
//   and the base. A change eases over ZOOM_DURATION_MS as the `zoom` animation of the frame need,
//   or jumps in steps under reduced motion; `onFovChange` reports each new field of view;
// - the Overhead_View (hall-polish Requirement 15, criteria 1 to 5; task 19.12): `toggleOverheadView`
//   raises the camera to 12 m pitched 60° down toward the floor point it faced and brings it back
//   to eye height at the walkable point nearest the floor point below the view centre. While it is
//   active, the movement keys pan within the walls at 4 times the walking speed (`panStep`, not the
//   walkable clamp of `walkStep`), the Turn_Keys turn, the look keys set the height from 6 to 30 m
//   (`heightStep`), and moves take the straight line instead of `floorGuide`. An Overhead_View pose
//   is any pose above the ceiling (`isOverheadPose`), so a recorded one returns to it on Back;
//   `onOverheadChange` reports each start and end for the frame need and the decoration layer;
// - the Guided_Walk (hall-polish Requirement 20, criteria 5 to 8; task 22.7): `startGuidedWalk`
//   walks the Benchmark_Walk loop of `bench/benchmark-walk.ts` at the walking speed, again and
//   again, as the `guided-walk` animation, and `onGuidedCaption` reports each leg's caption; under
//   reduced motion it moves at once to the start of each leg every 6 seconds on the injected
//   timers. `stopGuidedWalk` and every other camera input or move stop it where the camera is.
//
// The step functions (`walkStep`, `lookStep`, `pitchStep`, `turnStep`, `clampPose`, `planMove`,
// `movePose`) are
// pure. The class is the impure shell: the clock and the animation frame are injected (`NavigationClock`), so tests drive
// it with a fake clock. It changes no selection and no Interactive_Mode; callers do that, for a
// search result through `onArrive`.
import type {
  ComponentKey,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  PanelFace,
  SearchRecord,
} from "@rackwalk/contract";
import {
  type BenchmarkWalk,
  benchmarkWalk,
  legIndexAt,
  type WalkLegCaption,
  walkLegs,
  walkPoseAt,
} from "../bench/benchmark-walk.js";
import {
  CAMERA_BODY,
  CEILING_HEIGHT,
  clampPitch,
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  PITCH_LIMIT,
  type Pose,
  WALL_THICKNESS,
} from "../geometry/place-hall.js";
import { distance2, toFloor, type Vec2, vec2, vec3 } from "../geometry/vec.js";
import type { Movement } from "../input/key-map.js";
import {
  HALL_FOV_Y_DEGREES,
  ZOOM_MAX_FACTOR,
  ZOOM_MIN_FACTOR,
  ZOOM_STEP_PIXELS,
  zoomedFovY,
  zoomStep,
} from "../renderer/camera.js";
import { routeSearchResult, type SearchRoute } from "../search/route-result.js";
import type { Settings } from "../settings/settings.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { facePanel } from "./face-panel.js";
import { floorGuide, pathLength } from "./floor-guide.js";
import { landingPose } from "./landing.js";
import type { NextIssueTarget } from "./next-issue.js";
import { type Viewpoint, ViewpointHistory, type ViewpointMove } from "./viewpoint-history.js";

// ---- Constants ----------------------------------------------------------------------------------

/** The length of an animated camera move along a path of no length, in milliseconds. */
export const MIN_MOVE_DURATION_MS = 400;
/** The longest animated camera move, in milliseconds: 1 second (Req 2.5; hall-polish Req 10.5). */
export const MAX_MOVE_DURATION_MS = 1000;
/** The path length that adds 1 second to an animated camera move, in metres. */
export const MOVE_METRES_PER_SECOND = 15;
/**
 * The camera turn per pixel of pointer movement in Pointer_Look_Mode, in radians, for the heading
 * and for the pitch alike.
 */
export const LOOK_RADIANS_PER_PIXEL = 0.003;

/**
 * The camera turn per pixel of Pointer_Look_Mode and of the Sideways_Scroll for the look
 * sensitivity of the Rackwalk_Settings: LOOK_RADIANS_PER_PIXEL times `sensitivity` (hall-polish
 * Requirement 17, criterion 8). A sensitivity that is not a positive finite number counts as 1.
 */
export function lookRadiansPerPixel(sensitivity: number | undefined): number {
  return sensitivity !== undefined && Number.isFinite(sensitivity) && sensitivity > 0
    ? LOOK_RADIANS_PER_PIXEL * sensitivity
    : LOOK_RADIANS_PER_PIXEL;
}
/**
 * The tilt of the view per second while a look key is held, in radians: 45 degrees per second
 * (user decision, bugfix `low-equipment-not-visible`).
 */
export const LOOK_KEY_RADIANS_PER_SECOND = Math.PI / 4;
/**
 * The longest time that one walking frame advances, in seconds, so a stalled frame does not throw
 * the camera across the hall.
 */
export const MAX_WALK_SECONDS = 0.25;
/**
 * The longest distance that one clamped walking sub-step covers, in metres: less than half of the
 * narrowest Row footprint (one 0.6 m Rack), so a step never comes out on the far side of a Row.
 */
export const MAX_WALK_SUBSTEP = 0.25;

/** The factor on the walking speed while Shift is held with a movement key (hall-polish Req 15.9). */
export const RUN_SPEED_FACTOR = 3;
/** The highest running speed, in metres per second (hall-polish Req 15.9; decisions item 9). */
export const MAX_RUN_SPEED = 8;

/**
 * The walking speed in metres per second: `walkingSpeed` itself, or while running
 * RUN_SPEED_FACTOR times it, at most MAX_RUN_SPEED (hall-polish Requirement 15, criterion 9).
 */
export function walkSpeed(walkingSpeed: number, running: boolean): number {
  return running ? Math.min(walkingSpeed * RUN_SPEED_FACTOR, MAX_RUN_SPEED) : walkingSpeed;
}

/** The direction of a held look key: up tilts the view up, down tilts it down. */
export type LookDirection = "up" | "down";

/** The turn rate of a held Turn_Key, in radians per second: 90° per second (Req 1.3). */
export const TURN_KEY_RADIANS_PER_SECOND = Math.PI / 2;

/** The direction of a held Turn_Key: left raises the heading, right lowers it. */
export type TurnDirection = "left" | "right";

export type { ViewpointMove } from "./viewpoint-history.js";

export type HistoryListener = (size: number) => void;

/** The length of an animated zoom change, in milliseconds (none under reduced motion). */
export const ZOOM_DURATION_MS = 150;

/** A running zoom animation from one zoom factor to another. */
interface ZoomMove {
  from: number;
  to: number;
  start: number;
}

/** The zoom factor of `move` at `now`, eased in and out, and whether the animation is done. */
export function zoomFactorAt(
  move: { from: number; to: number; start: number },
  now: number,
): { factor: number; done: boolean } {
  const t = (now - move.start) / ZOOM_DURATION_MS;
  if (!(t < 1)) return { factor: move.to, done: true };
  const s = t <= 0 ? 0 : t * t * (3 - 2 * t);
  return { factor: move.from + (move.to - move.from) * s, done: false };
}

export type FovListener = (fovY: number) => void;

// ---- Overhead_View (hall-polish Requirement 15, criteria 1 to 5; design choices 7 and 16) -------

/** The camera height on entering the Overhead_View, in metres (Req 15.1). */
export const OVERHEAD_HEIGHT = 12;
/** The lowest camera height of the Overhead_View, in metres (Req 15.3). */
export const OVERHEAD_MIN_HEIGHT = 6;
/** The highest camera height of the Overhead_View, in metres (Req 15.3). */
export const OVERHEAD_MAX_HEIGHT = 30;
/** The pitch of the Overhead_View: 60 degrees down, which is −PITCH_LIMIT (Req 15.1). */
export const OVERHEAD_PITCH = -PITCH_LIMIT;
/** The factor on the walking speed of the pan in the Overhead_View (Req 15.3). */
export const OVERHEAD_SPEED_FACTOR = 4;
/** The height change per second while a look key is held in the Overhead_View, in metres. */
export const OVERHEAD_HEIGHT_METRES_PER_SECOND = 6;
/**
 * The distance ahead of the camera of the floor point that a camera at or above the horizon
 * faces, in metres: about the distance at which a User reads a panel.
 */
export const FACED_FLOOR_DISTANCE = 3;
/** The farthest floor point that a camera looking down counts as faced, in metres. */
export const FACED_FLOOR_MAX_DISTANCE = 15;

/**
 * Whether `pose` is a pose of the Overhead_View: above the ceiling, where no walking pose ever is.
 * Every Overhead_View pose stands at least OVERHEAD_MIN_HEIGHT up; every other pose at eye height.
 */
export function isOverheadPose(pose: Pose): boolean {
  return pose.position.y > CEILING_HEIGHT;
}

/** `p` held inside the walls of the Data_Hall (`bounds`), edges included. */
export function clampToWalls(geometry: Pick<HallGeometry, "bounds">, p: Vec2): Vec2 {
  const b = geometry.bounds;
  const x = Math.min(Math.max(p.x, b.minX), b.maxX);
  const z = Math.min(Math.max(p.z, b.minZ), b.maxZ);
  return x === p.x && z === p.z ? p : vec2(x, z);
}

/** The floor point `distance` metres ahead of the camera's floor point along its heading. */
function floorAhead(pose: Pose, distance: number): Vec2 {
  return vec2(
    pose.position.x + Math.sin(pose.heading) * distance,
    pose.position.z + Math.cos(pose.heading) * distance,
  );
}

/** The floor distance from the camera's floor point to where the view centre meets the floor. */
function viewCentreDistance(pose: Pose): number {
  return pose.position.y / Math.tan(-pose.pitch);
}

/**
 * The floor point that the camera faces (Req 15.1): where the centre of a downward view meets the
 * floor, at most FACED_FLOOR_MAX_DISTANCE ahead, or FACED_FLOOR_DISTANCE ahead for a view at or
 * above the horizon.
 */
export function facedFloorPoint(pose: Pose): Vec2 {
  const distance =
    pose.pitch < 0
      ? Math.min(viewCentreDistance(pose), FACED_FLOOR_MAX_DISTANCE)
      : FACED_FLOOR_DISTANCE;
  return floorAhead(pose, distance);
}

/**
 * The Overhead_View pose whose view centre is on the floor point `point` (Req 15.1): at `height`,
 * pitched OVERHEAD_PITCH, with `heading`, and its floor position held inside the walls (Req 15.3),
 * which can move the view centre off `point` near a wall.
 */
export function overheadPoseOver(
  geometry: Pick<HallGeometry, "bounds">,
  point: Vec2,
  heading: number,
  height: number,
): Pose {
  const back = height / Math.tan(-OVERHEAD_PITCH);
  const floor = clampToWalls(
    geometry,
    vec2(point.x - Math.sin(heading) * back, point.z - Math.cos(heading) * back),
  );
  return { position: vec3(floor.x, height, floor.z), heading, pitch: OVERHEAD_PITCH };
}

/**
 * The pose on entering the Overhead_View from `pose` (Req 15.1): OVERHEAD_HEIGHT up, pitched 60
 * degrees down, with the heading kept, looking toward the floor point that `pose` faced.
 */
export function enterOverheadPose(geometry: Pick<HallGeometry, "bounds">, pose: Pose): Pose {
  const faced = clampToWalls(geometry, facedFloorPoint(pose));
  return overheadPoseOver(geometry, faced, pose.heading, OVERHEAD_HEIGHT);
}

/** The floor point below the centre of the view of the Overhead_View pose `pose`. */
export function overheadViewCentre(pose: Pose): Vec2 {
  return floorAhead(pose, viewCentreDistance(pose));
}

/**
 * The pose on leaving the Overhead_View from `pose` (Req 15.4): at eye height, level, at the point
 * of the Walkable_Area nearest to the floor point below the centre of the view, heading kept.
 */
export function leaveOverheadPose(geometry: HallGeometry, pose: Pose): Pose {
  const floor = clampToWalkable(geometry, overheadViewCentre(pose), CAMERA_BODY);
  return { position: vec3(floor.x, EYE_HEIGHT, floor.z), heading: pose.heading, pitch: 0 };
}

/**
 * The Overhead_View pose after panning `seconds` (capped at MAX_WALK_SECONDS) at `speed` metres
 * per second in the held directions, parallel to the floor, with the floor position held inside
 * the walls (Req 15.3). The height and the pitch are kept; Racks do not stop the pan. Returns
 * `pose` itself when it does not move.
 */
export function panStep(
  geometry: Pick<HallGeometry, "bounds">,
  pose: Pose,
  held: ReadonlySet<Movement>,
  speed: number,
  seconds: number,
): Pose {
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  const direction = walkDirection(pose.heading, held);
  const distance = speed * time;
  if (!(distance > 0) || (direction.x === 0 && direction.z === 0)) return pose;
  const floor = clampToWalls(
    geometry,
    vec2(pose.position.x + direction.x * distance, pose.position.z + direction.z * distance),
  );
  if (floor.x === pose.position.x && floor.z === pose.position.z) return pose;
  return {
    position: vec3(floor.x, pose.position.y, floor.z),
    heading: pose.heading,
    pitch: pose.pitch,
  };
}

/**
 * The Overhead_View pose after holding the look keys `held` for `seconds` (capped at
 * MAX_WALK_SECONDS): "up" raises the camera and "down" lowers it by
 * OVERHEAD_HEIGHT_METRES_PER_SECOND per second, held from OVERHEAD_MIN_HEIGHT to
 * OVERHEAD_MAX_HEIGHT (Req 15.3). Both together cancel out. Returns `pose` itself when it does not
 * change.
 */
export function heightStep(pose: Pose, held: ReadonlySet<LookDirection>, seconds: number): Pose {
  const direction = (held.has("up") ? 1 : 0) - (held.has("down") ? 1 : 0);
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  if (direction === 0 || time === 0) return pose;
  const y = Math.min(
    Math.max(
      pose.position.y + direction * OVERHEAD_HEIGHT_METRES_PER_SECOND * time,
      OVERHEAD_MIN_HEIGHT,
    ),
    OVERHEAD_MAX_HEIGHT,
  );
  if (y === pose.position.y) return pose;
  return {
    position: vec3(pose.position.x, y, pose.position.z),
    heading: pose.heading,
    pitch: pose.pitch,
  };
}

export type OverheadListener = (active: boolean) => void;

// ---- Pure steps ---------------------------------------------------------------------------------

/** An angle in the interval from -π to π. */
export function wrapAngle(angle: number): number {
  const turn = 2 * Math.PI;
  const wrapped = (((angle + Math.PI) % turn) + turn) % turn;
  return wrapped - Math.PI;
}

/**
 * The unit floor direction of the held movements at `heading`, or the zero vector when they
 * cancel out or none is held. Forward is (sin h, cos h); right is (-cos h, sin h) (`vec.ts`).
 */
export function walkDirection(heading: number, held: ReadonlySet<Movement>): Vec2 {
  const forward = (held.has("forward") ? 1 : 0) - (held.has("backward") ? 1 : 0);
  const right = (held.has("right") ? 1 : 0) - (held.has("left") ? 1 : 0);
  const x = forward * Math.sin(heading) - right * Math.cos(heading);
  const z = forward * Math.cos(heading) + right * Math.sin(heading);
  const length = Math.hypot(x, z);
  return length === 0 ? vec2(0, 0) : vec2(x / length, z / length);
}

/**
 * The pose with its floor point clamped to the nearest point of the Walkable_Area that keeps the
 * Camera_Body (`CAMERA_BODY`; hall-polish Requirement 45, criterion 1); `pose` itself when it
 * already does. An
 * Overhead_View pose (`isOverheadPose`) is only held inside the walls, keeping its height (Req
 * 15.3), because the raised camera may stand above the Racks.
 */
export function clampPose(geometry: HallGeometry, pose: Pose): Pose {
  const floor = vec2(pose.position.x, pose.position.z);
  const clamped = isOverheadPose(pose)
    ? clampToWalls(geometry, floor)
    : clampToWalkable(geometry, floor, CAMERA_BODY);
  if (clamped.x === floor.x && clamped.z === floor.z) return pose;
  return {
    position: vec3(clamped.x, pose.position.y, clamped.z),
    heading: pose.heading,
    pitch: pose.pitch,
  };
}

/**
 * The pose after walking `seconds` (capped at MAX_WALK_SECONDS) at `speed` metres per second in
 * the held directions, clamped into the Walkable_Area after every sub-step (Req 2.1, 2.3).
 * Returns `pose` itself when it does not move.
 */
export function walkStep(
  geometry: HallGeometry,
  pose: Pose,
  held: ReadonlySet<Movement>,
  speed: number,
  seconds: number,
): Pose {
  const time = Math.min(Math.max(seconds, 0), MAX_WALK_SECONDS);
  const direction = walkDirection(pose.heading, held);
  const distance = speed * time;
  if (distance <= 0 || (direction.x === 0 && direction.z === 0)) return pose;
  const steps = Math.ceil(distance / MAX_WALK_SUBSTEP);
  const step = distance / steps;
  let floor = vec2(pose.position.x, pose.position.z);
  for (let i = 0; i < steps; i++) {
    floor = clampToWalkable(
      geometry,
      vec2(floor.x + direction.x * step, floor.z + direction.z * step),
      CAMERA_BODY,
    );
  }
  if (floor.x === pose.position.x && floor.z === pose.position.z) return pose;
  return {
    position: vec3(floor.x, pose.position.y, floor.z),
    heading: pose.heading,
    pitch: pose.pitch,
  };
}

/**
 * The pose after a pointer movement of `dx` by `dy` pixels in Pointer_Look_Mode: moving the
 * pointer right turns the camera right (Req 2.2), and moving it up (negative `dy`, as screen y
 * grows downward) tilts the view up, held within ±PITCH_LIMIT. A non-finite movement counts as 0.
 * Returns `pose` itself when it does not change.
 */
export function lookStep(
  pose: Pose,
  dx: number,
  dy = 0,
  radiansPerPixel = LOOK_RADIANS_PER_PIXEL,
): Pose {
  const x = Number.isFinite(dx) ? dx : 0;
  const y = Number.isFinite(dy) ? dy : 0;
  if (x === 0 && y === 0) return pose;
  const heading = x === 0 ? pose.heading : wrapAngle(pose.heading - x * radiansPerPixel);
  const pitch = y === 0 ? pose.pitch : clampPitch(pose.pitch - y * radiansPerPixel);
  if (heading === pose.heading && pitch === pose.pitch) return pose;
  return { position: pose.position, heading, pitch };
}

/**
 * The pose after holding the look keys `held` for `seconds` (capped at MAX_WALK_SECONDS): the
 * pitch changes by LOOK_KEY_RADIANS_PER_SECOND per second, up for "up" and down for "down", held
 * within ±PITCH_LIMIT. Both keys together cancel out. Returns `pose` itself when it does not change.
 */
export function pitchStep(pose: Pose, held: ReadonlySet<LookDirection>, seconds: number): Pose {
  const direction = (held.has("up") ? 1 : 0) - (held.has("down") ? 1 : 0);
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  if (direction === 0 || time === 0) return pose;
  const pitch = clampPitch(pose.pitch + direction * LOOK_KEY_RADIANS_PER_SECOND * time);
  if (pitch === pose.pitch) return pose;
  return { position: pose.position, heading: pose.heading, pitch };
}

/**
 * The pose after holding the Turn_Keys `held` for `seconds` (capped at MAX_WALK_SECONDS, a
 * negative or non-finite time counted as 0): the heading changes by TURN_KEY_RADIANS_PER_SECOND
 * per second, raised for "left" and lowered for "right", wrapped through `wrapAngle` into
 * [−π, π). Both directions together cancel out. The position and the pitch are unchanged.
 * Returns `pose` itself when no turn applies.
 */
export function turnStep(pose: Pose, held: ReadonlySet<TurnDirection>, seconds: number): Pose {
  const direction = (held.has("left") ? 1 : 0) - (held.has("right") ? 1 : 0);
  const time = Math.min(Math.max(Number.isFinite(seconds) ? seconds : 0, 0), MAX_WALK_SECONDS);
  if (direction === 0 || time === 0) return pose;
  const heading = wrapAngle(pose.heading + direction * TURN_KEY_RADIANS_PER_SECOND * time);
  if (heading === pose.heading) return pose;
  return { position: pose.position, heading, pitch: pose.pitch };
}

/**
 * An animated camera move from `from` to `to` along the floor polyline `path` of length `length`
 * metres, starting at `start` (clock milliseconds) and lasting `duration` milliseconds.
 */
export interface CameraMove {
  from: Pose;
  to: Pose;
  path: readonly Vec2[];
  length: number;
  start: number;
  duration: number;
}

/**
 * The length of an animated camera move along a path of `length` metres, in milliseconds: 0.4
 * seconds plus 1 second for each MOVE_METRES_PER_SECOND metres, at most MAX_MOVE_DURATION_MS
 * (hall-polish Requirement 10, criterion 5). A negative length counts as 0, a non-finite one as
 * the longest.
 */
export function moveDurationMs(length: number): number {
  if (Number.isNaN(length)) return MAX_MOVE_DURATION_MS;
  const metres = Math.max(0, length);
  return Math.min(
    MAX_MOVE_DURATION_MS,
    MIN_MOVE_DURATION_MS + (metres / MOVE_METRES_PER_SECOND) * 1000,
  );
}

/**
 * The animated move from `from` to `to` that starts at `start`. With a geometry, the target is
 * clamped into the Walkable_Area and the path is the shortest walkable path of `floorGuide`
 * (hall-polish Requirement 13, criterion 8), so every point of the move is walkable; without one,
 * the path is the straight floor line between the two poses. A move from or to an Overhead_View
 * pose takes the straight floor line too (the camera is above the Racks; hall-polish task 19.3),
 * and an Overhead_View target is only held inside the walls (`clampPose`).
 */
export function planMove(
  geometry: HallGeometry | null,
  from: Pose,
  to: Pose,
  start: number,
): CameraMove {
  const target = geometry === null ? to : clampPose(geometry, to);
  const a = toFloor(from.position);
  const b = toFloor(target.position);
  const path =
    geometry !== null && !isOverheadPose(from) && !isOverheadPose(target)
      ? floorGuide(geometry, a, target)
      : a.x === b.x && a.z === b.z
        ? [a]
        : [a, b];
  const length = pathLength(path);
  return { from, to: target, path, length, start, duration: moveDurationMs(length) };
}

/** The point at distance `s` along `path`, held to its ends. */
function pointAlong(path: readonly Vec2[], s: number): Vec2 {
  const first = path[0];
  if (first === undefined) return vec2(0, 0);
  let left = Math.max(0, s);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as Vec2;
    const b = path[i] as Vec2;
    const segment = distance2(a, b);
    if (left <= segment) {
      const f = segment === 0 ? 0 : left / segment;
      return vec2(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f);
    }
    left -= segment;
  }
  return path[path.length - 1] as Vec2;
}

/**
 * The pose of the move at `now`: eased in and out (smoothstep), at the eased distance along the
 * move's path, along the shorter turn, with the height, the heading, and the pitch on the same
 * easing (both ends lie within ±PITCH_LIMIT, so every pitch between them does too); `done` once
 * the move has lasted its duration, when the pose is exactly `to`.
 */
export function movePose(move: CameraMove, now: number): { pose: Pose; done: boolean } {
  const t = move.duration <= 0 ? 1 : (now - move.start) / move.duration;
  if (t >= 1) return { pose: move.to, done: true };
  const u = Math.max(0, t);
  const e = u * u * (3 - 2 * u);
  const { from, to } = move;
  const floor = pointAlong(move.path, e * move.length);
  const pose: Pose = {
    position: vec3(floor.x, from.position.y + (to.position.y - from.position.y) * e, floor.z),
    heading: wrapAngle(from.heading + wrapAngle(to.heading - from.heading) * e),
    pitch: from.pitch + (to.pitch - from.pitch) * e,
  };
  return { pose, done: false };
}

// ---- The Arrival_Transition (hall-polish Requirement 10, criteria 6 to 8; decisions item 8) -----

/** The length of the Arrival_Transition, in milliseconds (Req 10.6: within 1.5 seconds). */
export const ARRIVAL_DURATION_MS = 1500;
/** The time over which the door opens, from the start of the Arrival_Transition. */
export const ARRIVAL_DOOR_MS = 600;
/** The time the camera waits behind the door before it moves, so the door opens first. */
export const ARRIVAL_HOLD_MS = 300;
/** How far behind the outer face of the near wall the Arrival_Transition starts, in metres. */
export const ARRIVAL_BEHIND_DOOR = 1.2;

const smoothstep = (u: number): number => {
  const t = Math.min(1, Math.max(0, u));
  return t * t * (3 - 2 * t);
};

/**
 * The pose with which the Arrival_Transition starts: outside the near wall, ARRIVAL_BEHIND_DOOR
 * behind it, on the line of the door (`decoration.door`), with the height, heading, and pitch of
 * the Hall_Entrance. It lies outside the Walkable_Area by design and is never clamped. Pure.
 */
export function arrivalStartPose(
  geometry: Pick<HallGeometry, "bounds" | "entrance" | "decoration">,
): Pose {
  const { box } = geometry.decoration.door;
  const { entrance } = geometry;
  return {
    position: vec3(
      (box.min.x + box.max.x) / 2,
      entrance.position.y,
      geometry.bounds.minZ - WALL_THICKNESS - ARRIVAL_BEHIND_DOOR,
    ),
    heading: entrance.heading,
    pitch: entrance.pitch,
  };
}

/** One frame of the Arrival_Transition. */
export interface ArrivalStep {
  pose: Pose;
  /** How far the door is open, 0 closed to 1 open; 0 once the transition is done. */
  doorOpen: number;
  done: boolean;
}

/**
 * The Arrival_Transition `elapsed` milliseconds after its start: the door opens, eased, over
 * ARRIVAL_DOOR_MS; the camera waits ARRIVAL_HOLD_MS and then moves along the straight line from
 * `from` to `to`, eased in and out, so it stands exactly at `to` after ARRIVAL_DURATION_MS. Pure.
 */
export function arrivalStep(from: Pose, to: Pose, elapsed: number): ArrivalStep {
  if (!(elapsed < ARRIVAL_DURATION_MS)) return { pose: to, doorOpen: 0, done: true };
  const doorOpen = smoothstep(elapsed / ARRIVAL_DOOR_MS);
  const e = smoothstep((elapsed - ARRIVAL_HOLD_MS) / (ARRIVAL_DURATION_MS - ARRIVAL_HOLD_MS));
  const lerp = (a: number, b: number): number => a + (b - a) * e;
  const pose: Pose = {
    position: vec3(
      lerp(from.position.x, to.position.x),
      lerp(from.position.y, to.position.y),
      lerp(from.position.z, to.position.z),
    ),
    heading: wrapAngle(from.heading + wrapAngle(to.heading - from.heading) * e),
    pitch: lerp(from.pitch, to.pitch),
  };
  return { pose, doorOpen, done: false };
}

/** How a newly opened Data_Hall places the camera at its Hall_Entrance. */
export interface ArriveOptions {
  /**
   * False places the camera at the Hall_Entrance at once, as a View_Link does (task 22.5); absent
   * or true plays the Arrival_Transition unless reduced motion is requested (Req 10.8).
   */
  transition?: boolean;
}

/** Called when the camera reaches the Hall_Entrance of a newly opened Data_Hall (Req 10.9). */
export type ArrivedListener = (dataHall: DataHallId) => void;

// ---- The shell ----------------------------------------------------------------------------------

/** The injected clock and animation frame; the browser's is `browserNavigationClock`. */
export interface NavigationClock {
  /** Milliseconds, in the time base of `performance.now()`. */
  now(): number;
  requestFrame(callback: () => void): unknown;
  cancelFrame(handle: unknown): void;
}

/** A value read without subscribing, as `ReadonlySignal.peek` gives it. */
interface Peekable<T> {
  peek(): T;
}

/** The part of the `AppStore` that the Navigation_Controller uses. */
export interface NavigationStore {
  readonly currentDataHall: Peekable<DataHallId | null>;
  readonly displayed: Peekable<DisplayedState | null>;
  readonly declarations: Peekable<readonly ExtensionDeclarationPublic[]>;
  openDataHall(id: DataHallId): boolean;
  nextIssue(geometry: HallGeometry): NextIssueTarget | undefined;
}

export interface NavigationControllerDeps {
  store: NavigationStore;
  settings: Pick<Settings, "get">;
  clock: NavigationClock;
  /** Whether the operating system asks for reduced motion (Req 9.5); false when absent. */
  prefersReducedMotion?: () => boolean;
  /**
   * The base vertical field of view in degrees, which the zoom narrows (hall-polish Req 15.6, 15.7,
   * 17.10): the Rackwalk_Settings `fieldOfView` in `bootstrap`, read at each `fovY`, so a change
   * applies by the next frame. Absent: HALL_FOV_Y_DEGREES (60).
   */
  baseFovDegrees?: () => number;
  /** The timers of the reduced-motion Guided_Walk; absent: the global `setTimeout`. */
  timers?: NavigationTimers;
}

/** A move that waits for the geometry of its Data_Hall. */
interface PendingMove {
  dataHall: DataHallId;
  apply(geometry: HallGeometry, animate: boolean): void;
}

export type PoseListener = (pose: Pose) => void;

/**
 * The camera animations of the Navigation_Controller, as the frame loop names them
 * (`perf/frame-need.ts`): a held movement, look, or Turn_Key, an animated camera move, and an
 * animated zoom change.
 */
export type NavigationAnimation =
  | "camera-move"
  | "animated-move"
  | "zoom"
  | "arrival"
  | "guided-walk";

/** The caption of the Guided_Walk's current leg, or null once the Guided_Walk stops. */
export type GuidedCaptionListener = (caption: string | null) => void;

/** The injected timers of the reduced-motion Guided_Walk. */
export interface NavigationTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The time between the instant moves of the reduced-motion Guided_Walk (hall-polish Req 20.8). */
export const GUIDED_WALK_STEP_MS = 6000;

/** A running Guided_Walk (hall-polish Requirement 20, criteria 5 to 8). */
interface GuidedWalk {
  walk: BenchmarkWalk;
  legs: WalkLegCaption[];
  /** The clock time at which the current lap started; the walking form only. */
  start: number;
  /** The index of the leg whose caption is shown. */
  leg: number;
  /** Instant moves to the start of each leg, one every GUIDED_WALK_STEP_MS. */
  reduced: boolean;
  timer: unknown;
}

/** A running Arrival_Transition. */
interface Arrival {
  dataHall: DataHallId;
  from: Pose;
  to: Pose;
  start: number;
}
export type MotionListener = (animation: NavigationAnimation, running: boolean) => void;

export class NavigationController {
  readonly #deps: NavigationControllerDeps;
  readonly #listeners = new Set<PoseListener>();
  readonly #motionListeners = new Set<MotionListener>();
  /** The animations last reported to the motion listeners. */
  #keysMoving = false;
  #animatedMoving = false;
  #zoomMoving = false;
  #arrivalMoving = false;
  /** The running Arrival_Transition, or null. */
  #arrival: Arrival | null = null;
  /** How far the door is open in the current frame (`doorOpen`). */
  #doorOpen = 0;
  readonly #arrivedListeners = new Set<ArrivedListener>();
  readonly #fovListeners = new Set<FovListener>();
  /** The zoom factor of the current frame, from ZOOM_MIN_FACTOR to ZOOM_MAX_FACTOR. */
  #zoom = ZOOM_MAX_FACTOR;
  /** The zoom factor that the zoom eases to; equal to `#zoom` while no zoom animation runs. */
  #zoomTarget = ZOOM_MAX_FACTOR;
  #zoomMove: ZoomMove | null = null;
  #zoomHeld = false;
  /** The vertical Scroll_Pixels not yet spent on a whole zoom step. */
  #zoomPixels = 0;
  readonly #held = new Set<Movement>();
  /** Whether Shift is held, so that walking runs (hall-polish Req 15.9). */
  #running = false;
  readonly #lookHeld = new Set<LookDirection>();
  readonly #turnHeld = new Set<TurnDirection>();
  #geometry: HallGeometry | null = null;
  /**
   * W and the cross aisle of the last geometry given, kept while the geometry is briefly absent, so
   * that a change of W moves the camera with the Racks (`#followSideWidth`).
   */
  #lastFrame: { dataHall: DataHallId; sideRacks: number; crossAisleX: number } | null = null;
  /** The Data_Hall that the camera stands in; kept while its geometry is briefly absent. */
  #hallId: DataHallId | null = null;
  #pose: Pose = { position: vec3(0, EYE_HEIGHT, 0), heading: 0, pitch: 0 };
  #move: CameraMove | null = null;
  #pending: PendingMove | null = null;
  #lastStep = 0;
  #looking = false;
  #frame: unknown = null;
  #disposed = false;
  readonly #history = new ViewpointHistory<Viewpoint>();
  readonly #historyListeners = new Set<HistoryListener>();
  /** The depth of `recordedMove` calls, so that a nested one records nothing of its own. */
  #recordDepth = 0;
  readonly #overheadListeners = new Set<OverheadListener>();
  /** The Overhead_View state last reported to the overhead listeners. */
  #overheadReported = false;
  /** The running Guided_Walk, or null. */
  #guided: GuidedWalk | null = null;
  #guidedMoving = false;
  readonly #captionListeners = new Set<GuidedCaptionListener>();

  constructor(deps: NavigationControllerDeps) {
    this.#deps = deps;
  }

  /** The camera pose of the current frame. */
  get pose(): Pose {
    return this.#pose;
  }

  /** The geometry of the open Data_Hall, or null while none is drawn. */
  get geometry(): HallGeometry | null {
    return this.#geometry;
  }

  /** Whether Pointer_Look_Mode is active. */
  get looking(): boolean {
    return this.#looking;
  }

  /** Whether an animated camera move is running. */
  get moving(): boolean {
    return this.#move !== null;
  }

  /** Whether the Arrival_Transition is playing (hall-polish Req 10.6). */
  get arriving(): boolean {
    return this.#arrival !== null;
  }

  /**
   * How far the door of the open Data_Hall is open in the current frame, from 0 (closed) to 1:
   * above 0 only while the Arrival_Transition plays. The decoration layer reads it at each frame
   * (`DecorationLayer.setDoorOpen`).
   */
  get doorOpen(): number {
    return this.#doorOpen;
  }

  /**
   * Calls `listener` with the Data_Hall each time `arrive` brings the camera to the Hall_Entrance:
   * at the end of the Arrival_Transition, when an input ends it early, or at once without it.
   * Returns the unsubscribe function.
   */
  onArrived(listener: ArrivedListener): () => void {
    this.#arrivedListeners.add(listener);
    return () => this.#arrivedListeners.delete(listener);
  }

  /**
   * Places the camera at the Hall_Entrance of the drawn Data_Hall, as a newly opened Data_Hall
   * does (hall-polish Requirement 10, criteria 6 to 8): with the Arrival_Transition, the camera
   * starts behind the door (`arrivalStartPose`, outside the Walkable_Area and not clamped) and
   * moves to the Hall_Entrance within ARRIVAL_DURATION_MS, eased, while the door opens; a
   * movement, turn, or look key, Pointer_Look_Mode, or any other camera move ends it at once at the
   * Hall_Entrance, and that input then applies. Under reduced motion, or with `transition: false`,
   * the camera is placed at the Hall_Entrance at once. The Arrival_Transition is the `arrival`
   * animation of the motion listeners and is not recorded in the Viewpoint_History. False while no
   * geometry is drawn.
   */
  arrive(options: ArriveOptions = {}): boolean {
    const geometry = this.#geometry;
    if (geometry === null) return false;
    this.#cancelArrival();
    this.#interrupt();
    if (options.transition === false || this.#reducedMotion() || this.#disposed) {
      this.#place(geometry.entrance);
      this.#notifyArrived(geometry.dataHallId);
      return true;
    }
    const from = arrivalStartPose(geometry);
    this.#move = null;
    this.#arrival = {
      dataHall: geometry.dataHallId,
      from,
      to: geometry.entrance,
      start: this.#deps.clock.now(),
    };
    this.#setPose(from);
    this.#schedule();
    return true;
  }

  /**
   * The vertical field of view of the current frame in radians: the base field of view narrowed by
   * the zoom (Req 15.6, 15.7). The draw set, picking, and the size laws take it through
   * `hallCamera` (Req 15.8).
   */
  get fovY(): number {
    return zoomedFovY(this.#baseFovDegrees(), this.#zoom);
  }

  /** The zoom factor of the current frame: 1 for the base field of view, 1/3 at the narrowest. */
  get zoomFactor(): number {
    return this.#zoom;
  }

  /**
   * Calls `listener` with the new `fovY` whenever the zoom changes the field of view; returns the
   * unsubscribe function.
   */
  onFovChange(listener: FovListener): () => void {
    this.#fovListeners.add(listener);
    return () => this.#fovListeners.delete(listener);
  }

  /**
   * Whether the Overhead_View is active (hall-polish Requirement 15, criteria 1 to 5): the camera
   * stands in or moves to an Overhead_View pose, or still stands above the ceiling on its way down.
   * The decoration layer leaves out the ceiling and the Light_Fixtures meanwhile (Req 5.12).
   */
  get overheadView(): boolean {
    const target = this.#move?.to;
    return isOverheadPose(this.#pose) || (target !== undefined && isOverheadPose(target));
  }

  /**
   * Calls `listener` with the new state each time the Overhead_View becomes active or inactive,
   * which is an input of the frame (Req 21.1); returns the unsubscribe function.
   */
  onOverheadChange(listener: OverheadListener): () => void {
    this.#overheadListeners.add(listener);
    return () => this.#overheadListeners.delete(listener);
  }

  /**
   * The key and the control of the Overhead_View (Req 15.1, 15.2): enters it from a walking pose,
   * raising the camera to OVERHEAD_HEIGHT, pitched 60 degrees down toward the floor point that the
   * camera faced (`enterOverheadPose`), or leaves it to eye height, level, at the walkable point
   * nearest the floor point below the view centre, heading kept (`leaveOverheadPose`; Req 15.4).
   * Animated as every camera move, along the straight line, or at once under reduced motion; the
   * pose from before is recorded in the Viewpoint_History as `overhead-view` (Req 15.11). A running
   * enter or leave is finished first, so a press during it turns back from its end. False while no
   * geometry is drawn.
   */
  toggleOverheadView(): boolean {
    const geometry = this.#geometry;
    if (geometry === null) return false;
    return this.recordedMove("overhead-view", () => {
      this.#interrupt();
      const pose = this.#pose;
      this.#moveTo(
        isOverheadPose(pose)
          ? leaveOverheadPose(geometry, pose)
          : enterOverheadPose(geometry, pose),
      );
      return true;
    });
  }

  /** The number of poses in the Viewpoint_History, at most VIEWPOINT_HISTORY_LIMIT. */
  get historySize(): number {
    return this.#history.size;
  }

  /** The Viewpoint_History from the oldest to the most recent entry. */
  historyEntries(): readonly Viewpoint[] {
    return this.#history.entries();
  }

  /**
   * Calls `listener` with the Viewpoint_History's size whenever a pose is recorded or Back takes
   * one off, for the Back control; returns the unsubscribe function.
   */
  onHistoryChange(listener: HistoryListener): () => void {
    this.#historyListeners.add(listener);
    return () => this.#historyListeners.delete(listener);
  }

  /** Calls `listener` with each new pose; returns the unsubscribe function. */
  onPoseChange(listener: PoseListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Calls `listener` when a camera animation starts or ends: `camera-move` while a movement key,
   * look key, or Turn_Key is held, `animated-move` while an animated move runs (hall-polish
   * Requirement 21, criterion 4). Returns the unsubscribe function.
   */
  onMotionChange(listener: MotionListener): () => void {
    this.#motionListeners.add(listener);
    return () => this.#motionListeners.delete(listener);
  }

  /**
   * The geometry of the open Data_Hall, from `HallSync.onGeometry`, or null once it closed. A
   * pending move of that Data_Hall is applied; another Data_Hall puts the camera at its
   * Hall_Entrance (Req 1.8); a new geometry of the same Data_Hall clamps the camera into the new
   * Walkable_Area (Req 6.9).
   */
  setGeometry(geometry: HallGeometry | null): void {
    this.#geometry = geometry;
    if (geometry !== null) this.#followSideWidth(geometry);
    if (geometry === null) {
      this.#move = null;
      this.#cancelArrival();
      this.#stopGuided();
      this.#syncMotion();
      return;
    }
    // An Arrival_Transition of another Data_Hall ends without arriving.
    if (geometry.dataHallId !== this.#arrival?.dataHall) this.#cancelArrival();
    const pending = this.#pending;
    this.#pending = null;
    if (pending !== null && pending.dataHall === geometry.dataHallId) {
      this.#hallId = geometry.dataHallId;
      pending.apply(geometry, false);
      return;
    }
    if (geometry.dataHallId !== this.#hallId) {
      this.#hallId = geometry.dataHallId;
      this.#place(geometry.entrance);
      return;
    }
    const arrival = this.#arrival;
    if (arrival !== null) {
      // The Arrival_Transition goes on to the new Hall_Entrance; its pose behind the door is not
      // clamped into the Walkable_Area.
      this.#arrival = { ...arrival, from: arrivalStartPose(geometry), to: geometry.entrance };
      return;
    }
    const guided = this.#guided;
    const state = this.#deps.store.displayed.peek();
    if (guided !== null && state?.dataHallId === geometry.dataHallId) {
      // The Guided_Walk goes on along the path of the new Layout (hall-polish Req 20.5).
      guided.walk = benchmarkWalk(geometry, state, {
        speed: this.#deps.settings.get().walkingSpeed,
      });
      guided.legs = walkLegs(guided.walk, geometry);
      guided.leg = Math.min(guided.leg, guided.legs.length - 1);
      return;
    }
    const move = this.#move;
    this.#setPose(clampPose(geometry, this.#pose));
    // A running move continues from the clamped pose along a path of the new Walkable_Area.
    if (move !== null) this.#moveTo(move.to);
  }

  /**
   * Keeps the camera's place among the Racks when a new geometry of the same Data_Hall changes W
   * (hall-polish Requirement 44, criterion 8; design choice 48): W moves every Row and the cross
   * aisle across the hall (x) by 0.6 m per Rack of change, the near wall fixed, so the camera, the
   * target of a running move, and each Viewpoint_History pose of this Data_Hall move by the
   * distance that the cross aisle moved. `setGeometry` then clamps the camera with `clampPose`, as
   * for any new geometry, which keeps the Camera_Body (`CAMERA_BODY`; task 54.1). Another
   * Data_Hall, or the first geometry, moves nothing.
   */
  #followSideWidth(geometry: HallGeometry): void {
    const last = this.#lastFrame;
    this.#lastFrame = {
      dataHall: geometry.dataHallId,
      sideRacks: geometry.sideRacks,
      crossAisleX: geometry.crossAisle.minX,
    };
    if (
      last === null ||
      last.dataHall !== geometry.dataHallId ||
      this.#hallId !== geometry.dataHallId ||
      last.sideRacks === geometry.sideRacks
    ) {
      return;
    }
    const dx = geometry.crossAisle.minX - last.crossAisleX;
    if (dx === 0) return;
    const shift = (pose: Pose): Pose => ({
      ...pose,
      position: vec3(pose.position.x + dx, pose.position.y, pose.position.z),
    });
    const hall = geometry.dataHallId;
    this.#history.update((entry) =>
      entry.dataHall === hall ? { ...entry, pose: shift(entry.pose) } : entry,
    );
    if (this.#arrival !== null) return;
    if (this.#move !== null) this.#move = { ...this.#move, to: shift(this.#move.to) };
    this.#setPose(shift(this.#pose));
  }

  /**
   * Opens the Data_Hall from the Hall_Selector with the camera at its Hall_Entrance (Req 1.8).
   * With `arrival`, the camera arrives there through `arrive(arrival)` once the geometry is drawn
   * (hall-polish Req 10.6 to 10.8); without it, the camera is placed there at once. False when the
   * store does not list the Data_Hall.
   */
  openDataHall(id: DataHallId, arrival?: ArriveOptions): boolean {
    if (!this.#deps.store.openDataHall(id)) return false;
    this.#when(id, (geometry) => {
      if (arrival === undefined) this.#place(geometry.entrance);
      else this.arrive(arrival);
    });
    return true;
  }

  // ---- Guided_Walk (hall-polish Requirement 20, criteria 5 to 8; task 22.7) --------------------

  /** Whether the Guided_Walk runs. */
  get guidedWalking(): boolean {
    return this.#guided !== null;
  }

  /**
   * Calls `listener` with the caption of each leg that the Guided_Walk reaches, and with null when
   * it stops; returns the unsubscribe function.
   */
  onGuidedCaption(listener: GuidedCaptionListener): () => void {
    this.#captionListeners.add(listener);
    return () => this.#captionListeners.delete(listener);
  }

  /**
   * The Guided_Walk key and control (Req 20.5 to 20.8): walks the camera along the Benchmark_Walk
   * path of the drawn Data_Hall (`benchmarkWalk`) at the Rackwalk_Settings walking speed, from its
   * start and round the loop again and again, as the `guided-walk` animation of the frame need, and
   * reports the caption of each leg (`walkLegs`). Under reduced motion the camera instead moves at
   * once to the start of each leg, one leg every GUIDED_WALK_STEP_MS on the injected timers, with
   * the same captions; those moves are single input changes, not an animation. Any other camera
   * move, and `stopGuidedWalk`, stops it where the camera is. Not recorded in the
   * Viewpoint_History. Restarts a running one; false while no geometry or hall data is drawn.
   */
  startGuidedWalk(): boolean {
    const geometry = this.#geometry;
    const state = this.#deps.store.displayed.peek();
    if (this.#disposed || geometry === null || state?.dataHallId !== geometry.dataHallId) {
      return false;
    }
    this.#interrupt();
    this.#stopGuided();
    const walk = benchmarkWalk(geometry, state, { speed: this.#deps.settings.get().walkingSpeed });
    const legs = walkLegs(walk, geometry);
    const first = legs[0];
    if (first === undefined) return false;
    const reduced = this.#reducedMotion();
    const guided: GuidedWalk = {
      walk,
      legs,
      start: this.#deps.clock.now(),
      leg: 0,
      reduced,
      timer: null,
    };
    this.#guided = guided;
    this.#setPose(first.pose);
    this.#notifyCaption(first.caption);
    if (reduced) this.#scheduleGuidedStep(guided);
    else this.#schedule();
    return true;
  }

  /**
   * Stops the Guided_Walk with the camera where it is (Req 20.7): any key, a pointer move over the
   * Hall_View, or a click. True when one was running.
   */
  stopGuidedWalk(): boolean {
    return this.#stopGuided();
  }

  #stopGuided(): boolean {
    const guided = this.#guided;
    if (guided === null) return false;
    this.#guided = null;
    if (guided.timer !== null) this.#timers().clearTimeout(guided.timer);
    this.#syncMotion();
    this.#notifyCaption(null);
    return true;
  }

  #timers(): NavigationTimers {
    return (
      this.#deps.timers ?? {
        setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
        clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
      }
    );
  }

  /** The next instant move of the reduced-motion Guided_Walk, GUIDED_WALK_STEP_MS from now. */
  #scheduleGuidedStep(guided: GuidedWalk): void {
    guided.timer = this.#timers().setTimeout(() => {
      guided.timer = null;
      if (this.#guided !== guided) return;
      guided.leg = (guided.leg + 1) % guided.legs.length;
      const leg = guided.legs[guided.leg] as WalkLegCaption;
      this.#setPose(leg.pose);
      this.#notifyCaption(leg.caption);
      this.#scheduleGuidedStep(guided);
    }, GUIDED_WALK_STEP_MS);
  }

  #notifyCaption(caption: string | null): void {
    for (const listener of [...this.#captionListeners]) listener(caption);
  }

  /** The pose of the walking Guided_Walk at `now`, reporting the caption of a new leg. */
  #guidedStep(guided: GuidedWalk, now: number): void {
    const lap = guided.walk.lapDuration;
    let t = now - guided.start;
    if (t >= lap) {
      guided.start += Math.floor(t / lap) * lap;
      t = now - guided.start;
    }
    const leg = legIndexAt(guided.legs, t);
    const pose = walkPoseAt(guided.walk, t);
    this.#setPose(pose);
    if (leg !== guided.leg) {
      guided.leg = leg;
      this.#notifyCaption((guided.legs[leg] as WalkLegCaption).caption);
    }
  }

  // ---- Walking and looking ----------------------------------------------------------------------

  /** A movement key went down (Req 2.1). Walking takes over from an animated move. */
  press(movement: Movement): void {
    if (this.#held.has(movement)) return;
    if (this.#idle()) this.#lastStep = this.#deps.clock.now();
    this.#held.add(movement);
    this.#interrupt();
    this.#schedule();
  }

  /** A movement key went up. */
  release(movement: Movement): void {
    this.#held.delete(movement);
    this.#syncMotion();
  }

  /** Whether Shift is held, so that walking runs at `walkSpeed(…, true)`. */
  get running(): boolean {
    return this.#running;
  }

  /**
   * Shift went down or up, as the `shiftKey` of each key event reports it: while it is held,
   * walking runs at RUN_SPEED_FACTOR times the walking speed, at most MAX_RUN_SPEED (hall-polish
   * Requirement 15, criterion 9). It starts no motion of its own.
   */
  setRunning(running: boolean): void {
    this.#running = running;
  }

  /**
   * A look key went down: while it is held, each frame tilts the view by
   * LOOK_KEY_RADIANS_PER_SECOND times the frame time, up to ±PITCH_LIMIT. Like walking, it takes
   * over from an animated move.
   */
  pressLook(direction: LookDirection): void {
    if (this.#lookHeld.has(direction)) return;
    if (this.#idle()) this.#lastStep = this.#deps.clock.now();
    this.#lookHeld.add(direction);
    this.#interrupt();
    this.#schedule();
  }

  /** A look key went up. */
  releaseLook(direction: LookDirection): void {
    this.#lookHeld.delete(direction);
    this.#syncMotion();
  }

  /**
   * A Turn_Key went down: while it is held, each frame turns the heading by
   * TURN_KEY_RADIANS_PER_SECOND times the frame time, whether or not Pointer_Look_Mode is active
   * and whatever the reduced-motion preference (Req 1.1, 1.2, 1.11). It ends an animated move at
   * its current pose (Req 1.10).
   */
  pressTurn(direction: TurnDirection): void {
    if (this.#turnHeld.has(direction)) return;
    if (this.#idle()) this.#lastStep = this.#deps.clock.now();
    this.#turnHeld.add(direction);
    this.#interrupt();
    this.#schedule();
  }

  /** A Turn_Key went up (Req 4.3). */
  releaseTurn(direction: TurnDirection): void {
    this.#turnHeld.delete(direction);
    this.#syncMotion();
  }

  /**
   * Every movement key, look key, and Turn_Key counts as released, as when the Hall_View loses
   * keyboard focus (Req 4.6).
   */
  releaseAll(): void {
    this.#running = false;
    this.#held.clear();
    this.#lookHeld.clear();
    this.#turnHeld.clear();
    this.#syncMotion();
    this.releaseZoom();
  }

  // ---- Zoom (hall-polish Requirement 15, criteria 6, 7, 14) -------------------------------------

  /** The zoom key went down: the field of view narrows to one third of the base (Req 15.6). */
  pressZoom(): void {
    if (this.#zoomHeld) return;
    this.#zoomHeld = true;
    this.#zoomPixels = 0;
    this.#zoomTo(ZOOM_MIN_FACTOR);
  }

  /** The zoom key went up: the field of view returns to the base (Req 15.6). */
  releaseZoom(): void {
    if (!this.#zoomHeld) return;
    this.#zoomHeld = false;
    this.#zoomPixels = 0;
    this.#zoomTo(ZOOM_MAX_FACTOR);
  }

  /**
   * A vertical scroll of `pixels` Scroll_Pixels (Req 15.7): each whole ZOOM_STEP_PIXELS narrows
   * the field of view by one 10 percent step for a negative scroll (up, away from the User) and
   * widens it by one step for a positive scroll, within one third of the base and the base. The
   * pixels short of a whole step are kept for the next scroll in the same direction; a scroll
   * that turns back or presses past a bound drops them. A non-finite or 0 scroll changes nothing.
   */
  zoomByPixels(pixels: number): void {
    if (!Number.isFinite(pixels) || pixels === 0) return;
    if (Math.sign(pixels) !== Math.sign(this.#zoomPixels)) this.#zoomPixels = 0;
    this.#zoomPixels += pixels;
    const steps = Math.trunc(this.#zoomPixels / ZOOM_STEP_PIXELS);
    if (steps === 0) return;
    this.#zoomPixels -= steps * ZOOM_STEP_PIXELS;
    const next = zoomStep(this.#zoomTarget, steps);
    if (next === ZOOM_MIN_FACTOR || next === ZOOM_MAX_FACTOR) this.#zoomPixels = 0;
    this.#zoomTo(next);
  }

  /** Enters Pointer_Look_Mode, while the right pointer button or the look key is held. */
  beginLook(): void {
    // Pointer_Look_Mode ends the Arrival_Transition at the Hall_Entrance (hall-polish Req 10.7).
    this.#finishArrival();
    this.#looking = true;
  }

  /** Leaves Pointer_Look_Mode, when that button or key is released. */
  endLook(): void {
    this.#looking = false;
  }

  /**
   * A pointer movement of `dx` by `dy` pixels; turns and tilts the camera only in
   * Pointer_Look_Mode (Req 2.2; bugfix `low-equipment-not-visible`, Requirement 2.3), by
   * `lookRadiansPerPixel` of the look sensitivity (hall-polish Req 17.8). While the inverted look
   * is on, an upward move tilts the view down and a downward one up (Req 17.9; decisions item 10).
   * Both settings are read at each movement, so a change applies at once.
   */
  look(dx: number, dy = 0): void {
    if (!this.#looking) return;
    this.#interrupt();
    const { lookSensitivity, invertedLook } = this.#deps.settings.get();
    // The Overhead_View keeps its 60-degree pitch: the pointer only turns it (Req 15.1, 15.3).
    const tilt = isOverheadPose(this.#pose) ? 0 : invertedLook === true ? -dy : dy;
    this.#setPose(lookStep(this.#pose, dx, tilt, lookRadiansPerPixel(lookSensitivity)));
  }

  /**
   * Turns the heading by `radians`, whether or not Pointer_Look_Mode is active, ending any animated
   * move at its current pose (as `look` does). The heading is wrapped through `wrapAngle`; the
   * position and the pitch are unchanged. A 0 or non-finite angle changes nothing and notifies no
   * pose listener (Req 6.1, 6.3, 6.4, 6.5).
   */
  turnBy(radians: number): void {
    if (!Number.isFinite(radians) || radians === 0) return;
    this.#interrupt();
    const heading = wrapAngle(this.#pose.heading + radians);
    if (heading === this.#pose.heading) return;
    this.#setPose({ position: this.#pose.position, heading, pitch: this.#pose.pitch });
  }

  /**
   * Levels the view: a camera move to pitch 0 that keeps the position and the heading, animated
   * over the move duration or at once under reduced motion (Req 9.5). An animated move that is
   * running ends where it stands. Does nothing when the view is already level and still.
   */
  levelView(): void {
    const pose = this.#pose;
    // The Overhead_View keeps its pitch; its look keys set the height instead (Req 15.3).
    if (this.overheadView) return;
    if (pose.pitch === 0 && this.#move === null) return;
    this.#moveTo({ position: pose.position, heading: pose.heading, pitch: 0 });
  }

  // ---- Viewpoint_History (hall-polish Requirement 15, criteria 11 and 12) ----------------------

  /**
   * The one entry point for the camera moves of Requirement 15, criterion 11: notes the pose and
   * Data_Hall from before the move, runs `run`, and adds them to the Viewpoint_History when `run`
   * returns true, that is when the camera moves. A `recordedMove` inside another records nothing of
   * its own, so a caller that wraps a move that records itself (`nextIssue`, `goToSearchResult`)
   * adds one pose. Nothing is recorded while no Data_Hall is open.
   *
   * Wired now: the Go_To_Control, the Next_Issue_Control, the Rear_Panel control, and the
   * Overview_Map (`app/bootstrap.ts`), search results and the N key, and a click on the floor
   * (`walkToFloorPoint`, `floor-click`) (here). The moves that later tasks add call it with their
   * `ViewpointMove`: an Off_Screen_Cue (`off-screen-cue`), the Overhead_View (`overhead-view`,
   * task 19.12), and a View_Link (`view-link`, task 22.5).
   */
  recordedMove(move: ViewpointMove, run: () => boolean): boolean {
    // A move during the Arrival_Transition starts from the Hall_Entrance, never from behind the door.
    if (this.#recordDepth === 0) this.#finishArrival();
    const hall = this.#hallId;
    const before: Viewpoint | undefined =
      hall === null ? undefined : { dataHall: hall, pose: this.#pose, move };
    this.#recordDepth++;
    let moved: boolean;
    try {
      moved = run();
    } finally {
      this.#recordDepth--;
    }
    if (moved && before !== undefined && this.#recordDepth === 0) {
      this.#history.record(before);
      this.#notifyHistory();
    }
    return moved;
  }

  /**
   * Back (the Back key and the Back control; Requirement 15, criterion 12): takes the most recent
   * pose off the Viewpoint_History and moves the camera there, animated as every camera move, or at
   * once under reduced motion. A pose in another Data_Hall opens that Data_Hall first and is applied
   * when its geometry arrives. False when the Viewpoint_History is empty or the Data_Hall of the pose
   * can no longer be opened; the pose is removed either way.
   */
  back(): boolean {
    const entry = this.#history.back();
    if (entry === undefined) return false;
    this.#notifyHistory();
    const { store } = this.#deps;
    if (store.currentDataHall.peek() !== entry.dataHall && !store.openDataHall(entry.dataHall)) {
      return false;
    }
    this.#when(entry.dataHall, (_geometry, animate) => this.#go(entry.pose, animate));
    return true;
  }

  #notifyHistory(): void {
    const size = this.#history.size;
    for (const listener of [...this.#historyListeners]) listener(size);
  }

  // ---- Camera moves -----------------------------------------------------------------------------

  /**
   * Moves the camera to the floor point picked on the Overview_Map, keeping the heading, within
   * 1 second (Req 2.5). False while no geometry is drawn.
   */
  moveToPoint(point: Vec2): boolean {
    const geometry = this.#geometry;
    if (geometry === null) return false;
    if (this.overheadView) {
      // In the Overhead_View the camera stays up and centres its view on the point (Req 15.3).
      this.#interrupt();
      const pose = this.#pose;
      this.#moveTo(
        overheadPoseOver(geometry, clampToWalls(geometry, point), pose.heading, pose.position.y),
      );
      return true;
    }
    const floor = clampToWalkable(geometry, point, CAMERA_BODY);
    this.#moveTo({
      position: vec3(floor.x, EYE_HEIGHT, floor.z),
      heading: this.#pose.heading,
      pitch: this.#pose.pitch,
    });
    return true;
  }

  /**
   * Puts the camera at `pose` at once, as a View_Link does (hall-polish Requirement 18, criterion
   * 4; task 22.5): the floor point clamped into the Walkable_Area, the pitch held within
   * ±PITCH_LIMIT, and the height at eye height, or within the Overhead_View heights for a pose
   * above the ceiling. The caller records it through `recordedMove("view-link", …)`. False while no
   * geometry is drawn.
   */
  placeAt(pose: Pose): boolean {
    if (this.#geometry === null) return false;
    this.#interrupt();
    const y = isOverheadPose(pose)
      ? Math.min(Math.max(pose.position.y, OVERHEAD_MIN_HEIGHT), OVERHEAD_MAX_HEIGHT)
      : EYE_HEIGHT;
    this.#place({
      position: vec3(pose.position.x, y, pose.position.z),
      heading: Number.isFinite(pose.heading) ? pose.heading : 0,
      pitch: clampPitch(Number.isFinite(pose.pitch) ? pose.pitch : 0),
    });
    return true;
  }

  /**
   * A primary click on a floor point of the Walkable_Area under which no Hall_Item lies
   * (hall-polish Requirement 15, criterion 10): moves the camera to the landing pose of the point
   * (`landingPose`: the nearest point that keeps the landing clearance, level, with the heading
   * kept; Requirement 45, criteria 5 and 6) along the shortest walkable path of `floorGuide`
   * (`planMove`), which keeps the Camera_Body, or at once under reduced motion, and records the
   * pose from before the move in the Viewpoint_History as `floor-click` (criterion 11). The caller
   * checks the floor pick and the reach first (`clickLandingPoint`; Requirement 45, criteria 2 to
   * 4). In the Overhead_View the click centres the view on the point, as `moveToPoint` does
   * (Requirement 15, criterion 3). False while no geometry is drawn.
   */
  walkToFloorPoint(point: Vec2): boolean {
    return this.recordedMove("floor-click", () => {
      const geometry = this.#geometry;
      if (geometry === null || this.overheadView) return this.moveToPoint(point);
      this.#moveTo(landingPose(geometry, point, this.#pose.heading));
      return true;
    });
  }

  /**
   * The Go_To_Control of an Equipment item or a Component (Req 5.9): faces the Front_Panel of the
   * Equipment item, or of the Component's Equipment, or the Rear_Panel for a rear Component. The
   * selection is not touched. False when the item has no drawn Equipment.
   */
  goTo(key: ItemKey): boolean {
    const state = this.#deps.store.displayed.peek();
    if (state === null) return false;
    if (state.placements.has(key as EntityKey)) return this.#face(key as EntityKey, "front");
    const component = state.components.get(key as ComponentKey);
    if (component === undefined) return false;
    return this.#face(component.entityKey, component.panelFace);
  }

  /**
   * Selecting a search result (Req 2.7, 2.9, 5.29): routes it with `routeSearchResult`, opens the
   * result's Data_Hall first when it is not the current one, and moves the camera as the route
   * says. `onArrive` is called once the camera move is applied, which for another Data_Hall is
   * when its geometry arrives; the caller then selects the result or shows its details.
   */
  goToSearchResult(record: SearchRecord, onArrive?: (route: SearchRoute) => void): SearchRoute {
    const { store } = this.#deps;
    const route = routeSearchResult(
      record,
      store.declarations.peek(),
      store.currentDataHall.peek() ?? undefined,
    );
    // The pose before a result that moves the camera goes into the Viewpoint_History (Req 15.11).
    this.recordedMove("search-result", () => this.#routeSearchResult(route, onArrive));
    return route;
  }

  /** Applies the route of `goToSearchResult`; true when it moves the camera. */
  #routeSearchResult(route: SearchRoute, onArrive?: (route: SearchRoute) => void): boolean {
    const { store } = this.#deps;
    if (route.openDataHall !== undefined && !store.openDataHall(route.openDataHall)) return false;
    const arrive = (): void => onArrive?.(route);
    // A move applied now says whether it moved; one that waits for its Data_Hall's geometry will.
    let moved = false;
    if (route.kind === "panel") {
      this.#when(route.dataHall, (geometry, animate) => {
        const pose = facePanel(geometry, route.equipment, route.face);
        if (pose !== undefined) this.#go(pose, animate);
        else if (route.openDataHall !== undefined) this.#place(geometry.entrance);
        moved = pose !== undefined || route.openDataHall !== undefined;
        arrive();
      });
    } else if (route.camera === "hall-entrance") {
      this.#when(route.dataHall, (geometry) => {
        this.#place(geometry.entrance);
        moved = true;
        arrive();
      });
    } else {
      arrive();
      return false;
    }
    return moved || this.#pending?.dataHall === route.dataHall;
  }

  /**
   * The Next_Issue_Control (Req 2.8): the store gives the next Critical or Degraded Equipment item
   * and its face (`nextIssue`, `whichFace`), and the camera moves to face it.
   */
  nextIssue(): NextIssueTarget | undefined {
    const geometry = this.#geometry;
    if (geometry === null) return undefined;
    let target: NextIssueTarget | undefined;
    this.recordedMove("next-issue", () => {
      target = this.#deps.store.nextIssue(geometry);
      if (target === undefined) return false;
      this.#moveTo(target.pose);
      return true;
    });
    return target;
  }

  /** The Rear_Panel control of the details (Req 4.17): faces the Rear_Panel of the Equipment. */
  faceRearPanel(equipment: EntityKey): boolean {
    return this.#face(equipment, "rear");
  }

  /**
   * The face-the-other-panel key (Req 9.12): faces the Rear_Panel when `current` is the
   * Front_Panel and the other way round. Returns the face that the camera turns to, or undefined
   * when the Equipment is not drawn.
   */
  faceOtherPanel(equipment: EntityKey, current: PanelFace): PanelFace | undefined {
    const other: PanelFace = current === "front" ? "rear" : "front";
    return this.#face(equipment, other) ? other : undefined;
  }

  /** Stops the frame requests and drops the listeners. */
  dispose(): void {
    this.#disposed = true;
    this.#held.clear();
    this.#lookHeld.clear();
    this.#turnHeld.clear();
    this.#move = null;
    this.#pending = null;
    this.#zoomMove = null;
    this.#zoomHeld = false;
    this.#cancelArrival();
    this.#stopGuided();
    this.#syncMotion();
    this.#motionListeners.clear();
    this.#captionListeners.clear();
    this.#arrivedListeners.clear();
    this.#fovListeners.clear();
    this.#historyListeners.clear();
    this.#overheadListeners.clear();
    this.#listeners.clear();
    if (this.#frame !== null) this.#deps.clock.cancelFrame(this.#frame);
    this.#frame = null;
  }

  // ---- Internals --------------------------------------------------------------------------------

  #reducedMotion(): boolean {
    return this.#deps.settings.get().reducedMotion || this.#deps.prefersReducedMotion?.() === true;
  }

  #baseFovDegrees(): number {
    return this.#deps.baseFovDegrees?.() ?? HALL_FOV_Y_DEGREES;
  }

  /**
   * Zooms to `factor`: eased over ZOOM_DURATION_MS from the current factor, or at once under
   * reduced motion, so the field of view changes in steps (Req 15.14).
   */
  #zoomTo(factor: number): void {
    this.#zoomTarget = factor;
    if (this.#reducedMotion() || this.#disposed) {
      this.#zoomMove = null;
      this.#setZoom(factor);
      this.#syncMotion();
      return;
    }
    if (factor === this.#zoom) {
      this.#zoomMove = null;
      this.#syncMotion();
      return;
    }
    this.#zoomMove = { from: this.#zoom, to: factor, start: this.#deps.clock.now() };
    this.#schedule();
  }

  /** Sets the zoom factor of the frame and reports a changed field of view. */
  #setZoom(factor: number): void {
    if (factor === this.#zoom) return;
    this.#zoom = factor;
    const fov = this.fovY;
    for (const listener of [...this.#fovListeners]) listener(fov);
  }

  /** Applies `apply` now when the geometry of the Data_Hall is drawn, or when it arrives. */
  #when(dataHall: DataHallId, apply: (geometry: HallGeometry, animate: boolean) => void): void {
    const geometry = this.#geometry;
    if (geometry !== null && geometry.dataHallId === dataHall) {
      this.#pending = null;
      apply(geometry, true);
    } else {
      this.#pending = { dataHall, apply };
    }
  }

  #face(equipment: EntityKey, face: PanelFace): boolean {
    const geometry = this.#geometry;
    if (geometry === null) return false;
    const pose = facePanel(geometry, equipment, face);
    if (pose === undefined) return false;
    this.#moveTo(pose);
    return true;
  }

  /**
   * Ends the running animated move. A move into or out of the Overhead_View jumps to its end, so
   * the camera never stays between the two (above the ceiling yet walking, or below 6 m yet
   * panning); any other move ends where it stands.
   */
  #interrupt(): void {
    // An input during the Arrival_Transition ends it at the Hall_Entrance (hall-polish Req 10.7).
    this.#finishArrival();
    // Any other camera input stops the Guided_Walk where the camera is (hall-polish Req 20.7).
    this.#stopGuided();
    const move = this.#move;
    if (move === null) return;
    this.#move = null;
    if (isOverheadPose(move.from) !== isOverheadPose(move.to)) this.#setPose(move.to);
    else this.#syncMotion();
  }

  #go(pose: Pose, animate: boolean): void {
    if (animate) this.#moveTo(pose);
    else this.#place(pose);
  }

  /** Puts the camera at `pose` at once, ending any animated move. */
  #place(pose: Pose): void {
    this.#finishArrival();
    this.#stopGuided();
    this.#move = null;
    this.#setPose(this.#geometry === null ? pose : clampPose(this.#geometry, pose));
  }

  /**
   * Moves the camera to `pose`: along the walkable path of `planMove`, eased, over
   * `moveDurationMs` of the path's length, or at once under reduced motion (Req 9.5; hall-polish
   * Requirement 10, criterion 5, and Requirement 15, criterion 13).
   */
  #moveTo(pose: Pose): void {
    this.#finishArrival();
    this.#stopGuided();
    if (this.#reducedMotion()) {
      this.#place(pose);
      return;
    }
    this.#move = planMove(this.#geometry, this.#pose, pose, this.#deps.clock.now());
    this.#schedule();
  }

  /** Reports each start and end of the camera animations to the motion listeners. */
  #syncMotion(): void {
    const keys = !this.#idle();
    const move = this.#move !== null;
    const changes: [NavigationAnimation, boolean][] = [];
    if (keys !== this.#keysMoving) {
      this.#keysMoving = keys;
      changes.push(["camera-move", keys]);
    }
    if (move !== this.#animatedMoving) {
      this.#animatedMoving = move;
      changes.push(["animated-move", move]);
    }
    const zoom = this.#zoomMove !== null;
    if (zoom !== this.#zoomMoving) {
      this.#zoomMoving = zoom;
      changes.push(["zoom", zoom]);
    }
    const arrival = this.#arrival !== null;
    if (arrival !== this.#arrivalMoving) {
      this.#arrivalMoving = arrival;
      changes.push(["arrival", arrival]);
    }
    // The reduced-motion Guided_Walk moves at once every 6 seconds: no animation (Req 20.8).
    const guided = this.#guided !== null && !this.#guided.reduced;
    if (guided !== this.#guidedMoving) {
      this.#guidedMoving = guided;
      changes.push(["guided-walk", guided]);
    }
    for (const [animation, running] of changes) {
      for (const listener of [...this.#motionListeners]) listener(animation, running);
    }
    this.#syncOverhead();
  }

  /** Reports each change of `overheadView` to the overhead listeners. */
  #syncOverhead(): void {
    const active = this.overheadView;
    if (active === this.#overheadReported) return;
    this.#overheadReported = active;
    for (const listener of [...this.#overheadListeners]) listener(active);
  }

  #setPose(pose: Pose): void {
    this.#syncMotion();
    if (pose === this.#pose) return;
    this.#pose = pose;
    for (const listener of [...this.#listeners]) listener(pose);
    this.#syncOverhead();
  }

  /** Whether no movement key, no look key, and no Turn_Key is held. */
  #idle(): boolean {
    return this.#held.size === 0 && this.#lookHeld.size === 0 && this.#turnHeld.size === 0;
  }

  #schedule(): void {
    this.#syncMotion();
    if (this.#disposed || this.#frame !== null) return;
    if (
      this.#arrival === null &&
      this.#move === null &&
      this.#zoomMove === null &&
      !this.#guidedMoving &&
      this.#idle()
    ) {
      return;
    }
    this.#frame = this.#deps.clock.requestFrame(this.#tick);
  }

  /**
   * Ends a running Arrival_Transition at once with the camera at the Hall_Entrance, and reports the
   * arrival; the input that ended it applies after this.
   */
  #finishArrival(): void {
    const arrival = this.#arrival;
    if (arrival === null) return;
    this.#arrival = null;
    this.#doorOpen = 0;
    this.#setPose(arrival.to);
    this.#notifyArrived(arrival.dataHall);
  }

  /** Drops a running Arrival_Transition without arriving, as when its Data_Hall closes. */
  #cancelArrival(): void {
    this.#arrival = null;
    this.#doorOpen = 0;
  }

  #notifyArrived(dataHall: DataHallId): void {
    for (const listener of [...this.#arrivedListeners]) listener(dataHall);
  }

  readonly #tick = (): void => {
    this.#frame = null;
    if (this.#disposed) return;
    const now = this.#deps.clock.now();
    const move = this.#move;
    const arrival = this.#arrival;
    if (arrival !== null) {
      const step = arrivalStep(arrival.from, arrival.to, now - arrival.start);
      this.#lastStep = now;
      if (step.done) {
        this.#finishArrival();
      } else {
        this.#doorOpen = step.doorOpen;
        this.#setPose(step.pose);
      }
    } else if (move !== null) {
      const step = movePose(move, now);
      if (step.done) this.#move = null;
      this.#lastStep = now;
      this.#setPose(step.pose);
    } else if (this.#guided !== null && !this.#guided.reduced) {
      this.#lastStep = now;
      this.#guidedStep(this.#guided, now);
    } else if (!this.#idle()) {
      const seconds = (now - this.#lastStep) / 1000;
      this.#lastStep = now;
      let pose = this.#pose;
      const geometry = this.#geometry;
      // In the Overhead_View the movement keys pan within the walls at 4 times the walking speed
      // and the look keys set the height (Req 15.3); the walkable clamp would bring it down.
      const overhead = isOverheadPose(pose);
      if (geometry !== null && this.#held.size > 0) {
        const { walkingSpeed } = this.#deps.settings.get();
        pose = overhead
          ? panStep(geometry, pose, this.#held, walkingSpeed * OVERHEAD_SPEED_FACTOR, seconds)
          : walkStep(geometry, pose, this.#held, walkSpeed(walkingSpeed, this.#running), seconds);
      }
      pose = overhead
        ? heightStep(pose, this.#lookHeld, seconds)
        : pitchStep(pose, this.#lookHeld, seconds);
      pose = turnStep(pose, this.#turnHeld, seconds);
      this.#setPose(pose);
    }
    const zoomMove = this.#zoomMove;
    if (zoomMove !== null) {
      const step = zoomFactorAt(zoomMove, now);
      if (step.done) this.#zoomMove = null;
      this.#setZoom(step.factor);
    }
    this.#schedule();
  };
}

// ---- Browser defaults ---------------------------------------------------------------------------

/** The browser's clock and animation frame. */
export function browserNavigationClock(): NavigationClock {
  return {
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(() => callback()),
    cancelFrame: (handle) => cancelAnimationFrame(handle as number),
  };
}

/** Whether the operating system asks for reduced motion; false where `matchMedia` is absent. */
export function systemPrefersReducedMotion(host: object = globalThis): boolean {
  const matchMedia = (host as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia;
  if (typeof matchMedia !== "function") return false;
  try {
    return matchMedia.call(host, "(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
