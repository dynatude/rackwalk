// The three.js part of the Network client part (network-topology design.md, design choice 12 and
// "The client appearances"; Requirement 10, criteria 2 and 4 to 7). Impure: creates three.js
// materials and geometries. The data that names them is `appearances.ts` beside this file; the
// Equipment layer (`renderer/equipment-layer.ts`) and, through `bootstrap-three.ts`, the Component
// layer (`renderer/component-layer.ts`) read this part through `ThreeAppearancePart`.
//
// - The `switch` face style of `network-switch`: a plate with one light line along its top edge
//   and one along its bottom edge, and none at the sides, unlike the all-round bevel of the
//   Compute `server` style and the inner border of the Generic `generic` style. On the front it
//   draws the rows of square port outlines of the appearance (hall-polish task 14.1; Requirement
//   3, criteria 3, 11), which the Reduced_Detail branch leaves out (`renderer/face-shapes.ts`).
//   Every pattern is drawn from its coverage of each pixel (Requirement 9, criterion 9).
// - The `port-row-band` pattern of the Switch marker: a row of small square port outlines inside
//   a thin band outline, a shape that differs from the VM_Marker's diagonal hatch and the Generic
//   marker's dot grid without colour. The letters "SW" beside it are face text that the layer
//   draws.
// - The `dashed-port-row-band` pattern of the Virtual_Switch marker: the same port outlines inside
//   a dashed band outline, beside the letters "VSW" (design choice 21).
// - The `port` marker of `network-port`: a square block with a notch cut into the middle of its
//   lower edge, the outline of a network socket. The `interface` marker of `virtual-interface`: a
//   square block with its four corners cut off. Both differ from the plain marker's box, and keep
//   the area where the Health_State icon and the state cue stand whole.
//
// The state-cue glyphs of both markers and the line of `network-cable` need no material of their
// own here: the Component layer draws every cue glyph with one material cut from the shared
// cue-glyph table (`CUE_GLYPH_GLSL`, `render-model/state-cues.ts`), and the Link layer draws every
// Link with appearance as one ribbon material that cuts the Health_State dash pattern and the
// down-dash (`LINK_PATTERN_GLSL`, `render-model/link-instances.ts`). `NETWORK_CUE_GLYPHS` lists the
// glyphs that the network cues draw from that table.
//
// Each material takes the instance colour of `InstancedMesh.instanceColor` and the instance
// matrix, whose first two columns carry the shape's world width and height, so the lines and the
// port outlines keep their size in metres whatever the Equipment height.
import {
  type BufferGeometry,
  ExtrudeGeometry,
  FrontSide,
  type Material,
  ShaderMaterial,
  Shape,
} from "three";
import { CUE_GLYPHS, type CueGlyph, type CueSymbol } from "../../render-model/state-cues.js";
import type { ThreeAppearancePart } from "../../renderer/equipment-layer.js";
import {
  FACE_COVERAGE_GLSL,
  FACE_FEATURES_GLSL,
  type FaceShape,
  faceFeatureUniforms,
  NO_FACE_SHAPE,
} from "../../renderer/face-shapes.js";
import {
  CONNECTION_STATE_SYMBOLS,
  INTERFACE_MARKER_STYLE,
  LINK_STATE_SYMBOLS,
  NETWORK_EXTENSION_NAME,
  PORT_MARKER_STYLE,
  SWITCH_FACE_STYLE,
  SWITCH_MARKER,
  switchFaceVariant,
  VIRTUAL_SWITCH_MARKER,
} from "./appearances.js";

/** The width of the light lines along the top and bottom edges of the switch face, in metres. */
export const SWITCH_EDGE_LINE_WIDTH = 0.002;
/** The distance between neighbouring port outlines of the band, in metres. */
export const PORT_ROW_PERIOD = 0.01;
/** The edge of each port outline, in metres. */
export const PORT_OUTLINE_SIZE = 0.007;
/** The width of each port outline's line, in metres. */
export const PORT_OUTLINE_WIDTH = 0.001;
/** The width of the outline around the band, in metres. */
export const PORT_ROW_BAND_OUTLINE_WIDTH = 0.001;
/** The period of the dashes of the dashed band outline, in metres. */
export const BAND_DASH_PERIOD = 0.004;
/** The length of each dash of the dashed band outline, in metres. */
export const BAND_DASH_LENGTH = 0.002;

/** The notch of the `port` marker, as shares of the marker edge: its width and its depth. */
export const PORT_NOTCH_WIDTH = 0.3;
export const PORT_NOTCH_DEPTH = 0.15;
/** The corner cut of the `interface` marker, as a share of the marker edge. */
export const INTERFACE_CORNER_CUT = 0.15;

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

// The edge lines are the plate less the band between them, by its coverage of the pixel; the
// shape features of the face lie over it (`rwDrawFeatures`).
const SWITCH_FACE_FRAGMENT_SHADER = /* glsl */ `
uniform float lineWidth;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
${FACE_FEATURES_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  float edge = 1.0 - rwCoverSpan(local.y, w.y, -0.5 * vSize.y + lineWidth, 0.5 * vSize.y - lineWidth);
  vec3 colour = mix(vColor, min(vColor * 1.8 + 0.02, vec3(1.0)), edge);
  colour = rwDrawFeatures(colour, local, vSize);
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

// Each socket is its square less the square inset by the line, repeated along x with a socket
// centred on the band's centre; the band's alpha is the union of the sockets and the outline.
// The dashed form (`dashed-port-row-band`, the Virtual_Switch marker) cuts the band outline into
// dashes along each edge: the top and bottom edges by x, the sides by y. The sockets stay whole.
function portRowFragmentShader(dashed: boolean): string {
  const edge = dashed
    ? `vec2 e = 0.5 * vSize;
  float across = 1.0 - rwCoverSpan(local.y, w.y, -e.y + outline, e.y - outline);
  float along = 1.0 - rwCoverSpan(local.x, w.x, -e.x + outline, e.x - outline);
  float dashX = rwCoverRepeatAll(local.x + e.x, w.x, dashPeriod, 0.0, dashLength);
  float dashY = rwCoverRepeatAll(local.y + e.y, w.y, dashPeriod, 0.0, dashLength);
  float edge = clamp(across * dashX + along * dashY, 0.0, 1.0);`
    : "float edge = 1.0 - rwCoverInset(local, w, 0.5 * vSize, outline);";
  return /* glsl */ `
uniform float period;
uniform float portSize;
uniform float portLine;
uniform float outline;
${dashed ? "uniform float dashPeriod;\nuniform float dashLength;" : ""}
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  ${edge}
  float halfSize = 0.5 * portSize;
  float x = local.x + 0.5 * period;
  float c = 0.5 * period;
  float outer = rwCoverRepeatAll(x, w.x, period, c - halfSize, c + halfSize)
              * rwCoverSpan(local.y, w.y, -halfSize, halfSize);
  float inner = rwCoverRepeatAll(x, w.x, period, c - halfSize + portLine, c + halfSize - portLine)
              * rwCoverSpan(local.y, w.y, -halfSize + portLine, halfSize - portLine);
  float socket = clamp(outer - inner, 0.0, 1.0);
  float alpha = edge + (1.0 - edge) * socket;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;
}

const PORT_ROW_FRAGMENT_SHADER = portRowFragmentShader(false);
const DASHED_PORT_ROW_FRAGMENT_SHADER = portRowFragmentShader(true);

/**
 * The material of the `switch` face style, drawing the shape features of `shape` (the port
 * outlines of task 7.1); without `shape`, the edge lines alone.
 */
export function createSwitchFaceMaterial(shape: FaceShape = NO_FACE_SHAPE): Material {
  return new ShaderMaterial({
    uniforms: {
      lineWidth: { value: SWITCH_EDGE_LINE_WIDTH },
      ...faceFeatureUniforms(shape.features),
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: SWITCH_FACE_FRAGMENT_SHADER,
    side: FrontSide,
  });
}

/** The material of the Switch marker's `port-row-band`. */
export function createPortRowBandMaterial(): Material {
  return new ShaderMaterial({
    uniforms: {
      period: { value: PORT_ROW_PERIOD },
      portSize: { value: PORT_OUTLINE_SIZE },
      portLine: { value: PORT_OUTLINE_WIDTH },
      outline: { value: PORT_ROW_BAND_OUTLINE_WIDTH },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: PORT_ROW_FRAGMENT_SHADER,
    side: FrontSide,
    transparent: true,
  });
}

/**
 * The material of the Virtual_Switch marker's `dashed-port-row-band`: the port outlines of the
 * Switch marker inside a dashed band outline (network-topology design choice 21).
 */
export function createDashedPortRowBandMaterial(): Material {
  return new ShaderMaterial({
    uniforms: {
      period: { value: PORT_ROW_PERIOD },
      portSize: { value: PORT_OUTLINE_SIZE },
      portLine: { value: PORT_OUTLINE_WIDTH },
      outline: { value: PORT_ROW_BAND_OUTLINE_WIDTH },
      dashPeriod: { value: BAND_DASH_PERIOD },
      dashLength: { value: BAND_DASH_LENGTH },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: DASHED_PORT_ROW_FRAGMENT_SHADER,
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

/** The outline extruded through the unit depth, centred on the origin, front face at z = 0.5. */
function prism(shape: Shape): BufferGeometry {
  const geometry = new ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  geometry.translate(0, 0, -0.5);
  return geometry;
}

/** The `port` marker: a unit square with a notch in the middle of its lower edge. */
export function createPortMarkerGeometry(): BufferGeometry {
  const w = PORT_NOTCH_WIDTH / 2;
  const top = -0.5 + PORT_NOTCH_DEPTH;
  return prism(
    polygon([
      [-0.5, -0.5],
      [-w, -0.5],
      [-w, top],
      [w, top],
      [w, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ]),
  );
}

/** The `interface` marker: a unit square with its four corners cut off. */
export function createInterfaceMarkerGeometry(): BufferGeometry {
  const c = 0.5 - INTERFACE_CORNER_CUT;
  return prism(
    polygon([
      [-c, -0.5],
      [c, -0.5],
      [0.5, -c],
      [0.5, c],
      [c, 0.5],
      [-c, 0.5],
      [-0.5, c],
      [-0.5, -c],
    ]),
  );
}

/** The glyph of each cue symbol that the network cues name, from the shared cue-glyph table. */
export const NETWORK_CUE_GLYPHS: Readonly<Partial<Record<CueSymbol, CueGlyph>>> =
  Object.fromEntries(
    [...new Set([...Object.values(LINK_STATE_SYMBOLS), ...Object.values(CONNECTION_STATE_SYMBOLS)])]
      .sort()
      .map((symbol) => [symbol, CUE_GLYPHS[symbol]]),
  );

/** The three.js part of the Network client part. */
export const NETWORK_THREE_PART: ThreeAppearancePart = {
  extension: NETWORK_EXTENSION_NAME,
  faceStyles: { [SWITCH_FACE_STYLE]: createSwitchFaceMaterial },
  // The Face_Design variant of a Switch by its `represents` field (hall-polish design choice 43).
  faceVariant: (_style, fields) => switchFaceVariant(fields) ?? "",
  markerPatterns: {
    [SWITCH_MARKER.pattern]: createPortRowBandMaterial,
    [VIRTUAL_SWITCH_MARKER.pattern]: createDashedPortRowBandMaterial,
  },
  componentMarkers: {
    [PORT_MARKER_STYLE]: createPortMarkerGeometry,
    [INTERFACE_MARKER_STYLE]: createInterfaceMarkerGeometry,
  },
};
