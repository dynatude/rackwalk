// Feature: hall-view, Property 5: Walkable clamp returns the nearest interior point.
// For all hall geometries and camera positions, `clampToWalkable` returns a point inside the
// Walkable_Area, equal to the input when the input is already inside, and otherwise the nearest
// point of the Walkable_Area to the input.
//
// **Validates: Requirements 2.3, 6.9**
//
// Each case is a geometry that `placeHall` makes of a Layout of `arbDataHallLayout` and options of
// `arbGeometryOptions`, and a batch of floor points: samples of `arbFloorSample` for the geometry
// itself (in the aisles, on the edges, inside Row footprints, outside the walls, anywhere around
// the hall), and samples taken from the geometry of a second Layout, which stand for a camera that
// a Layout change leaves where the new Walkable_Area may not reach (Requirement 6, criterion 9).
//
// The nearest point is checked against an oracle that shares no code with `clampToWalkable` and
// does not rely on placeHall's spacing of the footprints. The Walkable_Area W is the wall
// rectangle minus the open interiors of the footprints, a closed set. A point of W nearest to an
// input outside W lies on the boundary of W, which is made of pieces of the rectangles' edges. The
// oracle splits every edge of the walls and of every footprint at the x or z lines of every other
// rectangle; on each open piece, being in W does not change, so a piece whose midpoint is in W
// lies in W, and so do the split points that are in W. The nearest distance from the input to W
// is the least distance to those pieces and points (zero when the input is in W).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
  type FloorSample,
} from "../../test/support/arb/geometry.js";
import { clampToWalkable, type HallGeometry, isWalkable, placeHall } from "./place-hall.js";
import type { Rect, Vec2 } from "./vec.js";

const NUM_RUNS = 200;
/** Float slack for the distance comparison, in metres; halls are tens of metres across. */
const TOLERANCE = 1e-9;

// ---- The oracle --------------------------------------------------------------------------------

/** In the walls, edges included, and strictly inside no footprint. */
function inWalkableArea(g: HallGeometry, p: Vec2): boolean {
  const b = g.bounds;
  if (p.x < b.minX || p.x > b.maxX || p.z < b.minZ || p.z > b.maxZ) return false;
  for (const o of g.obstacles) {
    if (p.x > o.minX && p.x < o.maxX && p.z > o.minZ && p.z < o.maxZ) return false;
  }
  return true;
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** The distance from `p` to the axis-aligned segment from `a` to `b`. */
function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const x = Math.min(Math.max(p.x, Math.min(a.x, b.x)), Math.max(a.x, b.x));
  const z = Math.min(Math.max(p.z, Math.min(a.z, b.z)), Math.max(a.z, b.z));
  return distance(p, { x, z });
}

/** The values strictly between `lo` and `hi` among `cuts`, with `lo` and `hi`, sorted. */
function splitPoints(lo: number, hi: number, cuts: readonly number[]): number[] {
  const inner = cuts.filter((c) => c > lo && c < hi);
  return [...new Set([lo, ...inner, hi])].sort((m, n) => m - n);
}

/** The least distance from `p` to the Walkable_Area of `g`. */
function nearestWalkableDistance(g: HallGeometry, p: Vec2): number {
  if (inWalkableArea(g, p)) return 0;
  const rects: Rect[] = [g.bounds, ...g.obstacles];
  const xCuts = rects.flatMap((r) => [r.minX, r.maxX]);
  const zCuts = rects.flatMap((r) => [r.minZ, r.maxZ]);
  let best = Number.POSITIVE_INFINITY;
  const consider = (a: Vec2, b: Vec2): void => {
    const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    if (inWalkableArea(g, mid)) best = Math.min(best, distanceToSegment(p, a, b));
    if (inWalkableArea(g, a)) best = Math.min(best, distance(p, a));
    if (inWalkableArea(g, b)) best = Math.min(best, distance(p, b));
  };
  for (const r of rects) {
    // The edges along x, at z = minZ and z = maxZ.
    const xs = splitPoints(r.minX, r.maxX, xCuts);
    for (const z of [r.minZ, r.maxZ]) {
      for (let i = 1; i < xs.length; i++) {
        consider({ x: xs[i - 1] ?? r.minX, z }, { x: xs[i] ?? r.maxX, z });
      }
    }
    // The edges along z, at x = minX and x = maxX.
    const zs = splitPoints(r.minZ, r.maxZ, zCuts);
    for (const x of [r.minX, r.maxX]) {
      for (let i = 1; i < zs.length; i++) {
        consider({ x, z: zs[i - 1] ?? r.minZ }, { x, z: zs[i] ?? r.maxZ });
      }
    }
  }
  return best;
}

// ---- The cases ---------------------------------------------------------------------------------

interface ClampCase {
  geometry: HallGeometry;
  samples: FloorSample[];
}

const arbGeometry: fc.Arbitrary<HallGeometry> = fc
  .tuple(arbDataHallLayout(), arbGeometryOptions())
  .map(([hall, options]) => placeHall(hall, options));

const arbCase: fc.Arbitrary<ClampCase> = fc
  .tuple(arbGeometry, arbGeometry)
  .chain(([geometry, other]) =>
    fc
      .tuple(
        fc.array(arbFloorSample(geometry), { minLength: 1, maxLength: 16 }),
        // Points of another Layout's hall: the camera position before a Layout change.
        fc.array(arbFloorSample(other), { maxLength: 8 }),
      )
      .map(([own, foreign]) => ({ geometry, samples: [...own, ...foreign] })),
  );

// ---- The property ------------------------------------------------------------------------------

describe("Feature: hall-view, Property 5: Walkable clamp returns the nearest interior point", () => {
  it("returns the input when it is walkable and otherwise a nearest walkable point, idempotently", () => {
    let outside = 0;
    let insideFootprint = 0;
    fc.assert(
      fc.property(arbCase, ({ geometry: g, samples }) => {
        for (const { point: p, region } of samples) {
          const walkable = inWalkableArea(g, p);
          const result = clampToWalkable(g, p);

          // The result is in the Walkable_Area, by the oracle and by `isWalkable`.
          expect(inWalkableArea(g, result)).toBe(true);
          expect(isWalkable(g, result)).toBe(true);
          expect(isWalkable(g, p)).toBe(walkable);

          if (walkable) {
            // Identity: the same object back.
            expect(result).toBe(p);
          } else {
            outside += 1;
            if (region === "inside-rack") insideFootprint += 1;
            // Nearest: no walkable point is closer to `p` than the result.
            expect(distance(p, result)).toBeLessThanOrEqual(
              nearestWalkableDistance(g, p) + TOLERANCE,
            );
          }

          // Idempotence: a clamped point clamps to itself.
          expect(clampToWalkable(g, result)).toBe(result);
        }
      }),
      { numRuns: NUM_RUNS },
    );
    // The runs must reach points outside the Walkable_Area, including inside Row footprints.
    expect(outside).toBeGreaterThan(NUM_RUNS);
    expect(insideFootprint).toBeGreaterThan(NUM_RUNS / 4);
  });

  it("checks the oracle on a hand-worked hall", () => {
    // Walls 0..10 by 0..6, one footprint 2..8 by 2..3.2.
    const g = {
      bounds: { minX: 0, minZ: 0, maxX: 10, maxZ: 6 },
      obstacles: [{ minX: 2, minZ: 2, maxX: 8, maxZ: 3.2 }],
    } as unknown as HallGeometry;
    expect(nearestWalkableDistance(g, { x: 5, z: 2.5 })).toBeCloseTo(0.5, 12);
    expect(nearestWalkableDistance(g, { x: 2.2, z: 3 })).toBeCloseTo(0.2, 12);
    expect(nearestWalkableDistance(g, { x: -3, z: -4 })).toBeCloseTo(5, 12);
    expect(nearestWalkableDistance(g, { x: 1, z: 1 })).toBe(0);
    expect(clampToWalkable(g, { x: 5, z: 2.5 })).toEqual({ x: 5, z: 2 });
    expect(clampToWalkable(g, { x: -3, z: -4 })).toEqual({ x: 0, z: 0 });
  });
});
