// The pure instance data of the static hall: the floor and aisles, the Racks with their labels,
// the Row signs, the Rack_Beacons, and the Cable_Trays (hall-view tasks.md, task 15.2;
// Requirement 1, criteria 1, 2, 3, and 9; Requirement 3, criteria 2 to 5; Requirement 10,
// criterion 11). Pure: no `three`, no DOM. Everything is read from `placeHall` (design choice 11)
// and the Rack Health_States from `displayed-health.ts`; `renderer/static-hall.ts` uploads it.
//
// Drawing choices of this module:
// - Every opaque part is an axis-aligned box (`BoxInstance`): the floor, one strip per aisle
//   (deduplicated, because a shared aisle appears once for each of its two Rows), the Rack bodies,
//   a label strip on top of each Rack, the Row sign plates, and the Cable_Trays. The renderer
//   draws all of them as instances of one unit box, shaded per face by `BOX_FACE_SHADES`.
// - Each Rack carries a label strip from 2.0 m to 2.04 m, because its Rack_Slots fill the whole
//   2.0 m face. The strip holds the label "<Rack identifier> · <Rack_Kind>" on the front and on
//   the rear (Requirement 1, criterion 2). Seen from a Row-end viewpoint at the aisle centre, a
//   sight line to height h of a beacon crosses the footprint edge at 1.6 + t × (h − 1.6), where
//   t = (a / 2) / (a / 2 + 0.6) for the aisle width a (design choice 11). The 1.2 m minimum aisle
//   is the worst case, t = 0.5, where the strip covers at most the light band below 2.48 m; the
//   3.0 m default aisle gives t = 5 / 7, where the strip covers none of the band. So the upper
//   part of every band stays in view (Requirement 3, criterion 3).
// - A Row sign shows the Row identifier and the Availability_Zone, or `NO_AVAILABILITY_ZONE_TEXT`
//   for a Row that holds none (Requirement 1, criterion 3).
// - Labels shrink below their largest height so that they fit their plate; `TextMeasure` gives
//   the width of a text at a height, which the renderer takes from the glyph atlas.
// - A Cable_Tray is a ladder tray: two side rails and rungs every 0.3 m, so the Links that run
//   along the tray stay visible between the rungs (Requirement 10, criterion 11).
// - A Rack_Beacon is a mast with a light band in its Rack's Health_State colour and, in front of
//   the band and facing the camera, the icon shape of that Health_State from the shared table of
//   `health-icons.ts`, the same shapes as beside the Status_LEDs (Requirement 3, criteria 2 and
//   4). A Critical beacon blinks once per second unless reduced motion is requested
//   (`blinkLit`; Requirement 3, criterion 5).
import type { HealthState, RackId } from "@rackwalk/contract";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_TOP_HEIGHT,
  type HallGeometry,
  RACK_HEIGHT,
  RACK_WIDTH,
  type RackPlacement,
  type RowPlacement,
  type RowSign,
  type TraySegment,
} from "../geometry/place-hall.js";
import { add3, type PlaneRect, type Rect, scale3, type Vec3, vec3 } from "../geometry/vec.js";
import { type HealthSource, rackHealthState } from "../health/displayed-health.js";
import { HEALTH_COLOURS, SURFACES, TEXT_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear, type TextLabel } from "../renderer/glyph-layout.js";
import { HEALTH_ICON } from "./health-icons.js";

// ---- Dimensions and colours ---------------------------------------------------------------------

/** The floor slab below y = 0. */
export const FLOOR_THICKNESS = 0.02;
/** The aisle strips on the floor. */
export const AISLE_STRIP_HEIGHT = 0.002;
/** How far each aisle strip stays inside its aisle, so the floor shows as a line between aisles. */
export const AISLE_STRIP_INSET = 0.03;
/** The label strip on top of each Rack, from `RACK_HEIGHT` up. */
export const RACK_LABEL_STRIP_HEIGHT = 0.04;
export const RACK_LABEL_MAX_HEIGHT = 0.028;
/** The horizontal margin of a Rack label on each side of its strip. */
export const RACK_LABEL_MARGIN = 0.02;
/** How far labels stand off the face they are on, so they are drawn in front of it. */
export const LABEL_OFFSET = 0.002;
/** The thickness of a Row sign plate, between the Row's end face and the sign face. */
export const ROW_SIGN_PLATE_THICKNESS = 0.01;
export const ROW_SIGN_TITLE_MAX_HEIGHT = 0.085;
export const ROW_SIGN_ZONE_MAX_HEIGHT = 0.06;
/** The centres of the two sign lines above and below the sign centre. */
export const ROW_SIGN_TITLE_RISE = 0.065;
export const ROW_SIGN_ZONE_DROP = 0.075;
export const ROW_SIGN_MARGIN = 0.04;
/** The statement on the Row sign of a Row that holds no Availability_Zone (Requirement 1.3). */
export const NO_AVAILABILITY_ZONE_TEXT = "No Availability Zone";
export const TRAY_RAIL_WIDTH = 0.02;
export const TRAY_RUNG_PITCH = 0.3;
export const TRAY_RUNG_LENGTH = 0.03;
export const TRAY_RUNG_THICKNESS = 0.02;
/** The Health_State icon in front of each light band. */
export const BEACON_ICON_SIZE = 0.12;
export const BEACON_ICON_HEIGHT = (BEACON_BAND_BOTTOM_HEIGHT + BEACON_TOP_HEIGHT) / 2;
/** One blink per second: lit for the first half of each second. */
export const BLINK_PERIOD_MS = 1000;

export const STATIC_HALL_COLOURS = {
  floor: "#24292f",
  aisle: "#3a414a",
  rack: "#30363d",
  rackLabelStrip: "#1a1e23",
  rackLabel: TEXT_COLOURS.primary,
  signPlate: SURFACES.panel,
  signTitle: TEXT_COLOURS.primary,
  signZone: TEXT_COLOURS.muted,
  tray: "#7d8590",
  mast: "#5f6670",
  /** The icon shape on the light band: the dark text colour on a Health_State colour. */
  beaconIcon: TEXT_COLOURS.onHealth,
} as const;

/**
 * The shade of each face of a unit box, in the face order of three.js `BoxGeometry`: +x, -x, +y,
 * -y, +z, -z. The hall has no lights; the shades tell the faces of a box apart.
 */
export const BOX_FACE_SHADES: readonly number[] = [0.72, 0.72, 1, 0.45, 0.86, 0.86];

// ---- Types --------------------------------------------------------------------------------------

/** An axis-aligned box: its centre, its full size along each axis, and its `#rrggbb` colour. */
export interface BoxInstance {
  center: Vec3;
  size: Vec3;
  color: string;
}

/** One Rack_Beacon and the Health_State it shows. */
export interface BeaconInstance {
  rack: RackId;
  /** The base of the mast, on the centre of the Rack top. */
  base: Vec3;
  health: HealthState;
  color: string;
  icon: number;
  blinks: boolean;
}

/** The width in metres of `text` laid out at an em height of `height` metres. */
export type TextMeasure = (text: string, height: number) => number;

export interface StaticHallModel {
  boxes: BoxInstance[];
  labels: TextLabel[];
  beacons: BeaconInstance[];
  /** The index of each Rack's beacon in `beacons`. */
  beaconIndex: Map<RackId, number>;
}

// ---- Builders -----------------------------------------------------------------------------------

/** All instance data of the static hall of `geometry`. */
export function buildStaticHall(
  geometry: HallGeometry,
  health: HealthSource,
  measure: TextMeasure,
): StaticHallModel {
  const boxes: BoxInstance[] = [...floorBoxes(geometry)];
  const labels: TextLabel[] = [];
  for (const rack of geometry.racks.values()) {
    boxes.push(...rackBoxes(rack));
    labels.push(...rackLabels(rack, measure));
  }
  for (const row of geometry.rows.values()) {
    for (const sign of row.signs) {
      boxes.push(rowSignPlate(sign));
      labels.push(...rowSignLabels(row, sign, measure));
    }
  }
  for (const tray of geometry.cableTrays) boxes.push(...trayBoxes(tray));
  const beacons = beaconInstances(geometry, health);
  const beaconIndex = new Map(beacons.map((beacon, i) => [beacon.rack, i]));
  return { boxes, labels, beacons, beaconIndex };
}

/** The box with the corners `min` and `max`. */
export function boxBetween(min: Vec3, max: Vec3, color: string): BoxInstance {
  return {
    center: vec3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
    size: vec3(max.x - min.x, max.y - min.y, max.z - min.z),
    color,
  };
}

/** The floor slab and one strip per distinct aisle, the cross aisle included. */
export function floorBoxes(geometry: HallGeometry): BoxInstance[] {
  const { bounds } = geometry;
  const boxes = [
    boxBetween(
      vec3(bounds.minX, -FLOOR_THICKNESS, bounds.minZ),
      vec3(bounds.maxX, 0, bounds.maxZ),
      STATIC_HALL_COLOURS.floor,
    ),
  ];
  const seen = new Set<string>();
  for (const aisle of [...geometry.aisles.map((a) => a.rect), geometry.crossAisle]) {
    const key = rectKey(aisle);
    if (seen.has(key)) continue;
    seen.add(key);
    const i = AISLE_STRIP_INSET;
    if (aisle.maxX - aisle.minX <= 2 * i || aisle.maxZ - aisle.minZ <= 2 * i) continue;
    boxes.push(
      boxBetween(
        vec3(aisle.minX + i, 0, aisle.minZ + i),
        vec3(aisle.maxX - i, AISLE_STRIP_HEIGHT, aisle.maxZ - i),
        STATIC_HALL_COLOURS.aisle,
      ),
    );
  }
  return boxes;
}

/** The opaque Rack body and the label strip on its top. */
export function rackBoxes(rack: RackPlacement): BoxInstance[] {
  const { min, max } = rack.box;
  return [
    boxBetween(min, max, STATIC_HALL_COLOURS.rack),
    boxBetween(
      vec3(min.x, max.y, min.z),
      vec3(max.x, max.y + RACK_LABEL_STRIP_HEIGHT, max.z),
      STATIC_HALL_COLOURS.rackLabelStrip,
    ),
  ];
}

/** The text of a Rack's labels: its identifier and its Rack_Kind (Requirement 1, criterion 2). */
export function rackLabelText(rack: Pick<RackPlacement, "id" | "rackKind">): string {
  return `${rack.id} · ${rack.rackKind}`;
}

/** The labels on the front and the rear of the Rack's label strip, in that order. */
export function rackLabels(rack: RackPlacement, measure: TextMeasure): TextLabel[] {
  const text = rackLabelText(rack);
  const height = fitTextHeight(
    measure,
    text,
    RACK_LABEL_MAX_HEIGHT,
    RACK_WIDTH - 2 * RACK_LABEL_MARGIN,
  );
  const y = RACK_HEIGHT + RACK_LABEL_STRIP_HEIGHT / 2;
  return [rack.frontFace, rack.rearFace].map((face) => ({
    text,
    frame: labelFrame({ ...face, center: { ...face.center, y } }),
    height,
    color: STATIC_HALL_COLOURS.rackLabel,
  }));
}

/** The text of the second line of a Row sign (Requirement 1, criterion 3). */
export function rowZoneText(row: Pick<RowPlacement, "availabilityZone">): string {
  return row.availabilityZone ?? NO_AVAILABILITY_ZONE_TEXT;
}

/** The plate of a Row sign, between the Row's end face and the sign face. */
export function rowSignPlate(sign: RowSign): BoxInstance {
  const { face } = sign;
  const t = ROW_SIGN_PLATE_THICKNESS;
  const size = add3(
    add3(scale3(abs3(face.normal), t), scale3(abs3(face.right), face.width)),
    scale3(abs3(face.up), face.height),
  );
  return {
    center: add3(face.center, scale3(face.normal, -t / 2)),
    size,
    color: STATIC_HALL_COLOURS.signPlate,
  };
}

/** The two lines of a Row sign: the Row identifier, then the Availability_Zone statement. */
export function rowSignLabels(row: RowPlacement, sign: RowSign, measure: TextMeasure): TextLabel[] {
  const { face } = sign;
  const width = face.width - 2 * ROW_SIGN_MARGIN;
  const line = (text: string, rise: number, maxHeight: number, color: string): TextLabel => ({
    text,
    frame: labelFrame({ ...face, center: add3(face.center, scale3(face.up, rise)) }),
    height: fitTextHeight(measure, text, maxHeight, width),
    color,
  });
  return [
    line(row.id, ROW_SIGN_TITLE_RISE, ROW_SIGN_TITLE_MAX_HEIGHT, STATIC_HALL_COLOURS.signTitle),
    line(
      rowZoneText(row),
      -ROW_SIGN_ZONE_DROP,
      ROW_SIGN_ZONE_MAX_HEIGHT,
      STATIC_HALL_COLOURS.signZone,
    ),
  ];
}

/**
 * The boxes of a ladder Cable_Tray: two side rails along the tray's longer floor axis, the full
 * tray thickness, and rungs across the bottom at most `TRAY_RUNG_PITCH` apart, one at each end.
 */
export function trayBoxes(tray: TraySegment): BoxInstance[] {
  const { min, max } = tray.box;
  const alongX = max.x - min.x >= max.z - min.z;
  const [a0, a1] = alongX ? [min.x, max.x] : [min.z, max.z];
  const [c0, c1] = alongX ? [min.z, max.z] : [min.x, max.x];
  const box = (
    along0: number,
    along1: number,
    across0: number,
    across1: number,
    y0: number,
    y1: number,
  ): BoxInstance =>
    alongX
      ? boxBetween(vec3(along0, y0, across0), vec3(along1, y1, across1), STATIC_HALL_COLOURS.tray)
      : boxBetween(vec3(across0, y0, along0), vec3(across1, y1, along1), STATIC_HALL_COLOURS.tray);
  const r = TRAY_RAIL_WIDTH;
  const boxes = [box(a0, a1, c0, c0 + r, min.y, max.y), box(a0, a1, c1 - r, c1, min.y, max.y)];
  const length = a1 - a0;
  const rung = Math.min(TRAY_RUNG_LENGTH, length);
  const gaps = Math.max(1, Math.ceil((length - rung) / TRAY_RUNG_PITCH));
  for (let k = 0; k <= gaps; k += 1) {
    const start = a0 + ((length - rung) * k) / gaps;
    boxes.push(box(start, start + rung, c0 + r, c1 - r, min.y, min.y + TRAY_RUNG_THICKNESS));
  }
  return boxes;
}

/** One beacon per Rack, in the order of `geometry.racks`, with the Rack's Health_State. */
export function beaconInstances(geometry: HallGeometry, health: HealthSource): BeaconInstance[] {
  return [...geometry.racks.values()].map((rack) =>
    beaconFor(rack.id, rack.beacon, rackHealthState(health, rack.id)),
  );
}

/** The beacon of a Rack that shows `state`. */
export function beaconFor(rack: RackId, base: Vec3, state: HealthState): BeaconInstance {
  return {
    rack,
    base,
    health: state,
    color: HEALTH_COLOURS[state],
    icon: HEALTH_ICON[state],
    blinks: state === "Critical",
  };
}

/**
 * Sets the beacons of the named Racks to their current Health_State and returns the indices in
 * `model.beacons` that changed, in ascending order. A Rack without a beacon in the model is skipped;
 * a new Rack needs `buildStaticHall`.
 */
export function updateBeaconHealth(
  model: Pick<StaticHallModel, "beacons" | "beaconIndex">,
  health: HealthSource,
  racks: Iterable<RackId>,
): number[] {
  const changed = new Set<number>();
  for (const rack of racks) {
    const i = model.beaconIndex.get(rack);
    const beacon = i === undefined ? undefined : model.beacons[i];
    if (i === undefined || beacon === undefined) continue;
    const state = rackHealthState(health, rack);
    if (state === beacon.health) continue;
    model.beacons[i] = beaconFor(rack, beacon.base, state);
    changed.add(i);
  }
  return [...changed].sort((x, y) => x - y);
}

/**
 * Whether the Critical indicators are lit at clock time `time` (milliseconds): lit for the first
 * half of every second, and always while reduced motion is requested (Requirement 3, criterion 5).
 */
export function blinkLit(time: number, reducedMotion: boolean): boolean {
  if (reducedMotion) return true;
  const phase = ((time % BLINK_PERIOD_MS) + BLINK_PERIOD_MS) % BLINK_PERIOD_MS;
  return phase < BLINK_PERIOD_MS / 2;
}

/**
 * The largest em height up to `maxHeight` at which `text` is at most `maxWidth` wide. The width of
 * a line is proportional to its height.
 */
export function fitTextHeight(
  measure: TextMeasure,
  text: string,
  maxHeight: number,
  maxWidth: number,
): number {
  const width = measure(text, maxHeight);
  return width <= maxWidth || width <= 0 ? maxHeight : (maxHeight * maxWidth) / width;
}

// ---- Instance arrays ----------------------------------------------------------------------------

/** 16 floats per box, column-major: the unit box scaled to the box's size and moved to its centre. */
export function boxMatrices(boxes: readonly BoxInstance[]): Float32Array {
  const out = new Float32Array(boxes.length * 16);
  boxes.forEach(({ center, size }, i) => {
    // biome-ignore format: column-major
    out.set([
      size.x, 0, 0, 0,
      0, size.y, 0, 0,
      0, 0, size.z, 0,
      center.x, center.y, center.z, 1,
    ], i * 16);
  });
  return out;
}

/** 3 floats per colour: the linear RGB of each `#rrggbb` sRGB colour. */
export function linearColours(colours: readonly string[]): Float32Array {
  const out = new Float32Array(colours.length * 3);
  colours.forEach((hex, i) => {
    out.set(srgbHexToLinear(hex), i * 3);
  });
  return out;
}

/** The per-instance arrays that the beacon mast, light band, and icon shaders share. */
export interface BeaconArrays {
  count: number;
  /** 3 floats per beacon: the mast base. */
  bases: Float32Array;
  /** 3 floats per beacon: the linear RGB of the Health_State colour. */
  colors: Float32Array;
  /** 1 float per beacon: 1 when the beacon blinks. */
  blinks: Float32Array;
  /** 1 float per beacon: the `HEALTH_ICON` index (`health-icons.ts`). */
  icons: Float32Array;
}

export function beaconArrays(beacons: readonly BeaconInstance[]): BeaconArrays {
  const arrays: BeaconArrays = {
    count: beacons.length,
    bases: new Float32Array(beacons.length * 3),
    colors: new Float32Array(beacons.length * 3),
    blinks: new Float32Array(beacons.length),
    icons: new Float32Array(beacons.length),
  };
  beacons.forEach((beacon, i) => {
    writeBeacon(arrays, i, beacon);
  });
  return arrays;
}

/** Writes one beacon into the arrays at index `i`. */
export function writeBeacon(arrays: BeaconArrays, i: number, beacon: BeaconInstance): void {
  arrays.bases.set([beacon.base.x, beacon.base.y, beacon.base.z], i * 3);
  arrays.colors.set(srgbHexToLinear(beacon.color), i * 3);
  arrays.blinks[i] = beacon.blinks ? 1 : 0;
  arrays.icons[i] = beacon.icon;
}

// ---- Helpers ------------------------------------------------------------------------------------

/** The frame of a label on `face`, standing `LABEL_OFFSET` in front of it. */
function labelFrame(face: PlaneRect): TextLabel["frame"] {
  return {
    center: add3(face.center, scale3(face.normal, LABEL_OFFSET)),
    right: face.right,
    up: face.up,
    normal: face.normal,
  };
}

function abs3(v: Vec3): Vec3 {
  return vec3(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z));
}

/** A key that equal rectangles share, rounded so that float noise does not split them. */
function rectKey(r: Rect): string {
  return [r.minX, r.minZ, r.maxX, r.maxZ].map((n) => n.toFixed(6)).join(",");
}
