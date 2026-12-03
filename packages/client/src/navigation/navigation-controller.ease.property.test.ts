// Feature: hall-polish, Property 19: Animated camera moves ease within the Walkable_Area.
// For all camera moves while the Overhead_View is inactive, the path lies in the Walkable_Area,
// eases in at the start and out at the end, and lasts 0.4 seconds plus 1 second for each 15
// metres of the path, at most 1 second.
//
// **Validates: Requirements 10.5**
//
// The moves are planned with `planMove` between two walkable poses of one generated Data_Hall and
// played with `movePose` on a fake clock that advances one 16 ms animation frame at a time. The
// path is checked by sampling every segment every 2 cm and every frame's floor point with
// `isWalkable` and the Camera_Body (hall-polish task 54.1), from camera poses that keep it. The easing is checked at the ends: at a fraction ε of the duration, the camera is
// at most 3ε² of the path length from the start (and from the end at 1 - ε), and the heading and
// pitch have turned at most 3ε² of their whole turn. A move at constant speed would be ε of the
// way along, which is more than 3ε² for every ε below 1/3. The duration is checked against the
// path length summed here, independently of `floor-guide.ts`.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
  arbHeading,
  arbPitch,
} from "../../test/support/arb/geometry.js";
import {
  CAMERA_BODY,
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  isWalkable,
  PITCH_LIMIT,
  type Pose,
  placeHall,
} from "../geometry/place-hall.js";
import { distance2, toFloor, type Vec2, vec3 } from "../geometry/vec.js";
import { movePose, planMove, wrapAngle } from "./navigation-controller.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 120_000;
/** One animation frame of the fake clock, in milliseconds. */
const FRAME_MS = 16;
/** The spacing of the walkability samples along the path, in metres. */
const SAMPLE_STEP = 0.02;
/** The fractions of the duration at which the ease in and the ease out are checked. */
const EASE_FRACTIONS = [0.01, 0.05, 0.1, 0.2, 0.3];
const TOLERANCE = 1e-6;

/** A fake clock: the current time in milliseconds, advanced by hand. */
class FakeClock {
  time: number;
  constructor(time: number) {
    this.time = time;
  }
  advance(ms: number): number {
    this.time += ms;
    return this.time;
  }
}

interface Case {
  geometry: HallGeometry;
  from: Pose;
  to: Pose;
  start: number;
}

/** A camera floor point: in the Walkable_Area, keeping the Camera_Body (task 54.1). */
function arbWalkablePoint(geometry: HallGeometry): fc.Arbitrary<Vec2> {
  return arbFloorSample(geometry)
    .map((s) => clampToWalkable(geometry, s.point, CAMERA_BODY))
    .filter((p) => isWalkable(geometry, p, CAMERA_BODY));
}

function arbPoseAt(point: fc.Arbitrary<Vec2>): fc.Arbitrary<Pose> {
  return fc.tuple(point, arbHeading(), arbPitch()).map(([p, heading, pitch]) => ({
    position: vec3(p.x, EYE_HEIGHT, p.z),
    heading,
    pitch,
  }));
}

// The geometry is closed over by `chain` and `map`, never passed through `fc.constant`: a Layout
// drawn through `fc.gen()` makes the geometry cloneable, and a clone could be another hall than
// the one the poses were drawn in.
const arbCase: fc.Arbitrary<Case> = fc
  .tuple(arbDataHallLayout({ minRows: 1, maxRows: 5, maxRacksPerRow: 8 }), arbGeometryOptions())
  .map(([hall, options]) => placeHall(hall, options))
  .chain((geometry) =>
    arbWalkablePoint(geometry).chain((fromPoint) =>
      fc
        .record({
          from: arbPoseAt(fc.constant(fromPoint)),
          // Now and then the move stays on the spot and only turns.
          to: fc.oneof(
            { weight: 1, arbitrary: arbPoseAt(fc.constant(fromPoint)) },
            { weight: 6, arbitrary: arbPoseAt(arbWalkablePoint(geometry)) },
          ),
          start: fc.integer({ min: 0, max: 1_000_000_000 }),
        })
        .map(({ from, to, start }) => ({ geometry, from, to, start })),
    ),
  );

function polylineLength(path: readonly Vec2[]): number {
  let length = 0;
  for (let i = 1; i < path.length; i++) length += distance2(path[i - 1] as Vec2, path[i] as Vec2);
  return length;
}

describe("Feature: hall-polish, Property 19: Animated camera moves ease within the Walkable_Area", () => {
  it(
    "follows a walkable path, eases in and out, and lasts 0.4 s plus 1 s per 15 m, at most 1 s",
    () => {
      let detours = 0;
      fc.assert(
        fc.property(arbCase, ({ geometry, from, to, start }) => {
          const move = planMove(geometry, from, to, start);
          const { path } = move;

          // The ends: the path runs from the start pose to the (walkable, so unclamped) target.
          expect(path.length).toBeGreaterThanOrEqual(1);
          expect(distance2(path[0] as Vec2, toFloor(from.position))).toBeLessThan(TOLERANCE);
          expect(distance2(path[path.length - 1] as Vec2, toFloor(to.position))).toBeLessThan(
            TOLERANCE,
          );

          // The path lies in the Walkable_Area and keeps the Camera_Body.
          for (let i = 0; i < path.length; i++) {
            const a = path[i] as Vec2;
            expect(isWalkable(geometry, a, CAMERA_BODY), `vertex ${i} (${a.x}, ${a.z})`).toBe(true);
            const b = path[i + 1];
            if (b === undefined) continue;
            const steps = Math.ceil(distance2(a, b) / SAMPLE_STEP);
            for (let s = 1; s < steps; s++) {
              const t = s / steps;
              const q = { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) };
              expect(isWalkable(geometry, q, CAMERA_BODY), `(${q.x}, ${q.z}) on segment ${i}`).toBe(
                true,
              );
            }
          }
          if (path.length > 2) detours += 1;

          // The duration: 0.4 s plus 1 s per 15 m of the path, at most 1 s.
          const length = polylineLength(path);
          expect(move.length).toBeCloseTo(length, 9);
          expect(length).toBeGreaterThanOrEqual(
            distance2(toFloor(from.position), toFloor(to.position)) - TOLERANCE,
          );
          const expected = Math.min(1000, 400 + (length / 15) * 1000);
          expect(Math.abs(move.duration - expected)).toBeLessThan(1e-6);

          // Played on the fake clock, one frame at a time: every frame is walkable and within the
          // pitch limits, and the move ends exactly at its duration, on the target pose.
          const clock = new FakeClock(start);
          let now = clock.time;
          let frames = 0;
          for (;;) {
            const step = movePose(move, now);
            const floor = toFloor(step.pose.position);
            expect(isWalkable(geometry, floor, CAMERA_BODY), `frame at ${now - start} ms`).toBe(
              true,
            );
            expect(Math.abs(step.pose.pitch)).toBeLessThanOrEqual(PITCH_LIMIT + TOLERANCE);
            if (step.done) {
              expect(now - start).toBeGreaterThanOrEqual(move.duration);
              expect(step.pose).toEqual(to);
              break;
            }
            expect(now - start).toBeLessThan(move.duration);
            frames += 1;
            now = clock.advance(FRAME_MS);
          }
          expect(frames).toBe(Math.ceil(move.duration / FRAME_MS));

          // The ease in at the start and the ease out at the end.
          const turn = Math.abs(wrapAngle(to.heading - from.heading));
          const tilt = Math.abs(to.pitch - from.pitch);
          for (const eps of EASE_FRACTIONS) {
            const bound = 3 * eps * eps;
            const early = movePose(move, start + eps * move.duration);
            const late = movePose(move, start + (1 - eps) * move.duration);
            expect(early.done).toBe(false);
            expect(late.done).toBe(false);
            expect(
              distance2(toFloor(early.pose.position), path[0] as Vec2),
              `ease in at ${eps}`,
            ).toBeLessThanOrEqual(bound * length + TOLERANCE);
            expect(
              distance2(toFloor(late.pose.position), path[path.length - 1] as Vec2),
              `ease out at ${eps}`,
            ).toBeLessThanOrEqual(bound * length + TOLERANCE);
            expect(Math.abs(wrapAngle(early.pose.heading - from.heading))).toBeLessThanOrEqual(
              bound * turn + TOLERANCE,
            );
            expect(Math.abs(wrapAngle(late.pose.heading - to.heading))).toBeLessThanOrEqual(
              bound * turn + TOLERANCE,
            );
            expect(Math.abs(early.pose.pitch - from.pitch)).toBeLessThanOrEqual(
              bound * tilt + TOLERANCE,
            );
            expect(Math.abs(late.pose.pitch - to.pitch)).toBeLessThanOrEqual(
              bound * tilt + TOLERANCE,
            );
          }
        }),
        { numRuns: NUM_RUNS },
      );
      // The cases often need a path around a Row, not just the straight line.
      expect(detours).toBeGreaterThanOrEqual(NUM_RUNS / 10);
    },
    TEST_TIMEOUT_MS,
  );
});
