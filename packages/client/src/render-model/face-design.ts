// The layout of a Face_Design (hall-polish design.md, "The Face_Design is painted once and shared
// (design choice 36)"; Requirements 29 and 30). Pure: no `three`, no DOM, no clock.
//
// This module is the kind-free layout oracle of the front faces. It names no kind and no field:
// the appearance that calls it states which parts its face has (`FaceDesignParts`), and this
// module gives
//
// - the zones of Requirement 29, criterion 2, from the viewer's left: a 6 mm margin, a 14 mm rack
//   ear with one screw, the 140 mm Name_Zone, the 210 mm Pattern_Zone, the 90 mm Control_Zone, a
//   second 14 mm rack ear, and a 6 mm margin (480 mm), the same at every face height (Req 30.2);
// - `faceSize(part, h)`, the size table of Requirement 30: the part's share of the face height h,
//   held between its smallest and largest size (Req 30.1);
// - `faceDesignLayout(h, parts)`, the face-local rectangle of each part for a face height h;
// - `faceGivesWay(h, parts)`, the parts that the leave-out order of Requirement 30, criterion 4
//   leaves out so that the rest fits (none at any face of 1 to 48 Rack_Slots, Req 30.5);
// - `faceGradient(colour)`, the vertical gradient whose top is lighter than its bottom by an
//   On_Screen_Contrast of 1.05 to 1.15, measured with `onScreenContrast` (Req 29.3);
// - `faceDesignKey(appearanceId, variant)`, the key under which `renderer/face-paint.ts` keeps the
//   layer of one Face_Design, so that two units of one appearance and one variant share a layer.
//
// Face-local coordinates are metres from the centre of the face: x grows to the viewer's right and
// runs from −0.240 to 0.240, and y grows upward and runs from −h/2 to h/2. A round part (a screw,
// the Power_Button cap and ring) is given by its bounding square. Every size is in metres.
//
// Spacing (decisions item 95): the Name_Zone keeps 3 mm free at each side, so the name's
// Text_Window is 134 mm wide, and 2 mm above, between, and below its two lines. The Control_Zone
// holds the Status_LED, its Health_State icon, and the Power_Button with 2 mm margins and 6 mm
// gaps: 2 + 16.8 + 6 + 16.8 + 6 + 28.6 + 2 = 78.2 mm on the 56 mm face and 88 mm at the largest
// sizes. The Type_Accent fills the left rack ear around the ear's screw (decisions item 102); the
// screw is painted into the Face_Design and the Type_Accent is an instanced mark drawn around it.

import { relativeLuminance } from "../a11y/contrast.js";
import { fromLinearRgb, onScreenContrast, toLinearRgb } from "./shading.js";

/** The width of every face, in metres. */
export const FACE_WIDTH = 0.48;

/** The zones of a Face_Design, from the viewer's left (Requirement 29, criterion 2). */
export type FaceZone =
  | "leftMargin"
  | "leftEar"
  | "nameZone"
  | "patternZone"
  | "controlZone"
  | "rightEar"
  | "rightMargin";

/** The zones in order from the viewer's left. */
export const FACE_ZONES: readonly FaceZone[] = [
  "leftMargin",
  "leftEar",
  "nameZone",
  "patternZone",
  "controlZone",
  "rightEar",
  "rightMargin",
];

/** The width of each zone, in metres; they add up to `FACE_WIDTH`. */
export const FACE_ZONE_WIDTHS: Readonly<Record<FaceZone, number>> = {
  leftMargin: 0.006,
  leftEar: 0.014,
  nameZone: 0.14,
  patternZone: 0.21,
  controlZone: 0.09,
  rightEar: 0.014,
  rightMargin: 0.006,
};

/** The parts that the size table of Requirement 30 names. */
export type FacePart =
  | "nameEm"
  | "providerTypeEm"
  | "categoryIcon"
  | "quantityGauge"
  | "kindTagPlate"
  | "kindTagLettersEm"
  | "statusLed"
  | "powerButtonCap"
  | "powerButtonRing"
  | "powerSymbol"
  | "typeAccentWidth"
  | "typeAccentHeight"
  | "earScrew"
  | "driveBay"
  | "driveBayHandle"
  | "light"
  | "ventSlit"
  | "switchPort";

/** One row of the size table: the share of the face height and the bounds, in metres. */
export interface FaceSizeRow {
  readonly share: number;
  readonly smallest: number;
  readonly largest: number;
}

/** The size table of Requirement 30. */
export const FACE_SIZE_TABLE: Readonly<Record<FacePart, FaceSizeRow>> = {
  nameEm: { share: 0.42, smallest: 0.012, largest: 0.024 },
  providerTypeEm: { share: 0.3, smallest: 0.009, largest: 0.018 },
  categoryIcon: { share: 0.3, smallest: 0.009, largest: 0.018 },
  quantityGauge: { share: 0.12, smallest: 0.003, largest: 0.008 },
  kindTagPlate: { share: 0.5, smallest: 0.012, largest: 0.028 },
  kindTagLettersEm: { share: 0.36, smallest: 0.009, largest: 0.02 },
  statusLed: { share: 0.3, smallest: 0.008, largest: 0.02 },
  powerButtonCap: { share: 0.41, smallest: 0.013, largest: 0.026 },
  powerButtonRing: { share: 0.51, smallest: 0.016, largest: 0.032 },
  powerSymbol: { share: 0.27, smallest: 0.009, largest: 0.017 },
  typeAccentWidth: { share: 0.25, smallest: 0.01, largest: 0.014 },
  typeAccentHeight: { share: 0.8, smallest: 0.026, largest: 0.08 },
  earScrew: { share: 0.14, smallest: 0.004, largest: 0.008 },
  driveBay: { share: 0.7, smallest: 0.023, largest: 0.07 },
  driveBayHandle: { share: 0.08, smallest: 0.002, largest: 0.006 },
  light: { share: 0.06, smallest: 0.002, largest: 0.005 },
  ventSlit: { share: 0.054, smallest: 0.002, largest: 0.004 },
  switchPort: { share: 0.17, smallest: 0.006, largest: 0.008 },
};

/** The smallest face height: one Rack_Slot of a Rack of 48 (Requirement 30). */
export const FACE_HEIGHT_MIN = 0.0335;
/** The largest face height: 48 Rack_Slots of a Rack of 48 (Requirement 30, criterion 5). */
export const FACE_HEIGHT_MAX = 1.796;

/** The space kept free at each side of the Name_Zone, in metres (so the name window is 134 mm). */
export const NAME_ZONE_SIDE_PAD = 0.003;
/** The space above, between, and below the two lines of the Name_Zone, in metres. */
export const NAME_ZONE_LINE_GAP = 0.002;
/** The margin at each end of the Control_Zone, in metres. */
export const CONTROL_ZONE_MARGIN = 0.002;
/** The gap between neighbouring marks of the Control_Zone, in metres. */
export const CONTROL_ZONE_GAP = 0.006;
/** The space between the Pattern_Zone's left edge and the Kind_Tag plate, and right of the plate. */
export const KIND_TAG_GAP = 0.002;
/** The space inside the Kind_Tag plate around its letters' Text_Window, in metres. */
export const KIND_TAG_PAD = 0.002;
/** The most code points that the Kind_Tag plate is sized for: a Type_Code has one to four. */
export const KIND_TAG_CODE_POINTS = 4;
/** The advance of every IBM Plex Mono glyph, in em (design choice 36, "The font"). */
export const MONO_ADVANCE_EM = 0.6;
/** The vertical gap between the stacked details of a Pattern_Zone, in metres. */
export const PATTERN_DETAIL_GAP = 0.002;

/** The On_Screen_Contrast range of the vertical gradient (Requirement 29, criterion 3). */
export const FACE_GRADIENT_CONTRAST_MIN = 1.05;
export const FACE_GRADIENT_CONTRAST_MAX = 1.15;

function checkHeight(h: number): void {
  if (!Number.isFinite(h) || h <= 0) {
    throw new RangeError(`Face height ${h} is not a finite height above 0`);
  }
}

/** The size of `part` on a face `h` metres tall: share × h, held between the table's bounds. */
export function faceSize(part: FacePart, h: number): number {
  checkHeight(h);
  const row = FACE_SIZE_TABLE[part];
  return Math.min(row.largest, Math.max(row.smallest, row.share * h));
}

/** What the lower line of the Name_Zone holds. */
export type FaceLowerLine =
  | { readonly kind: "none" }
  /** Quantity_Gauges side by side. */
  | { readonly kind: "gauges"; readonly count: number }
  /** The Resource_Category_Icon and, right of it, the provider type label (Sealed_Units). */
  | { readonly kind: "categoryLabel" };

/** The parts that one appearance puts on its front face; the appearance states them. */
export interface FaceDesignParts {
  readonly lowerLine: FaceLowerLine;
  /** Whether the Face_Design has a Kind_Tag at the left end of the Pattern_Zone. */
  readonly kindTag: boolean;
  /** Whether the Control_Zone holds a Power_Button right of the Status_LED and its icon. */
  readonly powerButton: boolean;
  /** Whether the unit has a Type_Accent on the left rack ear. */
  readonly typeAccent: boolean;
  /**
   * The sized details that the Pattern_Zone stacks from top to bottom, such as a drive bay, or a
   * light above a Switch port in each of two rows. Empty for a pattern without sized details.
   */
  readonly patternDetails: readonly FacePart[];
}

/** A face-local rectangle, in metres from the face centre (x right, y up). */
export interface FaceDesignRect {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

/** A Text_Window with the one em height its text is drawn at. */
export interface FaceTextWindow {
  readonly rect: FaceDesignRect;
  readonly em: number;
}

/** The parts that Requirement 30, criterion 4 may leave out, in its leave-out order. */
export type FaceGiveWay =
  | "patternDetails"
  | "quantityGauges"
  | "typeAccent"
  | "kindTagLetters"
  | "name";

/** The leave-out order of Requirement 30, criterion 4. */
export const FACE_GIVE_WAY_ORDER: readonly FaceGiveWay[] = [
  "patternDetails",
  "quantityGauges",
  "typeAccent",
  "kindTagLetters",
  "name",
];

/** The face-local layout of one Face_Design at one face height. */
export interface FaceDesignLayout {
  readonly height: number;
  /** Each zone, full face height. */
  readonly zones: Readonly<Record<FaceZone, FaceDesignRect>>;
  /** The screw of each rack ear, left then right. */
  readonly earScrews: readonly [FaceDesignRect, FaceDesignRect];
  /** The name's Text_Window on the upper line of the Name_Zone, or undefined where it gives way. */
  readonly name: FaceTextWindow | undefined;
  /** The Quantity_Gauges on the lower line, left to right; empty where they give way. */
  readonly quantityGauges: readonly FaceDesignRect[];
  /** The Resource_Category_Icon on the lower line of a Sealed_Unit. */
  readonly categoryIcon: FaceDesignRect | undefined;
  /** The provider type label's Text_Window right of the Resource_Category_Icon. */
  readonly providerTypeLabel: FaceTextWindow | undefined;
  /** The Kind_Tag plate at the left end of the Pattern_Zone. */
  readonly kindTagPlate: FaceDesignRect | undefined;
  /** The Text_Window of the Kind_Tag letters within the plate, or undefined where they give way. */
  readonly kindTagLetters: FaceTextWindow | undefined;
  /** The part of the Pattern_Zone right of the Kind_Tag, or the whole Pattern_Zone without one. */
  readonly patternArea: FaceDesignRect;
  /** Whether the Pattern_Zone draws its lights and details (else only its average tone). */
  readonly patternDetails: boolean;
  readonly statusLed: FaceDesignRect;
  readonly healthIcon: FaceDesignRect;
  /** The Power_Button: the ring's and the cap's bounding squares and the symbol's height. */
  readonly powerButton:
    | { readonly ring: FaceDesignRect; readonly cap: FaceDesignRect; readonly symbolHeight: number }
    | undefined;
  /** The Type_Accent on the left rack ear, or undefined. */
  readonly typeAccent: FaceDesignRect | undefined;
  /** What gave way, in the leave-out order. */
  readonly leftOut: readonly FaceGiveWay[];
}

/** The left edge of each zone, in metres from the face centre. */
function zoneLeft(zone: FaceZone): number {
  let x = -FACE_WIDTH / 2;
  for (const z of FACE_ZONES) {
    if (z === zone) return x;
    x += FACE_ZONE_WIDTHS[z];
  }
  throw new RangeError(`Unknown face zone ${String(zone)}`);
}

function zoneRect(zone: FaceZone, h: number): FaceDesignRect {
  const x0 = zoneLeft(zone);
  return { x0, x1: x0 + FACE_ZONE_WIDTHS[zone], y0: -h / 2, y1: h / 2 };
}

function square(cx: number, cy: number, side: number): FaceDesignRect {
  return { x0: cx - side / 2, x1: cx + side / 2, y0: cy - side / 2, y1: cy + side / 2 };
}

function lowerLineHeight(lower: FaceLowerLine, h: number, gauges: boolean): number {
  switch (lower.kind) {
    case "none":
      return 0;
    case "gauges":
      return gauges && lower.count > 0 ? faceSize("quantityGauge", h) : 0;
    case "categoryLabel":
      return Math.max(faceSize("categoryIcon", h), faceSize("providerTypeEm", h));
  }
}

function kindTagPlateWidth(h: number): number {
  return (
    KIND_TAG_CODE_POINTS * MONO_ADVANCE_EM * faceSize("kindTagLettersEm", h) + 2 * KIND_TAG_PAD
  );
}

/** Whether every part that `leftOut` does not leave out fits its zone at face height h. */
function fits(h: number, parts: FaceDesignParts, leftOut: ReadonlySet<FaceGiveWay>): boolean {
  const eps = 1e-12;
  // Name_Zone: the two lines and their gaps stacked in the face height.
  const nameEm = leftOut.has("name") ? 0 : faceSize("nameEm", h);
  const lower = lowerLineHeight(parts.lowerLine, h, !leftOut.has("quantityGauges"));
  const lines = [nameEm, lower].filter((x) => x > 0);
  const nameStack = lines.reduce((a, b) => a + b, 0) + (lines.length + 1) * NAME_ZONE_LINE_GAP;
  if (lines.length > 0 && nameStack > h + eps) return false;
  if (parts.lowerLine.kind === "categoryLabel") {
    const inner = FACE_ZONE_WIDTHS.nameZone - 2 * NAME_ZONE_SIDE_PAD;
    if (faceSize("categoryIcon", h) + NAME_ZONE_SIDE_PAD > inner + eps) return false;
  }
  // Control_Zone: across, the marks with their margins and gaps; up, the tallest mark.
  const led = faceSize("statusLed", h);
  const ring = parts.powerButton ? faceSize("powerButtonRing", h) : 0;
  const across =
    2 * CONTROL_ZONE_MARGIN +
    2 * led +
    CONTROL_ZONE_GAP +
    (parts.powerButton ? CONTROL_ZONE_GAP + ring : 0);
  if (across > FACE_ZONE_WIDTHS.controlZone + eps) return false;
  if (Math.max(led, ring) + 2 * CONTROL_ZONE_MARGIN > h + eps) return false;
  // Pattern_Zone: the Kind_Tag plate, and the stacked details unless they give way.
  if (parts.kindTag) {
    const plateH = faceSize("kindTagPlate", h);
    if (plateH + 2 * KIND_TAG_GAP > h + eps) return false;
    const plateW = leftOut.has("kindTagLetters") ? 2 * KIND_TAG_PAD : kindTagPlateWidth(h);
    if (plateW + 2 * KIND_TAG_GAP > FACE_ZONE_WIDTHS.patternZone + eps) return false;
    if (
      !leftOut.has("kindTagLetters") &&
      faceSize("kindTagLettersEm", h) + 2 * KIND_TAG_PAD > plateH + eps
    ) {
      return false;
    }
  }
  if (!leftOut.has("patternDetails") && parts.patternDetails.length > 0) {
    const stack =
      parts.patternDetails.reduce((a, p) => a + faceSize(p, h), 0) +
      (parts.patternDetails.length + 1) * PATTERN_DETAIL_GAP;
    if (stack > h + eps) return false;
  }
  // The Type_Accent on the left rack ear.
  if (parts.typeAccent && !leftOut.has("typeAccent")) {
    if (faceSize("typeAccentWidth", h) > FACE_ZONE_WIDTHS.leftEar + eps) return false;
    if (faceSize("typeAccentHeight", h) > h + eps) return false;
  }
  return true;
}

/**
 * The parts that Requirement 30, criterion 4 leaves out at face height h: the shortest prefix of
 * `FACE_GIVE_WAY_ORDER` after which the remaining parts fit, or the whole order where nothing
 * fits. The Status_LED with its icon, the Power_Button, the Pattern_Zone's average tone, and the
 * Kind_Tag plate are always kept.
 */
export function faceGivesWay(h: number, parts: FaceDesignParts): readonly FaceGiveWay[] {
  checkHeight(h);
  for (let n = 0; n <= FACE_GIVE_WAY_ORDER.length; n += 1) {
    const prefix = FACE_GIVE_WAY_ORDER.slice(0, n);
    if (fits(h, parts, new Set(prefix))) return prefix;
  }
  return FACE_GIVE_WAY_ORDER;
}

/** The face-local rectangle of each part of a Face_Design whose parts are `parts`, at face height h. */
export function faceDesignLayout(h: number, parts: FaceDesignParts): FaceDesignLayout {
  checkHeight(h);
  const leftOut = faceGivesWay(h, parts);
  const out = new Set(leftOut);
  const zones = Object.fromEntries(FACE_ZONES.map((z) => [z, zoneRect(z, h)])) as Record<
    FaceZone,
    FaceDesignRect
  >;
  const top = h / 2;
  const bottom = -h / 2;

  // Rack ears and their screws.
  const screw = faceSize("earScrew", h);
  const earScrews: [FaceDesignRect, FaceDesignRect] = [
    square((zones.leftEar.x0 + zones.leftEar.x1) / 2, 0, screw),
    square((zones.rightEar.x0 + zones.rightEar.x1) / 2, 0, screw),
  ];

  // Name_Zone: the name on the upper line, the lower line at the bottom.
  const innerX0 = zones.nameZone.x0 + NAME_ZONE_SIDE_PAD;
  const innerX1 = zones.nameZone.x1 - NAME_ZONE_SIDE_PAD;
  let name: FaceTextWindow | undefined;
  if (!out.has("name")) {
    const em = faceSize("nameEm", h);
    const y1 = top - NAME_ZONE_LINE_GAP;
    name = { rect: { x0: innerX0, x1: innerX1, y0: y1 - em, y1 }, em };
  }
  const lowerY0 = bottom + NAME_ZONE_LINE_GAP;
  const quantityGauges: FaceDesignRect[] = [];
  let categoryIcon: FaceDesignRect | undefined;
  let providerTypeLabel: FaceTextWindow | undefined;
  const lower = parts.lowerLine;
  if (lower.kind === "gauges" && lower.count > 0 && !out.has("quantityGauges")) {
    const gh = faceSize("quantityGauge", h);
    const width = (innerX1 - innerX0 - (lower.count - 1) * NAME_ZONE_SIDE_PAD) / lower.count;
    for (let i = 0; i < lower.count; i += 1) {
      const x0 = innerX0 + i * (width + NAME_ZONE_SIDE_PAD);
      quantityGauges.push({ x0, x1: x0 + width, y0: lowerY0, y1: lowerY0 + gh });
    }
  } else if (lower.kind === "categoryLabel") {
    const side = faceSize("categoryIcon", h);
    const em = faceSize("providerTypeEm", h);
    const lineH = Math.max(side, em);
    const cy = lowerY0 + lineH / 2;
    categoryIcon = { x0: innerX0, x1: innerX0 + side, y0: cy - side / 2, y1: cy + side / 2 };
    providerTypeLabel = {
      rect: {
        x0: innerX0 + side + NAME_ZONE_SIDE_PAD,
        x1: innerX1,
        y0: cy - em / 2,
        y1: cy + em / 2,
      },
      em,
    };
  }

  // Pattern_Zone: the Kind_Tag plate at its left end, the pattern area right of it.
  let kindTagPlate: FaceDesignRect | undefined;
  let kindTagLetters: FaceTextWindow | undefined;
  let patternArea: FaceDesignRect = zones.patternZone;
  if (parts.kindTag) {
    const plateH = faceSize("kindTagPlate", h);
    const plateW = out.has("kindTagLetters") ? 2 * KIND_TAG_PAD : kindTagPlateWidth(h);
    const x0 = zones.patternZone.x0 + KIND_TAG_GAP;
    kindTagPlate = { x0, x1: x0 + plateW, y0: -plateH / 2, y1: plateH / 2 };
    if (!out.has("kindTagLetters")) {
      const em = faceSize("kindTagLettersEm", h);
      kindTagLetters = {
        rect: { x0: x0 + KIND_TAG_PAD, x1: x0 + plateW - KIND_TAG_PAD, y0: -em / 2, y1: em / 2 },
        em,
      };
    }
    patternArea = { ...zones.patternZone, x0: kindTagPlate.x1 + KIND_TAG_GAP };
  }

  // Control_Zone: the Status_LED, its icon, and the Power_Button, left to right, centred in y.
  const led = faceSize("statusLed", h);
  const ledX0 = zones.controlZone.x0 + CONTROL_ZONE_MARGIN;
  const statusLed = square(ledX0 + led / 2, 0, led);
  const iconX0 = statusLed.x1 + CONTROL_ZONE_GAP;
  const healthIcon = square(iconX0 + led / 2, 0, led);
  let powerButton: FaceDesignLayout["powerButton"];
  if (parts.powerButton) {
    const ring = faceSize("powerButtonRing", h);
    const cx = healthIcon.x1 + CONTROL_ZONE_GAP + ring / 2;
    powerButton = {
      ring: square(cx, 0, ring),
      cap: square(cx, 0, faceSize("powerButtonCap", h)),
      symbolHeight: faceSize("powerSymbol", h),
    };
  }

  // The Type_Accent fills the left rack ear around its screw.
  let typeAccent: FaceDesignRect | undefined;
  if (parts.typeAccent && !out.has("typeAccent")) {
    const w = faceSize("typeAccentWidth", h);
    const ah = faceSize("typeAccentHeight", h);
    const cx = (zones.leftEar.x0 + zones.leftEar.x1) / 2;
    typeAccent = { x0: cx - w / 2, x1: cx + w / 2, y0: -ah / 2, y1: ah / 2 };
  }

  return {
    height: h,
    zones,
    earScrews,
    name,
    quantityGauges,
    categoryIcon,
    providerTypeLabel,
    kindTagPlate,
    kindTagLetters,
    patternArea,
    patternDetails: !out.has("patternDetails"),
    statusLed,
    healthIcon,
    powerButton,
    typeAccent,
    leftOut,
  };
}

/** The top and bottom colours of a Face_Design's vertical gradient, with their On_Screen_Contrast. */
export interface FaceGradient {
  readonly top: string;
  readonly bottom: string;
  readonly contrast: number;
}

function luminanceOfLinear(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The colour of `colour`'s hue whose relative luminance is `target`: its linear RGB scaled by one
 * factor (each channel clamped to 1), found by bisection. A black colour gives a neutral grey.
 */
function withLuminance(colour: string, target: number): string {
  const { r, g, b } = toLinearRgb(colour);
  if (luminanceOfLinear(r, g, b) === 0) return fromLinearRgb({ r: target, g: target, b: target });
  const positive = [r, g, b].filter((c) => c > 0);
  let lo = 0;
  let hi = 1 / Math.min(...positive);
  for (let i = 0; i < 50; i += 1) {
    const k = (lo + hi) / 2;
    const y = luminanceOfLinear(Math.min(1, r * k), Math.min(1, g * k), Math.min(1, b * k));
    if (y < target) lo = k;
    else hi = k;
  }
  const k = (lo + hi) / 2;
  return fromLinearRgb({ r: Math.min(1, r * k), g: Math.min(1, g * k), b: Math.min(1, b * k) });
}

/**
 * The colour of `colour`'s hue whose relative luminance is `target` (0 to 1): its linear RGB scaled
 * by one factor, each channel clamped to 1. A black colour gives a neutral grey. The Face_Design
 * painter derives each Pattern_Zone background with it (`renderer/face-paint.ts`).
 */
export function withRelativeLuminance(colour: string, target: number): string {
  return withLuminance(colour, Math.min(1, Math.max(0, target)));
}

/** The ratios tried for the gradient, nearest the middle of 1.05 to 1.15 first. */
const GRADIENT_TARGETS = [1.1, 1.09, 1.11, 1.08, 1.12, 1.07, 1.13, 1.06, 1.14];

/**
 * The vertical gradient of a Face_Design whose average tone is `colour`: a top lighter than the
 * bottom by an On_Screen_Contrast between 1.05 and 1.15 on a Rack face (Requirement 29, criterion
 * 3), spread evenly in contrast around `colour` and checked with `onScreenContrast` after the
 * 8-bit encoding. Throws a `RangeError` where no such pair of the colour's hue exists.
 */
export function faceGradient(colour: string): FaceGradient {
  const y = relativeLuminance(colour);
  for (const target of GRADIENT_TARGETS) {
    const root = Math.sqrt(target);
    let yTop = (y + 0.05) * root - 0.05;
    let yBottom = (y + 0.05) / root - 0.05;
    if (yBottom < 0) {
      yBottom = 0;
      yTop = 0.05 * target - 0.05;
    }
    if (yTop > 1) {
      yTop = 1;
      yBottom = 1.05 / target - 0.05;
    }
    const top = withLuminance(colour, yTop);
    const bottom = withLuminance(colour, yBottom);
    if (relativeLuminance(top) <= relativeLuminance(bottom)) continue;
    const contrast = onScreenContrast({ colour: top, face: "pz" }, { colour: bottom, face: "pz" });
    if (contrast >= FACE_GRADIENT_CONTRAST_MIN && contrast <= FACE_GRADIENT_CONTRAST_MAX) {
      return { top, bottom, contrast };
    }
  }
  throw new RangeError(
    `No face gradient of 1.05 to 1.15 exists for colour ${JSON.stringify(colour)}`,
  );
}

/** The key of one Face_Design: one appearance, or one variant of one appearance. */
export type FaceDesignKey = string & { readonly __brand: "FaceDesignKey" };

/**
 * The Face_Design key of `appearanceId` with its resolved `variant` (design choice 36): the
 * appearance identifier, followed by `#` and the variant name where there is one. Both parts are
 * percent-encoded, so two different pairs never give one key.
 */
export function faceDesignKey(appearanceId: string, variant?: string): FaceDesignKey {
  const id = encodeURIComponent(appearanceId);
  return (variant === undefined ? id : `${id}#${encodeURIComponent(variant)}`) as FaceDesignKey;
}
