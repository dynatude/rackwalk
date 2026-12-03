// The Benchmark_Walk path (hall-view design.md, design choice 26 over the geometry of design choices
// 11, 12, and 30; tasks.md, tasks 19.1 and 25.7; Requirement 8, criterion 1; Requirement 11,
// criterion 10). Pure: no `three`, no DOM, no clock.
//
// The loop, at 1.5 m/s with the camera facing along the path:
// 1. From the Hall_Entrance (on the spine, the cross aisle's centre line, at the wall behind it)
//    along the cross aisle to the front aisle of the walked Row, in whichever block it stands.
//    The leg has no length when that front aisle is the near outer aisle, on the entrance's line.
// 2. Along the front aisle of that Row, at the middle of the aisle, its full length, to the end
//    aisle beyond the Row's outer end, a / 2 beyond its Cooling_Unit so that the walk keeps the
//    Camera_Body (hall-polish Requirement 45, criterion 1): the smaller x on the near side, the larger x on the far
//    side (`row.side`).
// 3. Round the outer end of the Row to its rear aisle.
// 4. Along the rear aisle at 0.6 m from the rear faces, well within the Interaction_Distance of the
//    Rear_Panels, back to the spine. A front or rear aisle that is the Row side's part of a
//    Block_Aisle is walked the same way.
// 5. Along the spine, under the cross Cable_Tray, through every later block and every Block_Aisle
//    to the far outer aisle. The cross aisle holds no Row, so the spine is walkable end to end.
//    The leg has no length when the rear-aisle line is the far outer aisle's line (a = 1.2 m).
// 6. Back to the start along the outer aisles: the far outer aisle, the end aisle at x = a / 2 on
//    the near side, which passes every Block_Aisle where it meets the side wall, and the near
//    outer aisle.
// The target Rack is the Rack whose Equipment holds the most Components on one face, counting the
// resolved Components of its Equipment items by Panel_Face; ties keep the first Rack in Row and
// Rack order and the front face. When a target exists, the walked Row is the target's Row, and the
// walk stops for two seconds on the aisle of the target's face, in front of the Rack's centre,
// facing that face. Otherwise the walked Row is the first Row with Racks, and there is no stop.
//
// Every point lies in the Walkable_Area of `placeHall`, whatever the aisle width a (at least
// 1.2 m): the front-aisle line keeps a / 2 from every Row footprint (1.0 m at the 2.0 m default),
// the rear-aisle line keeps BENCH_REAR_STANDOFF (0.6 m, at most a / 2) from the walked Row's rear
// faces and at least a − 0.6 from the Row across the aisle (a Block_Aisle is wider, 1.5 a), the
// end aisle at x = a / 2 lies between the side wall and the outer ends of the near side's Rows of
// every block, which keep at least a from the wall, and the outer aisles lie between the walls and
// the Rows of the first and last blocks. The rear-aisle line stays 0.6 m from the Rear_Panels at every aisle width,
// so the eye is at most hypot(0.6, 1.6) ≈ 1.71 m from a Rear_Panel centre, within the 3 m
// Interaction_Distance. A wider aisle makes the loop longer; `laps` keeps the walk at least
// 60 seconds long in any case.
//
// The loop repeats until the walk lasts at least 60 seconds (`laps`). A hall without Racks has a
// loop of zero length, and its walk is one stop at the Hall_Entrance for the whole minimum.
//
// The Guided_Walk (hall-polish Requirement 20, criteria 5 to 8; task 22.7) walks the same loop
// and shows a caption for each leg (`walkLegs`, `legCaption`): the kind of aisle, the Row by its
// Short_Row_Name with the Zone_Label of its Row beside it, and what the leg shows. The captions leave the bench's walk itself unchanged.
// The legs split where the walk crosses an edge of a Block_Aisle, and each caption starts with the
// block part of the Position_Readout (hall-polish task 45.2, design choice 34).
import type { DataHallId, EntityKey, PanelFace, RackId, RowId } from "@rackwalk/contract";
import {
  COOLING_UNIT_LENGTH,
  EYE_HEIGHT,
  type HallGeometry,
  type Pose,
  type RowPlacement,
} from "../geometry/place-hall.js";
import { headingOf, type Vec2, vec2, vec3 } from "../geometry/vec.js";
import { positionReadout } from "../overlays/position-readout-model.js";
import { shortRowName } from "../render-model/short-names.js";
import { rowNameWithZone } from "../render-model/zone-label.js";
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
    // The middle of the end aisle beyond the Row's Cooling_Unit, at least a / 2 ≥ 0.6 m from it
    // and from the wall, so the walk keeps the Camera_Body (hall-polish Requirement 45, criterion 1).
    const outerEnd = COOLING_UNIT_LENGTH + a / 2;
    const xOut =
      row.side === "near" ? row.footprint.minX - outerEnd : row.footprint.maxX + outerEnd;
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

// ---- Captions of the Guided_Walk (hall-polish Requirement 20, criterion 6; task 22.7) -----------

/**
 * One leg of the walk: a run of consecutive walk segments of one `WalkLeg`, or one stop. The
 * Guided_Walk shows and announces its caption while the camera walks it.
 */
export interface WalkLegCaption {
  leg: WalkLeg | "stop";
  /** Milliseconds from the start of the lap. */
  start: number;
  duration: number;
  /** The pose at the start of the leg, where the reduced-motion Guided_Walk puts the camera. */
  pose: Pose;
  /**
   * The Position_Readout's block part along the leg (`blockText`: `Zone <Zone_Label>`, a
   * Zone_Label that holds "zone", or `No Availability Zone`, or
   * `Block aisle between …`); "" where the hall has no Rows.
   */
  block: string;
  /** `${block}. ` and then the kind of aisle, the Row, and what the leg shows. */
  caption: string;
}

/**
 * The caption of a leg of the walk along the Row named `row` (its Short_Row_Name with the
 * Zone_Label beside it, as `walkLegs` passes it).
 */
export function legCaption(segment: BenchSegment, row: string | null): string {
  if (segment.kind === "stop") {
    if (segment.target === undefined || row === null) {
      return "Hall entrance: this hall has no racks to walk past yet.";
    }
    return `Stop in the ${segment.target.face} aisle of ${row}: the rack with the most components, facing its ${segment.target.face} panels.`;
  }
  const name = row ?? "the hall";
  switch (segment.leg) {
    case "cross-aisle":
      return `Cross aisle beside ${name}: the aisle between the ends of the rows, under the cross cable tray that carries cables between rows.`;
    case "front-aisle":
      return `Front aisle of ${name}: the front panels, with their status lights, power indicators, and VM markers.`;
    case "row-end":
      return `End of ${name}: round the end of the row from its front aisle to its rear aisle.`;
    case "rear-aisle":
      return `Rear aisle of ${name}: the rear panels, with their ports and the cables that rise to the trays overhead.`;
    case "outer-aisle":
      return `Outer aisle from ${name} back to the entrance: the rack beacons along the rows and the hall walls.`;
  }
}

/** One piece of a segment that lies within one block or one Block_Aisle, with its block part. */
interface LegPiece {
  segment: BenchSegment;
  start: number;
  duration: number;
  block: string;
}

/**
 * The pieces of `segment`, split where it crosses an edge of a Block_Aisle rectangle along the
 * hall (hall-polish design choice 34). Each piece takes the Position_Readout's block part at its
 * middle, which is the block part at every point of the piece but its ends: an end on a Block_Aisle
 * edge belongs to the Block_Aisle, and the piece that opens there lies on either side of it.
 */
function legPieces(geometry: HallGeometry, segment: BenchSegment): LegPiece[] {
  const blockPart = (p: Vec2): string => positionReadout(geometry, p, "").block ?? "";
  if (segment.kind === "stop") {
    return [
      { segment, start: segment.start, duration: segment.duration, block: blockPart(segment.at) },
    ];
  }
  const { from, to } = segment;
  const dz = to.z - from.z;
  const cuts = [0, 1];
  if (dz !== 0) {
    for (const aisle of geometry.blockAisles) {
      for (const z of [aisle.rect.minZ, aisle.rect.maxZ]) {
        const t = (z - from.z) / dz;
        if (t > 0 && t < 1) cuts.push(t);
      }
    }
  }
  cuts.sort((x, y) => x - y);
  const pieces: LegPiece[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const t0 = cuts[i] as number;
    const t1 = cuts[i + 1] as number;
    if (t1 <= t0) continue;
    const tm = (t0 + t1) / 2;
    pieces.push({
      segment,
      start: segment.start + t0 * segment.duration,
      duration: (t1 - t0) * segment.duration,
      block: blockPart(vec2(from.x + (to.x - from.x) * tm, from.z + dz * tm)),
    });
  }
  return pieces;
}

/**
 * The Short_Row_Name of `row` with the Zone_Label of its Row beside it, as the captions name the
 * Row (hall-polish Requirement 41, criterion 7).
 */
function captionRowName(row: RowId, dataHallId: DataHallId, geometry: HallGeometry): string {
  const name = shortRowName(row, dataHallId);
  const placed = geometry.rows.get(row);
  return placed === undefined ? name : rowNameWithZone(name, placed.zoneLabel);
}

/**
 * The legs of one lap with their captions, in order; the Row is named by its Short_Row_Name with
 * the Zone_Label of its Row beside it (`captionRowName`). A leg
 * is a run of walk pieces of one `WalkLeg` within one block or one Block_Aisle, or one stop, and
 * its caption starts with the block part of the Position_Readout (hall-polish design choice 34).
 */
export function walkLegs(walk: BenchmarkWalk, geometry: HallGeometry): WalkLegCaption[] {
  const row = walk.row === null ? null : captionRowName(walk.row, walk.dataHallId, geometry);
  const legs: WalkLegCaption[] = [];
  let previous: LegPiece | undefined;
  for (const segment of walk.segments) {
    for (const piece of legPieces(geometry, segment)) {
      const last = legs[legs.length - 1];
      const continues =
        last !== undefined &&
        previous?.segment.kind === "walk" &&
        piece.segment.kind === "walk" &&
        previous.segment.leg === piece.segment.leg &&
        previous.block === piece.block;
      if (continues) {
        last.duration = piece.start + piece.duration - last.start;
      } else {
        const text = legCaption(piece.segment, row);
        legs.push({
          leg: piece.segment.kind === "stop" ? "stop" : piece.segment.leg,
          start: piece.start,
          duration: piece.duration,
          pose: walkPoseAt(walk, piece.start),
          block: piece.block,
          caption: piece.block === "" ? text : `${piece.block}. ${text}`,
        });
      }
      previous = piece;
    }
  }
  return legs;
}

/** The index of the leg of `legs` at `lapTime`, clamped into the lap. */
export function legIndexAt(legs: readonly WalkLegCaption[], lapTime: number): number {
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i] as WalkLegCaption;
    if (lapTime < leg.start + leg.duration) return i;
  }
  return Math.max(0, legs.length - 1);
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
