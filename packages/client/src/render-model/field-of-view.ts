// The exact field-of-view tests (hall-polish Requirement 13, criterion 6; design choice 14). Pure:
// no `three`, no DOM. The world frame and the heading convention are those of `../geometry/vec.ts`.
//
// "In the camera's field of view" means that a part of the shape lies in the view frustum,
// boundary included. Unlike the draw set's culling (`draw-set.ts`), which pushes the frustum
// planes out by `CULL_MARGIN` and passes a box near a frustum corner that misses the frustum, these
// tests are exact, so that the Off_Screen_Cues go to exactly the items outside the view:
// - A point lies in view when it lies inside all six frustum planes.
// - A segment lies in view when its clipping against the six planes leaves a part of it.
// - An axis-aligned box lies in view unless a separating axis exists. For a box and a frustum,
//   both convex polytopes, the candidate axes are complete: the frustum's face normals (its
//   planes), the box's face normals (the world axes), and the cross product of each frustum edge
//   direction (the camera's right and up, and the four corner rays) with each world axis.
import {
  add3,
  type Box3,
  cross3,
  dot3,
  scale3,
  sub3,
  type Vec3,
  viewBasis,
} from "../geometry/vec.js";
import { type Camera, frustumPlanes, type Plane } from "./draw-set.js";

/** The exact field-of-view tests for one camera pose. */
export interface FieldOfView {
  /** Whether a part of the axis-aligned box lies in the view frustum. */
  box(box: Box3): boolean;
  /** Whether a part of the polyline lies in the view frustum; a single point is a polyline too. */
  polyline(points: readonly Vec3[]): boolean;
}

/** The exact field-of-view tests of the camera (see the file header). */
export function fieldOfView(camera: Camera): FieldOfView {
  const planes = frustumPlanes(camera);
  const corners = frustumCorners(camera);
  const edgeAxes = frustumEdgeAxes(camera);
  return {
    box: (box) => boxInView(planes, corners, edgeAxes, box),
    polyline: (points) => polylineInView(planes, points),
  };
}

// ---- The frustum ------------------------------------------------------------------------------

/** The eight corners of the view frustum, near then far. */
function frustumCorners(camera: Camera): Vec3[] {
  const { forward, right, up } = viewBasis(camera.pose.heading, camera.pose.pitch);
  const tanY = Math.tan(camera.fovY / 2);
  const tanX = tanY * camera.aspect;
  const out: Vec3[] = [];
  for (const depth of [camera.near, camera.far]) {
    const centre = add3(camera.pose.position, scale3(forward, depth));
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        out.push(
          add3(centre, add3(scale3(right, sx * depth * tanX), scale3(up, sy * depth * tanY))),
        );
      }
    }
  }
  return out;
}

const WORLD_AXES: readonly Vec3[] = [
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: 1 },
];

/** The cross products of each frustum edge direction with each world axis, the degenerate ones left out. */
function frustumEdgeAxes(camera: Camera): Vec3[] {
  const { forward, right, up } = viewBasis(camera.pose.heading, camera.pose.pitch);
  const tanY = Math.tan(camera.fovY / 2);
  const tanX = tanY * camera.aspect;
  const edges: Vec3[] = [right, up];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      edges.push(add3(forward, add3(scale3(right, sx * tanX), scale3(up, sy * tanY))));
    }
  }
  const axes: Vec3[] = [];
  for (const edge of edges) {
    for (const axis of WORLD_AXES) {
      const c = cross3(edge, axis);
      if (dot3(c, c) > 1e-24) axes.push(c);
    }
  }
  return axes;
}

// ---- Boxes ------------------------------------------------------------------------------------

function boxInView(
  planes: readonly Plane[],
  corners: readonly Vec3[],
  edgeAxes: readonly Vec3[],
  box: Box3,
): boolean {
  // The frustum's face normals: the box lies wholly outside one plane.
  for (const { normal: n, offset } of planes) {
    const px = n.x >= 0 ? box.max.x : box.min.x;
    const py = n.y >= 0 ? box.max.y : box.min.y;
    const pz = n.z >= 0 ? box.max.z : box.min.z;
    if (n.x * px + n.y * py + n.z * pz + offset < 0) return false;
  }
  // The box's face normals: the frustum lies wholly beyond one face of the box.
  for (const axis of ["x", "y", "z"] as const) {
    if (corners.every((c) => c[axis] < box.min[axis])) return false;
    if (corners.every((c) => c[axis] > box.max[axis])) return false;
  }
  // The cross products of the edges.
  const centre = scale3(add3(box.min, box.max), 0.5);
  const half = scale3(sub3(box.max, box.min), 0.5);
  for (const a of edgeAxes) {
    const c = dot3(centre, a);
    const r = Math.abs(a.x) * half.x + Math.abs(a.y) * half.y + Math.abs(a.z) * half.z;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const corner of corners) {
      const t = dot3(corner, a);
      if (t < min) min = t;
      if (t > max) max = t;
    }
    if (max < c - r || min > c + r) return false;
  }
  return true;
}

// ---- Points and segments ----------------------------------------------------------------------

/** Whether a part of the segment from `a` to `b` lies inside every plane. */
function segmentInView(planes: readonly Plane[], a: Vec3, b: Vec3): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const { normal, offset } of planes) {
    const fa = dot3(normal, a) + offset;
    const fb = dot3(normal, b) + offset;
    if (fa < 0 && fb < 0) return false;
    if (fa < 0) t0 = Math.max(t0, fa / (fa - fb));
    else if (fb < 0) t1 = Math.min(t1, fa / (fa - fb));
    if (t0 > t1) return false;
  }
  return true;
}

function polylineInView(planes: readonly Plane[], points: readonly Vec3[]): boolean {
  const [first] = points;
  if (first === undefined) return false;
  if (points.length === 1) return segmentInView(planes, first, first);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a !== undefined && b !== undefined && segmentInView(planes, a, b)) return true;
  }
  return false;
}
