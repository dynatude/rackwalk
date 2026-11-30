// Feature: turning-needs-right-button, Property 3: The Turn_Entry_Point turns only the heading and matches lookStep
//
// For any pose and any finite non-zero angle, `turnBy` leaves the position and the pitch unchanged,
// sets the heading to `wrapAngle(heading + angle)` in [−π, π), and notifies the pose listener; for
// any Scroll_Pixels `p`, `turnBy(−p · LOOK_RADIANS_PER_PIXEL)` gives the heading that
// `lookStep(pose, p)` gives; and for 0 or a non-finite angle, `turnBy` changes nothing and notifies
// no listener.
//
// **Validates: Requirements 6.1, 6.3, 6.5, 6.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbFiniteTurnAngle,
  arbScrollPixels,
  arbTurnAngle,
  arbTurnPose,
} from "../../test/support/arb/turning.js";
import { createNavigationController } from "../../test/support/navigation-fakes.js";
import type { Pose } from "../geometry/place-hall.js";
import { vec2 } from "../geometry/vec.js";
import { LOOK_RADIANS_PER_PIXEL, lookStep, wrapAngle } from "./navigation-controller.js";

const RUNS = { numRuns: 200 };

/**
 * A controller outside Pointer_Look_Mode, brought to a start pose near `target` through its public
 * methods: `moveToPoint` under reduced motion (clamped into the Walkable_Area), `turnBy` for the
 * heading, and `look(0, dy)` inside Pointer_Look_Mode for the pitch.
 */
function controllerAt(target: Pose) {
  const fixture = createNavigationController({ reducedMotion: "settings" });
  const { nav } = fixture;
  nav.moveToPoint(vec2(target.position.x, target.position.z));
  nav.turnBy(target.heading - nav.pose.heading);
  nav.beginLook();
  nav.look(0, (nav.pose.pitch - target.pitch) / LOOK_RADIANS_PER_PIXEL);
  nav.endLook();
  const notified: Pose[] = [];
  nav.onPoseChange((pose) => notified.push(pose));
  return { nav, start: nav.pose, notified };
}

describe("Property 3: the Turn_Entry_Point turns only the heading and matches lookStep", () => {
  it("turns the heading by a finite non-zero angle, wrapped, and keeps position and pitch", () => {
    fc.assert(
      fc.property(arbTurnPose(), arbFiniteTurnAngle(), (target, angle) => {
        const { nav, start, notified } = controllerAt(target);
        expect(nav.looking).toBe(false);
        nav.turnBy(angle);
        const expected = wrapAngle(start.heading + angle);
        const after = nav.pose;
        expect(after.heading).toBe(expected);
        expect(after.heading).toBeGreaterThanOrEqual(-Math.PI);
        expect(after.heading).toBeLessThan(Math.PI);
        expect(after.position).toEqual(start.position);
        expect(after.pitch).toBe(start.pitch);
        // An angle that leaves the wrapped heading unchanged (such as 2π, or one too small to
        // change it) notifies no listener; any other angle notifies once with the new pose.
        if (expected === start.heading) {
          expect(notified).toEqual([]);
          expect(after).toBe(start);
        } else {
          expect(notified).toEqual([after]);
        }
      }),
      RUNS,
    );
  });

  it("turnBy(−p · LOOK_RADIANS_PER_PIXEL) gives the heading of lookStep(pose, p)", () => {
    fc.assert(
      fc.property(arbTurnPose(), arbScrollPixels(), (target, pixels) => {
        const { nav, start } = controllerAt(target);
        nav.turnBy(-pixels * LOOK_RADIANS_PER_PIXEL);
        expect(nav.pose.heading).toBe(lookStep(start, pixels).heading);
      }),
      RUNS,
    );
  });

  it("changes nothing and notifies no listener for 0 or a non-finite angle", () => {
    const arbNoTurn = arbTurnAngle().filter((angle) => !Number.isFinite(angle) || angle === 0);
    fc.assert(
      fc.property(arbTurnPose(), arbNoTurn, (target, angle) => {
        const { nav, start, notified } = controllerAt(target);
        nav.turnBy(angle);
        expect(nav.pose).toBe(start);
        expect(notified).toEqual([]);
      }),
      RUNS,
    );
  });
});
