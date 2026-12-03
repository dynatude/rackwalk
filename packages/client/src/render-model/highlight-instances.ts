// The instance data of the selection, association, and Health_Summary highlights (hall-view
// tasks.md, task 15.5; Requirement 3, criterion 8; Requirement 5, criteria 1 to 3, 5, 6, 18 to 23,
// and 27; Requirement 10, criterion 18). Pure: no `three`, no DOM (design choice 3).
// `renderer/highlight-layer.ts` uploads what this module computes.
//
// What is highlighted comes from the pure core and is not decided here:
// - the Selected_Item, from the selection (`Selection`);
// - the Associated_Items of the Selected_Item, or the members of the Selected_Group_Entity, by
//   Association_Kind and Link_Kind, from `resolveAssociations` (`selection/associations.ts`);
// - the Equipment items or Links of the picked Health_Summary count, from `summaryHighlight`
//   (`health/summary.ts`). Its Overview_Map Racks are the Overview_Map's to draw, not the 3D view's.
// This module turns each highlighted Hall_Item into line segments: an outline around the
// Camera_Side_Face of an Equipment item (`cameraSideFace` from the frame's `eye`; hall-polish
// Req 42.1, 42.2, task 63.3), or around both faces without an `eye`, an outline in front of a
// Component's marker, and a hollow band, two rails, along a Link's route through the Cable_Trays
// (`routeLink`). Each segment carries its neighbours along the line, so the Hall_Renderer joins
// the lines at each corner and bend without a notch or an overlap, and an Equipment segment
// carries the box of the item's own Rack for the own-Rack test of the See_Through_Outline
// (design choice 47; Req 42.3, 42.8). The Hall_Renderer draws every line from its pixel coverage,
// at least `HIGHLIGHT_MIN_LINE_PIXELS` wide, with every dash and gap at least
// `HIGHLIGHT_MIN_DASH_PIXELS` long (`highlightPatternScale`; Req 42.6 to 42.8).
//
// Telling the highlights apart without colour perception (Requirement 5, criterion 5):
// - the Selected_Item highlight is a solid outline, and a solid pair of rails on a Link;
// - the Association_Highlight of the k-th Association_Kind or Link_Kind (k from 0, in declaration
//   order: each Extension's Association_Kinds, then its Link_Kinds, as `resolveAssociations` orders
//   its groups) is an outline, and a pair of rails, cut into groups of k + 1 dashes, so each kind has
//   a pattern of its own (`associationStyle`);
// - the Health_Summary highlight is four corner brackets on Equipment, and dotted rails on a Link.
// None of them is a Health_State shape or pattern: the Health_State icons are filled shapes
// (`health-icons.ts`) and the Link Health_State patterns cut the Link's own line
// (`LINK_HEALTH_PATTERNS`), while every highlight lies around its Hall_Item, outside it. Their
// colours are none of the Health_State colours either (`HIGHLIGHT_COLOURS`). Where one Hall_Item
// carries several highlights, they lie at different distances from it, so each stays readable.
// The Hover_Outline and the Focus_Outline (hall-polish task 15.1) come from `buildOutlines`, on
// the one hovered or focused Equipment face, Component, or Link (`InteractionOutlines`).
// Every highlight line carries a dark rim of `OUTLINE_RIM_PIXELS` on each side (`highlightCross`),
// so it keeps its contrast over light Color_By faces (hall-polish task 10.7, user decision).
//
// The highlights of a kind whose View_Layer is off are omitted (Requirement 10, criterion 18): a
// Component of a Component_Kind, or a Link of a Link_Kind, that an Extension with an off View_Layer
// declares gets no highlight, and neither does an Association_Kind or Link_Kind group of such an
// Extension. `resolveAssociations` already leaves those groups out; the check here keeps a stale
// association result from drawing them. Equipment is drawn whatever View_Layers are on, so its
// highlights are never omitted. A highlight is drawn only for a Hall_Item that the Hall_Renderer
// draws: resolved Equipment with geometry, a resolved Component on such Equipment, and a resolved
// Link with a route. A Component highlight carries the Component's position for the same
// Component_Draw_Distance test as the Component itself, applied in the vertex shader.
//
// Pattern lengths are in pattern units along each outline or route: `PATTERN_UNIT` metres on
// Equipment and Links, and a share of the outline side on a Component, so a pattern fits its item.
import type {
  ComponentKey,
  EntityKey,
  ExtensionDeclarationPublic,
  ItemKey,
  KindName,
  LinkKey,
} from "@rackwalk/contract";
import {
  cellPoint,
  componentArea,
  componentCell,
  componentFace,
} from "../geometry/component-position.js";
import { routeLink } from "../geometry/link-route.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import { add3, type Box3, distance3, scale3, sub3, type Vec3 } from "../geometry/vec.js";
import type { HighlightSet } from "../health/summary.js";
import { OUTLINE_RIM } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import type { AssociationCategory, AssociationResult } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import {
  type DisplayedState,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import { cameraSideFace, outlineFor } from "./camera-side.js";
import { MARKER_DEPTH, markerSize } from "./component-instances.js";
import { LINK_MIN_DASH_PIXELS, linkKindOf, linkPatternScale } from "./link-instances.js";

// ---- Patterns ---------------------------------------------------------------------------------

/** A dash pattern along an outline or a pair of rails. */
export type HighlightPattern =
  | { kind: "solid" }
  | { kind: "dots" }
  /** Even long dashes, the pattern of the See_Through_Outline (hall-polish Req 13.10). */
  | { kind: "dashes" }
  /** Groups of `dashes` dashes, each group followed by a longer gap. */
  | { kind: "dash-groups"; dashes: number };

/** The pattern lengths, in pattern units. */
export const PATTERN_DASH = 1.5;
export const PATTERN_GAP = 1;
export const PATTERN_GROUP_GAP = 3.5;
export const PATTERN_DOT = 0.5;
export const PATTERN_DOT_PERIOD = 1.5;
/** The long dash of the `dashes` pattern and its period: two thirds lit, unlike every other. */
export const PATTERN_LONG_DASH = 3;
export const PATTERN_LONG_DASH_PERIOD = 4.5;
/** One pattern unit on Equipment outlines and Link rails, in metres. */
export const PATTERN_UNIT = 0.02;
/** The pattern units along one side of a Component outline. */
export const COMPONENT_SIDE_UNITS = 8;

/**
 * The code of a pattern in the segment data: 0 solid, -1 dots, -2 long dashes, n for groups of n
 * dashes.
 */
export function patternCode(pattern: HighlightPattern): number {
  switch (pattern.kind) {
    case "solid":
      return 0;
    case "dots":
      return -1;
    case "dashes":
      return -2;
    case "dash-groups":
      return pattern.dashes;
  }
}

function mod(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** Whether the pattern of `code` is drawn at `along` pattern units; `HIGHLIGHT_PATTERN_GLSL` agrees. */
export function patternLit(code: number, along: number): boolean {
  if (code > -0.5 && code < 0.5) return true;
  if (code < -1.5) return mod(along, PATTERN_LONG_DASH_PERIOD) < PATTERN_LONG_DASH;
  if (code < 0) return mod(along, PATTERN_DOT_PERIOD) < PATTERN_DOT;
  const dashes = Math.round(code);
  const group = dashes * (PATTERN_DASH + PATTERN_GAP) - PATTERN_GAP;
  const t = mod(along, group + PATTERN_GROUP_GAP);
  return t < group && mod(t, PATTERN_DASH + PATTERN_GAP) < PATTERN_DASH;
}

const glslFloat = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/** GLSL: `bool highlightPatternLit(float code, float along)`, as `patternLit`. */
export const HIGHLIGHT_PATTERN_GLSL = /* glsl */ `
float highlightMod(float a, float b) {
  return a - b * floor(a / b);
}
bool highlightPatternLit(float code, float along) {
  if (code > -0.5 && code < 0.5) return true;
  if (code < -1.5) return highlightMod(along, ${glslFloat(PATTERN_LONG_DASH_PERIOD)}) < ${glslFloat(PATTERN_LONG_DASH)};
  if (code < 0.0) return highlightMod(along, ${glslFloat(PATTERN_DOT_PERIOD)}) < ${glslFloat(PATTERN_DOT)};
  float dashes = floor(code + 0.5);
  float group = dashes * ${glslFloat(PATTERN_DASH + PATTERN_GAP)} - ${glslFloat(PATTERN_GAP)};
  float t = highlightMod(along, group + ${glslFloat(PATTERN_GROUP_GAP)});
  return t < group && highlightMod(t, ${glslFloat(PATTERN_DASH + PATTERN_GAP)}) < ${glslFloat(PATTERN_DASH)};
}
`;

// ---- Rim --------------------------------------------------------------------------------------

/**
 * The dark rim on both sides of every highlight line (hall-polish task 10.7, user decision): each
 * line of an outline, corner bracket, or Link rail is drawn `OUTLINE_RIM_PIXELS` wider on each
 * side, and those extra pixels take `OUTLINE_RIM_COLOUR`, so the outline is seen against the rim
 * on whatever face, Color_By colour, or Rack_Frame lies around it (Requirement 10, criterion 3;
 * Requirement 13, criterion 10; Property 18). The rim follows the pattern: a gap of a dashed or
 * dotted outline draws no rim either, so the patterns stay as they are.
 */
export const OUTLINE_RIM_COLOUR: string = OUTLINE_RIM;
/** The width of the rim on each side of a highlight line, in pixels. */
export const OUTLINE_RIM_PIXELS = 1;

/** What a highlight line draws at a distance across it: its colour, the rim, or nothing. */
export type HighlightCross = "lit" | "rim" | "none";

/**
 * What a highlight line whose half width is `halfPixels` draws `sidePixels` from its middle, in
 * pixels across the line; `hollow` is the share of the half width that a Link's band leaves empty
 * about its middle (`LINK_HOLLOW_SHARE`, or 0 for a full line). The lit band runs from
 * `hollow × halfPixels` to `halfPixels`, with `OUTLINE_RIM_PIXELS` of rim beyond each of its
 * edges. `HIGHLIGHT_RIM_GLSL` agrees.
 */
export function highlightCross(
  sidePixels: number,
  halfPixels: number,
  hollow: number,
): HighlightCross {
  const d = Math.abs(sidePixels);
  const inner = hollow * halfPixels;
  if (d > halfPixels + OUTLINE_RIM_PIXELS || d < inner - OUTLINE_RIM_PIXELS) return "none";
  return d > halfPixels || d < inner ? "rim" : "lit";
}

const glslVec3 = ([r, g, b]: readonly number[]): string =>
  `vec3(${[r, g, b].map((c) => (c ?? 0).toFixed(6)).join(", ")})`;

/**
 * GLSL: the rim width `HIGHLIGHT_RIM_PIXELS`, the linear rim colour `HIGHLIGHT_RIM_COLOR`, and
 * `float highlightCross(float side, float halfPixels, float hollow)`, which gives 0 for nothing,
 * 1 for the rim, and 2 for the lit line, as `highlightCross`.
 */
export const HIGHLIGHT_RIM_GLSL = /* glsl */ `
const float HIGHLIGHT_RIM_PIXELS = ${glslFloat(OUTLINE_RIM_PIXELS)};
const vec3 HIGHLIGHT_RIM_COLOR = ${glslVec3(srgbHexToLinear(OUTLINE_RIM_COLOUR))};
float highlightCross(float side, float halfPixels, float hollow) {
  float d = abs(side);
  float inner = hollow * halfPixels;
  if (d > halfPixels + HIGHLIGHT_RIM_PIXELS || d < inner - HIGHLIGHT_RIM_PIXELS) return 0.0;
  return (d > halfPixels || d < inner) ? 1.0 : 2.0;
}
`;

// ---- Pixel-sized patterns and coverage (hall-polish Requirement 42, criteria 6 to 8) ----------

/** The shortest dash or gap that a highlight is drawn with, in pixels (Req 42.6). */
export const HIGHLIGHT_MIN_DASH_PIXELS = LINK_MIN_DASH_PIXELS;
/** The narrowest that any highlight line, or either rail of a Link band, is drawn, in pixels (Req 42.7). */
export const HIGHLIGHT_MIN_LINE_PIXELS = 1.5;

/** The shortest dash or gap of the pattern of `code`, in pattern units; Infinity for solid. */
export function highlightShortestUnits(code: number): number {
  if (code > -0.5 && code < 0.5) return Number.POSITIVE_INFINITY;
  if (code < -1.5) return Math.min(PATTERN_LONG_DASH, PATTERN_LONG_DASH_PERIOD - PATTERN_LONG_DASH);
  if (code < 0) return Math.min(PATTERN_DOT, PATTERN_DOT_PERIOD - PATTERN_DOT);
  return Math.round(code) >= 2
    ? Math.min(PATTERN_DASH, PATTERN_GAP, PATTERN_GROUP_GAP)
    : Math.min(PATTERN_DASH, PATTERN_GROUP_GAP);
}

/**
 * The factor by which the whole pattern of `code` is lengthened where one pattern unit covers
 * `pixelsPerUnit` pixels, so each dash and gap is at least `HIGHLIGHT_MIN_DASH_PIXELS` long
 * (Req 42.6): `linkPatternScale` over the pattern's shortest length in units, 1 where the units
 * already give that, else the least power of two that does. The Hall_Renderer takes it for each
 * fragment of each segment from the segment's own units per pixel; `HIGHLIGHT_COVERAGE_GLSL`
 * agrees.
 */
export function highlightPatternScale(code: number, pixelsPerUnit: number): number {
  return linkPatternScale(highlightShortestUnits(code), pixelsPerUnit);
}

/** The lit length of the pattern of `code` over [0, t] pattern units, repeated with its period. */
export function highlightLitIntegral(code: number, t: number): number {
  if (code > -0.5 && code < 0.5) return t;
  const repeat = (period: number, on: number) => {
    const k = Math.floor(t / period);
    return k * on + Math.min(Math.max(t - k * period, 0), on);
  };
  if (code < -1.5) return repeat(PATTERN_LONG_DASH_PERIOD, PATTERN_LONG_DASH);
  if (code < 0) return repeat(PATTERN_DOT_PERIOD, PATTERN_DOT);
  const dashes = Math.round(code);
  const step = PATTERN_DASH + PATTERN_GAP;
  const group = dashes * step - PATTERN_GAP;
  const period = group + PATTERN_GROUP_GAP;
  const k = Math.floor(t / period);
  const u = Math.min(t - k * period, group);
  const j = Math.floor(u / step);
  return (
    k * dashes * PATTERN_DASH + j * PATTERN_DASH + Math.min(Math.max(u - j * step, 0), PATTERN_DASH)
  );
}

/**
 * The share of a pixel whose footprint along the line is `footprint` pattern units, centred at
 * `along`, that the pattern of `code` lights: the dash ends drawn from their coverage (Req 42.8).
 */
export function highlightPatternCoverage(code: number, along: number, footprint: number): number {
  if (code > -0.5 && code < 0.5) return 1;
  const w = Math.max(footprint, 1e-6);
  const lit = highlightLitIntegral(code, along + w / 2) - highlightLitIntegral(code, along - w / 2);
  return Math.min(Math.max(lit / w, 0), 1);
}

/**
 * The half width in pixels of a highlight line of `width` metres at `pixelsPerMetre`, at least
 * half its `minPixels`, and wide enough that the line, or each rail of a band whose middle share
 * `hollow` is empty, is at least `HIGHLIGHT_MIN_LINE_PIXELS` wide (Req 42.7). The vertex shader
 * agrees.
 */
export function highlightHalfPixels(
  width: number,
  pixelsPerMetre: number,
  minPixels: number,
  hollow: number,
): number {
  const half = 0.5 * Math.max(width * pixelsPerMetre, minPixels);
  const least =
    hollow > 0 ? HIGHLIGHT_MIN_LINE_PIXELS / (1 - hollow) : 0.5 * HIGHLIGHT_MIN_LINE_PIXELS;
  return Math.max(half, least);
}

/**
 * The coverage of a pixel `sidePixels` across from the middle of a highlight line of half width
 * `halfPixels` with the middle share `hollow` empty (Req 42.8): `all`, the share that the line and
 * its rim cover, and `lit`, the share that the line alone covers, each from the pixel's overlap
 * with the band's edges, so every edge of the line and of its rim is smooth. The pixel shows
 * `lit` of the line colour, `all - lit` of the rim colour, and the rest of what lies behind.
 * `HIGHLIGHT_COVERAGE_GLSL` agrees; `highlightCross` gives the same bands at the pixel centre.
 */
export function highlightCoverage(
  sidePixels: number,
  halfPixels: number,
  hollow: number,
): { all: number; lit: number } {
  const clamp01 = (n: number) => Math.min(Math.max(n, 0), 1);
  const d = Math.abs(sidePixels);
  const inner = hollow * halfPixels;
  const innerAll = hollow > 0 ? clamp01(d - (inner - OUTLINE_RIM_PIXELS) + 0.5) : 1;
  const innerLit = hollow > 0 ? clamp01(d - inner + 0.5) : 1;
  const all = clamp01(halfPixels + OUTLINE_RIM_PIXELS - d + 0.5) * innerAll;
  const lit = Math.min(clamp01(halfPixels - d + 0.5) * innerLit, all);
  return { all, lit };
}

/** The distance by which the own-Rack test moves the Rack's entry point towards the camera, in metres. */
export const OWN_RACK_EPSILON = 0.005;

/**
 * The share of the way from `eye` to `point`, in [0, 1], at which the line between them enters
 * `box`: 0 where the eye is inside the box, 1 where the line does not meet the box before the
 * point. The own-Rack test of design choice 47 (Req 42.3, 42.4): a point of an Equipment item's
 * outline that the depth buffer finds hidden counts as hidden only where something lies nearer to
 * the camera than this entry into the item's own Rack. `HIGHLIGHT_OWN_RACK_GLSL` agrees.
 */
export function ownRackEntry(box: Box3, eye: Vec3, point: Vec3): number {
  let near = 0;
  let far = 1;
  for (const axis of ["x", "y", "z"] as const) {
    const from = eye[axis];
    const d = point[axis] - from;
    const lo = box.min[axis];
    const hi = box.max[axis];
    if (Math.abs(d) < 1e-9) {
      if (from < lo || from > hi) return 1;
      continue;
    }
    const t1 = (lo - from) / d;
    const t2 = (hi - from) / d;
    near = Math.max(near, Math.min(t1, t2));
    far = Math.min(far, Math.max(t1, t2));
  }
  return near > far ? 1 : near;
}

/**
 * GLSL: `float highlightPatternScale(float code, float pixelsPerUnit)`,
 * `float highlightPatternCoverage(float code, float along, float footprint)`,
 * `vec2 highlightCoverage(float side, float halfPixels, float hollow)` (x all, y lit), and
 * `float highlightHalfPixels(float width, float pixelsPerMetre, float minPixels, float hollow)`,
 * as the functions of the same names.
 */
export const HIGHLIGHT_COVERAGE_GLSL = /* glsl */ `
float highlightShortestUnits(float code) {
  if (code > -0.5 && code < 0.5) return 0.0;
  if (code < -1.5) return ${glslFloat(highlightShortestUnits(-2))};
  if (code < 0.0) return ${glslFloat(highlightShortestUnits(-1))};
  return floor(code + 0.5) >= 2.0 ? ${glslFloat(highlightShortestUnits(2))} : ${glslFloat(highlightShortestUnits(1))};
}
float highlightPatternScale(float code, float pixelsPerUnit) {
  float shortest = highlightShortestUnits(code);
  if (shortest <= 0.0 || pixelsPerUnit <= 0.0) return 1.0;
  float needed = ${glslFloat(HIGHLIGHT_MIN_DASH_PIXELS)} / (shortest * pixelsPerUnit);
  return needed <= 1.0 ? 1.0 : exp2(ceil(log2(needed)));
}
float highlightRepeat(float t, float period, float on) {
  float k = floor(t / period);
  return k * on + clamp(t - k * period, 0.0, on);
}
float highlightLitIntegral(float code, float t) {
  if (code > -0.5 && code < 0.5) return t;
  if (code < -1.5) return highlightRepeat(t, ${glslFloat(PATTERN_LONG_DASH_PERIOD)}, ${glslFloat(PATTERN_LONG_DASH)});
  if (code < 0.0) return highlightRepeat(t, ${glslFloat(PATTERN_DOT_PERIOD)}, ${glslFloat(PATTERN_DOT)});
  float dashes = floor(code + 0.5);
  float stride = ${glslFloat(PATTERN_DASH + PATTERN_GAP)};
  float group = dashes * stride - ${glslFloat(PATTERN_GAP)};
  float period = group + ${glslFloat(PATTERN_GROUP_GAP)};
  float k = floor(t / period);
  float u = min(t - k * period, group);
  float j = floor(u / stride);
  return k * dashes * ${glslFloat(PATTERN_DASH)} + j * ${glslFloat(PATTERN_DASH)} + clamp(u - j * stride, 0.0, ${glslFloat(PATTERN_DASH)});
}
float highlightPatternCoverage(float code, float along, float footprint) {
  if (code > -0.5 && code < 0.5) return 1.0;
  float w = max(footprint, 1e-6);
  float lit = highlightLitIntegral(code, along + 0.5 * w) - highlightLitIntegral(code, along - 0.5 * w);
  return clamp(lit / w, 0.0, 1.0);
}
float highlightHalfPixels(float width, float pixelsPerMetre, float minPixels, float hollow) {
  float halfW = 0.5 * max(width * pixelsPerMetre, minPixels);
  float least = hollow > 0.0 ? ${glslFloat(HIGHLIGHT_MIN_LINE_PIXELS)} / (1.0 - hollow) : ${glslFloat(0.5 * HIGHLIGHT_MIN_LINE_PIXELS)};
  return max(halfW, least);
}
vec2 highlightCoverage(float side, float halfPixels, float hollow) {
  float d = abs(side);
  float inner = hollow * halfPixels;
  float innerAll = hollow > 0.0 ? clamp(d - (inner - ${glslFloat(OUTLINE_RIM_PIXELS)}) + 0.5, 0.0, 1.0) : 1.0;
  float innerLit = hollow > 0.0 ? clamp(d - inner + 0.5, 0.0, 1.0) : 1.0;
  float cover = clamp(halfPixels + ${glslFloat(OUTLINE_RIM_PIXELS)} - d + 0.5, 0.0, 1.0) * innerAll;
  float lit = min(clamp(halfPixels - d + 0.5, 0.0, 1.0) * innerLit, cover);
  return vec2(cover, lit);
}
`;

/** GLSL: `float ownRackEntry(vec3 boxMin, vec3 boxMax, vec3 eye, vec3 point)`, as `ownRackEntry`. */
export const HIGHLIGHT_OWN_RACK_GLSL = /* glsl */ `
const float OWN_RACK_EPSILON = ${glslFloat(OWN_RACK_EPSILON)};
float ownRackEntry(vec3 boxMin, vec3 boxMax, vec3 eye, vec3 point) {
  float tNear = 0.0;
  float tFar = 1.0;
  for (int axis = 0; axis < 3; axis++) {
    float from = eye[axis];
    float d = point[axis] - from;
    float lo = boxMin[axis];
    float hi = boxMax[axis];
    if (abs(d) < 1e-9) {
      if (from < lo || from > hi) return 1.0;
      continue;
    }
    float t1 = (lo - from) / d;
    float t2 = (hi - from) / d;
    tNear = max(tNear, min(t1, t2));
    tFar = min(tFar, max(t1, t2));
  }
  return tNear > tFar ? 1.0 : tNear;
}
`;

// ---- Styles -----------------------------------------------------------------------------------

export type HighlightRole =
  | "selected"
  | "association"
  | "summary"
  | "hover"
  | "focus"
  | "see-through"
  | "change-pulse";

/**
 * The colours of the highlights: white, cyan, magenta, light grey for the Hover_Outline, pale
 * yellow for the Focus_Outline, and grey for the Change_Pulse, none of them a Health_State colour
 * (the Change_Pulse is white or grey only, hall-polish Req 16.2). The See_Through_Outline keeps the
 * colour of the highlight that it continues. The patterns, shapes, and outline widths, not the
 * colours, are what tell them apart (see the file header and `HOVER_STYLE` below).
 */
export const HIGHLIGHT_COLOURS: Readonly<Record<Exclude<HighlightRole, "see-through">, string>> = {
  selected: "#ffffff",
  association: "#4fd8ff",
  summary: "#e070ff",
  hover: "#d7dde4",
  focus: "#fff1b8",
  "change-pulse": "#c8ccd2",
};

/** The share of a Link's band width, about its middle, that the rails leave empty. */
export const LINK_HOLLOW_SHARE = 0.6;
/** How far an Equipment outline stands off the face: in front of the indicators and the text. */
export const EQUIPMENT_OUTLINE_OFFSET = 0.0045;
/** How far a Component outline stands in front of the marker's front surface. */
export const COMPONENT_OUTLINE_STANDOFF = 0.001;
/** The longest arm of an Equipment corner bracket, in metres. */
export const BRACKET_MAX_LENGTH = 0.06;
/** The share of a side that each arm of a corner bracket takes, at most. */
export const BRACKET_SIDE_SHARE = 0.25;

export interface HighlightStyle {
  role: HighlightRole;
  colour: string;
  /** Equipment and Components: a full outline, or corner brackets. */
  shape: "outline" | "brackets";
  /** The pattern of the outline on Equipment and Components. */
  pattern: HighlightPattern;
  /** How far an Equipment outline lies outside the face's edges, in metres. */
  equipmentMargin: number;
  /** The side of a Component outline as a multiple of the marker edge. */
  componentScale: number;
  /** The world width of an outline's lines, in metres, and the least width, in pixels. */
  lineWidth: number;
  lineMinPixels: number;
  /** The world width of the band around a Link, in metres, and its least width, in pixels. */
  linkWidth: number;
  linkMinPixels: number;
  /** The pattern of the rails along a Link. */
  linkPattern: HighlightPattern;
}

export const SELECTED_STYLE: HighlightStyle = {
  role: "selected",
  colour: HIGHLIGHT_COLOURS.selected,
  shape: "outline",
  pattern: { kind: "solid" },
  equipmentMargin: 0.003,
  componentScale: 1.35,
  lineWidth: 0.004,
  lineMinPixels: 3,
  linkWidth: 0.022,
  linkMinPixels: 10,
  linkPattern: { kind: "solid" },
};

/**
 * The heavier Selected_Item highlight (hall-polish Requirement 43, criterion 3; decisions item 76):
 * the Selected_Item highlight with lines at least 6 pixels wide, which tells it apart without
 * colour from the Selected_Item highlight (3 pixels) and from the Focus_Outline (5 pixels, 20 mm
 * out), and rails of at least 5 pixels on a Link.
 */
export const SELECTED_HEAVY_STYLE: HighlightStyle = {
  ...SELECTED_STYLE,
  lineWidth: 0.008,
  lineMinPixels: 6,
  linkWidth: 0.034,
  linkMinPixels: 26,
};

export const SUMMARY_STYLE: HighlightStyle = {
  role: "summary",
  colour: HIGHLIGHT_COLOURS.summary,
  shape: "brackets",
  pattern: { kind: "solid" },
  equipmentMargin: 0.016,
  componentScale: 2.3,
  lineWidth: 0.004,
  lineMinPixels: 3,
  linkWidth: 0.05,
  linkMinPixels: 18,
  linkPattern: { kind: "dots" },
};

// The styles of hall-polish Requirement 10, criterion 4, told apart without colour perception:
// - the Selected_Item highlight: a solid outline of 3 pixels at least;
// - the Hover_Outline: a solid outline of half that width, 1.5 pixels, closer to the face than any
//   Association_Highlight;
// - the Focus_Outline: a solid outline of 5 pixels at least, outside every other highlight;
// - each Association_Highlight: groups of k + 1 dashes; the Health_Summary: corner brackets;
// - the See_Through_Outline (`seeThroughStyle`): long dashes, two thirds lit, at half the width of
//   the highlight that it continues behind whatever hides the Hall_Item (Req 13.10), a pattern
//   that no highlight in view uses;
// - the Change_Pulse: a dotted outline, grey, on Equipment only; `render-model/change-pulse.ts`
//   grows its margin over the pulse.

export const HOVER_STYLE: HighlightStyle = {
  role: "hover",
  colour: HIGHLIGHT_COLOURS.hover,
  shape: "outline",
  pattern: { kind: "solid" },
  equipmentMargin: 0.0055,
  componentScale: 1.5,
  lineWidth: 0.002,
  lineMinPixels: 1.5,
  linkWidth: 0.014,
  linkMinPixels: 6,
  linkPattern: { kind: "solid" },
};

export const FOCUS_STYLE: HighlightStyle = {
  role: "focus",
  colour: HIGHLIGHT_COLOURS.focus,
  shape: "outline",
  pattern: { kind: "solid" },
  equipmentMargin: 0.02,
  componentScale: 2.6,
  lineWidth: 0.007,
  lineMinPixels: 5,
  linkWidth: 0.058,
  linkMinPixels: 22,
  linkPattern: { kind: "solid" },
};

/** The Change_Pulse at its start; `render-model/change-pulse.ts` grows the margin from here. */
export const CHANGE_PULSE_STYLE: HighlightStyle = {
  role: "change-pulse",
  colour: HIGHLIGHT_COLOURS["change-pulse"],
  shape: "outline",
  pattern: { kind: "dots" },
  equipmentMargin: 0.024,
  componentScale: 2.9,
  lineWidth: 0.004,
  lineMinPixels: 3,
  linkWidth: 0.05,
  linkMinPixels: 18,
  linkPattern: { kind: "dots" },
};

/** The pattern of every See_Through_Outline. */
export const SEE_THROUGH_PATTERN: HighlightPattern = { kind: "dashes" };
/** The share of the in-view outline width that the See_Through_Outline takes. */
export const SEE_THROUGH_WIDTH_SHARE = 0.5;

/**
 * The See_Through_Outline of a highlight: the same geometry and colour, drawn behind whatever hides
 * the Hall_Item in long dashes at half the width (hall-polish Req 13.10; decisions item 7). The
 * corner brackets of the Health_Summary stay brackets.
 */
export function seeThroughStyle(inView: HighlightStyle): HighlightStyle {
  return {
    ...inView,
    role: "see-through",
    pattern: SEE_THROUGH_PATTERN,
    lineWidth: inView.lineWidth * SEE_THROUGH_WIDTH_SHARE,
    // Never under the least line width of Req 42.7, as the vertex shader takes it.
    lineMinPixels: Math.max(
      inView.lineMinPixels * SEE_THROUGH_WIDTH_SHARE,
      HIGHLIGHT_MIN_LINE_PIXELS,
    ),
    linkWidth: inView.linkWidth * SEE_THROUGH_WIDTH_SHARE,
    linkMinPixels: inView.linkMinPixels * SEE_THROUGH_WIDTH_SHARE,
    linkPattern: SEE_THROUGH_PATTERN,
  };
}

/** The Association_Highlight style of the k-th Association_Kind or Link_Kind (see the header). */
export function associationStyle(index: number): HighlightStyle {
  const step = index % 3;
  const pattern: HighlightPattern = { kind: "dash-groups", dashes: index + 1 };
  return {
    role: "association",
    colour: HIGHLIGHT_COLOURS.association,
    shape: "outline",
    pattern,
    equipmentMargin: 0.008 + 0.003 * step,
    componentScale: 1.65 + 0.2 * step,
    lineWidth: 0.003,
    lineMinPixels: 2,
    linkWidth: 0.032 + 0.006 * step,
    linkMinPixels: 13 + 2 * step,
    linkPattern: pattern,
  };
}

// ---- Segment data -----------------------------------------------------------------------------

/**
 * The floats of one segment: start (3), end (3), linear colour (3), pattern code (1), pattern units
 * along at the start and at the end (2), world width (1), least pixel width (1), hollow share (1),
 * the point of the Component_Draw_Distance test (3), and 1 when that test applies, else 0 (1),
 * the point before the start (3) and the point after the end (3) along the outline, bracket, or
 * route, each equal to the start or the end where the line ends there, so the Hall_Renderer joins
 * two lines at a shared point without a notch or an overlap (Req 42.8), and the box of the
 * Equipment item's own Rack, min (3) and max (3), for the own-Rack test of the
 * See_Through_Outline (Req 42.3), with min above max for a Component or a Link (`NO_OWN_RACK`).
 */
export const HIGHLIGHT_SEGMENT_STRIDE = 31;
export const HIGHLIGHT_OFFSETS = {
  start: 0,
  end: 3,
  color: 6,
  pattern: 9,
  along: 10,
  width: 12,
  minPixels: 13,
  hollow: 14,
  cullPoint: 15,
  cullFlag: 18,
  prev: 19,
  next: 22,
  boxMin: 25,
  boxMax: 28,
} as const;

/** The own-Rack box of a segment that has none: min above max. */
export const NO_OWN_RACK: Box3 = Object.freeze({
  min: Object.freeze({ x: 1, y: 1, z: 1 }),
  max: Object.freeze({ x: -1, y: -1, z: -1 }),
});

export type HighlightTarget = "equipment" | "component" | "link";

/** The highlight of one Hall_Item in one role. */
export interface HighlightInstance {
  key: ItemKey;
  target: HighlightTarget;
  role: HighlightRole;
  /** The Association_Kind or Link_Kind of an Association_Highlight; undefined otherwise. */
  kind: { name: KindName; category: AssociationCategory } | undefined;
  style: HighlightStyle;
  /** `HIGHLIGHT_SEGMENT_STRIDE` floats per segment. */
  segments: Float32Array;
}

export interface HighlightModel {
  instances: HighlightInstance[];
  /** The number of segments of all instances. */
  segmentCount: number;
}

export interface HighlightInput {
  state: DisplayedState;
  geometry: HallGeometry;
  declarations: readonly ExtensionDeclarationPublic[];
  /** The names of the Extensions whose View_Layer is on (design choice 28). */
  layersOn: ReadonlySet<string>;
  selection: Selection;
  /** `resolveAssociations(state, selection, layersOn, declarations)`. */
  associations: AssociationResult;
  /** `summaryHighlight(state, geometry, pick)`. */
  summary: HighlightSet;
  /**
   * The camera position of the frame: each Equipment highlight is drawn on the item's
   * Camera_Side_Face only (`cameraSideFace`; hall-polish Req 42.1, 42.2). Absent, on both faces.
   */
  eye?: Vec3;
  /**
   * Whether the Selected_Item takes the heavier Selected_Item highlight (`SELECTED_HEAVY_STYLE`;
   * hall-polish Req 43.2, 43.3), as `outlineFor` gives it.
   */
  heavySelection?: boolean;
}

/** What one Hall_Item's highlight is built from: no selection, association, or summary. */
export type ItemInput = Pick<HighlightInput, "state" | "geometry" | "declarations" | "layersOn">;

type PanelFaceName = "front" | "rear";

/**
 * The Hall_Item of a Hover_Outline or a Focus_Outline (hall-polish Req 10.1, 10.2): an Equipment
 * item with the face under the pointer or with keyboard focus, which alone takes the outline, or
 * a Component or a Link, which carries no face.
 */
export interface OutlineTarget {
  key: ItemKey;
  face?: PanelFaceName;
}

/** The Hall_Item under the pointer and the one with keyboard focus in the Hall_View, or null. */
export interface InteractionOutlines {
  hover: OutlineTarget | null;
  focus: OutlineTarget | null;
  /**
   * Whether Keyboard_Focus_Visible holds (hall-polish Req 43.1): the Focus_Outline and the
   * heavier Selected_Item highlight show only while it does; false when absent.
   */
  keyboardFocusVisible?: boolean;
}

export const NO_OUTLINES: InteractionOutlines = Object.freeze({ hover: null, focus: null });

/** Whether two `InteractionOutlines` name the same targets and Keyboard_Focus_Visible state. */
export function sameInteractionOutlines(a: InteractionOutlines, b: InteractionOutlines): boolean {
  return (
    sameOutlineTarget(a.hover, b.hover) &&
    sameOutlineTarget(a.focus, b.focus) &&
    (a.keyboardFocusVisible === true) === (b.keyboardFocusVisible === true)
  );
}

/**
 * Whether the Selected_Item takes the heavier Selected_Item highlight under `outlines`
 * (`outlineFor`; hall-polish Req 43.2, 43.3).
 */
export function heavySelectionOf(selection: Selection, outlines: InteractionOutlines): boolean {
  if (selection.kind !== "item") return false;
  return (
    outlineFor(
      selection.key as EntityKey,
      outlines.hover,
      outlines.focus,
      outlines.keyboardFocusVisible === true,
      selection,
    ) === "selected-heavy"
  );
}

/** Whether two outline targets name the same Hall_Item and face. */
export function sameOutlineTarget(a: OutlineTarget | null, b: OutlineTarget | null): boolean {
  if (a === null || b === null) return a === b;
  return a.key === b.key && a.face === b.face;
}

class SegmentWriter {
  readonly values: number[] = [];
  readonly #colour: [number, number, number];
  readonly #code: number;
  readonly #width: number;
  readonly #minPixels: number;
  readonly #hollow: number;
  readonly #cull: Vec3 | undefined;
  readonly #box: Box3;

  constructor(
    colour: string,
    pattern: HighlightPattern,
    width: number,
    minPixels: number,
    hollow: number,
    cull: Vec3 | undefined,
    box: Box3 = NO_OWN_RACK,
  ) {
    this.#colour = srgbHexToLinear(colour);
    this.#code = patternCode(pattern);
    this.#width = width;
    this.#minPixels = minPixels;
    this.#hollow = hollow;
    this.#cull = cull;
    this.#box = box;
  }

  /**
   * One segment from `a` to `b`, joined to the line from `prev` at `a` and to the line to `next`
   * at `b`; `prev` equal to `a`, or `next` equal to `b`, leaves that end free.
   */
  push(a: Vec3, b: Vec3, alongA: number, alongB: number, prev: Vec3 = a, next: Vec3 = b): void {
    const c = this.#cull;
    const { min, max } = this.#box;
    this.values.push(
      a.x,
      a.y,
      a.z,
      b.x,
      b.y,
      b.z,
      ...this.#colour,
      this.#code,
      alongA,
      alongB,
      this.#width,
      this.#minPixels,
      this.#hollow,
      c?.x ?? 0,
      c?.y ?? 0,
      c?.z ?? 0,
      c === undefined ? 0 : 1,
      prev.x,
      prev.y,
      prev.z,
      next.x,
      next.y,
      next.z,
      min.x,
      min.y,
      min.z,
      max.x,
      max.y,
      max.z,
    );
  }

  /**
   * The closed outline through the corners, with the pattern running on around it and each side
   * joined to its neighbours at the corners.
   */
  outline(corners: readonly Vec3[], unit: number): void {
    const n = corners.length;
    let along = 0;
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % n] as Vec3;
      const prev = corners[(i + n - 1) % n] as Vec3;
      const after = corners[(i + 2) % n] as Vec3;
      const next = along + distance3(a, b) / unit;
      this.push(a, b, along, next, prev, after);
      along = next;
    });
  }

  /**
   * Two arms at each corner, along its two sides, of `arm` metres each, joined to each other at
   * the corner and free at their other ends.
   */
  brackets(corners: readonly Vec3[], arm: number, unit: number): void {
    corners.forEach((corner, i) => {
      const n = corners.length;
      const ends: Vec3[] = [];
      for (const other of [corners[(i + 1) % n], corners[(i + n - 1) % n]] as Vec3[]) {
        const side = distance3(corner, other);
        if (side <= 0) continue;
        const t = Math.min(arm, side / 2) / side;
        ends.push(add3(corner, scale3(sub3(other, corner), t)));
      }
      ends.forEach((end, k) => {
        const partner = ends.length === 2 ? (ends[1 - k] as Vec3) : corner;
        this.push(corner, end, 0, distance3(corner, end) / unit, partner, end);
      });
    });
  }

  /** The polyline, with the pattern running on across its bends, joined at each bend. */
  polyline(points: readonly Vec3[], unit: number): void {
    let along = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1] as Vec3;
      const b = points[i] as Vec3;
      const prev = i >= 2 ? (points[i - 2] as Vec3) : a;
      const after = i + 1 < points.length ? (points[i + 1] as Vec3) : b;
      const next = along + distance3(a, b) / unit;
      this.push(a, b, along, next, prev, after);
      along = next;
    }
  }
}

/** The corners of the rectangle about `center`, in reading order: top left, top right, bottom right, bottom left. */
function rectangle(center: Vec3, right: Vec3, up: Vec3, halfWidth: number, halfHeight: number) {
  const at = (u: number, v: number) => add3(add3(center, scale3(right, u)), scale3(up, v));
  return [
    at(-halfWidth, halfHeight),
    at(halfWidth, halfHeight),
    at(halfWidth, -halfHeight),
    at(-halfWidth, -halfHeight),
  ];
}

// ---- Kinds and View_Layers ------------------------------------------------------------------

interface KindIndex {
  /** Whether the kind is shown under the View_Layers; a kind no declaration names always is. */
  shown(category: "component" | AssociationCategory, kind: KindName): boolean;
  /** The position of the Association_Kind or Link_Kind in declaration order, or undefined. */
  rank(category: AssociationCategory, kind: KindName): number | undefined;
  declaredCount: number;
}

function slot(category: string, kind: KindName): string {
  return `${category}\u0000${kind}`;
}

function indexKinds(
  declarations: readonly ExtensionDeclarationPublic[],
  layersOn: ReadonlySet<string>,
): KindIndex {
  const on = new Map<string, boolean>();
  const ranks = new Map<string, number>();
  for (const decl of declarations) {
    const shown = decl.viewLayer === undefined || layersOn.has(decl.name);
    for (const kind of decl.componentKinds) {
      if (!on.has(slot("component", kind.name))) on.set(slot("component", kind.name), shown);
    }
    for (const [category, kinds] of [
      ["association", decl.associationKinds],
      ["link", decl.linkKinds],
    ] as const) {
      for (const kind of kinds) {
        const id = slot(category, kind.name);
        if (on.has(id)) continue;
        on.set(id, shown);
        ranks.set(id, ranks.size);
      }
    }
  }
  return {
    shown: (category, kind) => on.get(slot(category, kind)) ?? true,
    rank: (category, kind) => ranks.get(slot(category, kind)),
    declaredCount: ranks.size,
  };
}

// ---- Builders ---------------------------------------------------------------------------------

/** What the Hall_Renderer draws the item as, or undefined when it draws nothing for it. */
function targetOf(state: DisplayedState, key: ItemKey): HighlightTarget | undefined {
  if (state.entities.has(key as EntityKey)) {
    return isEquipmentResolved(state, key as EntityKey) ? "equipment" : undefined;
  }
  if (state.components.has(key as ComponentKey)) return "component";
  if (state.links.has(key as LinkKey)) return "link";
  return undefined;
}

function equipmentSegments(
  input: Pick<HighlightInput, "geometry">,
  key: EntityKey,
  style: HighlightStyle,
  only: PanelFaceName | undefined = undefined,
): number[] | undefined {
  const equipment = input.geometry.equipment.get(key);
  if (equipment === undefined) return undefined;
  const writer = new SegmentWriter(
    style.colour,
    style.pattern,
    style.lineWidth,
    style.lineMinPixels,
    0,
    undefined,
    input.geometry.racks.get(equipment.rack)?.box ?? NO_OWN_RACK,
  );
  const faces =
    only === "front"
      ? [equipment.frontFace]
      : only === "rear"
        ? [equipment.rearFace]
        : [equipment.frontFace, equipment.rearFace];
  for (const face of faces) {
    const halfWidth = face.width / 2 + style.equipmentMargin;
    const halfHeight = face.height / 2 + style.equipmentMargin;
    const center = add3(face.center, scale3(face.normal, EQUIPMENT_OUTLINE_OFFSET));
    const corners = rectangle(center, face.right, face.up, halfWidth, halfHeight);
    if (style.shape === "outline") {
      writer.outline(corners, PATTERN_UNIT);
    } else {
      const arm = Math.min(BRACKET_MAX_LENGTH, BRACKET_SIDE_SHARE * 2 * halfHeight);
      writer.brackets(corners, arm, PATTERN_UNIT);
    }
  }
  return writer.values;
}

function componentSegments(
  input: ItemInput,
  key: ComponentKey,
  style: HighlightStyle,
  kinds: KindIndex,
): number[] | undefined {
  const { state, geometry } = input;
  const component = state.components.get(key);
  if (component === undefined || !kinds.shown("component", component.kind)) return undefined;
  if (!isEquipmentResolved(state, component.entityKey)) return undefined;
  const placed = componentFace(geometry, state, key);
  const cell = componentCell(geometry, state, key);
  if (placed === undefined || cell === undefined) return undefined;
  const { face } = placed;
  const area = componentArea(geometry, placed.equipment, placed.panelFace);
  if (area === undefined) return undefined;
  const position = cellPoint(area, cell);
  const side = markerSize(area, cell) * style.componentScale;
  const center = add3(position, scale3(face.normal, MARKER_DEPTH / 2 + COMPONENT_OUTLINE_STANDOFF));
  const writer = new SegmentWriter(
    style.colour,
    style.pattern,
    style.lineWidth,
    style.lineMinPixels,
    0,
    position,
  );
  const corners = rectangle(center, face.right, face.up, side / 2, side / 2);
  const unit = side / COMPONENT_SIDE_UNITS;
  if (style.shape === "outline") writer.outline(corners, unit);
  else writer.brackets(corners, side * BRACKET_SIDE_SHARE, unit);
  return writer.values;
}

function linkSegments(
  input: ItemInput,
  key: LinkKey,
  style: HighlightStyle,
  kinds: KindIndex,
): number[] | undefined {
  const { state, geometry } = input;
  const link = state.links.get(key);
  if (link === undefined || !kinds.shown("link", link.kind) || !isLinkResolved(state, key)) {
    return undefined;
  }
  const kind = linkKindOf(input.declarations, link.kind) ?? { route: "overhead-trays" as const };
  const route = routeLink(geometry, state, link, kind);
  if (route === undefined) return undefined;
  const writer = new SegmentWriter(
    style.colour,
    style.linkPattern,
    style.linkWidth,
    style.linkMinPixels,
    LINK_HOLLOW_SHARE,
    undefined,
  );
  writer.polyline(route, PATTERN_UNIT);
  return writer.values;
}

/** The highlight of one Hall_Item in one style, or undefined when nothing is drawn for it. */
export function highlightInstance(
  input: HighlightInput,
  key: ItemKey,
  style: HighlightStyle,
  kind: HighlightInstance["kind"] = undefined,
): HighlightInstance | undefined {
  const kinds = indexKinds(input.declarations, input.layersOn);
  return instanceWith(input, key, style, kind, kinds);
}

function instanceWith(
  input: ItemInput,
  key: ItemKey,
  style: HighlightStyle,
  kind: HighlightInstance["kind"],
  kinds: KindIndex,
  face: PanelFaceName | undefined = undefined,
): HighlightInstance | undefined {
  const target = targetOf(input.state, key);
  let values: number[] | undefined;
  switch (target) {
    case "equipment":
      values = equipmentSegments(input, key as EntityKey, style, face);
      break;
    case "component":
      values = componentSegments(input, key as ComponentKey, style, kinds);
      break;
    case "link":
      values = linkSegments(input, key as LinkKey, style, kinds);
      break;
    case undefined:
      return undefined;
  }
  if (values === undefined || values.length === 0) return undefined;
  return { key, target, role: style.role, kind, style, segments: Float32Array.from(values) };
}

/**
 * Every highlight of the frame: the Health_Summary highlight first, then the Association_Highlight
 * of each group of the association result in its order, then the Selected_Item highlight, each
 * only where the Hall_Renderer draws its Hall_Item (see the file header).
 */
export function buildHighlights(input: HighlightInput): HighlightModel {
  const kinds = indexKinds(input.declarations, input.layersOn);
  const instances: HighlightInstance[] = [];
  const add = (instance: HighlightInstance | undefined) => {
    if (instance !== undefined) instances.push(instance);
  };

  // Each Equipment highlight lies on the item's Camera_Side_Face only (hall-polish Req 42.1, 42.2).
  const eye = input.eye;
  const faceOf = (key: ItemKey): PanelFaceName | undefined => {
    if (eye === undefined) return undefined;
    const equipment = input.geometry.equipment.get(key as EntityKey);
    return equipment === undefined ? undefined : cameraSideFace(equipment, eye);
  };
  const on = (key: ItemKey, style: HighlightStyle, kind: HighlightInstance["kind"] = undefined) =>
    instanceWith(input, key, style, kind, kinds, faceOf(key));

  for (const key of input.summary.equipment) add(on(key, SUMMARY_STYLE));
  for (const key of input.summary.links) {
    add(instanceWith(input, key, SUMMARY_STYLE, undefined, kinds));
  }

  let undeclared = kinds.declaredCount;
  const undeclaredRanks = new Map<string, number>();
  for (const group of input.associations.groups) {
    if (!kinds.shown(group.category, group.kind)) continue;
    let rank = kinds.rank(group.category, group.kind);
    if (rank === undefined) {
      const id = slot(group.category, group.kind);
      rank = undeclaredRanks.get(id) ?? undeclared++;
      undeclaredRanks.set(id, rank);
    }
    const style = associationStyle(rank);
    const kind = { name: group.kind, category: group.category };
    for (const member of group.members) add(on(member, style, kind));
  }

  if (input.selection.kind === "item") {
    const style = input.heavySelection === true ? SELECTED_HEAVY_STYLE : SELECTED_STYLE;
    add(on(input.selection.key, style));
  }

  let segmentCount = 0;
  for (const instance of instances) {
    segmentCount += instance.segments.length / HIGHLIGHT_SEGMENT_STRIDE;
  }
  return { instances, segmentCount };
}

/**
 * The Hover_Outline on the Hall_Item under the pointer and the Focus_Outline on the one with
 * keyboard focus (hall-polish Req 10.1 to 10.4), in `HOVER_STYLE` and `FOCUS_STYLE`: on an
 * Equipment item, around the one face that is hovered or focused; each only where the
 * Hall_Renderer draws its Hall_Item, as every other highlight. Both carry the dark rim of every
 * highlight line (Req 10.3). Kept apart from `buildHighlights` so that a hover, which can change
 * every frame, rebuilds only these two instances.
 *
 * The Focus_Outline shows only while Keyboard_Focus_Visible holds (Req 10.2, 43.1). On an
 * Equipment item each shows only where `outlineFor` gives it under `selection`, so each item
 * carries one outline (Req 43.2): the Selected_Item takes its own highlight from
 * `buildHighlights` and no Hover_Outline or Focus_Outline here.
 */
export function buildOutlines(
  input: ItemInput,
  outlines: InteractionOutlines,
  selection: Selection = { kind: "none" },
): HighlightModel {
  const kinds = indexKinds(input.declarations, input.layersOn);
  const instances: HighlightInstance[] = [];
  const visible = outlines.keyboardFocusVisible === true;
  for (const [target, style, outline] of [
    [outlines.hover, HOVER_STYLE, "hover"],
    [visible ? outlines.focus : null, FOCUS_STYLE, "focus"],
  ] as const) {
    if (target === null) continue;
    if (
      targetOf(input.state, target.key) === "equipment" &&
      outlineFor(target.key as EntityKey, outlines.hover, outlines.focus, visible, selection) !==
        outline
    ) {
      continue;
    }
    const instance = instanceWith(input, target.key, style, undefined, kinds, target.face);
    if (instance !== undefined) instances.push(instance);
  }
  return { instances, segmentCount: countSegments(instances) };
}

/**
 * The Change_Pulse on both faces of each Equipment item of `keys` (hall-polish Req 16.1 to 16.3),
 * in `style`, which is `CHANGE_PULSE_STYLE` with the margin of the pulse's current frame; only
 * where the Hall_Renderer draws the Equipment item.
 */
export function buildPulses(
  input: ItemInput,
  keys: Iterable<EntityKey>,
  style: HighlightStyle = CHANGE_PULSE_STYLE,
): HighlightModel {
  const kinds = indexKinds(input.declarations, input.layersOn);
  const instances: HighlightInstance[] = [];
  for (const key of keys) {
    if (targetOf(input.state, key) !== "equipment") continue;
    const instance = instanceWith(input, key, style, undefined, kinds);
    if (instance !== undefined) instances.push(instance);
  }
  return { instances, segmentCount: countSegments(instances) };
}

/** The instances of `a` followed by those of `b`, in one model. */
export function concatHighlights(a: HighlightModel, b: HighlightModel): HighlightModel {
  if (b.instances.length === 0) return a;
  if (a.instances.length === 0) return b;
  return {
    instances: [...a.instances, ...b.instances],
    segmentCount: a.segmentCount + b.segmentCount,
  };
}

function countSegments(instances: readonly HighlightInstance[]): number {
  let count = 0;
  for (const instance of instances) count += instance.segments.length / HIGHLIGHT_SEGMENT_STRIDE;
  return count;
}

/**
 * The segments of all instances in one array of `HIGHLIGHT_SEGMENT_STRIDE` floats per segment,
 * written into `target` from its start when it is long enough, else into a new array.
 */
export function highlightSegmentArray(model: HighlightModel, target?: Float32Array): Float32Array {
  const length = model.segmentCount * HIGHLIGHT_SEGMENT_STRIDE;
  const out = target !== undefined && target.length >= length ? target : new Float32Array(length);
  let offset = 0;
  for (const instance of model.instances) {
    out.set(instance.segments, offset);
    offset += instance.segments.length;
  }
  return out;
}
