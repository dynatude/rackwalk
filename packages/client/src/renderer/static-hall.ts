// The static hall layer of the Hall_Renderer: the floor and aisles, the Racks with their labels,
// the Row signs, the Rack_Beacons, and the Cable_Trays (hall-view tasks.md, task 15.2;
// Requirement 1, criteria 1, 2, 3, and 9; Requirement 3, criteria 2 to 5; Requirement 10,
// criterion 11). Impure: creates three.js objects. The instance data is the pure output of
// `../render-model/static-hall.ts`, built from `placeHall` and the displayed Rack Health_States.
//
// Draw calls: one instanced unit box for every opaque part (shaded per face, unlit), one
// instanced cylinder for the beacon masts and light bands, one instanced camera-facing quad for
// the beacon icons, and one `TextQuads` for every Rack label and Row sign. The Cable_Trays are
// drawn whatever View_Layers are on; this layer reads no View_Layer setting.
//
// `setHall` builds everything for a Data_Hall; `rebuild(racks, health)` re-colours only the named
// Racks' beacons. Each frame, `update` sets the blink phase of the Critical beacons from the
// paused clock, or keeps them lit while reduced motion is requested.
import type { RackId } from "@rackwalk/contract";
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  type IUniform,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
} from "three";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_BASE_HEIGHT,
  BEACON_RADIUS,
  BEACON_TOP_HEIGHT,
  type HallGeometry,
} from "../geometry/place-hall.js";
import type { HealthSource } from "../health/displayed-health.js";
import { HEALTH_ICON_GLSL } from "../render-model/health-icons.js";
import {
  BEACON_ICON_HEIGHT,
  BEACON_ICON_SIZE,
  type BeaconArrays,
  BOX_FACE_SHADES,
  beaconArrays,
  blinkLit,
  boxMatrices,
  buildStaticHall,
  linearColours,
  STATIC_HALL_COLOURS,
  type StaticHallModel,
  updateBeaconHealth,
  writeBeacon,
} from "../render-model/static-hall.js";
import { type GlyphAtlas, TextQuads } from "./glyph-atlas.js";
import { layoutText, srgbHexToLinear } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";

export interface StaticHallLayerOptions {
  /** The scene that the layer's objects join, normally `HallRenderer.scene`. */
  scene: Object3D;
  /** The shared glyph atlas, `HallRenderer.glyphs`. */
  glyphs: GlyphAtlas;
  /** Whether the User asks for reduced motion (Rackwalk_Settings); read every frame. */
  reducedMotion(): boolean;
}

const MAST_HEIGHT = BEACON_TOP_HEIGHT - BEACON_BASE_HEIGHT;
const BAND_BOTTOM_LOCAL = BEACON_BAND_BOTTOM_HEIGHT - BEACON_BASE_HEIGHT;
/** How far the icon stands in front of the light band's axis: just outside the band. */
const ICON_OFFSET = BEACON_RADIUS + 0.003;

const BEACON_VERTEX_SHADER = /* glsl */ `
attribute vec3 beaconBase;
attribute vec3 beaconColor;
attribute float beaconBlink;
uniform float blinkOff;
varying float vLocalY;
varying vec3 vColor;
varying float vDim;
void main() {
  vLocalY = position.y;
  vColor = beaconColor;
  vDim = beaconBlink * blinkOff;
  gl_Position = projectionMatrix * viewMatrix * vec4(beaconBase + position, 1.0);
}
`;

const BEACON_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 mastColor;
uniform float bandBottom;
varying float vLocalY;
varying vec3 vColor;
varying float vDim;
void main() {
  vec3 band = vColor * mix(1.0, 0.3, vDim);
  gl_FragColor = vec4(vLocalY >= bandBottom ? band : mastColor, 1.0);
#include <colorspace_fragment>
}
`;

const ICON_VERTEX_SHADER = /* glsl */ `
attribute vec3 beaconBase;
attribute vec3 beaconColor;
attribute float beaconBlink;
attribute float beaconIcon;
uniform float blinkOff;
uniform float iconHeight;
uniform float iconSize;
uniform float iconOffset;
uniform vec3 iconColor;
varying vec2 vP;
varying float vIcon;
varying vec3 vColor;
void main() {
  vec3 centre = beaconBase + vec3(0.0, iconHeight, 0.0);
  vec3 toCamera = vec3(cameraPosition.x - centre.x, 0.0, cameraPosition.z - centre.z);
  float len = length(toCamera);
  toCamera = len > 1e-5 ? toCamera / len : vec3(0.0, 0.0, 1.0);
  vec3 right = vec3(toCamera.z, 0.0, -toCamera.x);
  vec3 world = centre + toCamera * iconOffset
    + right * (position.x * iconSize * 0.5)
    + vec3(0.0, position.y * iconSize * 0.5, 0.0);
  vP = position.xy;
  vIcon = beaconIcon;
  // While a blinking light band is dimmed, the icon takes the band's colour, so it stays readable.
  vColor = mix(iconColor, beaconColor, beaconBlink * blinkOff);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

const ICON_FRAGMENT_SHADER = /* glsl */ `
varying vec2 vP;
varying float vIcon;
varying vec3 vColor;
// The shapes of the shared table (\`health-icons.ts\`): the ones beside the Status_LEDs.
${HEALTH_ICON_GLSL}
void main() {
  float d = healthIconDistance(vP, vIcon);
  float w = max(fwidth(d), 1e-4);
  float alpha = 1.0 - smoothstep(-w, w, d);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;

/** The unit box centred on the origin, with the shade of each face as its vertex colour. */
function shadedUnitBox(): BoxGeometry {
  const geometry = new BoxGeometry(1, 1, 1);
  const count = geometry.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  const perFace = count / BOX_FACE_SHADES.length;
  for (let v = 0; v < count; v += 1) {
    const shade = BOX_FACE_SHADES[Math.floor(v / perFace)] ?? 1;
    colors.set([shade, shade, shade], v * 3);
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  return geometry;
}

function linear(hex: string): Vector3 {
  const [r, g, b] = srgbHexToLinear(hex);
  return new Vector3(r, g, b);
}

interface BeaconBuffers {
  arrays: BeaconArrays;
  attributes: InstancedBufferAttribute[];
  meshes: Mesh[];
}

export class StaticHallLayer implements RenderLayer {
  readonly object = new Group();
  readonly #options: StaticHallLayerOptions;
  readonly #boxGeometry = shadedUnitBox();
  readonly #boxMaterial = new MeshBasicMaterial({ vertexColors: true });
  readonly #mastGeometry = new CylinderGeometry(
    BEACON_RADIUS,
    BEACON_RADIUS,
    MAST_HEIGHT,
    24,
    1,
  ).translate(0, MAST_HEIGHT / 2, 0);
  readonly #iconGeometry = new PlaneGeometry(2, 2);
  readonly #blinkOff: IUniform<number> = { value: 0 };
  readonly #beaconMaterial: ShaderMaterial;
  readonly #iconMaterial: ShaderMaterial;
  readonly #text: TextQuads;
  #boxes: InstancedMesh | null = null;
  #beacons: BeaconBuffers | null = null;
  #model: StaticHallModel | null = null;

  constructor(options: StaticHallLayerOptions) {
    this.#options = options;
    this.#beaconMaterial = new ShaderMaterial({
      uniforms: {
        blinkOff: this.#blinkOff,
        mastColor: { value: linear(STATIC_HALL_COLOURS.mast) },
        bandBottom: { value: BAND_BOTTOM_LOCAL },
      },
      vertexShader: BEACON_VERTEX_SHADER,
      fragmentShader: BEACON_FRAGMENT_SHADER,
    });
    this.#iconMaterial = new ShaderMaterial({
      uniforms: {
        blinkOff: this.#blinkOff,
        iconHeight: { value: BEACON_ICON_HEIGHT - BEACON_BASE_HEIGHT },
        iconSize: { value: BEACON_ICON_SIZE },
        iconOffset: { value: ICON_OFFSET },
        iconColor: { value: linear(STATIC_HALL_COLOURS.beaconIcon) },
      },
      vertexShader: ICON_VERTEX_SHADER,
      fragmentShader: ICON_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    this.#text = new TextQuads(options.glyphs, 4096);
    this.object.add(this.#text.object);
    options.scene.add(this.object);
  }

  /** Builds the static hall of `geometry`, or clears it for `null`. */
  setHall(geometry: HallGeometry | null, health: HealthSource): void {
    this.#clear();
    if (geometry === null) {
      this.#text.setLabels([]);
      return;
    }
    const { layout } = this.#options.glyphs;
    const model = buildStaticHall(
      geometry,
      health,
      (text, height) => layoutText(layout, text, height).width,
    );
    this.#model = model;
    this.#boxes = this.#createBoxes(model);
    this.object.add(this.#boxes);
    this.#beacons = this.#createBeacons(model);
    for (const mesh of this.#beacons.meshes) this.object.add(mesh);
    this.#text.setLabels(model.labels);
  }

  /** Re-colours the beacons of the named Racks from their current Health_State. */
  rebuild(racks: Iterable<RackId>, health: HealthSource): void {
    const model = this.#model;
    const buffers = this.#beacons;
    if (model === null || buffers === null) return;
    const changed = updateBeaconHealth(model, health, racks);
    if (changed.length === 0) return;
    for (const attribute of buffers.attributes) attribute.clearUpdateRanges();
    for (const i of changed) {
      const beacon = model.beacons[i];
      if (beacon === undefined) continue;
      writeBeacon(buffers.arrays, i, beacon);
      for (const attribute of buffers.attributes) {
        attribute.addUpdateRange(i * attribute.itemSize, attribute.itemSize);
      }
    }
    for (const attribute of buffers.attributes) attribute.needsUpdate = true;
  }

  update(frame: FrameContext): void {
    this.#blinkOff.value = blinkLit(frame.time, this.#options.reducedMotion()) ? 0 : 1;
  }

  dispose(): void {
    this.#clear();
    this.#options.scene.remove(this.object);
    this.object.remove(this.#text.object);
    this.#text.dispose();
    this.#boxGeometry.dispose();
    this.#boxMaterial.dispose();
    this.#mastGeometry.dispose();
    this.#iconGeometry.dispose();
    this.#beaconMaterial.dispose();
    this.#iconMaterial.dispose();
  }

  #createBoxes(model: StaticHallModel): InstancedMesh {
    const count = model.boxes.length;
    const mesh = new InstancedMesh(this.#boxGeometry, this.#boxMaterial, Math.max(1, count));
    (mesh.instanceMatrix.array as Float32Array).set(boxMatrices(model.boxes));
    const colors = new Float32Array(Math.max(1, count) * 3);
    colors.set(linearColours(model.boxes.map((box) => box.color)));
    mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
    mesh.count = count;
    // The boxes spread over the whole Data_Hall, so a bounding sphere would rarely cull anything.
    mesh.frustumCulled = false;
    return mesh;
  }

  #createBeacons(model: StaticHallModel): BeaconBuffers {
    const arrays = beaconArrays(model.beacons);
    const bases = new InstancedBufferAttribute(arrays.bases, 3);
    const colors = new InstancedBufferAttribute(arrays.colors, 3);
    const blinks = new InstancedBufferAttribute(arrays.blinks, 1);
    const icons = new InstancedBufferAttribute(arrays.icons, 1);
    const attributes = [bases, colors, blinks, icons];
    for (const attribute of attributes) attribute.setUsage(DynamicDrawUsage);
    const instanced = (source: BufferGeometry) => {
      const geometry = new InstancedBufferGeometry();
      geometry.setIndex(source.index);
      geometry.setAttribute("position", source.getAttribute("position"));
      geometry.setAttribute("uv", source.getAttribute("uv"));
      geometry.setAttribute("beaconBase", bases);
      geometry.setAttribute("beaconColor", colors);
      geometry.setAttribute("beaconBlink", blinks);
      geometry.setAttribute("beaconIcon", icons);
      geometry.instanceCount = arrays.count;
      return geometry;
    };
    const beacons = new Mesh(instanced(this.#mastGeometry), this.#beaconMaterial);
    const iconMesh = new Mesh(instanced(this.#iconGeometry), this.#iconMaterial);
    for (const mesh of [beacons, iconMesh]) mesh.frustumCulled = false;
    // The icons are drawn after the light bands they stand in front of.
    iconMesh.renderOrder = 1;
    return { arrays, attributes, meshes: [beacons, iconMesh] };
  }

  #clear(): void {
    if (this.#boxes !== null) {
      this.object.remove(this.#boxes);
      this.#boxes.dispose();
      this.#boxes = null;
    }
    if (this.#beacons !== null) {
      for (const mesh of this.#beacons.meshes) {
        this.object.remove(mesh);
        // This also frees the GPU copies of the shared position, index, and uv attributes of the
        // source geometries; the next beacon geometries upload them again.
        mesh.geometry.dispose();
      }
      this.#beacons = null;
    }
    this.#model = null;
  }
}
