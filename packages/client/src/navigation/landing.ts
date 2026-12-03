// Where a click on the floor lands (hall-polish design choice 49; Requirement 45, criteria 2, 5,
// and 6; decisions items 82, 83, 84, and 109). Pure: no `three`, no DOM.
//
// Reach: a click walks only to a floor point within CLICK_REACH, 20 m, of the camera's floor
// position, measured as the straight distance on the floor plane (`withinClickReach`).
//
// The landing pose: the walk of a click ends at the point of the Walkable_Area nearest the
// clicked point whose distance from every Rack footprint, every Cooling_Unit, and every wall is at
// least the lesser of LANDING_CLEARANCE (1.0 m) and half the width of the aisle in which the point
// lies, level, with the heading kept.
//
// - The width of the aisle at a point `p` is the lesser of the two free extents through `p`: the
//   length of the open interval of the line along x through `p` between the walls and the Row
//   obstacles (each Row's Rack footprints with its Cooling_Unit, `HallGeometry.obstacles`), and
//   the same along z. Across an aisle the extent is its width and along it the extent is its
//   length, so the lesser is the width. Where two aisles meet, both extents through the junction
//   run along an aisle, so the junction takes the wider aisle. A line that only runs along an
//   obstacle's edge is not blocked by it, so a point on the boundary of two aisles counts as the
//   junction.
// - The distance is kept square, like the Camera_Body (`bodyArea`): the point keeps the clearance
//   along x or along z from each obstacle, which keeps at least that distance from it, and
//   clearance × √2 at its corners. Every clearance is at least MIN_AISLE_WIDTH / 2 = 0.6 m, so the
//   landing pose keeps the Camera_Body of 0.3 m as well.
// - The nearest such point: the rectilinear area of one clearance has its nearest point to the
//   clicked point at the clicked point, on an edge (one coordinate from the clicked point, the
//   other from an edge), or at a corner (both from edges). `landingPoint` tests those candidates,
//   for every clearance that the aisles near the clicked point need, against the obstacles within
//   a window round the clicked point, widening the window until a candidate holds. Ties go to the
//   smaller x, then the smaller z, so the result is deterministic.
import {
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  isWalkable,
  type Pose,
} from "../geometry/place-hall.js";
import { type Rect, type Vec2, vec3 } from "../geometry/vec.js";

/** The farthest a click walks: 20 m along the floor (Requirement 45, criterion 2; decisions item 84). */
export const CLICK_REACH = 20;

/** The clearance of the landing pose in an aisle at least 2.0 m wide (Requirement 45, criterion 5). */
export const LANDING_CLEARANCE = 1.0;

/** Tolerance of the clearance and distance comparisons, in metres. */
const EPSILON = 1e-9;

/** The first half-width of the window of obstacles round the clicked point, in metres. */
const FIRST_WINDOW = 2.5;

/**
 * Whether the floor point lies within CLICK_REACH of the camera's floor position, measured on the
 * floor plane (Requirement 45, criterion 2).
 */
export function withinClickReach(cameraPos: Vec2, point: Vec2): boolean {
  return Math.hypot(point.x - cameraPos.x, point.z - cameraPos.z) <= CLICK_REACH;
}

/**
 * The clearance that the landing pose needs at the floor point `p`: the lesser of 1.0 m and half
 * the width of the aisle in which `p` lies (see the file header). 0 where `p` lies outside the
 * Walkable_Area.
 */
export function landingClearance(geometry: HallGeometry, p: Vec2): number {
  if (!isWalkable(geometry, p)) return 0;
  const width = Math.min(freeExtentX(geometry, p), freeExtentZ(geometry, p));
  return Math.min(LANDING_CLEARANCE, width / 2);
}

/**
 * The least distance of `p` from the walls and the Row obstacles, measured square: along x or
 * along z, whichever is larger, for each obstacle (see the file header). Never more than the
 * Euclidean distance.
 */
export function squareClearance(geometry: HallGeometry, p: Vec2): number {
  const b = geometry.bounds;
  let least = Math.min(p.x - b.minX, b.maxX - p.x, p.z - b.minZ, b.maxZ - p.z);
  for (const o of geometry.obstacles) {
    const dx = Math.max(o.minX - p.x, p.x - o.maxX, 0);
    const dz = Math.max(o.minZ - p.z, p.z - o.maxZ, 0);
    least = Math.min(least, Math.max(dx, dz));
  }
  return least;
}

/** Whether a click may end its walk at `p` (Requirement 45, criterion 5). */
export function isLandingPoint(geometry: HallGeometry, p: Vec2): boolean {
  if (!isWalkable(geometry, p)) return false;
  const needed = landingClearance(geometry, p);
  return needed > 0 && squareClearance(geometry, p) >= needed - EPSILON;
}

/**
 * The point at which the walk of a click on the floor point `clicked` ends (Requirement 45,
 * criterion 5): `clicked` itself where it keeps the landing clearance, else the nearest point that
 * does. A point outside the Walkable_Area is first clamped into it.
 */
export function landingPoint(geometry: HallGeometry, clicked: Vec2): Vec2 {
  const q = clampToWalkable(geometry, { x: clicked.x, z: clicked.z });
  if (isLandingPoint(geometry, q)) return q;
  const b = geometry.bounds;
  const reach = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
  for (let window = FIRST_WINDOW; ; window *= 2) {
    const best = nearestInWindow(geometry, q, window);
    if (best !== undefined) return best;
    // The last window holds every obstacle, so every candidate of the whole hall was tried. The
    // aisles are at least 1.2 m wide, so a centre line of 0.6 m clearance always exists; this
    // keeps the loop finite should the geometry break that rule.
    if (window > reach + 2 * LANDING_CLEARANCE) return q;
  }
}

/**
 * The landing pose of a click on the floor point `clicked` with the camera's `heading`: at the
 * eye height over `landingPoint`, level, with the heading kept (Requirement 45, criteria 5 and 6).
 */
export function landingPose(geometry: HallGeometry, clicked: Vec2, heading: number): Pose {
  const p = landingPoint(geometry, clicked);
  return { position: vec3(p.x, EYE_HEIGHT, p.z), heading, pitch: 0 };
}

/**
 * Where the walk of a click on the floor point `clicked` ends, with the camera's floor position at
 * `cameraPos`: `landingPoint` where `clicked` lies within CLICK_REACH, else undefined, and the
 * click walks nowhere (Requirement 45, criteria 2, 4, and 5). The click and the Landing_Mark both
 * take their point from here, so the mark shows the pose that the click reaches (criteria 7, 9).
 * `clicked` is a point that `pickFloor` returned.
 */
export function clickLandingPoint(
  geometry: HallGeometry,
  clicked: Vec2,
  cameraPos: Vec2,
): Vec2 | undefined {
  return withinClickReach(cameraPos, clicked) ? landingPoint(geometry, clicked) : undefined;
}

// ---- Search -------------------------------------------------------------------------------------

/**
 * The nearest landing point to `q` among the candidates built from the walls and the obstacles
 * within `window` of `q` (square), for every clearance that those candidates need; undefined when
 * none holds.
 */
function nearestInWindow(geometry: HallGeometry, q: Vec2, window: number): Vec2 | undefined {
  const near = geometry.obstacles.filter((o) => squareDistance(o, q) <= window);
  const tried = new Set<number>();
  let pending = [LANDING_CLEARANCE, landingClearance(geometry, q)];
  let best: Vec2 | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  // Each round adds the clearances that the rejected candidates needed; three rounds reach every
  // clearance of the aisles round a junction.
  for (let round = 0; round < 3 && pending.length > 0; round++) {
    const next: number[] = [];
    for (const d of pending) {
      if (!(d > 0) || tried.has(d)) continue;
      tried.add(d);
      for (const p of candidates(geometry, q, near, d)) {
        if (!isLandingPoint(geometry, p)) {
          const needed = landingClearance(geometry, p);
          if (needed > 0 && !tried.has(needed)) next.push(needed);
          continue;
        }
        const distance = Math.hypot(p.x - q.x, p.z - q.z);
        if (best === undefined || isBefore(p, distance, best, bestDistance)) {
          best = p;
          bestDistance = distance;
        }
      }
    }
    pending = next;
  }
  return best;
}

/** Whether `p` at `distance` comes before `best` at `bestDistance`: nearer, then smaller x, then z. */
function isBefore(p: Vec2, distance: number, best: Vec2, bestDistance: number): boolean {
  if (distance < bestDistance - EPSILON) return true;
  if (distance > bestDistance + EPSILON) return false;
  return p.x < best.x || (p.x === best.x && p.z < best.z);
}

/**
 * The candidate points of clearance `d`: every pairing of an x and a z from `q` and from the edges
 * of the walls and of the `near` obstacles moved out by `d`.
 */
function candidates(geometry: HallGeometry, q: Vec2, near: readonly Rect[], d: number): Vec2[] {
  const b = geometry.bounds;
  const xs = new Set<number>([q.x, b.minX + d, b.maxX - d]);
  const zs = new Set<number>([q.z, b.minZ + d, b.maxZ - d]);
  for (const o of near) {
    xs.add(o.minX - d);
    xs.add(o.maxX + d);
    zs.add(o.minZ - d);
    zs.add(o.maxZ + d);
  }
  const points: Vec2[] = [];
  for (const x of xs) {
    for (const z of zs) points.push({ x, z });
  }
  return points;
}

/** The square distance from `p` to the rectangle `r`: 0 inside it. */
function squareDistance(r: Rect, p: Vec2): number {
  return Math.max(r.minX - p.x, p.x - r.maxX, r.minZ - p.z, p.z - r.maxZ, 0);
}

// ---- Aisle widths -------------------------------------------------------------------------------

/**
 * The length of the free interval of the line along x through `p`, between the walls and the
 * obstacles whose interior the line crosses; 0 inside an obstacle.
 */
function freeExtentX(geometry: HallGeometry, p: Vec2): number {
  let lo = geometry.bounds.minX;
  let hi = geometry.bounds.maxX;
  for (const o of geometry.obstacles) {
    if (!(o.minZ < p.z && p.z < o.maxZ)) continue;
    if (o.maxX <= p.x) lo = Math.max(lo, o.maxX);
    else if (o.minX >= p.x) hi = Math.min(hi, o.minX);
    else return 0;
  }
  return Math.max(0, hi - lo);
}

/** As `freeExtentX`, along z. */
function freeExtentZ(geometry: HallGeometry, p: Vec2): number {
  let lo = geometry.bounds.minZ;
  let hi = geometry.bounds.maxZ;
  for (const o of geometry.obstacles) {
    if (!(o.minX < p.x && p.x < o.maxX)) continue;
    if (o.maxZ <= p.z) lo = Math.max(lo, o.maxZ);
    else if (o.minZ >= p.z) hi = Math.min(hi, o.minZ);
    else return 0;
  }
  return Math.max(0, hi - lo);
}
