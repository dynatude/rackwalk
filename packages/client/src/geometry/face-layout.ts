// The shared face layout of Equipment faces (bugfix component-labels-and-marker-overlap, design.md,
// Fix Implementation, Part 1; hall-polish design choice 46). Pure: imports `./vec.js`, the
// contract, and the pure Face_Design layout oracle `../render-model/face-design.js`; nothing from
// `renderer/`.
//
// `furniturePositions` holds the face-local positions at which `faceInstances`
// (`render-model/equipment-instances.ts`) draws the face furniture: the Status_LED, its
// Health_State icon, the Power_Indicator, and the face label. `kindTagPlacement` places the
// Kind_Tag plate and its letters' Text_Window: on the front at the left end of the Pattern_Zone of
// the Face_Design (`faceDesignLayout`), on the rear right of the Status_LED and its icon. Both
// `faceInstances` and `faceLayout` read them from here, so the drawing and the Component_Area
// cannot drift apart. The 80 mm marker band is gone (hall-polish Requirement 32).
//
// `faceLayout` derives the Component_Area of a face (hall-polish Requirement 29, criterion 13):
//
// - front: the part of the Pattern_Zone right of the Kind_Tag, or the whole Pattern_Zone of a
//   Face_Design without one, kept `COMPONENT_CLEARANCE` from the Kind_Tag plate (or the name's
//   Text_Window) and from the Status_LED, so every other zone, its Text_Windows, the Status_LED
//   with its icon, the Power_Button, the Quantity_Gauges, and the Type_Accent lie outside it;
// - rear: the widest u-interval inside the edge margins that the Status_LED with its icon, the
//   Kind_Tag plate, the Type_Accent, and a rear face label leave free, each widened by
//   `COMPONENT_CLEARANCE`, or, where nothing is free, the widest that ignores the face label.
//
// On both faces the shape features and the gauge area of an appearance (`FaceFurniture.shapes`,
// hall-polish design choice 5) are reserved as full-height columns where they reach into the
// grid's height, and the area is empty where nothing is free (user decision during hall-polish
// task 7.2). The area spans `COMPONENT_GRID_HEIGHT_SHARE` of the face height.
//
// Face-local coordinates: (u, v) in metres from the face centre, u along `right`, v along `up`.
import { COMPUTE_KINDS, type KindName, type PanelFace } from "@rackwalk/contract";
import {
  FACE_WIDTH,
  type FaceDesignParts,
  type FaceDesignRect,
  type FaceLowerLine,
  faceDesignLayout,
  MONO_ADVANCE_EM,
} from "../render-model/face-design.js";
import type { PlaneRect } from "./vec.js";

// ---- Constants --------------------------------------------------------------------------------

/** How far the face plate stands off the Equipment face, in metres. */
export const PLATE_OFFSET = 0.0015;
/** How far the Status_LED, the icons, the Kind_Tag plate, and the Power_Indicator stand off the face. */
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
/** The largest em height of a face label, in metres. */
export const LABEL_MAX_HEIGHT = 0.025;
/** The share of the face height that the em of a face label may take. */
export const TEXT_HEIGHT_SHARE = 0.6;
/**
 * Where a rear face label is centred, as a share of the face width right of the face centre:
 * 0.096 m on the 0.480 m face (user decision during hall-polish task 6.3). A front face name lies
 * in the Name_Zone of the Face_Design instead (hall-polish design choice 46).
 */
export const LABEL_CENTRE_SHARE = 0.2;
/**
 * The most code points that a rear face label draws at its full em height; a longer label is
 * drawn at `LABEL_FULL_SIZE_LENGTH / length` of it, so it takes the same width (generic-resources
 * design choice 12).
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
  /**
   * The face that this furniture is on; absent counts as the front. The front lays out the
   * Face_Design zones, the rear its own parts (hall-polish Requirement 29, criteria 12 and 13).
   */
  face?: PanelFace;
  /**
   * The letters of the face's Kind_Tag, such as "VM", or undefined for no Kind_Tag. The plate is
   * sized for `KIND_TAG_CODE_POINTS` code points whatever the letters (hall-polish design choice 46).
   */
  marker: string | undefined;
  /** Whether the face shows the Power_Indicator (the Power_Button of the Control_Zone). */
  power: boolean;
  /** The face label, or undefined for none. On the front it lies in the Name_Zone. */
  label: FaceFurnitureLabel | undefined;
  /** Whether the face has a Type_Accent (hall-polish Requirement 35); false when absent. */
  typeAccent?: boolean;
  /** What the lower line of the front Name_Zone holds; none when absent. */
  lowerLine?: FaceLowerLine;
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
  powerU: number;
  /** The centre of a rear face label. */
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
  const powerU = w / 2 - EDGE_MARGIN - size / 2;
  const labelU = w * LABEL_CENTRE_SHARE;
  return {
    size,
    ledU,
    iconU,
    afterIcons,
    plateHeight,
    powerU,
    labelU,
    textHeight,
  };
}

// ---- Face_Design and Kind_Tag ------------------------------------------------------------------

/** A face-local rectangle in metres from the face centre (u along `right`, v along `up`). */
export interface FaceLocalRect {
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
}

/** The Kind_Tag of one face: its plate and the Text_Window of its letters, face-local. */
export interface KindTagPlacement {
  readonly plate: FaceLocalRect;
  /** The letters' Text_Window, or undefined where the letters give way (Requirement 30, crit. 4). */
  readonly letters: { readonly rect: FaceLocalRect; readonly em: number } | undefined;
}

/** The Face_Design parts of a front face with `furniture` (the parts that the appearance states). */
export function faceDesignPartsOf(furniture: FaceFurniture): FaceDesignParts {
  return {
    lowerLine: furniture.lowerLine ?? { kind: "none" },
    kindTag: furniture.marker !== undefined,
    powerButton: furniture.power,
    typeAccent: furniture.typeAccent === true,
    patternDetails: [],
  };
}

/** A Face_Design rectangle on a face `width` wide: x scaled from the 0.480 m face to `width`. */
function toFaceLocal(r: FaceDesignRect, width: number): FaceLocalRect {
  const k = width / FACE_WIDTH;
  return { u0: r.x0 * k, u1: r.x1 * k, v0: r.y0, v1: r.y1 };
}

/**
 * The Kind_Tag of a face of `size` with `furniture`, or undefined where it has none (hall-polish
 * Requirement 29, criterion 6; Requirement 32). The front takes the plate at the left end of the
 * Pattern_Zone from `faceDesignLayout`; the rear puts the same plate where the marker band began,
 * right of the Status_LED and its icon (`afterIcons`), centred in v.
 */
export function kindTagPlacement(
  size: { width: number; height: number },
  furniture: FaceFurniture,
): KindTagPlacement | undefined {
  if (furniture.marker === undefined) return undefined;
  const design = faceDesignLayout(size.height, faceDesignPartsOf(furniture));
  if (design.kindTagPlate === undefined) return undefined;
  const plate = toFaceLocal(design.kindTagPlate, size.width);
  const letters =
    design.kindTagLetters === undefined
      ? undefined
      : { rect: toFaceLocal(design.kindTagLetters.rect, size.width), em: design.kindTagLetters.em };
  if ((furniture.face ?? "front") === "front") return { plate, letters };
  const shift =
    furniturePositions(size.width, size.height).afterIcons +
    rearIndicatorShift(size, furniture) -
    plate.u0;
  const moved = (r: FaceLocalRect): FaceLocalRect => ({ ...r, u0: r.u0 + shift, u1: r.u1 + shift });
  return {
    plate: moved(plate),
    letters: letters === undefined ? undefined : { rect: moved(letters.rect), em: letters.em },
  };
}

/**
 * The Type_Accent of a face of `size` with `furniture`, or undefined for none: on the front the
 * left rack ear of the Face_Design, on the rear the same place at the left edge of the face
 * (hall-polish Requirement 29, criterion 12; Requirement 35).
 */
export function typeAccentPlacement(
  size: { width: number; height: number },
  furniture: FaceFurniture,
): FaceLocalRect | undefined {
  if (furniture.typeAccent !== true) return undefined;
  const design = faceDesignLayout(size.height, faceDesignPartsOf(furniture));
  return design.typeAccent === undefined ? undefined : toFaceLocal(design.typeAccent, size.width);
}

/**
 * How far right of `furniturePositions` the Status_LED, its icon, and the Kind_Tag of a rear face
 * stand, so that they keep `INDICATOR_GAP` from the Type_Accent at the face's left edge
 * (hall-polish Requirement 29, criterion 12): 0 on a front face and on a face without one.
 * `faceInstances` and `faceLayout` both apply it, so the drawing and the Component_Area agree.
 */
export function rearIndicatorShift(
  size: { width: number; height: number },
  furniture: FaceFurniture,
): number {
  if ((furniture.face ?? "front") === "front") return 0;
  const accent = typeAccentPlacement(size, furniture);
  if (accent === undefined) return 0;
  const p = furniturePositions(size.width, size.height);
  return Math.max(0, accent.u1 + INDICATOR_GAP - (p.ledU - p.size / 2));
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
 * reserved intervals and the Component area. On the front, `reserved` holds the face outside the
 * Pattern_Zone area as two intervals and the widened shape columns; on the rear, the widened
 * extents of the furniture, the shape columns, and the face label.
 */
export function faceLayout(
  size: { width: number; height: number },
  furniture: FaceFurniture,
  measure: TextMeasure,
): FaceLayout {
  const p = furniturePositions(size.width, size.height);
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
  const kindTag = kindTagPlacement(size, furniture);

  if ((furniture.face ?? "front") === "front") {
    // The front: the Pattern_Zone right of the Kind_Tag, or the whole Pattern_Zone without one
    // (hall-polish Requirement 29, criterion 13). Every other zone, with its Text_Windows, the
    // Status_LED and icon, the Power_Button, the Quantity_Gauges, and the Type_Accent, lies outside.
    // The area keeps `COMPONENT_CLEARANCE` from the Kind_Tag plate (or, without one, from the
    // name's Text_Window) and from the Status_LED of the Control_Zone, which the Face_Design
    // spaces by only 2 to 3 mm from the Pattern_Zone's part (bugfix
    // component-labels-and-marker-overlap, Property 2; hall-polish Requirement 32, criterion 8).
    const design = faceDesignLayout(size.height, faceDesignPartsOf(furniture));
    const k = size.width / FACE_WIDTH;
    const leftNeighbour =
      design.kindTagPlate?.x1 ?? design.name?.rect.x1 ?? design.zones.nameZone.x1;
    const lo = Math.max(design.patternArea.x0, leftNeighbour + COMPONENT_CLEARANCE / k) * k;
    const hi = Math.min(design.patternArea.x1, design.statusLed.x0 - COMPONENT_CLEARANCE / k) * k;
    const reserved: UInterval[] = [
      { u0: -size.width / 2, u1: lo },
      { u0: hi, u1: size.width / 2 },
      ...shapes,
    ];
    const free = widestFree(shapes, lo, hi);
    return {
      positions: p,
      reserved,
      area: free === undefined ? undefined : { ...free, v0: -v1, v1 },
      labelOverlap: false,
    };
  }

  // The rear: what the Status_LED with its icon, the Kind_Tag plate, the Type_Accent, and a rear
  // face label leave free (hall-polish Requirement 29, criteria 12 and 13).
  const indicatorShift = rearIndicatorShift(size, furniture);
  const left: UInterval[] = [
    widened(p.ledU - p.size / 2 + indicatorShift, p.iconU + p.size / 2 + indicatorShift),
  ];
  if (kindTag !== undefined) left.push(widened(kindTag.plate.u0, kindTag.plate.u1));
  const accent = typeAccentPlacement(size, furniture);
  if (accent !== undefined) left.push(widened(accent.u0, accent.u1));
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

/** The ink that `MONO_BOUND_TEXT_MEASURE` assumes beyond the advance box on each side, in em. */
export const MONO_INK_OVERHANG_EM = 0.08;

/**
 * A conservative measure of the Mono texts of the Text_Windows for callers without the Mono atlas
 * (hall-polish design choice 36): `MONO_ADVANCE_EM` per code point, as every IBM Plex Mono glyph
 * advances, and `MONO_INK_OVERHANG_EM` of ink beyond each side of the advance box.
 */
export const MONO_BOUND_TEXT_MEASURE: TextMeasure = {
  extent(text, em, align) {
    const width = Array.from(text).length * MONO_ADVANCE_EM * em;
    const overhang = MONO_INK_OVERHANG_EM * em;
    const start = align === "start" ? 0 : align === "center" ? -width / 2 : -width;
    return { left: start - overhang, right: start + width + overhang };
  },
  boundWidth(codePoints, em) {
    return codePoints * MONO_ADVANCE_EM * em + 2 * MONO_INK_OVERHANG_EM * em;
  },
};

const VM_SERVER_FRONT: FaceFurniture = {
  face: "front",
  marker: "VM",
  power: true,
  label: undefined,
  typeAccent: true,
};
const VM_SERVER_REAR: FaceFurniture = {
  face: "rear",
  marker: "VM",
  power: false,
  label: undefined,
  typeAccent: true,
};
const NO_FURNITURE_FRONT: FaceFurniture = {
  face: "front",
  marker: undefined,
  power: false,
  label: undefined,
};
const NO_FURNITURE_REAR: FaceFurniture = { ...NO_FURNITURE_FRONT, face: "rear" };

/**
 * The face furniture for callers that place a hall without a table (unit tests, `bench/`,
 * `packages/backend/bench/`): the Kind_Tag "VM" and the Type_Accent on both VM_Server faces and
 * the Power_Indicator on the VM_Server front; nothing else on any kind, and no face labels.
 */
export const DEFAULT_FACE_FURNITURE: FaceFurnitureTable = {
  measure: BOUND_TEXT_MEASURE,
  of(kind, face) {
    if (kind !== COMPUTE_KINDS.vmServer) {
      return face === "front" ? NO_FURNITURE_FRONT : NO_FURNITURE_REAR;
    }
    return face === "front" ? VM_SERVER_FRONT : VM_SERVER_REAR;
  },
};
