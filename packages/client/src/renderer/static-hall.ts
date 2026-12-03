// The static hall layer of the Hall_Renderer: the floor and aisles, the Racks with their labels,
// the Row signs, the Rack_Beacons, and the Cable_Trays (hall-view tasks.md, task 15.2;
// Requirement 1, criteria 1, 2, 3, and 9; Requirement 3, criteria 2 to 5; Requirement 10,
// criterion 11). Impure: creates three.js objects. The instance data is the pure output of
// `../render-model/static-hall.ts`, built from `placeHall` and the displayed Rack Health_States.
//
// Draw calls (hall-polish task 13.1): one instanced unit box for the floor, the aisle strips, the
// Rack_Frame parts, the Blanking_Panels, the Row sign plates, and the Cable_Trays, and one more for
// the power strips and cable managers, both shaded per face by `BASE_FACE_SHADES` in the vertex
// shader; one instanced quad for the Rack_Look bands of the top caps; one instanced cylinder for
// the beacon masts and light bands, one instanced camera-facing quad for the beacon icons and one
// for their glow; and the Bold and Medium `TextQuads` of a `WeightedTextQuads` for the Rack labels
// and Row signs, and of another for the Rack_Slot numbers. No Rack is an opaque box and no label
// strip stands on a Rack top. The Cable_Trays are drawn whatever View_Layers are on; this layer
// reads no View_Layer setting.
//
// `setHall` builds everything for a Data_Hall; `rebuild(racks, health)` re-colours only the named
// Racks' beacons. Each frame, `update` sets the blink phase of the Critical beacons from the
// paused clock, or keeps them lit while reduced motion is requested.
//
// The floor is drawn by the decoration layer (`decoration-layer.ts`, hall-polish task 13.2), not
// here. The lighting of `lighting.ts` (hall-polish task 13.3): any floor-level top face takes the
// pools of light, the contact shadows, and the sheen; the light bands fog at half strength; and
// each lit light band has a glow, collapsed in the unlit half of a Critical blink. `setHall` sets
// the light field of the geometry that every floor material reads.
//
// While a Filter is active, the Rack_Beacon of each Rack that holds no matching item takes the
// dim factors of its light band and icon colours against the frame of its Rack (`beaconDim`;
// hall-polish task 20.6, Req 14.3); every other beacon keeps the factor 1.
import type { ExtensionDeclarationPublic, RackId } from "@rackwalk/contract";
import {
  AdditiveBlending,
  BoxGeometry,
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
  type Object3D,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_BASE_HEIGHT,
  BEACON_RADIUS,
  BEACON_TOP_HEIGHT,
  type HallGeometry,
} from "../geometry/place-hall.js";
import type { HealthSource } from "../health/displayed-health.js";
import { type AppearanceRegistry, PLAIN_RACK_LOOK } from "../render-model/appearances.js";
import { type Dimming, dimFactorOf, NO_DIMMING } from "../render-model/dim.js";
import { type RenderSettings, rowReduced } from "../render-model/draw-set.js";
import { HEALTH_ICON_GLSL } from "../render-model/health-icons.js";
import { BASE_FACE_SHADES, STATUS_LIGHT_FOG_STRENGTH } from "../render-model/shading.js";
import {
  AISLE_STRIP_HEIGHT,
  BEACON_ICON_HEIGHT,
  BEACON_ICON_SIZE,
  type BeaconArrays,
  type BoxInstance,
  bandArrays,
  beaconArrays,
  blinkLit,
  boxMatrices,
  buildStaticHall,
  linearColours,
  rackLookResolver,
  STATIC_HALL_COLOURS,
  type StaticHallModel,
  updateBeaconHealth,
  writeBeacon,
} from "../render-model/static-hall.js";
import { BEACON_ICON_MIN_PIXELS } from "../render-model/text-size.js";
import { type GlyphAtlases, WeightedTextQuads } from "./glyph-atlas.js";
import { layoutText, srgbHexToLinear } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";
import {
  GLOW_FRAGMENT_SHADER,
  GLOW_MARGIN_GLSL,
  glowUniforms,
  LIGHTING,
  LIGHTING_FRAGMENT_GLSL,
  setLightField,
  statusLightFog,
  withHallLighting,
} from "./lighting.js";

export interface StaticHallLayerOptions {
  /** The scene that the layer's objects join, normally `HallRenderer.scene`. */
  scene: Object3D;
  /** The shared Medium and Bold glyph atlases, `HallRenderer.atlases`. */
  glyphs: GlyphAtlases;
  /** Whether the User asks for reduced motion (Rackwalk_Settings); read every frame. */
  reducedMotion(): boolean;
  /** The appearance registry, whose Overview_Map appearances give the Rack_Looks. */
  registry: AppearanceRegistry;
  /** The public Extension_Declarations, which name each Rack_Kind's Overview_Map appearance; read at `setHall`. */
  declarations(): readonly ExtensionDeclarationPublic[];
  /** The bench-only Reduced_Detail rows of the frame (`RenderSettings.reducedRows`); absent: none. */
  renderSettings?(): Pick<RenderSettings, "reducedRows">;
  /**
   * The Dimmed_Items of the active Filter (`AppStore.dimming`): the Rack_Beacon of each Rack
   * without a matching item is drawn dimmed (hall-polish Req 14.3); absent: nothing is dimmed.
   */
  dimming?(): Dimming;
  /**
   * Whether the Overhead_View is active (`NavigationController.overheadView`), read at each frame;
   * while it is, the Rack tops take their block's `rackTop` tone (hall-polish task 42.2). Absent: never.
   */
  overheadView?(): boolean;
}

const MAST_HEIGHT = BEACON_TOP_HEIGHT - BEACON_BASE_HEIGHT;
const BAND_BOTTOM_LOCAL = BEACON_BAND_BOTTOM_HEIGHT - BEACON_BASE_HEIGHT;
/** How far the icon stands in front of the light band's axis: just outside the band. */
const ICON_OFFSET = BEACON_RADIUS + 0.003;

const BEACON_VERTEX_SHADER = /* glsl */ `
attribute vec3 beaconBase;
attribute vec3 beaconColor;
attribute float beaconBlink;
// The dim factors of the light band (x) and the icon (y) of a Rack without a matching item.
attribute vec2 beaconDim;
uniform float blinkOff;
varying float vLocalY;
varying vec3 vColor;
varying float vDim;
void main() {
  vLocalY = position.y;
  vColor = beaconColor * beaconDim.x;
  vDim = beaconBlink * blinkOff;
  gl_Position = projectionMatrix * viewMatrix * vec4(beaconBase + position, 1.0);
}
`;

const BEACON_FRAGMENT_SHADER = /* glsl */ `
${LIGHTING_FRAGMENT_GLSL}
uniform vec3 mastColor;
uniform float bandBottom;
varying float vLocalY;
varying vec3 vColor;
varying float vDim;
void main() {
  vec3 band = vColor * mix(1.0, 0.3, vDim);
  // The light band fogs at half strength, the mast at full (hall-polish Requirement 5, criterion 11).
  bool isBand = vLocalY >= bandBottom;
  gl_FragColor = vec4(rwFog(isBand ? band : mastColor, isBand ? ${STATUS_LIGHT_FOG_STRENGTH.toFixed(2)} : 1.0), 1.0);
#include <colorspace_fragment>
}
`;

const ICON_VERTEX_SHADER = /* glsl */ `
attribute vec3 beaconBase;
attribute vec3 beaconColor;
attribute float beaconBlink;
// The dim factors of the light band (x) and the icon (y) of a Rack without a matching item.
attribute vec2 beaconDim;
attribute float beaconIcon;
uniform float blinkOff;
uniform float iconHeight;
uniform float iconSize;
uniform float iconOffset;
uniform vec3 iconColor;
// The Rack_Beacon icon is at least this many pixels tall (hall-polish Requirement 9, criterion 8;
// \`beaconIconWorldHeight\` in \`text-size.ts\`), measured at the icon's depth in the view.
uniform float iconMinPixels;
uniform vec2 viewport;
varying vec2 vP;
varying float vIcon;
varying vec3 vColor;
void main() {
  vec3 centre = beaconBase + vec3(0.0, iconHeight, 0.0);
  vec3 toCamera = vec3(cameraPosition.x - centre.x, 0.0, cameraPosition.z - centre.z);
  float len = length(toCamera);
  toCamera = len > 1e-5 ? toCamera / len : vec3(0.0, 0.0, 1.0);
  vec3 right = vec3(toCamera.z, 0.0, -toCamera.x);
  vec4 clipCentre = projectionMatrix * viewMatrix * vec4(centre, 1.0);
  float pixelsPerMetre = projectionMatrix[1][1] * 0.5 * viewport.y / max(clipCentre.w, 1e-5);
  float size = max(iconSize, iconMinPixels / max(pixelsPerMetre, 1e-5));
  vec3 world = centre + toCamera * iconOffset
    + right * (position.x * size * 0.5)
    + vec3(0.0, position.y * size * 0.5, 0.0);
  vP = position.xy;
  vIcon = beaconIcon;
  // While a blinking light band is dimmed, the icon takes the band's colour, so it stays readable.
  vColor = mix(iconColor * beaconDim.y, beaconColor * beaconDim.x, beaconBlink * blinkOff);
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

// The glow around each lit light band: a quad about the vertical axis, facing the camera, in the
// plane of the band's axis; collapsed while a Critical band is in the unlit half of its blink
// (hall-polish Requirement 6, criteria 5 and 6).
const BEACON_GLOW_VERTEX_SHADER = /* glsl */ `
${GLOW_MARGIN_GLSL}
attribute vec3 beaconBase;
attribute vec3 beaconColor;
attribute float beaconBlink;
// The dim factors of the light band (x) and the icon (y) of a Rack without a matching item.
attribute vec2 beaconDim;
uniform float blinkOff;
uniform float bandCentre;
uniform vec2 bandHalf;
varying vec2 vLocal;
varying vec2 vHalf;
varying vec2 vMargin;
varying vec3 vColor;
void main() {
  vec3 centre = beaconBase + vec3(0.0, bandCentre, 0.0);
  vec3 toCamera = vec3(cameraPosition.x - centre.x, 0.0, cameraPosition.z - centre.z);
  float len = length(toCamera);
  toCamera = len > 1e-5 ? toCamera / len : vec3(0.0, 0.0, 1.0);
  vec3 right = vec3(toCamera.z, 0.0, -toCamera.x);
  vHalf = bandHalf;
  vMargin = rwGlowMargin(bandHalf, centre);
  vLocal = position.xy * (bandHalf + vMargin);
  vColor = beaconColor * beaconDim.x;
  vec3 world = centre + right * vLocal.x + vec3(0.0, vLocal.y, 0.0);
  gl_Position = beaconBlink * blinkOff > 0.5
    ? vec4(2.0, 2.0, 2.0, 1.0)
    : projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

/** The highest floor surface, the aisle strips, with a margin: the faces that take the floor light. */
const FLOOR_TOP = AISLE_STRIP_HEIGHT + 0.001;

const glslFloat = (n: number) => n.toFixed(4);

/**
 * The shade of `BASE_FACE_SHADES` for the face whose outward normal is `n`. The boxes are
 * axis-aligned and only scaled, so the unit box's normal names the face.
 */
export const BASE_FACE_SHADE_GLSL = /* glsl */ `
float rwBaseFaceShade(vec3 n) {
  if (n.x > 0.5) return ${glslFloat(BASE_FACE_SHADES.px)};
  if (n.x < -0.5) return ${glslFloat(BASE_FACE_SHADES.nx)};
  if (n.y > 0.5) return ${glslFloat(BASE_FACE_SHADES.py)};
  if (n.y < -0.5) return ${glslFloat(BASE_FACE_SHADES.ny)};
  if (n.z > 0.5) return ${glslFloat(BASE_FACE_SHADES.pz)};
  return ${glslFloat(BASE_FACE_SHADES.nz)};
}
`;

// The opaque boxes: the face shade of `BASE_FACE_SHADES` times the instance colour, clamped to 1
// as `onScreenColour` does, and on the floor the pools of light, the contact shadows, and the
// sheen of `lighting.ts`.
const BOX_VERTEX_SHADER = /* glsl */ `
${BASE_FACE_SHADE_GLSL}
varying vec3 vColor;
varying vec3 vWorld;
varying float vUp;
// The +y face colour of the Overhead_View (hall-polish task 42.2), taken while overheadTops is 1.
attribute vec3 topColour;
uniform float overheadTops;
void main() {
  vec3 tint = vec3(1.0);
#ifdef USE_INSTANCING_COLOR
  tint = instanceColor;
#endif
  if (overheadTops > 0.5 && normal.y > 0.5) tint = topColour;
  vColor = vec3(rwBaseFaceShade(normal)) * tint;
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vUp = normal.y;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** The width of the band's outline strokes and pattern features across their length, in metres. */
const BAND_STROKE = 0.0025;

// The Rack_Look band on a top-cap face (hall-polish Requirement 2, criteria 9 and 10): a quad on
// the band's frame whose fragment shader draws the outline and the pattern of the Overview_Map
// cell in the band colour and discards the rest, so the frame tint of the top cap shows between
// the strokes. Every dash, dot, and pattern feature and every gap along the band is
// `featureLength` long, and only whole features are drawn, so none is shorter than 50 mm.
const BAND_VERTEX_SHADER = /* glsl */ `
attribute vec3 bandCenter;
attribute vec3 bandRight;
attribute vec3 bandUp;
attribute vec2 bandSize;
attribute vec3 bandStyle;
attribute vec3 bandColor;
varying vec2 vP;
varying vec2 vHalf;
varying vec3 vStyle;
varying vec3 vColor;
void main() {
  vHalf = bandSize * 0.5;
  vP = position.xy * bandSize;
  vStyle = bandStyle;
  vColor = bandColor;
  vec3 world = bandCenter + bandRight * vP.x + bandUp * vP.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

const BAND_FRAGMENT_SHADER = /* glsl */ `
uniform float stroke;
varying vec2 vP;
varying vec2 vHalf;
varying vec3 vStyle;
varying vec3 vColor;

float rwSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

// The start of the feature cell of \`x\` along a run from \`start\` of length \`len\`, with
// features \`f\` long and gaps \`f\` long; negative where the cell's feature would not fit whole.
float rwCell(float x, float start, float len, float f) {
  float c = floor((x - start) / (2.0 * f));
  float c0 = start + c * 2.0 * f;
  return (c < 0.0 || c0 + f > start + len + 1e-5) ? -1e9 : c0;
}

// The signed distance to a dash \`f\` long from \`c0\` on the line \`y = ly\`, \`thick\` across.
float rwDash(vec2 p, float c0, float f, float ly, float thick) {
  return max(abs(p.y - ly) - 0.5 * thick, abs(p.x - (c0 + 0.5 * f)) - 0.5 * f);
}

void main() {
  int outline = int(vStyle.x + 0.5);
  int pattern = int(vStyle.y + 0.5);
  float f = vStyle.z;
  float s = stroke;
  vec2 h = vHalf;
  vec2 p = vP;
  // The distance inward from the band's edge.
  float e = min(h.x - abs(p.x), h.y - abs(p.y));
  float d = 1e9;
  float depth = s;
  if (outline == 0) {
    d = e - s;
  } else if (outline == 4) {
    depth = 2.0 * s;
    d = e - depth;
  } else if (outline == 1) {
    depth = 3.0 * s;
    d = min(e - s, abs(e - 2.5 * s) - 0.5 * s);
  } else {
    // Dashed and dotted: features along the long edges; dashed also closes the short edges.
    float c0 = rwCell(p.x, -h.x, 2.0 * h.x, f);
    float ly = sign(p.y) * (h.y - 0.5 * s);
    if (outline == 2) {
      d = min(rwDash(p, c0, f, ly, s), h.x - abs(p.x) - s);
    } else {
      depth = 1.5 * s;
      float r = 0.75 * s;
      ly = sign(p.y) * (h.y - r);
      d = rwSegment(p, vec2(c0 + r, ly), vec2(c0 + f - r, ly)) - r;
    }
  }
  // The pattern fills the inside of the outline, with one stroke of space.
  float ih = h.y - depth - s;
  float iw = h.x - depth - s;
  if (pattern != 0 && ih > 0.0) {
    float pd = 1e9;
    if (pattern == 4) {
      pd = max(abs(abs(p.y) - 0.5 * ih) - 0.5 * s, abs(p.x) - iw);
    } else {
      float c0 = rwCell(p.x, -iw, 2.0 * iw, f);
      if (pattern == 1 || pattern == 2) {
        pd = rwSegment(p, vec2(c0, -ih), vec2(c0 + f, ih)) - 0.5 * s;
        if (pattern == 2) pd = min(pd, rwSegment(p, vec2(c0, ih), vec2(c0 + f, -ih)) - 0.5 * s);
      } else {
        float r = min(ih, 1.5 * s);
        pd = rwSegment(p, vec2(c0 + r, 0.0), vec2(c0 + f - r, 0.0)) - r;
      }
    }
    d = min(d, pd);
  }
  float w = max(fwidth(d), 1e-5);
  float alpha = 1.0 - smoothstep(-w, w, d);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;

const BOX_FRAGMENT_SHADER = /* glsl */ `
${LIGHTING_FRAGMENT_GLSL}
varying vec3 vColor;
varying vec3 vWorld;
varying float vUp;
void main() {
  vec3 colour = min(vColor, vec3(1.0));
  if (vUp > 0.5 && vWorld.y < ${FLOOR_TOP.toFixed(4)}) colour *= rwFloorLight(vWorld);
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

function linear(hex: string): Vector3 {
  const [r, g, b] = srgbHexToLinear(hex);
  return new Vector3(r, g, b);
}

interface BeaconBuffers {
  arrays: BeaconArrays;
  /** 2 floats per beacon: the dim factors of the light band and the icon, 1 and 1 undimmed. */
  dims: InstancedBufferAttribute;
  attributes: InstancedBufferAttribute[];
  meshes: Mesh[];
}

export class StaticHallLayer implements RenderLayer {
  readonly object = new Group();
  readonly #options: StaticHallLayerOptions;
  /** The unit box centred on the origin; the shader shades each face by its normal. */
  readonly #boxGeometry = new BoxGeometry(1, 1, 1);
  readonly #boxMaterial = withHallLighting(
    new ShaderMaterial({
      uniforms: { ...LIGHTING.uniforms, overheadTops: { value: 0 } },
      vertexShader: BOX_VERTEX_SHADER,
      fragmentShader: BOX_FRAGMENT_SHADER,
    }),
  );
  readonly #bandGeometry = new PlaneGeometry(1, 1);
  readonly #bandMaterial = withHallLighting(
    new ShaderMaterial({
      uniforms: { stroke: { value: BAND_STROKE } },
      vertexShader: BAND_VERTEX_SHADER,
      fragmentShader: BAND_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      // The band stands 1 mm off the top cap; the offset keeps it in front at any distance.
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  readonly #mastGeometry = new CylinderGeometry(
    BEACON_RADIUS,
    BEACON_RADIUS,
    MAST_HEIGHT,
    24,
    1,
  ).translate(0, MAST_HEIGHT / 2, 0);
  readonly #iconGeometry = new PlaneGeometry(2, 2);
  readonly #blinkOff: IUniform<number> = { value: 0 };
  /** The drawing buffer size, which the Rack_Beacon icons read for their pixel minimum. */
  readonly #viewport: IUniform<Vector2> = { value: new Vector2(1920, 1080) };
  readonly #beaconMaterial: ShaderMaterial;
  readonly #iconMaterial: ShaderMaterial;
  readonly #glowMaterial: ShaderMaterial;
  /** The Rack labels and the Row signs. */
  readonly #text: WeightedTextQuads;
  /** The Rack_Slot numbers, in their own meshes so the Reduced_Detail_Mode can leave them out. */
  readonly #slotText: WeightedTextQuads;
  #boxes: InstancedMesh | null = null;
  /** The power strips and cable managers, apart from `#boxes` for the Reduced_Detail_Mode. */
  #fittings: InstancedMesh | null = null;
  #bands: Mesh | null = null;
  #beacons: BeaconBuffers | null = null;
  #model: StaticHallModel | null = null;
  /** The Rack_Frame tint of each Rack of the current hall, for the beacons' dim factors. */
  #rackTint: (rack: RackId) => string = () => PLAIN_RACK_LOOK.frameTint;
  /** The Dimmed_Items that the beacon dim factors were written with. */
  #dimming: Dimming = NO_DIMMING;

  constructor(options: StaticHallLayerOptions) {
    this.#options = options;
    this.#beaconMaterial = new ShaderMaterial({
      uniforms: {
        ...LIGHTING.uniforms,
        blinkOff: this.#blinkOff,
        mastColor: { value: linear(STATIC_HALL_COLOURS.mast) },
        bandBottom: { value: BAND_BOTTOM_LOCAL },
      },
      vertexShader: BEACON_VERTEX_SHADER,
      fragmentShader: BEACON_FRAGMENT_SHADER,
    });
    withHallLighting(this.#beaconMaterial, { ownFog: true });
    this.#glowMaterial = withHallLighting(
      statusLightFog(
        new ShaderMaterial({
          uniforms: {
            ...glowUniforms(),
            blinkOff: this.#blinkOff,
            bandCentre: { value: (BAND_BOTTOM_LOCAL + MAST_HEIGHT) / 2 },
            bandHalf: {
              value: new Vector2(BEACON_RADIUS, (MAST_HEIGHT - BAND_BOTTOM_LOCAL) / 2),
            },
          },
          vertexShader: BEACON_GLOW_VERTEX_SHADER,
          fragmentShader: GLOW_FRAGMENT_SHADER,
          transparent: true,
          depthWrite: false,
          blending: AdditiveBlending,
          side: DoubleSide,
        }),
      ),
      { ownFog: true },
    );
    this.#iconMaterial = new ShaderMaterial({
      uniforms: {
        blinkOff: this.#blinkOff,
        iconHeight: { value: BEACON_ICON_HEIGHT - BEACON_BASE_HEIGHT },
        iconSize: { value: BEACON_ICON_SIZE },
        iconOffset: { value: ICON_OFFSET },
        iconColor: { value: linear(STATIC_HALL_COLOURS.beaconIcon) },
        iconMinPixels: { value: BEACON_ICON_MIN_PIXELS },
        viewport: this.#viewport,
      },
      vertexShader: ICON_VERTEX_SHADER,
      fragmentShader: ICON_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    this.#text = new WeightedTextQuads(options.glyphs, 4096);
    this.#slotText = new WeightedTextQuads(options.glyphs, 4096);
    this.object.add(this.#text.object, this.#slotText.object);
    options.scene.add(this.object);
  }

  /** Builds the static hall of `geometry`, or clears it for `null`. */
  setHall(geometry: HallGeometry | null, health: HealthSource): void {
    this.#clear();
    // The floor light of every floor material comes from the light field of this geometry.
    setLightField(geometry);
    if (geometry === null) {
      this.#text.setLabels([]);
      this.#slotText.setLabels([]);
      return;
    }
    const { layout } = this.#options.glyphs.medium;
    const rackLookOf = rackLookResolver(this.#options.registry, this.#options.declarations());
    const model = buildStaticHall(
      geometry,
      health,
      (text, height) => layoutText(layout, text, height).width,
      rackLookOf,
    );
    this.#rackTint = (rack) => {
      const kind = geometry.racks.get(rack)?.rackKind;
      return kind === undefined ? PLAIN_RACK_LOOK.frameTint : rackLookOf(kind).frameTint;
    };
    this.#dimming = this.#options.dimming?.() ?? NO_DIMMING;
    this.#model = model;
    // The Rack boxes hold every Rack_Frame part, Blanking_Panel, and Rack_Core (Req 38.3).
    this.#boxes = this.#createBoxes(model.boxes);
    this.#boxes.name = "rack-boxes";
    this.#fittings = this.#createBoxes(model.rearFittings);
    this.#fittings.name = "rack-fittings";
    this.#bands = this.#createBands(model);
    this.object.add(this.#boxes, this.#fittings, this.#bands);
    this.#beacons = this.#createBeacons(model);
    for (const mesh of this.#beacons.meshes) this.object.add(mesh);
    this.#text.setLabels(model.labels);
    this.#slotText.setLabels(model.slotNumbers);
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
      // A new colour takes a new dim factor.
      this.#writeBeaconDim(buffers, i);
      for (const attribute of buffers.attributes) {
        attribute.addUpdateRange(i * attribute.itemSize, attribute.itemSize);
      }
    }
    for (const attribute of buffers.attributes) attribute.needsUpdate = true;
  }

  /** Whether a Critical Rack_Beacon blinks (hall-polish Requirement 21, criterion 3). */
  blinking(): boolean {
    const model = this.#model;
    if (model === null || this.#options.reducedMotion()) return false;
    return model.beacons.some((beacon) => beacon.blinks);
  }

  update(frame: FrameContext): void {
    // A change of the Filter's matching Racks rewrites the beacon dim factors (Req 14.3).
    const dimming = this.#options.dimming?.() ?? NO_DIMMING;
    if (dimming !== this.#dimming) {
      this.#dimming = dimming;
      const buffers = this.#beacons;
      if (buffers !== null) {
        for (let i = 0; i < buffers.arrays.count; i++) this.#writeBeaconDim(buffers, i);
        buffers.dims.clearUpdateRanges();
        buffers.dims.needsUpdate = true;
      }
    }
    this.#blinkOff.value = blinkLit(frame.time, this.#options.reducedMotion()) ? 0 : 1;
    this.setOverheadView(this.#options.overheadView?.() === true);
    // The Reduced_Detail_Mode leaves out the Rack_Slot numbers and the power strips and cable
    // managers (hall-polish Requirement 27, criterion 6; design choice 27).
    const settings = this.#options.renderSettings?.();
    this.#slotText.object.visible = !rowReduced(frame.reducedDetail, settings, "slotNumbers");
    if (this.#fittings !== null) {
      this.#fittings.visible = !rowReduced(frame.reducedDetail, settings, "rearFittings");
    }
  }

  /**
   * Draws the +y face of each Rack_Frame box whose top lies at the Rack height in its block's
   * `rackTop` tone (`true`) or in its frame tint (hall-polish Requirement 28, criterion 11).
   */
  setOverheadView(on: boolean): void {
    (this.#boxMaterial.uniforms.overheadTops as IUniform<number>).value = on ? 1 : 0;
  }

  /** Whether the Rack tops are drawn in their `rackTop` tones (`overheadTops` is 1). */
  get overheadTops(): boolean {
    return (this.#boxMaterial.uniforms.overheadTops as IUniform<number>).value === 1;
  }

  dispose(): void {
    this.#clear();
    this.#options.scene.remove(this.object);
    this.object.remove(this.#text.object, this.#slotText.object);
    this.#text.dispose();
    this.#slotText.dispose();
    this.#boxGeometry.dispose();
    this.#boxMaterial.dispose();
    this.#bandGeometry.dispose();
    this.#bandMaterial.dispose();
    this.#mastGeometry.dispose();
    this.#iconGeometry.dispose();
    this.#beaconMaterial.dispose();
    this.#iconMaterial.dispose();
    this.#glowMaterial.dispose();
  }

  #createBoxes(boxes: readonly BoxInstance[]): InstancedMesh {
    const count = boxes.length;
    // Each mesh has its own copy of the unit box, which carries its per-instance `topColour`.
    const geometry = this.#boxGeometry.clone();
    const mesh = new InstancedMesh(geometry, this.#boxMaterial, Math.max(1, count));
    (mesh.instanceMatrix.array as Float32Array).set(boxMatrices(boxes));
    const colors = new Float32Array(Math.max(1, count) * 3);
    colors.set(linearColours(boxes.map((box) => box.color)));
    mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
    const tops = new Float32Array(Math.max(1, count) * 3);
    tops.set(linearColours(boxes.map((box) => box.topColour ?? box.color)));
    geometry.setAttribute("topColour", new InstancedBufferAttribute(tops, 3));
    mesh.count = count;
    // The boxes spread over the whole Data_Hall, so a bounding sphere would rarely cull anything.
    mesh.frustumCulled = false;
    return mesh;
  }

  /** One instanced quad per Rack_Look band, front and rear of every top cap. */
  #createBands(model: StaticHallModel): Mesh {
    const arrays = bandArrays(model.bands);
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(this.#bandGeometry.index);
    geometry.setAttribute("position", this.#bandGeometry.getAttribute("position"));
    geometry.setAttribute("bandCenter", new InstancedBufferAttribute(arrays.centers, 3));
    geometry.setAttribute("bandRight", new InstancedBufferAttribute(arrays.rights, 3));
    geometry.setAttribute("bandUp", new InstancedBufferAttribute(arrays.ups, 3));
    geometry.setAttribute("bandSize", new InstancedBufferAttribute(arrays.sizes, 2));
    geometry.setAttribute("bandStyle", new InstancedBufferAttribute(arrays.styles, 3));
    geometry.setAttribute("bandColor", new InstancedBufferAttribute(arrays.colors, 3));
    geometry.instanceCount = arrays.count;
    const mesh = new Mesh(geometry, this.#bandMaterial);
    mesh.frustumCulled = false;
    return mesh;
  }

  #createBeacons(model: StaticHallModel): BeaconBuffers {
    const arrays = beaconArrays(model.beacons);
    const bases = new InstancedBufferAttribute(arrays.bases, 3);
    const colors = new InstancedBufferAttribute(arrays.colors, 3);
    const blinks = new InstancedBufferAttribute(arrays.blinks, 1);
    const icons = new InstancedBufferAttribute(arrays.icons, 1);
    const dims = new InstancedBufferAttribute(new Float32Array(Math.max(1, arrays.count) * 2), 2);
    const attributes = [bases, colors, blinks, icons, dims];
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
      geometry.setAttribute("beaconDim", dims);
      geometry.instanceCount = arrays.count;
      return geometry;
    };
    const beacons = new Mesh(instanced(this.#mastGeometry), this.#beaconMaterial);
    const iconMesh = new Mesh(instanced(this.#iconGeometry), this.#iconMaterial);
    const glowMesh = new Mesh(instanced(this.#iconGeometry), this.#glowMaterial);
    for (const mesh of [beacons, iconMesh, glowMesh]) mesh.frustumCulled = false;
    // The icons are drawn after the light bands they stand in front of.
    iconMesh.renderOrder = 1;
    // The render target has the drawing buffer's size (`hall-renderer.ts`).
    iconMesh.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getDrawingBufferSize(this.#viewport.value);
    };
    const buffers: BeaconBuffers = {
      arrays,
      dims,
      attributes,
      meshes: [beacons, iconMesh, glowMesh],
    };
    for (let i = 0; i < arrays.count; i++) this.#writeBeaconDim(buffers, i);
    return buffers;
  }

  /**
   * The dim factors of beacon `i`: those of its light band colour and of the icon colour against
   * the frame of its Rack while a Filter is active and the Rack holds no matching item, else 1.
   */
  #writeBeaconDim(buffers: BeaconBuffers, i: number): void {
    const beacon = this.#model?.beacons[i];
    const array = buffers.dims.array as Float32Array;
    const dimming = this.#dimming;
    if (beacon === undefined || !dimming.active || dimming.matchingRacks.has(beacon.rack)) {
      array[i * 2] = 1;
      array[i * 2 + 1] = 1;
      return;
    }
    const tint = this.#rackTint(beacon.rack);
    array[i * 2] = dimFactorOf(beacon.color, tint);
    array[i * 2 + 1] = dimFactorOf(STATIC_HALL_COLOURS.beaconIcon, tint);
  }

  #clear(): void {
    for (const mesh of [this.#boxes, this.#fittings]) {
      if (mesh === null) continue;
      this.object.remove(mesh);
      mesh.dispose();
      // The mesh's own copy of the unit box, with its `topColour` attribute.
      mesh.geometry.dispose();
    }
    this.#boxes = null;
    this.#fittings = null;
    if (this.#bands !== null) {
      this.object.remove(this.#bands);
      // This also frees the GPU copies of the shared quad attributes; the next bands upload them.
      this.#bands.geometry.dispose();
      this.#bands = null;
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
