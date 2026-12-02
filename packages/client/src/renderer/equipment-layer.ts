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
import type { HallGeometry } from "../geometry/place-hall.js";
import { distance3 } from "../geometry/vec.js";
import type {
  AppearanceRegistry,
  MarkerPattern,
  ShapeFeature,
} from "../render-model/appearances.js";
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
  type PlateInstance,
  POWER_SYMBOL_SHAPES,
  type QuadInstance,
  rebuildEquipmentInstances,
  SIZE_LAW_SLACK,
  type SizeLawView,
  sameFaceIndicators,
  sizeLawView,
} from "../render-model/equipment-instances.js";
import { HEALTH_ICON_SHAPES, type HealthIconShape } from "../render-model/health-icons.js";
import { rackLookResolver } from "../render-model/static-hall.js";
import type { DisplayedState } from "../state/displayed-state.js";
import { type FaceShape, NO_FACE_SHAPE, setFaceReducedDetail } from "./face-shapes.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import { TextQuads } from "./glyph-atlas.js";
import { srgbHexToLinear } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";
import { createGlowMaterial, statusLightFog, withHallLighting } from "./lighting.js";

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
   * (hall-polish task 14.1); the layer builds one material for each distinct (features, variant)
   * of a style, and none is given for a face without features.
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

/** One instanced mesh of a shape, whose instances `set` replaces; it grows as needed. */
export class InstancedQuads {
  readonly #parent: Group;
  readonly #geometry: BufferGeometry;
  readonly #material: Material;
  #mesh: InstancedMesh;
  #capacity: number;

  constructor(parent: Group, geometry: BufferGeometry, material: Material, capacity = 64) {
    this.#parent = parent;
    this.#geometry = geometry;
    // The shaders multiply each instance's colour by its dim factor (hall-polish task 20.6).
    this.#material = withInstanceDim(material);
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

  set(quads: readonly QuadInstance[]): void {
    if (quads.length > this.#capacity) {
      while (this.#capacity < quads.length) this.#capacity *= 2;
      this.#parent.remove(this.#mesh);
      const visible = this.#mesh.visible;
      this.#mesh.dispose();
      this.#mesh = this.#createMesh(this.#capacity);
      this.#mesh.visible = visible;
      this.#parent.add(this.#mesh);
    }
    const mesh = this.#mesh;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const colour = mesh.instanceColor as InstancedBufferAttribute;
    const colours = colour.array as Float32Array;
    const dim = this.#dim();
    const dims = dim.array as Float32Array;
    quads.forEach((quad, i) => {
      matrices.set(quad.matrix, i * 16);
      colours.set(linearColour(quad.color), i * 3);
      dims[i] = quad.dim ?? 1;
    });
    for (const attribute of [mesh.instanceMatrix, colour, dim]) {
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
  /** The plate meshes by face style, shape features, and variant (`#write`). */
  readonly #plates = new Map<string, InstancedQuads>();
  readonly #featureIds = new Map<readonly ShapeFeature[], number>();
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
  readonly #text: TextQuads;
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
    this.#text = new TextQuads(options.glyphs);
    this.object.add(this.#text.object);
    options.scene.add(this.object);
  }

  /** The instance data of the open Data_Hall, by entity key; read-only for callers. */
  get instances(): ReadonlyMap<EntityKey, EquipmentInstance> {
    return this.#instances;
  }

  /** Draws the Data_Hall, or nothing for `null`; rebuilds every instance. */
  setHall(hall: EquipmentHall | null): void {
    this.#hall = hall;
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
    const hall = this.#hall;
    const drawn =
      hall === null ? [] : faceIndicators(hall.state, hall.geometry, frame.camera, settings);
    const view = sizeLawView(frame.camera, frame.viewportHeight);
    if (this.#dirty || !sameFaceIndicators(drawn, this.#drawn) || this.#viewMoved(view)) {
      this.#write(drawn, view);
      this.#drawn = drawn;
      this.#view = view;
      this.#dirty = false;
    }
    // A Critical Status_LED and its glow are not drawn in the unlit half of the blink.
    const lit = criticalLedLit(frame.time, this.#options.reducedMotion());
    this.#blinkingLeds.visible = lit;
    this.#blinkingLedGlows.visible = lit;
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
      ...this.#markers.values(),
      this.#bezels,
      this.#labelBackings,
      this.#leds,
      this.#blinkingLeds,
      this.#ledGlows,
      this.#blinkingLedGlows,
      ...this.#icons,
      ...this.#powerSymbols,
    ]) {
      quads.dispose();
    }
    this.#plates.clear();
    this.#markers.clear();
    this.object.remove(this.#text.object);
    this.#text.dispose();
  }

  #input(hall: EquipmentHall): EquipmentInstanceInput {
    const input = { ...hall, registry: this.#options.registry };
    return {
      ...input,
      ...colorByFaces(this.#colorBy, input),
      activityStale: this.#activityStale,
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

  #write(drawn: readonly FaceIndicator[], view: SizeLawView): void {
    const hall = this.#hall;
    const dim =
      hall === null || !this.#dimming.active
        ? undefined
        : dimSourceOf(
            this.#dimming,
            hall.geometry,
            rackLookResolver(this.#options.registry, hall.declarations),
          );
    const batches = equipmentFrameBatches(this.#instances, drawn, view, dim);
    // One plate mesh for each face style and each distinct shape of it (hall-polish task 14.1).
    const plates = new Map<string, { style: string; shape: FaceShape; plates: PlateInstance[] }>();
    for (const [style, list] of batches.plates) {
      for (const plate of list) {
        const shape = this.#faceShape(style, plate);
        const key = `${style}\u0000${this.#featuresId(shape.features)}\u0000${shape.variant}`;
        let group = plates.get(key);
        if (group === undefined) {
          group = { style, shape, plates: [] };
          plates.set(key, group);
        }
        group.plates.push(plate);
      }
    }
    for (const [key, quads] of this.#plates) {
      if (!plates.has(key)) quads.set([]);
    }
    for (const [key, group] of plates) {
      this.#plateQuads(key, group.style, group.shape).set(group.plates);
    }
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
    this.#text.setLabels([...batches.labels, ...batches.gaugeLabels]);
  }

  /** The part that draws a face style, or undefined for the flat plain unit. */
  #partOf(style: string): ThreeAppearancePart | undefined {
    return this.#options.threeParts.find((part) => part.faceStyles?.[style]);
  }

  /** The shape that the face shader of `style` draws on `plate`: its features and variant. */
  #faceShape(style: string, plate: PlateInstance): FaceShape {
    const shape = plate.shape;
    if (shape === undefined) return NO_FACE_SHAPE;
    const variant = this.#partOf(style)?.faceVariant?.(style, shape.fields) ?? "";
    return { features: shape.features, variant };
  }

  /** A number for each distinct features list, which the appearances keep by reference. */
  #featuresId(features: readonly ShapeFeature[]): number {
    if (features.length === 0) return 0;
    let id = this.#featureIds.get(features);
    if (id === undefined) {
      id = this.#featureIds.size + 1;
      this.#featureIds.set(features, id);
    }
    return id;
  }

  /** The plates of a face style and shape: its Extension's material, or the flat plain unit's. */
  #plateQuads(key: string, style: string, shape: FaceShape): InstancedQuads {
    let quads = this.#plates.get(key);
    if (quads === undefined) {
      const create = this.#partOf(style)?.faceStyles?.[style];
      // The plates are the Equipment faces, which take the shadow between units (Req 6.4).
      // The dim factor goes in before the lighting, so the shadow and the fog follow it.
      const material = withHallLighting(
        withInstanceDim(withPolygonOffset(create?.(shape) ?? flatMaterial(), PLATE_POLYGON_OFFSET)),
        { unitShadow: true },
      );
      quads = new InstancedQuads(this.object, new PlaneGeometry(1, 1), material, 256);
      this.#plates.set(key, quads);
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
      this.#markers.set(pattern, quads);
    }
    return quads;
  }
}
