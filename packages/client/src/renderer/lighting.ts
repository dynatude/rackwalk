// The light, the shadows, the glow, and the fog of the Hall_View (hall-polish tasks.md, task 13.3;
// design choice 8; Requirement 5, criteria 10 and 11; Requirement 6, criteria 2 to 8).
//
// The lighting is a set of fragment-shader terms on top of Base_Lighting, with no shadow map and
// no second draw of the Racks or the Equipment:
// - The pools of light below each Light_Fixture, the floor sheen, and the contact shadows at the
//   Rack and Cooling_Unit footprints are computed by `rwFloorLight` in every floor material, from
//   the light field: a small two-channel texture, built once per geometry by `lightFieldData`,
//   that holds for each floor cell the distance to the nearest Light_Fixture centre line and the
//   signed distance to the nearest footprint. Distances interpolate linearly between cells, so
//   the terms keep their shape at any cell size. The sheen reads the light field at the point of
//   the Light_Fixture plane that the floor point mirrors toward the camera.
// - The shadow bands along the top and bottom edges of each Equipment face are `rwUnitShadow`,
//   which `withHallLighting(material, { unitShadow: true })` adds to the plate materials.
// - The glow around each lit Status_LED and Rack_Beacon light band is `rwGlow`, drawn by the glow
//   materials of this module (`createGlowMaterial`, `createBeaconGlowMaterial`) as additive quads
//   around the lights. A glow is not drawn in the unlit half of a Critical blink (`glowTerm`).
// - The Relief_Highlight on the bezels and edges of each Face_Design is `rwRelief`, which the face
//   shader (`face-material.ts`) adds from the normal-map layer of `face-paint.ts` and the
//   `RELIEF_FIXTURE_COUNT` Light_Fixture centre lines nearest the camera, chosen each frame by
//   `updateLightingView` (hall-polish task 60.3; design choice 41; Requirement 38, criteria 6 to
//   9). It is strongest where the normal bisects the directions to the camera and to a
//   Light_Fixture, full to 3 m and none from 6 m (`reliefHighlight`, `reliefFade`).
// - The fog of `render-model/shading.ts` (`applyFog`, with `FOG_DENSITY`, `STATUS_LIGHT_FOG_STRENGTH`,
//   and `FOG_COLOUR`) is added to every material of the hall scene by `installHallLighting`, at
//   half strength where `material.userData.rwFogStrength` says so (the Status_LEDs, the light
//   bands, and their glow). The fog distance is reconstructed from the fragment's depth, so no
//   vertex shader changes.
//
// `LIGHTING` is the one uniform block: every hall material shares its uniform objects, so one
// write reaches the floor, decoration, static-hall, and equipment materials. `rwLighting` is 1,
// and the Reduced_Detail_Mode sets it to 0 (task 14.4), which leaves out every term above but the
// fog. The pure functions mirror the GLSL with the same constants, for the unit tests.

import {
  AdditiveBlending,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  FrontSide,
  type IUniform,
  LinearFilter,
  type Material,
  Matrix4,
  type Object3D,
  type PerspectiveCamera,
  RGFormat,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector4,
} from "three";
import { type HallGeometry, LIGHT_FIXTURE_HEIGHT } from "../geometry/place-hall.js";
import type { Rect } from "../geometry/vec.js";
import {
  FOG_COLOUR,
  FOG_DENSITY,
  STATUS_LIGHT_FOG_STRENGTH,
  toLinearRgb,
} from "../render-model/shading.js";

// ---- Constants ----------------------------------------------------------------------------------

/**
 * The pool of light: the floor's linear colour is multiplied by 1 + POOL_GAIN × exp(-(d / r)²) at
 * the distance d from the nearest Light_Fixture centre line, with r = POOL_RADIUS. The largest
 * slope is POOL_GAIN × √(2/e) / r ≈ 1.37 per metre of the unlit floor, under 1 percent per
 * centimetre of the lit floor (Requirement 6, criterion 2: at most 2).
 */
export const POOL_GAIN = 1.2;
export const POOL_RADIUS = 0.75;
/** The contact shadow: the floor at a footprint edge keeps this share of its luminance (≤ 0.7). */
export const CONTACT_SHADOW_EDGE = 0.65;
/** The contact shadow rises linearly to the full floor luminance at this distance (Req 6.3). */
export const CONTACT_SHADOW_WIDTH = 0.3;
/** The sheen: the gain on the mirror line of a Light_Fixture (Requirement 6, criterion 7: ≥ 0.1). */
export const SHEEN_GAIN = 0.2;
/** The sheen keeps its full gain within this distance of the mirrored centre line. */
export const SHEEN_CORE = 0.1;
/** And falls to 0 over this further distance. */
export const SHEEN_SOFT = 0.3;
/** The shadow band between units: its width at each top and bottom face edge (≥ 3 mm, Req 6.4). */
export const UNIT_SHADOW_WIDTH = 0.004;
/** The share of the face's luminance kept in the band (≤ 0.8, Req 6.4). */
export const UNIT_SHADOW_DARKNESS = 0.75;
/** The band fades back to the full face over this further distance. */
export const UNIT_SHADOW_SOFT = 0.004;
/** The added light of the glow at the light's edge, as a share of the light's own colour. */
export const GLOW_GAIN = 0.6;
/** The glow reaches 1.5 times the light's size: half the light's half-size beyond each edge. */
export const GLOW_SIZE_FACTOR = 1.5;
/** And at least this many pixels beyond the light's edge (Requirement 6, criterion 5: ≥ 2). */
export const GLOW_MIN_PIXELS = 2.5;

/**
 * The Relief_Highlight (hall-polish task 60.3; design choice 41; Requirement 38, criteria 6 to 9):
 * the added linear light at full strength, on an edge of full strength whose normal bisects the
 * directions to the camera and to a Light_Fixture. 0.05 keeps every Status_LED at 3:1 or more
 * even against its bezel window with the whole highlight added (`lighting.relief.test.ts`): the dimmest
 * Health_State colour, Critical `#ff5c5c` at relative luminance 0.297, against the bezel `#0e1012`
 * at 0.005 plus 0.05 gives (0.347) / (0.105) = 3.3.
 */
export const RELIEF_GAIN = 0.05;
/** The exponent of the bisector term: how narrowly the highlight follows the bisecting normal. */
export const RELIEF_SHININESS = 24;
/** The highlight is full up to this distance from the camera, in metres (decisions item 104). */
export const RELIEF_FULL_DISTANCE = 3;
/** And fades linearly to none at this distance. */
export const RELIEF_FADE_DISTANCE = 6;
/** The Light_Fixtures nearest the camera that light the Relief_Highlight, chosen each frame. */
export const RELIEF_FIXTURE_COUNT = 8;

/** The distance from a Light_Fixture centre line that the light field holds, in metres. */
export const LIGHT_FIELD_POOL_RANGE = 3;
/** The signed distance from a footprint that the light field holds, either way, in metres. */
export const LIGHT_FIELD_FOOTPRINT_RANGE = 0.5;
/** The light field cell, in metres; larger for a floor wider than `LIGHT_FIELD_MAX_CELLS` cells. */
export const LIGHT_FIELD_CELL = 0.1;
export const LIGHT_FIELD_MAX_CELLS = 1536;

// ---- Pure terms ---------------------------------------------------------------------------------

/** The pool of light at distance `d` metres from the nearest Light_Fixture centre line. */
export function poolLight(d: number): number {
  return 1 + POOL_GAIN * Math.exp(-((d / POOL_RADIUS) ** 2));
}

/** The contact shadow at signed distance `sd` metres from the nearest footprint (negative inside). */
export function contactShadow(sd: number): number {
  const t = Math.min(1, Math.max(0, sd / CONTACT_SHADOW_WIDTH));
  return CONTACT_SHADOW_EDGE + (1 - CONTACT_SHADOW_EDGE) * t;
}

/** The sheen factor at distance `dq` metres of the mirrored point from a Light_Fixture centre line. */
export function sheenLight(dq: number): number {
  const t = Math.min(1, Math.max(0, (dq - SHEEN_CORE) / SHEEN_SOFT));
  return 1 + SHEEN_GAIN * (1 - t * t * (3 - 2 * t));
}

/** The shadow between units at `edge` metres from the nearer top or bottom edge of a face. */
export function unitShadow(edge: number): number {
  const t = Math.min(1, Math.max(0, (edge - UNIT_SHADOW_WIDTH) / UNIT_SHADOW_SOFT));
  return UNIT_SHADOW_DARKNESS + (1 - UNIT_SHADOW_DARKNESS) * t;
}

/**
 * The added light of a glow, as a share of the light's colour, at `t` from 0 at the light's edge
 * to 1 at the glow's edge, where it is 0. A light that is not `lit`, such as a Critical light in
 * the unlit half of its blink, has no glow (Requirement 6, criterion 6).
 */
export function glowTerm(t: number, lit: boolean): number {
  if (!lit || !(t >= 0) || t >= 1) return 0;
  return GLOW_GAIN * (1 - t) ** 2;
}

/** The glow's reach beyond each edge of a light of half-size `half`, at `pixel` metres per pixel. */
export function glowMargin(half: number, pixel: number): number {
  return Math.max((GLOW_SIZE_FACTOR - 1) * half, GLOW_MIN_PIXELS * pixel);
}

/** The Relief_Highlight's strength at `distance` metres from the camera: 1 to 3 m, 0 from 6 m. */
export function reliefFade(distance: number): number {
  const t = (distance - RELIEF_FULL_DISTANCE) / (RELIEF_FADE_DISTANCE - RELIEF_FULL_DISTANCE);
  return 1 - Math.min(1, Math.max(0, t));
}

type Vec3Like = { readonly x: number; readonly y: number; readonly z: number };

function unit(v: Vec3Like): Vec3Like {
  const len = Math.hypot(v.x, v.y, v.z);
  return len > 0 ? { x: v.x / len, y: v.y / len, z: v.z / len } : { x: 0, y: 0, z: 0 };
}

/**
 * The added linear light of the Relief_Highlight at one point of a face (`rwRelief`): `normal` is
 * the normal map's normal there, `toCamera` and `toLight` the directions from the point to the
 * camera and to a Light_Fixture (any length), `edge` the normal layer's edge strength from 0 to 1,
 * `distance` the metres to the camera, and `lighting` the `rwLighting` strength (0 under
 * Base_Lighting and in the Reduced_Detail_Mode). Strongest where `normal` bisects the two
 * directions (Requirement 38, criterion 7).
 */
export function reliefHighlight(
  normal: Vec3Like,
  toCamera: Vec3Like,
  toLight: Vec3Like,
  edge: number,
  distance: number,
  lighting = 1,
): number {
  const v = unit(toCamera);
  const l = unit(toLight);
  const h = unit({ x: v.x + l.x, y: v.y + l.y, z: v.z + l.z });
  const n = unit(normal);
  const facing = Math.max(0, n.x * h.x + n.y * h.y + n.z * h.z);
  const e = Math.min(1, Math.max(0, edge));
  return RELIEF_GAIN * e * facing ** RELIEF_SHININESS * reliefFade(distance) * lighting;
}

/** A Light_Fixture centre line on the floor plan: its ends (x, z), at `LIGHT_FIXTURE_HEIGHT`. */
export interface FixtureLine {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
}

/** The floor-plan distance from (x, z) to `line`. */
function lineDistance(line: FixtureLine, x: number, z: number): number {
  const dx = line.bx - line.ax;
  const dz = line.bz - line.az;
  const len2 = dx * dx + dz * dz;
  const s =
    len2 > 0 ? Math.min(1, Math.max(0, ((x - line.ax) * dx + (z - line.az) * dz) / len2)) : 0;
  return Math.hypot(x - line.ax - s * dx, z - line.az - s * dz);
}

/** The at most `count` lines of `lines` nearest to (x, z), nearest first. Pure. */
export function nearestFixtureLines(
  lines: readonly FixtureLine[],
  x: number,
  z: number,
  count: number = RELIEF_FIXTURE_COUNT,
): FixtureLine[] {
  return lines
    .map((line) => ({ line, d: lineDistance(line, x, z) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, Math.max(0, count))
    .map(({ line }) => line);
}

// ---- The light field ----------------------------------------------------------------------------

export interface LightFieldData {
  /** Two bytes per cell, rows along z: the encoded fixture distance, then the footprint distance. */
  data: Uint8Array;
  width: number;
  height: number;
  /** The floor corner of cell (0, 0) and the cell size, in metres. */
  minX: number;
  minZ: number;
  cell: number;
}

/** The byte of a value from `lo` to `hi`. */
function encode(value: number, lo: number, hi: number): number {
  return Math.round(((Math.min(hi, Math.max(lo, value)) - lo) / (hi - lo)) * 255);
}

/**
 * The light field of `geometry` (see the file header): for each floor cell, the distance from its
 * centre to the nearest Light_Fixture centre line, as a byte over 0 to `LIGHT_FIELD_POOL_RANGE`,
 * and the signed distance to the nearest Rack or Cooling_Unit footprint, as a byte over
 * -`LIGHT_FIELD_FOOTPRINT_RANGE` to +`LIGHT_FIELD_FOOTPRINT_RANGE`. Pure.
 */
export function lightFieldData(geometry: HallGeometry): LightFieldData {
  const floor = geometry.decoration.floor.rect;
  const spanX = Math.max(floor.maxX - floor.minX, 0);
  const spanZ = Math.max(floor.maxZ - floor.minZ, 0);
  const cell = Math.max(
    LIGHT_FIELD_CELL,
    spanX / LIGHT_FIELD_MAX_CELLS,
    spanZ / LIGHT_FIELD_MAX_CELLS,
  );
  const width = Math.max(1, Math.ceil(spanX / cell));
  const height = Math.max(1, Math.ceil(spanZ / cell));
  const data = new Uint8Array(width * height * 2).fill(255);
  const { minX, minZ } = floor;
  const range = (lo: number, hi: number, origin: number, count: number): [number, number] => [
    Math.max(0, Math.floor((lo - origin) / cell)),
    Math.min(count - 1, Math.ceil((hi - origin) / cell)),
  ];

  const P = LIGHT_FIELD_POOL_RANGE;
  for (const fixture of geometry.decoration.lightFixtures) {
    const ax = fixture.from.x;
    const az = fixture.from.z;
    const dx = fixture.to.x - ax;
    const dz = fixture.to.z - az;
    const len2 = dx * dx + dz * dz;
    const [i0, i1] = range(Math.min(ax, ax + dx) - P, Math.max(ax, ax + dx) + P, minX, width);
    const [j0, j1] = range(Math.min(az, az + dz) - P, Math.max(az, az + dz) + P, minZ, height);
    for (let j = j0; j <= j1; j += 1) {
      const z = minZ + (j + 0.5) * cell;
      for (let i = i0; i <= i1; i += 1) {
        const x = minX + (i + 0.5) * cell;
        const s = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
        const byte = encode(Math.hypot(x - ax - s * dx, z - az - s * dz), 0, P);
        const k = (j * width + i) * 2;
        if (byte < (data[k] ?? 255)) data[k] = byte;
      }
    }
  }

  const F = LIGHT_FIELD_FOOTPRINT_RANGE;
  const footprints: Rect[] = [
    ...[...geometry.racks.values()].map((rack) => rack.footprint),
    ...geometry.decoration.coolingUnits.map(({ box }) => ({
      minX: box.min.x,
      minZ: box.min.z,
      maxX: box.max.x,
      maxZ: box.max.z,
    })),
  ];
  for (const r of footprints) {
    const cx = (r.minX + r.maxX) / 2;
    const cz = (r.minZ + r.maxZ) / 2;
    const hx = (r.maxX - r.minX) / 2;
    const hz = (r.maxZ - r.minZ) / 2;
    const [i0, i1] = range(r.minX - F, r.maxX + F, minX, width);
    const [j0, j1] = range(r.minZ - F, r.maxZ + F, minZ, height);
    for (let j = j0; j <= j1; j += 1) {
      const qz = Math.abs(minZ + (j + 0.5) * cell - cz) - hz;
      for (let i = i0; i <= i1; i += 1) {
        const qx = Math.abs(minX + (i + 0.5) * cell - cx) - hx;
        const sd = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0);
        const byte = encode(sd, -F, F);
        const k = (j * width + i) * 2 + 1;
        if (byte < (data[k] ?? 255)) data[k] = byte;
      }
    }
  }
  return { data, width, height, minX, minZ, cell };
}

// ---- The LIGHTING uniform block -----------------------------------------------------------------

function linearColour(hex: string): Color {
  const { r, g, b } = toLinearRgb(hex);
  return new Color(r, g, b);
}

function emptyField(): DataTexture {
  return fieldTexture({ data: new Uint8Array([255, 255]), width: 1, height: 1 });
}

function fieldTexture(field: Pick<LightFieldData, "data" | "width" | "height">): DataTexture {
  const texture = new DataTexture(
    field.data,
    field.width,
    field.height,
    RGFormat,
    UnsignedByteType,
  );
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** The shared uniforms of every hall material (see the file header). */
export interface LightingUniforms {
  /** 1 with the lighting terms, 0 without them (the Reduced_Detail_Mode, task 14.4). */
  rwLighting: IUniform<number>;
  /**
   * 1 while the Light_Fixtures light the floor (the pools of light and the sheen), 0 while they are
   * drawn as unlit strips (the Reduced_Detail_Mode, task 14.4).
   */
  rwFixtureLight: IUniform<number>;
  rwFogColour: IUniform<Color>;
  rwFogDensity: IUniform<number>;
  rwInverseProjection: IUniform<Matrix4>;
  /** The render target size in pixels. */
  rwViewport: IUniform<Vector2>;
  /** Metres per pixel at 1 m from the camera: 2 tan(fov / 2) / the target height. */
  rwPixelScale: IUniform<number>;
  rwLightField: IUniform<DataTexture>;
  /** The light field's corner (minX, minZ) and the inverse of its size in metres. */
  rwLightFieldRect: IUniform<Vector4>;
  /** 1 while a light field of an open Data_Hall is set. */
  rwHasLightField: IUniform<number>;
  /**
   * The Light_Fixture centre lines nearest the camera (ax, az, bx, bz), which light the
   * Relief_Highlight; the first `rwReliefFixtureCount` are set.
   */
  rwReliefFixtures: IUniform<Vector4[]>;
  rwReliefFixtureCount: IUniform<number>;
  /**
   * 1 with the Relief_Highlight, 0 without it (the `reliefHighlight` row of hall-polish
   * Requirement 46's table, in the Reduced_Detail_Mode).
   */
  rwReliefStrength: IUniform<number>;
}

/** The `LIGHTING` uniform block, one for the client. */
export const LIGHTING: { readonly uniforms: LightingUniforms } = {
  uniforms: {
    rwLighting: { value: 1 },
    rwFixtureLight: { value: 1 },
    rwFogColour: { value: linearColour(FOG_COLOUR) },
    rwFogDensity: { value: FOG_DENSITY },
    rwInverseProjection: { value: new Matrix4() },
    rwViewport: { value: new Vector2(1, 1) },
    rwPixelScale: { value: 0.001 },
    rwLightField: { value: emptyField() },
    rwLightFieldRect: { value: new Vector4(0, 0, 1, 1) },
    rwHasLightField: { value: 0 },
    rwReliefFixtures: {
      value: Array.from({ length: RELIEF_FIXTURE_COUNT }, () => new Vector4()),
    },
    rwReliefFixtureCount: { value: 0 },
    rwReliefStrength: { value: 1 },
  },
};

/** The Light_Fixture centre lines of the open Data_Hall, for the Relief_Highlight. */
let fixtureLines: readonly FixtureLine[] = [];

/** Writes the lines nearest (x, z) into `rwReliefFixtures`. */
function updateReliefFixtures(x: number, z: number): void {
  const u = LIGHTING.uniforms;
  const nearest = nearestFixtureLines(fixtureLines, x, z);
  nearest.forEach((line, i) => {
    u.rwReliefFixtures.value[i]?.set(line.ax, line.az, line.bx, line.bz);
  });
  u.rwReliefFixtureCount.value = nearest.length;
}

/** Sets the light field of the open Data_Hall's geometry, or clears it for `null`. */
export function setLightField(geometry: HallGeometry | null): void {
  const u = LIGHTING.uniforms;
  u.rwLightField.value.dispose();
  if (geometry === null) {
    u.rwLightField.value = emptyField();
    u.rwHasLightField.value = 0;
    fixtureLines = [];
    u.rwReliefFixtureCount.value = 0;
    return;
  }
  fixtureLines = geometry.decoration.lightFixtures.map(({ from, to }) => ({
    ax: from.x,
    az: from.z,
    bx: to.x,
    bz: to.z,
  }));
  const field = lightFieldData(geometry);
  u.rwLightField.value = fieldTexture(field);
  u.rwLightFieldRect.value.set(
    field.minX,
    field.minZ,
    1 / (field.width * field.cell),
    1 / (field.height * field.cell),
  );
  u.rwHasLightField.value = 1;
}

/** Sets the lighting terms on (1) or off (0); the fog stays. */
export function setLightingStrength(strength: number): void {
  LIGHTING.uniforms.rwLighting.value = strength;
}

/** Draws the Relief_Highlight (`true`) or leaves it out (`false`; hall-polish Req 46.3). */
export function setReliefHighlight(on: boolean): void {
  LIGHTING.uniforms.rwReliefStrength.value = on ? 1 : 0;
}

/** Lets the Light_Fixtures light the floor (`true`) or draws them as unlit strips (`false`). */
export function setFixtureLight(lit: boolean): void {
  LIGHTING.uniforms.rwFixtureLight.value = lit ? 1 : 0;
}

/** Takes the frame's camera and render target size; called once per frame before drawing. */
export function updateLightingView(camera: PerspectiveCamera, width: number, height: number): void {
  const u = LIGHTING.uniforms;
  u.rwInverseProjection.value.copy(camera.projectionMatrixInverse);
  u.rwViewport.value.set(width, height);
  u.rwPixelScale.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, height);
  updateReliefFixtures(camera.position.x, camera.position.z);
}

// ---- GLSL ---------------------------------------------------------------------------------------

/** A number as a GLSL float literal. */
function f(n: number): string {
  const s = String(n);
  return /[.e]/.test(s) ? s : `${s}.0`;
}

/**
 * The uniforms and functions of the lighting, for fragment shaders. Guarded, so a shader that
 * includes it itself can also be given it by `withHallLighting`.
 */
export const LIGHTING_FRAGMENT_GLSL = /* glsl */ `
#ifndef RW_LIGHTING
#define RW_LIGHTING
uniform float rwLighting;
uniform float rwFixtureLight;
uniform vec3 rwFogColour;
uniform float rwFogDensity;
uniform float rwFogStrength;
uniform mat4 rwInverseProjection;
uniform vec2 rwViewport;
uniform sampler2D rwLightField;
uniform vec4 rwLightFieldRect;
uniform float rwHasLightField;
uniform vec4 rwReliefFixtures[${RELIEF_FIXTURE_COUNT}];
uniform float rwReliefFixtureCount;
uniform float rwReliefStrength;

float rwViewDistance() {
  vec4 ndc = vec4(gl_FragCoord.xy / rwViewport * 2.0 - 1.0, gl_FragCoord.z * 2.0 - 1.0, 1.0);
  vec4 view = rwInverseProjection * ndc;
  return length(view.xyz / view.w);
}

// The share of a colour that the fog keeps, at strength 1 (the usual fog) or 0.5 (status lights).
float rwFogKeep(float strength) {
  float keep = exp(-rwFogDensity * rwViewDistance());
  return 1.0 - strength * (1.0 - keep);
}

vec3 rwFog(vec3 linearColour, float strength) {
  return mix(rwFogColour, linearColour, rwFogKeep(strength));
}

// The distance to the nearest Light_Fixture centre line and the signed distance to the nearest
// footprint at a floor point; far from both outside the light field.
vec2 rwFieldAt(vec2 xz) {
  vec2 uv = (xz - rwLightFieldRect.xy) * rwLightFieldRect.zw;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
    return vec2(${f(LIGHT_FIELD_POOL_RANGE)}, ${f(LIGHT_FIELD_FOOTPRINT_RANGE)});
  }
  vec2 t = texture2D(rwLightField, uv).rg;
  return vec2(
    t.r * ${f(LIGHT_FIELD_POOL_RANGE)},
    t.g * ${f(2 * LIGHT_FIELD_FOOTPRINT_RANGE)} - ${f(LIGHT_FIELD_FOOTPRINT_RANGE)}
  );
}

// The pool of light, the contact shadow, and the sheen on the floor at \`world\`, as one factor on
// the floor's linear colour.
float rwFloorLight(vec3 world) {
  if (rwHasLightField < 0.5 || rwLighting <= 0.0) return 1.0;
  vec2 field = rwFieldAt(world.xz);
  float d = field.x / ${f(POOL_RADIUS)};
  float contact = mix(${f(CONTACT_SHADOW_EDGE)}, 1.0, clamp(field.y / ${f(CONTACT_SHADOW_WIDTH)}, 0.0, 1.0));
  // Unlit Light_Fixtures cast no pool of light and no sheen; the contact shadow stays.
  if (rwFixtureLight < 0.5) return mix(1.0, contact, rwLighting);
  float pool = 1.0 + ${f(POOL_GAIN)} * exp(-d * d);
  float above = max(cameraPosition.y - world.y, 0.05);
  vec2 mirrored = world.xz + (world.xz - cameraPosition.xz) * ((${f(LIGHT_FIXTURE_HEIGHT)} - world.y) / above);
  float t = clamp((rwFieldAt(mirrored).x - ${f(SHEEN_CORE)}) / ${f(SHEEN_SOFT)}, 0.0, 1.0);
  float sheen = 1.0 + ${f(SHEEN_GAIN)} * (1.0 - t * t * (3.0 - 2.0 * t));
  return mix(1.0, pool * contact * sheen, rwLighting);
}

// The shadow between units at \`v\` (0 at the bottom edge, 1 at the top) of a face \`faceHeight\` tall.
float rwUnitShadow(float v, float faceHeight) {
  float edge = min(v, 1.0 - v) * faceHeight;
  float t = clamp((edge - ${f(UNIT_SHADOW_WIDTH)}) / ${f(UNIT_SHADOW_SOFT)}, 0.0, 1.0);
  return mix(1.0, mix(${f(UNIT_SHADOW_DARKNESS)}, 1.0, t), rwLighting);
}

// The glow's added light at t, from 0 at the light's edge to 1 at the glow's edge (\`glowTerm\`).
float rwGlow(float t) {
  if (t < 0.0 || t >= 1.0) return 0.0;
  return ${f(GLOW_GAIN)} * (1.0 - t) * (1.0 - t) * rwLighting;
}

// The Relief_Highlight (\`reliefHighlight\`): the added linear light at \`world\` on an edge of
// strength \`edge\` whose normal-map normal is \`normal\` (world space, unit), the strongest over the
// Light_Fixtures nearest the camera, each lighting from the nearest point of its centre line.
float rwRelief(vec3 world, vec3 normal, float edge) {
  if (rwLighting <= 0.0 || rwReliefStrength <= 0.0 || edge <= 0.0) return 0.0;
  float d = distance(cameraPosition, world);
  float fade = 1.0 - clamp((d - ${f(RELIEF_FULL_DISTANCE)}) / ${f(RELIEF_FADE_DISTANCE - RELIEF_FULL_DISTANCE)}, 0.0, 1.0);
  if (fade <= 0.0) return 0.0;
  vec3 v = normalize(cameraPosition - world);
  float best = 0.0;
  for (int i = 0; i < ${RELIEF_FIXTURE_COUNT}; i++) {
    if (float(i) >= rwReliefFixtureCount) break;
    vec4 line = rwReliefFixtures[i];
    vec2 a = line.xy;
    vec2 ab = line.zw - a;
    float len2 = dot(ab, ab);
    float s = len2 > 0.0 ? clamp(dot(world.xz - a, ab) / len2, 0.0, 1.0) : 0.0;
    vec2 p = a + s * ab;
    vec3 l = normalize(vec3(p.x, ${f(LIGHT_FIXTURE_HEIGHT)}, p.y) - world);
    vec3 hv = v + l;
    if (dot(hv, hv) < 1e-8) continue;
    vec3 h = normalize(hv);
    best = max(best, pow(max(dot(normal, h), 0.0), ${f(RELIEF_SHININESS)}));
  }
  return ${f(RELIEF_GAIN)} * clamp(edge, 0.0, 1.0) * best * fade * rwLighting * rwReliefStrength;
}
#endif
`;

// ---- Installing the lighting on materials -------------------------------------------------------

export interface HallLightingOptions {
  /** The fog strength: 1, or `STATUS_LIGHT_FOG_STRENGTH` for status lights and their glow. */
  fogStrength?: number;
  /** Whether the material draws Equipment faces, which take the shadow between units. */
  unitShadow?: boolean;
  /** Whether the material's own shader applies the fog, so only the uniforms are added. */
  ownFog?: boolean;
}

const installed = new WeakSet<Material>();

const COLOURSPACE_INCLUDE = "#include <colorspace_fragment>";
const MAIN = "void main() {";

/**
 * Adds the `LIGHTING` block and the fog, and for an Equipment face material the shadow between
 * units, to `material`'s shaders when three.js compiles them. Idempotent: a material is set up
 * once, by the first call. The fragment shader must end in `#include <colorspace_fragment>`, as
 * every hall material and three.js's own materials do.
 */
export function withHallLighting<M extends Material>(
  material: M,
  options: HallLightingOptions = {},
): M {
  if (installed.has(material)) return material;
  installed.add(material);
  const fogStrength =
    options.fogStrength ?? (material.userData.rwFogStrength as number | undefined) ?? 1;
  const unitShadow = options.unitShadow ?? false;
  const ownFog = options.ownFog ?? material.userData.rwOwnFog === true;
  const previous = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    Object.assign(shader.uniforms, LIGHTING.uniforms, { rwFogStrength: { value: fogStrength } });
    let fragment = `${LIGHTING_FRAGMENT_GLSL}\n${shader.fragmentShader}`;
    const terms: string[] = [];
    if (unitShadow) {
      shader.vertexShader = shader.vertexShader.replace(
        MAIN,
        `varying vec2 rwFaceUv;\nvarying float rwFaceHeight;\n${MAIN}\n  rwFaceUv = uv;\n#ifdef USE_INSTANCING\n  rwFaceHeight = length(instanceMatrix[1].xyz);\n#else\n  rwFaceHeight = length(modelMatrix[1].xyz);\n#endif\n`,
      );
      fragment = `varying vec2 rwFaceUv;\nvarying float rwFaceHeight;\n${fragment}`;
      terms.push("gl_FragColor.rgb *= rwUnitShadow(rwFaceUv.y, rwFaceHeight);");
    }
    if (!ownFog) terms.push("gl_FragColor.rgb = rwFog(gl_FragColor.rgb, rwFogStrength);");
    shader.fragmentShader = fragment.replace(
      COLOURSPACE_INCLUDE,
      `${terms.join("\n")}\n${COLOURSPACE_INCLUDE}`,
    );
  };
  // The added code depends on the options, not on the strength, which is a uniform.
  const key = `rw-lighting:${unitShadow ? 1 : 0}:${ownFog ? 1 : 0}`;
  const previousKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${previousKey()}|${key}`;
  material.needsUpdate = true;
  return material;
}

/**
 * Installs the lighting on every material under `root` that has none yet, with the fog strength of
 * its `userData.rwFogStrength` (default 1). The Hall_Renderer calls it before each frame, so every
 * material of the hall scene takes the fog (Requirement 5, criterion 10).
 */
export function installHallLighting(root: Object3D): void {
  root.traverse((object) => {
    const material = (object as Object3D & { material?: Material | Material[] }).material;
    if (material === undefined) return;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!installed.has(m)) withHallLighting(m);
    }
  });
}

/** Marks a material as a status light or its glow, which fogs at half strength (Req 5.11). */
export function statusLightFog<M extends Material>(material: M): M {
  material.userData.rwFogStrength = STATUS_LIGHT_FOG_STRENGTH;
  return material;
}

// ---- The glow -----------------------------------------------------------------------------------

/**
 * The fragment shader of every glow: the additive light around a light of half-size `vHalf`,
 * reaching `vMargin` beyond each edge, falling to 0 at the glow's edge, and nothing on the light
 * itself. The glow fogs at half strength by scaling the added light.
 */
export const GLOW_FRAGMENT_SHADER = /* glsl */ `
${LIGHTING_FRAGMENT_GLSL}
varying vec2 vLocal;
varying vec2 vHalf;
varying vec2 vMargin;
varying vec3 vColor;
void main() {
  vec2 q = max(abs(vLocal) - vHalf, 0.0);
  if (q.x <= 0.0 && q.y <= 0.0) discard;
  float glow = rwGlow(max(q.x / vMargin.x, q.y / vMargin.y));
  if (glow <= 0.0) discard;
  gl_FragColor = vec4(vColor * glow * rwFogKeep(rwFogStrength), 1.0);
#include <colorspace_fragment>
}
`;

/** The GLSL of the glow's reach beyond each edge (`glowMargin`), for vertex shaders. */
export const GLOW_MARGIN_GLSL = /* glsl */ `
uniform float rwPixelScale;
vec2 rwGlowMargin(vec2 halfSize, vec3 centre) {
  float pixel = rwPixelScale * distance(cameraPosition, centre);
  return max(${f(GLOW_SIZE_FACTOR - 1)} * halfSize, vec2(${f(GLOW_MIN_PIXELS)} * pixel));
}
`;

const QUAD_GLOW_VERTEX_SHADER = /* glsl */ `
${GLOW_MARGIN_GLSL}
varying vec2 vLocal;
varying vec2 vHalf;
varying vec2 vMargin;
varying vec3 vColor;
void main() {
  mat4 m = modelMatrix * instanceMatrix;
  vec3 centre = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 ax = (m * vec4(1.0, 0.0, 0.0, 0.0)).xyz;
  vec3 ay = (m * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  vHalf = 0.5 * vec2(length(ax), length(ay));
  vMargin = rwGlowMargin(vHalf, centre);
  vLocal = position.xy * 2.0 * (vHalf + vMargin);
#ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
#else
  vColor = vec3(1.0);
#endif
  vec3 world = centre + normalize(ax) * vLocal.x + normalize(ay) * vLocal.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

/** The uniforms of a glow material: the `LIGHTING` block at the status-light fog strength. */
export function glowUniforms(): Record<string, IUniform> {
  return { ...LIGHTING.uniforms, rwFogStrength: { value: STATUS_LIGHT_FOG_STRENGTH } };
}

/**
 * The glow of instanced light quads (the Status_LEDs): drawn with the lights' own instance
 * matrices and colours, on a unit quad grown to the glow's size.
 */
export function createGlowMaterial(): ShaderMaterial {
  const material = new ShaderMaterial({
    name: "glow",
    uniforms: glowUniforms(),
    vertexShader: QUAD_GLOW_VERTEX_SHADER,
    fragmentShader: GLOW_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: FrontSide,
  });
  return withHallLighting(statusLightFog(material), { ownFog: true });
}
