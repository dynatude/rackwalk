// The poses of the Overhead_View at its greatest height (hall-polish Requirement 28, criteria 8
// and 13; task 41.7): any heading and any floor position within the walls, at the height of
// 30 metres and the pitch of 60 degrees down.
import fc from "fast-check";
import type { Pose } from "../../../src/geometry/place-hall.js";
import { type Rect, vec3 } from "../../../src/geometry/vec.js";
import {
  OVERHEAD_MAX_HEIGHT,
  OVERHEAD_PITCH,
} from "../../../src/navigation/navigation-controller.js";

/** An Overhead_View pose over a floor point within `bounds`, at 30 m and pitch −60°. */
export function arbOverheadPose(bounds: Rect): fc.Arbitrary<Pose> {
  return fc
    .record({
      x: fc.double({ min: bounds.minX, max: bounds.maxX, noNaN: true }),
      z: fc.double({ min: bounds.minZ, max: bounds.maxZ, noNaN: true }),
      heading: fc.double({ min: -Math.PI, max: Math.PI, noNaN: true }),
    })
    .map(({ x, z, heading }) => ({
      position: vec3(x, OVERHEAD_MAX_HEIGHT, z),
      heading,
      pitch: OVERHEAD_PITCH,
    }));
}
