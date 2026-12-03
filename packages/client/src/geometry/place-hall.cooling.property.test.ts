// Feature: hall-polish, Property 11: Cooling_Units keep the aisles, and low-chroma tints.
// For all Data_Hall geometries, every front, rear, outer, and end aisle keeps its width clear of
// Cooling_Units and stays reachable from the Hall_Entrance, the Navigation_Controller keeps the
// camera out of each Cooling_Unit, and the CIELAB chroma of each Cold_Aisle and Hot_Aisle floor
// tint is at most 12 and of each Light_Fixture colour at most 4.
//
// **Validates: Requirements 5.3, 5.8, 5.9, 6.1**
//
// Each case is a Layout of `arbDataHallLayout` (from zero Rows up, and with at least one Row) and
// geometry options of `arbGeometryOptions`. The aisles are the front and rear aisle of every Row,
// the Block_Aisles (1.5 a), the cross aisle, the two outer aisles (the strips of the aisle width
// along the near and far walls), the two strips of the aisle width along the side walls, and the
// end aisle of each Row with Racks (a + 0.6 (R - r), from the side wall to its Cooling_Unit). Each must be
// at least its width wide, inside the walls, free of every Cooling_Unit footprint, and walkable at
// sampled points; a graph search over them, joining two rectangles that overlap or share an edge
// segment, reaches every one from the rectangle that holds the Hall_Entrance. The same checks run
// over zoned halls of `arbZonedDataHall` (task 39.4), whose Block_Aisles between zone blocks each
// keep 1.5 a clear of Cooling_Units and stay reachable from the Hall_Entrance.
//
// Camera moves: from floor points in and around the hall, including points inside each
// Cooling_Unit, `clampPose` and a sequence of `walkStep` calls in random directions, speeds, and
// times must leave the camera walkable and outside every Cooling_Unit footprint. Every
// Cooling_Unit footprint lies within an obstacle, which is how `clampToWalkable` keeps it out.
import type { DataHall } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
  arbHeading,
} from "../../test/support/arb/geometry.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { cielabChroma } from "../a11y/colour.js";
import type { Movement } from "../input/key-map.js";
import { clampPose, walkStep } from "../navigation/navigation-controller.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import { EYE_HEIGHT, type HallGeometry, isWalkable, placeHall } from "./place-hall.js";
import {
  type Rect,
  rect,
  rectContains,
  rectContainsRect,
  rectDepthZ,
  rectWidthX,
  type Vec2,
  vec3,
} from "./vec.js";

/** The tolerance for lengths and positions, in metres. */
const EPS = 1e-9;

const RUNS = { numRuns: 150 };

const arbLayout: fc.Arbitrary<DataHall> = fc.oneof(
  arbDataHallLayout(),
  arbDataHallLayout({ minRows: 1 }),
);

const arbGeometry: fc.Arbitrary<HallGeometry> = fc
  .tuple(arbLayout, arbGeometryOptions())
  .map(([hall, options]) => placeHall(hall, options));

// Zoned halls (task 39.4): Rows of up to 14 zones in interleaved or grouped positions, so that the
// geometry holds Block_Aisles between the zone blocks; the aisle widths come from
// `arbGeometryOptions`, the Racks_Per_Row from the zoned Layout that every Row fits within.
const arbZonedGeometry: fc.Arbitrary<HallGeometry> = fc
  .tuple(arbZonedDataHall({ minRows: 2, maxRows: 16 }), arbGeometryOptions())
  .map(([{ dataHall, racksPerRow }, options]) => placeHall(dataHall, { ...options, racksPerRow }));

/** The footprint of a Cooling_Unit on the floor. */
function footprintOf(g: HallGeometry, i: number): Rect {
  const unit = g.decoration.coolingUnits[i];
  if (unit === undefined) throw new Error("unreachable");
  const { min, max } = unit.box;
  return rect(min.x, min.z, max.x, max.z);
}

function footprints(g: HallGeometry): Rect[] {
  return g.decoration.coolingUnits.map((_, i) => footprintOf(g, i));
}

/** Whether the interiors overlap by more than the tolerance. */
function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.minX < b.maxX - EPS && b.minX < a.maxX - EPS && a.minZ < b.maxZ - EPS && b.minZ < a.maxZ - EPS
  );
}

function within(outer: Rect, inner: Rect): boolean {
  return rectContainsRect(
    rect(outer.minX - EPS, outer.minZ - EPS, outer.maxX + EPS, outer.maxZ + EPS),
    inner,
  );
}

/** Whether two rectangles overlap or share an edge segment of positive length. */
function joined(a: Rect, b: Rect): boolean {
  const ix = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const iz = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return ix >= -EPS && iz >= -EPS && (ix > EPS || iz > EPS);
}

/**
 * A 5 by 5 grid of points over the rectangle, its edges inset by the tolerance: an edge that is a
 * different floating-point sum than the obstacle edge it meets can lie 1e-16 m inside it.
 */
function samplePoints(r: Rect): Vec2[] {
  const points: Vec2[] = [];
  const minX = r.minX + EPS;
  const minZ = r.minZ + EPS;
  const w = r.maxX - r.minX - 2 * EPS;
  const d = r.maxZ - r.minZ - 2 * EPS;
  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 4; j++) {
      points.push({ x: minX + (i / 4) * w, z: minZ + (j / 4) * d });
    }
  }
  return points;
}

interface NamedAisle {
  label: string;
  rect: Rect;
  /** The width the aisle keeps: across it for the along-x aisles, along x for the others. */
  width: number;
  across: "z" | "x";
}

/** The front, rear, outer, end, and cross aisles of the geometry. */
function aislesOf(g: HallGeometry): NamedAisle[] {
  const a = g.options.aisleWidth;
  const b = g.bounds;
  const rows = [...g.rows.values()];
  // W: the longest Row rounded up to a multiple of 5, and at least 5 (hall-polish design choice
  // 48; Requirement 44, criterion 3).
  const longest = Math.max(0, ...rows.map((r) => r.racks.length));
  const W = Math.max(5, Math.ceil(longest / 5) * 5);
  // The end aisle of each Row with Racks: from the side wall to its Cooling_Unit, over the Row's
  // band, a + 0.6 (W - r) wide.
  const endAisles: NamedAisle[] = rows
    .filter((r) => r.racks.length > 0)
    .map((r) => {
      const width = a + 0.6 * (W - r.racks.length);
      const f = r.footprint;
      return {
        label: `end aisle of ${r.id}`,
        rect:
          r.side === "near"
            ? rect(b.minX, f.minZ, b.minX + width, f.maxZ)
            : rect(b.maxX - width, f.minZ, b.maxX, f.maxZ),
        width,
        across: "x" as const,
      };
    });
  return [
    ...g.aisles.map((s) => ({
      label: `${s.face} aisle of ${s.row}`,
      rect: s.rect,
      width: s.kind === "block" ? 1.5 * a : a,
      across: "z" as const,
    })),
    ...g.blockAisles.map((x, i) => ({
      label: `Block_Aisle ${i}`,
      rect: x.rect,
      width: 1.5 * a,
      across: "z" as const,
    })),
    ...endAisles,
    {
      label: "near outer aisle",
      rect: rect(b.minX, b.minZ, b.maxX, b.minZ + a),
      width: a,
      across: "z",
    },
    {
      label: "far outer aisle",
      rect: rect(b.minX, b.maxZ - a, b.maxX, b.maxZ),
      width: a,
      across: "z",
    },
    {
      label: "start end aisle",
      rect: rect(b.minX, b.minZ, b.minX + a, b.maxZ),
      width: a,
      across: "x",
    },
    {
      label: "end end aisle",
      rect: rect(b.maxX - a, b.minZ, b.maxX, b.maxZ),
      width: a,
      across: "x",
    },
    { label: "cross aisle", rect: g.crossAisle, width: g.options.crossAisleWidth, across: "x" },
  ];
}

/** Requirement 5.8: every aisle keeps its width without Cooling_Units and stays reachable. */
function checkAisles(g: HallGeometry): void {
  const units = footprints(g);
  const aisles = aislesOf(g);
  const problems: string[] = [];
  for (const { label, rect: r, width, across } of aisles) {
    const extent = across === "z" ? rectDepthZ(r) : rectWidthX(r);
    if (extent < width - EPS) problems.push(`${label} is ${extent} wide, below ${width}`);
    if (!within(g.bounds, r)) problems.push(`${label} outside the walls`);
    for (const [i, u] of units.entries()) {
      if (overlaps(r, u)) {
        problems.push(`${label} crosses the Cooling_Unit of ${g.decoration.coolingUnits[i]?.row}`);
      }
    }
    for (const p of samplePoints(r)) {
      if (!isWalkable(g, p)) problems.push(`${label} not walkable at ${p.x}, ${p.z}`);
    }
  }
  expect(problems).toEqual([]);

  const floor: Vec2 = { x: g.entrance.position.x, z: g.entrance.position.z };
  const start = aisles.findIndex((x) => rectContains(x.rect, floor));
  expect(start, "an aisle holds the Hall_Entrance").toBeGreaterThanOrEqual(0);
  const reached = new Set<number>([start]);
  const queue = [start];
  for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
    const from = aisles[i];
    if (from === undefined) continue;
    for (const [j, to] of aisles.entries()) {
      if (!reached.has(j) && joined(from.rect, to.rect)) {
        reached.add(j);
        queue.push(j);
      }
    }
  }
  expect(aisles.filter((_, k) => !reached.has(k)).map((x) => x.label)).toEqual([]);
}

/** A Cooling_Unit at the outer end of each Row with Racks, so the property is not vacuous. */
function checkUnitsPresent(g: HallGeometry): void {
  const withRacks = [...g.rows.values()].filter((r) => r.racks.length > 0).map((r) => r.id);
  expect(g.decoration.coolingUnits.map((u) => u.row).sort()).toEqual([...withRacks].sort());
  for (const [i, u] of footprints(g).entries()) {
    expect(within(g.bounds, u), `Cooling_Unit ${i} inside the walls`).toBe(true);
    // Requirement 5.9: inside an obstacle, so `clampToWalkable` keeps the camera out of it.
    expect(
      g.obstacles.some((o) => within(o, u)),
      `Cooling_Unit ${i} within an obstacle`,
    ).toBe(true);
  }
}

// ---------------------------------------------------------------------------------------------
// Camera moves
// ---------------------------------------------------------------------------------------------

const MOVEMENTS: readonly Movement[] = ["forward", "backward", "left", "right"];

interface Move {
  heading: number;
  held: Movement[];
  speed: number;
  seconds: number;
}

const arbMove: fc.Arbitrary<Move> = fc.record({
  heading: arbHeading(),
  held: fc.subarray([...MOVEMENTS], { minLength: 1 }),
  speed: fc.double({ min: 0.1, max: 10, noNaN: true }),
  seconds: fc.double({ min: 0, max: 1, noNaN: true }),
});

/** Floor points around the hall, and points strictly inside each Cooling_Unit. */
function arbStart(g: HallGeometry): fc.Arbitrary<Vec2> {
  const general = arbFloorSample(g).map((s) => s.point);
  const units = footprints(g);
  if (units.length === 0) return general;
  const fraction = fc.integer({ min: 1, max: 999 }).map((n) => n / 1000);
  const insideUnit = fc
    .tuple(fc.constantFrom(...units), fraction, fraction)
    .map(([u, s, t]) => ({ x: u.minX + s * (u.maxX - u.minX), z: u.minZ + t * (u.maxZ - u.minZ) }));
  return fc.oneof(general, insideUnit);
}

// The geometry is closed over by `map`, not passed through `fc.constant`: a Layout drawn through
// `fc.gen()` (the declared draws of `arbDataHallLayout`) makes the geometry cloneable, and the
// clone that `fc.constant` hands the predicate can be another hall than the one `start` was drawn in.
const arbMoveCase = arbGeometry.chain((g) =>
  fc
    .record({
      start: arbStart(g),
      moves: fc.array(arbMove, { minLength: 1, maxLength: 8 }),
    })
    .map(({ start, moves }) => ({ g, start, moves })),
);

/** Requirement 5.9: the camera floor point is walkable and in no Cooling_Unit's interior. */
function checkCamera(g: HallGeometry, p: Vec2, label: string): void {
  expect(isWalkable(g, p), `${label}: walkable at ${p.x}, ${p.z}`).toBe(true);
  const inside = footprints(g).filter(
    (u) => p.x > u.minX + EPS && p.x < u.maxX - EPS && p.z > u.minZ + EPS && p.z < u.maxZ - EPS,
  );
  expect(inside, `${label}: inside a Cooling_Unit at ${p.x}, ${p.z}`).toEqual([]);
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 11: Cooling_Units keep the aisles, and low-chroma tints", () => {
  it("keeps every front, rear, outer, end, and cross aisle clear of Cooling_Units and reachable", () => {
    fc.assert(
      fc.property(arbGeometry, (g) => {
        checkUnitsPresent(g);
        checkAisles(g);
      }),
      RUNS,
    );
  }, 120_000);

  it("keeps every Block_Aisle of a zoned hall clear of Cooling_Units and reachable", () => {
    let withBlockAisles = 0;
    fc.assert(
      fc.property(arbZonedGeometry, (g) => {
        if (g.blockAisles.length > 0) withBlockAisles++;
        checkUnitsPresent(g);
        checkAisles(g);
      }),
      RUNS,
    );
    // Not vacuous: the zoned halls hold Block_Aisles in some cases.
    expect(withBlockAisles).toBeGreaterThan(0);
  }, 120_000);

  it("keeps the camera out of every Cooling_Unit through clamps and walks", () => {
    fc.assert(
      fc.property(arbMoveCase, ({ g, start, moves }) => {
        let pose = clampPose(g, {
          position: vec3(start.x, EYE_HEIGHT, start.z),
          heading: 0,
          pitch: 0,
        });
        checkCamera(g, { x: pose.position.x, z: pose.position.z }, "after the clamp");
        for (const [i, move] of moves.entries()) {
          pose = walkStep(
            g,
            { ...pose, heading: move.heading },
            new Set(move.held),
            move.speed,
            move.seconds,
          );
          checkCamera(g, { x: pose.position.x, z: pose.position.z }, `after move ${i}`);
        }
      }),
      RUNS,
    );
  }, 120_000);

  it("tints the Cold_Aisle and Hot_Aisle floors at chroma 12 or less and the Light_Fixtures at 4 or less", () => {
    expect(cielabChroma(HALL_COLOURS.coldAisle)).toBeLessThanOrEqual(12);
    expect(cielabChroma(HALL_COLOURS.hotAisle)).toBeLessThanOrEqual(12);
    expect(cielabChroma(HALL_COLOURS.lightFixture)).toBeLessThanOrEqual(4);
  });
});
