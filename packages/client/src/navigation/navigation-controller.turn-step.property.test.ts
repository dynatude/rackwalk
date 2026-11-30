// Feature: turning-needs-right-button, Property 1: Held Turn_Keys change only the heading, at the
// clamped rate, wrapped.
// For any pose, any set of held turn directions, and any frame time, `turnStep` returns a pose
// whose position and pitch equal the input's; whose heading equals
// wrapAngle(heading + d · TURN_KEY_RADIANS_PER_SECOND · t), where d is +1 for left only, −1 for
// right only, and 0 for neither or both, and t is the frame time capped at MAX_WALK_SECONDS with
// a negative or non-finite time counted as 0; the result lies in [−π, π); and when d or t is 0
// the returned value is the input pose object.
//
// **Validates: Requirements 1.4, 1.5, 1.6, 1.7, 1.11, 1.12**
//
// The oracle restates the rule in the test: its own direction, clamp, the rate π/2 rad/s
// (Requirement 1.3), and a floor-based wrap, so it does not reuse `wrapAngle` or the module's
// constants. The two wraps can differ by rounding, so headings are compared as angles within a
// small tolerance, and the range [−π, π) is checked exactly.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbFrameSeconds, arbHeldTurns, arbTurnPose } from "../../test/support/arb/turning.js";
import { turnStep } from "./navigation-controller.js";

const TURN = 2 * Math.PI;
/** The reference rate: 90° per second. */
const RATE = Math.PI / 2;
/** The reference frame-time cap: a quarter second. */
const CAP = 0.25;

/** The reference wrap into [−π, π), by floor rather than remainder. */
function wrapReference(angle: number): number {
  return angle - TURN * Math.floor((angle + Math.PI) / TURN);
}

/** The distance between two angles on the circle. */
function angleDistance(a: number, b: number): number {
  return Math.abs(wrapReference(a - b));
}

describe("Feature: turning-needs-right-button, Property 1: Held Turn_Keys change only the heading, at the clamped rate, wrapped", () => {
  it("turns only the heading, at the clamped rate, wrapped into [−π, π)", () => {
    fc.assert(
      fc.property(arbTurnPose(), arbHeldTurns(), arbFrameSeconds(), (pose, held, seconds) => {
        const left = held.has("left");
        const right = held.has("right");
        const d = left && !right ? 1 : right && !left ? -1 : 0;
        const t = !Number.isFinite(seconds) || seconds <= 0 ? 0 : Math.min(seconds, CAP);

        const result = turnStep(pose, held, seconds);

        expect(result.position).toEqual(pose.position);
        expect(Object.is(result.pitch, pose.pitch)).toBe(true);

        if (d === 0 || t === 0) {
          expect(result).toBe(pose);
          return;
        }

        expect(result.heading).toBeGreaterThanOrEqual(-Math.PI);
        expect(result.heading).toBeLessThan(Math.PI);
        const expected = wrapReference(pose.heading + d * RATE * t);
        expect(angleDistance(result.heading, expected)).toBeLessThan(1e-9);
      }),
      { numRuns: 200 },
    );
  });
});
