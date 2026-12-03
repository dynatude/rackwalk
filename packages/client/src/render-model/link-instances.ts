// The instance data of the drawn Links (hall-view tasks.md, task 15.4; design choices 5 and 16;
// Requirement 3, criterion 17; Requirement 10, criteria 6 to 10). Pure: no `three`, no DOM (design
// choice 3). `renderer/link-layer.ts` uploads what this module computes.
//
// Each Link of `visibleLinkRoutes` becomes one instance along its route through the Cable_Trays
// (`routeLink`), drawn in one of three styles:
// - `ribbon`: a Link_Kind whose appearance the Rackwalk_Client provides, while the
//   Reduced_Detail_Mode is inactive, is a ribbon 6 mm wide, or as wide as its appearance's
//   `widthBy` gives, and never thinner than 1.5 px (Requirement 10, criterion 9);
// - `plain-line`: a Link_Kind without an appearance is a plain line of a constant 1.5 px, labelled
//   with the Link_Kind's name in the tooltip (Requirement 10, criterion 10; the tooltip is
//   `panels/tooltip-content.ts`);
// - `pixel-line`: every Link while the Reduced_Detail_Mode is active is a single-pixel line along
//   its route (design choice 16).
// The Link's Health_State shows in its colour (`HEALTH_COLOURS`) and in a dash pattern of its own
// (`LINK_HEALTH_PATTERNS`), so the Health_States differ without colour perception in every style
// (Requirement 3, criterion 17). Each Link's colour is scaled by a brightness factor in
// [0.85, 1.15] from a hash of its key, with the hue kept, in every draw style, so a bundle of Links
// of one Health_State does not read as one slab (hall-polish Requirement 8, criteria 5 and 11;
// decisions item 4).
//
// The down-dash (network-topology design choice 12; Requirement 10, criteria 6 and 7; decisions
// item 29): a Link whose appearance gives a `downField` is cut into long runs with long gaps
// (`LINK_DOWN_DASH`) while either connected Component reports the field's value, and is drawn
// whole otherwise. The Health_State pattern starts again at the start of each run, so each of the
// four Health_State patterns, dashed or solid, is a drawing of its own (`linkPatternLit`). The
// down-dash cuts the Link's own line, while the highlights lie as rails beside it
// (`highlight-instances.ts`), and its runs and gaps are longer than any dash or gap of the rails.
// While the Reduced_Detail_Mode draws every Link as a single-pixel line, the down-dash is dropped
// and the Health_State pattern alone shows.
//
// Width and tier cue (hall-polish Requirement 8, criteria 7 to 9; task 9.5): a ribbon takes its
// world width from its appearance's `widthBy` over a numeric field of the Link, else
// `LINK_RIBBON_WIDTH`, and is never thinner than `LINK_MIN_PIXEL_WIDTH`; it carries the tier cue
// where its appearance's `tierCue` names the Equipment appearances at both of its ends, drawn as
// the sleeve bands of `LINK_TIER_SLEEVE`. Both are kind-free, and both are dropped while the
// Reduced_Detail_Mode is active (criterion 11).
//
// Beads (network-topology design choice 22): a ribbon whose appearance gives `beads` carries round
// beads centred on its line every `spacing` metres, `radius` times its half width, lit only where
// the line is lit (`linkBeadLit`); dropped while the Reduced_Detail_Mode is active.
//
// Shading (criterion 6): a Link at least 3 px wide is darkened across its width toward its edges
// (`linkShade`, `LINK_SHADE`); while the Reduced_Detail_Mode is active the Link layer draws each
// Link as a `pixel-line` with its brightness and Health_State pattern and no shading, width, or
// tier cue (criterion 11).
//
// Dash length (criterion 10; decisions item 3): the Link layer lengthens the whole drawing of a
// Link, its Health_State pattern, down-dash, and sleeve bands together, by `linkPatternScale` at
// each fragment's pixels per metre, so each dash and gap is at least `LINK_MIN_DASH_PIXELS` long.
//
// A Link is drawn as one segment per pair of consecutive route points. Each segment carries the
// distance along the route at both of its ends, so a dash pattern runs on across the bends.
//
// Incremental rebuild (task 15.6): `buildLinkInstances` reuses the previous instance of each key
// that the change set does not name while its route points, Link record, Health_State entry, and
// the records of its two connected Components are the same objects as before and the context is
// unchanged, as `component-instances.ts` does. A changed Component record therefore rebuilds the
// Links that end at it, so a down-dash follows the Component's field value.
import type {
  ExtensionDeclarationPublic,
  FieldValue,
  HealthEntry,
  HealthState,
  ItemKey,
  KindName,
  Link,
  LinkKey,
  LinkKindPublic,
  WireComponent,
} from "@rackwalk/contract";
import { distance3, type Vec3 } from "../geometry/vec.js";
import { linkHealth } from "../health/displayed-health.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import type { DisplayedState } from "../state/displayed-state.js";
import {
  type AppearanceRegistry,
  type DownField,
  type LinkBeads,
  linkHasTierCue,
  linkWidthOf,
  type ResolvedAppearance,
  resolveAppearance,
} from "./appearances.js";
import { type DimSource, dimFactorOfLinear, frameFrontLuminance, isDimmed } from "./dim.js";
import type { OverheadDim } from "./overhead-dim.js";

// ---- Widths -----------------------------------------------------------------------------------

/** The world width of a ribbon, in metres. */
export const LINK_RIBBON_WIDTH = 0.006;
/** The narrowest a ribbon is drawn, in pixels. */
export const LINK_MIN_PIXEL_WIDTH = 1.5;
/** The constant width of a plain line, in pixels. */
export const PLAIN_LINE_PIXEL_WIDTH = 1.5;
/** The width of a line while the Reduced_Detail_Mode is active, in pixels. */
export const REDUCED_DETAIL_LINE_PIXEL_WIDTH = 1;

// ---- Health_State patterns --------------------------------------------------------------------

export type LinkPatternName = "solid" | "long-dash" | "dash-dot" | "dotted";

/**
 * A dash pattern along a Link, in metres along the route: on, off, on, off, repeated. A pattern
 * with no off length is solid.
 */
export interface LinkPattern {
  name: LinkPatternName;
  /** The index of the pattern in the shader's pattern table. */
  index: number;
  dashes: readonly [on1: number, off1: number, on2: number, off2: number];
}

/** The dash pattern of each Health_State (Requirement 3, criterion 17). */
export const LINK_HEALTH_PATTERNS: Readonly<Record<HealthState, LinkPattern>> = {
  Healthy: { name: "solid", index: 0, dashes: [1, 0, 0, 0] },
  Degraded: { name: "long-dash", index: 1, dashes: [0.12, 0.06, 0, 0] },
  Critical: { name: "dash-dot", index: 2, dashes: [0.1, 0.04, 0.02, 0.04] },
  Unknown: { name: "dotted", index: 3, dashes: [0.015, 0.03, 0, 0] },
};

/** The patterns in index order, for the shader's pattern table. */
export const LINK_PATTERN_TABLE: readonly LinkPattern[] = Object.values(LINK_HEALTH_PATTERNS).sort(
  (a, b) => a.index - b.index,
);

/**
 * The down-dash, in metres along the route: runs of `on` drawn with the Health_State pattern,
 * then gaps of `off` (network-topology design choice 12). A run of 0.36 m holds whole periods of
 * every Health_State pattern, so each run ends on a whole dash, and the gap of 0.12 m is longer
 * than every gap of the Health_State patterns (at most 0.06 m) and of the highlight rails (at
 * most 0.07 m), so the down-dash reads as a gap of its own.
 */
export const LINK_DOWN_DASH = { on: 0.36, off: 0.12 } as const;

const floorMod = (a: number, b: number): number => a - b * Math.floor(a / b);

/**
 * Whether a Link drawn with the Health_State `pattern`, with or without the down-dash, is drawn at
 * `along` metres along its route; `LINK_PATTERN_GLSL` agrees.
 */
export function linkPatternLit(pattern: LinkPattern, dashed: boolean, along: number): boolean {
  let t = along;
  if (dashed) {
    t = floorMod(along, LINK_DOWN_DASH.on + LINK_DOWN_DASH.off);
    if (t >= LINK_DOWN_DASH.on) return false;
  }
  const [on1, off1, on2, off2] = pattern.dashes;
  if (off1 + off2 <= 0) return true;
  const u = floorMod(t, on1 + off1 + on2 + off2);
  return u < on1 || (u >= on1 + off1 && u < on1 + off1 + on2);
}

const glslFloat = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/**
 * GLSL: `bool linkPatternLit(vec4 dashes, float dashed, float along)`, as `linkPatternLit`, with
 * the Health_State pattern's dashes and 1 for a dashed Link, else 0.
 */
export const LINK_PATTERN_GLSL = /* glsl */ `
float linkMod(float a, float b) {
  return a - b * floor(a / b);
}
bool linkPatternLit(vec4 p, float dashed, float along) {
  float t = along;
  if (dashed > 0.5) {
    t = linkMod(along, ${glslFloat(LINK_DOWN_DASH.on + LINK_DOWN_DASH.off)});
    if (t >= ${glslFloat(LINK_DOWN_DASH.on)}) return false;
  }
  if (p.y + p.w <= 0.0) return true;
  float u = linkMod(t, p.x + p.y + p.z + p.w);
  return u < p.x || (u >= p.x + p.y && u < p.x + p.y + p.z);
}
`;

// ---- Tier cue ---------------------------------------------------------------------------------

/**
 * The sleeve bands of the tier cue (hall-polish Requirement 8, criteria 8 and 9), in metres along
 * the route: a band of `band` every `spacing`, where the Link is widened on both sides by
 * `flankRatio` of its drawn width, and by at least `minFlankPixels`. The bands widen the line,
 * while the Health_State patterns and the down-dash cut it and the highlight rails run beside it
 * along its whole length, so the cue differs from all of them. The core of the line inside a band
 * keeps its Health_State pattern. On a Link with the down-dash, a band is drawn only where it lies
 * wholly inside a run: a band that a gap would cut is left out whole (user decision), so no band
 * is drawn in a gap and no band is cut into pieces shorter than `band`.
 */
export const LINK_TIER_SLEEVE = {
  spacing: 0.5,
  band: 0.03,
  flankRatio: 0.5,
  minFlankPixels: 1,
} as const;

/**
 * Slack, in metres, for rounding where a band starts on a multiple of the down-dash period. It is
 * wide enough for 32-bit floats along a route of a few hundred metres, and far below the 0.01 m
 * by which the band starts that `LINK_TIER_SLEEVE` and `LINK_DOWN_DASH` give miss the end of a run.
 */
const SLEEVE_EPSILON = 1e-4;

/**
 * Whether the sleeve flanks of a Link with the tier cue are drawn at `along` metres along its
 * route; `LINK_SLEEVE_GLSL` agrees. On a dashed Link, the band holding `along` is drawn only
 * where the whole band lies inside a run of the down-dash.
 */
export function linkSleeveLit(dashed: boolean, along: number): boolean {
  const { spacing, band } = LINK_TIER_SLEEVE;
  const start = spacing * Math.floor(along / spacing);
  if (along - start >= band) return false;
  if (!dashed) return true;
  const period = LINK_DOWN_DASH.on + LINK_DOWN_DASH.off;
  const offset = floorMod(start, period);
  // A band starting within rounding of a period's end starts the next run.
  const t = period - offset < SLEEVE_EPSILON ? 0 : offset;
  return t + band <= LINK_DOWN_DASH.on + SLEEVE_EPSILON;
}

// ---- Beads (network-topology design choice 22) ------------------------------------------------

/**
 * Whether the bead of a Link with `beads` covers the point at `along` metres along its route and
 * `side` metres from its centre line, the ribbon's half width being `halfWidth` metres; and the
 * line itself is lit there (`linkPatternLit`), so a bead is cut by the down-dash and by the
 * Health_State pattern as the line is. Bead centres sit at `spacing / 2 + k · spacing`; a bead's
 * radius is `radius · halfWidth`. `LINK_BEAD_GLSL` agrees.
 */
export function linkBeadLit(
  pattern: LinkPattern,
  dashed: boolean,
  spacing: number,
  radius: number,
  along: number,
  side: number,
  halfWidth: number,
): boolean {
  if (!(spacing > 0)) return false;
  const centre = spacing * (Math.floor(along / spacing) + 0.5);
  const r = radius * halfWidth;
  const d = along - centre;
  if (d * d + side * side > r * r) return false;
  return linkPatternLit(pattern, dashed, along);
}

/**
 * GLSL: `bool linkBeadLit(vec4 p, float dashed, float spacing, float radius, float along,
 * float side, float halfWidth)`, as `linkBeadLit`. Needs `LINK_PATTERN_GLSL`.
 */
export const LINK_BEAD_GLSL = /* glsl */ `
bool linkBeadLit(vec4 p, float dashed, float spacing, float radius, float along, float side, float halfWidth) {
  if (spacing <= 0.0) return false;
  float centre = spacing * (floor(along / spacing) + 0.5);
  float r = radius * halfWidth;
  float d = along - centre;
  if (d * d + side * side > r * r) return false;
  return linkPatternLit(p, dashed, along);
}
`;

// ---- Dash length on screen (decisions item 3) -------------------------------------------------

/** The shortest that a dash or a gap of a Link pattern is drawn, in pixels (Req 8.10). */
export const LINK_MIN_DASH_PIXELS = 3;

/**
 * The shortest dash or gap, in metres, of the drawing of a Link: its Health_State pattern, the
 * down-dash where `dashed`, and the sleeve bands where `tier`; `Infinity` for a solid Link without
 * either.
 */
export function linkShortestDash(pattern: LinkPattern, dashed: boolean, tier: boolean): number {
  const lengths: number[] = [];
  const [on1, off1, on2, off2] = pattern.dashes;
  if (off1 + off2 > 0) lengths.push(on1, off1, on2, off2);
  if (dashed) lengths.push(LINK_DOWN_DASH.on, LINK_DOWN_DASH.off);
  if (tier) lengths.push(LINK_TIER_SLEEVE.band, LINK_TIER_SLEEVE.spacing - LINK_TIER_SLEEVE.band);
  return Math.min(Infinity, ...lengths.filter((n) => n > 0));
}

/**
 * The factor by which the whole drawing of a Link is lengthened where it lies at
 * `pixelsPerMetre`, so that each dash and gap of `shortest` metres or longer is at least
 * `LINK_MIN_DASH_PIXELS` long (hall-polish Requirement 8, criterion 10; decisions item 3): 1 where
 * the lengths in metres already give that, else the least power of two that does. Powers of two
 * keep the pattern steady while the camera moves, changing only where the needed factor passes
 * one; `LINK_PATTERN_SCALE_GLSL` agrees.
 */
export function linkPatternScale(shortest: number, pixelsPerMetre: number): number {
  if (!(shortest > 0) || !Number.isFinite(shortest) || !(pixelsPerMetre > 0)) return 1;
  const needed = LINK_MIN_DASH_PIXELS / (shortest * pixelsPerMetre);
  return needed <= 1 ? 1 : 2 ** Math.ceil(Math.log2(needed));
}

/**
 * GLSL: `float linkPatternScale(float shortest, float pixelsPerMetre)`, as `linkPatternScale`,
 * with 0 for a Link without dashes; and `bool linkSleeveLit(float dashed, float along)`, as
 * `linkSleeveLit`. Needs `linkMod` from `LINK_PATTERN_GLSL`.
 */
export const LINK_SLEEVE_GLSL = /* glsl */ `
float linkPatternScale(float shortest, float pixelsPerMetre) {
  if (shortest <= 0.0 || pixelsPerMetre <= 0.0) return 1.0;
  float needed = ${glslFloat(LINK_MIN_DASH_PIXELS)} / (shortest * pixelsPerMetre);
  return needed <= 1.0 ? 1.0 : exp2(ceil(log2(needed)));
}
bool linkSleeveLit(float dashed, float along) {
  float start = ${glslFloat(LINK_TIER_SLEEVE.spacing)} * floor(along / ${glslFloat(LINK_TIER_SLEEVE.spacing)});
  if (along - start >= ${glslFloat(LINK_TIER_SLEEVE.band)}) return false;
  if (dashed < 0.5) return true;
  float period = ${glslFloat(LINK_DOWN_DASH.on + LINK_DOWN_DASH.off)};
  float offset = linkMod(start, period);
  float t = period - offset < ${glslFloat(SLEEVE_EPSILON)} ? 0.0 : offset;
  return t + ${glslFloat(LINK_TIER_SLEEVE.band)} <= ${glslFloat(LINK_DOWN_DASH.on)} + ${glslFloat(SLEEVE_EPSILON)};
}
`;

// ---- Shading across a Link (hall-polish Requirement 8, criterion 6) ----------------------------

/**
 * The shading across a Link: a Link drawn at least `minPixelWidth` wide is darkened toward its
 * edges, its colour scaled by 1 at the centre and by `edge` at the outermost pixel, so the edge
 * luminance is 65 percent of the centre's (criterion 6 asks 55 to 80). Scaling linear RGB by one
 * factor scales the luminance by that factor and keeps the hue. Not drawn while the
 * Reduced_Detail_Mode is active (criterion 11).
 */
export const LINK_SHADE = { edge: 0.65, minPixelWidth: 3 } as const;

/**
 * The factor by which the colour of a Link whose core is `corePixels` wide on each side of its
 * centre line is scaled at `sidePixels` from that line; `LINK_SHADE_GLSL` agrees. The factor falls
 * as 1 − (1 − edge)·s², with s from 0 at the centre to 1 at the centre of the outermost pixel,
 * half a pixel inside the edge, and is 1 for a Link narrower than `LINK_SHADE.minPixelWidth` or
 * while `shading` is off.
 */
export function linkShade(sidePixels: number, corePixels: number, shading = true): number {
  if (!shading || 2 * corePixels < LINK_SHADE.minPixelWidth) return 1;
  const s = Math.min(1, Math.abs(sidePixels) / Math.max(corePixels - 0.5, 0.5));
  return 1 - (1 - LINK_SHADE.edge) * s * s;
}

/** GLSL: `float linkShade(float sidePixels, float corePixels, float shading)`, as `linkShade`. */
export const LINK_SHADE_GLSL = /* glsl */ `
float linkShade(float sidePixels, float corePixels, float shading) {
  if (shading < 0.5 || 2.0 * corePixels < ${glslFloat(LINK_SHADE.minPixelWidth)}) return 1.0;
  float s = min(1.0, abs(sidePixels) / max(corePixels - 0.5, 0.5));
  return 1.0 - ${glslFloat(Number((1 - LINK_SHADE.edge).toFixed(6)))} * s * s;
}
`;

/** Whether the value that a Component reports equals the `downField` value. */
function sameFieldValue(a: FieldValue | undefined, b: FieldValue): boolean {
  if (a === undefined) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => value === b[i])
    );
  }
  return a === b;
}

/**
 * Whether the Link is dashed: its appearance gives a `downField`, either connected Component
 * reports the field's value, and the Reduced_Detail_Mode is inactive (decisions item 29).
 */
export function linkDashed(
  downField: DownField | undefined,
  endpoints: readonly (WireComponent | undefined)[],
  reducedDetail: boolean,
): boolean {
  if (downField === undefined || reducedDetail) return false;
  return endpoints.some(
    (component) =>
      component !== undefined && sameFieldValue(component.fields[downField.field], downField.value),
  );
}

// ---- Brightness per Link ----------------------------------------------------------------------

/** The range of the brightness factor of a Link (hall-polish Requirement 8, criterion 5). */
export const LINK_BRIGHTNESS_RANGE = { min: 0.85, max: 1.15 } as const;

/** FNV-1a, 32 bits, over the UTF-16 code units of `text`. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * The brightness factor of the Link with `key`, in `LINK_BRIGHTNESS_RANGE`, from a hash of the key
 * alone, so a Link keeps its brightness across rebuilds and other Links (hall-polish Requirement 8,
 * criterion 5; decisions item 4).
 */
export function linkBrightness(key: LinkKey): number {
  const { min, max } = LINK_BRIGHTNESS_RANGE;
  return min + (max - min) * (fnv1a(key) / 0xffffffff);
}

/**
 * The linear RGB of the `#rrggbb` colour with its brightness scaled by `factor`, the hue kept: all
 * three channels are scaled by one number, so their ratios stay. Where a channel would pass 1, the
 * scale is lowered to bring that channel to exactly 1 instead of clipping one channel alone, which
 * would turn the hue.
 */
export function scaledLinearColour(hex: string, factor: number): [number, number, number] {
  const linear = srgbHexToLinear(hex);
  const peak = Math.max(...linear);
  const scale = peak > 0 ? Math.min(factor, 1 / peak) : factor;
  return [linear[0] * scale, linear[1] * scale, linear[2] * scale];
}

// ---- Instances --------------------------------------------------------------------------------

export type LinkDrawStyle = "ribbon" | "plain-line" | "pixel-line";

export interface LinkInstanceContext {
  /** The public Extension_Declarations of the Data_Hall list. */
  declarations: readonly ExtensionDeclarationPublic[];
  registry: AppearanceRegistry;
  /** Whether the Reduced_Detail_Mode is active (design choice 16). */
  reducedDetail: boolean;
}

/**
 * The floats of one segment: start (3), end (3), linear colour (3), pattern index (1), distance
 * along the route at the start and at the end (2), world width (1), least pixel width (1), 1
 * when the Link is dashed, else 0 (1), 1 when the Link carries the tier cue, else 0 (1), and the
 * shortest dash or gap of its drawing in metres, 0 for none (`linkShortestDash`) (1), the bead
 * spacing in metres, 0 for none (1), and the bead radius as a multiple of the ribbon's half width
 * (1) (network-topology design choice 22).
 */
export const LINK_SEGMENT_STRIDE = 19;
export const SEGMENT_OFFSETS = {
  start: 0,
  end: 3,
  color: 6,
  pattern: 9,
  along: 10,
  width: 12,
  minPixels: 13,
  dashed: 14,
  tier: 15,
  shortest: 16,
  beadSpacing: 17,
  beadRadius: 18,
} as const;

/** One drawn Link. */
export interface LinkInstance {
  key: LinkKey;
  kind: KindName;
  /** The route through the Cable_Trays, as `visibleLinkRoutes` gave it. */
  points: readonly Vec3[];
  /** The distance along the route at each point, from 0 at the first. */
  along: number[];
  health: HealthState;
  /** The Health_State colour, `#rrggbb`, before the brightness factor. */
  colour: string;
  /**
   * The brightness factor of the Link (`linkBrightness`), applied to `colour` in the segments with
   * the hue kept, in every draw style.
   */
  brightness: number;
  pattern: LinkPattern;
  /** Whether the Link is drawn with the down-dash over its Health_State pattern. */
  dashed: boolean;
  /** Whether the Link is drawn with the tier cue (`linkHasTierCue`, `LINK_TIER_SLEEVE`). */
  tier: boolean;
  /** The shortest dash or gap of the Link's drawing, in metres (`linkShortestDash`). */
  shortestDash: number;
  /** The beads drawn along the Link (`linkBeadsOf`); undefined for none. */
  beads: LinkBeads | undefined;
  appearance: ResolvedAppearance<"link">;
  style: LinkDrawStyle;
  /** The world width, in metres; 0 for a line of constant pixel width. */
  worldWidth: number;
  /** The least width, in pixels. */
  minPixelWidth: number;
  /** `LINK_SEGMENT_STRIDE` floats per segment, one segment per pair of consecutive points. */
  segments: Float32Array;
  /** The records the instance was built from, for the reuse check. */
  sources: {
    link: Link;
    health: HealthEntry;
    /** The records of the two connected Components, absent where the state does not hold one. */
    endpoints: readonly [WireComponent | undefined, WireComponent | undefined];
    /** The Equipment_Kinds at the two ends, which the tier cue reads, absent where none is placed. */
    endKinds: readonly [KindName | undefined, KindName | undefined];
  };
}

export interface LinkInstanceSet {
  context: LinkInstanceContext;
  instances: LinkInstance[];
  byKey: ReadonlyMap<LinkKey, LinkInstance>;
  /** The number of segments of all instances. */
  segmentCount: number;
}

/** The public declaration of the Link_Kind, where an enabled Extension declares it. */
export function linkKindOf(
  declarations: readonly ExtensionDeclarationPublic[],
  kind: KindName,
): LinkKindPublic | undefined {
  for (const decl of declarations) {
    const found = decl.linkKinds.find((k) => k.name === kind);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The distance along the polyline at each of its points. */
export function cumulativeLengths(points: readonly Vec3[]): number[] {
  const out: number[] = [];
  let total = 0;
  points.forEach((p, i) => {
    const prev = points[i - 1];
    if (prev !== undefined) total += distance3(prev, p);
    out.push(total);
  });
  return out;
}

/**
 * The style and widths of a Link with the given appearance resolution; a ribbon is `ribbonWidth`
 * wide in the world (its appearance's `widthBy`, else `LINK_RIBBON_WIDTH`) and never thinner
 * than `LINK_MIN_PIXEL_WIDTH`.
 */
export function linkStyle(
  source: "appearance" | "plain",
  reducedDetail: boolean,
  ribbonWidth: number = LINK_RIBBON_WIDTH,
): { style: LinkDrawStyle; worldWidth: number; minPixelWidth: number } {
  if (reducedDetail) {
    return { style: "pixel-line", worldWidth: 0, minPixelWidth: REDUCED_DETAIL_LINE_PIXEL_WIDTH };
  }
  return source === "appearance"
    ? { style: "ribbon", worldWidth: ribbonWidth, minPixelWidth: LINK_MIN_PIXEL_WIDTH }
    : { style: "plain-line", worldWidth: 0, minPixelWidth: PLAIN_LINE_PIXEL_WIDTH };
}

/** The Equipment_Kind of each of the two connected Components' entities, where one is placed. */
function endEquipmentKinds(
  state: DisplayedState,
  endpoints: readonly [WireComponent | undefined, WireComponent | undefined],
): [KindName | undefined, KindName | undefined] {
  const kindOf = (c: WireComponent | undefined) =>
    c === undefined ? undefined : state.placements.get(c.entityKey)?.equipmentKind;
  return [kindOf(endpoints[0]), kindOf(endpoints[1])];
}

const equipmentAppearanceIndex = new WeakMap<
  readonly ExtensionDeclarationPublic[],
  ReadonlyMap<KindName, string>
>();

/** The appearance identifier of the Equipment_Kind, where an enabled Extension declares one. */
function equipmentAppearanceIdOf(
  declarations: readonly ExtensionDeclarationPublic[],
  kind: KindName | undefined,
): string | undefined {
  if (kind === undefined) return undefined;
  let index = equipmentAppearanceIndex.get(declarations);
  if (index === undefined) {
    const built = new Map<KindName, string>();
    for (const decl of declarations) {
      for (const k of decl.equipmentKinds) {
        if (!built.has(k.name)) built.set(k.name, k.appearanceId);
      }
    }
    equipmentAppearanceIndex.set(declarations, built);
    index = built;
  }
  return index.get(kind);
}

/**
 * The world width and the tier cue of a Link (hall-polish Requirement 8, criteria 7 to 9), from
 * its appearance's `widthBy` and `tierCue`; neither while the Reduced_Detail_Mode is active
 * (criterion 11) or for a Link drawn as a plain line.
 */
export function linkWidthAndTier(
  appearance: ResolvedAppearance<"link">,
  fields: Link["fields"],
  endAppearanceIds: readonly [string | undefined, string | undefined],
  reducedDetail: boolean,
): { ribbonWidth: number; tier: boolean } {
  if (appearance.source !== "appearance" || reducedDetail) {
    return { ribbonWidth: LINK_RIBBON_WIDTH, tier: false };
  }
  const { widthBy, tierCue } = appearance.appearance;
  return {
    ribbonWidth: widthBy === undefined ? LINK_RIBBON_WIDTH : linkWidthOf(widthBy, fields),
    tier: linkHasTierCue(tierCue, endAppearanceIds),
  };
}

/**
 * The beads of a Link (network-topology design choice 22): its appearance's `beads`; none for a
 * Link drawn as a plain line or while the Reduced_Detail_Mode is active.
 */
export function linkBeadsOf(
  appearance: ResolvedAppearance<"link">,
  reducedDetail: boolean,
): LinkBeads | undefined {
  if (appearance.source !== "appearance" || reducedDetail) return undefined;
  const beads = appearance.appearance.beads;
  return beads !== undefined && beads.spacing > 0 && beads.radius > 0 ? beads : undefined;
}

/** The instance of one Link along its route, or undefined when the state does not hold the Link. */
export function linkInstance(
  state: DisplayedState,
  key: LinkKey,
  points: readonly Vec3[],
  context: LinkInstanceContext,
): LinkInstance | undefined {
  const link = state.links.get(key);
  if (link === undefined || points.length < 2) return undefined;
  const health = linkHealth(state, key);
  const kindDecl = linkKindOf(context.declarations, link.kind);
  const appearance = resolveAppearance(
    { category: "link", kind: { name: link.kind, appearanceId: kindDecl?.appearanceId ?? "" } },
    context.registry,
  );
  const endpoints = endpointRecords(state, link);
  const endKinds = endEquipmentKinds(state, endpoints);
  const { ribbonWidth, tier } = linkWidthAndTier(
    appearance,
    link.fields,
    [
      equipmentAppearanceIdOf(context.declarations, endKinds[0]),
      equipmentAppearanceIdOf(context.declarations, endKinds[1]),
    ],
    context.reducedDetail,
  );
  const { style, worldWidth, minPixelWidth } = linkStyle(
    appearance.source,
    context.reducedDetail,
    ribbonWidth,
  );
  const colour = HEALTH_COLOURS[health.state];
  const pattern = LINK_HEALTH_PATTERNS[health.state];
  const dashed = linkDashed(
    appearance.source === "appearance" ? appearance.appearance.downField : undefined,
    endpoints,
    context.reducedDetail,
  );
  const shortestDash = linkShortestDash(pattern, dashed, tier);
  const beads = linkBeadsOf(appearance, context.reducedDetail);
  const along = cumulativeLengths(points);
  const brightness = linkBrightness(key);
  const linear = scaledLinearColour(colour, brightness);
  const segments = new Float32Array((points.length - 1) * LINK_SEGMENT_STRIDE);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec3;
    const b = points[i] as Vec3;
    const o = (i - 1) * LINK_SEGMENT_STRIDE;
    segments.set([a.x, a.y, a.z], o + SEGMENT_OFFSETS.start);
    segments.set([b.x, b.y, b.z], o + SEGMENT_OFFSETS.end);
    segments.set(linear, o + SEGMENT_OFFSETS.color);
    segments[o + SEGMENT_OFFSETS.pattern] = pattern.index;
    segments[o + SEGMENT_OFFSETS.along] = along[i - 1] as number;
    segments[o + SEGMENT_OFFSETS.along + 1] = along[i] as number;
    segments[o + SEGMENT_OFFSETS.width] = worldWidth;
    segments[o + SEGMENT_OFFSETS.minPixels] = minPixelWidth;
    segments[o + SEGMENT_OFFSETS.dashed] = dashed ? 1 : 0;
    segments[o + SEGMENT_OFFSETS.tier] = tier ? 1 : 0;
    segments[o + SEGMENT_OFFSETS.shortest] = Number.isFinite(shortestDash) ? shortestDash : 0;
    segments[o + SEGMENT_OFFSETS.beadSpacing] = beads?.spacing ?? 0;
    segments[o + SEGMENT_OFFSETS.beadRadius] = beads?.radius ?? 0;
  }
  return {
    key,
    kind: link.kind,
    points,
    along,
    health: health.state,
    colour,
    brightness,
    pattern,
    dashed,
    tier,
    shortestDash,
    beads,
    appearance,
    style,
    worldWidth,
    minPixelWidth,
    segments,
    sources: { link, health, endpoints, endKinds },
  };
}

/** The records of the Link's two connected Components, as the state holds them. */
function endpointRecords(
  state: DisplayedState,
  link: Link,
): [WireComponent | undefined, WireComponent | undefined] {
  return [state.components.get(link.endpoints[0]), state.components.get(link.endpoints[1])];
}

function sameEndKinds(
  a: readonly [KindName | undefined, KindName | undefined],
  b: readonly [KindName | undefined, KindName | undefined],
): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

/**
 * The instances of the routed Links, in the order of `routes`. With `previous`, each key's previous
 * instance is reused where `changed` does not name the key and its sources are unchanged.
 */
export function buildLinkInstances(
  state: DisplayedState,
  routes: ReadonlyMap<LinkKey, readonly Vec3[]>,
  context: LinkInstanceContext,
  previous?: LinkInstanceSet,
  changed: ReadonlySet<ItemKey> = new Set(),
): LinkInstanceSet {
  const sameContext =
    previous !== undefined &&
    previous.context.declarations === context.declarations &&
    previous.context.registry === context.registry &&
    previous.context.reducedDetail === context.reducedDetail;
  const instances: LinkInstance[] = [];
  const byKey = new Map<LinkKey, LinkInstance>();
  let segmentCount = 0;
  for (const [key, points] of routes) {
    const old = sameContext ? previous.byKey.get(key) : undefined;
    const link = state.links.get(key);
    const instance =
      old !== undefined &&
      link !== undefined &&
      !changed.has(key) &&
      old.points === points &&
      old.sources.link === link &&
      old.sources.health === linkHealth(state, key) &&
      old.sources.endpoints[0] === state.components.get(link.endpoints[0]) &&
      old.sources.endpoints[1] === state.components.get(link.endpoints[1]) &&
      sameEndKinds(old.sources.endKinds, endEquipmentKinds(state, old.sources.endpoints))
        ? old
        : linkInstance(state, key, points, context);
    if (instance === undefined) continue;
    instances.push(instance);
    byKey.set(key, instance);
    segmentCount += instance.segments.length / LINK_SEGMENT_STRIDE;
  }
  return { context, instances, byKey, segmentCount };
}

/**
 * The segments of all instances in one array of `LINK_SEGMENT_STRIDE` floats per segment, written
 * into `target` from its start when it is long enough, else into a new array.
 */
export function linkSegmentArray(
  set: LinkInstanceSet,
  target?: Float32Array,
  dim?: DimSource,
  overhead?: OverheadDim,
): Float32Array {
  const length = set.segmentCount * LINK_SEGMENT_STRIDE;
  const out = target !== undefined && target.length >= length ? target : new Float32Array(length);
  let offset = 0;
  for (const instance of set.instances) {
    out.set(instance.segments, offset);
    const tint = linkDimTint(instance, dim, overhead);
    if (tint !== undefined) dimSegments(out, offset, instance.segments.length, tint);
    offset += instance.segments.length;
  }
  return out;
}

/**
 * The frame tint against which a Link is dimmed, or undefined where the Link is drawn unchanged.
 * Where both of its Components belong to Dimmed_Items of `dim` (hall-polish Req 14.2), the Filter's
 * tint: that of the Rack of its first Component's Equipment. Otherwise, while the Overhead_View is
 * active and the Link is not in `overhead.kept` (Req 28.15, 28.16), the frame tint of that same Rack
 * from `overhead.frameTintOf`. One tint at most, so the colour is scaled once and no Link is dimmed
 * twice (Req 28.17).
 */
export function linkDimTint(
  instance: LinkInstance,
  dim: DimSource | undefined,
  overhead?: OverheadDim,
): string | undefined {
  const [a, b] = instance.sources.endpoints;
  if (a === undefined) return undefined;
  if (
    dim?.active === true &&
    b !== undefined &&
    isDimmed(dim, a.entityKey) &&
    isDimmed(dim, b.entityKey)
  ) {
    return dim.frameTintOf(a.entityKey);
  }
  if (overhead === undefined || !overhead.active || overhead.kept.has(instance.key)) {
    return undefined;
  }
  return overhead.frameTintOf(a.entityKey);
}

/** Scales the linear colour of each segment by its clamped dim factor, which keeps its hue. */
function dimSegments(out: Float32Array, offset: number, length: number, tint: string): void {
  const frameY = frameFrontLuminance(tint);
  for (let s = offset; s < offset + length; s += LINK_SEGMENT_STRIDE) {
    const i = s + SEGMENT_OFFSETS.color;
    const c = { r: out[i] ?? 0, g: out[i + 1] ?? 0, b: out[i + 2] ?? 0 };
    const k = dimFactorOfLinear(c, frameY);
    out[i] = c.r * k;
    out[i + 1] = c.g * k;
    out[i + 2] = c.b * k;
  }
}
