// The three.js part of the Compute client part (hall-view design.md, design choices 2, 9, and 14;
// Requirement 1, criteria 4, 5, 10; Requirement 3, criterion 6). Impure: creates three.js
// materials and geometries. The data that names them is `appearances.ts` beside this file; the
// Equipment layer (`renderer/equipment-layer.ts`) reads this part through `ThreeAppearancePart`,
// the interface through which later Extension packages provide their own materials.
//
// - The `server` face style of `compute-host-server` and `compute-vm-server`: a server face with
//   a light bevel along its edges, in the instance colour of the plate, and on the front the shape
//   features of the appearance (hall-polish task 14.1; Requirement 3, criteria 1, 2, 11): the
//   bezel rails and handles, and the Host_Server's drive-bay outlines or the VM_Server's vent
//   slots, which the Reduced_Detail branch leaves out (`renderer/face-shapes.ts`). Every pattern
//   is drawn from its coverage of each pixel (Requirement 9, criterion 9).
// - The `diagonal-hatch-band` pattern of the VM_Marker: bold diagonal stripes, half stripe and half
//   gap, inside a thin outline, so the band reads as a shape without colour (Requirement 1,
//   criterion 5). The letters "VM" beside it are face text that the layer draws.
// - The Power_Indicator symbols of the VM_Server front: ▶ Running, ■ Stopped, ❚❚ Suspended, and
//   an open ring for Pending, each a flat shape centred on the origin within the unit square
//   (Requirement 3, criterion 6). Unknown is the text "?" (`UNKNOWN_POWER_TEXT`).
//
// Each material takes the instance colour of `InstancedMesh.instanceColor` and the instance
// matrix, whose first two columns carry the shape's world width and height, so the bevel and the
// stripes keep their size in metres whatever the Equipment height.
import {
  type BufferGeometry,
  FrontSide,
  type Material,
  PlaneGeometry,
  RingGeometry,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
} from "three";
import type { PowerSymbolShape } from "../../render-model/equipment-instances.js";
import type { ThreeAppearancePart } from "../../renderer/equipment-layer.js";
import {
  FACE_COVERAGE_GLSL,
  FACE_FEATURES_GLSL,
  type FaceShape,
  faceFeatureUniforms,
  NO_FACE_SHAPE,
} from "../../renderer/face-shapes.js";
import { COMPUTE_EXTENSION_NAME, SERVER_FACE_STYLE, VM_MARKER } from "./appearances.js";

/** The width of the server face bevel, in metres. */
export const SERVER_BEVEL_WIDTH = 0.0015;
/** The distance between neighbouring hatch stripes, in metres. */
export const HATCH_PERIOD = 0.014;
/** The share of each hatch period that the stripe takes: bold, half stripe and half gap. */
export const HATCH_DUTY = 0.5;
/** The width of the outline around the hatch band, in metres. */
export const HATCH_OUTLINE_WIDTH = 0.0015;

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

// The bevel is the plate less the plate inset by the bevel width, by its coverage of the pixel;
// the shape features of the face lie over it (`rwDrawFeatures`).
const SERVER_FRAGMENT_SHADER = /* glsl */ `
uniform float bevel;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
${FACE_FEATURES_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  float edge = 1.0 - rwCoverInset(local, w, 0.5 * vSize, bevel);
  vec3 colour = mix(vColor, min(vColor * 1.8 + 0.02, vec3(1.0)), edge);
  colour = rwDrawFeatures(colour, local, vSize);
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

// The stripes are the share of the pixel's footprint along x + y that the repeated stripe covers;
// the band's alpha is the union of the stripes and the outline, so the band blends into the plate.
const HATCH_FRAGMENT_SHADER = /* glsl */ `
uniform float period;
uniform float duty;
uniform float outline;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  float edge = 1.0 - rwCoverInset(local, w, 0.5 * vSize, outline);
  float s = local.x + local.y;
  float stripe = rwCoverRepeatAll(s, max(fwidth(s), 1e-7), period, 0.0, duty * period);
  float alpha = edge + (1.0 - edge) * stripe;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;

/**
 * The material of the `server` face style, drawing the shape features of `shape` (the bezel,
 * handles, drive bays, and vent slots of task 7.1); without `shape`, the bevel alone.
 */
export function createServerFaceMaterial(shape: FaceShape = NO_FACE_SHAPE): Material {
  return new ShaderMaterial({
    uniforms: {
      bevel: { value: SERVER_BEVEL_WIDTH },
      ...faceFeatureUniforms(shape.features),
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: SERVER_FRAGMENT_SHADER,
    side: FrontSide,
  });
}

/** The material of the VM_Marker's `diagonal-hatch-band`. */
export function createHatchBandMaterial(): Material {
  return new ShaderMaterial({
    uniforms: {
      period: { value: HATCH_PERIOD },
      duty: { value: HATCH_DUTY },
      outline: { value: HATCH_OUTLINE_WIDTH },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: HATCH_FRAGMENT_SHADER,
    side: FrontSide,
    transparent: true,
  });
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

/** The flat geometry of a Power_Indicator symbol, within the unit square centred on the origin. */
export function createPowerSymbolGeometry(shape: PowerSymbolShape): BufferGeometry {
  switch (shape) {
    case "play":
      return new ShapeGeometry(
        polygon([
          [-0.4, 0.5],
          [-0.4, -0.5],
          [0.5, 0],
        ]),
      );
    case "square":
      return new PlaneGeometry(0.8, 0.8);
    case "pause":
      return new ShapeGeometry([
        polygon([
          [-0.4, 0.45],
          [-0.4, -0.45],
          [-0.1, -0.45],
          [-0.1, 0.45],
        ]),
        polygon([
          [0.1, 0.45],
          [0.1, -0.45],
          [0.4, -0.45],
          [0.4, 0.45],
        ]),
      ]);
    case "ring":
      // An open ring, three quarters round, for a transition in progress.
      return new RingGeometry(0.28, 0.5, 24, 1, Math.PI / 4, 1.5 * Math.PI);
  }
}

/** The three.js part of the Compute client part. */
export const COMPUTE_THREE_PART: ThreeAppearancePart = {
  extension: COMPUTE_EXTENSION_NAME,
  faceStyles: { [SERVER_FACE_STYLE]: createServerFaceMaterial },
  markerPatterns: { [VM_MARKER.pattern]: createHatchBandMaterial },
};
