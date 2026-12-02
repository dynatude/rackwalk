// The three.js part of the Generic client part (generic-resources design.md, design choice 12;
// Requirement 5, criteria 1 and 2). Impure: creates three.js materials. The data that names them
// is `appearances.ts` beside this file; the Equipment layer (`renderer/equipment-layer.ts`) reads
// this part through `ThreeAppearancePart`.
//
// - The `generic` face style of `generic-unit`: a flat plate with a thin inner border line 4 mm
//   inside the edge, unlike the edge bevel of the Compute `server` style. On the front it draws
//   the shape features of the appearance (hall-polish task 14.1; Requirement 3, criteria 4, 5,
//   7, 11): the badge with the Resource_Category_Icon of the resource's provider type, and the
//   disk-shelf's drive-sled outlines, which the Reduced_Detail branch leaves out
//   (`renderer/face-shapes.ts`). The icon is rasterized from the bundled path data of
//   `category-icons.ts` when the material is built, one material per Resource_Category
//   (`faceVariant`); where the page has no 2D canvas, as under happy-dom, the badge is drawn
//   without its icon.
// - The `dot-grid-band` pattern of the Generic marker: a square grid of round dots inside a thin
//   outline, a shape that differs from the VM_Marker's diagonal hatch without colour. The letters
//   "RES" beside it are face text that the layer draws.
//
// Every pattern is drawn from its coverage of each pixel (Requirement 9, criterion 9). Each
// material takes the instance colour of `InstancedMesh.instanceColor` and the instance matrix,
// whose first two columns carry the shape's world width and height, so the border and the dots
// keep their size in metres whatever the Equipment height.
import type { FieldValue } from "@rackwalk/contract";
import { CanvasTexture, FrontSide, type Material, ShaderMaterial, type Texture } from "three";
import type { ThreeAppearancePart } from "../../renderer/equipment-layer.js";
import {
  FACE_COVERAGE_GLSL,
  FACE_FEATURES_GLSL,
  type FaceShape,
  faceFeatureUniforms,
  NO_FACE_SHAPE,
} from "../../renderer/face-shapes.js";
import { srgbHexToLinear } from "../../renderer/glyph-layout.js";
import {
  GENERIC_BADGE,
  GENERIC_BADGE_ICON,
  GENERIC_EXTENSION_NAME,
  GENERIC_FACE_STYLE,
  GENERIC_MARKER,
  GENERIC_STORAGE_MARKER,
  PROVIDER_TYPE_FIELD,
} from "./appearances.js";
import {
  CATEGORY_ICON_FILL_RULE,
  CATEGORY_ICON_SIZE,
  CATEGORY_ICONS,
  type CategoryIcon,
} from "./category-icons.js";
import {
  RESOURCE_CATEGORIES,
  type ResourceCategory,
  resourceCategoryOf,
} from "./resource-categories.js";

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

/** The distance between neighbouring bars of the storage band, in metres. */
export const STACKED_BAR_PERIOD = 0.008;
/** The height of each bar of the storage band, in metres. */
export const STACKED_BAR_HEIGHT = 0.004;
/** The width of the outline around the storage band, in metres. */
export const STACKED_BAR_OUTLINE_WIDTH = 0.0015;

/** The colour of the Resource_Category_Icon on the badge, sRGB. */
export const BADGE_ICON_COLOUR = "#c9d1d9";
/** The side of the rasterized icon texture, in texels. */
export const ICON_RASTER_SIZE = 64;
/** The empty texels around the icon's box in the texture, so the edge texels are empty. */
export const ICON_RASTER_PADDING = 4;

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

// The border is the plate inset by `inset` less the plate inset by `inset + lineWidth`, by its
// coverage of the pixel. The icon is a square centred in `rwIconRect`, sampled from its mipmapped
// mask texture, so it filters with distance as the coverage does.
const GENERIC_FACE_FRAGMENT_SHADER = /* glsl */ `
uniform float inset;
uniform float lineWidth;
uniform sampler2D rwIconMap;
uniform float rwHasIcon;
uniform vec4 rwIconRect;
uniform vec3 rwIconColour;
uniform vec2 rwIconTexel;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
${FACE_FEATURES_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  vec2 e = 0.5 * vSize;
  float border = rwCoverInset(local, w, e, inset) - rwCoverInset(local, w, e, inset + lineWidth);
  vec3 colour = mix(vColor, min(vColor * 1.8 + 0.02, vec3(1.0)), clamp(border, 0.0, 1.0));
  colour = rwDrawFeatures(colour, local, vSize);
  if (rwHasIcon > 0.5) {
    vec4 r = rwIconRect * (vSize + rwFaceInset).xyxy;
    vec2 centre = 0.5 * (r.xy + r.zw);
    float side = min(r.z - r.x, r.w - r.y);
    vec2 q = (local - centre) / side + 0.5;
    float ink = texture2D(rwIconMap, rwIconTexel.x + q * rwIconTexel.y).a;
    colour = mix(colour, rwIconColour, ink);
  }
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

// Each dot is drawn from its distance field over the pixel's footprint; where the footprint
// nears the grid period, the dots fade to their average cover of the cell.
const DOT_GRID_FRAGMENT_SHADER = /* glsl */ `
uniform float period;
uniform float radius;
uniform float outline;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  float edge = 1.0 - rwCoverInset(local, w, 0.5 * vSize, outline);
  vec2 cell = (fract(local / period) - 0.5) * period;
  float px = max(w.x, w.y);
  float sharp = clamp(0.5 - (length(cell) - radius) / px, 0.0, 1.0);
  float average = 3.14159265 * radius * radius / (period * period);
  float inDot = mix(sharp, average, smoothstep(0.25 * period, period, px));
  float alpha = edge + (1.0 - edge) * inDot;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;

// The storage band: horizontal bars stacked on top of each other, like drives in a shelf, inside
// a thin outline. Each bar is drawn from its coverage of the pixel's vertical footprint; where the
// footprint nears the bar period, the bars fade to their average cover of the period, as the dots
// of the dot grid do.
const STACKED_BAR_FRAGMENT_SHADER = /* glsl */ `
uniform float period;
uniform float barHeight;
uniform float outline;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  float edge = 1.0 - rwCoverInset(local, w, 0.5 * vSize, outline);
  float y = abs((fract(local.y / period) - 0.5) * period);
  float sharp = clamp(0.5 - (y - 0.5 * barHeight) / max(w.y, 1e-6), 0.0, 1.0);
  float average = barHeight / period;
  float inBar = mix(sharp, average, smoothstep(0.25 * period, period, w.y));
  float alpha = edge + (1.0 - edge) * inBar;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor, alpha);
#include <colorspace_fragment>
}
`;

/**
 * Rasterizes a Resource_Category_Icon into a `size` × `size` canvas, white with the icon's
 * coverage in alpha, its 24-unit box inset by `padding` texels; undefined where the page has no
 * 2D canvas or `Path2D`, as under happy-dom or in Node.
 */
export function rasterizeCategoryIcon(
  icon: CategoryIcon,
  size = ICON_RASTER_SIZE,
  padding = ICON_RASTER_PADDING,
): HTMLCanvasElement | undefined {
  if (typeof document === "undefined" || typeof Path2D === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = canvas.getContext("2d");
  } catch {
    context = null;
  }
  if (context === null || typeof context.fill !== "function") return undefined;
  const scale = (size - 2 * padding) / CATEGORY_ICON_SIZE;
  context.clearRect(0, 0, size, size);
  context.setTransform(scale, 0, 0, scale, padding, padding);
  context.fillStyle = "#ffffff";
  context.fill(new Path2D(icon.path), CATEGORY_ICON_FILL_RULE);
  return canvas;
}

/** The icon texture of each Resource_Category, built once; null where none can be rasterized. */
const iconTextures = new Map<ResourceCategory, Texture | null>();

function iconTexture(category: ResourceCategory): Texture | null {
  let texture = iconTextures.get(category);
  if (texture === undefined) {
    const canvas = rasterizeCategoryIcon(CATEGORY_ICONS[category]);
    texture = canvas === undefined ? null : new CanvasTexture(canvas);
    iconTextures.set(category, texture);
  }
  return texture;
}

/** The Resource_Category that a face variant names, or `other` for any other text. */
function categoryOfVariant(variant: string): ResourceCategory {
  return (RESOURCE_CATEGORIES as readonly string[]).includes(variant)
    ? (variant as ResourceCategory)
    : "other";
}

/**
 * The material of the `generic` face style, drawing the shape features of `shape` (the badge and
 * the drive sleds of task 7.1) and, where the features hold the badge, the Resource_Category_Icon
 * of the category that `shape.variant` names; without `shape`, the inner border alone.
 */
export function createGenericFaceMaterial(shape: FaceShape = NO_FACE_SHAPE): Material {
  const badge = shape.features.some((feature) => feature.name === GENERIC_BADGE.name);
  const map = badge ? iconTexture(categoryOfVariant(shape.variant)) : null;
  const r = GENERIC_BADGE_ICON;
  return new ShaderMaterial({
    uniforms: {
      inset: { value: GENERIC_BORDER_INSET },
      lineWidth: { value: GENERIC_BORDER_WIDTH },
      ...faceFeatureUniforms(shape.features),
      rwIconMap: { value: map },
      rwHasIcon: { value: map === null ? 0 : 1 },
      rwIconRect: { value: [r.u0, r.v0, r.u1, r.v1] },
      rwIconColour: { value: srgbHexToLinear(BADGE_ICON_COLOUR) },
      // The texture coordinate of the icon box's corner, and the share of the texture it spans.
      rwIconTexel: {
        value: [
          ICON_RASTER_PADDING / ICON_RASTER_SIZE,
          (ICON_RASTER_SIZE - 2 * ICON_RASTER_PADDING) / ICON_RASTER_SIZE,
        ],
      },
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
    transparent: true,
  });
}

/** The material of the storage marker's `stacked-bar-band`. */
export function createStackedBarBandMaterial(): Material {
  return new ShaderMaterial({
    uniforms: {
      period: { value: STACKED_BAR_PERIOD },
      barHeight: { value: STACKED_BAR_HEIGHT },
      outline: { value: STACKED_BAR_OUTLINE_WIDTH },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: STACKED_BAR_FRAGMENT_SHADER,
    side: FrontSide,
    transparent: true,
  });
}

/** The face variant of a Generic_Resource: the Resource_Category of its provider type. */
export function genericFaceVariant(
  _style: string,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): string {
  const type =
    fields !== undefined && Object.hasOwn(fields, PROVIDER_TYPE_FIELD)
      ? fields[PROVIDER_TYPE_FIELD]
      : undefined;
  return resourceCategoryOf(typeof type === "string" ? type : undefined);
}

/** The three.js part of the Generic client part. */
export const GENERIC_THREE_PART: ThreeAppearancePart = {
  extension: GENERIC_EXTENSION_NAME,
  faceStyles: { [GENERIC_FACE_STYLE]: createGenericFaceMaterial },
  faceVariant: genericFaceVariant,
  markerPatterns: {
    [GENERIC_MARKER.pattern]: createDotGridBandMaterial,
    [GENERIC_STORAGE_MARKER.pattern]: createStackedBarBandMaterial,
  },
};
