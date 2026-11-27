// The Rack_Beacon sight-line check (hall-view design.md, design choice 11 and Property 2;
// Requirement 3, criterion 3). Pure: no `three`, no DOM.
//
// Each Row has four viewpoints at the eye height of 1.6 m: the centre line of the front aisle and
// of the rear aisle, each 0.5 m beyond either end Rack. From each viewpoint, sight lines run to
// sample points across the visible half of the light band of every Rack_Beacon in that Row, and
// each sight line is tested against every Rack box, every other beacon mast, and every Cable_Tray.
//
// Nearer beacons hide a farther one only in part (design choice 11): the farther beacon sits at a
// smaller side angle, so one edge of its light band stays uncovered. A beacon therefore counts as
// visible from a viewpoint when at least one of its sample points is reached by an unblocked sight
// line, not when every sample point is.
import type { RackId, RowId } from "@rackwalk/contract";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_BASE_HEIGHT,
  BEACON_RADIUS,
  BEACON_TOP_HEIGHT,
  EYE_HEIGHT,
  type HallGeometry,
  type RackPlacement,
  type RowPlacement,
} from "./place-hall.js";
import { type Box3, rectCenter, segmentCrossesBox, type Vec3, vec3 } from "./vec.js";

/** How far beyond each end Rack of a Row the viewpoints stand, along the Row. */
export const BEACON_VIEWPOINT_OFFSET = 0.5;

/** The fractions of the visible half-arc of a beacon at which sample points are taken. */
const ARC_FRACTIONS: readonly number[] = [0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75, -0.95, 0.95];
/** The fractions of the light band's height at which sample points are taken. */
const BAND_FRACTIONS: readonly number[] = [0, 0.25, 0.5, 0.75, 1];

/** `front` or `rear` names the aisle; `start` is the end at the smaller x, `end` the larger x. */
export type BeaconViewpointName = "front-start" | "front-end" | "rear-start" | "rear-end";

export interface BeaconViewpoint {
  row: RowId;
  name: BeaconViewpointName;
  position: Vec3;
}

/** A Rack_Beacon whose light band no unblocked sight line reaches from one viewpoint. */
export interface BeaconSightLineFailure {
  row: RowId;
  viewpoint: BeaconViewpointName;
  rack: RackId;
}

export interface BeaconSightLineReport {
  /** True when every beacon is visible from every viewpoint of its Row. */
  clear: boolean;
  /** The number of (viewpoint, beacon) pairs checked. */
  checked: number;
  failures: BeaconSightLineFailure[];
}

/** A vertical mast: a cylinder of `radius` around the vertical line through `base`. */
interface Mast {
  base: Vec3;
  top: number;
  radius: number;
}

/**
 * The four viewpoints of a Row, in the order front-start, front-end, rear-start, rear-end; none
 * for a Row without Racks.
 */
export function beaconViewpoints(row: RowPlacement): BeaconViewpoint[] {
  if (row.racks.length === 0) return [];
  const startX = row.footprint.minX - BEACON_VIEWPOINT_OFFSET;
  const endX = row.footprint.maxX + BEACON_VIEWPOINT_OFFSET;
  const frontZ = rectCenter(row.frontAisle.rect).z;
  const rearZ = rectCenter(row.rearAisle.rect).z;
  return [
    { row: row.id, name: "front-start", position: vec3(startX, EYE_HEIGHT, frontZ) },
    { row: row.id, name: "front-end", position: vec3(endX, EYE_HEIGHT, frontZ) },
    { row: row.id, name: "rear-start", position: vec3(startX, EYE_HEIGHT, rearZ) },
    { row: row.id, name: "rear-end", position: vec3(endX, EYE_HEIGHT, rearZ) },
  ];
}

/**
 * Runs the sight-line check over every Row of the geometry and lists each (Row, viewpoint, Rack)
 * whose Rack_Beacon light band no unblocked sight line reaches.
 */
export function checkBeaconSightLines(geometry: HallGeometry): BeaconSightLineReport {
  const failures: BeaconSightLineFailure[] = [];
  let checked = 0;
  for (const row of geometry.rows.values()) {
    const rowRacks = row.racks
      .map((id) => geometry.racks.get(id))
      .filter((r): r is RackPlacement => r !== undefined);
    if (rowRacks.length === 0) continue;
    for (const viewpoint of beaconViewpoints(row)) {
      const blockers = candidateBlockers(geometry, viewpoint.position, rowRacks);
      for (const rack of rowRacks) {
        checked += 1;
        if (visibleBandPointAmong(blockers, viewpoint.position, rack) === null) {
          failures.push({ row: row.id, viewpoint: viewpoint.name, rack: rack.id });
        }
      }
    }
  }
  return { clear: failures.length === 0, checked, failures };
}

/**
 * Whether every Rack_Beacon in each Row is visible from each of the Row's four viewpoints: some
 * sight line to its light band is blocked by no Rack box, no other beacon mast, and no Cable_Tray.
 */
export function beaconSightLinesClear(geometry: HallGeometry): boolean {
  return checkBeaconSightLines(geometry).clear;
}

/**
 * The first sample point of the light band of `rack`'s Rack_Beacon that an unblocked sight line
 * from `from` reaches, or null when there is none.
 */
export function visibleBandPoint(
  geometry: HallGeometry,
  from: Vec3,
  rack: RackPlacement,
): Vec3 | null {
  return visibleBandPointAmong(candidateBlockers(geometry, from, [rack]), from, rack);
}

/**
 * Whether the sight line from `from` to `to` passes through the interior of a Rack box, a
 * Cable_Tray, or the beacon mast of a Rack other than `exceptRack`.
 */
export function sightLineBlocked(
  geometry: HallGeometry,
  from: Vec3,
  to: Vec3,
  exceptRack: RackId | null = null,
): boolean {
  const blockers = allBlockers(geometry);
  return blocked(
    { boxes: blockers.boxes, masts: blockers.masts.filter((m) => m.rack !== exceptRack) },
    from,
    to,
  );
}

/**
 * Whether the open segment from `a` to `b` passes through the interior of the vertical cylinder
 * of `radius` around the line through (`cx`, `cz`), between the heights `minY` and `maxY`. A
 * segment that only touches the surface does not count.
 */
export function segmentCrossesCylinder(
  a: Vec3,
  b: Vec3,
  cx: number,
  cz: number,
  radius: number,
  minY: number,
  maxY: number,
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const fx = a.x - cx;
  const fz = a.z - cz;
  let lo = 0;
  let hi = 1;

  const qa = dx * dx + dz * dz;
  const qc = fx * fx + fz * fz - radius * radius;
  if (qa === 0) {
    if (qc >= 0) return false;
  } else {
    const qb = 2 * (fx * dx + fz * dz);
    const disc = qb * qb - 4 * qa * qc;
    if (disc <= 0) return false;
    const root = Math.sqrt(disc);
    lo = Math.max(lo, (-qb - root) / (2 * qa));
    hi = Math.min(hi, (-qb + root) / (2 * qa));
  }

  if (dy === 0) {
    if (a.y <= minY || a.y >= maxY) return false;
  } else {
    const s0 = (minY - a.y) / dy;
    const s1 = (maxY - a.y) / dy;
    lo = Math.max(lo, Math.min(s0, s1));
    hi = Math.min(hi, Math.max(s0, s1));
  }
  return lo < hi;
}

// ---- Helpers ----------------------------------------------------------------------------------

interface Blockers {
  boxes: Box3[];
  masts: (Mast & { rack: RackId })[];
}

function mastOf(rack: RackPlacement): Mast & { rack: RackId } {
  return {
    rack: rack.id,
    base: rack.beacon,
    top: rack.beacon.y + (BEACON_TOP_HEIGHT - BEACON_BASE_HEIGHT),
    radius: BEACON_RADIUS,
  };
}

function allBlockers(geometry: HallGeometry): Blockers {
  const boxes: Box3[] = [];
  const masts: (Mast & { rack: RackId })[] = [];
  for (const rack of geometry.racks.values()) {
    boxes.push(rack.box);
    masts.push(mastOf(rack));
  }
  for (const tray of geometry.cableTrays) boxes.push(tray.box);
  return { boxes, masts };
}

/**
 * The blockers that any sight line from `from` to the light band of one of `targets` can meet:
 * those whose bounds overlap the bounding box of `from` and the targets' masts. Every such sight
 * line lies in that bounding box, so the others cannot block it.
 */
function candidateBlockers(
  geometry: HallGeometry,
  from: Vec3,
  targets: readonly RackPlacement[],
): Blockers {
  let minX = from.x;
  let minY = from.y;
  let minZ = from.z;
  let maxX = from.x;
  let maxY = from.y;
  let maxZ = from.z;
  for (const rack of targets) {
    const mast = mastOf(rack);
    minX = Math.min(minX, mast.base.x - mast.radius);
    maxX = Math.max(maxX, mast.base.x + mast.radius);
    minZ = Math.min(minZ, mast.base.z - mast.radius);
    maxZ = Math.max(maxZ, mast.base.z + mast.radius);
    minY = Math.min(minY, mast.base.y);
    maxY = Math.max(maxY, mast.top);
  }
  const overlaps = (b: Box3): boolean =>
    b.min.x <= maxX &&
    b.max.x >= minX &&
    b.min.y <= maxY &&
    b.max.y >= minY &&
    b.min.z <= maxZ &&
    b.max.z >= minZ;
  const all = allBlockers(geometry);
  return {
    boxes: all.boxes.filter(overlaps),
    masts: all.masts.filter((m) =>
      overlaps({
        min: vec3(m.base.x - m.radius, m.base.y, m.base.z - m.radius),
        max: vec3(m.base.x + m.radius, m.top, m.base.z + m.radius),
      }),
    ),
  };
}

function blocked(blockers: Blockers, from: Vec3, to: Vec3): boolean {
  for (const box of blockers.boxes) {
    if (segmentCrossesBox(from, to, box)) return true;
  }
  for (const m of blockers.masts) {
    if (segmentCrossesCylinder(from, to, m.base.x, m.base.z, m.radius, m.base.y, m.top)) {
      return true;
    }
  }
  return false;
}

function visibleBandPointAmong(blockers: Blockers, from: Vec3, rack: RackPlacement): Vec3 | null {
  const others: Blockers = {
    boxes: blockers.boxes,
    masts: blockers.masts.filter((m) => m.rack !== rack.id),
  };
  for (const point of bandSamplePoints(from, rack)) {
    if (!blocked(others, from, point)) return point;
  }
  return null;
}

/**
 * Sample points on the half of the light band's surface that faces `from`: across the visible
 * arc, whose half-angle is acos(r / d) for a viewpoint at horizontal distance d, and across the
 * band's height. None when `from` stands inside the mast.
 */
function bandSamplePoints(from: Vec3, rack: RackPlacement): Vec3[] {
  const c = rack.beacon;
  const r = BEACON_RADIUS;
  const ux0 = from.x - c.x;
  const uz0 = from.z - c.z;
  const d = Math.hypot(ux0, uz0);
  if (d <= r) return [];
  const ux = ux0 / d;
  const uz = uz0 / d;
  const halfArc = Math.acos(r / d);
  const bandBottom = c.y + (BEACON_BAND_BOTTOM_HEIGHT - BEACON_BASE_HEIGHT);
  const bandTop = c.y + (BEACON_TOP_HEIGHT - BEACON_BASE_HEIGHT);
  const points: Vec3[] = [];
  for (const arc of ARC_FRACTIONS) {
    const phi = arc * halfArc;
    // The direction toward the viewer turned by phi about the vertical axis.
    const ox = Math.cos(phi) * ux - Math.sin(phi) * uz;
    const oz = Math.sin(phi) * ux + Math.cos(phi) * uz;
    for (const band of BAND_FRACTIONS) {
      points.push(vec3(c.x + r * ox, bandBottom + band * (bandTop - bandBottom), c.z + r * oz));
    }
  }
  return points;
}
