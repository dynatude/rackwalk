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
// The plate, the indicators, and the text stand a few millimetres off the Rack face
// (`PLATE_OFFSET`, `INDICATOR_OFFSET`, `TEXT_OFFSET`), and their materials add a polygon offset so
// they stay in front of the Rack body at a distance, where the depth buffer cannot separate
// millimetres.
import type { EntityKey } from "@rackwalk/contract";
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
import type { AppearanceRegistry, MarkerPattern } from "../render-model/appearances.js";
import { type CullSettings, type FaceIndicator, faceIndicators } from "../render-model/draw-set.js";
import {
  buildEquipmentInstances,
  criticalLedLit,
  type EquipmentInstance,
  type EquipmentInstanceInput,
  equipmentFrameBatches,
  POWER_SYMBOL_SHAPES,
  type QuadInstance,
  rebuildEquipmentInstances,
  sameFaceIndicators,
} from "../render-model/equipment-instances.js";
import { HEALTH_ICON_SHAPES, type HealthIconShape } from "../render-model/health-icons.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import { TextQuads } from "./glyph-atlas.js";
import { srgbHexToLinear } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";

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
  readonly faceStyles?: Readonly<Record<string, () => Material>>;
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
  /** The benchmark's `nocull` flag (`RenderSettings.cullDisabled`); absent: culling stays on. */
  cullSettings?(): CullSettings;
}

/** The polygon offsets, in depth units, that keep each kind of shape in front of the one below. */
const PLATE_POLYGON_OFFSET = 1;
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
    this.#material = material;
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
    quads.forEach((quad, i) => {
      matrices.set(quad.matrix, i * 16);
      colours.set(linearColour(quad.color), i * 3);
    });
    for (const attribute of [mesh.instanceMatrix, colour]) {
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

  #createMesh(capacity: number): InstancedMesh {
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
  readonly #plates = new Map<string, InstancedQuads>();
  readonly #markers = new Map<MarkerPattern, InstancedQuads>();
  readonly #leds: InstancedQuads;
  readonly #blinkingLeds: InstancedQuads;
  readonly #icons: InstancedQuads[];
  readonly #powerSymbols: InstancedQuads[];
  readonly #text: TextQuads;
  #hall: EquipmentHall | null = null;
  #instances = new Map<EntityKey, EquipmentInstance>();
  #drawn: readonly FaceIndicator[] = [];
  #dirty = false;
  #disposed = false;

  constructor(options: EquipmentLayerOptions) {
    this.#options = options;
    const indicator = () => withPolygonOffset(flatMaterial(), INDICATOR_POLYGON_OFFSET);
    this.#leds = new InstancedQuads(this.object, new PlaneGeometry(1, 1), indicator());
    this.#blinkingLeds = new InstancedQuads(this.object, new PlaneGeometry(1, 1), indicator());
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
    const hall = this.#hall;
    const drawn =
      hall === null
        ? []
        : faceIndicators(hall.state, hall.geometry, frame.camera, this.#options.cullSettings?.());
    if (this.#dirty || !sameFaceIndicators(drawn, this.#drawn)) {
      this.#write(drawn);
      this.#drawn = drawn;
      this.#dirty = false;
    }
    this.#blinkingLeds.visible = criticalLedLit(frame.time, this.#options.reducedMotion());
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#options.scene.remove(this.object);
    for (const quads of [
      ...this.#plates.values(),
      ...this.#markers.values(),
      this.#leds,
      this.#blinkingLeds,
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
    return { ...hall, registry: this.#options.registry };
  }

  #write(drawn: readonly FaceIndicator[]): void {
    const batches = equipmentFrameBatches(this.#instances, drawn);
    for (const [style, quads] of this.#plates) {
      if (!batches.plates.has(style)) quads.set([]);
    }
    for (const [style, plates] of batches.plates) this.#plateQuads(style).set(plates);
    for (const [pattern, quads] of this.#markers) {
      if (!batches.markerBands.has(pattern)) quads.set([]);
    }
    for (const [pattern, bands] of batches.markerBands) this.#markerQuads(pattern).set(bands);
    this.#leds.set(batches.leds);
    this.#blinkingLeds.set(batches.blinkingLeds);
    this.#icons.forEach((quads, i) => {
      quads.set(batches.icons[i] ?? []);
    });
    this.#powerSymbols.forEach((quads, i) => {
      quads.set(batches.powerSymbols[i] ?? []);
    });
    this.#text.setLabels(batches.labels);
  }

  /** The plates of a face style: its Extension's material, or the flat plain unit's. */
  #plateQuads(style: string): InstancedQuads {
    let quads = this.#plates.get(style);
    if (quads === undefined) {
      const create = this.#options.threeParts.find((part) => part.faceStyles?.[style])
        ?.faceStyles?.[style];
      const material = withPolygonOffset(create?.() ?? flatMaterial(), PLATE_POLYGON_OFFSET);
      quads = new InstancedQuads(this.object, new PlaneGeometry(1, 1), material, 256);
      this.#plates.set(style, quads);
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
