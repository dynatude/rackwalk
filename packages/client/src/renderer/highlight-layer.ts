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
// milliseconds of Requirement 5, criterion 6.
//
// Every segment of every highlight is one instance of a quad that the vertex shader spreads across
// the screen between the segment's ends, never thinner than its least pixel width, as the Link
// layer does. The fragment shader cuts the highlight's pattern from the pattern units along the
// outline or route (`HIGHLIGHT_PATTERN_GLSL`) and, for the band around a Link, leaves the middle of
// the band empty, so the band shows as two rails on either side of the Link. A Component's
// highlight is hidden beyond the effective Component_Draw_Distance, as the Component is. The
// highlights are depth tested, so a Rack hides the highlights behind it, and a polygon offset keeps
// them in front of the faces they lie on.
import type { ExtensionDeclarationPublic } from "@rackwalk/contract";
import {
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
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
  buildHighlights,
  HIGHLIGHT_OFFSETS,
  HIGHLIGHT_PATTERN_GLSL,
  HIGHLIGHT_SEGMENT_STRIDE,
  type HighlightModel,
  highlightSegmentArray,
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
}

export interface HighlightLayerOptions {
  /** The object the layer's mesh is added to, normally `HallRenderer.scene`. */
  parent: Object3D;
  /** The open Data_Hall and its selection, or `null` when none is open. */
  source(): HighlightSource | null;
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
): () => HighlightSource | null {
  return () => {
    const state = store.displayed.value;
    const hall = geometry();
    if (state === null || hall === null || hall.dataHallId !== state.dataHallId) return null;
    return {
      state,
      geometry: hall,
      declarations: store.declarations.value,
      layersOn: store.layersOn.value,
      selection: store.selection.value,
      associations: store.associations.value,
      pick: store.healthSummaryHighlight.value,
      drawDistance: drawDistance(),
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
varying float vSide;
varying float vHollow;
const float CLIP_Z = -0.001;
void main() {
  vec4 hidden = vec4(0.0, 0.0, 2.0, 1.0);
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
  float halfPixels = 0.5 * max(segWidth * pixelsPerMetre, segMinPixels);
  c.xy += normal * corner.y * halfPixels / halfViewport * c.w;
  gl_Position = c;
  vColor = segColor;
  vPattern = segPattern;
  vAlong = atEnd ? alongB : alongA;
  vSide = corner.y;
  vHollow = segHollow;
}
`;

const SEGMENT_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vSide;
varying float vHollow;
${HIGHLIGHT_PATTERN_GLSL}
void main() {
  if (abs(vSide) < vHollow) discard;
  if (!highlightPatternLit(vPattern, vAlong)) discard;
  gl_FragColor = vec4(vColor, 1.0);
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
const HIGHLIGHT_RENDER_ORDER = 3;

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
  #geometry: InstancedBufferGeometry;
  #mesh: Mesh;
  #buffer: InstancedInterleavedBuffer;
  #built: Built | undefined;
  #model: HighlightModel | undefined;
  #dirty = false;
  #disposed = false;

  constructor(options: HighlightLayerOptions) {
    this.#options = options;
    this.#material = new ShaderMaterial({
      uniforms: {
        viewport: { value: this.#viewport },
        eye: { value: this.#eye },
        drawDistance: this.#drawDistance,
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      side: DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -HIGHLIGHT_POLYGON_OFFSET,
      polygonOffsetUnits: -HIGHLIGHT_POLYGON_OFFSET,
    });
    this.#buffer = new InstancedInterleavedBuffer(new Float32Array(0), HIGHLIGHT_SEGMENT_STRIDE);
    this.#geometry = segmentQuad();
    this.#mesh = this.#createMesh(64);
    this.object.add(this.#mesh);
    options.parent.add(this.object);
  }

  /** The highlights last built; undefined before the first build or while no Data_Hall is open. */
  get model(): HighlightModel | undefined {
    return this.#model;
  }

  /** Builds the highlights again in the next frame, as after a change set (task 15.6). */
  rebuild(): void {
    this.#dirty = true;
  }

  update(frame: FrameContext): void {
    if (this.#disposed) return;
    const source = this.#options.source();
    if (source === null) {
      this.#clear();
      return;
    }
    const eye = frame.camera.pose.position;
    this.#eye.set(eye.x, eye.y, eye.z);
    this.#drawDistance.value = source.drawDistance;
    const built = this.#built;
    if (!this.#dirty && built !== undefined && sameInputs(built, source)) return;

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
    const model = buildHighlights({ ...source, summary });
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
    this.#model = model;
    this.#upload(model);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.object.remove(this.#mesh);
    this.#geometry.dispose();
    this.#material.dispose();
    this.#options.parent.remove(this.object);
  }

  #upload(model: HighlightModel): void {
    const count = model.segmentCount;
    if (count * HIGHLIGHT_SEGMENT_STRIDE > this.#buffer.array.length) {
      let capacity = Math.max(64, this.#buffer.array.length / HIGHLIGHT_SEGMENT_STRIDE);
      while (capacity < count) capacity *= 2;
      this.object.remove(this.#mesh);
      this.#geometry.dispose();
      this.#geometry = segmentQuad();
      this.#mesh = this.#createMesh(capacity);
      this.object.add(this.#mesh);
    }
    highlightSegmentArray(model, this.#buffer.array as Float32Array);
    this.#buffer.clearUpdateRanges();
    this.#buffer.addUpdateRange(0, count * HIGHLIGHT_SEGMENT_STRIDE);
    this.#buffer.needsUpdate = true;
    this.#geometry.instanceCount = count;
  }

  #createMesh(capacity: number): Mesh {
    this.#buffer = new InstancedInterleavedBuffer(
      new Float32Array(capacity * HIGHLIGHT_SEGMENT_STRIDE),
      HIGHLIGHT_SEGMENT_STRIDE,
    );
    this.#buffer.setUsage(DynamicDrawUsage);
    for (const [name, size, offset] of SEGMENT_ATTRIBUTES) {
      this.#geometry.setAttribute(name, new InterleavedBufferAttribute(this.#buffer, size, offset));
    }
    this.#geometry.instanceCount = 0;
    const mesh = new Mesh(this.#geometry, this.#material);
    // The highlights spread over the Data_Hall; the GPU clips what lies outside the view.
    mesh.frustumCulled = false;
    mesh.renderOrder = HIGHLIGHT_RENDER_ORDER;
    mesh.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getDrawingBufferSize(this.#viewport);
    };
    return mesh;
  }

  #clear(): void {
    if (this.#built === undefined && this.#model === undefined) return;
    this.#built = undefined;
    this.#model = undefined;
    this.#geometry.instanceCount = 0;
  }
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
