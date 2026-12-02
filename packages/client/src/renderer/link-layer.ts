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
// The pattern is drawn from its coverage of each pixel along the route and blended by it, so a
// dash end holds still when the camera moves by less than a pixel (hall-polish Requirement 9,
// criterion 10; checked in `test/browser/hall-patterns.browser.ts`).
// It lengthens the whole drawing by `linkPatternScale` at the fragment's pixels per metre, so each
// dash and gap is at least 3 pixels long (hall-polish Requirement 8, criterion 10; decisions
// item 3). A Link with the tier cue has its quad widened by the sleeve flanks, which the fragment
// shader keeps only inside the sleeve bands (`LINK_SLEEVE_GLSL`; Requirement 8, criteria 8, 9).
// A Link with beads has its quad widened to the bead radius, and the fragment shader keeps a bead
// pixel only where the line itself is lit (`LINK_BEAD_GLSL`; network-topology design choice 22).
// The core of each Link at least 3 px wide is shaded across its width, the edge at 65 percent of
// the centre's luminance (`LINK_SHADE_GLSL`; criterion 6); the `shading` uniform turns this off
// while the Reduced_Detail_Mode is active (criterion 11). The material takes the hall fog
// (`withHallLighting`).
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
import { type Dimming, type DimSource, dimSourceOf, NO_DIMMING } from "../render-model/dim.js";
import { rowReduced, visibleLinkRoutes } from "../render-model/draw-set.js";
import {
  buildLinkInstances,
  LINK_BEAD_GLSL,
  LINK_DOWN_DASH,
  LINK_PATTERN_GLSL,
  LINK_PATTERN_TABLE,
  LINK_SEGMENT_STRIDE,
  LINK_SHADE_GLSL,
  LINK_SLEEVE_GLSL,
  LINK_TIER_SLEEVE,
  type LinkInstanceContext,
  type LinkInstanceSet,
  linkSegmentArray,
  SEGMENT_OFFSETS,
} from "../render-model/link-instances.js";
import { rackLookResolver } from "../render-model/static-hall.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { HallDrawSource } from "./component-layer.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";
import { withHallLighting } from "./lighting.js";

const glslFloat = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

export interface LinkLayerOptions {
  /** The object the layer's mesh is added to, normally `HallRenderer.scene`. */
  parent: Object3D;
  /** The open Data_Hall and the frame settings, or `null` when none is open. */
  source(): HallDrawSource | null;
  /**
   * The Dimmed_Items of the active Filter (`AppStore.dimming`): a Link whose two Components both
   * belong to them is drawn dimmed (hall-polish Req 14.2); absent: nothing is dimmed.
   */
  dimming?(): Dimming;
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
attribute float segTier;
attribute float segShortest;
attribute float segBeadSpacing;
attribute float segBeadRadius;
uniform vec2 viewport;
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vDashed;
varying float vTier;
varying float vShortest;
varying float vBeadSpacing;
varying float vBeadRadius;
varying float vSidePixels;
varying float vCorePixels;
varying float vPixelsAtUnitW;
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
  // A Link with the tier cue is widened by its sleeve flanks, which the fragment shader keeps only
  // inside the sleeve bands.
  float flankPixels = segTier > 0.5
    ? max(${glslFloat(LINK_TIER_SLEEVE.flankRatio)} * 2.0 * halfPixels, ${glslFloat(LINK_TIER_SLEEVE.minFlankPixels)})
    : 0.0;
  // A Link with beads is widened to hold them; the fragment shader keeps only the beads there.
  float beadPixels = segBeadSpacing > 0.0 ? max(segBeadRadius - 1.0, 0.0) * halfPixels : 0.0;
  float quadPixels = halfPixels + max(flankPixels, beadPixels);
  c.xy += normal * corner.y * quadPixels / halfViewport * c.w;
  gl_Position = c;
  vColor = segColor;
  vPattern = segPattern;
  vAlong = atEnd ? alongB : alongA;
  vDashed = segDashed;
  vTier = segTier;
  vShortest = segShortest;
  vBeadSpacing = segBeadSpacing;
  vBeadRadius = segBeadRadius;
  vSidePixels = corner.y * quadPixels;
  vCorePixels = halfPixels;
  vPixelsAtUnitW = projectionMatrix[1][1] * halfViewport.y;
}
`;

const SEGMENT_FRAGMENT_SHADER = /* glsl */ `
uniform vec4 patterns[${LINK_PATTERN_TABLE.length}];
uniform float shading;
varying vec3 vColor;
varying float vPattern;
varying float vAlong;
varying float vDashed;
varying float vTier;
varying float vShortest;
varying float vBeadSpacing;
varying float vBeadRadius;
varying float vSidePixels;
varying float vCorePixels;
varying float vPixelsAtUnitW;
${LINK_PATTERN_GLSL}
${LINK_SLEEVE_GLSL}
${LINK_BEAD_GLSL}
${LINK_SHADE_GLSL}
// The lit length of the dashes p (on1, off1, on2, off2) in [0, t], repeated with p's period.
float linkDashIntegral(vec4 p, float t) {
  float period = p.x + p.y + p.z + p.w;
  float k = floor(t / period);
  float u = t - k * period;
  return k * (p.x + p.z) + clamp(u, 0.0, p.x) + clamp(u - p.x - p.y, 0.0, p.z);
}
// The share of the pixel footprint w wide around t that the dashes p cover.
float linkDashCover(vec4 p, float t, float w) {
  if (p.y + p.w <= 0.0) return 1.0;
  return clamp((linkDashIntegral(p, t + 0.5 * w) - linkDashIntegral(p, t - 0.5 * w)) / w, 0.0, 1.0);
}
// The share of the pixel that the drawing of \`linkPatternLit\` covers: the Health_State pattern,
// restarting at each run of the down-dash for a dashed Link, times the down-dash.
float linkPatternCoverage(vec4 p, float dashed, float along, float w) {
  if (dashed < 0.5) return linkDashCover(p, along, w);
  vec4 down = vec4(${glslFloat(LINK_DOWN_DASH.on)}, ${glslFloat(LINK_DOWN_DASH.off)}, 0.0, 0.0);
  float t = linkMod(along, down.x + down.y);
  return linkDashCover(down, along, w) * linkDashCover(p, t, w);
}
void main() {
  // Pixels per metre at this fragment's depth, as the vertex shader measures the width.
  float pixelsPerMetre = vPixelsAtUnitW * gl_FragCoord.w;
  float scale = linkPatternScale(vShortest, pixelsPerMetre);
  float along = vAlong / scale;
  // The pixel's footprint along the route, taken outside the branches below.
  float footprint = max(fwidth(along), 1e-6);
  float shade = 1.0;
  float cover = 1.0;
  if (abs(vSidePixels) <= vCorePixels) {
    // The pattern from its coverage of the pixel, so its dash ends hold still as the camera
    // moves by less than a pixel (hall-polish Requirement 9, criterion 10).
    cover = linkPatternCoverage(patterns[int(vPattern + 0.5)], vDashed, along, footprint);
    if (cover < 0.004) discard;
    // The shading across the Link's core (hall-polish Requirement 8, criterion 6).
    shade = linkShade(vSidePixels, vCorePixels, shading);
  } else if (!(vTier > 0.5 && linkSleeveLit(vDashed, along))) {
    // Outside the core: the sleeve flanks, else the beads (network-topology design choice 22),
    // in the lengthened drawing's metres, lit only where the line itself is lit.
    float metresPerPixel = 1.0 / (pixelsPerMetre * scale);
    if (!linkBeadLit(patterns[int(vPattern + 0.5)], vDashed, vBeadSpacing, vBeadRadius, along,
        vSidePixels * metresPerPixel, vCorePixels * metresPerPixel)) discard;
  }
  gl_FragColor = vec4(vColor * shade, cover);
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
  ["segTier", 1, SEGMENT_OFFSETS.tier],
  ["segShortest", 1, SEGMENT_OFFSETS.shortest],
  ["segBeadSpacing", 1, SEGMENT_OFFSETS.beadSpacing],
  ["segBeadRadius", 1, SEGMENT_OFFSETS.beadRadius],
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
  #dimming: Dimming = NO_DIMMING;

  constructor(options: LinkLayerOptions) {
    this.#options = options;
    this.#material = new ShaderMaterial({
      uniforms: {
        viewport: { value: this.#viewport },
        patterns: {
          value: LINK_PATTERN_TABLE.map((p) => new Vector4(...p.dashes)),
        },
        // 1 with the shading across each Link, 0 while the Reduced_Detail_Mode is active.
        shading: { value: 1 },
      },
      vertexShader: SEGMENT_VERTEX_SHADER,
      fragmentShader: SEGMENT_FRAGMENT_SHADER,
      // The quad turns with the view, so either winding may face the camera.
      side: DoubleSide,
      // The dash ends blend by their coverage of the pixel; the Links still write depth.
      transparent: true,
    });
    // The hall fog, as every material of the hall scene (hall-polish Requirement 5, criterion 10).
    withHallLighting(this.#material);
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
    // The Link style row of Requirement 27's table: simple lines without the shading, the width,
    // and the tier cue (hall-polish task 14.3).
    const reducedDetail = rowReduced(frame.reducedDetail, settings, "linkStyle");
    (this.#material.uniforms.shading as { value: number }).value = reducedDetail ? 0 : 1;
    const dimming = this.#options.dimming?.() ?? NO_DIMMING;
    if (
      this.#changed.size === 0 &&
      dimming === this.#dimming &&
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
    this.#dimming = dimming;
    this.#upload(
      this.#set,
      dimming.active
        ? dimSourceOf(dimming, geometry, rackLookResolver(registry, settings.declarations))
        : undefined,
    );
  }

  dispose(): void {
    this.object.remove(this.#mesh);
    this.#geometry.dispose();
    this.#material.dispose();
    this.#options.parent.remove(this.object);
  }

  #upload(set: LinkInstanceSet, dim?: DimSource): void {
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
    linkSegmentArray(set, array, dim);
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
