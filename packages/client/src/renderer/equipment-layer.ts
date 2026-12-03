// The Equipment layer of the Hall_Renderer (hall-view tasks.md, task 15.3; design choices 2, 9,
// 14; Requirement 1, criteria 1, 4, 5, 6, 10, 11; Requirement 3, criteria 1, 4, 5, 6; Requirement
// 4, criterion 18; Requirement 9, criterion 5; Requirement 10, criterion 5). Impure and kept thin:
// the instance data is `../render-model/equipment-instances.ts`, and which faces a frame draws is
// `faceIndicators` (`../render-model/draw-set.ts`), both pure and tested without WebGL.
//
// The layer draws every Equipment item that `faceIndicators` shows with instanced meshes, one per
// shape and material: the face plates by face style (an appearance's material from its
// Extension's `ThreeAppearancePart`, or the flat plain unit), the Status_LEDs, the Health_State
// icons, the face markers' bands by pattern, the Power_Indicator symbols, and one set of text
// quads for the labels, the letters "VM", and the Unknown Power_Indicator.
//
// Each frame the layer asks `faceIndicators` for the drawn faces and writes the instance buffers
// only when those faces, or the instances (`rebuild`, `setHall`), changed since the last write.
// The Critical Status_LEDs are their own mesh, shown while `criticalLedLit` holds, so blinking at
// one blink per second writes no buffer; while reduced motion is requested they stay lit and the
// static icon beside them carries the Health_State (Requirement 3, criterion 5; Requirement 9,
// criterion 5).
//
// The lighting of `lighting.ts` (hall-polish task 13.3): the plates take the shadow between units,
// the Status_LEDs fog at half strength, and each lit Status_LED has a glow, drawn from the same
// instances as the Status_LEDs and hidden with the Critical ones in the unlit half of the blink.
//
// Hall-polish task 14.2: the Quantity_Gauges are extra instances of the flat label-backing mesh and
// their question marks extra labels of the text set; the plates take the Color_By face colour of
// the render setting `colorBy` (`colorByFaces`; None when absent), which the Status_LEDs never
// take; every instanced mesh carries a per-instance dim factor (`instanceDim`), 1 unless a
// `QuadInstance.dim` says otherwise, which every shader multiplies the colour by before the fog
// (`withInstanceDim`; task 20.6: the Dimmed_Items of the Filter's `dimming` take the factor of
// `dimFactorOf` in `equipmentFrameBatches`); and the batches are written under the size laws
// (`SizeLawView`) of the frame's camera, its field of view, and the drawing buffer height, again
// whenever the camera has moved more than `SIZE_LAW_SLACK` or the lens changed. Task 32.6: a
// change of the `activityStale` option or of the displayed Capability_Set rebuilds every instance,
// so the gauges follow their features and the staleness of the Activity_Values (Req 26.17, 26.18).
//
// Hall-polish task 60.2: the plates of each face style are one mesh with the face material of
// `face-material.ts`, which samples the plate's layer (`PlateInstance.faceLayer`) of the shared
// Face_Design texture (`facePaint`, `face-paint.ts`) and draws the Type_Accent from its coverage;
// the texts of the Text_Windows (`TextLabel.font` "mono") are one more text mesh in the Mono atlas;
// and the Resource_Category_Icons are one mesh per face style and variant, from the
// `categoryIcons` of the style's part.
//
// Hall-polish task 60.5: the Equipment items of `litItems` (under the pointer, with keyboard focus,
// the Selected_Item) draw their Text_Windows lit (`litFace`): the plate's per-instance backlight
// flag and colour (`PlateInstance.backlight`, `face-material.ts`), their texts in
// `LIT_TEXT_COLOUR`, and, unless reduced motion is requested, each cut text scrolled by
// `scrollStep` from the time the item became lit. The buffers are written again only when the lit
// items or reduced motion change or a scroll step is due, and `nextStepAt` gives the frame loop the
// next step, so a scroll draws a frame only at each step (Requirement 46, criterion 6). Nothing is
// announced, and the Reduced_Detail_Mode keeps all of it (Requirement 31, criteria 10, 16).
//
// Hall-polish task 62.4: the Power_Button of each VM_Server's front face is three instanced marks
// at the size of Requirement 30 at every distance: the ring, the cap in front of it, and the
// Power_Indicator symbol on the cap, which fades from 7 to 4 pixels like a label. The instances
// read the displayed Power_State through the Pending overlay (`pending`), so the ring takes its
// Ring_Form without state of its own (Req 36.12 to 36.15). The Lit and Dim rings are one mesh;
// the Pending rings are one mesh whose material colour steps through the four 250 ms levels of
// the pulse, so a step writes no buffer, and `nextPulseStepAt` gives the frame loop the next level
// (the `power-pulse` animation; Requirement 37, criterion 5; Requirement 46, criterion 6). Under
// reduced motion the Pending rings are the still ring of eight segments (criterion 6). A press
// (`powerPress`) draws the cap darker at 85 percent of its diameter, or at full diameter under
// reduced motion, for 200 ms from the frame that reads it (Requirement 36, criterion 8).
//
// The plate, the indicators, and the text stand a few millimetres off the Rack face
// (`PLATE_OFFSET`, `INDICATOR_OFFSET`, `TEXT_OFFSET`), and their materials add a polygon offset so
// they stay in front of the Rack body at a distance, where the depth buffer cannot separate
// millimetres.
import type { EntityKey, FieldValue } from "@rackwalk/contract";
import {
  type BufferGeometry,
  CircleGeometry,
  DynamicDrawUsage,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  MeshBasicMaterial,
  type Object3D,
  PlaneGeometry,
  Shape,
  ShapeGeometry,
} from "three";
import { createPowerSymbolGeometry } from "../extensions/compute/three-appearances.js";
import type { TextMeasure } from "../geometry/face-layout.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import { distance3 } from "../geometry/vec.js";
import type { PendingOverlay } from "../operations/operations-api.js";
import { withPendingOverlay } from "../panels/panel-model.js";
import type { AppearanceRegistry, MarkerPattern } from "../render-model/appearances.js";
import type { ResolvedColorBy } from "../render-model/color-by.js";
import { type Dimming, dimSourceOf, NO_DIMMING } from "../render-model/dim.js";
import {
  type FaceIndicator,
  faceIndicators,
  type RenderSettings,
  rowReduced,
} from "../render-model/draw-set.js";
import {
  buildEquipmentInstances,
  colorByFaces,
  criticalLedLit,
  type EquipmentInstance,
  type EquipmentInstanceInput,
  equipmentFrameBatches,
  type LitTextWindows,
  msToNextItemScrollStep,
  type PlateInstance,
  POWER_SYMBOL_SHAPES,
  parseCategoryIconKey,
  type QuadInstance,
  rebuildEquipmentInstances,
  SIZE_LAW_SLACK,
  type SizeLawView,
  sameFaceIndicators,
  sizeLawView,
} from "../render-model/equipment-instances.js";
import { HEALTH_ICON_SHAPES, type HealthIconShape } from "../render-model/health-icons.js";
import {
  nextPendingPulseStep,
  PENDING_STILL_SEGMENTS,
  POWER_PRESS_MS,
  pendingPulseColour,
  pressFormShown,
  RING_COLOURS,
} from "../render-model/power-button.js";
import { rackLookResolver } from "../render-model/static-hall.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { createFacePaintMaterial, PLATE_ATTRIBUTES } from "./face-material.js";
import { buildFacePaint, type FacePaint } from "./face-paint.js";
import { type FaceShape, setFacePatternTone, setFaceReducedDetail } from "./face-shapes.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import { TextQuads } from "./glyph-atlas.js";
import { atlasTextMeasure, srgbHexToLinear, type TextLabel } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";
import {
  createGlowMaterial,
  setReliefHighlight,
  statusLightFog,
  withHallLighting,
} from "./lighting.js";

/**
 * The three.js part of one Extension's client part: the materials of the face styles and marker
 * patterns that its appearances name (design choice 9). Each factory returns a new material that
 * draws an instanced unit shape centred on the origin in the instance colour.
 *
 * `componentMarkers` gives the shape of each Component marker style that its appearances name: a
 * new geometry within the unit box centred on the origin, its front face at `z = 0.5`, which the
 * Component layer draws with its own material (`ComponentLayerOptions.markerGeometry`;
 * network-topology design choice 12). A style without one is drawn as the unit box.
 */
export interface ThreeAppearancePart {
  readonly extension: string;
  /**
   * The material of each face style for a face with the given shape features and variant
   * (hall-polish task 14.1). Since hall-polish task 60.2 the Equipment layer draws every plate
   * from the painted Face_Designs (`face-material.ts`) instead; a style named here is still the
   * style of its own plate mesh, and the materials stay for the shading tests of the parts.
   */
  readonly faceStyles?: Readonly<Record<string, (shape?: FaceShape) => Material>>;
  /**
   * The material variant of a face of `style` whose represented entity has `fields`, such as the
   * Resource_Category whose icon the Generic badge holds; absent: "" for every face.
   */
  readonly faceVariant?: (
    style: string,
    fields: Readonly<Record<string, FieldValue>> | undefined,
  ) => string;
  readonly markerPatterns?: Readonly<Partial<Record<MarkerPattern, () => Material>>>;
  readonly componentMarkers?: Readonly<Record<string, () => BufferGeometry>>;
  /**
   * The material of the Resource_Category_Icon on the lower Name_Zone line of a face of each face
   * style, for the resolved shape variant ("" for none): a new material that draws the icon on the
   * unit quad centred on the origin, or undefined where it cannot be drawn, as without a 2D canvas
   * (hall-polish Requirement 33, criterion 3). The layer builds one mesh per (style, variant).
   */
  readonly categoryIcons?: Readonly<Record<string, (variant: string) => Material | undefined>>;
}

/** The open Data_Hall that the layer draws. */
export interface EquipmentHall {
  state: DisplayedState;
  geometry: HallGeometry;
  /** The public Extension_Declarations of the Data_Hall list. */
  declarations: EquipmentInstanceInput["declarations"];
}

export interface EquipmentLayerOptions {
  /** The object the layer adds its objects to, such as `HallRenderer.scene`. */
  scene: Object3D;
  /** The glyph atlas of the Hall_Renderer (`HallRenderer.glyphs`). */
  glyphs: GlyphAtlas;
  /**
   * The Mono atlas (`HallRenderer.atlases.mono`), which draws and measures the texts of the
   * Text_Windows (hall-polish design choice 36); absent: `glyphs`.
   */
  monoGlyphs?: GlyphAtlas;
  /**
   * The painted Face_Designs (`buildFacePaint`), whose layers the plates draw; the layer owns it
   * and disposes its texture. Absent: the plain unit face only, so every plate draws layer 0.
   */
  facePaint?: FacePaint;
  registry: AppearanceRegistry;
  /** The three.js parts of the registered client parts, the Compute one among them. */
  threeParts: readonly ThreeAppearancePart[];
  /** Whether the operating system or the Rackwalk_Settings request reduced motion (Req 9.5). */
  reducedMotion(): boolean;
  /**
   * The render settings that the layer reads: the benchmark's `nocull` flag
   * (`RenderSettings.cullDisabled`; absent: culling stays on) and the Color_By_Mode
   * (`RenderSettings.colorBy`; absent: None).
   */
  cullSettings?(): Pick<RenderSettings, "cullDisabled" | "colorBy" | "reducedRows">;
  /**
   * The Dimmed_Items of the active Filter (`AppStore.dimming`; hall-polish Req 14.2); absent:
   * nothing is dimmed. A new value rewrites the buffers.
   */
  dimming?(): Dimming;
  /**
   * Whether the Activity_Values of the open Data_Hall's Cloud_Connection are stale
   * (`AppStore.activityStale`; hall-polish Req 26.18); absent: never. A change rebuilds every
   * instance, so the activity gauges draw as empty outlines or with their values again.
   */
  activityStale?(): boolean;
  /**
   * The Equipment items whose Text_Windows are lit: the one under the pointer, the one with
   * keyboard focus, and the Selected_Item (`litItems` of `text-window.ts`; hall-polish
   * Requirement 31, criteria 11, 15); absent: none. Read every frame; the caller marks the frame
   * dirty when one of them changes.
   */
  litItems?(): readonly EntityKey[];
  /**
   * The optimistic Pending overlay of the accepted Operations (`OperationContext.pending`), which
   * the instances read the displayed Power_State through, as the Front_Panel does (hall-polish
   * Req 36.12, 36.13); absent: none. Read every frame; a new value rebuilds the Equipment items
   * that the old or the new overlay names, and the caller marks the frame dirty when it changes.
   */
  pending?(): PendingOverlay | undefined;
  /**
   * The latest press of a Power_Button under Req 36.3 to 36.5, or null for none; a new `seq`
   * starts the press form of that VM's cap for `POWER_PRESS_MS` from the frame that first reads
   * it (Req 36.8). Absent: no press form. The caller marks the frame dirty at a press.
   */
  powerPress?(): PowerPress | null;
}

/** One press of a Power_Button, numbered so that two presses of one VM differ. */
export interface PowerPress {
  readonly key: EntityKey;
  readonly seq: number;
}

/** The name of the per-instance dim factor attribute of every instanced mesh of the layer. */
export const INSTANCE_DIM_ATTRIBUTE = "instanceDim";

const dimInstalled = new WeakSet<Material>();

/**
 * Multiplies the colour of `material` by the per-instance dim factor (`INSTANCE_DIM_ATTRIBUTE`)
 * when three.js compiles its shaders (hall-polish task 20.6). Idempotent. The factor applies just
 * before `#include <colorspace_fragment>`, so a material must take it before `withHallLighting`,
 * whose shadow and fog terms then follow it: the fog mixes the dimmed colour.
 */
export function withInstanceDim<M extends Material>(material: M): M {
  if (dimInstalled.has(material)) return material;
  dimInstalled.add(material);
  const previous = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    shader.vertexShader = shader.vertexShader.replace(
      "void main() {",
      `attribute float ${INSTANCE_DIM_ATTRIBUTE};\nvarying float rwDim;\nvoid main() {\n  rwDim = ${INSTANCE_DIM_ATTRIBUTE};`,
    );
    shader.fragmentShader = `varying float rwDim;\n${shader.fragmentShader}`.replace(
      "#include <colorspace_fragment>",
      "gl_FragColor.rgb *= rwDim;\n#include <colorspace_fragment>",
    );
  };
  const previousKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${previousKey()}|rw-dim`;
  material.needsUpdate = true;
  return material;
}

const NO_COLOR_BY: ResolvedColorBy = { kind: "none" };

/** The logger of the default, design-free face paint, which logs nothing because nothing fails. */
const SILENT_LOGGER = { warn: (): void => undefined };

/** The earlier of two clock times, either of which may be null for none. */
function nextPulseStep(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/** Whether two resolved Color_By_Modes colour the faces alike. */
function sameColorBy(a: ResolvedColorBy, b: ResolvedColorBy): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "quantity" || (b.kind === "quantity" && a.id === b.id && a.mode === b.mode);
}

/** The polygon offsets, in depth units, that keep each kind of shape in front of the one below. */
const PLATE_POLYGON_OFFSET = 1;
/** The Status_LED bezel windows: in front of the plate, behind the Status_LED. */
const BEZEL_POLYGON_OFFSET = 1.5;
const INDICATOR_POLYGON_OFFSET = 2;
/** The Power_Button's cap: in front of its ring (at the bezel's offset), behind the symbol. */
const CAP_POLYGON_OFFSET = 1.75;

/** The inner radius of the segments of the still Pending ring, within the unit disc. */
const RING_SEGMENT_INNER_RADIUS = 0.3;
/** The share of each segment's 45-degree pitch that the segment fills; the rest is its gap. */
const RING_SEGMENT_FILL = 2 / 3;

/**
 * The still ring of reduced motion for the Ring_Form Pending (hall-polish Requirement 37,
 * criterion 6): `PENDING_STILL_SEGMENTS` annular segments with gaps between them, within the unit
 * disc centred on the origin. The cap, drawn in front, covers the inner part, so the visible ring
 * runs from the cap's edge to the ring's, as the full ring of the other Ring_Forms does.
 */
export function createRingSegmentsGeometry(): BufferGeometry {
  const shapes: Shape[] = [];
  const pitch = (2 * Math.PI) / PENDING_STILL_SEGMENTS;
  const arcSteps = 6;
  for (let i = 0; i < PENDING_STILL_SEGMENTS; i++) {
    // The first segment is centred on the top of the ring.
    const a0 = Math.PI / 2 + i * pitch - (pitch * RING_SEGMENT_FILL) / 2;
    const a1 = a0 + pitch * RING_SEGMENT_FILL;
    const points: [number, number][] = [];
    for (let s = 0; s <= arcSteps; s++) {
      const a = a0 + ((a1 - a0) * s) / arcSteps;
      points.push([0.5 * Math.cos(a), 0.5 * Math.sin(a)]);
    }
    for (let s = arcSteps; s >= 0; s--) {
      const a = a0 + ((a1 - a0) * s) / arcSteps;
      points.push([
        RING_SEGMENT_INNER_RADIUS * Math.cos(a),
        RING_SEGMENT_INNER_RADIUS * Math.sin(a),
      ]);
    }
    shapes.push(polygon(points));
  }
  return new ShapeGeometry(shapes);
}

function withPolygonOffset(material: Material, offset: number): Material {
  material.polygonOffset = true;
  material.polygonOffsetFactor = -offset;
  material.polygonOffsetUnits = -offset;
  return material;
}

function flatMaterial(): Material {
  return new MeshBasicMaterial({ color: 0xffffff, side: FrontSide });
}

function polygon(points: readonly (readonly [number, number])[]): Shape {
  const shape = new Shape();
  points.forEach(([x, y], i) => {
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  return shape;
}

/** One bar of the cross, `angle` radians from the x axis, within the unit square. */
function crossBar(angle: number): Shape {
  const half = 0.6;
  const thick = 0.12;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const corner = (along: number, across: number): readonly [number, number] => [
    along * c - across * s,
    along * s + across * c,
  ];
  return polygon([
    corner(-half, -thick),
    corner(half, -thick),
    corner(half, thick),
    corner(-half, thick),
  ]);
}

/** The flat geometry of a Health_State icon, within the unit square centred on the origin. */
export function createHealthIconGeometry(shape: HealthIconShape): BufferGeometry {
  switch (shape) {
    case "circle":
      return new CircleGeometry(0.5, 24);
    case "triangle":
      return new ShapeGeometry(
        polygon([
          [0, 0.5],
          [-0.5, -0.43],
          [0.5, -0.43],
        ]),
      );
    case "cross":
      return new ShapeGeometry([crossBar(Math.PI / 4), crossBar(-Math.PI / 4)]);
    case "diamond":
      return new ShapeGeometry(
        polygon([
          [0, 0.5],
          [0.5, 0],
          [0, -0.5],
          [-0.5, 0],
        ]),
      );
  }
}

const linearColours = new Map<string, [number, number, number]>();

function linearColour(hex: string): [number, number, number] {
  let colour = linearColours.get(hex);
  if (colour === undefined) {
    colour = srgbHexToLinear(hex);
    linearColours.set(hex, colour);
  }
  return colour;
}

/** A per-instance attribute beyond the matrix, the colour, and the dim factor, and how a quad writes it. */
export interface InstanceAttribute<Q extends QuadInstance> {
  readonly name: string;
  readonly itemSize: number;
  write(quad: Q, target: Float32Array, offset: number): void;
}

/** One instanced mesh of a shape, whose instances `set` replaces; it grows as needed. */
export class InstancedQuads<Q extends QuadInstance = QuadInstance> {
  readonly #parent: Group;
  readonly #geometry: BufferGeometry;
  readonly #material: Material;
  readonly #attributes: readonly InstanceAttribute<Q>[];
  #mesh: InstancedMesh;
  #capacity: number;
  #name = "";

  constructor(
    parent: Group,
    geometry: BufferGeometry,
    material: Material,
    capacity = 64,
    attributes: readonly InstanceAttribute<Q>[] = [],
  ) {
    this.#parent = parent;
    this.#geometry = geometry;
    // The shaders multiply each instance's colour by its dim factor (hall-polish task 20.6).
    this.#material = withInstanceDim(material);
    this.#attributes = attributes;
    this.#capacity = Math.max(1, capacity);
    this.#mesh = this.#createMesh(this.#capacity);
    parent.add(this.#mesh);
  }

  /** The current mesh, which a growth replaces. */
  get mesh(): InstancedMesh {
    return this.#mesh;
  }

  set visible(visible: boolean) {
    this.#mesh.visible = visible;
  }

  /** The name of the mesh, kept across growth, so a draw-call check can name what draws. */
  set name(name: string) {
    this.#name = name;
    this.#mesh.name = name;
  }

  set(quads: readonly Q[]): void {
    if (quads.length > this.#capacity) {
      while (this.#capacity < quads.length) this.#capacity *= 2;
      this.#parent.remove(this.#mesh);
      const visible = this.#mesh.visible;
      this.#mesh.dispose();
      this.#mesh = this.#createMesh(this.#capacity);
      this.#mesh.visible = visible;
      this.#mesh.name = this.#name;
      this.#parent.add(this.#mesh);
    }
    const mesh = this.#mesh;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const colour = mesh.instanceColor as InstancedBufferAttribute;
    const colours = colour.array as Float32Array;
    const dim = this.#dim();
    const dims = dim.array as Float32Array;
    const extras = this.#attributes.map((a) => ({
      spec: a,
      attribute: this.#geometry.getAttribute(a.name) as InstancedBufferAttribute,
    }));
    quads.forEach((quad, i) => {
      matrices.set(quad.matrix, i * 16);
      colours.set(linearColour(quad.color), i * 3);
      dims[i] = quad.dim ?? 1;
      for (const { spec, attribute } of extras) {
        spec.write(quad, attribute.array as Float32Array, i * spec.itemSize);
      }
    });
    for (const attribute of [mesh.instanceMatrix, colour, dim, ...extras.map((e) => e.attribute)]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, quads.length * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    mesh.count = quads.length;
  }

  dispose(): void {
    this.#parent.remove(this.#mesh);
    this.#mesh.dispose();
    this.#geometry.dispose();
    this.#material.dispose();
  }

  /** The per-instance dim factor attribute of the geometry, which a growth replaces. */
  #dim(): InstancedBufferAttribute {
    return this.#geometry.getAttribute(INSTANCE_DIM_ATTRIBUTE) as InstancedBufferAttribute;
  }

  #createMesh(capacity: number): InstancedMesh {
    // Every instance starts undimmed (hall-polish task 20.6 writes the dim factors).
    const dim = new InstancedBufferAttribute(new Float32Array(capacity).fill(1), 1);
    dim.setUsage(DynamicDrawUsage);
    this.#geometry.setAttribute(INSTANCE_DIM_ATTRIBUTE, dim);
    for (const spec of this.#attributes) {
      const extra = new InstancedBufferAttribute(
        new Float32Array(capacity * spec.itemSize),
        spec.itemSize,
      );
      extra.setUsage(DynamicDrawUsage);
      this.#geometry.setAttribute(spec.name, extra);
    }
    const mesh = new InstancedMesh(this.#geometry, this.#material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    // The instances spread over the whole Data_Hall; `faceIndicators` already culls them.
    mesh.frustumCulled = false;
    return mesh;
  }
}

export class EquipmentLayer implements RenderLayer {
  /** Holds every object of the layer. */
  readonly object = new Group();
  readonly #options: EquipmentLayerOptions;
  /** The plate meshes by face style, each drawing every Face_Design layer (`#write`). */
  readonly #plates = new Map<string, InstancedQuads<PlateInstance>>();
  readonly #facePaint: FacePaint;
  /** The Resource_Category_Icon meshes by `categoryIconKey`; null where the part draws none. */
  readonly #categoryIcons = new Map<string, InstancedQuads | null>();
  readonly #markers = new Map<MarkerPattern, InstancedQuads>();
  readonly #bezels: InstancedQuads;
  readonly #labelBackings: InstancedQuads;
  readonly #leds: InstancedQuads;
  readonly #blinkingLeds: InstancedQuads;
  /** Whether the last write put any instance into `#blinkingLeds`. */
  #drawsBlinkingLeds = false;
  /** The glow around the lit Status_LEDs (hall-polish Requirement 6, criteria 5 and 6). */
  readonly #ledGlows: InstancedQuads;
  readonly #blinkingLedGlows: InstancedQuads;
  readonly #icons: InstancedQuads[];
  readonly #powerSymbols: InstancedQuads[];
  /** The Power_Button caps, up or in their press form (hall-polish Req 36.1, 36.8). */
  readonly #powerCaps: InstancedQuads;
  /** The rings in the still Ring_Forms Lit and Dim (Req 37.3). */
  readonly #powerRings: InstancedQuads;
  /** The Pending rings as the pulse, whose material colour steps at each level (Req 37.5). */
  readonly #pulseRings: InstancedQuads;
  readonly #pulseMaterial: MeshBasicMaterial;
  /** The Pending rings under reduced motion: the still ring of eight segments (Req 37.6). */
  readonly #stillPendingRings: InstancedQuads;
  /** Whether the last write drew a Pending ring. */
  #drawsPending = false;
  /** The pending overlay that the instances were built with. */
  #pending: PendingOverlay | undefined;
  /** The press read last, and the clock time of the frame that first read it (Req 36.8). */
  #press: PowerPress | null = null;
  #pressedAt = 0;
  /** Whether the last write drew the press form. */
  #pressShown = false;
  /** The clock time of the next pulse level or press end after the last update, or null. */
  #nextPulseAt: number | null = null;
  readonly #text: TextQuads;
  /** The texts of the Text_Windows, in the Mono atlas (`TextLabel.font`). */
  readonly #monoText: TextQuads;
  readonly #monoMeasure: TextMeasure;
  #hall: EquipmentHall | null = null;
  #instances = new Map<EntityKey, EquipmentInstance>();
  #drawn: readonly FaceIndicator[] = [];
  /** The view of the last write, whose size laws the buffers hold. */
  #view: SizeLawView | null = null;
  /** The Color_By_Mode that the instances were built with. */
  #colorBy: ResolvedColorBy = NO_COLOR_BY;
  /** The Dimmed_Items that the buffers were written with. */
  #dimming: Dimming = NO_DIMMING;
  /** The activity staleness and the Capability_Set that the instances were built with. */
  #activityStale = false;
  #capabilitySet: DisplayedState["capabilitySet"] | undefined;
  /** The lit Equipment items, each with the clock time at which it became lit (Req 31.6). */
  #litSince = new Map<EntityKey, number>();
  /** Whether the last write scrolled the cut texts: not under reduced motion (Req 31.9). */
  #scrolled = false;
  /** The clock time of the next scroll step after the last update, or null for none. */
  #nextStepAt: number | null = null;
  #dirty = false;
  #disposed = false;

  constructor(options: EquipmentLayerOptions) {
    this.#options = options;
    const indicator = () => withPolygonOffset(flatMaterial(), INDICATOR_POLYGON_OFFSET);
    this.#bezels = new InstancedQuads(
      this.object,
      new PlaneGeometry(1, 1),
      withPolygonOffset(flatMaterial(), BEZEL_POLYGON_OFFSET),
    );
    // The label backings stand where the bezel windows do: in front of the plate, behind the text.
    this.#labelBackings = new InstancedQuads(
      this.object,
      new PlaneGeometry(1, 1),
      withPolygonOffset(flatMaterial(), BEZEL_POLYGON_OFFSET),
    );
    // The Status_LEDs and their glow fog at half strength (hall-polish Requirement 5, criterion 11).
    const led = () => statusLightFog(indicator());
    this.#leds = new InstancedQuads(this.object, new PlaneGeometry(1, 1), led());
    this.#blinkingLeds = new InstancedQuads(this.object, new PlaneGeometry(1, 1), led());
    const glow = () => withPolygonOffset(createGlowMaterial(), INDICATOR_POLYGON_OFFSET);
    this.#ledGlows = new InstancedQuads(this.object, new PlaneGeometry(1, 1), glow());
    this.#blinkingLedGlows = new InstancedQuads(this.object, new PlaneGeometry(1, 1), glow());
    this.#icons = HEALTH_ICON_SHAPES.map(
      (shape) => new InstancedQuads(this.object, createHealthIconGeometry(shape), indicator()),
    );
    this.#powerSymbols = POWER_SYMBOL_SHAPES.map(
      (shape) => new InstancedQuads(this.object, createPowerSymbolGeometry(shape), indicator()),
    );
    // The Power_Button: the ring at the bezel's offset, the cap in front of it, the symbol in front
    // of both (hall-polish task 62.4). The rings have no glow (Req 37.11).
    const disc = () => new CircleGeometry(0.5, 32);
    this.#powerRings = new InstancedQuads(
      this.object,
      disc(),
      withPolygonOffset(flatMaterial(), BEZEL_POLYGON_OFFSET),
    );
    this.#pulseMaterial = new MeshBasicMaterial({ color: RING_COLOURS.dim, side: FrontSide });
    this.#pulseRings = new InstancedQuads(
      this.object,
      disc(),
      withPolygonOffset(this.#pulseMaterial, BEZEL_POLYGON_OFFSET),
    );
    this.#stillPendingRings = new InstancedQuads(
      this.object,
      createRingSegmentsGeometry(),
      withPolygonOffset(
        new MeshBasicMaterial({ color: RING_COLOURS.mid, side: FrontSide }),
        BEZEL_POLYGON_OFFSET,
      ),
    );
    this.#powerCaps = new InstancedQuads(
      this.object,
      disc(),
      withPolygonOffset(flatMaterial(), CAP_POLYGON_OFFSET),
    );
    this.#powerCaps.name = "power-button-caps";
    this.#powerRings.name = "power-button-rings";
    this.#pulseRings.name = "power-button-pulse-rings";
    this.#stillPendingRings.name = "power-button-still-pending-rings";
    this.#text = new TextQuads(options.glyphs);
    this.object.add(this.#text.object);
    const mono = options.monoGlyphs ?? options.glyphs;
    this.#monoText = new TextQuads(mono);
    this.#monoMeasure = atlasTextMeasure(mono.layout);
    this.object.add(this.#monoText.object);
    // Without painted designs every plate draws the plain unit face, which needs no canvas.
    this.#facePaint = options.facePaint ?? buildFacePaint([], { logger: SILENT_LOGGER });
    options.scene.add(this.object);
  }

  /** The painted Face_Designs that the plates draw. */
  get facePaint(): FacePaint {
    return this.#facePaint;
  }

  /** The instance data of the open Data_Hall, by entity key; read-only for callers. */
  get instances(): ReadonlyMap<EntityKey, EquipmentInstance> {
    return this.#instances;
  }

  /** Draws the Data_Hall, or nothing for `null`; rebuilds every instance. */
  setHall(hall: EquipmentHall | null): void {
    this.#hall = hall;
    this.#pending = this.#options.pending?.();
    this.#activityStale = this.#options.activityStale?.() === true;
    this.#capabilitySet = hall?.state.capabilitySet;
    this.#instances = hall === null ? new Map() : buildEquipmentInstances(this.#input(hall));
    this.#dirty = true;
  }

  /**
   * Rebuilds the instances of the named Equipment items of a change set (`HallChangeSet.equipment`),
   * after taking the new state and geometry of `hall` when it is given, and returns the keys whose
   * instance was set or removed. The other instances are kept as they are.
   */
  rebuild(keys: Iterable<EntityKey>, hall?: EquipmentHall): EntityKey[] {
    if (hall !== undefined) this.#hall = hall;
    if (this.#hall === null) return [];
    const touched = rebuildEquipmentInstances(this.#instances, this.#input(this.#hall), keys);
    if (touched.length > 0 || hall !== undefined) this.#dirty = true;
    return touched;
  }

  update(frame: FrameContext): void {
    if (this.#disposed) return;
    const settings = this.#options.cullSettings?.();
    // The face shaders' Reduced_Detail branch (hall-polish Requirement 3, criterion 11; the
    // `faceFineDetail` row of Requirement 27's table).
    setFaceReducedDetail(rowReduced(frame.reducedDetail, settings, "faceFineDetail"));
    // The two rows of Requirement 46's table: the server and Switch Pattern_Zones as their average
    // tone, and the Relief_Highlight left out (task 66.1). The other effects of Requirements 29 to
    // 45 read no Reduced_Detail flag.
    setFacePatternTone(rowReduced(frame.reducedDetail, settings, "patternZoneTone"));
    setReliefHighlight(!rowReduced(frame.reducedDetail, settings, "reliefHighlight"));
    // A change of the Color_By_Mode rebuilds every instance with its face colours.
    const colorBy = settings?.colorBy ?? NO_COLOR_BY;
    // A change of the Color_By_Mode, of the activity staleness, or of the Capability_Set, which
    // decides which gauges are laid out, rebuilds every instance (hall-polish Req 26.17, 26.18).
    const activityStale = this.#options.activityStale?.() === true;
    if (
      !sameColorBy(colorBy, this.#colorBy) ||
      activityStale !== this.#activityStale ||
      (this.#hall !== null && this.#hall.state.capabilitySet !== this.#capabilitySet)
    ) {
      this.#colorBy = colorBy;
      if (this.#hall !== null) this.setHall(this.#hall);
      else this.#activityStale = activityStale;
    }
    // A change of the Filter's Dimmed_Items rewrites the dim factors (hall-polish Req 14.2).
    const dimming = this.#options.dimming?.() ?? NO_DIMMING;
    if (dimming !== this.#dimming) {
      this.#dimming = dimming;
      this.#dirty = true;
    }
    // The lit Text_Windows (hall-polish Req 31.6 to 31.11): a change of the lit items, of reduced
    // motion, or a due scroll step rewrites the buffers, so an item no longer lit is drawn in its
    // cut form in this frame (criterion 8).
    if (this.#updateLit(frame.time)) this.#dirty = true;
    // A new Pending overlay rebuilds the Equipment items that it or the last one names, so their
    // ring shows the displayed Power_State from this frame (hall-polish Req 36.12 to 36.15).
    const pending = this.#options.pending?.();
    if (pending !== this.#pending) {
      const previous = this.#pending;
      this.#pending = pending;
      const keys = new Set<EntityKey>();
      for (const overlay of [previous, pending]) {
        for (const entry of overlay?.values() ?? []) keys.add(entry.target as EntityKey);
      }
      if (this.#hall !== null) {
        const placed = this.#hall.geometry.equipment;
        this.rebuild([...keys].filter((key) => placed.has(key)));
        this.#dirty = true;
      }
    }
    // A new press starts the press form; its end rewrites the caps (Req 36.8).
    if (this.#updatePress(frame.time)) this.#dirty = true;
    const hall = this.#hall;
    const drawn =
      hall === null ? [] : faceIndicators(hall.state, hall.geometry, frame.camera, settings);
    const view = sizeLawView(frame.camera, frame.viewportHeight);
    if (this.#dirty || !sameFaceIndicators(drawn, this.#drawn) || this.#viewMoved(view)) {
      this.#write(drawn, view, frame.time);
      this.#drawn = drawn;
      this.#view = view;
      this.#dirty = false;
    }
    this.#nextStepAt = this.#scrollStepAfter(frame.time);
    // The Pending pulse: every pulsing ring shows the level of the frame's time, set on the
    // material, so a step writes no buffer and wants a frame only at the next level (Req 37.5).
    const pulsing = this.#drawsPending && !this.#options.reducedMotion();
    if (pulsing) this.#pulseMaterial.color.set(pendingPulseColour(frame.time));
    this.#nextPulseAt = nextPulseStep(
      pulsing ? nextPendingPulseStep(frame.time) : null,
      this.#pressShown ? this.#pressedAt + POWER_PRESS_MS : null,
    );
    // A Critical Status_LED and its glow are not drawn in the unlit half of the blink.
    const lit = criticalLedLit(frame.time, this.#options.reducedMotion());
    this.#blinkingLeds.visible = lit;
    this.#blinkingLedGlows.visible = lit;
  }

  /**
   * The clock time of the next scroll step of a lit cut text after the last update, or null where
   * none scrolls (hall-polish Req 31.6, 46.6).
   */
  nextStepAt(): number | null {
    return this.#disposed ? null : this.#nextStepAt;
  }

  /**
   * The clock time of the next level of the Pending pulse, or of the end of a press form, after
   * the layer's last update, or null for none (hall-polish Req 36.8, 37.5, 46.6).
   */
  nextPulseStepAt(): number | null {
    return this.#disposed ? null : this.#nextPulseAt;
  }

  /**
   * Takes the press of the frame at clock time `time` and returns whether the caps are to be
   * written again: a new press began, or the press form has ended.
   */
  #updatePress(time: number): boolean {
    const press = this.#options.powerPress?.() ?? null;
    if (press !== null && (this.#press === null || press.seq !== this.#press.seq)) {
      this.#pressedAt = time;
      this.#press = press;
      return true;
    }
    this.#press = press;
    return this.#pressShown && !this.#pressActive(time);
  }

  /** Whether the press read last shows its press form at clock time `time`. */
  #pressActive(time: number): boolean {
    return this.#press !== null && pressFormShown(this.#pressedAt, time);
  }

  /**
   * Takes the lit items of the frame at clock time `time`, keeping the start time of each item
   * that stays lit, and returns whether the buffers are to be written again: the lit items or
   * reduced motion changed, or a scroll step is due.
   */
  #updateLit(time: number): boolean {
    const keys = this.#options.litItems?.() ?? [];
    const scroll = !this.#options.reducedMotion();
    let changed = scroll !== this.#scrolled || keys.length !== this.#litSince.size;
    const next = new Map<EntityKey, number>();
    for (const key of keys) {
      const since = this.#litSince.get(key);
      if (since === undefined) changed = true;
      next.set(key, since ?? time);
    }
    this.#litSince = next;
    this.#scrolled = scroll;
    return changed || (this.#nextStepAt !== null && time >= this.#nextStepAt);
  }

  /** The clock time of the next scroll step of the lit items after `time`, or null for none. */
  #scrollStepAfter(time: number): number | null {
    if (!this.#scrolled || this.#disposed) return null;
    let next: number | null = null;
    for (const [key, since] of this.#litSince) {
      const instance = this.#instances.get(key);
      if (instance === undefined) continue;
      const ms = msToNextItemScrollStep(instance, time - since, this.#monoMeasure);
      if (ms !== undefined && (next === null || time + ms < next)) next = time + ms;
    }
    return next;
  }

  /** Whether the last update drew a Critical Status_LED that blinks (hall-polish Req 21.3). */
  blinking(): boolean {
    return !this.#disposed && this.#drawsBlinkingLeds && !this.#options.reducedMotion();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#options.scene.remove(this.object);
    for (const quads of [
      ...this.#plates.values(),
      ...[...this.#categoryIcons.values()].filter((q): q is InstancedQuads => q !== null),
      ...this.#markers.values(),
      this.#bezels,
      this.#labelBackings,
      this.#leds,
      this.#blinkingLeds,
      this.#ledGlows,
      this.#blinkingLedGlows,
      ...this.#icons,
      ...this.#powerSymbols,
      this.#powerCaps,
      this.#powerRings,
      this.#pulseRings,
      this.#stillPendingRings,
    ]) {
      quads.dispose();
    }
    this.#plates.clear();
    this.#categoryIcons.clear();
    this.#markers.clear();
    this.object.remove(this.#text.object);
    this.#text.dispose();
    this.object.remove(this.#monoText.object);
    this.#monoText.dispose();
    this.#facePaint.texture.dispose();
  }

  #input(hall: EquipmentHall): EquipmentInstanceInput {
    // The displayed Power_State of the Power_Button and the Power_Indicator reads the accepted
    // Operations' overlay, as the Front_Panel does (hall-polish Req 36.12).
    const input = {
      ...hall,
      state: withPendingOverlay(hall.state, this.#pending),
      registry: this.#options.registry,
    };
    const paint = this.#facePaint;
    return {
      ...input,
      ...colorByFaces(this.#colorBy, input),
      activityStale: this.#activityStale,
      textMeasure: this.#monoMeasure,
      faceLayerOf: (key) => paint.layersOf(key).colour,
    };
  }

  /** Whether the size laws of the last write may no longer hold for `view`. */
  #viewMoved(view: SizeLawView): boolean {
    const last = this.#view;
    return (
      last === null ||
      last.projection.fieldOfViewDegrees !== view.projection.fieldOfViewDegrees ||
      last.projection.viewportHeightPixels !== view.projection.viewportHeightPixels ||
      distance3(last.eye, view.eye) > SIZE_LAW_SLACK
    );
  }

  #write(drawn: readonly FaceIndicator[], view: SizeLawView, time: number): void {
    const hall = this.#hall;
    const dim =
      hall === null || !this.#dimming.active
        ? undefined
        : dimSourceOf(
            this.#dimming,
            hall.geometry,
            rackLookResolver(this.#options.registry, hall.declarations),
          );
    const lit: LitTextWindows | undefined =
      this.#litSince.size === 0
        ? undefined
        : {
            elapsed: new Map([...this.#litSince].map(([key, since]) => [key, time - since])),
            scroll: this.#scrolled,
            measure: this.#monoMeasure,
          };
    const reducedMotion = this.#options.reducedMotion();
    const pressShown = this.#pressActive(time);
    const press = this.#press;
    const batches = equipmentFrameBatches(this.#instances, drawn, view, dim, lit, {
      pressed: pressShown && press !== null ? new Set([press.key]) : new Set(),
      reducedMotion,
    });
    this.#pressShown = pressShown;
    // The Power_Button (hall-polish task 62.4): the caps, the still rings, and the Pending rings
    // as the pulse or, under reduced motion, as the still ring of segments (Req 37.5, 37.6).
    this.#powerCaps.set(batches.powerCaps);
    this.#powerRings.set(batches.powerRings);
    this.#pulseRings.set(reducedMotion ? [] : batches.pendingRings);
    this.#stillPendingRings.set(reducedMotion ? batches.pendingRings : []);
    this.#drawsPending = batches.pendingRings.length > 0;
    // One plate mesh for each face style; each plate picks its Face_Design layer (task 60.2).
    for (const [style, quads] of this.#plates) {
      if (!batches.plates.has(style)) quads.set([]);
    }
    for (const [style, list] of batches.plates) this.#plateQuads(style).set(list);
    for (const [key, quads] of this.#categoryIcons) {
      if (!batches.categoryIcons.has(key)) quads?.set([]);
    }
    for (const [key, list] of batches.categoryIcons) this.#categoryIconQuads(key)?.set(list);
    for (const [pattern, quads] of this.#markers) {
      if (!batches.markerBands.has(pattern)) quads.set([]);
    }
    for (const [pattern, bands] of batches.markerBands) this.#markerQuads(pattern).set(bands);
    this.#bezels.set(batches.bezels);
    // The gauges are flat quads at the backing's standoff, so the backing mesh draws them too.
    this.#labelBackings.set([...batches.labelBackings, ...batches.gauges]);
    this.#leds.set(batches.leds);
    this.#blinkingLeds.set(batches.blinkingLeds);
    this.#drawsBlinkingLeds = batches.blinkingLeds.length > 0;
    this.#ledGlows.set(batches.leds);
    this.#blinkingLedGlows.set(batches.blinkingLeds);
    this.#icons.forEach((quads, i) => {
      quads.set(batches.icons[i] ?? []);
    });
    this.#powerSymbols.forEach((quads, i) => {
      quads.set(batches.powerSymbols[i] ?? []);
    });
    const medium: TextLabel[] = [];
    const mono: TextLabel[] = [];
    for (const label of [...batches.labels, ...batches.gaugeLabels]) {
      (label.font === "mono" ? mono : medium).push(label);
    }
    this.#text.setLabels(medium);
    this.#monoText.setLabels(mono);
  }

  /**
   * The plates of a face style: one mesh with the face material of the shared Face_Design texture
   * (`createFacePaintMaterial`), whose instances carry their layer and Type_Accent
   * (`PLATE_ATTRIBUTES`), so one draw call draws every plate of the style (Req 29.14).
   */
  #plateQuads(style: string): InstancedQuads<PlateInstance> {
    let quads = this.#plates.get(style);
    if (quads === undefined) {
      // The plates are the Equipment faces, which take the shadow between units (Req 6.4).
      // The dim factor goes in before the lighting, so the shadow and the fog follow it.
      const material = withHallLighting(
        withInstanceDim(
          withPolygonOffset(createFacePaintMaterial(this.#facePaint), PLATE_POLYGON_OFFSET),
        ),
        { unitShadow: true },
      );
      quads = new InstancedQuads<PlateInstance>(
        this.object,
        new PlaneGeometry(1, 1),
        material,
        256,
        PLATE_ATTRIBUTES,
      );
      quads.name = `face-plates ${style}`;
      this.#plates.set(style, quads);
    }
    return quads;
  }

  /**
   * The Resource_Category_Icons of a `categoryIconKey`: the material that the part of the face
   * style gives for the variant, or null where it gives none, so those icons are not drawn.
   */
  #categoryIconQuads(key: string): InstancedQuads | null {
    let quads = this.#categoryIcons.get(key);
    if (quads === undefined) {
      const { style, variant } = parseCategoryIconKey(key);
      const create = this.#options.threeParts.find((part) => part.categoryIcons?.[style])
        ?.categoryIcons?.[style];
      const material = create?.(variant);
      quads =
        material === undefined
          ? null
          : new InstancedQuads(
              this.object,
              new PlaneGeometry(1, 1),
              withPolygonOffset(material, INDICATOR_POLYGON_OFFSET),
            );
      this.#categoryIcons.set(key, quads);
    }
    return quads;
  }

  /** The bands of a marker pattern: its Extension's material, or a flat band. */
  #markerQuads(pattern: MarkerPattern): InstancedQuads {
    let quads = this.#markers.get(pattern);
    if (quads === undefined) {
      const create = this.#options.threeParts.find((part) => part.markerPatterns?.[pattern])
        ?.markerPatterns?.[pattern];
      const material = withPolygonOffset(create?.() ?? flatMaterial(), INDICATOR_POLYGON_OFFSET);
      quads = new InstancedQuads(this.object, new PlaneGeometry(1, 1), material);
      // The marker bands are the Kind_Tag plates (hall-polish Requirement 32).
      quads.name = `kind-tag ${pattern}`;
      this.#markers.set(pattern, quads);
    }
    return quads;
  }
}
