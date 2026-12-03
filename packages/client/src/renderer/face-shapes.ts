// The shape features of the Equipment faces in the face shaders, and the coverage functions that
// every face pattern is drawn with (hall-polish design choice 5; Requirement 3, criteria 1 to 5
// and 11; Requirement 9, criterion 9). The face styles of `extensions/<name>/three-appearances.ts`
// include `FACE_COVERAGE_GLSL` and `FACE_FEATURES_GLSL` and take the uniforms of
// `faceFeatureUniforms`.
//
// Coverage: each pattern is a set of axis-aligned intervals, plain or repeated, so the share of a
// pixel that it covers is the box-filtered integral of the pattern over the pixel's footprint
// (`fwidth`) instead of a hard threshold. A pattern finer than a pixel then shows as its average
// colour instead of flickering (Requirement 9, criterion 9).
//
// Features: the rectangles of `ShapeFeature` are face-relative (`FaceRect`), so the shader turns
// them into metres on the face, which is the plate plus `PLATE_SIDE_INSET` at each side and
// `PLATE_VERTICAL_GAP` in height (`furniturePositions`). A feature with `cells` repeats in a grid:
// an outline per cell, or for a solid feature a slot of `FEATURE_SLOT_DUTY` of the cell's width.
// While `FACE_DETAIL_UNIFORMS.rwReducedDetail` is 1, the features marked `fineDetail` are left out
// (Requirement 3, criterion 11); every other feature stays.
import { PLATE_SIDE_INSET, PLATE_VERTICAL_GAP } from "../geometry/face-layout.js";
import type { ShapeFeature } from "../render-model/appearances.js";
import { srgbHexToLinear } from "./glyph-layout.js";

/** The most feature rectangles that one face material draws. */
export const MAX_FACE_FEATURE_RECTS = 8;
/** The width of the line of an outline feature and of each outline cell, in metres. */
export const FEATURE_OUTLINE_WIDTH = 0.001;
/** The gap between neighbouring cells of a repeated feature, in metres. */
export const FEATURE_CELL_GAP = 0.0015;
/** The share of each cell's width that the slot of a repeated solid feature takes. */
export const FEATURE_SLOT_DUTY = 0.5;

/**
 * The Reduced_Detail switch of every face material: one uniform object that all of them share,
 * as the `LIGHTING` block's uniforms are shared, so one assignment turns the branch on or off.
 */
export const FACE_DETAIL_UNIFORMS = {
  rwReducedDetail: { value: 0 },
  /**
   * 1 while the Pattern_Zones of the server and Switch Face_Designs are drawn as their average
   * tone (`face-material.ts`; the `patternZoneTone` row of hall-polish Requirement 46's table).
   */
  rwPatternTone: { value: 0 },
};

/** Turns the Reduced_Detail branch of the face shaders on or off (Requirement 3, criterion 11). */
export function setFaceReducedDetail(on: boolean): void {
  FACE_DETAIL_UNIFORMS.rwReducedDetail.value = on ? 1 : 0;
}

/**
 * Turns the average tone of the server and Switch Pattern_Zones on or off (hall-polish
 * Requirement 46, criterion 3; Requirement 32, criterion 6).
 */
export function setFacePatternTone(on: boolean): void {
  FACE_DETAIL_UNIFORMS.rwPatternTone.value = on ? 1 : 0;
}

/** One rectangle of a shape feature, as the face shader reads it. */
export interface FaceFeatureEntry {
  /** u0, v0, u1, v1, face-relative. */
  rect: readonly [number, number, number, number];
  /** The feature colour, linear. */
  colour: readonly [number, number, number];
  columns: number;
  rows: number;
  outline: boolean;
  fineDetail: boolean;
}

/** The rectangles of `features` in drawing order, at most `MAX_FACE_FEATURE_RECTS` of them. */
export function faceFeatureEntries(features: readonly ShapeFeature[]): FaceFeatureEntry[] {
  const entries: FaceFeatureEntry[] = [];
  for (const feature of features) {
    const colour = srgbHexToLinear(feature.colour);
    for (const r of feature.rects) {
      if (entries.length === MAX_FACE_FEATURE_RECTS) return entries;
      entries.push({
        rect: [r.u0, r.v0, r.u1, r.v1],
        colour: [colour[0], colour[1], colour[2]],
        columns: Math.max(1, feature.cells?.columns ?? 1),
        rows: Math.max(1, feature.cells?.rows ?? 1),
        outline: feature.fill === "outline",
        fineDetail: feature.fineDetail === true,
      });
    }
  }
  return entries;
}

/** The uniforms of `FACE_FEATURES_GLSL` that draw `features`, with the shared Reduced_Detail switch. */
export function faceFeatureUniforms(
  features: readonly ShapeFeature[],
): Record<string, { value: unknown }> {
  const entries = faceFeatureEntries(features);
  const rects = new Array<number>(MAX_FACE_FEATURE_RECTS * 4).fill(0);
  const colours = new Array<number>(MAX_FACE_FEATURE_RECTS * 3).fill(0);
  const cells = new Array<number>(MAX_FACE_FEATURE_RECTS * 4).fill(0);
  entries.forEach((e, i) => {
    rects.splice(i * 4, 4, ...e.rect);
    colours.splice(i * 3, 3, ...e.colour);
    cells.splice(i * 4, 4, e.columns, e.rows, e.outline ? 1 : 0, e.fineDetail ? 1 : 0);
  });
  return {
    rwFeatureRects: { value: rects },
    rwFeatureColours: { value: colours },
    rwFeatureCells: { value: cells },
    rwFeatureCount: { value: entries.length },
    rwOutlineWidth: { value: FEATURE_OUTLINE_WIDTH },
    rwCellGap: { value: FEATURE_CELL_GAP },
    rwSlotDuty: { value: FEATURE_SLOT_DUTY },
    rwFaceInset: { value: [2 * PLATE_SIDE_INSET, PLATE_VERTICAL_GAP] },
    rwReducedDetail: FACE_DETAIL_UNIFORMS.rwReducedDetail,
  };
}

/**
 * The coverage functions of the face patterns. `x` is a position and `w` the pixel's footprint
 * along the same axis (`fwidth`), both in metres.
 */
export const FACE_COVERAGE_GLSL = /* glsl */ `
// The length of [a, b] + k p, for every whole k, that lies in [0, x].
float rwRepeatIntegral(float x, float p, float a, float b) {
  float k = floor(x / p);
  return k * (b - a) + clamp(x - k * p - a, 0.0, b - a);
}
// The share of the pixel [x - w/2, x + w/2] that [lo + a + k p, lo + b + k p] covers within [lo, hi].
float rwCoverRepeat(float x, float w, float lo, float hi, float p, float a, float b) {
  float x0 = clamp(x - 0.5 * w, lo, hi) - lo;
  float x1 = clamp(x + 0.5 * w, lo, hi) - lo;
  return (rwRepeatIntegral(x1, p, a, b) - rwRepeatIntegral(x0, p, a, b)) / w;
}
// The same without bounds: the pattern repeats along the whole axis.
float rwCoverRepeatAll(float x, float w, float p, float a, float b) {
  return (rwRepeatIntegral(x + 0.5 * w, p, a, b) - rwRepeatIntegral(x - 0.5 * w, p, a, b)) / w;
}
// The share of the pixel that the interval [lo, hi] covers.
float rwCoverSpan(float x, float w, float lo, float hi) {
  return clamp((min(x + 0.5 * w, hi) - max(x - 0.5 * w, lo)) / w, 0.0, 1.0);
}
// The share of the pixel that the box of half size \`e\`, inset by \`d\` on every side, covers.
float rwCoverInset(vec2 p, vec2 w, vec2 e, float d) {
  return rwCoverSpan(p.x, w.x, -e.x + d, e.x - d) * rwCoverSpan(p.y, w.y, -e.y + d, e.y - d);
}
// The footprint of a pixel at p, never 0.
vec2 rwFootprint(vec2 p) {
  return max(fwidth(p), vec2(1e-7));
}
`;

/** The shape features: `rwDrawFeatures(colour, p, plateSize)` lays them over the plate colour. */
export const FACE_FEATURES_GLSL = /* glsl */ `
#define RW_MAX_FEATURES ${MAX_FACE_FEATURE_RECTS}
uniform vec4 rwFeatureRects[RW_MAX_FEATURES];
uniform vec3 rwFeatureColours[RW_MAX_FEATURES];
uniform vec4 rwFeatureCells[RW_MAX_FEATURES];
uniform int rwFeatureCount;
uniform float rwOutlineWidth;
uniform float rwCellGap;
uniform float rwSlotDuty;
uniform vec2 rwFaceInset;
uniform float rwReducedDetail;

// The share of the pixel at p (metres from the face centre) that feature rectangle i covers.
float rwFeatureCoverage(int i, vec2 p, vec2 w, vec2 faceSize) {
  vec4 r = rwFeatureRects[i] * faceSize.xyxy;
  vec4 c = rwFeatureCells[i];
  vec2 lo = r.xy;
  vec2 hi = r.zw;
  vec2 count = max(c.xy, vec2(1.0));
  vec2 period = max((hi - lo) / count, vec2(1e-6));
  // Neighbouring cells keep a gap; a single cell spans the whole rectangle.
  vec2 gap = vec2(count.x > 1.0 ? 0.5 * min(rwCellGap, 0.25 * period.x) : 0.0,
                  count.y > 1.0 ? 0.5 * min(rwCellGap, 0.25 * period.y) : 0.0);
  vec2 a = gap;
  vec2 b = period - gap;
  bool outline = c.z > 0.5;
  if (!outline && count.x > 1.0) {
    float slot = 0.5 * period.x * rwSlotDuty;
    a.x = 0.5 * period.x - slot;
    b.x = 0.5 * period.x + slot;
  }
  float cover = rwCoverRepeat(p.x, w.x, lo.x, hi.x, period.x, a.x, b.x)
              * rwCoverRepeat(p.y, w.y, lo.y, hi.y, period.y, a.y, b.y);
  if (outline) {
    vec2 line = min(vec2(rwOutlineWidth), 0.25 * (b - a));
    cover -= rwCoverRepeat(p.x, w.x, lo.x, hi.x, period.x, a.x + line.x, b.x - line.x)
           * rwCoverRepeat(p.y, w.y, lo.y, hi.y, period.y, a.y + line.y, b.y - line.y);
  }
  return clamp(cover, 0.0, 1.0);
}

// The plate colour with every feature laid over it, each by its coverage of the pixel; the
// fine-detail features are left out while the Reduced_Detail branch is on.
vec3 rwDrawFeatures(vec3 colour, vec2 p, vec2 plateSize) {
  vec2 faceSize = plateSize + rwFaceInset;
  vec2 w = rwFootprint(p);
  for (int i = 0; i < RW_MAX_FEATURES; i++) {
    if (i >= rwFeatureCount) break;
    if (rwReducedDetail > 0.5 && rwFeatureCells[i].w > 0.5) continue;
    colour = mix(colour, rwFeatureColours[i], rwFeatureCoverage(i, p, w, faceSize));
  }
  return colour;
}
`;

/** The face shapes of a plate: its features, and the variant that its part chose for it. */
export interface FaceShape {
  readonly features: readonly ShapeFeature[];
  /** The part's material variant (`ThreeAppearancePart.faceVariant`), or "" for none. */
  readonly variant: string;
}

/** The shape of a face without features. */
export const NO_FACE_SHAPE: FaceShape = { features: [], variant: "" };
