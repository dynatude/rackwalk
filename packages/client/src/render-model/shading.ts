// The shading model of the Hall_View (hall-polish design.md, "The shading model and
// Base_Lighting", and design choice 15). Pure: no `three`, no DOM, no clock.
//
// Every contrast, colour difference, and fade criterion of hall-polish is measured on the output of
// this module. The fragment shaders compute the same values with the same exported constants, and
// these functions are the oracle that the properties test them against.
//
// - `onScreenColour` gives the sRGB colour that the canvas receives for a surface on one face of
//   a box under Base_Lighting: the face's shade of `BASE_FACE_SHADES` multiplies the surface's
//   linear RGB, each channel is clamped to 1, and the result is re-encoded to sRGB. Emissive
//   surfaces (Light_Fixtures, Status_LEDs, Rack_Beacon light bands, their glow) keep their own
//   colour on every face (Req 7.3, 7.4).
// - `onScreenContrast` is the WCAG ratio of `a11y/contrast.ts` over two `onScreenColour` results
//   (Req 2.3, 2.4).
// - `applyFog` is the exponential distance fog of decisions item 29 toward the fog colour of
//   `HALL_COLOURS`, mixed in linear light, at half strength for status lights (Req 5.10, 5.11).
// - `dimFactor` is the scale of a Dimmed_Item's linear RGB that brings its luminance to 35 percent
//   of its usual difference from the Rack_Frame front (Req 14.2; decisions item 52).

import { contrastRatio, parseHexColour } from "../a11y/contrast.js";
import { HALL_COLOURS } from "../overlays/palette.js";

/** One face of an axis-aligned box, by the direction of its outward normal. */
export type CubeFace = "px" | "nx" | "py" | "ny" | "pz" | "nz";

/** A face of a box, or `"emissive"` for a surface that gives off its own light. */
export type ShadedFace = CubeFace | "emissive";

/** A surface colour (an opaque sRGB hex colour) on one face. */
export interface ShadedSurface {
  readonly colour: string;
  readonly face: ShadedFace;
}

/**
 * The six faces in the order of the face groups of `three`'s `BoxGeometry`: +x, -x, +y, -y, +z,
 * -z. A renderer that shades a box per face group reads the shades in this order.
 */
export const CUBE_FACES: readonly CubeFace[] = ["px", "nx", "py", "ny", "pz", "nz"];

/**
 * The per-face multipliers of the unlit box, applied in linear light. The top (+y) is 1.9, the
 * faces along z (every Rack front and rear) 1.0, the sides along x 0.25, and the bottom (-y) 0.2.
 */
export const BASE_FACE_SHADES: Readonly<Record<CubeFace, number>> = {
  px: 0.25,
  nx: 0.25,
  py: 1.9,
  ny: 0.2,
  pz: 1.0,
  nz: 1.0,
};

/**
 * The exponential fog density, per metre: exp(-0.012 d) of a colour is kept (decisions item 29).
 * Measured for Property 10 (task 2.6): a surface keeps 69.8 percent at 30 m (45 to 90, Req 5.10)
 * and 48.7 percent at 60 m (at least 45). A Critical Rack_Beacon band (`#ff5c5c`, emissive, half
 * fog) against the fog colour `#1b1f24` has an On_Screen_Contrast of 5.47 at 0 m, 4.78 at 30 m,
 * 4.31 at 60 m, 3.90 at 100 m, 3.45 at 200 m, and 3.22 in the limit where it keeps half its
 * colour, so at least 3 at every distance (Req 5.11).
 */
export const FOG_DENSITY = 0.012;

/** The fraction of the usual fog that status lights take (Req 5.11). */
export const STATUS_LIGHT_FOG_STRENGTH = 0.5;

/** The fog colour, which is also the clear colour of the Hall_View (Req 5.10). */
export const FOG_COLOUR: string = HALL_COLOURS.fog;

/** The share of the usual luminance difference from the Rack_Frame that a Dimmed_Item keeps. */
export const DIM_CONTRAST_FRACTION = 0.35;

/** Linear-light RGB, each channel from 0 to 1. */
export interface LinearRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function linearizeChannel(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function encodeChannel(linear: number): string {
  const x = Math.min(1, Math.max(0, linear));
  const s = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(s * 255)
    .toString(16)
    .padStart(2, "0");
}

/** The linear-light RGB of an opaque hex colour (see `parseHexColour`). */
export function toLinearRgb(colour: string): LinearRgb {
  const { r, g, b } = parseHexColour(colour);
  return { r: linearizeChannel(r), g: linearizeChannel(g), b: linearizeChannel(b) };
}

/** The `#rrggbb` sRGB encoding of linear-light RGB, each channel clamped to 0..1. */
export function fromLinearRgb(rgb: LinearRgb): string {
  return `#${encodeChannel(rgb.r)}${encodeChannel(rgb.g)}${encodeChannel(rgb.b)}`;
}

/**
 * The sRGB colour that the canvas receives for `surface` on `face` under Base_Lighting. The shade
 * multiplies each linear channel, which is clamped to 1 and re-encoded. An emissive surface returns
 * its own colour on every face, normalized to lower-case `#rrggbb`.
 */
export function onScreenColour(surface: string, face: ShadedFace): string {
  const shade = face === "emissive" ? 1 : BASE_FACE_SHADES[face];
  const { r, g, b } = toLinearRgb(surface);
  return fromLinearRgb({ r: r * shade, g: g * shade, b: b * shade });
}

/** The On_Screen_Contrast of two surfaces under Base_Lighting: the WCAG ratio, from 1 to 21. */
export function onScreenContrast(a: ShadedSurface, b: ShadedSurface): number {
  return contrastRatio(onScreenColour(a.colour, a.face), onScreenColour(b.colour, b.face));
}

/**
 * The fraction of a surface's own colour that is kept at `distance` metres: exp(-FOG_DENSITY d),
 * or, for a status light (`half`), 1 - STATUS_LIGHT_FOG_STRENGTH × (1 - exp(-FOG_DENSITY d)).
 * A status light therefore keeps at least half of its colour at any distance.
 */
export function fogKeep(distance: number, half: boolean): number {
  if (!Number.isFinite(distance) || distance < 0) {
    throw new RangeError(`Fog distance ${distance} is not a finite distance of 0 or more`);
  }
  const keep = Math.exp(-FOG_DENSITY * distance);
  return half ? 1 - STATUS_LIGHT_FOG_STRENGTH * (1 - keep) : keep;
}

/**
 * The on-screen colour `surfaceHex` (an `onScreenColour` result) seen through the fog at
 * `distance` metres: mixed in linear light toward `FOG_COLOUR`, keeping `fogKeep(distance, half)`
 * of the surface's own colour. `half` is true for Status_LEDs, Rack_Beacon light bands, and their
 * glow (Req 5.11).
 */
export function applyFog(surfaceHex: string, distance: number, half: boolean): string {
  const k = fogKeep(distance, half);
  const s = toLinearRgb(surfaceHex);
  const f = toLinearRgb(FOG_COLOUR);
  return fromLinearRgb({
    r: k * s.r + (1 - k) * f.r,
    g: k * s.g + (1 - k) * f.g,
    b: k * s.b + (1 - k) * f.b,
  });
}

/**
 * The factor k that scales a Dimmed_Item's linear RGB, so that its relative luminance `Y` moves to
 * Y_f + 0.35 × (Y − Y_f), where `frameY` (Y_f) is the luminance of the front of its Rack_Frame:
 * k = (Y_f + 0.35 × (Y − Y_f)) / Y. One factor on all three channels keeps the hue. The caller
 * clamps k so that no linear channel exceeds 1 (design choice 15). A black item (Y = 0) cannot be
 * scaled toward the frame and gets k = 1.
 */
export function dimFactor(Y: number, frameY: number): number {
  if (!Number.isFinite(Y) || Y < 0 || Y > 1) {
    throw new RangeError(`Luminance ${Y} is not between 0 and 1`);
  }
  if (!Number.isFinite(frameY) || frameY < 0 || frameY > 1) {
    throw new RangeError(`Frame luminance ${frameY} is not between 0 and 1`);
  }
  if (Y === 0) return 1;
  return (frameY + DIM_CONTRAST_FRACTION * (Y - frameY)) / Y;
}
