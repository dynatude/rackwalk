// The block-mark layer (hall-polish tasks.md, task 41.5; design choice 29; Requirement 28,
// criteria 1 to 5 and 7 to 9): the outline strips and the floor names that
// `render-model/block-marks.ts` lays out, rebuilt by `setHall` whenever the geometry is placed
// again (`HallSync`).
//
// - The strips: one `InstancedMesh` of a horizontal unit quad, each instance over its strip
//   widened by `BLOCK_MARK_AA_MARGIN` on each side, and in the vertex shader by 1.5 pixel
//   footprints where that is more (`rwViewportHeight`, set by `update`). The fragment shader writes the block's
//   `outline` tone under the top shade, with the floor's `rwFloorLight` terms (pools, contact
//   shadows, sheen) and the fog (`withHallLighting`), and the strip's coverage of the pixel as
//   alpha, so a strip narrower than a pixel shows as its coverage (criterion 3).
// - The floor names: one Bold `TextQuads`, faded by the rule of Requirement 9, criterion 5 through
//   `projectedEmPixels` and `labelOpacity`, blended over the floor tile as drawn (the `fadedLabel`
//   rule of `render-model/equipment-instances.ts`). The fade is computed again when the camera has
//   moved more than `SIZE_LAW_SLACK` or turned, or the view changed.
// - Depth and order: the strips `BLOCK_MARK_LIFT` above the floor, depth writes off, polygon offset
//   −1, drawn after the floor; the names `BLOCK_NAME_LIFT` above it with polygon offset 2, after
//   the strips. The Floor_Guide marks, higher and opaque, stay on top.
// - The Rack-top texts (task 42.3; Requirement 28, criteria 12 to 14): a second Bold `TextQuads`
//   of the `rackTopLayout` texts, `RACK_TOP_TEXT_LIFT` above the top face with polygon offset 2,
//   visible only while the Overhead_View is active (`overheadView`, read at each frame), faded
//   like the floor names over the `rackTop` tone as drawn. They are transparent without depth
//   writes, so the opaque Links across the top cap, drawn before them, hide them where they cross.
//
// The marks take no pick (criterion 9): picks are CPU ray tests on the hall geometry, which never
// read the marks, and every mesh of the layer has an empty `raycast` and `userData.rwBlockMark`.
import {
  type BufferGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  type Object3D,
  PlaneGeometry,
  ShaderMaterial,
} from "three";
import { type HallGeometry, RACK_HEIGHT } from "../geometry/place-hall.js";
import { distance3, type Vec3, vec3 } from "../geometry/vec.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import {
  type BlockName,
  blockMarkLayout,
  type OutlineStrip,
  type RackTopText,
  rackTopLayout,
} from "../render-model/block-marks.js";
import { blockTints } from "../render-model/block-tint.js";
import { overColour, SIZE_LAW_SLACK } from "../render-model/equipment-instances.js";
import { BASE_FACE_SHADES, onScreenColour } from "../render-model/shading.js";
import { labelOpacity, projectedEmPixels } from "../render-model/text-size.js";
import { type GlyphAtlases, TextQuads } from "./glyph-atlas.js";
import { atlasTextMeasure, srgbHexToLinear, type TextLabel } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";
import { LIGHTING, LIGHTING_FRAGMENT_GLSL, withHallLighting } from "./lighting.js";

/** The widening of each strip's quad on each side, for the coverage of its edge pixels. */
export const BLOCK_MARK_AA_MARGIN = 0.05;
/** The height of the outline strips above the floor, in metres. */
export const BLOCK_MARK_LIFT = 0.002;
/** The height of the floor names above the floor, in metres. */
export const BLOCK_NAME_LIFT = 0.003;
/** The polygon offset of the strips: factor and units −1. */
export const BLOCK_MARK_POLYGON_OFFSET = -1;
/** The polygon offset of the floor names (`TextQuads` option): factor and units −2. */
export const BLOCK_NAME_POLYGON_OFFSET = 2;
/** The render order of the strips, after the floor (0). */
export const BLOCK_MARK_RENDER_ORDER = 1;
/** The render order of the floor names, after the strips. */
export const BLOCK_NAME_RENDER_ORDER = 2;
/** The height of the Rack-top texts above the top face, in metres (task 42.3). */
export const RACK_TOP_TEXT_LIFT = 0.002;
/** The polygon offset of the Rack-top texts (`TextQuads` option). */
export const RACK_TOP_TEXT_POLYGON_OFFSET = 2;
/** The render order of the Rack-top texts; the opaque Links are drawn first and hide them. */
export const RACK_TOP_TEXT_RENDER_ORDER = 2;
/** The floor under the names as drawn: the plain tile under the top shade. */
const NAME_UNDER = onScreenColour(HALL_COLOURS.floorTile, "py");
/** The drawing buffer height where a frame does not give one. */
const DEFAULT_VIEWPORT_HEIGHT = 1080;

// Each quad corner moves outward until the quad covers every pixel that its strip touches, so the
// multisampled target never skips a pixel of a strip narrower than a pixel: the margin is
// 1.5 pixel footprints on the floor, the footprint stretched by the floor's slant to the view.
const STRIP_VERTEX_SHADER = /* glsl */ `
attribute vec4 stripRect;
uniform float rwViewportHeight;
varying vec3 vWorld;
varying vec4 vRect;
varying vec3 vColor;
void main() {
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vec4 clip = projectionMatrix * viewMatrix * world;
  vec3 toEye = isOrthographic
    ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])
    : normalize(cameraPosition - world.xyz);
  float pixel = 2.0 * abs(clip.w) / (abs(projectionMatrix[1][1]) * max(rwViewportHeight, 1.0));
  float grow = max(0.0, 1.5 * pixel / max(abs(toEye.y), 0.05) - ${BLOCK_MARK_AA_MARGIN.toFixed(4)});
  world.xz += sign(position.xz) * grow;
  vWorld = world.xyz;
  vRect = stripRect;
#ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
#else
  vColor = vec3(1.0);
#endif
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const STRIP_FRAGMENT_SHADER = /* glsl */ `
${LIGHTING_FRAGMENT_GLSL}
varying vec3 vWorld;
varying vec4 vRect;
varying vec3 vColor;

// The share of the pixel footprint \`w\` wide around \`x\` that the interval [a, b] covers.
float rwStripCover(float x, float w, float a, float b) {
  float h = 0.5 * max(w, 1e-6);
  return clamp((min(x + h, b) - max(x - h, a)) / (2.0 * h), 0.0, 1.0);
}

void main() {
  vec2 fw = fwidth(vWorld.xz);
  float cover = rwStripCover(vWorld.x, fw.x, vRect.x, vRect.z)
    * rwStripCover(vWorld.z, fw.y, vRect.y, vRect.w);
  if (cover < 0.004) discard;
  vec3 colour = min(vColor * ${BASE_FACE_SHADES.py.toFixed(4)}, vec3(1.0)) * rwFloorLight(vWorld);
  gl_FragColor = vec4(colour, cover);
#include <colorspace_fragment>
}
`;

/** Keeps every three.js ray test off a block-mark mesh (Requirement 28, criterion 9). */
function markMesh(object: Object3D): void {
  object.raycast = () => {};
  object.userData.rwBlockMark = true;
  object.frustumCulled = false;
}

/** The camera view that the fade was last computed for. */
interface FadeView {
  eye: Vec3;
  heading: number;
  pitch: number;
  fovY: number;
  viewportHeight: number;
}

export interface BlockMarkLayerOptions {
  /** The scene that the layer's objects join, normally `HallRenderer.scene`. */
  scene: Object3D;
  /** The shared glyph atlases, `HallRenderer.atlases`; the names use the Bold atlas. */
  glyphs: GlyphAtlases;
  /** Marks the frame need dirty after a rebuild or a fade change; absent: none. */
  markDirty?(): void;
  /**
   * Whether the Overhead_View is active, read at each frame; the Rack-top texts are drawn only
   * while it is (task 42.3). Absent: never.
   */
  overheadView?(): boolean;
}

/** A Rack-top text lifted above the top face, with the `rackTop` tone under it as drawn. */
interface DrawnRackTop {
  readonly text: RackTopText;
  readonly under: string;
}

export class BlockMarkLayer implements RenderLayer {
  readonly #options: BlockMarkLayerOptions;
  readonly #quad: BufferGeometry = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  readonly #stripMaterial: ShaderMaterial;
  readonly #text: TextQuads;
  #strips: InstancedMesh | null = null;
  #names: readonly BlockName[] = [];
  #fadeView: FadeView | null = null;
  /** The opacities of the drawn names, so an unchanged fade keeps the labels. */
  #fadeKey = "";
  readonly #topText: TextQuads;
  #rackTops: readonly DrawnRackTop[] = [];
  #topFadeView: FadeView | null = null;
  #topFadeKey = "";
  #overhead = false;

  constructor(options: BlockMarkLayerOptions) {
    this.#options = options;
    this.#stripMaterial = withHallLighting(
      new ShaderMaterial({
        name: "block-mark-strip",
        uniforms: {
          ...LIGHTING.uniforms,
          rwViewportHeight: { value: DEFAULT_VIEWPORT_HEIGHT },
        },
        vertexShader: STRIP_VERTEX_SHADER,
        fragmentShader: STRIP_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: BLOCK_MARK_POLYGON_OFFSET,
        polygonOffsetUnits: BLOCK_MARK_POLYGON_OFFSET,
      }),
    );
    this.#text = new TextQuads(options.glyphs.bold, 64, {
      polygonOffset: BLOCK_NAME_POLYGON_OFFSET,
    });
    this.#markText();
    options.scene.add(this.#text.object);
    this.#topText = new TextQuads(options.glyphs.bold, 64, {
      polygonOffset: RACK_TOP_TEXT_POLYGON_OFFSET,
    });
    this.#markTopText();
    options.scene.add(this.#topText.object);
  }

  /** The text object of the Rack-top texts, for the tests. */
  get rackTopObject(): Object3D {
    return this.#topText.object;
  }

  /** The Rack-top texts of the built hall at full strength, lifted above the top face. */
  get rackTopTexts(): readonly RackTopText[] {
    return this.#rackTops.map((drawn) => drawn.text);
  }

  /** Draws the Rack-top texts (`true`) or leaves them out; also read at each frame (task 42.3). */
  setOverheadView(on: boolean): void {
    if (on === this.#overhead) return;
    this.#overhead = on;
    this.#topText.object.visible = on;
    // The fade is computed again on the next frame in the Overhead_View.
    this.#topFadeView = null;
    this.#options.markDirty?.();
  }

  /** The strip mesh, for the tests; null while no block is drawn. */
  get stripMesh(): InstancedMesh | null {
    return this.#strips;
  }

  /** The text object of the floor names, for the tests. */
  get nameObject(): Object3D {
    return this.#text.object;
  }

  /** The floor names of the built hall at full strength, lifted above the floor. */
  get names(): readonly BlockName[] {
    return this.#names;
  }

  /** Builds the marks of `geometry`, or clears them for `null`. */
  setHall(geometry: HallGeometry | null): void {
    this.#removeStrips();
    this.#names = [];
    this.#fadeView = null;
    this.#fadeKey = "";
    this.#setLabels([]);
    if (geometry !== null) {
      const layout = blockMarkLayout(
        geometry,
        blockTints(geometry),
        atlasTextMeasure(this.#options.glyphs.bold.layout),
      );
      this.#names = layout.names.map((name) => ({ ...name, label: lifted(name.label) }));
      if (layout.strips.length > 0) this.#strips = this.#createStrips(layout.strips);
    }
    this.#setRackTops(geometry);
    this.#options.markDirty?.();
  }

  update(frame: FrameContext): void {
    const viewport = this.#stripMaterial.uniforms.rwViewportHeight;
    if (viewport !== undefined) viewport.value = frame.viewportHeight ?? DEFAULT_VIEWPORT_HEIGHT;
    this.setOverheadView(this.#options.overheadView?.() === true);
    if (this.#overhead) this.#updateRackTops(frame);
    if (this.#names.length === 0) return;
    const { camera } = frame;
    const view: FadeView = {
      eye: camera.pose.position,
      heading: camera.pose.heading,
      pitch: camera.pose.pitch,
      fovY: camera.fovY,
      viewportHeight: frame.viewportHeight ?? DEFAULT_VIEWPORT_HEIGHT,
    };
    const last = this.#fadeView;
    if (
      last !== null &&
      distance3(last.eye, view.eye) <= SIZE_LAW_SLACK &&
      last.heading === view.heading &&
      last.pitch === view.pitch &&
      last.fovY === view.fovY &&
      last.viewportHeight === view.viewportHeight
    ) {
      return;
    }
    this.#fadeView = view;
    const labels: TextLabel[] = [];
    let key = "";
    for (const { label } of this.#names) {
      const opacity = labelOpacity(
        projectedEmPixels(
          camera,
          view.viewportHeight,
          label.frame.center,
          label.frame.up,
          label.height,
        ),
      );
      key += opacity === null ? "-," : `${opacity.toFixed(3)},`;
      if (opacity === null) continue;
      labels.push(
        opacity >= 1 ? label : { ...label, color: overColour(label.color, NAME_UNDER, opacity) },
      );
    }
    if (key === this.#fadeKey) return;
    this.#fadeKey = key;
    this.#setLabels(labels);
    this.#options.markDirty?.();
  }

  dispose(): void {
    this.#removeStrips();
    this.#options.scene.remove(this.#text.object);
    this.#text.dispose();
    this.#options.scene.remove(this.#topText.object);
    this.#topText.dispose();
    this.#quad.dispose();
    this.#stripMaterial.dispose();
  }

  #setLabels(labels: readonly TextLabel[]): void {
    this.#text.setLabels(labels);
    // A growth replaces the text mesh, so its settings are applied after every write.
    this.#markText();
  }

  /** Lays out the Rack-top texts of `geometry` (none for `null`); they are drawn at the next fade. */
  #setRackTops(geometry: HallGeometry | null): void {
    this.#topFadeView = null;
    this.#topFadeKey = "";
    this.#rackTops = [];
    this.#setTopLabels([]);
    if (geometry === null) return;
    const tints = blockTints(geometry);
    const texts = rackTopLayout(
      geometry,
      tints,
      atlasTextMeasure(this.#options.glyphs.bold.layout),
    );
    const drawn: DrawnRackTop[] = [];
    for (const text of texts) {
      const tint = tints.get(text.block);
      if (tint === undefined) continue;
      drawn.push({
        text: { ...text, label: liftedTo(text.label, RACK_HEIGHT + RACK_TOP_TEXT_LIFT) },
        // The Rack top as drawn in the Overhead_View: the `rackTop` tone under the top shade.
        under: onScreenColour(tint.rackTop, "py"),
      });
    }
    this.#rackTops = drawn;
  }

  /** Fades the Rack-top texts for the frame's camera (Requirement 9, criterion 5). */
  #updateRackTops(frame: FrameContext): void {
    if (this.#rackTops.length === 0) return;
    const { camera } = frame;
    const view: FadeView = {
      eye: camera.pose.position,
      heading: camera.pose.heading,
      pitch: camera.pose.pitch,
      fovY: camera.fovY,
      viewportHeight: frame.viewportHeight ?? DEFAULT_VIEWPORT_HEIGHT,
    };
    const last = this.#topFadeView;
    if (
      last !== null &&
      distance3(last.eye, view.eye) <= SIZE_LAW_SLACK &&
      last.heading === view.heading &&
      last.pitch === view.pitch &&
      last.fovY === view.fovY &&
      last.viewportHeight === view.viewportHeight
    ) {
      return;
    }
    this.#topFadeView = view;
    const labels: TextLabel[] = [];
    let key = "";
    for (const { text, under } of this.#rackTops) {
      const { label } = text;
      const opacity = labelOpacity(
        projectedEmPixels(
          camera,
          view.viewportHeight,
          label.frame.center,
          label.frame.up,
          label.height,
        ),
      );
      key += opacity === null ? "-," : `${opacity.toFixed(3)},`;
      if (opacity === null) continue;
      labels.push(
        opacity >= 1 ? label : { ...label, color: overColour(label.color, under, opacity) },
      );
    }
    if (key === this.#topFadeKey) return;
    this.#topFadeKey = key;
    this.#setTopLabels(labels);
    this.#options.markDirty?.();
  }

  #setTopLabels(labels: readonly TextLabel[]): void {
    this.#topText.setLabels(labels);
    this.#markTopText();
  }

  #markTopText(): void {
    const object = this.#topText.object;
    markMesh(object);
    object.visible = this.#overhead;
    object.renderOrder = RACK_TOP_TEXT_RENDER_ORDER;
    for (const child of object.children) {
      markMesh(child);
      child.renderOrder = RACK_TOP_TEXT_RENDER_ORDER;
    }
  }

  #markText(): void {
    markMesh(this.#text.object);
    this.#text.object.renderOrder = BLOCK_NAME_RENDER_ORDER;
    for (const child of this.#text.object.children) {
      markMesh(child);
      child.renderOrder = BLOCK_NAME_RENDER_ORDER;
    }
  }

  #createStrips(strips: readonly OutlineStrip[]): InstancedMesh {
    const count = strips.length;
    const geometry = this.#quad.clone();
    const rects = new Float32Array(count * 4);
    const colours = new Float32Array(count * 3);
    const mesh = new InstancedMesh(geometry, this.#stripMaterial, count);
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const m = BLOCK_MARK_AA_MARGIN;
    strips.forEach((strip, i) => {
      const r = strip.rect;
      rects.set([r.minX, r.minZ, r.maxX, r.maxZ], i * 4);
      colours.set(srgbHexToLinear(strip.colour), i * 3);
      const width = r.maxX - r.minX + 2 * m;
      const depth = r.maxZ - r.minZ + 2 * m;
      // Column-major: scale x and z, translate to the strip centre at the lift.
      matrices.set(
        [
          width,
          0,
          0,
          0,
          0,
          1,
          0,
          0,
          0,
          0,
          depth,
          0,
          (r.minX + r.maxX) / 2,
          BLOCK_MARK_LIFT,
          (r.minZ + r.maxZ) / 2,
          1,
        ],
        i * 16,
      );
    });
    geometry.setAttribute("stripRect", new InstancedBufferAttribute(rects, 4));
    mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = "block-mark-strips";
    mesh.renderOrder = BLOCK_MARK_RENDER_ORDER;
    markMesh(mesh);
    this.#options.scene.add(mesh);
    return mesh;
  }

  #removeStrips(): void {
    if (this.#strips === null) return;
    this.#options.scene.remove(this.#strips);
    this.#strips.geometry.dispose();
    this.#strips.dispose();
    this.#strips = null;
  }
}

/** The label with its centre at height `y`. */
function liftedTo(label: TextLabel, y: number): TextLabel {
  const c = label.frame.center;
  return { ...label, frame: { ...label.frame, center: vec3(c.x, y, c.z) } };
}

/** The label at `BLOCK_NAME_LIFT` above the floor. */
function lifted(label: TextLabel): TextLabel {
  const c = label.frame.center;
  return { ...label, frame: { ...label.frame, center: vec3(c.x, BLOCK_NAME_LIFT, c.z) } };
}
