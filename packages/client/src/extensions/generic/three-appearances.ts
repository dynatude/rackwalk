// The three.js part of the Generic client part (generic-resources design.md, design choice 12;
// Requirement 5, criteria 1 and 2). Impure: creates three.js materials. The data that names them
// is `appearances.ts` beside this file; the Equipment layer (`renderer/equipment-layer.ts`) reads
// this part through `ThreeAppearancePart`.
//
// - The `generic` face style of `generic-unit`: a flat plate with a thin inner border line 4 mm
//   inside the edge, unlike the edge bevel of the Compute `server` style.
// - The `dot-grid-band` pattern of the Generic marker: a square grid of round dots inside a thin
//   outline, a shape that differs from the VM_Marker's diagonal hatch without colour. The letters
//   "RES" beside it are face text that the layer draws.
//
// Each material takes the instance colour of `InstancedMesh.instanceColor` and the instance
// matrix, whose first two columns carry the shape's world width and height, so the border and the
// dots keep their size in metres whatever the Equipment height.
import { FrontSide, type Material, ShaderMaterial } from "three";
import type { ThreeAppearancePart } from "../../renderer/equipment-layer.js";
import { GENERIC_EXTENSION_NAME, GENERIC_FACE_STYLE, GENERIC_MARKER } from "./appearances.js";

/** The distance of the inner border line from the edge of the face, in metres. */
export const GENERIC_BORDER_INSET = 0.004;
/** The width of the inner border line, in metres. */
export const GENERIC_BORDER_WIDTH = 0.001;
/** The distance between neighbouring dots of the grid, in metres. */
export const DOT_GRID_PERIOD = 0.006;
/** The radius of each dot, in metres. */
export const DOT_RADIUS = 0.0016;
/** The width of the outline around the dot band, in metres. */
export const DOT_GRID_OUTLINE_WIDTH = 0.001;

const INSTANCED_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
void main() {
  vUv = uv;
  vSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
#ifdef USE_INSTANCING_COLOR
  vColor = instanceColor;
#else
  vColor = vec3(1.0);
#endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const GENERIC_FACE_FRAGMENT_SHADER = /* glsl */ `
uniform float inset;
uniform float lineWidth;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
void main() {
  vec2 inside = (0.5 - abs(vUv - 0.5)) * vSize;
  float edge = min(inside.x, inside.y);
  bool border = edge >= inset && edge < inset + lineWidth;
  vec3 colour = border ? min(vColor * 1.8 + 0.02, vec3(1.0)) : vColor;
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

const DOT_GRID_FRAGMENT_SHADER = /* glsl */ `
uniform float period;
uniform float radius;
uniform float outline;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 inside = (0.5 - abs(vUv - 0.5)) * vSize;
  bool edge = min(inside.x, inside.y) < outline;
  vec2 cell = (fract(local / period) - 0.5) * period;
  bool inDot = length(cell) < radius;
  if (!edge && !inDot) discard;
  gl_FragColor = vec4(vColor, 1.0);
#include <colorspace_fragment>
}
`;

/** The material of the `generic` face style. */
export function createGenericFaceMaterial(): Material {
  return new ShaderMaterial({
    uniforms: {
      inset: { value: GENERIC_BORDER_INSET },
      lineWidth: { value: GENERIC_BORDER_WIDTH },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: GENERIC_FACE_FRAGMENT_SHADER,
    side: FrontSide,
  });
}

/** The material of the Generic marker's `dot-grid-band`. */
export function createDotGridBandMaterial(): Material {
  return new ShaderMaterial({
    uniforms: {
      period: { value: DOT_GRID_PERIOD },
      radius: { value: DOT_RADIUS },
      outline: { value: DOT_GRID_OUTLINE_WIDTH },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: DOT_GRID_FRAGMENT_SHADER,
    side: FrontSide,
  });
}

/** The three.js part of the Generic client part. */
export const GENERIC_THREE_PART: ThreeAppearancePart = {
  extension: GENERIC_EXTENSION_NAME,
  faceStyles: { [GENERIC_FACE_STYLE]: createGenericFaceMaterial },
  markerPatterns: { [GENERIC_MARKER.pattern]: createDotGridBandMaterial },
};
