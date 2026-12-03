// Feature: hall-polish, Property 22: The Floor_Guide is the shortest walkable path.
// For all Data_Halls, camera positions, and Selected_Items, every point of the Floor_Guide lies in
// the Walkable_Area and the length of the Floor_Guide is within 0.1 metres of the shortest path in
// the Walkable_Area between its ends.
//
// **Validates: Requirements 13.8**
//
// The reference is an any-angle grid search over the Walkable_Area, written independently of
// `floor-guide.ts`: grid nodes every `GRID_STEP` metres where `isWalkable` holds, joined to the
// nodes up to three steps away in each axis (32 directions), plus the two ends of the Floor_Guide
// as nodes of their own, joined to every grid node within three steps. An edge exists when its
// segment meets no Row footprint's interior, by a separating-axis test against the footprint
// shrunk by 1e-7 m. Every grid path is therefore a walkable path between the same ends, so the
// shortest path is at most the grid length, and the Floor_Guide, which must be walkable, must also
// be no longer than the grid length (plus a rounding tolerance). Walkability is checked by
// sampling every segment of the Floor_Guide every 2 cm with `isWalkable`.
//
// The camera walks the Floor_Guide, so it keeps the Camera_Body (hall-polish Requirement 45,
// criterion 1; task 54.1): the ends are clamped, the samples checked, and the reference searched in
// the part of the Walkable_Area that keeps CAMERA_BODY from the walls and every Row obstacle
// (`bodyArea`), which lies inside the Walkable_Area.
import type { EntityKey, PanelFace } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
} from "../../test/support/arb/geometry.js";
import {
  bodyArea,
  CAMERA_BODY,
  clampToWalkable,
  type HallGeometry,
  isWalkable,
  placeHall,
} from "../geometry/place-hall.js";
import { distance2, type Rect, toFloor, type Vec2 } from "../geometry/vec.js";
import { facePanel } from "./face-panel.js";
import { floorGuide, pathLength } from "./floor-guide.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 180_000;
/** The grid spacing of the reference search, in metres. */
const GRID_STEP = 0.25;
/** How far apart, in grid steps on each axis, two joined grid nodes may be. */
const REACH = 3;
/** The spacing of the walkability samples along the Floor_Guide, in metres. */
const SAMPLE_STEP = 0.02;
/** Rounding tolerance on lengths, in metres. */
const LENGTH_TOLERANCE = 1e-6;
const SHRINK = 1e-7;

// ---- The reference: an any-angle grid search ---------------------------------------------------

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** The grid offsets of up to `REACH` steps on each axis, one per direction. */
const OFFSETS: [number, number][] = [];
for (let dx = -REACH; dx <= REACH; dx++) {
  for (let dz = -REACH; dz <= REACH; dz++) {
    if ((dx !== 0 || dz !== 0) && gcd(Math.abs(dx), Math.abs(dz)) === 1) OFFSETS.push([dx, dz]);
  }
}

/** Whether the segment from `a` to `b` meets the interior of `r` (separating-axis test). */
function meetsInterior(r: Rect, a: Vec2, b: Vec2): boolean {
  const minX = r.minX + SHRINK;
  const maxX = r.maxX - SHRINK;
  const minZ = r.minZ + SHRINK;
  const maxZ = r.maxZ - SHRINK;
  if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX) return false;
  if (Math.max(a.z, b.z) < minZ || Math.min(a.z, b.z) > maxZ) return false;
  const nx = -(b.z - a.z);
  const nz = b.x - a.x;
  const d = nx * a.x + nz * a.z;
  let above = false;
  let below = false;
  for (const [cx, cz] of [
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ] as const) {
    const s = nx * cx + nz * cz - d;
    if (s >= 0) above = true;
    if (s <= 0) below = true;
  }
  return above && below;
}

function clear(geometry: HallGeometry, a: Vec2, b: Vec2): boolean {
  return bodyArea(geometry, CAMERA_BODY).obstacles.every((o) => !meetsInterior(o, a, b));
}

/** A binary min-heap of node indices by priority. */
class Heap {
  private readonly items: { node: number; key: number }[] = [];
  get size(): number {
    return this.items.length;
  }
  push(node: number, key: number): void {
    const items = this.items;
    items.push({ node, key });
    let i = items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const parent = items[p] as { node: number; key: number };
      const item = items[i] as { node: number; key: number };
      if (parent.key <= item.key) break;
      items[p] = item;
      items[i] = parent;
      i = p;
    }
  }
  pop(): { node: number; key: number } {
    const items = this.items;
    const top = items[0] as { node: number; key: number };
    const last = items.pop() as { node: number; key: number };
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < items.length && (items[l]?.key ?? 0) < (items[m]?.key ?? 0)) m = l;
        if (r < items.length && (items[r]?.key ?? 0) < (items[m]?.key ?? 0)) m = r;
        if (m === i) break;
        const tmp = items[m] as { node: number; key: number };
        items[m] = items[i] as { node: number; key: number };
        items[i] = tmp;
        i = m;
      }
    }
    return top;
  }
}

/**
 * The length of the shortest grid path from `start` to `end` (A* with the straight-line
 * heuristic), or Infinity when the grid does not reach `end`.
 */
function gridLength(geometry: HallGeometry, start: Vec2, end: Vec2): number {
  if (clear(geometry, start, end)) return distance2(start, end);
  const { bounds } = geometry;
  const nx = Math.floor((bounds.maxX - bounds.minX) / GRID_STEP) + 1;
  const nz = Math.floor((bounds.maxZ - bounds.minZ) / GRID_STEP) + 1;
  const gridCount = nx * nz;
  const startNode = gridCount;
  const endNode = gridCount + 1;
  const pointOf = (node: number): Vec2 => {
    if (node === startNode) return start;
    if (node === endNode) return end;
    return {
      x: bounds.minX + (node % nx) * GRID_STEP,
      z: bounds.minZ + Math.floor(node / nx) * GRID_STEP,
    };
  };
  const walkable = new Uint8Array(gridCount);
  for (let n = 0; n < gridCount; n++)
    walkable[n] = isWalkable(geometry, pointOf(n), CAMERA_BODY) ? 1 : 0;

  /** The walkable grid nodes within `REACH` steps of `p` on each axis. */
  const nodesNear = (p: Vec2): number[] => {
    const ix = Math.round((p.x - bounds.minX) / GRID_STEP);
    const iz = Math.round((p.z - bounds.minZ) / GRID_STEP);
    const near: number[] = [];
    for (let x = ix - REACH; x <= ix + REACH; x++) {
      for (let z = iz - REACH; z <= iz + REACH; z++) {
        if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
        const n = z * nx + x;
        if (walkable[n] === 1) near.push(n);
      }
    }
    return near;
  };
  const nearEnd = new Set(nodesNear(end).filter((n) => clear(geometry, pointOf(n), end)));

  const dist = new Float64Array(gridCount + 2).fill(Number.POSITIVE_INFINITY);
  const done = new Uint8Array(gridCount + 2);
  const heap = new Heap();
  dist[startNode] = 0;
  heap.push(startNode, distance2(start, end));
  const relax = (from: number, to: number, fromPoint: Vec2): void => {
    const toPoint = pointOf(to);
    const d = (dist[from] as number) + distance2(fromPoint, toPoint);
    if (d < (dist[to] as number)) {
      dist[to] = d;
      heap.push(to, d + distance2(toPoint, end));
    }
  };
  while (heap.size > 0) {
    const { node } = heap.pop();
    if (done[node] === 1) continue;
    if (node === endNode) return dist[endNode] as number;
    done[node] = 1;
    const p = pointOf(node);
    if (node === startNode) {
      for (const n of nodesNear(start)) if (clear(geometry, start, pointOf(n))) relax(node, n, p);
      continue;
    }
    if (nearEnd.has(node)) relax(node, endNode, p);
    const ix = node % nx;
    const iz = Math.floor(node / nx);
    for (const [dx, dz] of OFFSETS) {
      const x = ix + dx;
      const z = iz + dz;
      if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
      const n = z * nx + x;
      if (walkable[n] !== 1 || done[n] === 1) continue;
      if (clear(geometry, p, pointOf(n))) relax(node, n, p);
    }
  }
  return Number.POSITIVE_INFINITY;
}

// ---- Cases ---------------------------------------------------------------------------------------

interface Case {
  geometry: HallGeometry;
  from: Vec2;
  selected: EntityKey;
  face: PanelFace;
}

// The geometry is closed over by `map`, not passed through `fc.constant`: a Layout drawn through
// `fc.gen()` (the declared draws of `arbDataHallLayout`) makes the geometry cloneable, and the
// clone that `fc.constant` hands the predicate can be another hall than the one `from` and
// `selected` were drawn in, so `facePanel` would not find the selected Equipment.
const arbCase: fc.Arbitrary<Case> = fc
  .tuple(arbDataHallLayout({ minRows: 1, maxRows: 5, maxRacksPerRow: 8 }), arbGeometryOptions())
  .map(([hall, options]) => placeHall(hall, options))
  .filter((geometry) => geometry.equipment.size > 0)
  .chain((geometry) =>
    fc
      .record({
        from: arbFloorSample(geometry).map((s) => s.point),
        selected: fc.constantFrom(...[...geometry.equipment.keys()]),
        face: fc.constantFrom<PanelFace>("front", "rear"),
      })
      .map(({ from, selected, face }) => ({ geometry, from, selected, face })),
  );

// ---- The property ------------------------------------------------------------------------------

describe("Feature: hall-polish, Property 22: The Floor_Guide is the shortest walkable path", () => {
  it(
    "lies in the Walkable_Area between the clamped ends and is no longer than any grid path",
    () => {
      let detours = 0;
      fc.assert(
        fc.property(arbCase, ({ geometry, from, selected, face }) => {
          const pose = facePanel(geometry, selected, face);
          expect(pose).toBeDefined();
          if (pose === undefined) return;
          const path = floorGuide(geometry, from, pose);
          const start = clampToWalkable(geometry, from, CAMERA_BODY);
          const end = clampToWalkable(geometry, toFloor(pose.position), CAMERA_BODY);

          // The ends.
          expect(path.length).toBeGreaterThanOrEqual(1);
          expect(path[0]).toEqual(start);
          expect(path[path.length - 1]).toEqual(end);

          // Every sampled point is walkable and keeps the Camera_Body.
          for (let i = 0; i < path.length; i++) {
            const a = path[i] as Vec2;
            expect(isWalkable(geometry, a, CAMERA_BODY)).toBe(true);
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

          // The length: at least the straight line, at most the grid search.
          const length = pathLength(path);
          const reference = gridLength(geometry, start, end);
          expect(reference).toBeLessThan(Number.POSITIVE_INFINITY);
          expect(length).toBeGreaterThanOrEqual(distance2(start, end) - LENGTH_TOLERANCE);
          expect(length).toBeLessThanOrEqual(reference + LENGTH_TOLERANCE);
          if (path.length > 2) detours += 1;
        }),
        { numRuns: NUM_RUNS },
      );
      // The cases often need a path around a Row, not just the straight line.
      expect(detours).toBeGreaterThanOrEqual(NUM_RUNS / 5);
    },
    TEST_TIMEOUT_MS,
  );
});
