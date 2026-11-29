// The Hall_Renderer's lens and the mapping from the draw-set camera to a three.js camera
// (hall-view design.md, design choices 2 and 5; rendering-spike.md, "Settings"). Pure: no `three`,
// no DOM, so it runs in node.
//
// The lens is a vertical field of view of 60 degrees, as in the rendering spike. The far plane
// lies beyond the farthest point of the open Data_Hall from any eye inside its walls, so the
// frustum never cuts off a Link that the camera's view can show (Requirement 10, criterion 6).
//
// Headings and pitches follow `../geometry/vec.ts`: the forward direction of heading `h` and pitch
// `p` is (sin h cos p, sin p, cos h cos p) (`viewBasis`). A three.js camera looks along its local
// -z, so with the rotation order "YXZ" its yaw (`rotation.y`) is `h + π` and its `rotation.x` is
// `p`, roll 0: the x rotation tilts the local -z axis to (0, sin p, -cos p), and the yaw then turns
// it to the forward direction above.
import { type Pose, TRAY_BOTTOM_HEIGHT, TRAY_THICKNESS } from "../geometry/place-hall.js";
import type { Rect, Vec3 } from "../geometry/vec.js";
import type { Camera } from "../render-model/draw-set.js";

/** The vertical field of view in degrees, as three.js `PerspectiveCamera.fov` takes it. */
export const HALL_FOV_Y_DEGREES = 60;
/** The vertical field of view in radians, as the draw-set `Camera.fovY` takes it. */
export const HALL_FOV_Y = (HALL_FOV_Y_DEGREES * Math.PI) / 180;
/** The near plane, in metres: closer than the camera ever gets to a panel it reads. */
export const CAMERA_NEAR = 0.05;
/** The top of the highest thing in a Data_Hall, the Cable_Trays, in metres. */
export const HALL_TOP_HEIGHT = TRAY_BOTTOM_HEIGHT + TRAY_THICKNESS;
/** Added to the hall's diagonal for the far plane, in metres. */
export const FAR_MARGIN = 1;
/** The far plane while no Data_Hall is open, in metres. */
export const DEFAULT_CAMERA_FAR = 100;

/**
 * The far plane for a Data_Hall whose walls are `bounds`: the diagonal of the box from the floor
 * inside the walls to the top of the Cable_Trays, plus `FAR_MARGIN`.
 */
export function cameraFar(bounds: Rect | null): number {
  if (bounds === null) return DEFAULT_CAMERA_FAR;
  const diagonal = Math.hypot(
    bounds.maxX - bounds.minX,
    bounds.maxZ - bounds.minZ,
    HALL_TOP_HEIGHT,
  );
  return Math.max(diagonal + FAR_MARGIN, CAMERA_NEAR * 2);
}

/** The draw-set camera of the Hall_Renderer at `pose`, for a view `aspect` wide over high. */
export function hallCamera(pose: Pose, aspect: number, bounds: Rect | null): Camera {
  return {
    pose,
    fovY: HALL_FOV_Y,
    aspect: Number.isFinite(aspect) && aspect > 0 ? aspect : 1,
    near: CAMERA_NEAR,
    far: cameraFar(bounds),
  };
}

/** The settings of a three.js `PerspectiveCamera` that sees what the draw-set `camera` sees. */
export interface ThreeCameraParams {
  /** The vertical field of view in degrees. */
  fov: number;
  aspect: number;
  near: number;
  far: number;
  position: Vec3;
  /** `rotation.y`, with the rotation order "YXZ" and `rotation.z` 0. */
  yaw: number;
  /** `rotation.x`, with the rotation order "YXZ": positive looks up. */
  pitch: number;
}

export function threeCameraParams(camera: Camera): ThreeCameraParams {
  return {
    fov: (camera.fovY * 180) / Math.PI,
    aspect: camera.aspect,
    near: camera.near,
    far: camera.far,
    position: camera.pose.position,
    yaw: camera.pose.heading + Math.PI,
    pitch: camera.pose.pitch,
  };
}
