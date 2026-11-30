// The instance data of the drawn Links (hall-view tasks.md, task 15.4; design choices 5 and 16;
// Requirement 3, criterion 17; Requirement 10, criteria 6 to 10). Pure: no `three`, no DOM (design
// choice 3). `renderer/link-layer.ts` uploads what this module computes.
//
// Each Link of `visibleLinkRoutes` becomes one instance along its route through the Cable_Trays
// (`routeLink`), drawn in one of three styles:
// - `ribbon`: a Link_Kind whose appearance the Rackwalk_Client provides, while the
//   Reduced_Detail_Mode is inactive, is a ribbon 6 mm wide and never thinner than 1.5 px
//   (Requirement 10, criterion 9);
// - `plain-line`: a Link_Kind without an appearance is a plain line of a constant 1.5 px, labelled
//   with the Link_Kind's name in the tooltip (Requirement 10, criterion 10; the tooltip is
//   `panels/tooltip-content.ts`);
// - `pixel-line`: every Link while the Reduced_Detail_Mode is active is a single-pixel line along
//   its route (design choice 16).
// The Link's Health_State shows in its colour (`HEALTH_COLOURS`) and in a dash pattern of its own
// (`LINK_HEALTH_PATTERNS`), so the Health_States differ without colour perception in every style
// (Requirement 3, criterion 17).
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
  type ResolvedAppearance,
  resolveAppearance,
} from "./appearances.js";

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
 * along the route at the start and at the end (2), world width (1), least pixel width (1), and 1
 * when the Link is dashed, else 0 (1).
 */
export const LINK_SEGMENT_STRIDE = 15;
export const SEGMENT_OFFSETS = {
  start: 0,
  end: 3,
  color: 6,
  pattern: 9,
  along: 10,
  width: 12,
  minPixels: 13,
  dashed: 14,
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
  /** The Health_State colour, `#rrggbb`. */
  colour: string;
  pattern: LinkPattern;
  /** Whether the Link is drawn with the down-dash over its Health_State pattern. */
  dashed: boolean;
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

/** The style and widths of a Link with the given appearance resolution. */
export function linkStyle(
  source: "appearance" | "plain",
  reducedDetail: boolean,
): { style: LinkDrawStyle; worldWidth: number; minPixelWidth: number } {
  if (reducedDetail) {
    return { style: "pixel-line", worldWidth: 0, minPixelWidth: REDUCED_DETAIL_LINE_PIXEL_WIDTH };
  }
  return source === "appearance"
    ? { style: "ribbon", worldWidth: LINK_RIBBON_WIDTH, minPixelWidth: LINK_MIN_PIXEL_WIDTH }
    : { style: "plain-line", worldWidth: 0, minPixelWidth: PLAIN_LINE_PIXEL_WIDTH };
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
  const { style, worldWidth, minPixelWidth } = linkStyle(appearance.source, context.reducedDetail);
  const colour = HEALTH_COLOURS[health.state];
  const pattern = LINK_HEALTH_PATTERNS[health.state];
  const endpoints = endpointRecords(state, link);
  const dashed = linkDashed(
    appearance.source === "appearance" ? appearance.appearance.downField : undefined,
    endpoints,
    context.reducedDetail,
  );
  const along = cumulativeLengths(points);
  const linear = srgbHexToLinear(colour);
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
  }
  return {
    key,
    kind: link.kind,
    points,
    along,
    health: health.state,
    colour,
    pattern,
    dashed,
    appearance,
    style,
    worldWidth,
    minPixelWidth,
    segments,
    sources: { link, health, endpoints },
  };
}

/** The records of the Link's two connected Components, as the state holds them. */
function endpointRecords(
  state: DisplayedState,
  link: Link,
): [WireComponent | undefined, WireComponent | undefined] {
  return [state.components.get(link.endpoints[0]), state.components.get(link.endpoints[1])];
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
      old.sources.endpoints[1] === state.components.get(link.endpoints[1])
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
export function linkSegmentArray(set: LinkInstanceSet, target?: Float32Array): Float32Array {
  const length = set.segmentCount * LINK_SEGMENT_STRIDE;
  const out = target !== undefined && target.length >= length ? target : new Float32Array(length);
  let offset = 0;
  for (const instance of set.instances) {
    out.set(instance.segments, offset);
    offset += instance.segments.length;
  }
  return out;
}
