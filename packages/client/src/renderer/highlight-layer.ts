// The highlight layer of the Hall_Renderer: the Selected_Item highlight, the Association_Highlight
// of each Association_Kind and Link_Kind, and the Health_Summary highlight (hall-view tasks.md,
// task 15.5; Requirement 3, criterion 8; Requirement 5, criteria 1 to 3, 5, 6, 18 to 23, and 27;
// Requirement 10, criterion 18). Impure and kept thin: what is highlighted comes from
// `resolveAssociations` (the store's `associations` signal) and `summaryHighlight`, and the
// segments, styles, and patterns from the pure `../render-model/highlight-instances.ts`.
//
// Each frame the layer reads its source. When the displayed state or its version, the geometry,
// the declarations, the View_Layers, the selection, the association result, or the picked
// Health_Summary count changed since the last build, it builds the highlights again and uploads
// them, so a new selection shows its highlights in the next frame, well within the 500
// milliseconds of Requirement 5, criterion 6. The Hover_Outline and the Focus_Outline (hall-polish
// task 15.1; Req 10.1, 10.2) come from the source's `outlines`, which the input controller sets;
// when only they changed, the layer rebuilds and uploads only them, after the other highlights.
//
// Every segment of every highlight is one instance of a quad that the vertex shader spreads across
// the screen between the segment's ends, never thinner than its least pixel width, as the Link
// layer does. The fragment shader cuts the highlight's pattern from the pattern units along the
// outline or route (`HIGHLIGHT_PATTERN_GLSL`) and, for the band around a Link, leaves the middle of
// the band empty, so the band shows as two rails on either side of the Link. The quad is
// `OUTLINE_RIM_PIXELS` wider on each side than the line, and the fragment shader draws those
// pixels, and as many inside a rail's hollow, in the dark rim colour (`HIGHLIGHT_RIM_GLSL`;
// hall-polish task 10.7). A Component's
// highlight is hidden beyond the effective Component_Draw_Distance, as the Component is. The
// highlights are depth tested, so a Rack hides the highlights behind it, and a polygon offset keeps
// them in front of the faces they lie on. A second instanced draw of the same buffer, after every
// opaque layer, with `GreaterDepth` and no depth writes, draws the hidden parts of the Selected_Item,
// Associated_Item, and Selected_Group_Entity highlights as the See_Through_Outline: long dashes at
// half the width (`seeThroughStyle`; hall-polish task 15.2, Req 13.9, 13.10, design choice 13). It
// skips the Health_Summary highlight and the Hover_Outline and Focus_Outline by instance index.
//
// Camera side, own Rack, pixels (hall-polish task 63.3; design choice 47; Req 42, 43.3, 43.5):
// - each frame passes the camera position to `buildHighlights`, which draws each Equipment
//   highlight on its Camera_Side_Face only, and the layer builds again when that face changes;
// - the See_Through_Outline of Equipment is a pass of its own: its fragment shader writes, as the
//   fragment's depth, the depth of the point where the line from the eye enters the item's own
//   Rack (`ownRackEntry`), so the GreaterDepth test passes only where something other than that
//   Rack hides the outline. Components and Links keep the plain pass, through their Rack too;
// - every line is drawn from its pixel coverage, blended: across the line and its rim
//   (`highlightCoverage`), at the dash ends (`highlightPatternCoverage`, with the pattern lengthened
//   by `highlightPatternScale` so each dash and gap is at least 3 pixels), and at free ends; two
//   lines that meet at a corner or bend are each cut along the line that splits the corner, so the
//   corner has no notch and no overlap. Every line is at least 1.5 pixels wide
//   (`highlightHalfPixels`), and the heavier Selected_Item highlight at least 6 (`heavySelection`).
//
// The Change_Pulse (hall-polish task 15.5; Req 16.1 to 16.5, 16.7) follows the outlines in the
// buffer, outside the See_Through_Outline range. When the source's `changes` (the store's
// `equipmentChanges`, null after every load and reconnection) names a new change set, the layer
// takes its `pulseTargets` at that frame and draws the pulse on both faces of each, in
// `CHANGE_PULSE_STYLE` with the margin and opacity of `pulseFrame` at the frame's clock time:
// growing and fading over 1.5 seconds, or, under reduced motion, a static outline for 3 seconds.
// While it runs, only the pulse segments are rebuilt each frame. A third instanced draw of the same
// buffer, blended, draws just those segments at the pulse's opacity; the other passes skip them.
import type { EntityKey, ExtensionDeclarationPublic } from "@rackwalk/contract";
import {
  type Camera,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  GreaterDepth,
  Group,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Matrix4,
  Mesh,
  type Object3D,
  type Scene,
  ShaderMaterial,
  Uint16BufferAttribute,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import type { AppStore } from "../app/store.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import type { Vec3 } from "../geometry/vec.js";
import { type HighlightSet, type SummaryPick, summaryHighlight } from "../health/summary.js";
import { type CameraSideFace, cameraSideFace } from "../render-model/camera-side.js";
import {
  CHANGE_PULSE_MAX,
  type EquipmentChanges,
  type PulseFrame,
  pulseFrame,
  pulseTargets,
} from "../render-model/change-pulse.js";
import type { CullSettings } from "../render-model/draw-set.js";
import {
  buildHighlights,
  buildOutlines,
  buildPulses,
  CHANGE_PULSE_STYLE,
  concatHighlights,
  HIGHLIGHT_COVERAGE_GLSL,
  HIGHLIGHT_OFFSETS,
  HIGHLIGHT_OWN_RACK_GLSL,
  HIGHLIGHT_RIM_GLSL,
  HIGHLIGHT_SEGMENT_STRIDE,
  type HighlightModel,
  heavySelectionOf,
  highlightSegmentArray,
  type InteractionOutlines,
  NO_OUTLINES,
  patternCode,
  SEE_THROUGH_PATTERN,
  SEE_THROUGH_WIDTH_SHARE,
} from "../render-model/highlight-instances.js";
import type { AssociationResult } from "../selection/associations.js";
import type { Selection } from "../selection/types.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";

/** The sharpest turn, as tan of half the turn, at which two highlight lines are joined. */
const HIGHLIGHT_MITER_LIMIT = 4;
const glslNumber = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/** What the highlights of a frame are built from. */
export interface HighlightSource {
  state: DisplayedState;
  geometry: HallGeometry;
  declarations: readonly ExtensionDeclarationPublic[];
  /** The names of the Extensions whose View_Layer is on (design choice 28). */
  layersOn: ReadonlySet<string>;
  selection: Selection;
  /** `resolveAssociations` of the selection: the store's `associations`. */
  associations: AssociationResult;
  /** The picked Health_Summary count, or null. */
  pick: SummaryPick | null;
  /** The effective Component_Draw_Distance, in metres. */
  drawDistance: number;
  /** The hovered and the focused Hall_Item (hall-polish Req 10.1, 10.2); none when absent. */
  outlines?: InteractionOutlines;
  /** The last Health_State or Power_State changes (`store.equipmentChanges`); none when absent. */
  changes?: EquipmentChanges | null;
  /** Whether reduced motion is asked for: the static outline in place of the pulse (Req 16.3). */
  reducedMotion?: boolean;
  /** The draw-set settings that `pulseTargets` tests the view with. */
  cullSettings?: CullSettings;
  /**
   * Whether the Selected_Item takes the heavier Selected_Item highlight (hall-polish Req 43.2,
   * 43.3); when absent, what `outlineFor` gives under `selection` and `outlines`
   * (`heavySelectionOf`).
   */
  heavySelection?: boolean;
}

/** What `storeHighlightSource` reads beside the store. */
export interface HighlightSourceOptions {
  reducedMotion?: () => boolean;
  cullSettings?: () => CullSettings;
}

export interface HighlightLayerOptions {
  /** The object the layer's mesh is added to, normally `HallRenderer.scene`. */
  parent: Object3D;
  /** The open Data_Hall and its selection, or `null` when none is open. */
  source(): HighlightSource | null;
  /**
   * Called when a Change_Pulse starts (`true`) and when it ends (`false`), so the frame loop draws
   * every frame while it runs (hall-polish Requirement 21, criterion 4).
   */
  onPulse?(running: boolean): void;
}

/** The store signals that a `HighlightSource` reads. */
export type HighlightStore = Pick<
  AppStore,
  | "displayed"
  | "declarations"
  | "layersOn"
  | "selection"
  | "associations"
  | "healthSummaryHighlight"
  | "equipmentChanges"
>;

/**
 * The source of the highlight layer from the store's signals, the geometry of the open Data_Hall,
 * and the effective Component_Draw_Distance; `null` while no displayed state or no geometry of
 * its Data_Hall is at hand.
 */
export function storeHighlightSource(
  store: HighlightStore,
  geometry: () => HallGeometry | null,
  drawDistance: () => number,
  outlines: () => InteractionOutlines = () => NO_OUTLINES,
  options: HighlightSourceOptions = {},
): () => HighlightSource | null {
  return () => {
    const state = store.displayed.value;
    const hall = geometry();
    if (state === null || hall === null || hall.dataHallId !== state.dataHallId) return null;
    const cullSettings = options.cullSettings?.();
    const selection = store.selection.value;
    const shown = outlines();
    return {
      changes: store.equipmentChanges.value,
      reducedMotion: options.reducedMotion?.() === true,
      ...(cullSettings === undefined ? {} : { cullSettings }),
      state,
      geometry: hall,
      declarations: store.declarations.value,
      layersOn: store.layersOn.value,
      selection,
      associations: store.associations.value,
      pick: store.healthSummaryHighlight.value,
      drawDistance: drawDistance(),
      outlines: shown,
      heavySelection: heavySelectionOf(selection, shown),
    };
  };
}

const SEGMENT_VERTEX_SHADER = /* glsl */ `
attribute vec2 corner;
attribute vec3 segStart;
attribute vec3 segEnd;
attribute vec3 segColor;
attribute float segPattern;
attribute vec2 segAlong;
attribute vec3 segStyle;
attribute vec4 segCull;
attribute vec3 segPrev;
attribute vec3 segNext;
attribute vec3 segBoxMin;
attribute vec3 segBoxMax;
uniform vec2 viewport;
uniform vec3 eye;
uniform float drawDistance;
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vSidePixels;
varying float vHalfPixels;
varying float vHollow;
varying vec3 vClip;
flat varying vec4 vStartLine;
flat varying vec4 vEndLine;
flat varying vec2 vJoined;
#ifdef OWN_RACK
varying vec3 vWorld;
flat varying vec3 vEye;
flat varying vec3 vBoxMin;
flat varying vec3 vBoxMax;
#endif
const float CLIP_Z = -0.001;
const float MITER_LIMIT = ${glslNumber(HIGHLIGHT_MITER_LIMIT)};
const float FRINGE_PIXELS = 1.0;
${HIGHLIGHT_RIM_GLSL}
${HIGHLIGHT_COVERAGE_GLSL}
#ifdef SEE_THROUGH
uniform vec2 seeThroughRange;
#endif
#if defined(HIDE_PULSE) || defined(CHANGE_PULSE)
uniform vec2 pulseRange;
#endif
// The screen position of a clip-space point, in pixels from the middle of the view.
vec2 highlightScreen(vec4 clip, vec2 halfViewport) {
  return clip.xy / clip.w * halfViewport;
}
// The normal of the line that splits the corner at p1 between the line from p0 and the line to
// p2, pointing along the second line; zero, leaving the end free, where either line has no length
// on screen or the turn passes the miter limit. Both segments of a corner compute it from the same
// three points, so each pixel there belongs to exactly one of them (hall-polish Req 42.8).
vec2 highlightMiter(vec2 p0, vec2 p1, vec2 p2) {
  vec2 d0 = p1 - p0;
  vec2 d1 = p2 - p1;
  float l0 = length(d0);
  float l1 = length(d1);
  if (l0 < 1e-4 || l1 < 1e-4) return vec2(0.0);
  d0 /= l0;
  d1 /= l1;
  float c = dot(d0, d1);
  float s = abs(d0.x * d1.y - d0.y * d1.x);
  if (1.0 + c < 1e-4 || s / (1.0 + c) > MITER_LIMIT) return vec2(0.0);
  return normalize(d0 + d1);
}
// How far, per pixel of half width, the outer edge of a joined line reaches past the corner.
float highlightMiterReach(vec2 miter, vec2 dir) {
  float c = clamp(abs(dot(miter, dir)), 1e-3, 1.0);
  return sqrt(max(1.0 - c * c, 0.0)) / c;
}
void main() {
  vec4 hidden = vec4(0.0, 0.0, 2.0, 1.0);
  float width = segStyle.x;
  float minPixels = segStyle.y;
  float hollow = segStyle.z;
  float pattern = segPattern;
#if defined(HIDE_PULSE) || defined(CHANGE_PULSE)
  // The Change_Pulse instances are drawn by their own, blended pass only (hall-polish task 15.5).
  float pulseInstance = float(gl_InstanceID);
  bool inPulse = pulseInstance >= pulseRange.x && pulseInstance < pulseRange.y;
#endif
#ifdef HIDE_PULSE
  if (inPulse) {
    gl_Position = hidden;
    return;
  }
#endif
#ifdef CHANGE_PULSE
  if (!inPulse) {
    gl_Position = hidden;
    return;
  }
#endif
#ifdef SEE_THROUGH
  // Only the cached selection and association highlights, in the See_Through_Outline style: the
  // Equipment highlights, which carry their own Rack's box, in the own-Rack pass, and those of
  // Components and Links in the other (hall-polish Req 42.3, 42.5).
  float instance = float(gl_InstanceID);
  bool ownRack = segBoxMin.x <= segBoxMax.x;
#ifdef OWN_RACK
  bool wanted = ownRack;
#else
  bool wanted = !ownRack;
#endif
  if (instance < seeThroughRange.x || instance >= seeThroughRange.y || !wanted) {
    gl_Position = hidden;
    return;
  }
  width *= SEE_THROUGH_WIDTH_SHARE;
  minPixels *= SEE_THROUGH_WIDTH_SHARE;
  pattern = SEE_THROUGH_PATTERN_CODE;
#endif
  if (segCull.w > 0.5 && distance(eye, segCull.xyz) > drawDistance) {
    gl_Position = hidden;
    return;
  }
  vec4 a = modelViewMatrix * vec4(segStart, 1.0);
  vec4 b = modelViewMatrix * vec4(segEnd, 1.0);
  if (a.z > CLIP_Z && b.z > CLIP_Z) {
    gl_Position = hidden;
    return;
  }
  float alongA = segAlong.x;
  float alongB = segAlong.y;
  bool clipped = a.z > CLIP_Z || b.z > CLIP_Z;
  if (a.z > CLIP_Z) {
    float t = (CLIP_Z - a.z) / (b.z - a.z);
    a = mix(a, b, t);
    alongA = mix(alongA, alongB, t);
  } else if (b.z > CLIP_Z) {
    float t = (CLIP_Z - b.z) / (a.z - b.z);
    b = mix(b, a, t);
    alongB = mix(alongB, alongA, t);
  }
  vec4 ca = projectionMatrix * a;
  vec4 cb = projectionMatrix * b;
  vec2 halfViewport = 0.5 * viewport;
  vec2 sa = highlightScreen(ca, halfViewport);
  vec2 sb = highlightScreen(cb, halfViewport);
  vec2 dir = sb - sa;
  float len = length(dir);
  vec2 dirUnit = len > 1e-6 ? dir / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-dirUnit.y, dirUnit.x);
  // The joins with the line before and the line after, where all three points lie before the eye.
  vec2 startMiter = vec2(0.0);
  vec2 endMiter = vec2(0.0);
  if (!clipped) {
    vec4 p = modelViewMatrix * vec4(segPrev, 1.0);
    vec4 n = modelViewMatrix * vec4(segNext, 1.0);
    if (p.z <= CLIP_Z) startMiter = highlightMiter(highlightScreen(projectionMatrix * p, halfViewport), sa, sb);
    if (n.z <= CLIP_Z) endMiter = highlightMiter(sa, sb, highlightScreen(projectionMatrix * n, halfViewport));
  }
  bool startJoined = dot(startMiter, startMiter) > 0.5;
  bool endJoined = dot(endMiter, endMiter) > 0.5;
  bool atEnd = corner.x > 0.5;
  vec4 c = atEnd ? cb : ca;
  float pixelsPerMetre = projectionMatrix[1][1] * halfViewport.y / c.w;
  float halfPixels = highlightHalfPixels(width, pixelsPerMetre, minPixels, hollow);
  // The line, its rim, and a pixel of fringe for the coverage of the rim's edge.
  float quadHalf = halfPixels + HIGHLIGHT_RIM_PIXELS + FRINGE_PIXELS;
  bool joined = atEnd ? endJoined : startJoined;
  vec2 miter = atEnd ? endMiter : startMiter;
  float reach = FRINGE_PIXELS + (joined ? quadHalf * highlightMiterReach(miter, dirUnit) : 0.0);
  float outward = atEnd ? 1.0 : -1.0;
  c.xy += (normal * corner.y * quadHalf + dirUnit * outward * reach) / halfViewport * c.w;
  gl_Position = c;
  float unitsPerPixel = len > 1e-6 ? (alongB - alongA) / len : 0.0;
  vColor = segColor;
  vPattern = pattern;
  vAlong = (atEnd ? alongB : alongA) + outward * reach * unitsPerPixel;
  vSidePixels = corner.y * quadHalf;
  vHalfPixels = halfPixels;
  vHollow = hollow;
  vClip = vec3(c.xy, c.w);
  vStartLine = vec4(sa, startJoined ? startMiter : dirUnit);
  vEndLine = vec4(sb, endJoined ? endMiter : dirUnit);
  vJoined = vec2(startJoined ? 1.0 : 0.0, endJoined ? 1.0 : 0.0);
#ifdef OWN_RACK
  mat4 toModel = inverse(modelViewMatrix);
  vec4 world = toModel * (inverse(projectionMatrix) * c);
  vWorld = world.xyz / world.w;
  vEye = (toModel * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vBoxMin = segBoxMin;
  vBoxMax = segBoxMax;
#endif
}
`;

const SEGMENT_FRAGMENT_SHADER = /* glsl */ `
uniform vec2 viewport;
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vSidePixels;
varying float vHalfPixels;
varying float vHollow;
varying vec3 vClip;
flat varying vec4 vStartLine;
flat varying vec4 vEndLine;
flat varying vec2 vJoined;
#ifdef OWN_RACK
varying vec3 vWorld;
flat varying vec3 vEye;
flat varying vec3 vBoxMin;
flat varying vec3 vBoxMax;
uniform mat4 modelViewProjection;
${HIGHLIGHT_OWN_RACK_GLSL}
#endif
${HIGHLIGHT_RIM_GLSL}
${HIGHLIGHT_COVERAGE_GLSL}
#ifdef CHANGE_PULSE
uniform float pulseAlpha;
#endif
// The share of the pixel at p that the segment owns at its two ends: a joined end is cut along
// the line that splits the corner, which the other segment of the corner takes the rest of, so
// the corner shows neither a notch nor an overlap; a free end is drawn from its coverage.
float highlightEndCover(vec2 p) {
  float s = dot(p - vStartLine.xy, vStartLine.zw);
  float e = dot(p - vEndLine.xy, vEndLine.zw);
  float atStart = vJoined.x > 0.5 ? (s >= 0.0 ? 1.0 : 0.0) : clamp(s + 0.5, 0.0, 1.0);
  float atEnd = vJoined.y > 0.5 ? (e < 0.0 ? 1.0 : 0.0) : clamp(0.5 - e, 0.0, 1.0);
  return atStart * atEnd;
}
void main() {
  // The pattern units per pixel along the line, taken before any discard.
  float unitsPerPixel = max(length(vec2(dFdx(vAlong), dFdy(vAlong))), 1e-6);
  // Each dash and gap at least 3 pixels long, the whole pattern lengthened (Req 42.6).
  float scale = highlightPatternScale(vPattern, 1.0 / unitsPerPixel);
  vec2 p = vClip.xy / vClip.z * (0.5 * viewport);
  vec2 cover = highlightCoverage(vSidePixels, vHalfPixels, vHollow);
  float alpha = cover.x * highlightEndCover(p) *
    highlightPatternCoverage(vPattern, vAlong / scale, unitsPerPixel / scale);
#ifdef OWN_RACK
  // The own-Rack test (design choice 47; Req 42.3, 42.4): the fragment is tested at the point where
  // the line from the eye enters the item's own Rack, so only what lies nearer than the whole Rack
  // makes it pass the GreaterDepth test.
  vec3 ray = vWorld - vEye;
  float t = ownRackEntry(vBoxMin, vBoxMax, vEye, vWorld);
  t = max(t - OWN_RACK_EPSILON / max(length(ray), 1e-6), 0.0);
  vec4 entry = modelViewProjection * vec4(vEye + ray * t, 1.0);
  gl_FragDepth = entry.w > 1e-5 ? clamp(0.5 * entry.z / entry.w + 0.5, 0.0, 1.0) : 0.0;
#endif
  if (alpha < 0.004) discard;
  vec3 colour = mix(HIGHLIGHT_RIM_COLOR, vColor, cover.y / max(cover.x, 1e-4));
#ifdef CHANGE_PULSE
  alpha *= pulseAlpha;
#endif
  gl_FragColor = vec4(colour, alpha);
#include <colorspace_fragment>
}
`;

/** The quad of one segment: `corner.x` 0 at the start and 1 at the end, `corner.y` the side. */
function segmentQuad(): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("corner", new Float32BufferAttribute([0, -1, 0, 1, 1, -1, 1, 1], 2));
  // `position` is unused by the shader but lets three.js count the vertices.
  geometry.setAttribute("position", new Float32BufferAttribute(new Float32Array(12), 3));
  geometry.setIndex(new Uint16BufferAttribute([0, 2, 1, 1, 2, 3], 1));
  return geometry;
}

const SEGMENT_ATTRIBUTES = [
  ["segStart", 3, HIGHLIGHT_OFFSETS.start],
  ["segEnd", 3, HIGHLIGHT_OFFSETS.end],
  ["segColor", 3, HIGHLIGHT_OFFSETS.color],
  ["segPattern", 1, HIGHLIGHT_OFFSETS.pattern],
  ["segAlong", 2, HIGHLIGHT_OFFSETS.along],
  // The width, the least pixel width, and the hollow share, which lie together.
  ["segStyle", 3, HIGHLIGHT_OFFSETS.width],
  // The point of the Component_Draw_Distance test and its flag, which lie together.
  ["segCull", 4, HIGHLIGHT_OFFSETS.cullPoint],
  ["segPrev", 3, HIGHLIGHT_OFFSETS.prev],
  ["segNext", 3, HIGHLIGHT_OFFSETS.next],
  ["segBoxMin", 3, HIGHLIGHT_OFFSETS.boxMin],
  ["segBoxMax", 3, HIGHLIGHT_OFFSETS.boxMax],
] as const;

/** The polygon offset, in depth units, that keeps the highlights in front of the faces. */
const HIGHLIGHT_POLYGON_OFFSET = 4;
/** Drawn after the hall, the Equipment, the Components, and the Links. */
export const HIGHLIGHT_RENDER_ORDER = 3;
/**
 * The See_Through_Outline pass: after every opaque layer and after the highlights in view, so the
 * depth buffer holds the whole Data_Hall when it is tested (hall-polish design choice 13).
 */
export const SEE_THROUGH_RENDER_ORDER = HIGHLIGHT_RENDER_ORDER + 1;

/** The defines of the See_Through_Outline pass, from `seeThroughStyle`'s pattern and width share. */
const SEE_THROUGH_DEFINES = {
  SEE_THROUGH: "",
  SEE_THROUGH_WIDTH_SHARE: SEE_THROUGH_WIDTH_SHARE.toFixed(4),
  SEE_THROUGH_PATTERN_CODE: patternCode(SEE_THROUGH_PATTERN).toFixed(1),
};

/** The Change_Pulse pass: blended, so it is drawn after every opaque pass. */
export const CHANGE_PULSE_RENDER_ORDER = SEE_THROUGH_RENDER_ORDER + 1;

const NO_HIGHLIGHTS: HighlightModel = { instances: [], segmentCount: 0 };

/** The segment range, `[from, to)`, that the See_Through_Outline pass draws. */
export interface SegmentRange {
  from: number;
  to: number;
}

interface Built {
  state: DisplayedState;
  version: number;
  geometry: HallGeometry;
  declarations: readonly ExtensionDeclarationPublic[];
  layersOn: ReadonlySet<string>;
  selection: Selection;
  associations: AssociationResult;
  pick: SummaryPick | null;
  summary: HighlightSet;
  heavySelection: boolean;
  /** The Camera_Side_Face of each highlighted Equipment item at the build (Req 42.2). */
  sides: Map<EntityKey, CameraSideFace>;
}

export class HighlightLayer implements RenderLayer {
  /** Holds the layer's mesh. */
  readonly object = new Group();
  readonly #options: HighlightLayerOptions;
  readonly #viewport = new Vector2(1, 1);
  readonly #eye = new Vector3();
  readonly #drawDistance = { value: 0 };
  readonly #material: ShaderMaterial;
  readonly #seeThroughMaterial: ShaderMaterial;
  readonly #ownRackMaterial: ShaderMaterial;
  readonly #modelViewProjection = new Matrix4();
  readonly #seeThroughRange = new Vector2(0, 0);
  readonly #pulseMaterial: ShaderMaterial;
  readonly #pulseRange = new Vector2(0, 0);
  readonly #pulseAlpha = { value: 0 };
  #geometry: InstancedBufferGeometry;
  #mesh: Mesh;
  /**
   * The See_Through_Outline pass of the Component and Link highlights over the same instance
   * buffer (hall-polish task 15.2; Req 42.5).
   */
  #seeThroughMesh: Mesh;
  /**
   * The See_Through_Outline pass of the Equipment highlights, with the own-Rack test (task 63.3;
   * design choice 47; Req 42.3, 42.4), over the same instance buffer.
   */
  #ownRackMesh: Mesh;
  /** The Change_Pulse pass over the same instance buffer (hall-polish task 15.5). */
  #pulseMesh: Mesh;
  /** The `sequence` of the last change set seen; undefined before the first. */
  #pulseSequence: number | undefined;
  /** The frame time at which the current Change_Pulse started, in milliseconds. */
  #pulseStart = 0;
  /** The Equipment items of the current Change_Pulse; empty while none runs. */
  #pulseKeys: readonly EntityKey[] = [];
  /** The frame of the pulse segments in the buffer; null while none are. */
  #pulseBuilt: PulseFrame | null = null;
  /** Whether the pulse segments must be built again, as for a new change set. */
  #pulseStale = false;
  /** Whether a Change_Pulse runs, as last reported through `onPulse`. */
  #pulsing = false;
  #buffer: InstancedInterleavedBuffer;
  #built: Built | undefined;
  /** The selection, association, and Health_Summary highlights of the last build. */
  #base: HighlightModel | undefined;
  /** The outline targets of the last build, whose outlines follow `#base` in the buffer. */
  #outlines: InteractionOutlines = NO_OUTLINES;
  #model: HighlightModel | undefined;
  #dirty = false;
  #disposed = false;

  constructor(options: HighlightLayerOptions) {
    this.#options = options;
    // Every pass is blended: each line is drawn from its pixel coverage (Req 42.8).
    this.#material = new ShaderMaterial({
      defines: { HIDE_PULSE: "" },
      transparent: true,
      uniforms: {
        viewport: { value: this.#viewport },
        eye: { value: this.#eye },
        drawDistance: this.#drawDistance,
        pulseRange: { value: this.#pulseRange },
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      side: DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -HIGHLIGHT_POLYGON_OFFSET,
      polygonOffsetUnits: -HIGHLIGHT_POLYGON_OFFSET,
    });
    // The See_Through_Outline (hall-polish Req 13.9, 13.10; design choice 13): the same instances
    // again, where the depth buffer already holds something nearer, without writing depth. The
    // polygon offset keeps an outline from passing against the face it lies on.
    this.#seeThroughMaterial = new ShaderMaterial({
      defines: SEE_THROUGH_DEFINES,
      transparent: true,
      uniforms: {
        viewport: { value: this.#viewport },
        eye: { value: this.#eye },
        drawDistance: this.#drawDistance,
        seeThroughRange: { value: this.#seeThroughRange },
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      side: DoubleSide,
      depthFunc: GreaterDepth,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -HIGHLIGHT_POLYGON_OFFSET,
      polygonOffsetUnits: -HIGHLIGHT_POLYGON_OFFSET,
    });
    // The Equipment See_Through_Outline (Req 42.3, 42.4): the same test, but against the depth of
    // the point where the line from the eye enters the item's own Rack, which the fragment shader
    // writes, so the item's own Rack_Frame, Rack_Core, Blanking_Panels, and other Equipment never
    // make it pass and a unit in plain view shows no dashed line.
    this.#ownRackMaterial = new ShaderMaterial({
      defines: { ...SEE_THROUGH_DEFINES, OWN_RACK: "" },
      transparent: true,
      uniforms: {
        viewport: { value: this.#viewport },
        eye: { value: this.#eye },
        drawDistance: this.#drawDistance,
        seeThroughRange: { value: this.#seeThroughRange },
        modelViewProjection: { value: this.#modelViewProjection },
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      side: DoubleSide,
      depthFunc: GreaterDepth,
      depthWrite: false,
    });
    // The Change_Pulse (Req 16.1 to 16.3): its own segments only, depth tested as the highlights
    // in view, blended at the pulse's opacity.
    this.#pulseMaterial = new ShaderMaterial({
      defines: { CHANGE_PULSE: "" },
      uniforms: {
        viewport: { value: this.#viewport },
        eye: { value: this.#eye },
        drawDistance: this.#drawDistance,
        pulseRange: { value: this.#pulseRange },
        pulseAlpha: this.#pulseAlpha,
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -HIGHLIGHT_POLYGON_OFFSET,
      polygonOffsetUnits: -HIGHLIGHT_POLYGON_OFFSET,
    });
    this.#buffer = new InstancedInterleavedBuffer(new Float32Array(0), HIGHLIGHT_SEGMENT_STRIDE);
    this.#geometry = segmentQuad();
    [this.#mesh, this.#seeThroughMesh, this.#ownRackMesh, this.#pulseMesh] = this.#createMeshes(64);
    this.object.add(this.#mesh, this.#seeThroughMesh, this.#ownRackMesh, this.#pulseMesh);
    options.parent.add(this.object);
  }

  /** The highlights last built; undefined before the first build or while no Data_Hall is open. */
  get model(): HighlightModel | undefined {
    return this.#model;
  }

  /** The mesh of the highlights in view. */
  get mesh(): Mesh {
    return this.#mesh;
  }

  /**
   * The mesh of the See_Through_Outline pass of the Component and Link highlights, over the same
   * instance buffer.
   */
  get seeThroughMesh(): Mesh {
    return this.#seeThroughMesh;
  }

  /**
   * The mesh of the See_Through_Outline pass of the Equipment highlights, with the own-Rack test
   * (Req 42.3, 42.4), over the same instance buffer.
   */
  get ownRackSeeThroughMesh(): Mesh {
    return this.#ownRackMesh;
  }

  /**
   * The segments that the See_Through_Outline pass draws: those of the Selected_Item, the
   * Associated_Items, and the Selected_Group_Entity members, never the Health_Summary highlight
   * before them or the Hover_Outline and Focus_Outline after them.
   */
  get seeThroughRange(): SegmentRange {
    return { from: this.#seeThroughRange.x, to: this.#seeThroughRange.y };
  }

  /** The mesh of the Change_Pulse pass, over the same instance buffer. */
  get pulseMesh(): Mesh {
    return this.#pulseMesh;
  }

  /** The segments of the Change_Pulse, after the Hover_Outline and Focus_Outline; empty: none. */
  get pulseRange(): SegmentRange {
    return { from: this.#pulseRange.x, to: this.#pulseRange.y };
  }

  /** The margin and opacity of the Change_Pulse drawn in the last frame; null while none is. */
  get pulse(): PulseFrame | null {
    return this.#pulseBuilt === null ? null : { ...this.#pulseBuilt };
  }

  /** Builds the highlights again in the next frame, as after a change set (task 15.6). */
  rebuild(): void {
    this.#dirty = true;
  }

  update(frame: FrameContext): void {
    if (this.#disposed) return;
    const source = this.#options.source();
    if (source === null) {
      this.#setPulsing(false);
      this.#clear();
      return;
    }
    const eye = frame.camera.pose.position;
    this.#eye.set(eye.x, eye.y, eye.z);
    this.#drawDistance.value = source.drawDistance;
    const outlines = source.outlines ?? NO_OUTLINES;
    const pulse = this.#pulseFrame(source, frame);
    this.#setPulsing(pulse !== null);
    this.#pulseAlpha.value = pulse?.alpha ?? 0;
    const pulseCurrent =
      !this.#pulseStale &&
      (pulse === null
        ? this.#pulseBuilt === null
        : this.#pulseBuilt !== null && this.#pulseBuilt.margin === pulse.margin);
    const built = this.#built;
    let base = this.#base;
    // The Camera_Side_Face of each highlighted Equipment item is chosen at each frame, so the
    // highlights are built again when the camera crosses the halfway plane of one (Req 42.2).
    const baseCurrent =
      !this.#dirty &&
      built !== undefined &&
      base !== undefined &&
      sameInputs(built, source) &&
      sameSides(built, eye);
    if (baseCurrent && this.#outlines === outlines && pulseCurrent) {
      if (pulse !== null) this.#pulseBuilt = pulse;
      return;
    }

    if (!baseCurrent || base === undefined) {
      const summaryCurrent =
        built !== undefined &&
        !this.#dirty &&
        built.state === source.state &&
        built.version === source.state.version &&
        built.geometry === source.geometry &&
        built.pick === source.pick;
      const summary = summaryCurrent
        ? built.summary
        : summaryHighlight(source.state, source.geometry, source.pick);
      const heavySelection = heavySelectionFor(source);
      base = buildHighlights({ ...source, summary, eye, heavySelection });
      this.#built = {
        heavySelection,
        sides: sidesOf(base, source.geometry, eye),
        state: source.state,
        version: source.state.version,
        geometry: source.geometry,
        declarations: source.declarations,
        layersOn: source.layersOn,
        selection: source.selection,
        associations: source.associations,
        pick: source.pick,
        summary,
      };
      this.#dirty = false;
      this.#base = base;
    }
    // The Hover_Outline and Focus_Outline follow the other highlights in the buffer, so a hover
    // alone rebuilds and uploads only them, and shows in this frame (hall-polish Req 10.1).
    this.#outlines = outlines;
    if (!baseCurrent) this.#seeThroughRange.set(...seeThroughRangeOf(base));
    const withOutlines = concatHighlights(base, buildOutlines(source, outlines, source.selection));
    // The Change_Pulse follows the outlines, outside the See_Through_Outline range (Req 16.1).
    const pulses =
      pulse === null
        ? NO_HIGHLIGHTS
        : buildPulses(source, this.#pulseKeys, {
            ...CHANGE_PULSE_STYLE,
            equipmentMargin: pulse.margin,
          });
    this.#pulseBuilt = pulse;
    this.#pulseStale = false;
    const model = concatHighlights(withOutlines, pulses);
    this.#pulseRange.set(withOutlines.segmentCount, model.segmentCount);
    this.#model = model;
    this.#upload(model, baseCurrent ? base.segmentCount : 0);
  }

  /**
   * The Change_Pulse of this frame: a new change set of the open Data_Hall starts one on its
   * `pulseTargets` at the frame's time; null once it is over or while none runs (Req 16.1 to 16.5).
   */
  #pulseFrame(source: HighlightSource, frame: FrameContext): PulseFrame | null {
    const changes = source.changes ?? null;
    if (changes === null || changes.dataHallId !== source.state.dataHallId) {
      // A load, a reconnection, or a close drops the pulse, and a later load pulses nothing.
      this.#pulseSequence = changes?.sequence;
      this.#pulseKeys = [];
      return null;
    }
    if (changes.sequence !== this.#pulseSequence) {
      this.#pulseSequence = changes.sequence;
      this.#pulseStart = frame.time;
      this.#pulseKeys = pulseTargets(
        { equipment: new Set(changes.equipment) },
        source.geometry,
        frame.camera,
        CHANGE_PULSE_MAX,
        source.cullSettings,
      );
      this.#pulseStale = true;
    }
    if (this.#pulseKeys.length === 0) return null;
    const pulse = pulseFrame(frame.time - this.#pulseStart, source.reducedMotion === true);
    if (pulse === null) this.#pulseKeys = [];
    return pulse;
  }

  /** Reports the start and the end of a Change_Pulse through `onPulse`. */
  #setPulsing(running: boolean): void {
    if (running === this.#pulsing) return;
    this.#pulsing = running;
    this.#options.onPulse?.(running);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#setPulsing(false);
    this.#disposed = true;
    this.object.remove(this.#mesh, this.#seeThroughMesh, this.#ownRackMesh, this.#pulseMesh);
    this.#geometry.dispose();
    this.#material.dispose();
    this.#seeThroughMaterial.dispose();
    this.#ownRackMaterial.dispose();
    this.#pulseMaterial.dispose();
    this.#options.parent.remove(this.object);
  }

  /** Uploads the segments of `model` from segment `start` on; the earlier ones are in place. */
  #upload(model: HighlightModel, start = 0): void {
    const count = model.segmentCount;
    let from = start;
    if (count * HIGHLIGHT_SEGMENT_STRIDE > this.#buffer.array.length) {
      from = 0;
      let capacity = Math.max(64, this.#buffer.array.length / HIGHLIGHT_SEGMENT_STRIDE);
      while (capacity < count) capacity *= 2;
      this.object.remove(this.#mesh, this.#seeThroughMesh, this.#ownRackMesh, this.#pulseMesh);
      this.#geometry.dispose();
      this.#geometry = segmentQuad();
      [this.#mesh, this.#seeThroughMesh, this.#ownRackMesh, this.#pulseMesh] =
        this.#createMeshes(capacity);
      this.object.add(this.#mesh, this.#seeThroughMesh, this.#ownRackMesh, this.#pulseMesh);
    }
    const array = this.#buffer.array as Float32Array;
    const first = from * HIGHLIGHT_SEGMENT_STRIDE;
    if (from === 0) {
      highlightSegmentArray(model, array);
    } else {
      let offset = 0;
      for (const instance of model.instances) {
        if (offset >= first) array.set(instance.segments, offset);
        offset += instance.segments.length;
      }
    }
    const length = count * HIGHLIGHT_SEGMENT_STRIDE - first;
    if (length > 0) {
      this.#buffer.clearUpdateRanges();
      this.#buffer.addUpdateRange(first, length);
      this.#buffer.needsUpdate = true;
    }
    this.#geometry.instanceCount = count;
  }

  /**
   * The mesh of the highlights in view, the meshes of the two See_Through_Outline passes, and the
   * mesh of the Change_Pulse, all over one instance buffer of `capacity` segments: one instanced
   * draw each.
   */
  #createMeshes(capacity: number): [Mesh, Mesh, Mesh, Mesh] {
    this.#buffer = new InstancedInterleavedBuffer(
      new Float32Array(capacity * HIGHLIGHT_SEGMENT_STRIDE),
      HIGHLIGHT_SEGMENT_STRIDE,
    );
    this.#buffer.setUsage(DynamicDrawUsage);
    for (const [name, size, offset] of SEGMENT_ATTRIBUTES) {
      this.#geometry.setAttribute(name, new InterleavedBufferAttribute(this.#buffer, size, offset));
    }
    this.#geometry.instanceCount = 0;
    const create = (material: ShaderMaterial, order: number): Mesh => {
      const mesh = new Mesh(this.#geometry, material);
      // The highlights spread over the Data_Hall; the GPU clips what lies outside the view.
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      mesh.onBeforeRender = (renderer: WebGLRenderer) => {
        renderer.getDrawingBufferSize(this.#viewport);
      };
      return mesh;
    };
    const ownRack = create(this.#ownRackMaterial, SEE_THROUGH_RENDER_ORDER);
    ownRack.onBeforeRender = (renderer: WebGLRenderer, _scene: Scene, camera: Camera) => {
      renderer.getDrawingBufferSize(this.#viewport);
      // From the layer's frame to clip space, for the depth of the own Rack's entry point.
      this.#modelViewProjection
        .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        .multiply(ownRack.matrixWorld);
    };
    return [
      create(this.#material, HIGHLIGHT_RENDER_ORDER),
      create(this.#seeThroughMaterial, SEE_THROUGH_RENDER_ORDER),
      ownRack,
      create(this.#pulseMaterial, CHANGE_PULSE_RENDER_ORDER),
    ];
  }

  #clear(): void {
    if (this.#built === undefined && this.#model === undefined) return;
    this.#built = undefined;
    this.#base = undefined;
    this.#outlines = NO_OUTLINES;
    this.#model = undefined;
    this.#seeThroughRange.set(0, 0);
    this.#pulseRange.set(0, 0);
    this.#pulseKeys = [];
    this.#pulseBuilt = null;
    this.#pulseAlpha.value = 0;
    this.#geometry.instanceCount = 0;
  }
}

/**
 * The See_Through_Outline segments of `base`, `[from, to)`: everything after the Health_Summary
 * highlight, which `buildHighlights` puts first, up to the end of `base`, after which the
 * Hover_Outline and Focus_Outline follow.
 */
function seeThroughRangeOf(base: HighlightModel): [number, number] {
  let from = 0;
  for (const instance of base.instances) {
    if (instance.role !== "summary") break;
    from += instance.segments.length / HIGHLIGHT_SEGMENT_STRIDE;
  }
  return [from, base.segmentCount];
}

/** The Camera_Side_Face from `eye` of each Equipment item that `model` highlights. */
function sidesOf(
  model: HighlightModel,
  geometry: HallGeometry,
  eye: Vec3,
): Map<EntityKey, CameraSideFace> {
  const sides = new Map<EntityKey, CameraSideFace>();
  for (const instance of model.instances) {
    if (instance.target !== "equipment") continue;
    const key = instance.key as EntityKey;
    const equipment = geometry.equipment.get(key);
    if (equipment !== undefined) sides.set(key, cameraSideFace(equipment, eye));
  }
  return sides;
}

/** Whether every highlighted Equipment item has the Camera_Side_Face from `eye` of the build. */
function sameSides(built: Built, eye: Vec3): boolean {
  for (const [key, face] of built.sides) {
    const equipment = built.geometry.equipment.get(key);
    if (equipment !== undefined && cameraSideFace(equipment, eye) !== face) return false;
  }
  return true;
}

/**
 * Whether the source's Selected_Item takes the heavier Selected_Item highlight: its
 * `heavySelection`, else what `outlineFor` gives under its outlines (hall-polish Req 43.2, 43.3).
 */
function heavySelectionFor(source: HighlightSource): boolean {
  return (
    source.heavySelection ?? heavySelectionOf(source.selection, source.outlines ?? NO_OUTLINES)
  );
}

/** Whether the source holds the inputs of the last build, by identity and state version. */
function sameInputs(built: Built, source: HighlightSource): boolean {
  return (
    built.heavySelection === heavySelectionFor(source) &&
    built.state === source.state &&
    built.version === source.state.version &&
    built.geometry === source.geometry &&
    built.declarations === source.declarations &&
    built.layersOn === source.layersOn &&
    built.selection === source.selection &&
    built.associations === source.associations &&
    built.pick === source.pick
  );
}
