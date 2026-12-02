// The shared face layout of Equipment faces (bugfix component-labels-and-marker-overlap, design.md,
// Fix Implementation, Part 1). Pure: imports only `./vec.js` and the contract, so `geometry/`
// still imports nothing from `render-model/` or `renderer/`.
//
// `furniturePositions` holds the face-local positions at which `faceInstances`
// (`render-model/equipment-instances.ts`) draws the face furniture: the Status_LED, its
// Health_State icon, the face marker's hatch band and text, the Power_Indicator, and the face
// label. `faceInstances` reads them from here, with the same expressions in the same order, so the
// Equipment drawing is unchanged to the bit.
//
// `faceLayout` derives from the same positions the Component area of a face: the widest u-interval
// inside the edge margins that no furniture uses, each piece widened by `COMPONENT_CLEARANCE`, and
// `COMPONENT_GRID_HEIGHT_SHARE` of the face height, or an empty area where nothing is free even
// without the face label (user decision during hall-polish task 7.2). Every reserved piece is treated as a
// full-height column, so the area is one rectangle on faces of every height. The shape features
// and the gauge area of an appearance (`FaceFurniture.shapes`, hall-polish design choice 5) are
// reserved the same way where they reach into the grid's height.
//
// Face-local coordinates: (u, v) in metres from the face centre, u along `right`, v along `up`.
import { COMPUTE_KINDS, type KindName, type PanelFace } from "@rackwalk/contract";
import type { PlaneRect } from "./vec.js";

// ---- Constants --------------------------------------------------------------------------------

/** How far the face plate stands off the Equipment face, in metres. */
export const PLATE_OFFSET = 0.0015;
/** How far the Status_LED, the icons, the hatch band, and the Power_Indicator stand off the face. */
export const INDICATOR_OFFSET = 0.003;
/** How far the face text stands off the face. */
export const TEXT_OFFSET = 0.0035;
/** The empty height between the plates of neighbouring Equipment items, in metres. */
export const PLATE_VERTICAL_GAP = 0.002;
/** The empty width between the plate and each side of the face, in metres. */
export const PLATE_SIDE_INSET = 0.004;
/** The largest side of the Status_LED, of an icon, and of the Power_Indicator, in metres. */
export const INDICATOR_MAX_SIZE = 0.02;
/** The share of the face height that the Status_LED, an icon, or the Power_Indicator may take. */
export const INDICATOR_HEIGHT_SHARE = 0.6;
/** The width of the VM_Marker's hatch band, in metres. */
export const MARKER_BAND_WIDTH = 0.08;
/** The share of the face height that the hatch band takes. */
export const MARKER_HEIGHT_SHARE = 0.8;
/** The largest em height of the marker text, in metres. */
export const MARKER_TEXT_MAX_HEIGHT = 0.03;
/** The largest em height of a face label, in metres. */
export const LABEL_MAX_HEIGHT = 0.025;
/** The share of the face height that the em of a face label or of the marker text may take. */
export const TEXT_HEIGHT_SHARE = 0.6;
/**
 * Where a face label is centred, as a share of the face width right of the face centre: 0.096 m
 * on the 0.480 m face, so that a label of `LABEL_FULL_SIZE_LENGTH` code points clears the marker
 * text (user decision during hall-polish task 6.3; it was 0.1 on the former 0.6 m face).
 */
export const LABEL_CENTRE_SHARE = 0.2;
/**
 * The most code points that a face label draws at its full em height; a longer label is drawn at
 * `LABEL_FULL_SIZE_LENGTH / length` of it, so it takes the same width (generic-resources design
 * choice 12).
 */
export const LABEL_FULL_SIZE_LENGTH = 16;
/** The margin between the face's side edges and the indicators, in metres. */
export const EDGE_MARGIN = 0.012;
/** The space between neighbouring indicators, in metres. */
export const INDICATOR_GAP = 0.006;
/** The text of the Power_Indicator of an Unknown Power_State. */
export const UNKNOWN_POWER_TEXT = "?";
/** The largest em height of the Unknown Power_Indicator text, in metres. */
export const UNKNOWN_POWER_TEXT_MAX_HEIGHT = INDICATOR_MAX_SIZE * 1.2;

/** The least distance between a Component's marker or label and any face furniture, in metres. */
export const COMPONENT_CLEARANCE = INDICATOR_GAP;
/** The advance per code point that `BOUND_TEXT_MEASURE` assumes, in em. */
export const TEXT_ADVANCE_BOUND_EM = 1.0;
/** The ink that `BOUND_TEXT_MEASURE` assumes beyond the advance box on each side, in em. */
export const TEXT_INK_OVERHANG_EM = 0.1;
/** The share of the face height that the Component grid spans; the rest is the top and bottom margins. */
export const COMPONENT_GRID_HEIGHT_SHARE = 0.8;

/** The em height of a face label of `text` whose full em height is `height`. */
export function faceLabelHeight(text: string, height: number): number {
  const length = Array.from(text).length;
  return length > LABEL_FULL_SIZE_LENGTH ? (height * LABEL_FULL_SIZE_LENGTH) / length : height;
}

// ---- Types ------------------------------------------------------------------------------------

/** Where a text's advance box lies relative to its origin, as `TextLabel.align` states it. */
export type FaceTextAlign = "start" | "center" | "end";

/** The horizontal extent of a text, in metres from its origin. */
export interface TextExtent {
  left: number;
  right: number;
}

/** Measures texts as the glyph atlas draws them. */
export interface TextMeasure {
  /** The horizontal extent of the glyph quads of `text` at em height `em`. */
  extent(text: string, em: number, align: FaceTextAlign): TextExtent;
  /** An upper bound of the width of any text of `codePoints` code points at em height `em`. */
  boundWidth(codePoints: number, em: number): number;
}

/** A face label as the face layout reserves it. */
export type FaceFurnitureLabel =
  | { kind: "text"; text: string }
  /** A field label, reserved at the width bound of `LABEL_FULL_SIZE_LENGTH` code points. */
  | { kind: "field" };

/**
 * A face-relative rectangle: u along the face's `right` and v along its `up`, each a share of the
 * face width or height from the face centre, so -0.5 to 0.5 spans the face (hall-polish design
 * choice 5). A rectangle within those bounds lies within the Equipment box (Requirement 3,
 * criterion 9).
 */
export interface FaceRect {
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
}

/** What one face of an Equipment_Kind shows besides the plate, the Status_LED, and the icon. */
export interface FaceFurniture {
  /** The face marker text, such as "VM", or undefined for no marker. */
  marker: string | undefined;
  /** Whether the face shows the Power_Indicator. */
  power: boolean;
  /** The face label, or undefined for none. */
  label: FaceFurnitureLabel | undefined;
  /**
   * The face-relative rectangles of the shape features and of the gauge area on this face, which
   * the Component area leaves free (hall-polish Requirement 3, criterion 10); absent for none.
   */
  shapes?: readonly FaceRect[];
}

/** The `FaceFurniture` of each face of each Equipment_Kind, with the measure that sizes the texts. */
export interface FaceFurnitureTable {
  readonly measure: TextMeasure;
  of(kind: KindName, face: PanelFace): FaceFurniture;
}

/** The face-local positions of the face furniture, as `faceInstances` draws it. */
export interface FurniturePositions {
  /** The side of the Status_LED, of the icon, and of the Power_Indicator. */
  size: number;
  ledU: number;
  iconU: number;
  /** Where the furniture right of the icon begins. */
  afterIcons: number;
  plateHeight: number;
  bandU: number;
  bandHeight: number;
  /** The start of the marker text. */
  markerTextU: number;
  powerU: number;
  /** The centre of the face label. */
  labelU: number;
  /** The em height of a face text whose largest em height is `max`. */
  textHeight(max: number): number;
}

/** A closed u-interval, face-local, in metres. */
export interface UInterval {
  u0: number;
  u1: number;
}

/** The face-local rectangle that the Component grid of a face fills. */
export interface ComponentAreaRange {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/** The Component area of one face of one Equipment item, with the face it lies on. */
export interface ComponentArea extends ComponentAreaRange {
  face: PlaneRect;
}

/** The result of `faceLayout`. */
export interface FaceLayout {
  positions: FurniturePositions;
  /** The u-extents of the face furniture, each widened by `COMPONENT_CLEARANCE`. */
  reserved: readonly UInterval[];
  /**
   * The Component area, or undefined for an empty one: no interval is free even after the face
   * label is ignored, so no Component of the face gets a position (user decision during
   * hall-polish task 7.2, Requirement 3, criterion 10).
   */
  area: ComponentAreaRange | undefined;
  /**
   * True when no free interval remained and the area ignores the face label, so Components can
   * overlap it (design.md, Fix Implementation, Part 1, item 6). False when the area is empty.
   */
  labelOverlap: boolean;
}

// ---- Positions --------------------------------------------------------------------------------

/**
 * The positions of the face furniture on a `width` × `height` face, with exactly the expressions
 * and operation order that `faceInstances` uses.
 */
export function furniturePositions(width: number, height: number): FurniturePositions {
  const w = width;
  const h = height;
  const size = Math.min(INDICATOR_MAX_SIZE, h * INDICATOR_HEIGHT_SHARE);
  const textHeight = (max: number) => Math.min(max, h * TEXT_HEIGHT_SHARE);
  const ledU = -w / 2 + EDGE_MARGIN + size / 2;
  const iconU = ledU + size + INDICATOR_GAP;
  const afterIcons = iconU + size / 2 + INDICATOR_GAP;
  const plateHeight = Math.max(h - PLATE_VERTICAL_GAP, h / 2);
  const bandHeight = plateHeight * MARKER_HEIGHT_SHARE;
  const bandU = afterIcons + MARKER_BAND_WIDTH / 2;
  const markerTextU = afterIcons + MARKER_BAND_WIDTH + INDICATOR_GAP;
  const powerU = w / 2 - EDGE_MARGIN - size / 2;
  const labelU = w * LABEL_CENTRE_SHARE;
  return {
    size,
    ledU,
    iconU,
    afterIcons,
    plateHeight,
    bandU,
    bandHeight,
    markerTextU,
    powerU,
    labelU,
    textHeight,
  };
}

// ---- Layout -----------------------------------------------------------------------------------

function widened(u0: number, u1: number): UInterval {
  return { u0: u0 - COMPONENT_CLEARANCE, u1: u1 + COMPONENT_CLEARANCE };
}

function textInterval(origin: number, extent: TextExtent): UInterval {
  return widened(origin + extent.left, origin + extent.right);
}

/** The widest gap between `reserved` inside [lo, hi], ties to the leftmost; undefined for none. */
function widestFree(reserved: readonly UInterval[], lo: number, hi: number): UInterval | undefined {
  const sorted = [...reserved].sort((a, b) => a.u0 - b.u0);
  let best: UInterval | undefined;
  let cursor = lo;
  const consider = (end: number) => {
    const u1 = Math.min(end, hi);
    if (u1 - cursor > 0 && (best === undefined || u1 - cursor > best.u1 - best.u0)) {
      best = { u0: cursor, u1 };
    }
  };
  for (const r of sorted) {
    if (r.u0 > cursor) consider(r.u0);
    if (r.u1 > cursor) cursor = r.u1;
    if (cursor >= hi) break;
  }
  if (cursor < hi) consider(hi);
  return best;
}

/**
 * The face layout of a face of `size` with `furniture`, its texts measured with `measure`: the
 * reserved intervals of the furniture and the Component area.
 */
export function faceLayout(
  size: { width: number; height: number },
  furniture: FaceFurniture,
  measure: TextMeasure,
): FaceLayout {
  const p = furniturePositions(size.width, size.height);
  const left: UInterval[] = [widened(p.ledU - p.size / 2, p.iconU + p.size / 2)];
  if (furniture.marker !== undefined) {
    left.push(widened(p.afterIcons, p.afterIcons + MARKER_BAND_WIDTH));
    left.push(
      textInterval(
        p.markerTextU,
        measure.extent(furniture.marker, p.textHeight(MARKER_TEXT_MAX_HEIGHT), "start"),
      ),
    );
  }
  const right: UInterval[] = [];
  if (furniture.power) {
    right.push(widened(p.powerU - p.size / 2, p.powerU + p.size / 2));
    right.push(
      textInterval(
        p.powerU,
        measure.extent(UNKNOWN_POWER_TEXT, p.textHeight(UNKNOWN_POWER_TEXT_MAX_HEIGHT), "center"),
      ),
    );
  }
  const label: UInterval[] = [];
  if (furniture.label !== undefined) {
    const full = p.textHeight(LABEL_MAX_HEIGHT);
    if (furniture.label.kind === "text") {
      const text = furniture.label.text;
      label.push(
        textInterval(p.labelU, measure.extent(text, faceLabelHeight(text, full), "center")),
      );
    } else {
      const half = measure.boundWidth(LABEL_FULL_SIZE_LENGTH, full) / 2;
      label.push(widened(p.labelU - half, p.labelU + half));
    }
  }

  const lo = -size.width / 2 + EDGE_MARGIN;
  const hi = size.width / 2 - EDGE_MARGIN;
  const v1 = (COMPONENT_GRID_HEIGHT_SHARE * size.height) / 2;
  // A shape feature or gauge area that reaches into the grid's height is reserved as a column
  // like the furniture; one wholly above or below it, such as a bezel rail in the top or bottom
  // margin, already lies outside every Component cell (hall-polish design choice 5).
  const shapes: UInterval[] = [];
  for (const r of furniture.shapes ?? []) {
    if (r.v1 * size.height > -v1 && r.v0 * size.height < v1) {
      shapes.push(widened(r.u0 * size.width, r.u1 * size.width));
    }
  }
  const reserved = [...left, ...right, ...shapes, ...label];
  const free = widestFree(reserved, lo, hi);
  if (free !== undefined) {
    return { positions: p, reserved, area: { ...free, v0: -v1, v1 }, labelOverlap: false };
  }
  // No free interval: ignore the face label (design.md, Fix Implementation, Part 1, item 6).
  const fallback = widestFree([...left, ...right, ...shapes], lo, hi);
  if (fallback !== undefined) {
    return { positions: p, reserved, area: { ...fallback, v0: -v1, v1 }, labelOverlap: true };
  }
  // Nothing is free even without the face label, as on a face that its shape features fill: the
  // area is empty rather than the whole face, so no Component covers the furniture or a shape
  // feature (user decision during hall-polish task 7.2, Requirement 3, criterion 10).
  return { positions: p, reserved, area: undefined, labelOverlap: false };
}

// ---- Measures and defaults --------------------------------------------------------------------

/**
 * A conservative measure for callers without a glyph atlas: `TEXT_ADVANCE_BOUND_EM` per code point
 * and `TEXT_INK_OVERHANG_EM` of ink beyond each side of the advance box.
 */
export const BOUND_TEXT_MEASURE: TextMeasure = {
  extent(text, em, align) {
    const width = Array.from(text).length * TEXT_ADVANCE_BOUND_EM * em;
    const overhang = TEXT_INK_OVERHANG_EM * em;
    const start = align === "start" ? 0 : align === "center" ? -width / 2 : -width;
    return { left: start - overhang, right: start + width + overhang };
  },
  boundWidth(codePoints, em) {
    return codePoints * TEXT_ADVANCE_BOUND_EM * em + 2 * TEXT_INK_OVERHANG_EM * em;
  },
};

const VM_SERVER_FRONT: FaceFurniture = { marker: "VM", power: true, label: undefined };
const VM_SERVER_REAR: FaceFurniture = { marker: "VM", power: false, label: undefined };
const NO_FURNITURE: FaceFurniture = { marker: undefined, power: false, label: undefined };

/**
 * The face furniture for callers that place a hall without a table (unit tests, `bench/`,
 * `packages/backend/bench/`): the VM_Marker "VM" on both VM_Server faces and the Power_Indicator on
 * the VM_Server front; nothing else on any kind, and no face labels.
 */
export const DEFAULT_FACE_FURNITURE: FaceFurnitureTable = {
  measure: BOUND_TEXT_MEASURE,
  of(kind, face) {
    if (kind !== COMPUTE_KINDS.vmServer) return NO_FURNITURE;
    return face === "front" ? VM_SERVER_FRONT : VM_SERVER_REAR;
  },
};
