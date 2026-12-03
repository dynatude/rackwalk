// The three.js part of the Generic client part (generic-resources design.md, design choice 12;
// Requirement 5, criteria 1 and 2; hall-polish design choice 42). Impure: creates three.js
// materials. The data that names them is `appearances.ts` beside this file; the Equipment layer
// (`renderer/equipment-layer.ts`) reads this part through `ThreeAppearancePart`.
//
// - The `generic` face style of the Sealed_Units: a flat plate with a thin inner border line 4 mm
//   inside the edge, unlike the edge bevel of the Compute `server` style. On the front it draws
//   the flat pattern of the unit's Resource_Category (the shape features of the appearance or of
//   its variant; `renderer/face-shapes.ts`) and the Resource_Category_Icon on the lower line of
//   the Name_Zone, where `face-design.ts` places it at the face's height (hall-polish
//   Requirement 33, criteria 2, 3). The icon is rasterized from the bundled path data of
//   `category-icons.ts` when the material is built, one material per Resource_Category
//   (`faceVariant`); where the page has no 2D canvas, as under happy-dom, the face is drawn
//   without its icon.
// - The Kind_Tag plates: `single-border-tag` of Generic_Equipment and `double-border-tag` of
//   Storage_Equipment, a plate with one or two light border lines, so the two differ without
//   colour on the front and the rear (Requirement 33, criterion 5). The Type_Code on the plate is
//   face text that the layer draws.
//
// Every pattern is drawn from its coverage of each pixel (Requirement 9, criterion 9). Each
// material takes the instance colour of `InstancedMesh.instanceColor` and the instance matrix,
// whose first two columns carry the shape's world width and height, so the border lines and the
// icon keep their size in metres whatever the Equipment height.
import type { FieldValue } from "@rackwalk/contract";
import {
  CanvasTexture,
  FrontSide,
  type Material,
  MeshBasicMaterial,
  ShaderMaterial,
  type Texture,
} from "three";
import {
  FACE_SIZE_TABLE,
  FACE_WIDTH,
  FACE_ZONE_WIDTHS,
  NAME_ZONE_LINE_GAP,
  NAME_ZONE_SIDE_PAD,
} from "../../render-model/face-design.js";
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
  GENERIC_EXTENSION_NAME,
  GENERIC_FACE_STYLE,
  GENERIC_KIND_TAG,
  PROVIDER_TYPE_FIELD,
  STORAGE_KIND_TAG,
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

/** The distance of the Kind_Tag plate's outer border line from the plate edge, in metres. */
export const KIND_TAG_BORDER_INSET = 0.0006;
/** The width of each Kind_Tag border line, in metres. */
export const KIND_TAG_BORDER_WIDTH = 0.0008;
/** The distance from the outer to the inner line of the double border, edge to edge, in metres. */
export const KIND_TAG_DOUBLE_BORDER_GAP = 0.0008;

/** The colour of the Resource_Category_Icon, sRGB. */
export const CATEGORY_ICON_COLOUR = "#c9d1d9";
/** The side of the rasterized icon texture, in texels. */
export const ICON_RASTER_SIZE = 64;
/** The empty texels around the icon's box in the texture, so the edge texels are empty. */
export const ICON_RASTER_PADDING = 4;

/** The left edge of the Resource_Category_Icon on the 0.480 m face, in metres from its centre. */
const ICON_X0 =
  -FACE_WIDTH / 2 + FACE_ZONE_WIDTHS.leftMargin + FACE_ZONE_WIDTHS.leftEar + NAME_ZONE_SIDE_PAD;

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
// coverage of the pixel. The icon is the square of `face-design.ts` on the lower Name_Zone line:
// its side the size table's `categoryIcon` at the face height, its bottom `rwIconGap` above the
// face's bottom edge, its left edge at `rwIconX0` on the 0.480 m face, scaled with the face width.
// It is sampled from its mipmapped mask texture, so it filters with distance as the coverage does.
const GENERIC_FACE_FRAGMENT_SHADER = /* glsl */ `
uniform float inset;
uniform float lineWidth;
uniform sampler2D rwIconMap;
uniform float rwHasIcon;
uniform vec3 rwIconSize;
uniform vec3 rwIconPlace;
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
    vec2 face = vSize + rwFaceInset;
    float side = clamp(rwIconSize.x * face.y, rwIconSize.y, rwIconSize.z);
    float x0 = rwIconPlace.x * face.x / rwIconPlace.z;
    vec2 centre = vec2(x0 + 0.5 * side, -0.5 * face.y + rwIconPlace.y + 0.5 * side);
    vec2 q = (local - centre) / side + 0.5;
    if (q.x >= 0.0 && q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0) {
      float ink = texture2D(rwIconMap, rwIconTexel.x + q * rwIconTexel.y).a;
      colour = mix(colour, rwIconColour, ink);
    }
  }
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

// The Kind_Tag plate: the instance colour with one light border line, or two where \`lines\` is 2,
// each by its coverage of the pixel.
const KIND_TAG_FRAGMENT_SHADER = /* glsl */ `
uniform float inset;
uniform float lineWidth;
uniform float lineGap;
uniform float lines;
varying vec2 vUv;
varying vec2 vSize;
varying vec3 vColor;
${FACE_COVERAGE_GLSL}
void main() {
  vec2 local = (vUv - 0.5) * vSize;
  vec2 w = rwFootprint(local);
  vec2 e = 0.5 * vSize;
  float line = rwCoverInset(local, w, e, inset) - rwCoverInset(local, w, e, inset + lineWidth);
  if (lines > 1.5) {
    float d = inset + lineWidth + lineGap;
    line += rwCoverInset(local, w, e, d) - rwCoverInset(local, w, e, d + lineWidth);
  }
  vec3 colour = mix(vColor, min(vColor * 2.4 + 0.08, vec3(1.0)), clamp(line, 0.0, 1.0));
  gl_FragColor = vec4(colour, 1.0);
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
 * The material of the `generic` face style, drawing the flat pattern in the shape features of
 * `shape` and the Resource_Category_Icon of the category that `shape.variant` names; without
 * features (the rear face), the inner border alone.
 */
export function createGenericFaceMaterial(shape: FaceShape = NO_FACE_SHAPE): Material {
  // Only the front carries the flat pattern, so a face without features is the rear.
  const map = shape.features.length === 0 ? null : iconTexture(categoryOfVariant(shape.variant));
  const icon = FACE_SIZE_TABLE.categoryIcon;
  return new ShaderMaterial({
    uniforms: {
      inset: { value: GENERIC_BORDER_INSET },
      lineWidth: { value: GENERIC_BORDER_WIDTH },
      ...faceFeatureUniforms(shape.features),
      rwIconMap: { value: map },
      rwHasIcon: { value: map === null ? 0 : 1 },
      // The size table row of the icon: its share of the face height, smallest, and largest side.
      rwIconSize: { value: [icon.share, icon.smallest, icon.largest] },
      // Its left edge and its gap above the face bottom, on the face of width `FACE_WIDTH`.
      rwIconPlace: { value: [ICON_X0, NAME_ZONE_LINE_GAP, FACE_WIDTH] },
      rwIconColour: { value: srgbHexToLinear(CATEGORY_ICON_COLOUR) },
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

/** The material of a Kind_Tag plate with `lines` border lines: 1 (Generic) or 2 (Storage). */
export function createKindTagMaterial(lines: 1 | 2): Material {
  return new ShaderMaterial({
    uniforms: {
      inset: { value: KIND_TAG_BORDER_INSET },
      lineWidth: { value: KIND_TAG_BORDER_WIDTH },
      lineGap: { value: KIND_TAG_DOUBLE_BORDER_GAP },
      lines: { value: lines },
    },
    vertexShader: INSTANCED_VERTEX_SHADER,
    fragmentShader: KIND_TAG_FRAGMENT_SHADER,
    side: FrontSide,
  });
}

/** The face variant of a Sealed_Unit: the Resource_Category of its provider type. */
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

/**
 * The material of the Resource_Category_Icon of a Sealed_Unit front whose shape variant is
 * `variant` (the Resource_Category, or "" for `other`): the icon's mask on the unit quad in
 * `CATEGORY_ICON_COLOUR`, cut at half coverage so it stays in the opaque pass (hall-polish
 * Requirement 33, criterion 3; task 60.2). Undefined where the icon cannot be rasterized, as
 * without a 2D canvas.
 */
export function createCategoryIconMaterial(variant: string): Material | undefined {
  const map = iconTexture(categoryOfVariant(variant));
  if (map === null) return undefined;
  return new MeshBasicMaterial({
    color: CATEGORY_ICON_COLOUR,
    map,
    alphaTest: 0.5,
    side: FrontSide,
  });
}

/** The three.js part of the Generic client part. */
export const GENERIC_THREE_PART: ThreeAppearancePart = {
  extension: GENERIC_EXTENSION_NAME,
  faceStyles: { [GENERIC_FACE_STYLE]: createGenericFaceMaterial },
  faceVariant: genericFaceVariant,
  categoryIcons: { [GENERIC_FACE_STYLE]: createCategoryIconMaterial },
  markerPatterns: {
    [GENERIC_KIND_TAG.pattern]: () => createKindTagMaterial(1),
    [STORAGE_KIND_TAG.pattern]: () => createKindTagMaterial(2),
  },
};
