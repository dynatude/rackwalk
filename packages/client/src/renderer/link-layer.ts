// The Link layer of the Hall_Renderer (hall-view tasks.md, task 15.4; design choices 5 and 16;
// Requirement 3, criterion 17; Requirement 10, criteria 6 to 10, 17, and 21). Impure and kept
// thin: the draw set and the routes are `visibleLinkRoutes`, and the instance data is the pure
// `../render-model/link-instances.ts`.
//
// Every segment of every drawn Link is one instance of a quad that the vertex shader spreads
// across the screen between the segment's ends: a ribbon of the segment's world width, never
// thinner than its least pixel width. A plain line has no world width and a constant 1.5 px; while
// the Reduced_Detail_Mode is active every Link is a single-pixel line, and the render target has
// no multisampling (design choice 16). The fragment shader cuts the Link's Health_State dash
// pattern from the distance along the route, so the pattern runs on across the bends, and, for a
// dashed Link, the down-dash over it (`LINK_PATTERN_GLSL`; network-topology design choice 12).
//
// Links are drawn at any distance (Requirement 10, criterion 6): the layer applies no distance
// test, and the GPU clips the parts outside the view.
import type { ItemKey, LinkKey } from "@rackwalk/contract";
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
  Vector4,
  type WebGLRenderer,
} from "three";
import type { HallGeometry } from "../geometry/place-hall.js";
import type { Vec3 } from "../geometry/vec.js";
import type { AppearanceRegistry } from "../render-model/appearances.js";
import { visibleLinkRoutes } from "../render-model/draw-set.js";
import {
  buildLinkInstances,
  LINK_PATTERN_GLSL,
  LINK_PATTERN_TABLE,
  LINK_SEGMENT_STRIDE,
  type LinkInstanceContext,
  type LinkInstanceSet,
  linkSegmentArray,
  SEGMENT_OFFSETS,
} from "../render-model/link-instances.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { HallDrawSource } from "./component-layer.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";

export interface LinkLayerOptions {
  /** The object the layer's mesh is added to, normally `HallRenderer.scene`. */
  parent: Object3D;
  /** The open Data_Hall and the frame settings, or `null` when none is open. */
  source(): HallDrawSource | null;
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
attribute float segDashed;
uniform vec2 viewport;
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vDashed;
const float CLIP_Z = -0.001;
void main() {
  vec4 a = modelViewMatrix * vec4(segStart, 1.0);
  vec4 b = modelViewMatrix * vec4(segEnd, 1.0);
  if (a.z > CLIP_Z && b.z > CLIP_Z) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  float alongA = segAlong.x;
  float alongB = segAlong.y;
  // Cut the part behind the eye, so both ends project in front of it.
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
  // Pixels per metre across the view at this end's depth.
  float pixelsPerMetre = projectionMatrix[1][1] * halfViewport.y / c.w;
  float halfPixels = 0.5 * max(segWidth * pixelsPerMetre, segMinPixels);
  c.xy += normal * corner.y * halfPixels / halfViewport * c.w;
  gl_Position = c;
  vColor = segColor;
  vPattern = segPattern;
  vAlong = atEnd ? alongB : alongA;
  vDashed = segDashed;
}
`;

const SEGMENT_FRAGMENT_SHADER = /* glsl */ `
uniform vec4 patterns[${LINK_PATTERN_TABLE.length}];
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vDashed;
${LINK_PATTERN_GLSL}
void main() {
  if (!linkPatternLit(patterns[int(vPattern + 0.5)], vDashed, vAlong)) discard;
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
  ["segStart", 3, SEGMENT_OFFSETS.start],
  ["segEnd", 3, SEGMENT_OFFSETS.end],
  ["segColor", 3, SEGMENT_OFFSETS.color],
  ["segPattern", 1, SEGMENT_OFFSETS.pattern],
  ["segAlong", 2, SEGMENT_OFFSETS.along],
  ["segWidth", 1, SEGMENT_OFFSETS.width],
  ["segMinPixels", 1, SEGMENT_OFFSETS.minPixels],
  ["segDashed", 1, SEGMENT_OFFSETS.dashed],
] as const;

export class LinkLayer implements RenderLayer {
  /** Holds the layer's mesh. */
  readonly object = new Group();
  readonly #options: LinkLayerOptions;
  readonly #viewport = new Vector2(1, 1);
  readonly #material: ShaderMaterial;
  readonly #changed = new Set<ItemKey>();
  #geometry: InstancedBufferGeometry;
  #mesh: Mesh;
  #buffer: InstancedInterleavedBuffer;
  #set: LinkInstanceSet | undefined;
  #routes: ReadonlyMap<LinkKey, readonly Vec3[]> = new Map();
  #state: DisplayedState | undefined;
  #version = -1;
  #hall: HallGeometry | undefined;
  #registry: AppearanceRegistry | undefined;
  #context: LinkInstanceContext | undefined;

  constructor(options: LinkLayerOptions) {
    this.#options = options;
    this.#material = new ShaderMaterial({
      uniforms: {
        viewport: { value: this.#viewport },
        patterns: {
          value: LINK_PATTERN_TABLE.map((p) => new Vector4(...p.dashes)),
        },
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      // The quad turns with the view, so either winding may face the camera.
      side: DoubleSide,
    });
    this.#buffer = new InstancedInterleavedBuffer(new Float32Array(0), LINK_SEGMENT_STRIDE);
    this.#geometry = segmentQuad();
    this.#mesh = this.#createMesh(64);
    this.object.add(this.#mesh);
    options.parent.add(this.object);
  }

  /** Marks the instances of the named Links for a rebuild in the next frame. */
  rebuild(keys: Iterable<ItemKey>): void {
    for (const key of keys) this.#changed.add(key);
  }

  update(frame: FrameContext): void {
    const source = this.#options.source();
    if (source === null) {
      this.#clear();
      return;
    }
    const { state, geometry, settings, registry } = source;
    const routes = visibleLinkRoutes(state, geometry, frame.camera, settings);
    const reducedDetail = frame.reducedDetail;
    if (
      this.#changed.size === 0 &&
      state === this.#state &&
      state.version === this.#version &&
      geometry === this.#hall &&
      registry === this.#registry &&
      settings.declarations === this.#context?.declarations &&
      reducedDetail === this.#context.reducedDetail &&
      sameRoutes(routes, this.#routes)
    ) {
      return;
    }
    const context: LinkInstanceContext =
      this.#context !== undefined &&
      this.#context.declarations === settings.declarations &&
      this.#context.registry === registry &&
      this.#context.reducedDetail === reducedDetail
        ? this.#context
        : { declarations: settings.declarations, registry, reducedDetail };
    const previous = state === this.#state ? this.#set : undefined;
    this.#set = buildLinkInstances(state, routes, context, previous, this.#changed);
    this.#changed.clear();
    this.#routes = routes;
    this.#state = state;
    this.#version = state.version;
    this.#hall = geometry;
    this.#registry = registry;
    this.#context = context;
    this.#upload(this.#set);
  }

  dispose(): void {
    this.object.remove(this.#mesh);
    this.#geometry.dispose();
    this.#material.dispose();
    this.#options.parent.remove(this.object);
  }

  #upload(set: LinkInstanceSet): void {
    const count = set.segmentCount;
    if (count * LINK_SEGMENT_STRIDE > this.#buffer.array.length) {
      let capacity = Math.max(64, this.#buffer.array.length / LINK_SEGMENT_STRIDE);
      while (capacity < count) capacity *= 2;
      this.object.remove(this.#mesh);
      this.#geometry.dispose();
      this.#geometry = segmentQuad();
      this.#mesh = this.#createMesh(capacity);
      this.object.add(this.#mesh);
    }
    const array = this.#buffer.array as Float32Array;
    linkSegmentArray(set, array);
    this.#buffer.clearUpdateRanges();
    this.#buffer.addUpdateRange(0, count * LINK_SEGMENT_STRIDE);
    this.#buffer.needsUpdate = true;
    this.#geometry.instanceCount = count;
  }

  #createMesh(capacity: number): Mesh {
    this.#buffer = new InstancedInterleavedBuffer(
      new Float32Array(capacity * LINK_SEGMENT_STRIDE),
      LINK_SEGMENT_STRIDE,
    );
    this.#buffer.setUsage(DynamicDrawUsage);
    for (const [name, size, offset] of SEGMENT_ATTRIBUTES) {
      this.#geometry.setAttribute(name, new InterleavedBufferAttribute(this.#buffer, size, offset));
    }
    this.#geometry.instanceCount = 0;
    const mesh = new Mesh(this.#geometry, this.#material);
    // Links span the Data_Hall, and the draw set has already culled them.
    mesh.frustumCulled = false;
    // The render target has the drawing buffer's size (`hall-renderer.ts`).
    mesh.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getDrawingBufferSize(this.#viewport);
    };
    return mesh;
  }

  #clear(): void {
    if (this.#set === undefined) return;
    this.#set = undefined;
    this.#routes = new Map();
    this.#state = undefined;
    this.#hall = undefined;
    this.#geometry.instanceCount = 0;
  }
}

/** Whether the two route maps hold the same keys, in the same order, with the same point arrays. */
export function sameRoutes(
  a: ReadonlyMap<LinkKey, readonly Vec3[]>,
  b: ReadonlyMap<LinkKey, readonly Vec3[]>,
): boolean {
  if (a.size !== b.size) return false;
  const other = b.entries();
  for (const [key, points] of a) {
    const next = other.next();
    if (next.done === true || next.value[0] !== key || next.value[1] !== points) return false;
  }
  return true;
}
