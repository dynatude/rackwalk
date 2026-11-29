// The Benchmark_Walk path (hall-view design.md, design choice 26 over the geometry of design choices
// 11 and 12; tasks.md, task 19.1; Requirement 8, criterion 1). Pure: no `three`, no DOM, no clock.
//
// The loop, at 1.5 m/s with the camera facing along the path:
// 1. From the Hall_Entrance (on the cross aisle at the near wall) along the cross aisle to the
//    front aisle of the walked Row.
// 2. Along the front aisle of that Row, at the middle of the aisle, its full length, to the end
//    aisle beyond the Row's outer end.
// 3. Round the outer end of the Row to its rear aisle.
// 4. Along the rear aisle at 0.6 m from the rear faces, well within the Interaction_Distance of the
//    Rear_Panels, back to the middle of the cross aisle.
// 5. Along the cross aisle under the cross Cable_Tray to its far end.
// 6. Back to the start along the outer aisles: the far outer aisle, the end aisle at the near
//    column's side wall, and the near outer aisle.
// The target Rack is the Rack whose Equipment holds the most Components on one face, counting the
// resolved Components of its Equipment items by Panel_Face; ties keep the first Rack in Row and
// Rack order and the front face. When a target exists, the walked Row is the target's Row, and the
// walk stops for two seconds on the aisle of the target's face, in front of the Rack's centre,
// facing that face. Otherwise the walked Row is the first Row with Racks, and there is no stop.
//
// Every point lies in the Walkable_Area of `placeHall`, whatever the aisle width a (at least
// 1.2 m): the front-aisle line keeps a / 2 from every Row footprint (1.5 m at the 3.0 m default),
// the rear-aisle line keeps BENCH_REAR_STANDOFF (0.6 m, at most a / 2) from the walked Row's rear
// faces and at least a − 0.6 from the Row across the aisle, the end aisle at x = a / 2 lies between
// the side wall and the near column's Racks, and the outer aisles lie between the walls and the
// first or last Row. The rear-aisle line stays 0.6 m from the Rear_Panels at every aisle width,
// so the eye is at most hypot(0.6, 1.6) ≈ 1.71 m from a Rear_Panel centre, within the 3 m
// Interaction_Distance. A wider aisle makes the loop longer; `laps` keeps the walk at least
// 60 seconds long in any case.
//
// The loop repeats until the walk lasts at least 60 seconds (`laps`). A hall without Racks has a
// loop of zero length, and its walk is one stop at the Hall_Entrance for the whole minimum.
import type { DataHallId, EntityKey, PanelFace, RackId, RowId } from "@rackwalk/contract";
import {
  EYE_HEIGHT,
  type HallGeometry,
  type Pose,
  type RowPlacement,
} from "../geometry/place-hall.js";
import { headingOf, type Vec2, vec2, vec3 } from "../geometry/vec.js";
import { type DisplayedState, isComponentResolved } from "../state/displayed-state.js";

/** The default walking speed, in metres per second (Requirement 2, criterion 1). */
export const BENCH_WALK_SPEED = 1.5;
/** The shortest Benchmark_Walk, in milliseconds. */
export const BENCH_MIN_DURATION_MS = 60_000;
/** The stop in front of the target Rack, in milliseconds. */
export const BENCH_STOP_MS = 2_000;
/**
 * The distance of the rear-aisle line from the rear faces, in metres: half the 1.2 m minimum aisle
 * width, so the line lies in the rear aisle at every aisle width and within Interaction_Distance
 * of the Rear_Panels. It does not follow the aisle width.
 */
export const BENCH_REAR_STANDOFF = 0.6;

/** The part of the loop that a segment belongs to. */
export type WalkLeg = "cross-aisle" | "front-aisle" | "row-end" | "rear-aisle" | "outer-aisle";

export interface WalkSegment {
  kind: "walk";
  leg: WalkLeg;
  from: Vec2;
  to: Vec2;
  /** The heading along the segment, from `from` toward `to`. */
  heading: number;
  /** Milliseconds from the start of the lap. */
  start: number;
  duration: number;
}

export interface StopSegment {
  kind: "stop";
  at: Vec2;
  /** Facing the face of the target Rack, or the entrance heading for a hall without Racks. */
  heading: number;
  start: number;
  duration: number;
  /** The target Rack and its face; absent for the stop of a hall without Racks. */
  target?: WalkTarget;
}

export type BenchSegment = WalkSegment | StopSegment;

/** The Rack whose Equipment holds the most Components on one face. */
export interface WalkTarget {
  rack: RackId;
  face: PanelFace;
  components: number;
}

export interface BenchmarkWalk {
  dataHallId: DataHallId;
  /** The segments of one lap, in order, without zero-length walks. */
  segments: BenchSegment[];
  lapDuration: number;
  laps: number;
  /** `laps * lapDuration`, at least the minimum duration. */
  duration: number;
  /** The Row whose front and rear aisles the walk follows; null for a hall without Racks. */
  row: RowId | null;
  target: WalkTarget | null;
}

export interface BenchmarkWalkOptions {
  speed?: number;
  minDuration?: number;
  stopDuration?: number;
  rearStandoff?: number;
}

/** The Rack with the most resolved Components on one face; see the file header. */
export function mostComponentsRack(
  state: DisplayedState,
  geometry: HallGeometry,
): WalkTarget | null {
  const equipmentOf = new Map<RackId, EntityKey[]>();
  for (const row of state.layout.rows) {
    for (const rack of row.racks) {
      equipmentOf.set(
        rack.id,
        rack.placements.map((p) => p.entityKey),
      );
    }
  }
  let best: WalkTarget | null = null;
  for (const row of geometry.rows.values()) {
    for (const rackId of row.racks) {
      const counts = { front: 0, rear: 0 };
      for (const equipment of equipmentOf.get(rackId) ?? []) {
        for (const key of state.componentsByEntity.get(equipment) ?? []) {
          const component = state.components.get(key);
          if (component === undefined || !isComponentResolved(state, key)) {
            continue;
          }
          counts[component.panelFace] += 1;
        }
      }
      for (const face of ["front", "rear"] as const) {
        if (counts[face] > (best?.components ?? 0)) {
          best = { rack: rackId, face, components: counts[face] };
        }
      }
    }
  }
  return best;
}

/** The z of the line along the given face of the Row, `standoff` metres off the faces. */
function aisleLineZ(row: RowPlacement, face: PanelFace, standoff: number): number {
  // The front normal of the Row is (0, 0, facing); the rear normal is its reverse.
  const normal = face === "front" ? row.facing : -row.facing;
  const faceZ = normal === -1 ? row.footprint.minZ : row.footprint.maxZ;
  return faceZ + normal * standoff;
}

/** The Benchmark_Walk of the Data_Hall; see the file header. Deterministic. */
export function benchmarkWalk(
  geometry: HallGeometry,
  state: DisplayedState,
  options: BenchmarkWalkOptions = {},
): BenchmarkWalk {
  const speed = options.speed ?? BENCH_WALK_SPEED;
  const minDuration = options.minDuration ?? BENCH_MIN_DURATION_MS;
  const stopDuration = options.stopDuration ?? BENCH_STOP_MS;
  const rearStandoff = options.rearStandoff ?? BENCH_REAR_STANDOFF;
  const a = geometry.options.aisleWidth;
  const entrance = vec2(geometry.entrance.position.x, geometry.entrance.position.z);
  const spineX = entrance.x;

  const target = mostComponentsRack(state, geometry);
  const targetRack = target === null ? undefined : geometry.racks.get(target.rack);
  const row =
    (targetRack === undefined ? undefined : geometry.rows.get(targetRack.row)) ??
    [...geometry.rows.values()].find((r) => r.racks.length > 0);

  const segments: BenchSegment[] = [];
  let clock = 0;
  let at = entrance;
  const walkTo = (leg: WalkLeg, to: Vec2): void => {
    const length = Math.hypot(to.x - at.x, to.z - at.z);
    if (length > 0) {
      const duration = (length / speed) * 1000;
      const heading = headingOf({ x: to.x - at.x, z: to.z - at.z });
      segments.push({ kind: "walk", leg, from: at, to, heading, start: clock, duration });
      clock += duration;
    }
    at = to;
  };
  /** Walks along x on the line `z`, stopping at the target Rack when it lies on this face. */
  const walkAisle = (leg: WalkLeg, face: PanelFace, z: number, toX: number): void => {
    if (target !== null && targetRack !== undefined && target.face === face) {
      const x = (targetRack.footprint.minX + targetRack.footprint.maxX) / 2;
      if ((x - at.x) * (toX - x) >= 0) {
        walkTo(leg, vec2(x, z));
        const normal = face === "front" ? targetRack.facing : -targetRack.facing;
        const heading = headingOf({ x: 0, z: -normal });
        segments.push({ kind: "stop", at, heading, start: clock, duration: stopDuration, target });
        clock += stopDuration;
      }
    }
    walkTo(leg, vec2(toX, z));
  };

  if (row !== undefined) {
    const zFront = aisleLineZ(row, "front", a / 2);
    const zRear = aisleLineZ(row, "rear", rearStandoff);
    const xOut = row.column === 0 ? row.footprint.minX - a / 2 : row.footprint.maxX + a / 2;
    const zFar = geometry.bounds.maxZ - a / 2;
    const xSide = geometry.bounds.minX + a / 2;
    walkTo("cross-aisle", vec2(spineX, zFront));
    walkAisle("front-aisle", "front", zFront, xOut);
    walkTo("row-end", vec2(xOut, zRear));
    walkAisle("rear-aisle", "rear", zRear, spineX);
    walkTo("cross-aisle", vec2(spineX, zFar));
    walkTo("outer-aisle", vec2(xSide, zFar));
    walkTo("outer-aisle", vec2(xSide, entrance.z));
    walkTo("outer-aisle", entrance);
  }

  if (clock === 0) {
    const stop: StopSegment = {
      kind: "stop",
      at: entrance,
      heading: geometry.entrance.heading,
      start: 0,
      duration: minDuration,
    };
    return {
      dataHallId: geometry.dataHallId,
      segments: [stop],
      lapDuration: minDuration,
      laps: 1,
      duration: minDuration,
      row: null,
      target: null,
    };
  }
  const laps = Math.max(1, Math.ceil(minDuration / clock));
  return {
    dataHallId: geometry.dataHallId,
    segments,
    lapDuration: clock,
    laps,
    duration: laps * clock,
    row: row?.id ?? null,
    target: target !== null && targetRack !== undefined ? target : null,
  };
}

/** The segment of the lap at `lapTime`, clamped into the lap. */
export function segmentAt(walk: BenchmarkWalk, lapTime: number): BenchSegment {
  const { segments } = walk;
  for (const segment of segments) {
    if (lapTime < segment.start + segment.duration) return segment;
  }
  return segments[segments.length - 1] as BenchSegment;
}

/**
 * The camera pose of the walk at `time` milliseconds from its start, at the eye height. Before the
 * start it is the start pose, and from the end on the end pose.
 */
export function walkPoseAt(walk: BenchmarkWalk, time: number): Pose {
  const t = Math.min(Math.max(time, 0), walk.duration);
  const lapTime = t >= walk.duration ? walk.lapDuration : t % walk.lapDuration;
  const segment = segmentAt(walk, lapTime);
  if (segment.kind === "stop") {
    return {
      position: vec3(segment.at.x, EYE_HEIGHT, segment.at.z),
      heading: segment.heading,
      pitch: 0,
    };
  }
  const u = Math.min(Math.max((lapTime - segment.start) / segment.duration, 0), 1);
  const x = segment.from.x + (segment.to.x - segment.from.x) * u;
  const z = segment.from.z + (segment.to.z - segment.from.z) * u;
  return { position: vec3(x, EYE_HEIGHT, z), heading: segment.heading, pitch: 0 };
}
