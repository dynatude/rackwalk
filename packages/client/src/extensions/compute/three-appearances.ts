// The three.js part of the Compute client part (hall-view design.md, design choices 2, 9, and 14;
// Requirement 1, criteria 4, 5, 10; Requirement 3, criterion 6). Impure: creates three.js
// materials and geometries. The data that names them is `appearances.ts` beside this file; the
// Equipment layer (`renderer/equipment-layer.ts`) reads this part through `ThreeAppearancePart`,
// the interface through which later Extension packages provide their own materials.
//
// - The `server` face style of `compute-host-server` and `compute-vm-server`: a server face with
//   a light bevel along its edges, in the instance colour of the plate.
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

const SERVER_FRAGMENT_SHADER = /* glsl */ `
uniform float bevel;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
void main() {
  vec2 inside = (0.5 - abs(vUv - 0.5)) * vSize;
  vec3 colour = min(inside.x, inside.y) < bevel ? min(vColor * 1.8 + 0.02, vec3(1.0)) : vColor;
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

const HATCH_FRAGMENT_SHADER = /* glsl */ `
uniform float period;
uniform float duty;
uniform float outline;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 inside = (0.5 - abs(vUv - 0.5)) * vSize;
  bool edge = min(inside.x, inside.y) < outline;
  bool stripe = fract((local.x + local.y) / period) < duty;
  if (!edge && !stripe) discard;
  gl_FragColor = vec4(vColor, 1.0);
#include <colorspace_fragment>
}
`;

/** The material of the `server` face style. */
export function createServerFaceMaterial(): Material {
  return new ShaderMaterial({
    uniforms: { bevel: { value: SERVER_BEVEL_WIDTH } },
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
