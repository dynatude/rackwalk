// The Floor_Guide path (hall-polish design choice 14; Requirement 13, criteria 7 and 8): the
// shortest path in the Walkable_Area from a floor point to the floor point of a panel pose.
//
// The Walkable_Area of `place-hall.ts` is the rectangle `bounds` minus the axis-aligned Row
// footprints in `obstacles` (each with its Cooling_Unit), edges included. The camera walks the
// path, so the path keeps the Camera_Body (hall-polish Requirement 45, criterion 1): it runs in the
// `bodyArea` of CAMERA_BODY, the bounds inset and every obstacle grown by 0.3 m, which is again a
// rectangle minus axis-aligned rectangles and lies inside the Walkable_Area. The shortest path in
// such an area is a polyline whose inner vertices are obstacle corners, so the search runs
// Dijkstra over the visibility graph of the two ends and the obstacle corners: two points see
// each other when the segment between them passes through no obstacle's interior. `bounds` is
// convex, so such a segment stays inside it, and every point of the path is walkable. The
// corner-to-corner graph depends only on the geometry and is memoized per geometry object.
//
// Pure: the result depends only on the arguments.
import {
  bodyArea,
  CAMERA_BODY,
  clampToWalkable,
  type HallGeometry,
  isWalkable,
  type Pose,
} from "../geometry/place-hall.js";
import { distance2, type Rect, toFloor, type Vec2 } from "../geometry/vec.js";

/** How far inside an obstacle a point must lie to count as inside its interior, in metres. */
const INTERIOR_EPSILON = 1e-9;

interface CornerGraph {
  corners: Vec2[];
  /** For each corner, the corners it sees and the distance to each. */
  edges: { to: number; length: number }[][];
}

const cornerGraphs = new WeakMap<HallGeometry, CornerGraph>();

/**
 * The shortest path in the Walkable_Area from `from` to the floor point of `panelPose`, as the
 * list of its vertices from start to end, keeping the Camera_Body. Each end is first clamped onto
 * the area that keeps it (`clampToWalkable` with CAMERA_BODY). The path has at least one point;
 * it has one when both ends are the same.
 */
export function floorGuide(geometry: HallGeometry, from: Vec2, panelPose: Pose): Vec2[] {
  const start = clampToWalkable(geometry, from, CAMERA_BODY);
  const end = clampToWalkable(geometry, toFloor(panelPose.position), CAMERA_BODY);
  if (start.x === end.x && start.z === end.z) return [start];
  const obstacles = bodyArea(geometry, CAMERA_BODY).obstacles;
  if (segmentClear(obstacles, start, end)) return [start, end];

  const graph = cornerGraphOf(geometry);
  const n = graph.corners.length;
  // Nodes 0..n-1 are the corners, n is the start, n + 1 is the end.
  const startIndex = n;
  const endIndex = n + 1;
  const toEnd: number[] = graph.corners.map((c) =>
    segmentClear(obstacles, c, end) ? distance2(c, end) : Number.POSITIVE_INFINITY,
  );
  const dist = new Array<number>(n + 2).fill(Number.POSITIVE_INFINITY);
  const prev = new Array<number>(n + 2).fill(-1);
  const done = new Array<boolean>(n + 2).fill(false);
  dist[startIndex] = 0;
  done[startIndex] = true;
  for (let i = 0; i < n; i++) {
    const c = graph.corners[i] as Vec2;
    if (segmentClear(obstacles, start, c)) {
      dist[i] = distance2(start, c);
      prev[i] = startIndex;
    }
  }

  // Dense Dijkstra: the graph has a few hundred nodes at most.
  for (;;) {
    let u = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i <= endIndex; i++) {
      const d = dist[i] as number;
      if (!done[i] && d < best) {
        best = d;
        u = i;
      }
    }
    if (u === -1 || u === endIndex) break;
    done[u] = true;
    const toEndLength = toEnd[u] as number;
    if (best + toEndLength < (dist[endIndex] as number)) {
      dist[endIndex] = best + toEndLength;
      prev[endIndex] = u;
    }
    for (const edge of graph.edges[u] ?? []) {
      const d = best + edge.length;
      if (!done[edge.to] && d < (dist[edge.to] as number)) {
        dist[edge.to] = d;
        prev[edge.to] = u;
      }
    }
  }

  // placeHall keeps the Walkable_Area connected, so the end is always reached; the straight
  // line is the fallback for a geometry that breaks that rule.
  if (prev[endIndex] === -1) return [start, end];
  const path: Vec2[] = [];
  for (let node = endIndex; node !== -1; node = prev[node] as number) {
    path.push(
      node === startIndex ? start : node === endIndex ? end : (graph.corners[node] as Vec2),
    );
  }
  return path.reverse();
}

/** The length of a path: the sum of the lengths of its segments. */
export function pathLength(path: readonly Vec2[]): number {
  let length = 0;
  for (let i = 1; i < path.length; i++) {
    length += distance2(path[i - 1] as Vec2, path[i] as Vec2);
  }
  return length;
}

function cornerGraphOf(geometry: HallGeometry): CornerGraph {
  const cached = cornerGraphs.get(geometry);
  if (cached !== undefined) return cached;
  const corners: Vec2[] = [];
  const { obstacles } = bodyArea(geometry, CAMERA_BODY);
  for (const o of obstacles) {
    for (const c of [
      { x: o.minX, z: o.minZ },
      { x: o.maxX, z: o.minZ },
      { x: o.maxX, z: o.maxZ },
      { x: o.minX, z: o.maxZ },
    ]) {
      if (isWalkable(geometry, c, CAMERA_BODY)) corners.push(c);
    }
  }
  const edges: { to: number; length: number }[][] = corners.map(() => []);
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i] as Vec2;
    for (let j = i + 1; j < corners.length; j++) {
      const b = corners[j] as Vec2;
      if (!segmentClear(obstacles, a, b)) continue;
      const length = distance2(a, b);
      edges[i]?.push({ to: j, length });
      edges[j]?.push({ to: i, length });
    }
  }
  const graph = { corners, edges };
  cornerGraphs.set(geometry, graph);
  return graph;
}

/** Whether the segment from `a` to `b` passes through no obstacle's interior. */
function segmentClear(obstacles: readonly Rect[], a: Vec2, b: Vec2): boolean {
  return obstacles.every((o) => !crossesInterior(o, a, b));
}

/**
 * Whether the segment from `a` to `b` passes through the open interior of `r`. The segment is
 * clipped to the closed rectangle (Liang–Barsky); because the rectangle is convex, the chord passes
 * through the interior exactly when the chord's midpoint lies inside the interior.
 */
function crossesInterior(r: Rect, a: Vec2, b: Vec2): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let t0 = 0;
  let t1 = 1;
  const clips: [number, number][] = [
    [-dx, a.x - r.minX],
    [dx, r.maxX - a.x],
    [-dz, a.z - r.minZ],
    [dz, r.maxZ - a.z],
  ];
  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  if (t1 <= t0) return false;
  const tm = (t0 + t1) / 2;
  const mx = a.x + tm * dx;
  const mz = a.z + tm * dz;
  return (
    mx > r.minX + INTERIOR_EPSILON &&
    mx < r.maxX - INTERIOR_EPSILON &&
    mz > r.minZ + INTERIOR_EPSILON &&
    mz < r.maxZ - INTERIOR_EPSILON
  );
}
