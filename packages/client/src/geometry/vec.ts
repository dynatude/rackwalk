// The small vector, rectangle, box, and ray helpers that the pure client modules share
// (hall-view design.md, design choices 3, 4, 11, and 21). Pure: no `three`, no DOM.
//
// World frame: metres at real-world scale, right-handed, with y up (as in three.js). The floor is
// the plane y = 0, and floor points are `Vec2` values with the fields `x` and `z`. Rows run along
// the x axis; the near wall of a Data_Hall is at its smallest z.
//
// A heading is an angle in radians about the vertical axis, measured from +z toward +x, so that
// the forward direction of heading `h` is (sin h, 0, cos h). This equals the three.js yaw
// (`rotation.y`) of an object that looks along its local +z. A three.js camera looks along its
// local -z, so the renderer sets the camera's yaw to `h + π`.
//
// A pitch is an angle in radians about the camera's right axis: 0 is level, positive looks up.
// `viewBasis` gives the camera axes of a heading and a pitch; the renderer sets the three.js
// rotation order to "YXZ" and `rotation.x` to the pitch, which tilts the local -z view axis by
// the same angle.

/** A point or direction in the world frame. */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A point on the floor plane. */
export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

/** An axis-aligned rectangle on the floor plane, closed: it holds its edges. */
export interface Rect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

/** An axis-aligned box in the world frame. */
export interface Box3 {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** A ray: the points `origin + t * direction` for t >= 0. `direction` need not be unit length. */
export interface Ray {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/**
 * A 4 by 4 affine transform in column-major order, as three.js `Matrix4.fromArray` reads it:
 * elements 0 to 3 are the first column, and elements 12 to 14 are the translation.
 */
// biome-ignore format: keep the four columns on four lines
export type Mat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/**
 * A rectangle in a vertical or tilted plane, such as a Front_Panel or a Rear_Panel. `normal` points
 * out of the face toward a viewer in front of it; `right` and `up` are the unit axes of the face
 * as that viewer sees them; `width` runs along `right` and `height` along `up`.
 */
export interface PlaneRect {
  readonly center: Vec3;
  readonly normal: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly width: number;
  readonly height: number;
}

// ---- Vec3 ----------------------------------------------------------------------------------

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

export function length3(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function distance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** The unit vector along `a`, or the zero vector when `a` has length 0. */
export function normalize3(a: Vec3): Vec3 {
  const len = length3(a);
  return len === 0 ? { x: 0, y: 0, z: 0 } : scale3(a, 1 / len);
}

/** The floor point below `a`. */
export function toFloor(a: Vec3): Vec2 {
  return { x: a.x, z: a.z };
}

// ---- Vec2 and headings -----------------------------------------------------------------------

export function vec2(x: number, z: number): Vec2 {
  return { x, z };
}

export function distance2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** The horizontal unit forward direction of a heading (see the file header). */
export function headingDirection(heading: number): Vec3 {
  return { x: Math.sin(heading), y: 0, z: Math.cos(heading) };
}

/** The unit axes of a camera: the view direction, and the right and up of the view. */
export interface ViewBasis {
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
}

/**
 * The camera axes of heading `h` and pitch `p` (see the file header): forward
 * (sin h cos p, sin p, cos h cos p), right (-cos h, 0, sin h), which stays horizontal, and up
 * (-sin h sin p, cos p, -cos h sin p). At p = 0 these are exactly the level axes: forward
 * `headingDirection(h)`, right forward × +y, and up +y, because cos 0 is 1 and sin 0 is 0.
 */
export function viewBasis(heading: number, pitch: number): ViewBasis {
  const sh = Math.sin(heading);
  const ch = Math.cos(heading);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);
  return {
    forward: { x: sh * cp, y: sp, z: ch * cp },
    right: { x: -ch, y: 0, z: sh },
    up: { x: -sh * sp, y: cp, z: -ch * sp },
  };
}

/** The heading of a horizontal direction, in the interval from -π to π; 0 for the zero vector. */
export function headingOf(direction: Vec2 | Vec3): number {
  return Math.atan2(direction.x, direction.z);
}

// ---- Rect ------------------------------------------------------------------------------------

export function rect(minX: number, minZ: number, maxX: number, maxZ: number): Rect {
  return { minX, minZ, maxX, maxZ };
}

/** The extent of `r` along x. */
export function rectWidthX(r: Rect): number {
  return r.maxX - r.minX;
}

/** The extent of `r` along z. */
export function rectDepthZ(r: Rect): number {
  return r.maxZ - r.minZ;
}

export function rectCenter(r: Rect): Vec2 {
  return { x: (r.minX + r.maxX) / 2, z: (r.minZ + r.maxZ) / 2 };
}

/** Whether `p` lies in `r`, edges included. */
export function rectContains(r: Rect, p: Vec2): boolean {
  return p.x >= r.minX && p.x <= r.maxX && p.z >= r.minZ && p.z <= r.maxZ;
}

/** Whether `p` lies strictly inside `r`, edges excluded. */
export function rectContainsStrict(r: Rect, p: Vec2): boolean {
  return p.x > r.minX && p.x < r.maxX && p.z > r.minZ && p.z < r.maxZ;
}

/** Whether `inner` lies in `outer`, edges included. */
export function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minZ >= outer.minZ &&
    inner.maxZ <= outer.maxZ
  );
}

/** Whether the interiors of `a` and `b` overlap; rectangles that only share an edge do not. */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
}

/** The point of `r` nearest to `p`: `p` itself when `r` holds it. */
export function clampToRect(r: Rect, p: Vec2): Vec2 {
  const x = Math.min(Math.max(p.x, r.minX), r.maxX);
  const z = Math.min(Math.max(p.z, r.minZ), r.maxZ);
  return x === p.x && z === p.z ? p : { x, z };
}

/**
 * The point of the boundary of `r` nearest to `p`, for a `p` inside `r`. Ties go to the first of
 * the edges minX, maxX, minZ, maxZ, so the result is deterministic.
 */
export function nearestOnRectBoundary(r: Rect, p: Vec2): Vec2 {
  const candidates: readonly [number, Vec2][] = [
    [p.x - r.minX, { x: r.minX, z: p.z }],
    [r.maxX - p.x, { x: r.maxX, z: p.z }],
    [p.z - r.minZ, { x: p.x, z: r.minZ }],
    [r.maxZ - p.z, { x: p.x, z: r.maxZ }],
  ];
  let best: Vec2 = { x: r.minX, z: p.z };
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [distance, point] of candidates) {
    if (distance < bestDistance) {
      bestDistance = distance;
      best = point;
    }
  }
  return best;
}

// ---- Box3 and rays ---------------------------------------------------------------------------

export function box3(min: Vec3, max: Vec3): Box3 {
  return { min, max };
}

/** The floor rectangle under `b`. */
export function boxFootprint(b: Box3): Rect {
  return { minX: b.min.x, minZ: b.min.z, maxX: b.max.x, maxZ: b.max.z };
}

/** Whether `p` lies in `b`, faces included. */
export function boxContains(b: Box3, p: Vec3): boolean {
  return (
    p.x >= b.min.x &&
    p.x <= b.max.x &&
    p.y >= b.min.y &&
    p.y <= b.max.y &&
    p.z >= b.min.z &&
    p.z <= b.max.z
  );
}

/** The point `origin + t * direction` of `ray`. */
export function rayAt(ray: Ray, t: number): Vec3 {
  return add3(ray.origin, scale3(ray.direction, t));
}

/** The ray from `from` through `to`, whose parameter t = 1 is at `to`. */
export function rayThrough(from: Vec3, to: Vec3): Ray {
  return { origin: from, direction: sub3(to, from) };
}

/**
 * The parameter interval over which `ray` lies in `b` (slab method), clipped to t >= 0, or null
 * when the ray misses the box. A ray that only touches a face or an edge counts as a hit.
 */
export function rayBoxInterval(ray: Ray, b: Box3): { tNear: number; tFar: number } | null {
  let tNear = 0;
  let tFar = Number.POSITIVE_INFINITY;
  const axes: readonly (readonly [number, number, number, number])[] = [
    [ray.origin.x, ray.direction.x, b.min.x, b.max.x],
    [ray.origin.y, ray.direction.y, b.min.y, b.max.y],
    [ray.origin.z, ray.direction.z, b.min.z, b.max.z],
  ];
  for (const [origin, direction, min, max] of axes) {
    if (direction === 0) {
      if (origin < min || origin > max) return null;
      continue;
    }
    const t1 = (min - origin) / direction;
    const t2 = (max - origin) / direction;
    tNear = Math.max(tNear, Math.min(t1, t2));
    tFar = Math.min(tFar, Math.max(t1, t2));
    if (tNear > tFar) return null;
  }
  return { tNear, tFar };
}

/**
 * Whether the open segment from `a` to `b` passes through the interior of `box`. A segment that
 * only grazes a face, an edge, or a corner does not count, so a sight line that touches a Rack top
 * is not blocked by it.
 */
export function segmentCrossesBox(a: Vec3, b: Vec3, box: Box3): boolean {
  const interval = rayBoxInterval(rayThrough(a, b), box);
  if (interval === null) return false;
  const tNear = interval.tNear;
  const tFar = Math.min(interval.tFar, 1);
  if (tFar <= tNear) return false;
  const mid = rayAt(rayThrough(a, b), (tNear + tFar) / 2);
  return (
    mid.x > box.min.x &&
    mid.x < box.max.x &&
    mid.y > box.min.y &&
    mid.y < box.max.y &&
    mid.z > box.min.z &&
    mid.z < box.max.z
  );
}

// ---- Mat4 ------------------------------------------------------------------------------------

/** The transform whose columns are the given axes and whose translation is `origin`. */
export function mat4FromBasis(xAxis: Vec3, yAxis: Vec3, zAxis: Vec3, origin: Vec3): Mat4 {
  // biome-ignore format: keep the four columns on four lines
  return [
    xAxis.x, xAxis.y, xAxis.z, 0,
    yAxis.x, yAxis.y, yAxis.z, 0,
    zAxis.x, zAxis.y, zAxis.z, 0,
    origin.x, origin.y, origin.z, 1,
  ];
}

/** The point `p` transformed by the affine transform `m`. */
export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
  };
}

/** A homogeneous point, such as a clip-space position. */
export interface Vec4 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/**
 * The point `p` (with w = 1) transformed by any 4 by 4 matrix in the `Mat4` layout, projective
 * ones included, such as a three.js view-projection matrix. No perspective divide.
 */
export function transformPoint4(m: Mat4, p: Vec3): Vec4 {
  return {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
    w: m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15],
  };
}

// ---- PlaneRect -------------------------------------------------------------------------------

/** Tolerance for the edge tests of `rayPlaneRect`, in metres. */
const PLANE_RECT_EPSILON = 1e-9;

/** The coordinates of `p` in the frame of `face`: along `right`, `up`, and `normal` from its centre. */
export function planeRectLocal(face: PlaneRect, p: Vec3): { u: number; v: number; n: number } {
  const d = sub3(p, face.center);
  return { u: dot3(d, face.right), v: dot3(d, face.up), n: dot3(d, face.normal) };
}

/**
 * The parameter t >= 0 at which `ray` crosses the rectangle `face` from its front side (the side
 * that `normal` points to), edges included, or null when it misses the rectangle, runs parallel to
 * it, or reaches it from behind.
 */
export function rayPlaneRect(ray: Ray, face: PlaneRect): number | null {
  const denominator = dot3(ray.direction, face.normal);
  if (denominator >= 0) return null;
  const t = dot3(sub3(face.center, ray.origin), face.normal) / denominator;
  if (t < 0) return null;
  const { u, v } = planeRectLocal(face, rayAt(ray, t));
  const inside =
    Math.abs(u) <= face.width / 2 + PLANE_RECT_EPSILON &&
    Math.abs(v) <= face.height / 2 + PLANE_RECT_EPSILON;
  return inside ? t : null;
}

/** The distance from `p` to the nearest point of the rectangle `face`. */
export function distanceToPlaneRect(p: Vec3, face: PlaneRect): number {
  const { u, v, n } = planeRectLocal(face, p);
  const du = Math.abs(u) - face.width / 2;
  const dv = Math.abs(v) - face.height / 2;
  return Math.hypot(Math.max(0, du), Math.max(0, dv), n);
}
