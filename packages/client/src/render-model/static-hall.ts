// The pure instance data of the static hall: the floor and aisles, the Racks with their labels,
// the Row signs, the Rack_Beacons, and the Cable_Trays (hall-view tasks.md, task 15.2;
// Requirement 1, criteria 1, 2, 3, and 9; Requirement 3, criteria 2 to 5; Requirement 10,
// criterion 11). Pure: no `three`, no DOM. Everything is read from `placeHall` (design choice 11)
// and the Rack Health_States from `displayed-health.ts`; `renderer/static-hall.ts` uploads it.
//
// Drawing choices of this module:
// - Every opaque part is an axis-aligned box (`BoxInstance`): the floor, one strip per aisle
//   (deduplicated, because a shared aisle appears once for each of its two Rows), the parts of
//   each Rack_Frame, the Blanking_Panels, the Row sign plates, and the Cable_Trays. The renderer
//   draws all of them as instances of one unit box, shaded per face by `BASE_FACE_SHADES` of
//   `shading.ts`.
// - Each Rack is a Rack_Frame of two side panels, four posts, a top cap, and a plinth from
//   `RackPlacement.frame`, in the frame tint of its Rack_Look (`resolveRackLook`; hall-polish
//   Requirement 2, criteria 1, 9, 10). Each empty Rack_Slot (`blankingSlots`) holds a
//   Blanking_Panel on the front and on the rear, flush with the outer plane of the posts and
//   spanning the 0.484 m between them (criterion 7); a Blanking_Panel is a plain dark box with no
//   Status_LED, label, face marker, or shape feature (criterion 8). Behind them, each Rack holds its
//   Rack_Core (`rackCoreBox`, from `RackPlacement.core`), a dark box among the Rack boxes, so the
//   slot gaps show it and nothing behind the Rack (hall-polish Requirement 38, criteria 1 and 3).
// - The top cap, from 1.88 m to 2.0 m, carries on its front and rear faces the Rack_Look band
//   (`RackBandInstance`: the outline and pattern of the Rack_Kind's Overview_Map cell, pattern
//   features at least `RACK_BAND_MIN_FEATURE_LENGTH` long) along its upper edge, and below the
//   band the Rack label (Requirement 1, criterion 2; see below). The label strip
//   that stood on the Rack top from 2.0 m to 2.04 m is gone: nothing of a Rack but the
//   Rack_Beacon rises above 2.0 m (hall-polish Requirement 2, criterion 13; decisions item 16).
//   Seen from a Row-end viewpoint at the aisle centre, a sight line to height h of a beacon
//   crosses the footprint edge at 1.6 + t × (h − 1.6), where t = (a / 2) / (a / 2 + 0.5) for the
//   aisle width a and the 1.0 m Rack depth (design choices 11 and 39). For the bottom of the light
//   band at 2.45 m, the 1.2 m minimum aisle (t = 6 / 11) gives about 2.06 m and the 2.0 m default
//   aisle (t = 2 / 3) about 2.17 m; a viewpoint on a Block_Aisle (1.5 a wide, t = 0.75 a /
//   (0.75 a + 0.5)) gives about 2.15 m at the narrowest and 2.24 m at the default. Every crossing
//   lies above the 2.0 m Rack top, so the whole band stays in view (Requirement 3, criterion 3). With the strip, the 1.2 m aisle hid the band below 2.48 m. Decorations above
//   the Rows stay at or above 2.7 m, above every sight line from 1.6 m to a band (at most 2.6 m);
//   the rises of Links from the top caps into the Cable_Trays stand between 2.0 m and 2.8 m and
//   count among the parts that may block a sight line (hall-polish design, Property 5).
// - The Rack label is two lines in the top cap below the band (hall-polish Requirement 9,
//   criterion 2; decisions items 1 and 16): the Short_Rack_Name in Bold at 56 mm, and below it the
//   Rack_Kind's name at 32 mm, 88 mm of em height in the 92 mm between the cap bottom and the band.
//   While the Availability_Zone Color_By_Mode is active, the second line is the Zone_Label of the
//   Rack's Row, or states `NO_AVAILABILITY_ZONE_TEXT` (hall-polish Requirement 4, criterion 10;
//   Requirement 41, criteria 7 and 8): the cap has no room for a third line, and the Rack_Kind stays shown by the frame
//   tint and the Rack_Look band.
// - A Row sign shows the Zone_Label in Bold at 150 mm, or broken over two lines of 90 to 120 mm by
//   `breakZoneLabel` where it is wider than the plate less 20 mm at each side, and below it the
//   Short_Row_Name at 80 mm; a Row that holds no Availability_Zone shows `NO_AVAILABILITY_ZONE_TEXT`
//   in place of the Zone_Label (Requirement 1, criterion 3; hall-polish Requirement 9, criterion 4;
//   Requirement 41, criteria 2, 3, and 8; design choice 45; decisions items 2, 68, and 105).
// - The Rack_Slot numbers stand on the front and rear posts at the viewer's left of each face, at
//   `slotNumberEmMetres` of the slot height (hall-polish Requirement 2, criterion 12). They are kept
//   apart from `labels`, so the renderer draws them in their own text meshes (task 13.1).
// - A label wider than its plate at its em height shrinks to fit; the Bold lines are measured with
//   the IBM Plex Sans Bold metrics of `font-metrics.ts`, the Medium lines with `TextMeasure`, which
//   the renderer takes from the glyph atlas. A Short_Rack_Name that the Layout_Mapper gives fits at
//   56 mm (Property 17), so only a foreign identifier shrinks.
// - A Cable_Tray is a ladder tray: two side rails and rungs every 0.3 m, so the Links that run
//   along the tray stay visible between the rungs (Requirement 10, criterion 11).
// - A Rack_Beacon is a mast with a light band in its Rack's Health_State colour and, in front of
//   the band and facing the camera, the icon shape of that Health_State from the shared table of
//   `health-icons.ts`, the same shapes as beside the Status_LEDs (Requirement 3, criteria 2 and
//   4). A Critical beacon blinks once per second unless reduced motion is requested
//   (`blinkLit`; Requirement 3, criterion 5).
import type {
  DataHallId,
  ExtensionDeclarationPublic,
  HealthState,
  KindName,
  PanelFace,
  RackId,
  RackKindPublic,
} from "@rackwalk/contract";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_TOP_HEIGHT,
  BETWEEN_POSTS_WIDTH,
  type HallGeometry,
  RACK_DEPTH,
  RACK_FRAME,
  RACK_HEIGHT,
  RACK_WIDTH,
  type RackPlacement,
  type RowPlacement,
  type RowSign,
  type TraySegment,
} from "../geometry/place-hall.js";
import { add3, type PlaneRect, type Rect, scale3, type Vec3, vec3 } from "../geometry/vec.js";
import { type HealthSource, rackHealthState } from "../health/displayed-health.js";
import {
  HALL_COLOURS,
  HALL_TEXT_COLOURS,
  HEALTH_COLOURS,
  SURFACES,
  TEXT_COLOURS,
} from "../overlays/palette.js";
import { srgbHexToLinear, type TextLabel } from "../renderer/glyph-layout.js";
import {
  type AppearanceRegistry,
  type OverviewOutline,
  type OverviewPattern,
  PLAIN_RACK_LOOK,
  type RackLook,
  resolveRackLook,
} from "./appearances.js";
import { rackTopColours } from "./block-marks.js";
import { blockTints } from "./block-tint.js";
import { plexBoldWidthEm } from "./font-metrics.js";
import { HEALTH_ICON } from "./health-icons.js";
import { shortRackName, shortRowName } from "./short-names.js";
import { slotNumberEmMetres } from "./text-size.js";
import { breakZoneLabel, ROW_SIGN_ZONE_LABEL_EM_HEIGHT } from "./zone-label.js";

// ---- Dimensions and colours ---------------------------------------------------------------------

/** The floor slab below y = 0. */
export const FLOOR_THICKNESS = 0.02;
/** The aisle strips on the floor. */
export const AISLE_STRIP_HEIGHT = 0.002;
/** How far each aisle strip stays inside its aisle, so the floor shows as a line between aisles. */
export const AISLE_STRIP_INSET = 0.03;
/** The horizontal margin of a Rack label on each side of the top cap: 0.56 m of label width. */
export const RACK_LABEL_MARGIN: number = RACK_FRAME.topCapLabelMargin;
/** The top-cap label width: 0.560 m (hall-polish design choice 11). */
export const RACK_LABEL_WIDTH: number = RACK_WIDTH - 2 * RACK_LABEL_MARGIN;
/** The em height of the Short_Rack_Name, in Bold (hall-polish Requirement 9, criterion 2). */
export const RACK_NAME_EM_HEIGHT = 0.056;
/** The em height of the second line: the Rack_Kind's name, or the zone in the zone mode. */
export const RACK_KIND_EM_HEIGHT = 0.032;
/** The thickness of a Blanking_Panel, from the outer plane of the posts inward. */
export const BLANKING_PANEL_THICKNESS = 0.002;
/** The height of the Rack_Look band on each top-cap face. */
export const RACK_BAND_HEIGHT = 0.024;
/** The space between the top of the band and the top of the cap. */
export const RACK_BAND_TOP_MARGIN = 0.004;
/** The bottom of the band: the Rack label fills the top cap below it. */
export const RACK_BAND_BOTTOM: number = RACK_HEIGHT - RACK_BAND_TOP_MARGIN - RACK_BAND_HEIGHT;
/** The shortest pattern feature of a band, along the band (hall-polish Requirement 2, criterion 9). */
export const RACK_BAND_MIN_FEATURE_LENGTH = 0.05;
/**
 * The length along the band of each pattern feature, such as a hatch stroke, a dot, or a dash of
 * the outline, and of each gap between two features: the minimum of criterion 9.
 */
export const RACK_BAND_FEATURE_LENGTH = RACK_BAND_MIN_FEATURE_LENGTH;
/** How far the band stands off the top-cap face; less than `LABEL_OFFSET`, so the label is in front. */
export const RACK_BAND_OFFSET = 0.001;
/** How far labels stand off the face they are on, so they are drawn in front of it. */
export const LABEL_OFFSET = 0.002;
/** The thickness of a Row sign plate, between the Row's end face and the sign face. */
export const ROW_SIGN_PLATE_THICKNESS = 0.01;
/**
 * The em height of the large line, the Zone_Label in Bold, where it fits on one line (hall-polish
 * Requirement 9, criterion 4; Requirement 41, criterion 2).
 */
export const ROW_SIGN_TITLE_EM_HEIGHT = ROW_SIGN_ZONE_LABEL_EM_HEIGHT;
/** The em height of the small line, the Short_Row_Name (hall-polish Requirement 9, criterion 4). */
export const ROW_SIGN_ROW_NAME_EM_HEIGHT = 0.08;
/** The margin of the sign text at the top and bottom edges of the plate. */
export const ROW_SIGN_MARGIN = 0.04;
/** The margin of the sign text at each side of the plate (hall-polish Requirement 41, criterion 2). */
export const ROW_SIGN_SIDE_MARGIN = 0.02;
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
  /** The Blanking_Panel over each empty Rack_Slot (hall-polish Requirement 2, criterion 8). */
  blankingPanel: HALL_COLOURS.blankingPanel,
  /** The Rack_Core inside each Rack_Frame, darker than every face (hall-polish Requirement 38). */
  rackCore: HALL_COLOURS.rackCore,
  /** The strokes and features of the Rack_Look band on the top cap. */
  rackBand: TEXT_COLOURS.muted,
  rackLabel: HALL_TEXT_COLOURS.rackLabel,
  signPlate: SURFACES.panel,
  signTitle: HALL_TEXT_COLOURS.rowSign,
  signZone: HALL_TEXT_COLOURS.rowSignDetail,
  /** The Rack_Slot numbers on the posts (hall-polish Requirement 2, criterion 12). */
  slotNumber: HALL_TEXT_COLOURS.slotNumber,
  /** The Cable_Trays and the Rack_Beacon masts recede in one dark colour (hall-polish Req 7.1, 7.2). */
  tray: HALL_COLOURS.cableTray,
  mast: HALL_COLOURS.cableTray,
  /** The rear fittings: plain bars, no light in a Health_State colour (hall-polish Req 7.5, 7.6). */
  powerStrip: HALL_COLOURS.powerStrip,
  cableManager: HALL_COLOURS.cableManager,
  /** The icon shape on the light band: the dark text colour on a Health_State colour. */
  beaconIcon: TEXT_COLOURS.onHealth,
} as const;

// ---- Types --------------------------------------------------------------------------------------

/** An axis-aligned box: its centre, its full size along each axis, and its `#rrggbb` colour. */
export interface BoxInstance {
  center: Vec3;
  size: Vec3;
  color: string;
  /**
   * The colour of the +y face while the Overhead_View is active (hall-polish task 42.2): the
   * `rackTop` tone of the Rack's block for a Rack_Frame box whose top face lies at `RACK_HEIGHT`,
   * else absent and the box keeps `color`.
   */
  topColour?: string;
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

/**
 * The Rack_Look band on one top-cap face of one Rack: a strip across the label width of the cap
 * whose edges are drawn in `outline` and whose inside holds `pattern`, the look of the Rack_Kind's
 * Overview_Map cell (hall-polish Requirement 2, criteria 9 and 10). The renderer draws the
 * outline dashes or dots and the pattern features `featureLength` long along the band.
 */
export interface RackBandInstance {
  rack: RackId;
  face: PanelFace;
  /** On the top-cap face, `RACK_BAND_OFFSET` in front of it, from `RACK_BAND_BOTTOM` up. */
  frame: PlaneRect;
  outline: OverviewOutline;
  pattern: OverviewPattern;
  /** The length along the band of each pattern feature and each gap: at least 50 mm. */
  featureLength: number;
  /** The colour of the strokes and features; the band between them shows the frame tint. */
  color: string;
}

/** The Rack_Look of each Rack_Kind, by name. */
export type RackLookOf = (rackKind: KindName) => RackLook;

/** Every Rack_Kind in the plain Rack_Look. */
export const plainRackLookOf: RackLookOf = (kindName) => ({
  kindName,
  source: "plain",
  ...PLAIN_RACK_LOOK,
});

/**
 * The Rack_Look of each Rack_Kind that `declarations` declare, from `registry`; a Rack_Kind that
 * no declaration names has no Overview_Map appearance identifier and takes the plain Rack_Look.
 */
export function rackLookResolver(
  registry: AppearanceRegistry,
  declarations: readonly ExtensionDeclarationPublic[],
): RackLookOf {
  const kinds = new Map<KindName, RackKindPublic>();
  for (const declaration of declarations) {
    for (const kind of declaration.rackKinds) if (!kinds.has(kind.name)) kinds.set(kind.name, kind);
  }
  const looks = new Map<KindName, RackLook>();
  return (kindName) => {
    let look = looks.get(kindName);
    if (look === undefined) {
      const kind = kinds.get(kindName);
      look = kind === undefined ? plainRackLookOf(kindName) : resolveRackLook(registry, kind);
      looks.set(kindName, look);
    }
    return look;
  };
}

/** The drawing options of the static hall that the User's settings change. */
export interface StaticHallOptions {
  /**
   * Whether the Availability_Zone Color_By_Mode is active: each top cap then names the
   * Availability_Zone of its Row (hall-polish Requirement 4, criterion 10).
   */
  availabilityZoneMode?: boolean;
}

export interface StaticHallModel {
  boxes: BoxInstance[];
  /** The Rack labels (four per Rack: front name, front second line, rear name, rear second line) and the Row sign lines. */
  labels: TextLabel[];
  /**
   * The Rack_Slot numbers of every Rack (`slotNumberLabels`), in the order of `geometry.racks`:
   * kept apart from `labels` so that the Reduced_Detail_Mode can leave them out (hall-polish
   * design choice 27).
   */
  slotNumbers: TextLabel[];
  /** Two per Rack, front then rear, in the order of `geometry.racks`. */
  bands: RackBandInstance[];
  /**
   * The power strips and cable managers of every Rack (`rearFittingBoxes`), in the order of
   * `geometry.racks`: kept apart from `boxes` so that the Reduced_Detail_Mode can leave them out
   * (hall-polish Requirement 7, criterion 7).
   */
  rearFittings: BoxInstance[];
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
  rackLookOf: RackLookOf = plainRackLookOf,
  options: StaticHallOptions = {},
): StaticHallModel {
  // The floor is the Decoration's tiled floor (`renderer/decoration-layer.ts`, hall-polish task
  // 13.2), so the static hall draws no floor slab and no aisle strips (`floorBoxes`).
  const boxes: BoxInstance[] = [];
  const labels: TextLabel[] = [];
  const slotNumbers: TextLabel[] = [];
  const bands: RackBandInstance[] = [];
  const rearFittings: BoxInstance[] = [];
  // The Overhead_View tints the Rack tops in their block's `rackTop` tone (hall-polish task 42.2).
  const topColours = rackTopColours(geometry, blockTints(geometry));
  for (const rack of geometry.racks.values()) {
    const look = rackLookOf(rack.rackKind);
    boxes.push(...rackBoxes(rack, look, topColours.get(rack.id)), rackCoreBox(rack));
    rearFittings.push(...rearFittingBoxes(rack));
    bands.push(...rackBands(rack, look));
    const zone =
      options.availabilityZoneMode === true
        ? {
            zoneLabel: geometry.rows.get(rack.row)?.zoneLabel ?? NO_AVAILABILITY_ZONE_TEXT,
          }
        : undefined;
    labels.push(...rackLabels(rack, geometry.dataHallId, measure, zone));
    slotNumbers.push(...slotNumberLabels(rack));
  }
  for (const row of geometry.rows.values()) {
    for (const sign of row.signs) {
      boxes.push(rowSignPlate(sign));
      labels.push(...rowSignLabels(row, sign, geometry.dataHallId, measure));
    }
  }
  for (const tray of geometry.cableTrays) boxes.push(...trayBoxes(tray));
  const beacons = beaconInstances(geometry, health);
  const beaconIndex = new Map(beacons.map((beacon, i) => [beacon.rack, i]));
  return { boxes, labels, slotNumbers, bands, rearFittings, beacons, beaconIndex };
}

/** The box with the corners `min` and `max`. */
export function boxBetween(min: Vec3, max: Vec3, color: string): BoxInstance {
  return {
    center: vec3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
    size: vec3(max.x - min.x, max.y - min.y, max.z - min.z),
    color,
  };
}

/**
 * The floor slab and one strip per distinct aisle: the Row aisles, the cross aisle, and the near
 * and far parts of each Block_Aisle (Requirement 11, criterion 8). The crossing part of a
 * Block_Aisle lies inside the cross aisle, so the cross aisle's strip covers it. No longer part of
 * `buildStaticHall`: the decoration layer draws the floor since hall-polish task 13.2.
 */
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
  const strips = [
    ...geometry.aisles.map((a) => a.rect),
    geometry.crossAisle,
    ...geometry.blockAisles.flatMap((a) => [a.near, a.far]),
  ];
  for (const aisle of strips) {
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

/**
 * The Rack_Frame of `rack` in the frame tint of `look`: the two side panels, the four posts
 * (front left, front right, rear left, rear right), the top cap, and the plinth, in that order;
 * then the Blanking_Panels of `blankingSlots`, front and rear for each slot, in ascending slot
 * order (hall-polish Requirement 2, criteria 1, 7, 9, 10). Each frame box carries `topColour`:
 * `rackTop` for a box whose top face lies at `RACK_HEIGHT` (the top cap; the side panels end
 * under it at `slotsTop`),
 * its own frame tint for every other box (hall-polish task 42.2); `rackTop` absent: the frame tint.
 */
export function rackBoxes(
  rack: RackPlacement,
  look: Pick<RackLook, "frameTint"> = PLAIN_RACK_LOOK,
  rackTop?: string,
): BoxInstance[] {
  const { sidePanels, posts, topCap, plinth } = rack.frame;
  const tint = look.frameTint;
  const frame = [
    ...sidePanels,
    posts.frontLeft,
    posts.frontRight,
    posts.rearLeft,
    posts.rearRight,
    topCap,
    plinth,
  ].map((box) => ({
    ...boxBetween(box.min, box.max, tint),
    topColour: rackTop !== undefined && Math.abs(box.max.y - RACK_HEIGHT) < 1e-6 ? rackTop : tint,
  }));
  return [...frame, ...blankingPanels(rack)];
}

/**
 * The Rack_Core of `rack` from `RackPlacement.core`: one plain box in `rackCore`, between the
 * posts, from the plinth top to the top-cap bottom, and between the front and rear planes of the
 * Equipment boxes, so the gaps around the units show it and nothing behind the Rack. It is one
 * more instance of the Rack box mesh, so it adds no draw call (hall-polish Requirement 38,
 * criteria 1 and 3; design choice 41). Its top lies under the top cap, so it keeps its colour in
 * the Overhead_View.
 */
export function rackCoreBox(rack: RackPlacement): BoxInstance {
  return boxBetween(rack.core.min, rack.core.max, STATIC_HALL_COLOURS.rackCore);
}

/**
 * The rear fittings of `rack` from `RackPlacement.rearFittings`: the two power strips, then the two
 * cable managers, left then right as seen from the rear. Each is a plain box in its dark colour,
 * with no light in a Health_State colour, standing in the channel between a rear post and its
 * side panel, outside the width of the Equipment boxes (hall-polish Requirement 7, criteria 5
 * and 6).
 */
export function rearFittingBoxes(rack: RackPlacement): BoxInstance[] {
  const { powerStrips, cableManagers } = rack.rearFittings;
  return [
    ...powerStrips.map((b) => boxBetween(b.min, b.max, STATIC_HALL_COLOURS.powerStrip)),
    ...cableManagers.map((b) => boxBetween(b.min, b.max, STATIC_HALL_COLOURS.cableManager)),
  ];
}

/**
 * The Blanking_Panels of `rack`: for each Rack_Slot of `blankingSlots`, ascending, one on the front
 * and one on the rear. Each fills the whole Rack_Slot in height, spans the `BETWEEN_POSTS_WIDTH`
 * between the posts' inner edges, and lies with its outer face on the outer plane of the posts,
 * `BLANKING_PANEL_THICKNESS` deep (hall-polish Requirement 2, criteria 7 and 8).
 */
export function blankingPanels(rack: RackPlacement): BoxInstance[] {
  const cx = (rack.footprint.minX + rack.footprint.maxX) / 2;
  const cz = (rack.footprint.minZ + rack.footprint.maxZ) / 2;
  const halfW = BETWEEN_POSTS_WIDTH / 2;
  const out: BoxInstance[] = [];
  for (const slot of rack.blankingSlots) {
    const y0 = RACK_FRAME.slotsBottom + (slot - 1) * rack.slotHeight;
    const y1 = y0 + rack.slotHeight;
    for (const side of [1, -1] as const) {
      // `side` 1 is the front: the outer plane lies at z = cz + facing × depth / 2.
      const outer = cz + (side * rack.facing * RACK_DEPTH) / 2;
      const inner = outer - side * rack.facing * BLANKING_PANEL_THICKNESS;
      out.push(
        boxBetween(
          vec3(cx - halfW, y0, Math.min(outer, inner)),
          vec3(cx + halfW, y1, Math.max(outer, inner)),
          STATIC_HALL_COLOURS.blankingPanel,
        ),
      );
    }
  }
  return out;
}

/**
 * The Rack_Look bands of `rack`, front then rear: across the top cap's label width, from
 * `RACK_BAND_BOTTOM` up by `RACK_BAND_HEIGHT`, in the outline and pattern of `look.band`
 * (hall-polish Requirement 2, criteria 9 and 10).
 */
export function rackBands(rack: RackPlacement, look: Pick<RackLook, "band">): RackBandInstance[] {
  const y = RACK_BAND_BOTTOM + RACK_BAND_HEIGHT / 2;
  return (["front", "rear"] as const).map((face) => {
    const plane = face === "front" ? rack.frontFace : rack.rearFace;
    return {
      rack: rack.id,
      face,
      frame: {
        ...plane,
        center: add3({ ...plane.center, y }, scale3(plane.normal, RACK_BAND_OFFSET)),
        width: RACK_WIDTH - 2 * RACK_LABEL_MARGIN,
        height: RACK_BAND_HEIGHT,
      },
      outline: look.band.outline,
      pattern: look.band.pattern,
      featureLength: RACK_BAND_FEATURE_LENGTH,
      color: STATIC_HALL_COLOURS.rackBand,
    };
  });
}

/** The width of `text` in IBM Plex Sans Bold at an em height of `height` metres. */
export const plexBoldMeasure: TextMeasure = (text, height) => plexBoldWidthEm(text) * height;

/**
 * The two lines of a Rack label (Requirement 1, criterion 2; hall-polish Requirement 9,
 * criterion 2): the Short_Rack_Name, then the Rack_Kind's name, or, with `zone` (the
 * Availability_Zone mode), the Zone_Label of the Rack's Row (hall-polish Requirement 4,
 * criterion 10; Requirement 41, criterion 7).
 */
export function rackLabelLines(
  rack: Pick<RackPlacement, "id" | "rackKind">,
  dataHallId: DataHallId,
  zone?: Pick<RowPlacement, "zoneLabel">,
): { name: string; second: string } {
  return {
    name: shortRackName(rack.id, dataHallId),
    second: zone === undefined ? rack.rackKind : zone.zoneLabel,
  };
}

/**
 * The centres of the two Rack label lines in the top cap: the 92 mm between the cap bottom and the
 * band hold the 56 mm name above the 32 mm second line, with the 4 mm left split evenly above,
 * between, and below them.
 */
export const RACK_LABEL_GAP: number =
  (RACK_BAND_BOTTOM - RACK_FRAME.slotsTop - RACK_NAME_EM_HEIGHT - RACK_KIND_EM_HEIGHT) / 3;
export const RACK_NAME_CENTRE_Y: number =
  RACK_BAND_BOTTOM - RACK_LABEL_GAP - RACK_NAME_EM_HEIGHT / 2;
export const RACK_KIND_CENTRE_Y: number =
  RACK_FRAME.slotsTop + RACK_LABEL_GAP + RACK_KIND_EM_HEIGHT / 2;

/**
 * The Rack label on the front and on the rear of the top cap, in that order, each as two labels:
 * the Short_Rack_Name in Bold at `RACK_NAME_EM_HEIGHT`, then the second line of `rackLabelLines` at
 * `RACK_KIND_EM_HEIGHT`, both centred within the `RACK_LABEL_WIDTH` below the Rack_Look band. A line
 * that would be wider than the label width shrinks to fit.
 */
export function rackLabels(
  rack: RackPlacement,
  dataHallId: DataHallId,
  measure: TextMeasure,
  zone?: Pick<RowPlacement, "zoneLabel">,
): TextLabel[] {
  const { name, second } = rackLabelLines(rack, dataHallId, zone);
  const nameHeight = fitTextHeight(plexBoldMeasure, name, RACK_NAME_EM_HEIGHT, RACK_LABEL_WIDTH);
  const secondHeight = fitTextHeight(measure, second, RACK_KIND_EM_HEIGHT, RACK_LABEL_WIDTH);
  return [rack.frontFace, rack.rearFace].flatMap((face): TextLabel[] => [
    {
      text: name,
      frame: labelFrame({ ...face, center: { ...face.center, y: RACK_NAME_CENTRE_Y } }),
      height: nameHeight,
      color: STATIC_HALL_COLOURS.rackLabel,
      weight: "bold",
    },
    {
      text: second,
      frame: labelFrame({ ...face, center: { ...face.center, y: RACK_KIND_CENTRE_Y } }),
      height: secondHeight,
      color: STATIC_HALL_COLOURS.rackLabel,
    },
  ]);
}

/**
 * The Rack_Slot numbers of `rack` (hall-polish Requirement 2, criterion 12): for each Rack_Slot,
 * ascending, the number on the front post at the viewer's left of the front face, then the same for
 * the rear; each centred on the post's outer face beside its slot, at `slotNumberEmMetres` of the
 * slot height.
 */
export function slotNumberLabels(rack: RackPlacement): TextLabel[] {
  const height = slotNumberEmMetres(rack.slotHeight);
  const out: TextLabel[] = [];
  const sides = [
    { face: rack.frontFace, post: rack.frame.posts.frontLeft },
    { face: rack.rearFace, post: rack.frame.posts.rearLeft },
  ];
  for (const { face, post } of sides) {
    const x = (post.min.x + post.max.x) / 2;
    for (let slot = 1; slot <= rack.slotCount; slot += 1) {
      const y = RACK_FRAME.slotsBottom + (slot - 0.5) * rack.slotHeight;
      out.push({
        text: String(slot),
        frame: labelFrame({ ...face, center: vec3(x, y, face.center.z) }),
        height,
        color: STATIC_HALL_COLOURS.slotNumber,
      });
    }
  }
  return out;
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

/**
 * The rises above the sign centre (negative below it) of lines of the em heights `heights`, top
 * to bottom, on a plate of `plateHeight`: within `ROW_SIGN_MARGIN` of the top and bottom edges,
 * with the height left split evenly above, between, and below them.
 */
export function rowSignLineRises(plateHeight: number, heights: readonly number[]): number[] {
  const inner = plateHeight - 2 * ROW_SIGN_MARGIN;
  const total = heights.reduce((sum, h) => sum + h, 0);
  const gap = Math.max(0, (inner - total) / (heights.length + 1));
  let top = inner / 2;
  return heights.map((h) => {
    const rise = top - gap - h / 2;
    top -= gap + h;
    return rise;
  });
}

/**
 * The lines of a Row sign (Requirement 1, criterion 3; hall-polish Requirement 9, criterion 4;
 * Requirement 41, criteria 2, 3, and 8): the Zone_Label in Bold at `ROW_SIGN_TITLE_EM_HEIGHT`, or
 * the two lines of `breakZoneLabel` at 90 to 120 mm, then the Short_Row_Name at
 * `ROW_SIGN_ROW_NAME_EM_HEIGHT`, each centred within the plate less `ROW_SIGN_SIDE_MARGIN` at each
 * side; a Short_Row_Name wider than that shrinks to fit.
 */
export function rowSignLabels(
  row: RowPlacement,
  sign: RowSign,
  dataHallId: DataHallId,
  measure: TextMeasure,
): TextLabel[] {
  const { face } = sign;
  const width = face.width - 2 * ROW_SIGN_SIDE_MARGIN;
  const name = shortRowName(row.id, dataHallId);
  const zoneLines = breakZoneLabel(sign.zoneLabel, plexBoldMeasure, width);
  const nameHeight = fitTextHeight(measure, name, ROW_SIGN_ROW_NAME_EM_HEIGHT, width);
  const rises = rowSignLineRises(face.height, [...zoneLines.map((l) => l.height), nameHeight]);
  const at = (i: number) =>
    labelFrame({ ...face, center: add3(face.center, scale3(face.up, rises[i] ?? 0)) });
  return [
    ...zoneLines.map(
      (line, i): TextLabel => ({
        text: line.text,
        frame: at(i),
        height: line.height,
        color: STATIC_HALL_COLOURS.signTitle,
        weight: "bold",
      }),
    ),
    {
      text: name,
      frame: at(zoneLines.length),
      height: nameHeight,
      color: STATIC_HALL_COLOURS.signZone,
    },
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

/** The outline code of the band shader for each `OverviewOutline` (`renderer/static-hall.ts`). */
export const BAND_OUTLINE_CODE: Readonly<Record<OverviewOutline, number>> = {
  solid: 0,
  double: 1,
  dashed: 2,
  dotted: 3,
  thick: 4,
};

/** The pattern code of the band shader for each `OverviewPattern` (`renderer/static-hall.ts`). */
export const BAND_PATTERN_CODE: Readonly<Record<OverviewPattern, number>> = {
  none: 0,
  "diagonal-hatch": 1,
  "cross-hatch": 2,
  dots: 3,
  "horizontal-lines": 4,
};

/** The per-instance arrays of the Rack_Look band shader. */
export interface BandArrays {
  count: number;
  /** 3 floats per band: the centre of the band's frame. */
  centers: Float32Array;
  /** 3 floats per band: the frame's `right` axis, along which the band runs. */
  rights: Float32Array;
  /** 3 floats per band: the frame's `up` axis. */
  ups: Float32Array;
  /** 2 floats per band: the width and the height of the frame. */
  sizes: Float32Array;
  /** 3 floats per band: the `BAND_OUTLINE_CODE`, the `BAND_PATTERN_CODE`, and the `featureLength`. */
  styles: Float32Array;
  /** 3 floats per band: the linear RGB of the strokes and features. */
  colors: Float32Array;
}

export function bandArrays(bands: readonly RackBandInstance[]): BandArrays {
  const n = bands.length;
  const arrays: BandArrays = {
    count: n,
    centers: new Float32Array(n * 3),
    rights: new Float32Array(n * 3),
    ups: new Float32Array(n * 3),
    sizes: new Float32Array(n * 2),
    styles: new Float32Array(n * 3),
    colors: new Float32Array(n * 3),
  };
  bands.forEach(({ frame, outline, pattern, featureLength, color }, i) => {
    arrays.centers.set([frame.center.x, frame.center.y, frame.center.z], i * 3);
    arrays.rights.set([frame.right.x, frame.right.y, frame.right.z], i * 3);
    arrays.ups.set([frame.up.x, frame.up.y, frame.up.z], i * 3);
    arrays.sizes.set([frame.width, frame.height], i * 2);
    arrays.styles.set(
      [BAND_OUTLINE_CODE[outline], BAND_PATTERN_CODE[pattern], featureLength],
      i * 3,
    );
    arrays.colors.set(srgbHexToLinear(color), i * 3);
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
