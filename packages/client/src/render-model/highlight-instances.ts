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
// This module turns each highlighted Hall_Item into line segments: an outline around both faces
// of an Equipment item, an outline in front of a Component's marker, and a hollow band, two rails,
// along a Link's route through the Cable_Trays (`routeLink`).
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
import { add3, distance3, scale3, sub3, type Vec3 } from "../geometry/vec.js";
import type { HighlightSet } from "../health/summary.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import type { AssociationCategory, AssociationResult } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import {
  type DisplayedState,
  isEquipmentResolved,
  isLinkResolved,
} from "../state/displayed-state.js";
import { MARKER_DEPTH, markerSize } from "./component-instances.js";
import { linkKindOf } from "./link-instances.js";

// ---- Patterns ---------------------------------------------------------------------------------

/** A dash pattern along an outline or a pair of rails. */
export type HighlightPattern =
  | { kind: "solid" }
  | { kind: "dots" }
  /** Groups of `dashes` dashes, each group followed by a longer gap. */
  | { kind: "dash-groups"; dashes: number };

/** The pattern lengths, in pattern units. */
export const PATTERN_DASH = 1.5;
export const PATTERN_GAP = 1;
export const PATTERN_GROUP_GAP = 3.5;
export const PATTERN_DOT = 0.5;
export const PATTERN_DOT_PERIOD = 1.5;
/** One pattern unit on Equipment outlines and Link rails, in metres. */
export const PATTERN_UNIT = 0.02;
/** The pattern units along one side of a Component outline. */
export const COMPONENT_SIDE_UNITS = 8;

/** The code of a pattern in the segment data: 0 solid, -1 dots, n for groups of n dashes. */
export function patternCode(pattern: HighlightPattern): number {
  switch (pattern.kind) {
    case "solid":
      return 0;
    case "dots":
      return -1;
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
  if (code < 0.0) return highlightMod(along, ${glslFloat(PATTERN_DOT_PERIOD)}) < ${glslFloat(PATTERN_DOT)};
  float dashes = floor(code + 0.5);
  float group = dashes * ${glslFloat(PATTERN_DASH + PATTERN_GAP)} - ${glslFloat(PATTERN_GAP)};
  float t = highlightMod(along, group + ${glslFloat(PATTERN_GROUP_GAP)});
  return t < group && highlightMod(t, ${glslFloat(PATTERN_DASH + PATTERN_GAP)}) < ${glslFloat(PATTERN_DASH)};
}
`;

// ---- Styles -----------------------------------------------------------------------------------

export type HighlightRole = "selected" | "association" | "summary";

/**
 * The colours of the highlights: white, cyan, and magenta, none of them a Health_State colour.
 * The patterns and shapes, not the colours, are what tell them apart (see the file header).
 */
export const HIGHLIGHT_COLOURS: Readonly<Record<HighlightRole, string>> = {
  selected: "#ffffff",
  association: "#4fd8ff",
  summary: "#e070ff",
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
 * the point of the Component_Draw_Distance test (3), and 1 when that test applies, else 0 (1).
 */
export const HIGHLIGHT_SEGMENT_STRIDE = 19;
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
} as const;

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
}

class SegmentWriter {
  readonly values: number[] = [];
  readonly #colour: [number, number, number];
  readonly #code: number;
  readonly #width: number;
  readonly #minPixels: number;
  readonly #hollow: number;
  readonly #cull: Vec3 | undefined;

  constructor(
    colour: string,
    pattern: HighlightPattern,
    width: number,
    minPixels: number,
    hollow: number,
    cull: Vec3 | undefined,
  ) {
    this.#colour = srgbHexToLinear(colour);
    this.#code = patternCode(pattern);
    this.#width = width;
    this.#minPixels = minPixels;
    this.#hollow = hollow;
    this.#cull = cull;
  }

  push(a: Vec3, b: Vec3, alongA: number, alongB: number): void {
    const c = this.#cull;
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
    );
  }

  /** The closed outline through the corners, with the pattern running on around it. */
  outline(corners: readonly Vec3[], unit: number): void {
    let along = 0;
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length] as Vec3;
      const next = along + distance3(a, b) / unit;
      this.push(a, b, along, next);
      along = next;
    });
  }

  /** Two arms at each corner, along its two sides, of `arm` metres each. */
  brackets(corners: readonly Vec3[], arm: number, unit: number): void {
    corners.forEach((corner, i) => {
      const n = corners.length;
      for (const other of [corners[(i + 1) % n], corners[(i + n - 1) % n]] as Vec3[]) {
        const side = distance3(corner, other);
        if (side <= 0) continue;
        const t = Math.min(arm, side / 2) / side;
        const end = add3(corner, scale3(sub3(other, corner), t));
        this.push(corner, end, 0, distance3(corner, end) / unit);
      }
    });
  }

  /** The polyline, with the pattern running on across its bends. */
  polyline(points: readonly Vec3[], unit: number): void {
    let along = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1] as Vec3;
      const b = points[i] as Vec3;
      const next = along + distance3(a, b) / unit;
      this.push(a, b, along, next);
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
  input: HighlightInput,
  key: EntityKey,
  style: HighlightStyle,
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
  );
  for (const face of [equipment.frontFace, equipment.rearFace]) {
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
  input: HighlightInput,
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
  input: HighlightInput,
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
  input: HighlightInput,
  key: ItemKey,
  style: HighlightStyle,
  kind: HighlightInstance["kind"],
  kinds: KindIndex,
): HighlightInstance | undefined {
  const target = targetOf(input.state, key);
  let values: number[] | undefined;
  switch (target) {
    case "equipment":
      values = equipmentSegments(input, key as EntityKey, style);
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

  for (const key of input.summary.equipment) {
    add(instanceWith(input, key, SUMMARY_STYLE, undefined, kinds));
  }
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
    for (const member of group.members) add(instanceWith(input, member, style, kind, kinds));
  }

  if (input.selection.kind === "item") {
    add(instanceWith(input, input.selection.key, SELECTED_STYLE, undefined, kinds));
  }

  let segmentCount = 0;
  for (const instance of instances) {
    segmentCount += instance.segments.length / HIGHLIGHT_SEGMENT_STRIDE;
  }
  return { instances, segmentCount };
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
