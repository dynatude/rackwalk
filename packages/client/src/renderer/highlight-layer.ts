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
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  GreaterDepth,
  Group,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  type Object3D,
  ShaderMaterial,
  Uint16BufferAttribute,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import type { AppStore } from "../app/store.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import { type HighlightSet, type SummaryPick, summaryHighlight } from "../health/summary.js";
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
  HIGHLIGHT_OFFSETS,
  HIGHLIGHT_PATTERN_GLSL,
  HIGHLIGHT_RIM_GLSL,
  HIGHLIGHT_SEGMENT_STRIDE,
  type HighlightModel,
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
    return {
      changes: store.equipmentChanges.value,
      reducedMotion: options.reducedMotion?.() === true,
      ...(cullSettings === undefined ? {} : { cullSettings }),
      state,
      geometry: hall,
      declarations: store.declarations.value,
      layersOn: store.layersOn.value,
      selection: store.selection.value,
      associations: store.associations.value,
      pick: store.healthSummaryHighlight.value,
      drawDistance: drawDistance(),
      outlines: outlines(),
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
attribute float segWidth;
attribute float segMinPixels;
attribute float segHollow;
attribute vec3 segCullPoint;
attribute float segCullFlag;
uniform vec2 viewport;
uniform vec3 eye;
uniform float drawDistance;
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vSidePixels;
varying float vHalfPixels;
varying float vHollow;
const float CLIP_Z = -0.001;
${HIGHLIGHT_RIM_GLSL}
#ifdef SEE_THROUGH
uniform vec2 seeThroughRange;
#endif
#if defined(HIDE_PULSE) || defined(CHANGE_PULSE)
uniform vec2 pulseRange;
#endif
void main() {
  vec4 hidden = vec4(0.0, 0.0, 2.0, 1.0);
  float width = segWidth;
  float minPixels = segMinPixels;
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
  // Only the cached selection and association highlights, in the See_Through_Outline style.
  float instance = float(gl_InstanceID);
  if (instance < seeThroughRange.x || instance >= seeThroughRange.y) {
    gl_Position = hidden;
    return;
  }
  width *= SEE_THROUGH_WIDTH_SHARE;
  minPixels *= SEE_THROUGH_WIDTH_SHARE;
  pattern = SEE_THROUGH_PATTERN_CODE;
#endif
  if (segCullFlag > 0.5 && distance(eye, segCullPoint) > drawDistance) {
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
  vec2 sa = ca.xy / ca.w * halfViewport;
  vec2 sb = cb.xy / cb.w * halfViewport;
  vec2 dir = sb - sa;
  float len = length(dir);
  vec2 normal = len > 1e-6 ? vec2(-dir.y, dir.x) / len : vec2(0.0, 1.0);
  bool atEnd = corner.x > 0.5;
  vec4 c = atEnd ? cb : ca;
  float pixelsPerMetre = projectionMatrix[1][1] * halfViewport.y / c.w;
  float halfPixels = 0.5 * max(width * pixelsPerMetre, minPixels);
  float quadHalf = halfPixels + HIGHLIGHT_RIM_PIXELS;
  c.xy += normal * corner.y * quadHalf / halfViewport * c.w;
  gl_Position = c;
  vColor = segColor;
  vPattern = pattern;
  vAlong = atEnd ? alongB : alongA;
  vSidePixels = corner.y * quadHalf;
  vHalfPixels = halfPixels;
  vHollow = segHollow;
}
`;

const SEGMENT_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vSidePixels;
varying float vHalfPixels;
varying float vHollow;
${HIGHLIGHT_PATTERN_GLSL}
${HIGHLIGHT_RIM_GLSL}
#ifdef CHANGE_PULSE
uniform float pulseAlpha;
#endif
void main() {
  float band = highlightCross(vSidePixels, vHalfPixels, vHollow);
  if (band < 0.5) discard;
  if (!highlightPatternLit(vPattern, vAlong)) discard;
#ifdef CHANGE_PULSE
  gl_FragColor = vec4(band > 1.5 ? vColor : HIGHLIGHT_RIM_COLOR, pulseAlpha);
#else
  gl_FragColor = vec4(band > 1.5 ? vColor : HIGHLIGHT_RIM_COLOR, 1.0);
#endif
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
  ["segWidth", 1, HIGHLIGHT_OFFSETS.width],
  ["segMinPixels", 1, HIGHLIGHT_OFFSETS.minPixels],
  ["segHollow", 1, HIGHLIGHT_OFFSETS.hollow],
  ["segCullPoint", 3, HIGHLIGHT_OFFSETS.cullPoint],
  ["segCullFlag", 1, HIGHLIGHT_OFFSETS.cullFlag],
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
  readonly #seeThroughRange = new Vector2(0, 0);
  readonly #pulseMaterial: ShaderMaterial;
  readonly #pulseRange = new Vector2(0, 0);
  readonly #pulseAlpha = { value: 0 };
  #geometry: InstancedBufferGeometry;
  #mesh: Mesh;
  /** The See_Through_Outline pass over the same instance buffer (hall-polish task 15.2). */
  #seeThroughMesh: Mesh;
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
    this.#material = new ShaderMaterial({
      defines: { HIDE_PULSE: "" },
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
    [this.#mesh, this.#seeThroughMesh, this.#pulseMesh] = this.#createMeshes(64);
    this.object.add(this.#mesh, this.#seeThroughMesh, this.#pulseMesh);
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

  /** The mesh of the See_Through_Outline pass, over the same instance buffer. */
  get seeThroughMesh(): Mesh {
    return this.#seeThroughMesh;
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
    const baseCurrent =
      !this.#dirty && built !== undefined && base !== undefined && sameInputs(built, source);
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
      base = buildHighlights({ ...source, summary });
      this.#built = {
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
    const withOutlines = concatHighlights(base, buildOutlines(source, outlines));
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
    this.object.remove(this.#mesh, this.#seeThroughMesh, this.#pulseMesh);
    this.#geometry.dispose();
    this.#material.dispose();
    this.#seeThroughMaterial.dispose();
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
      this.object.remove(this.#mesh, this.#seeThroughMesh, this.#pulseMesh);
      this.#geometry.dispose();
      this.#geometry = segmentQuad();
      [this.#mesh, this.#seeThroughMesh, this.#pulseMesh] = this.#createMeshes(capacity);
      this.object.add(this.#mesh, this.#seeThroughMesh, this.#pulseMesh);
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
   * The mesh of the highlights in view and the mesh of the See_Through_Outline pass, both over
   * one instance buffer of `capacity` segments: one instanced draw each.
   */
  #createMeshes(capacity: number): [Mesh, Mesh, Mesh] {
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
    return [
      create(this.#material, HIGHLIGHT_RENDER_ORDER),
      create(this.#seeThroughMaterial, SEE_THROUGH_RENDER_ORDER),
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

/** Whether the source holds the inputs of the last build, by identity and state version. */
function sameInputs(built: Built, source: HighlightSource): boolean {
  return (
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
