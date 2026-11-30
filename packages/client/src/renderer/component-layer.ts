// The Component layer of the Hall_Renderer (hall-view tasks.md, task 15.4; design choices 5, 15,
// and 16; Requirement 3, criterion 18; Requirement 10, criteria 1 to 4, 16, and 20). Impure and
// kept thin: the draw set is `visibleComponents`, and the instance data is the pure
// `../render-model/component-instances.ts`.
//
// Each frame the layer asks `visibleComponents` for the drawn Components. When that list, the
// state, the geometry, or the context changed, or `rebuild` named keys, it rebuilds the instances,
// reusing the unchanged ones, and uploads them: one instanced mesh of markers per shape group, one
// instanced mesh of Health_State icons per shape group, one instanced mesh of the state-cue glyphs
// beside the icons (network-topology design choice 12; Requirement 10, criteria 4 and 5), and the
// labels as one `TextQuads`.
//
// The marker and icon vertex shaders test each instance's Component position against the
// effective Component_Draw_Distance and move a farther instance outside the clip volume, so a
// Component beyond the distance never appears, whatever the CPU list holds (design choice 5).
import type { ComponentKey, ExtensionDeclarationPublic, ItemKey } from "@rackwalk/contract";
import {
  BoxGeometry,
  type BufferGeometry,
  DynamicDrawUsage,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Object3D,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
} from "three";
import type { HallGeometry } from "../geometry/place-hall.js";
import type { AppearanceRegistry } from "../render-model/appearances.js";
import {
  buildComponentInstances,
  type ComponentInstanceContext,
  type ComponentInstanceSet,
  type CueArrays,
  componentArrays,
  ICON_COLOUR,
  type MarkerArrays,
} from "../render-model/component-instances.js";
import { type RenderSettings, visibleComponents } from "../render-model/draw-set.js";
import { HEALTH_ICON_GLSL } from "../render-model/health-icons.js";
import { CUE_GLYPH_GLSL } from "../render-model/state-cues.js";
import type { DisplayedState } from "../state/displayed-state.js";
import type { GlyphAtlas } from "./glyph-atlas.js";
import { TextQuads } from "./glyph-atlas.js";
import { srgbHexToLinear } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";

/** What the Component and Link layers draw from in a frame. */
export interface HallDrawSource {
  state: DisplayedState;
  geometry: HallGeometry;
  settings: RenderSettings;
  registry: AppearanceRegistry;
}

export interface ComponentLayerOptions {
  /** The object the layer's meshes are added to, normally `HallRenderer.scene`. */
  parent: Object3D;
  glyphs: GlyphAtlas;
  /** The open Data_Hall and the frame settings, or `null` when none is open. */
  source(): HallDrawSource | null;
  /**
   * The geometry of a registered marker style, centred on the origin within the unit box, or
   * undefined for the default box. The Extension's three.js part provides it.
   */
  markerGeometry?(markerStyle: string): BufferGeometry | undefined;
}

/**
 * The polygon offset of the Component labels, above the plate's 1 and the indicators' 2
 * (`equipment-layer.ts`), so the labels stay in front of the plate at oblique views.
 */
export const COMPONENT_LABEL_POLYGON_OFFSET = 3;

const HIDDEN_POSITION = /* glsl */ `vec4(0.0, 0.0, 2.0, 1.0)`;

const MARKER_VERTEX_SHADER = /* glsl */ `
attribute vec3 instanceCenter;
uniform vec3 eye;
uniform float drawDistance;
varying vec3 vColor;
void main() {
  if (distance(eye, instanceCenter) > drawDistance) {
    gl_Position = ${HIDDEN_POSITION};
    return;
  }
#ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
#else
  vColor = vec3(1.0);
#endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const MARKER_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
void main() {
  gl_FragColor = vec4(vColor, 1.0);
#include <colorspace_fragment>
}
`;

const ICON_VERTEX_SHADER = /* glsl */ `
attribute vec3 instanceCenter;
attribute float instanceIcon;
uniform vec3 eye;
uniform float drawDistance;
varying vec2 vPoint;
varying float vIcon;
void main() {
  if (distance(eye, instanceCenter) > drawDistance) {
    gl_Position = ${HIDDEN_POSITION};
    return;
  }
  vPoint = uv * 2.0 - 1.0;
  vIcon = instanceIcon;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

// The shapes of the shared table (`health-icons.ts`), cut by its signed distance function.
const ICON_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 color;
varying vec2 vPoint;
varying float vIcon;
${HEALTH_ICON_GLSL}
void main() {
  if (healthIconDistance(vPoint, vIcon) >= 0.0) discard;
  gl_FragColor = vec4(color, 1.0);
#include <colorspace_fragment>
}
`;

// The state-cue glyphs of the cue-glyph table (`state-cues.ts`), cut by its signed distance
// function. The vertex shader is the icon's: its `instanceIcon` carries the glyph index.
const CUE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 color;
varying vec2 vPoint;
varying float vIcon;
${CUE_GLYPH_GLSL}
void main() {
  if (cueGlyphDistance(vPoint, vIcon) >= 0.0) discard;
  gl_FragColor = vec4(color, 1.0);
#include <colorspace_fragment>
}
`;

/** An instanced mesh whose buffers grow as needed. */
class InstancedBatch {
  mesh: InstancedMesh;
  readonly #parent: Group;
  readonly #geometry: BufferGeometry;
  readonly #material: ShaderMaterial;
  #capacity = 0;

  /** `geometry` is cloned for each mesh and stays owned by the caller. */
  constructor(parent: Group, geometry: BufferGeometry, material: ShaderMaterial) {
    this.#parent = parent;
    this.#geometry = geometry;
    this.#material = material;
    this.mesh = this.#create(16);
  }

  /** Uploads the matrices and the extra per-instance attributes, `[name, data, itemSize]`. */
  write(
    count: number,
    matrices: Float32Array,
    attributes: readonly [string, Float32Array, number][],
    colors?: Float32Array,
  ): void {
    if (count > this.#capacity) {
      let capacity = this.#capacity;
      while (capacity < count) capacity *= 2;
      this.#parent.remove(this.mesh);
      this.mesh.dispose();
      this.mesh = this.#create(capacity);
    }
    const mesh = this.mesh;
    const updated = [mesh.instanceMatrix];
    (mesh.instanceMatrix.array as Float32Array).set(matrices.subarray(0, count * 16));
    for (const [name, data, itemSize] of attributes) {
      const attribute = mesh.geometry.getAttribute(name) as InstancedBufferAttribute;
      (attribute.array as Float32Array).set(data.subarray(0, count * itemSize));
      updated.push(attribute);
    }
    if (colors !== undefined && mesh.instanceColor !== null) {
      (mesh.instanceColor.array as Float32Array).set(colors.subarray(0, count * 3));
      updated.push(mesh.instanceColor);
    }
    for (const attribute of updated) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    mesh.count = count;
  }

  dispose(): void {
    this.#parent.remove(this.mesh);
    this.mesh.dispose();
  }

  #create(capacity: number): InstancedMesh {
    this.#capacity = capacity;
    // Each mesh gets its own geometry, since the per-instance attributes live on the geometry.
    const geometry = this.#geometry.clone();
    for (const [name, itemSize] of [
      ["instanceCenter", 3],
      ["instanceIcon", 1],
    ] as const) {
      const attribute = new InstancedBufferAttribute(
        new Float32Array(capacity * itemSize),
        itemSize,
      );
      attribute.setUsage(DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
    }
    const mesh = new InstancedMesh(geometry, this.#material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    // Components spread over the Racks in view; the draw set has already culled them.
    mesh.frustumCulled = false;
    const dispose = mesh.dispose.bind(mesh);
    mesh.dispose = () => {
      geometry.dispose();
      return dispose();
    };
    this.#parent.add(mesh);
    return mesh;
  }
}

/** The markers and the icons of one shape group. */
interface ShapeGroup {
  markers: InstancedBatch;
  icons: InstancedBatch;
}

export class ComponentLayer implements RenderLayer {
  /** Holds every mesh of the layer. */
  readonly object = new Group();
  readonly #options: ComponentLayerOptions;
  readonly #eye = new Vector3();
  readonly #uniforms = {
    eye: { value: this.#eye },
    drawDistance: { value: 0 },
  };
  readonly #markerMaterial: ShaderMaterial;
  readonly #iconMaterial: ShaderMaterial;
  readonly #cueMaterial: ShaderMaterial;
  readonly #defaultMarker = new BoxGeometry(1, 1, 1);
  readonly #iconQuad = new PlaneGeometry(1, 1);
  readonly #groups = new Map<string, ShapeGroup>();
  /** The state-cue glyphs of every shape group: they all use the icon quad. */
  readonly #cues: InstancedBatch;
  readonly #labels: TextQuads;
  readonly #changed = new Set<ItemKey>();
  #set: ComponentInstanceSet | undefined;
  #keys: readonly ComponentKey[] = [];
  #state: DisplayedState | undefined;
  #version = -1;
  #geometry: HallGeometry | undefined;
  #declarations: readonly ExtensionDeclarationPublic[] | undefined;
  #registry: AppearanceRegistry | undefined;

  constructor(options: ComponentLayerOptions) {
    this.#options = options;
    this.#markerMaterial = new ShaderMaterial({
      uniforms: this.#uniforms,
      vertexShader: MARKER_VERTEX_SHADER,
      fragmentShader: MARKER_FRAGMENT_SHADER,
      side: FrontSide,
    });
    const [r, g, b] = srgbHexToLinear(ICON_COLOUR);
    // The icon and the cue glyph stand on the marker's Health_State colour in one colour.
    const color = { value: new Vector3(r, g, b) };
    this.#iconMaterial = new ShaderMaterial({
      uniforms: { ...this.#uniforms, color },
      vertexShader: ICON_VERTEX_SHADER,
      fragmentShader: ICON_FRAGMENT_SHADER,
      side: FrontSide,
    });
    this.#cueMaterial = new ShaderMaterial({
      uniforms: { ...this.#uniforms, color },
      vertexShader: ICON_VERTEX_SHADER,
      fragmentShader: CUE_FRAGMENT_SHADER,
      side: FrontSide,
    });
    this.#cues = new InstancedBatch(this.object, this.#iconQuad, this.#cueMaterial);
    this.#labels = new TextQuads(options.glyphs, undefined, {
      polygonOffset: COMPONENT_LABEL_POLYGON_OFFSET,
    });
    this.object.add(this.#labels.object);
    options.parent.add(this.object);
  }

  /**
   * Marks the instances of the named Components, and of the Components of the named entities,
   * for a rebuild in the next frame.
   */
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
    const keys = visibleComponents(state, geometry, frame.camera, settings);
    const eye = frame.camera.pose.position;
    this.#eye.set(eye.x, eye.y, eye.z);
    this.#uniforms.drawDistance.value = settings.effectiveDrawDistance;
    if (
      this.#changed.size === 0 &&
      state === this.#state &&
      state.version === this.#version &&
      geometry === this.#geometry &&
      settings.declarations === this.#declarations &&
      registry === this.#registry &&
      sameKeys(keys, this.#keys)
    ) {
      return;
    }
    const context: ComponentInstanceContext = { declarations: settings.declarations, registry };
    const previous = state === this.#state ? this.#set : undefined;
    this.#set = buildComponentInstances(state, geometry, keys, context, previous, this.#changed);
    this.#changed.clear();
    this.#keys = keys;
    this.#state = state;
    this.#version = state.version;
    this.#geometry = geometry;
    this.#declarations = settings.declarations;
    this.#registry = registry;
    this.#upload();
  }

  dispose(): void {
    for (const group of this.#groups.values()) {
      group.markers.dispose();
      group.icons.dispose();
    }
    this.#groups.clear();
    this.#cues.dispose();
    this.#labels.dispose();
    this.#markerMaterial.dispose();
    this.#iconMaterial.dispose();
    this.#cueMaterial.dispose();
    this.#defaultMarker.dispose();
    this.#iconQuad.dispose();
    this.#options.parent.remove(this.object);
  }

  #upload(): void {
    const { groups, cues, labels } = componentArrays(this.#set?.instances ?? []);
    this.#writeCues(cues);
    const seen = new Set<string>();
    for (const arrays of groups) {
      seen.add(arrays.shapeKey);
      this.#write(this.#group(arrays.shapeKey), arrays);
    }
    for (const [shapeKey, group] of this.#groups) {
      if (!seen.has(shapeKey)) {
        group.markers.mesh.count = 0;
        group.icons.mesh.count = 0;
      }
    }
    this.#labels.setLabels(labels);
  }

  #write(group: ShapeGroup, arrays: MarkerArrays): void {
    group.markers.write(
      arrays.count,
      arrays.markerMatrices,
      [["instanceCenter", arrays.centers, 3]],
      arrays.colors,
    );
    group.icons.write(arrays.count, arrays.iconMatrices, [
      ["instanceCenter", arrays.centers, 3],
      ["instanceIcon", arrays.icons, 1],
    ]);
  }

  #writeCues(cues: CueArrays): void {
    this.#cues.write(cues.count, cues.matrices, [
      ["instanceCenter", cues.centers, 3],
      ["instanceIcon", cues.glyphs, 1],
    ]);
  }

  #group(shapeKey: string): ShapeGroup {
    let group = this.#groups.get(shapeKey);
    if (group === undefined) {
      const style = shapeKey.startsWith("style:") ? shapeKey.slice("style:".length) : undefined;
      const custom = style === undefined ? undefined : this.#options.markerGeometry?.(style);
      group = {
        markers: new InstancedBatch(
          this.object,
          custom ?? this.#defaultMarker,
          this.#markerMaterial,
        ),
        icons: new InstancedBatch(this.object, this.#iconQuad, this.#iconMaterial),
      };
      this.#groups.set(shapeKey, group);
    }
    return group;
  }

  #clear(): void {
    if (this.#set === undefined) return;
    this.#set = undefined;
    this.#keys = [];
    this.#state = undefined;
    this.#geometry = undefined;
    this.#upload();
  }
}

/** Whether the two key lists are equal, element by element. */
export function sameKeys<K>(a: readonly K[], b: readonly K[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
