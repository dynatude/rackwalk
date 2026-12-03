// The decoration layer of the Hall_Renderer: the room around the Racks (hall-polish tasks.md,
// task 13.2; design choices 7 and 12; Requirement 1, criterion 6; Requirement 5, criteria 1 to 7;
// Requirement 6, criterion 1; Requirement 9, criterion 9). Impure: creates three.js objects. The
// instance data comes from `HallGeometry.decoration` (`geometry/place-hall.ts`) through the pure
// builders of this module, and the colours from `HALL_COLOURS` and `HALL_TEXT_COLOURS`.
//
// Draw calls:
// - The floor: one instanced quad per 0.6 m floor tile, split where a Cold_Aisle or Hot_Aisle edge
//   crosses a tile, so each piece takes one tint: the plain floor tile, the cool Cold_Aisle tint,
//   or the warm Hot_Aisle tint. The joints are drawn in the fragment shader from their coverage of
//   each pixel, from the tile grid in world coordinates, so they run on across the split pieces
//   and fade to the average colour where a joint is narrower than a pixel (Requirement 9,
//   criterion 9). The Cold_Aisle pieces carry a grid of round holes, drawn from coverage in the
//   same way and switched as a whole by the `perforation` uniform, which the Reduced_Detail_Mode
//   turns off (`setPerforation`, task 14.4). The floor takes the pools of light, the contact
//   shadows, and the sheen of `lighting.ts` (`rwFloorLight`). The static hall draws no floor slab
//   and no aisle strips, so the floor is drawn once.
// - The walls, the door, the Cooling_Units, and the aisle sign plates: one instanced unit box,
//   shaded per face by `BASE_FACE_SHADES`. During the Arrival_Transition (task 21.3),
//   `setDoorOpen` cuts the near wall around the doorway (its left part in place of the wall, its
//   right part and the lintel in two spare instances) and slides the door aside (`doorwayBoxes`).
// - The ceiling: one box of its own, so that the Overhead_View can leave it out (Requirement 5,
//   criterion 12): `setOverheadView`, set at each frame from `overheadView`, hides it and the
//   Light_Fixtures while the camera looks down from above (task 19.12).
// - The Light_Fixtures: one instanced box in an emissive material, the fixture colour without
//   face shades, so the Reduced_Detail_Mode and the Overhead_View can treat them apart.
// - The aisle signs' text: the Bold and Medium `TextQuads` of a `WeightedTextQuads`. The Row signs,
//   on the Cooling_Units' end faces, are drawn by the static hall (`renderer/static-hall.ts`).
// - The outlines of the Free_Rack_Positions (hall-polish task 53.3; Requirement 44, criteria 5
//   and 6; design choice 48): one instanced floor quad per `Decoration.freeRackPositions` entry,
//   `FREE_RACK_OUTLINE_LIFT` above the floor, widened in the vertex shader by 1.5 pixel footprints
//   as the block-mark strips are. The fragment shader draws a band `FREE_RACK_OUTLINE_WIDTH` wide,
//   `FREE_RACK_OUTLINE_INSET` inside the footprint, from its coverage of each pixel, in
//   `HALL_COLOURS.freeRackOutline` under the top shade and the floor's light terms, so it fades to
//   the floor where it is narrower than a pixel. Transparent without depth writes; kept in the
//   Reduced_Detail_Mode and the Overhead_View.
//
// Decoration takes no pick, tooltip, highlight, or focus (Requirement 1, criterion 6): picks are
// CPU ray tests against the hall geometry (`navigation/pick.ts`), which never read Decoration, and
// every mesh of this layer also has an empty `raycast` and `userData.rwDecoration`, so no three.js
// ray test hits it either.
import {
  BoxGeometry,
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
} from "three";
import {
  type AisleSign,
  type Decoration,
  FLOOR_JOINT_WIDTH,
  FLOOR_TILE_SIZE,
  type HallGeometry,
} from "../geometry/place-hall.js";
import { add3, type PlaneRect, type Rect, rect, scale3, vec3 } from "../geometry/vec.js";
import { HALL_COLOURS, HALL_TEXT_COLOURS } from "../overlays/palette.js";
import {
  type ReducedDetailRow,
  type RenderSettings,
  rowReduced,
} from "../render-model/draw-set.js";
import { FREE_RACK_OUTLINE_INSET, FREE_RACK_OUTLINE_WIDTH } from "../render-model/floor-marks.js";
import { BASE_FACE_SHADES } from "../render-model/shading.js";
import {
  type BoxInstance,
  boxBetween,
  boxMatrices,
  fitTextHeight,
  LABEL_OFFSET,
  linearColours,
  plexBoldMeasure,
  type TextMeasure,
} from "../render-model/static-hall.js";
import { AISLE_SIGN_ZONE_LABEL_EM_HEIGHT, fitAisleZoneLabel } from "../render-model/zone-label.js";
import { type GlyphAtlases, WeightedTextQuads } from "./glyph-atlas.js";
import { layoutText, srgbHexToLinear, type TextLabel } from "./glyph-layout.js";
import type { FrameContext, RenderLayer } from "./hall-renderer.js";
import {
  LIGHTING,
  LIGHTING_FRAGMENT_GLSL,
  setFixtureLight,
  setLightingStrength,
  withHallLighting,
} from "./lighting.js";
import { BASE_FACE_SHADE_GLSL } from "./static-hall.js";

// ---- Dimensions ---------------------------------------------------------------------------------

/** The thickness of the ceiling slab, above its height. */
export const CEILING_THICKNESS = 0.05;
/** The thickness of an aisle sign plate, behind its face. */
export const AISLE_SIGN_PLATE_THICKNESS = 0.01;
/** The em height of the aisle sign title, "Cold aisle" or "Hot aisle", in Bold. */
export const AISLE_SIGN_TITLE_EM_HEIGHT = 0.11;
/**
 * The em height of the Zone_Label line below the title, where it fits (hall-polish Requirement 41,
 * criteria 4 and 5).
 */
export const AISLE_SIGN_ZONE_EM_HEIGHT = AISLE_SIGN_ZONE_LABEL_EM_HEIGHT;
/** The em height of the line that names the Rows on both sides (Requirement 41, criterion 4). */
export const AISLE_SIGN_ROWS_EM_HEIGHT = 0.07;
/** The margin of the sign text at each edge of the plate. */
export const AISLE_SIGN_MARGIN = 0.03;
/** The margin of the Zone_Label at each side of the plate (Requirement 41, criterion 5). */
export const AISLE_SIGN_ZONE_SIDE_MARGIN = 0.02;
/** The share of a tile's colour that its joints keep. */
export const FLOOR_JOINT_SHADE = 0.5;
/** The share of a Cold_Aisle tile's colour that its holes keep. */
export const PERFORATION_HOLE_SHADE = 0.35;
/** The unperforated border of a Cold_Aisle tile, inside its joints. */
export const PERFORATION_MARGIN = 0.03;
/** The pitch of the hole grid: 12 holes across the 0.54 m inside the border of a 0.6 m tile. */
export const PERFORATION_PITCH = 0.045;
export const PERFORATION_HOLE_RADIUS = 0.011;
// The outline band's width and inset live in `render-model/floor-marks.ts`, which the Legend
// reads too; re-exported so every import is unchanged.
export { FREE_RACK_OUTLINE_INSET, FREE_RACK_OUTLINE_WIDTH };
/** The height of the Free_Rack_Position outlines above the floor, in metres. */
export const FREE_RACK_OUTLINE_LIFT = 0.002;
/** The margin by which each outline quad reaches beyond its footprint, in metres. */
export const FREE_RACK_OUTLINE_AA_MARGIN = 0.05;
/** The drawing buffer height where a frame does not give one. */
const DEFAULT_VIEWPORT_HEIGHT = 1080;

// ---- Pure instance data -------------------------------------------------------------------------

/** One floor tile, or the part of one on one side of a Cold_Aisle or Hot_Aisle edge. */
export interface FloorTileInstance {
  rect: Rect;
  /** The `#rrggbb` tile colour: the plain floor tile, or the Cold_Aisle or Hot_Aisle tint. */
  color: string;
  /** Whether the piece lies in a Cold_Aisle and carries the perforation. */
  perforated: boolean;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;
}

function contains(r: Rect, x: number, z: number): boolean {
  return x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;
}

/** The sorted cuts of [lo, hi]: its ends and every edge strictly inside it. */
function cuts(lo: number, hi: number, edges: readonly number[]): number[] {
  const inside = edges.filter((e) => e > lo && e < hi);
  return [...new Set([lo, ...inside, hi])].sort((a, b) => a - b);
}

/**
 * The floor tiles of `decoration` (Requirement 5, criteria 1 to 3): square tiles of
 * `floor.tileSize` from the floor's corner at `minX`, `minZ`, cut at the floor's far edges, and
 * split at each Cold_Aisle and Hot_Aisle edge that crosses a tile, so each piece lies wholly inside
 * one aisle or outside every aisle. Pure.
 */
export function floorTileInstances(decoration: Decoration): FloorTileInstance[] {
  const { rect: f, tileSize: s } = decoration.floor;
  const out: FloorTileInstance[] = [];
  if (!(s > 0) || f.maxX <= f.minX || f.maxZ <= f.minZ) return out;
  const nx = Math.ceil((f.maxX - f.minX) / s - 1e-9);
  const nz = Math.ceil((f.maxZ - f.minZ) / s - 1e-9);
  const aisles = decoration.temperatureAisles;
  const piece = (r: Rect): FloorTileInstance => {
    const cx = (r.minX + r.maxX) / 2;
    const cz = (r.minZ + r.maxZ) / 2;
    const aisle = aisles.find((a) => contains(a.rect, cx, cz));
    if (aisle === undefined) return { rect: r, color: HALL_COLOURS.floorTile, perforated: false };
    return aisle.kind === "cold"
      ? { rect: r, color: HALL_COLOURS.coldAisle, perforated: aisle.pattern === "perforated" }
      : { rect: r, color: HALL_COLOURS.hotAisle, perforated: false };
  };
  for (let j = 0; j < nz; j += 1) {
    const z0 = f.minZ + j * s;
    const z1 = Math.min(f.minZ + (j + 1) * s, f.maxZ);
    const band = aisles.filter((a) => a.rect.minZ < z1 && a.rect.maxZ > z0);
    for (let i = 0; i < nx; i += 1) {
      const x0 = f.minX + i * s;
      const x1 = Math.min(f.minX + (i + 1) * s, f.maxX);
      const tile = rect(x0, z0, x1, z1);
      const crossing = band.filter((a) => overlaps(a.rect, tile));
      if (crossing.length === 0) {
        out.push(piece(tile));
        continue;
      }
      const xs = cuts(
        x0,
        x1,
        crossing.flatMap((a) => [a.rect.minX, a.rect.maxX]),
      );
      const zs = cuts(
        z0,
        z1,
        crossing.flatMap((a) => [a.rect.minZ, a.rect.maxZ]),
      );
      for (let b = 0; b + 1 < zs.length; b += 1) {
        for (let a = 0; a + 1 < xs.length; a += 1) {
          out.push(
            piece(rect(xs[a] as number, zs[b] as number, xs[a + 1] as number, zs[b + 1] as number)),
          );
        }
      }
    }
  }
  return out;
}

/** The plate of an aisle sign, behind its face (Requirement 5, criterion 4). */
export function aisleSignPlate(face: PlaneRect): BoxInstance {
  const t = AISLE_SIGN_PLATE_THICKNESS;
  const abs = (v: { x: number; y: number; z: number }) =>
    vec3(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z));
  return {
    center: add3(face.center, scale3(face.normal, -t / 2)),
    size: add3(
      add3(scale3(abs(face.normal), t), scale3(abs(face.right), face.width)),
      scale3(abs(face.up), face.height),
    ),
    color: HALL_COLOURS.aisleSign,
  };
}

/**
 * The opaque Decoration boxes but the ceiling and the Light_Fixtures: the four walls, the door,
 * the Cooling_Units, and the aisle sign plates. Pure.
 */
export function decorationBoxes(decoration: Decoration): BoxInstance[] {
  return [
    ...decoration.walls.map((w) => boxBetween(w.min, w.max, HALL_COLOURS.wall)),
    boxBetween(decoration.door.box.min, decoration.door.box.max, HALL_COLOURS.door),
    ...decoration.coolingUnits.map((u) =>
      boxBetween(u.box.min, u.box.max, HALL_COLOURS.coolingUnit),
    ),
    ...decoration.aisleSigns.map((sign) => aisleSignPlate(sign.face)),
  ];
}

/** The index of the near wall in `decorationBoxes`, the wall that holds the door. */
export const NEAR_WALL_INDEX = 0;
/** The index of the door in `decorationBoxes`, after the four walls. */
export const DOOR_INDEX = 4;

/** The near wall with its doorway cut and the door slid open, for the Arrival_Transition. */
export interface DoorwayBoxes {
  /** The near wall left of the doorway, in place of the whole near wall. */
  left: BoxInstance;
  /** The near wall right of the doorway and the lintel above it, added to the boxes. */
  right: BoxInstance;
  lintel: BoxInstance;
  /** The door through the whole wall depth, slid `amount` door widths along the wall. */
  door: BoxInstance;
}

/**
 * The near wall cut around the door and the door slid open by `amount`, from 0 (closed, still in
 * the doorway) to 1 (one door width aside), for the Arrival_Transition (hall-polish Requirement
 * 10, criterion 6). The door then reaches through the wall, standing proud of both faces, so it
 * shows from behind the wall too. Pure.
 */
export function doorwayBoxes(decoration: Decoration, amount: number): DoorwayBoxes {
  const wall = decoration.walls[NEAR_WALL_INDEX];
  const { box } = decoration.door;
  const open = Math.min(1, Math.max(0, amount));
  const depth = box.max.z - wall.max.z;
  const shift = open * (box.max.x - box.min.x);
  return {
    left: boxBetween(wall.min, vec3(box.min.x, wall.max.y, wall.max.z), HALL_COLOURS.wall),
    right: boxBetween(vec3(box.max.x, wall.min.y, wall.min.z), wall.max, HALL_COLOURS.wall),
    lintel: boxBetween(
      vec3(box.min.x, box.max.y, wall.min.z),
      vec3(box.max.x, wall.max.y, wall.max.z),
      HALL_COLOURS.wall,
    ),
    door: boxBetween(
      vec3(box.min.x + shift, box.min.y, wall.min.z - depth),
      vec3(box.max.x + shift, box.max.y, box.max.z),
      HALL_COLOURS.door,
    ),
  };
}

/** The ceiling slab over the whole floor, its lower face at the ceiling height (Req 5.5). */
export function ceilingBox(decoration: Decoration): BoxInstance {
  const { rect: r, height } = decoration.ceiling;
  return boxBetween(
    vec3(r.minX, height, r.minZ),
    vec3(r.maxX, height + CEILING_THICKNESS, r.maxZ),
    HALL_COLOURS.ceiling,
  );
}

/** The Light_Fixture strips (Requirement 6, criterion 1). Pure. */
export function lightFixtureBoxes(decoration: Decoration): BoxInstance[] {
  return decoration.lightFixtures.map((l) =>
    boxBetween(l.box.min, l.box.max, HALL_COLOURS.lightFixture),
  );
}

/**
 * The footprints whose outlines the layer draws: one per Free_Rack_Position, in the order of
 * `Decoration.freeRackPositions` (hall-polish Requirement 44, criterion 5). Pure.
 */
export function freeRackOutlineRects(decoration: Decoration): Rect[] {
  return decoration.freeRackPositions.map((p) => p.footprint);
}

/**
 * The three lines of an aisle sign (Requirement 5, criterion 4; hall-polish Requirement 41,
 * criteria 4 and 5): "Cold aisle" or "Hot aisle" in Bold at `AISLE_SIGN_TITLE_EM_HEIGHT`, then the
 * Zone_Label of the Rows on both sides, once, at `AISLE_SIGN_ZONE_EM_HEIGHT` (down to 50 mm, then
 * cut at its start, within `AISLE_SIGN_ZONE_SIDE_MARGIN` of each side), then the Short_Row_Names
 * of those Rows at `AISLE_SIGN_ROWS_EM_HEIGHT`, each centred on the plate; the title and the
 * Short_Row_Names shrink to fit within the margins.
 */
export function aisleSignLabels(sign: AisleSign, measure: TextMeasure): TextLabel[] {
  const { face } = sign;
  const width = face.width - 2 * AISLE_SIGN_MARGIN;
  const inner = face.height - 2 * AISLE_SIGN_MARGIN;
  const slots = [AISLE_SIGN_TITLE_EM_HEIGHT, AISLE_SIGN_ZONE_EM_HEIGHT, AISLE_SIGN_ROWS_EM_HEIGHT];
  const gap = Math.max(0, (inner - slots.reduce((s, h) => s + h, 0)) / (slots.length + 1));
  const titleRise = inner / 2 - gap - AISLE_SIGN_TITLE_EM_HEIGHT / 2;
  const zoneRise = titleRise - AISLE_SIGN_TITLE_EM_HEIGHT / 2 - gap - AISLE_SIGN_ZONE_EM_HEIGHT / 2;
  const rowsRise = -inner / 2 + gap + AISLE_SIGN_ROWS_EM_HEIGHT / 2;
  const zone = fitAisleZoneLabel(
    sign.zoneLabel,
    measure,
    face.width - 2 * AISLE_SIGN_ZONE_SIDE_MARGIN,
  );
  const frame = (rise: number): TextLabel["frame"] => ({
    center: add3(add3(face.center, scale3(face.up, rise)), scale3(face.normal, LABEL_OFFSET)),
    right: face.right,
    up: face.up,
    normal: face.normal,
  });
  const rows = `${sign.rowNames[0]} / ${sign.rowNames[1]}`;
  return [
    {
      text: sign.title,
      frame: frame(titleRise),
      height: fitTextHeight(plexBoldMeasure, sign.title, AISLE_SIGN_TITLE_EM_HEIGHT, width),
      color: HALL_TEXT_COLOURS.aisleSign,
      weight: "bold",
    },
    {
      text: zone.text,
      frame: frame(zoneRise),
      height: zone.height,
      color: HALL_TEXT_COLOURS.aisleSign,
    },
    {
      text: rows,
      frame: frame(rowsRise),
      height: fitTextHeight(measure, rows, AISLE_SIGN_ROWS_EM_HEIGHT, width),
      color: HALL_TEXT_COLOURS.aisleSign,
    },
  ];
}

// ---- Shaders ------------------------------------------------------------------------------------

const glsl = (n: number) => n.toFixed(4);

// The floor tile pieces: each instance is a quad over its rectangle on the floor plane.
const FLOOR_VERTEX_SHADER = /* glsl */ `
attribute vec4 tileRect;
attribute vec3 tileColor;
attribute float tilePerforated;
varying vec3 vWorld;
varying vec3 vColor;
varying float vPerforated;
void main() {
  // The unit quad's x runs along world x and its y along world -z, so the quad faces up.
  vec3 world = vec3(
    mix(tileRect.x, tileRect.z, position.x + 0.5),
    0.0,
    mix(tileRect.w, tileRect.y, position.y + 0.5)
  );
  vWorld = world;
  vColor = tileColor;
  vPerforated = tilePerforated;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

const FLOOR_FRAGMENT_SHADER = /* glsl */ `
${LIGHTING_FRAGMENT_GLSL}
uniform vec2 floorOrigin;
uniform float tileSize;
uniform float jointWidth;
uniform float perforation;
varying vec3 vWorld;
varying vec3 vColor;
varying float vPerforated;

// The integral from 0 of a unit-period pulse train whose pulses, \`j\` wide, are centred on the
// integers: the joints in tile units.
float rwJointIntegral(float x, float j) {
  float y = x + 0.5 * j;
  return floor(y) * j + min(fract(y), j);
}

// The share of the pixel footprint \`w\` wide around \`x\` that the joints cover.
float rwJointCoverage(float x, float w, float j) {
  float fw = max(w, 1e-6);
  return clamp((rwJointIntegral(x + 0.5 * fw, j) - rwJointIntegral(x - 0.5 * fw, j)) / fw, 0.0, 1.0);
}

// The share of the pixel that the holes of a Cold_Aisle tile cover at the tile point \`p\` (metres
// from the tile corner), with \`fw\` metres per pixel: sharp near, the average far.
float rwHoleCoverage(vec2 p, float fw) {
  float pitch = ${glsl(PERFORATION_PITCH)};
  float radius = ${glsl(PERFORATION_HOLE_RADIUS)};
  float margin = ${glsl(PERFORATION_MARGIN)};
  vec2 q = p - vec2(margin);
  float span = tileSize - 2.0 * margin;
  vec2 inside2 = smoothstep(-fw, fw, q) * (1.0 - smoothstep(span - fw, span + fw, q));
  float inside = inside2.x * inside2.y;
  float d = length(fract(q / pitch) - 0.5) * pitch - radius;
  float sharp = 1.0 - smoothstep(-fw, fw, d);
  float average = ${glsl(Math.PI * PERFORATION_HOLE_RADIUS ** 2)} / (pitch * pitch);
  return inside * mix(sharp, average, smoothstep(0.25 * pitch, 0.5 * pitch, fw));
}

void main() {
  vec2 u = (vWorld.xz - floorOrigin) / tileSize;
  vec2 fu = fwidth(u);
  float j = jointWidth / tileSize;
  float jx = rwJointCoverage(u.x, fu.x, j);
  float jz = rwJointCoverage(u.y, fu.y, j);
  float joint = jx + jz - jx * jz;
  vec3 colour = vColor;
  if (vPerforated > 0.5 && perforation > 0.5) {
    float holes = rwHoleCoverage(fract(u) * tileSize, max(fu.x, fu.y) * tileSize);
    colour = mix(colour, colour * ${glsl(PERFORATION_HOLE_SHADE)}, holes);
  }
  colour = mix(colour, vColor * ${glsl(FLOOR_JOINT_SHADE)}, joint);
  colour = min(colour * ${glsl(BASE_FACE_SHADES.py)}, vec3(1.0)) * rwFloorLight(vWorld);
  gl_FragColor = vec4(colour, 1.0);
#include <colorspace_fragment>
}
`;

// The Free_Rack_Position outlines: each quad corner moves outward until the quad covers every
// pixel that the outline touches (1.5 pixel footprints on the floor, stretched by the floor's
// slant to the view), as the block-mark strips do.
const OUTLINE_VERTEX_SHADER = /* glsl */ `
attribute vec4 outlineRect;
uniform float rwViewportHeight;
varying vec3 vWorld;
varying vec4 vRect;
void main() {
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vec4 clip = projectionMatrix * viewMatrix * world;
  vec3 toEye = isOrthographic
    ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])
    : normalize(cameraPosition - world.xyz);
  float pixel = 2.0 * abs(clip.w) / (abs(projectionMatrix[1][1]) * max(rwViewportHeight, 1.0));
  float grow = max(0.0, 1.5 * pixel / max(abs(toEye.y), 0.05) - ${glsl(FREE_RACK_OUTLINE_AA_MARGIN)});
  world.xz += sign(position.xz) * grow;
  vWorld = world.xyz;
  vRect = outlineRect;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const OUTLINE_FRAGMENT_SHADER = /* glsl */ `
${LIGHTING_FRAGMENT_GLSL}
uniform vec3 outlineColor;
varying vec3 vWorld;
varying vec4 vRect;

// The share of the pixel footprint \`w\` wide around \`x\` that the interval [a, b] covers.
float rwCover(float x, float w, float a, float b) {
  float h = 0.5 * max(w, 1e-6);
  return clamp((min(x + h, b) - max(x - h, a)) / (2.0 * h), 0.0, 1.0);
}

void main() {
  vec2 fw = fwidth(vWorld.xz);
  float inset = ${glsl(FREE_RACK_OUTLINE_INSET)};
  float band = ${glsl(FREE_RACK_OUTLINE_WIDTH)};
  // The outline's outer edge, inset from the footprint, and its inner edge.
  vec4 o = vRect + vec4(inset, inset, -inset, -inset);
  vec4 i = o + vec4(band, band, -band, -band);
  float x = vWorld.x;
  float z = vWorld.z;
  // The bands along z (at the x ends) and along x (at the z ends), each within the outline.
  float sides = (rwCover(x, fw.x, o.x, i.x) + rwCover(x, fw.x, i.z, o.z)) * rwCover(z, fw.y, i.y, i.w);
  float ends = (rwCover(z, fw.y, o.y, i.y) + rwCover(z, fw.y, i.w, o.w)) * rwCover(x, fw.x, o.x, o.z);
  float cover = clamp(sides + ends, 0.0, 1.0);
  if (cover < 0.004) discard;
  vec3 colour = min(outlineColor * ${glsl(BASE_FACE_SHADES.py)}, vec3(1.0)) * rwFloorLight(vWorld);
  gl_FragColor = vec4(colour, cover);
#include <colorspace_fragment>
}
`;

// The opaque Decoration boxes: the face shade of `BASE_FACE_SHADES` times the instance colour.
const BOX_VERTEX_SHADER = /* glsl */ `
${BASE_FACE_SHADE_GLSL}
varying vec3 vColor;
void main() {
  vColor = vec3(rwBaseFaceShade(normal));
#ifdef USE_INSTANCING_COLOR
  vColor *= instanceColor;
#endif
#ifdef USE_INSTANCING
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
#else
  vec4 world = modelMatrix * vec4(position, 1.0);
#endif
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const BOX_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 boxColor;
varying vec3 vColor;
void main() {
#ifdef USE_INSTANCING_COLOR
  gl_FragColor = vec4(min(vColor, vec3(1.0)), 1.0);
#else
  gl_FragColor = vec4(min(vColor * boxColor, vec3(1.0)), 1.0);
#endif
#include <colorspace_fragment>
}
`;

// The Light_Fixtures: emissive, one colour on every face, no face shade.
const FIXTURE_VERTEX_SHADER = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const FIXTURE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 fixtureColor;
void main() {
  gl_FragColor = vec4(fixtureColor, 1.0);
#include <colorspace_fragment>
}
`;

function linear(hex: string): Vector3 {
  const [r, g, b] = srgbHexToLinear(hex);
  return new Vector3(r, g, b);
}

/** Keeps every three.js ray test off a Decoration mesh (Requirement 1, criterion 6). */
function decorationMesh<M extends Mesh>(mesh: M): M {
  mesh.raycast = () => {};
  mesh.userData.rwDecoration = true;
  // The Decoration spreads over the whole Data_Hall, so a bounding sphere would rarely cull it.
  mesh.frustumCulled = false;
  return mesh;
}

// ---- The layer ----------------------------------------------------------------------------------

export interface DecorationLayerOptions {
  /** The scene that the layer's objects join, normally `HallRenderer.scene`. */
  scene: Object3D;
  /** The shared Medium and Bold glyph atlases, `HallRenderer.atlases`. */
  glyphs: GlyphAtlases;
  /** The bench-only Reduced_Detail rows of the frame (`RenderSettings.reducedRows`); absent: none. */
  renderSettings?(): Pick<RenderSettings, "reducedRows">;
  /**
   * Whether the Overhead_View is active (`NavigationController.overheadView`); absent: never.
   * While it is, the ceiling and the Light_Fixtures are not drawn (Requirement 5, criterion 12).
   */
  overheadView?(): boolean;
  /**
   * How far the door is open, 0 to 1 (`NavigationController.doorOpen`), read at each frame for
   * `setDoorOpen`; absent: always closed.
   */
  doorOpen?(): number;
}

/** The instances that the doorway adds to the Decoration boxes: the right wall part and the lintel. */
const DOORWAY_SPARE_INSTANCES = 2;

export class DecorationLayer implements RenderLayer {
  readonly object = new Group();
  readonly #options: DecorationLayerOptions;
  readonly #quad = new PlaneGeometry(1, 1);
  readonly #boxGeometry = new BoxGeometry(1, 1, 1);
  /** 1 draws the Cold_Aisle perforation, 0 leaves it out (the Reduced_Detail_Mode, task 14.4). */
  readonly #perforation: IUniform<number> = { value: 1 };
  readonly #floorOrigin: IUniform<Vector2> = { value: new Vector2() };
  readonly #tileSize: IUniform<number> = { value: FLOOR_TILE_SIZE };
  readonly #jointWidth: IUniform<number> = { value: FLOOR_JOINT_WIDTH };
  readonly #floorMaterial: ShaderMaterial;
  readonly #boxMaterial: ShaderMaterial;
  readonly #ceilingMaterial: ShaderMaterial;
  readonly #fixtureMaterial: ShaderMaterial;
  readonly #outlineMaterial: ShaderMaterial;
  readonly #viewportHeight: IUniform<number> = { value: DEFAULT_VIEWPORT_HEIGHT };
  /** The Free_Rack_Position outlines of the built hall, or null where it has none. */
  #outlines: InstancedMesh | null = null;
  /** The aisle sign lines. */
  readonly #text: WeightedTextQuads;
  #floor: Mesh | null = null;
  #boxes: InstancedMesh | null = null;
  #ceiling: Mesh | null = null;
  #fixtures: InstancedMesh | null = null;
  /** Whether the Overhead_View leaves out the ceiling and the Light_Fixtures. */
  #overhead = false;
  /** How far the door is open (`setDoorOpen`). */
  #doorOpen = 0;
  /** The Decoration of the built hall and its boxes as `decorationBoxes` gives them. */
  #decoration: Decoration | null = null;
  #baseBoxes: BoxInstance[] = [];

  constructor(options: DecorationLayerOptions) {
    this.#options = options;
    this.#floorMaterial = withHallLighting(
      new ShaderMaterial({
        name: "decoration-floor",
        uniforms: {
          ...LIGHTING.uniforms,
          floorOrigin: this.#floorOrigin,
          tileSize: this.#tileSize,
          jointWidth: this.#jointWidth,
          perforation: this.#perforation,
        },
        vertexShader: FLOOR_VERTEX_SHADER,
        fragmentShader: FLOOR_FRAGMENT_SHADER,
      }),
    );
    this.#boxMaterial = withHallLighting(
      new ShaderMaterial({
        name: "decoration-box",
        uniforms: { boxColor: { value: new Vector3(1, 1, 1) } },
        vertexShader: BOX_VERTEX_SHADER,
        fragmentShader: BOX_FRAGMENT_SHADER,
      }),
    );
    this.#ceilingMaterial = withHallLighting(
      new ShaderMaterial({
        name: "decoration-ceiling",
        uniforms: { boxColor: { value: linear(HALL_COLOURS.ceiling) } },
        vertexShader: BOX_VERTEX_SHADER,
        fragmentShader: BOX_FRAGMENT_SHADER,
      }),
    );
    this.#fixtureMaterial = withHallLighting(
      new ShaderMaterial({
        name: "decoration-light-fixture",
        uniforms: { fixtureColor: { value: linear(HALL_COLOURS.lightFixture) } },
        vertexShader: FIXTURE_VERTEX_SHADER,
        fragmentShader: FIXTURE_FRAGMENT_SHADER,
      }),
    );
    this.#outlineMaterial = withHallLighting(
      new ShaderMaterial({
        name: "decoration-free-rack-outline",
        uniforms: {
          ...LIGHTING.uniforms,
          outlineColor: { value: linear(HALL_COLOURS.freeRackOutline) },
          rwViewportHeight: this.#viewportHeight,
        },
        vertexShader: OUTLINE_VERTEX_SHADER,
        fragmentShader: OUTLINE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.#text = new WeightedTextQuads(options.glyphs, 512);
    this.object.add(this.#text.object);
    options.scene.add(this.object);
  }

  /** Builds the Decoration of `geometry`, or clears it for `null`. */
  setHall(geometry: HallGeometry | null): void {
    this.#clear();
    if (geometry === null) {
      this.#text.setLabels([]);
      return;
    }
    const { decoration } = geometry;
    const { floor } = decoration;
    this.#floorOrigin.value.set(floor.rect.minX, floor.rect.minZ);
    this.#tileSize.value = floor.tileSize;
    this.#jointWidth.value = floor.jointWidth;
    this.#floor = this.#createFloor(floorTileInstances(decoration));
    this.#decoration = decoration;
    this.#baseBoxes = decorationBoxes(decoration);
    this.#boxes = this.#createBoxes(this.#baseBoxes, this.#boxMaterial, DOORWAY_SPARE_INSTANCES);
    this.#applyDoor();
    this.#ceiling = this.#createCeiling(ceilingBox(decoration));
    this.#fixtures = this.#createBoxes(lightFixtureBoxes(decoration), this.#fixtureMaterial);
    this.object.add(this.#floor, this.#boxes, this.#ceiling, this.#fixtures);
    const outlines = freeRackOutlineRects(decoration);
    if (outlines.length > 0) {
      this.#outlines = this.#createOutlines(outlines);
      this.object.add(this.#outlines);
    }
    this.setOverheadView(this.#overhead);
    const { layout } = this.#options.glyphs.medium;
    const measure: TextMeasure = (text, height) => layoutText(layout, text, height).width;
    this.#text.setLabels(decoration.aisleSigns.flatMap((sign) => aisleSignLabels(sign, measure)));
  }

  /** Draws the Cold_Aisle perforation (`true`, the default) or leaves it out. */
  setPerforation(on: boolean): void {
    this.#perforation.value = on ? 1 : 0;
  }

  /** The meshes of the layer, for the tests: every one takes no pick. */
  get meshes(): readonly Mesh[] {
    return [this.#floor, this.#boxes, this.#ceiling, this.#fixtures, this.#outlines].filter(
      (m): m is Mesh => m !== null,
    );
  }

  /**
   * Applies the rows of the Reduced_Detail_Mode table that the hall's lighting and floor take
   * (hall-polish Requirement 27, criterion 6; design choice 27): the `LIGHTING` block at 0, the
   * Light_Fixtures as unlit strips, and the Cold_Aisle perforation left out. While the
   * Overhead_View is active, the ceiling and Light_Fixture meshes are not drawn; the pools of light
   * and the floor sheen stay, because they come from the fixture positions in the geometry, not
   * from the meshes (design choice 7; Requirement 5, criterion 12).
   */
  update(frame: FrameContext): void {
    this.#viewportHeight.value = frame.viewportHeight ?? DEFAULT_VIEWPORT_HEIGHT;
    const settings = this.#options.renderSettings?.();
    const reduced = (row: ReducedDetailRow): boolean =>
      rowReduced(frame.reducedDetail, settings, row);
    setLightingStrength(reduced("lighting") ? 0 : 1);
    setFixtureLight(!reduced("lightFixtures"));
    this.setPerforation(!reduced("perforation"));
    this.setOverheadView(this.#options.overheadView?.() === true);
    this.setDoorOpen(this.#options.doorOpen?.() ?? 0);
  }

  /**
   * Opens the door by `amount`, from 0 to 1, during the Arrival_Transition (hall-polish
   * Requirement 10, criterion 6): above 0 the near wall is cut around the doorway and the door
   * slides `amount` door widths aside (`doorwayBoxes`); 0 restores the closed door in the solid
   * wall. A non-finite amount counts as 0.
   */
  setDoorOpen(amount: number): void {
    const open = Number.isFinite(amount) ? Math.min(1, Math.max(0, amount)) : 0;
    if (open === this.#doorOpen) return;
    this.#doorOpen = open;
    this.#applyDoor();
  }

  /** How far the door is open, 0 to 1. */
  get doorOpen(): number {
    return this.#doorOpen;
  }

  /** Writes the near wall, the door, and the doorway instances for the current `#doorOpen`. */
  #applyDoor(): void {
    const mesh = this.#boxes;
    const decoration = this.#decoration;
    const base = this.#baseBoxes;
    const wall = base[NEAR_WALL_INDEX];
    const door = base[DOOR_INDEX];
    if (mesh === null || decoration === null || wall === undefined || door === undefined) return;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    if (this.#doorOpen <= 0) {
      matrices.set(boxMatrices([wall]), NEAR_WALL_INDEX * 16);
      matrices.set(boxMatrices([door]), DOOR_INDEX * 16);
      mesh.count = base.length;
    } else {
      const cut = doorwayBoxes(decoration, this.#doorOpen);
      matrices.set(boxMatrices([cut.left]), NEAR_WALL_INDEX * 16);
      matrices.set(boxMatrices([cut.door]), DOOR_INDEX * 16);
      matrices.set(boxMatrices([cut.right, cut.lintel]), base.length * 16);
      const colors = mesh.instanceColor?.array as Float32Array | undefined;
      colors?.set(linearColours([cut.right.color, cut.lintel.color]), base.length * 3);
      if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
      mesh.count = base.length + DOORWAY_SPARE_INSTANCES;
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** Leaves out the ceiling and the Light_Fixtures (`true`) or draws them (Req 5.12). */
  setOverheadView(on: boolean): void {
    this.#overhead = on;
    if (this.#ceiling !== null) this.#ceiling.visible = !on;
    if (this.#fixtures !== null) this.#fixtures.visible = !on;
  }

  dispose(): void {
    this.#clear();
    this.#options.scene.remove(this.object);
    this.object.remove(this.#text.object);
    this.#text.dispose();
    this.#quad.dispose();
    this.#boxGeometry.dispose();
    this.#floorMaterial.dispose();
    this.#boxMaterial.dispose();
    this.#ceilingMaterial.dispose();
    this.#fixtureMaterial.dispose();
    this.#outlineMaterial.dispose();
  }

  /** The mesh of the Free_Rack_Position outlines, one instance per position; null for none. */
  get freeRackOutlines(): InstancedMesh | null {
    return this.#outlines;
  }

  #createOutlines(rects: readonly Rect[]): InstancedMesh {
    const count = rects.length;
    // A horizontal unit quad facing up, as the block-mark strips use.
    const geometry = this.#quad.clone();
    geometry.rotateX(-Math.PI / 2);
    const data = new Float32Array(count * 4);
    const mesh = new InstancedMesh(geometry, this.#outlineMaterial, count);
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const m = FREE_RACK_OUTLINE_AA_MARGIN;
    rects.forEach((r, i) => {
      data.set([r.minX, r.minZ, r.maxX, r.maxZ], i * 4);
      // Column-major: scale x and z, translate to the footprint centre at the lift.
      matrices.set(
        [
          r.maxX - r.minX + 2 * m,
          0,
          0,
          0,
          0,
          1,
          0,
          0,
          0,
          0,
          r.maxZ - r.minZ + 2 * m,
          0,
          (r.minX + r.maxX) / 2,
          FREE_RACK_OUTLINE_LIFT,
          (r.minZ + r.maxZ) / 2,
          1,
        ],
        i * 16,
      );
    });
    geometry.setAttribute("outlineRect", new InstancedBufferAttribute(data, 4));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = "decoration-free-rack-outlines";
    return decorationMesh(mesh);
  }

  #createFloor(tiles: readonly FloorTileInstance[]): Mesh {
    const count = tiles.length;
    const rects = new Float32Array(Math.max(1, count) * 4);
    const perforated = new Float32Array(Math.max(1, count));
    tiles.forEach((t, i) => {
      rects.set([t.rect.minX, t.rect.minZ, t.rect.maxX, t.rect.maxZ], i * 4);
      perforated[i] = t.perforated ? 1 : 0;
    });
    const colors = new Float32Array(Math.max(1, count) * 3);
    colors.set(linearColours(tiles.map((t) => t.color)));
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(this.#quad.index);
    geometry.setAttribute("position", this.#quad.getAttribute("position"));
    geometry.setAttribute("tileRect", new InstancedBufferAttribute(rects, 4));
    geometry.setAttribute("tileColor", new InstancedBufferAttribute(colors, 3));
    geometry.setAttribute("tilePerforated", new InstancedBufferAttribute(perforated, 1));
    geometry.instanceCount = count;
    return decorationMesh(new Mesh(geometry, this.#floorMaterial));
  }

  /** The instanced boxes, with room for `spare` more instances than `boxes` holds. */
  #createBoxes(boxes: readonly BoxInstance[], material: ShaderMaterial, spare = 0): InstancedMesh {
    const count = boxes.length;
    const capacity = Math.max(1, count + spare);
    const mesh = new InstancedMesh(this.#boxGeometry, material, capacity);
    (mesh.instanceMatrix.array as Float32Array).set(boxMatrices(boxes));
    if (material === this.#boxMaterial) {
      const colors = new Float32Array(capacity * 3);
      colors.set(linearColours(boxes.map((box) => box.color)));
      mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
    }
    mesh.count = count;
    return decorationMesh(mesh);
  }

  #createCeiling(box: BoxInstance): Mesh {
    const mesh = new Mesh(this.#boxGeometry, this.#ceilingMaterial);
    mesh.position.set(box.center.x, box.center.y, box.center.z);
    mesh.scale.set(box.size.x, box.size.y, box.size.z);
    return decorationMesh(mesh);
  }

  #clear(): void {
    for (const mesh of [this.#boxes, this.#fixtures]) {
      if (mesh === null) continue;
      this.object.remove(mesh);
      mesh.dispose();
    }
    if (this.#floor !== null) {
      this.object.remove(this.#floor);
      // This also frees the GPU copies of the shared quad attributes; the next floor uploads them.
      this.#floor.geometry.dispose();
    }
    if (this.#ceiling !== null) this.object.remove(this.#ceiling);
    if (this.#outlines !== null) {
      this.object.remove(this.#outlines);
      this.#outlines.geometry.dispose();
      this.#outlines.dispose();
      this.#outlines = null;
    }
    this.#floor = null;
    this.#boxes = null;
    this.#decoration = null;
    this.#baseBoxes = [];
    this.#ceiling = null;
    this.#fixtures = null;
  }
}
