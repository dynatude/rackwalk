// The face shader of the Equipment plates (hall-polish design.md, "The Face_Design is painted once
// and shared (design choice 36)"; Requirement 29, criteria 1 to 3, 7, 14; Requirement 32,
// criterion 6; Requirement 35, criteria 12 and 13; tasks.md, task 60.2). Impure: it creates a
// three.js material.
//
// Every plate of every face style draws from the one shared `DataArrayTexture` of
// `face-paint.ts`: the plate instance's `faceLayer` attribute picks the colour layer of its
// Face_Design, so the number of textures and of draw calls depends on the registered appearances
// and variants only (Requirement 29, criterion 14). The Equipment layer builds one material, and
// one instanced mesh, per face style.
//
// - The texture's position: the plate is the face less `PLATE_SIDE_INSET` at each side and
//   `PLATE_VERTICAL_GAP` in height (`furniturePositions`), and a layer spans the whole 0.480 m
//   face, so the shader maps the plate's metres to the face's texture coordinates.
// - Colour: the layer's RGB is sRGB in bytes and is decoded here, because the texture has no colour
//   space. Its alpha is the tint weight: where it is 1 (the Name_Zone, and the whole plain unit
//   face) the plate instance's colour replaces `HALL_COLOURS.unitFace` by the painted colour's
//   ratio to it, so the alternating unit shades and the Color_By face colours apply there; where
//   it is 0 the painted colour stands, so the Pattern_Zone keeps the tone that carries its kind
//   and the Control_Zone stays darker than the Name_Zone and the Pattern_Zone (Requirement 29,
//   criterion 7; Requirement 32, criterion 4).
// - The Reduced_Detail_Mode: while the shared switch `FACE_DETAIL_UNIFORMS.rwPatternTone` is on
//   (the `patternZoneTone` row of Requirement 46's table), the Pattern_Zone of a layer with fine
//   detail (the server and Switch designs) is drawn as the layer's average tone
//   (`FacePaint.reducedTones`; Requirement 3, criterion 11; Requirement 32, criterion 6;
//   Requirement 46, criterion 3). The Sealed_Unit prints have no fine detail and stay.
// - The Type_Accent: the per-instance rectangle and colour of `PlateInstance.accent`, drawn from its
//   coverage of each pixel (`rwCoverSpan` with the pixel footprint), with no smallest size in
//   pixels, so it fades into its average colour with distance (Requirement 35, criterion 12). It
//   takes its palette colour whatever the plate's colour, and the per-instance dim factor of the
//   plate, which `withInstanceDim` applies to the whole fragment (criterion 13).
// - The Relief_Highlight (task 60.3; Requirement 38, criteria 6 to 9): the normal layer that
//   follows each colour layer gives the face-space normal and the edge strength, turned into world
//   space by the plate instance's axes, and `rwRelief` of the shared `LIGHTING` block adds the
//   light from the Light_Fixtures nearest the camera. It is one more texture read in the same
//   draw, and `rwLighting` at 0 (Base_Lighting) or `rwReliefStrength` at 0 (the `reliefHighlight`
//   row of Requirement 46's table, in the Reduced_Detail_Mode) leaves it out.
// - The backlight (task 60.5; Requirement 31, criteria 11 to 13): the per-instance Text_Window
//   rectangles of `PlateInstance.windows` and the backlight colour with its lit flag of
//   `PlateInstance.backlight`, so lighting the at most three lit units writes four floats per
//   plate and no texture. Kept in the Reduced_Detail_Mode (criterion 16).
//
// The shader keeps the shape of the other plate shaders (`void main() {` and
// `#include <colorspace_fragment>`), so `withInstanceDim` and `withHallLighting` extend it as they
// do every plate material.
import { FrontSide, ShaderMaterial } from "three";
import { PLATE_SIDE_INSET, PLATE_VERTICAL_GAP } from "../geometry/face-layout.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import type { PlateInstance } from "../render-model/equipment-instances.js";
import { type FacePaint, PATTERN_ZONE_U } from "./face-paint.js";
import { FACE_COVERAGE_GLSL, FACE_DETAIL_UNIFORMS } from "./face-shapes.js";
import { srgbHexToLinear } from "./glyph-layout.js";
import { LIGHTING, LIGHTING_FRAGMENT_GLSL } from "./lighting.js";

/** The per-instance attribute that holds the colour layer of the plate's Face_Design. */
export const FACE_LAYER_ATTRIBUTE = "faceLayer";
/** The per-instance Type_Accent rectangle: u0, v0, u1, v1 in metres from the plate centre. */
export const ACCENT_RECT_ATTRIBUTE = "rwAccentRect";
/** The per-instance Type_Accent colour, linear RGB. */
export const ACCENT_COLOUR_ATTRIBUTE = "rwAccentColour";

/** The per-instance Text_Window rectangles, `PLATE_TEXT_WINDOWS` of them, as the accent's. */
export const TEXT_WINDOW_ATTRIBUTES = ["rwWindow0", "rwWindow1", "rwWindow2"] as const;
/** The per-instance backlight: linear RGB, and 1 in the fourth component while the plate is lit. */
export const BACKLIGHT_ATTRIBUTE = "rwBacklight";

/** A per-instance attribute of the plate meshes and how a plate writes it. */
export interface PlateAttribute {
  readonly name: string;
  readonly itemSize: number;
  write(plate: PlateInstance, target: Float32Array, offset: number): void;
}

const accentColours = new Map<string, [number, number, number]>();

function accentColour(hex: string): [number, number, number] {
  let colour = accentColours.get(hex);
  if (colour === undefined) {
    colour = srgbHexToLinear(hex);
    accentColours.set(hex, colour);
  }
  return colour;
}

/** The per-instance attributes of the face shader: the layer and the Type_Accent. */
export const PLATE_ATTRIBUTES: readonly PlateAttribute[] = [
  {
    name: FACE_LAYER_ATTRIBUTE,
    itemSize: 1,
    write(plate, target, offset) {
      target[offset] = plate.faceLayer;
    },
  },
  {
    name: ACCENT_RECT_ATTRIBUTE,
    itemSize: 4,
    write(plate, target, offset) {
      const r = plate.accent?.rect;
      // An empty rectangle covers no pixel.
      target.set(r === undefined ? [0, 0, 0, 0] : [r.u0, r.v0, r.u1, r.v1], offset);
    },
  },
  {
    name: ACCENT_COLOUR_ATTRIBUTE,
    itemSize: 3,
    write(plate, target, offset) {
      target.set(plate.accent === undefined ? [0, 0, 0] : accentColour(plate.accent.color), offset);
    },
  },
  ...TEXT_WINDOW_ATTRIBUTES.map(
    (name, i): PlateAttribute => ({
      name,
      itemSize: 4,
      write(plate, target, offset) {
        const r = plate.windows?.[i];
        target.set(r === undefined ? [0, 0, 0, 0] : [r.u0, r.v0, r.u1, r.v1], offset);
      },
    }),
  ),
  {
    name: BACKLIGHT_ATTRIBUTE,
    itemSize: 4,
    write(plate, target, offset) {
      const b = plate.backlight;
      target.set(b === undefined ? [0, 0, 0, 0] : [...accentColour(b), 1], offset);
    },
  },
];

const FACE_VERTEX_SHADER = /* glsl */ `
attribute float ${FACE_LAYER_ATTRIBUTE};
attribute vec4 ${ACCENT_RECT_ATTRIBUTE};
attribute vec3 ${ACCENT_COLOUR_ATTRIBUTE};
attribute vec4 ${TEXT_WINDOW_ATTRIBUTES[0]};
attribute vec4 ${TEXT_WINDOW_ATTRIBUTES[1]};
attribute vec4 ${TEXT_WINDOW_ATTRIBUTES[2]};
attribute vec4 ${BACKLIGHT_ATTRIBUTE};
varying vec4 vWindow0;
varying vec4 vWindow1;
varying vec4 vWindow2;
varying vec4 vBacklight;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
varying float vLayer;
varying vec4 vAccentRect;
varying vec3 vAccentColour;
varying vec3 vWorld;
varying vec3 vFaceX;
varying vec3 vFaceY;
varying vec3 vFaceZ;
void main() {
  vUv = uv;
  vSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
  mat4 world = modelMatrix * instanceMatrix;
  vWorld = (world * vec4(position, 1.0)).xyz;
  vFaceX = normalize(world[0].xyz);
  vFaceY = normalize(world[1].xyz);
  vFaceZ = normalize(cross(vFaceX, vFaceY));
#ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
#else
  vColor = vec3(1.0);
#endif
  vLayer = ${FACE_LAYER_ATTRIBUTE};
  vAccentRect = ${ACCENT_RECT_ATTRIBUTE};
  vAccentColour = ${ACCENT_COLOUR_ATTRIBUTE};
  vWindow0 = ${TEXT_WINDOW_ATTRIBUTES[0]};
  vWindow1 = ${TEXT_WINDOW_ATTRIBUTES[1]};
  vWindow2 = ${TEXT_WINDOW_ATTRIBUTES[2]};
  vBacklight = ${BACKLIGHT_ATTRIBUTE};
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

function fragmentShader(layerCount: number): string {
  return /* glsl */ `
precision highp sampler2DArray;
#define RW_FACE_LAYERS ${Math.max(1, layerCount)}
uniform sampler2DArray rwFaceMap;
uniform vec4 rwReducedTones[RW_FACE_LAYERS];
uniform vec3 rwUnitFace;
uniform vec2 rwFaceInset;
uniform vec2 rwPatternU;
uniform float rwPatternTone;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
varying float vLayer;
varying vec4 vAccentRect;
varying vec3 vAccentColour;
varying vec4 vWindow0;
varying vec4 vWindow1;
varying vec4 vWindow2;
varying vec4 vBacklight;
varying vec3 vWorld;
varying vec3 vFaceX;
varying vec3 vFaceY;
varying vec3 vFaceZ;
${LIGHTING_FRAGMENT_GLSL}
${FACE_COVERAGE_GLSL}
vec3 rwSrgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 uv = local / (vSize + rwFaceInset) + 0.5;
  int layer = clamp(int(vLayer + 0.5), 0, RW_FACE_LAYERS - 1);
  vec4 texel = texture(rwFaceMap, vec3(uv, float(layer)));
  vec3 painted = rwSrgbToLinear(texel.rgb);
  vec4 reduced = rwReducedTones[layer];
  if (rwPatternTone > 0.5 && reduced.a > 0.5 && uv.x >= rwPatternU.x && uv.x <= rwPatternU.y) {
    painted = reduced.rgb;
  }
  vec3 tinted = vColor * painted / max(rwUnitFace, vec3(1e-4));
  vec3 colour = mix(painted, tinted, texel.a);
  vec2 w = rwFootprint(local);
  // The backlight of the lit Text_Windows (Req 31.11, 31.12): the plate's windows in its
  // backlight colour, drawn from their coverage; none while the plate is unlit.
  if (vBacklight.a > 0.5) {
    float lit = max(
      max(
        rwCoverSpan(local.x, w.x, vWindow0.x, vWindow0.z) * rwCoverSpan(local.y, w.y, vWindow0.y, vWindow0.w),
        rwCoverSpan(local.x, w.x, vWindow1.x, vWindow1.z) * rwCoverSpan(local.y, w.y, vWindow1.y, vWindow1.w)),
      rwCoverSpan(local.x, w.x, vWindow2.x, vWindow2.z) * rwCoverSpan(local.y, w.y, vWindow2.y, vWindow2.w));
    colour = mix(colour, vBacklight.rgb, lit);
  }
  float accent = rwCoverSpan(local.x, w.x, vAccentRect.x, vAccentRect.z)
               * rwCoverSpan(local.y, w.y, vAccentRect.y, vAccentRect.w);
  colour = mix(colour, vAccentColour, accent);
  // The Relief_Highlight from the normal layer, which follows the colour layer (Req 38.6, 38.7).
  vec4 relief = texture(rwFaceMap, vec3(uv, float(min(layer + 1, RW_FACE_LAYERS - 1))));
  vec3 n = relief.rgb * 2.0 - 1.0;
  vec3 normal = normalize(n.x * vFaceX + n.y * vFaceY + n.z * vFaceZ);
  colour += vec3(rwRelief(vWorld, normal, relief.a));
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;
}

/**
 * The face material that draws plates from the layers of `paint`; one for each face style. The
 * Pattern_Zone switch is the shared `FACE_DETAIL_UNIFORMS.rwPatternTone`, and the Relief_Highlight
 * switch the shared `LIGHTING.uniforms.rwReliefStrength`.
 */
export function createFacePaintMaterial(paint: FacePaint): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      // The shared `LIGHTING` block: one write reaches the Relief_Highlight of every face style.
      ...LIGHTING.uniforms,
      rwFogStrength: { value: 1 },
      rwFaceMap: { value: paint.texture },
      rwReducedTones: { value: paint.reducedTones },
      rwUnitFace: { value: srgbHexToLinear(HALL_COLOURS.unitFace) },
      rwFaceInset: { value: [2 * PLATE_SIDE_INSET, PLATE_VERTICAL_GAP] },
      rwPatternU: { value: [...PATTERN_ZONE_U] },
      rwPatternTone: FACE_DETAIL_UNIFORMS.rwPatternTone,
    },
    vertexShader: FACE_VERTEX_SHADER,
    fragmentShader: fragmentShader(paint.layerCount),
    side: FrontSide,
  });
}
