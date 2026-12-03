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
// - The `plain-tag` pattern of the VM_Marker's Kind_Tag plate: a flat plate in its instance colour
//   with a thin lighter edge, and no hatch (hall-polish Requirement 32, criterion 1; design choice
//   46). The letters "VM" in the plate are face text that the layer draws.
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
/** The width of the lighter edge around the Kind_Tag plate, in metres. */
export const KIND_TAG_EDGE_WIDTH = 0.001;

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

// The Kind_Tag plate is opaque in its instance colour; its edge is lighter, by its coverage of the
// pixel, so the plate keeps its outline without a pattern.
const KIND_TAG_FRAGMENT_SHADER = /* glsl */ `
uniform float edgeWidth;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  float edge = 1.0 - rwCoverInset(local, w, 0.5 * vSize, edgeWidth);
  vec3 colour = mix(vColor, min(vColor * 1.6 + 0.02, vec3(1.0)), edge);
  gl_FragColor = vec4(colour, 1.0);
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

/** The material of the VM_Marker's `plain-tag` Kind_Tag plate. */
export function createKindTagPlateMaterial(): Material {
  return new ShaderMaterial({
    uniforms: { edgeWidth: { value: KIND_TAG_EDGE_WIDTH } },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: KIND_TAG_FRAGMENT_SHADER,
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
  markerPatterns: { [VM_MARKER.pattern]: createKindTagPlateMaterial },
};
