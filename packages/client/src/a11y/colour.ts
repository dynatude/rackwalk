// CIELAB and the CIEDE2000 colour difference (hall-polish design.md, "Components and Interfaces";
// the Measurement conventions of requirements.md). Pure: no DOM, no `three`, no clock.
//
// `labOf` takes an opaque sRGB hex colour to linear light with the sRGB transfer function, then to
// CIE XYZ with the sRGB (D65) matrix, then to CIELAB relative to the D65 white. The white point is
// the sum of each matrix row, which is the D65 white of the sRGB standard (0.95047, 1, 1.08883) to
// the printed digits, so every neutral grey has a* = b* = 0 up to rounding.
//
// The CIELAB hue angle is atan2(b*, a*) over `labOf`'s result. A scaling of linear RGB by one
// factor scales X, Y, and Z by that factor and so scales a* and b* together, which keeps the hue
// angle (design choice 15, Property 23).
//
// `ciede2000` follows Sharma, Wu, and Dalal, "The CIEDE2000 Color-Difference Formula:
// Implementation Notes, Supplementary Test Data, and Mathematical Observations" (2005), with the
// parametric factors kL = kC = kH = 1. Its test pairs are in `colour.test.ts`.

import { parseHexColour } from "./contrast.js";

/** A colour in CIELAB under D65: lightness L* from 0 to 100, and the opponent axes a* and b*. */
export interface Lab {
  L: number;
  a: number;
  b: number;
}

// sRGB linear light to XYZ under D65 (IEC 61966-2-1, as tabulated by Lindbloom).
const M = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
] as const;

const WHITE_X = M[0][0] + M[0][1] + M[0][2];
const WHITE_Y = M[1][0] + M[1][1] + M[1][2];
const WHITE_Z = M[2][0] + M[2][1] + M[2][2];

const EPSILON = (6 / 29) ** 3;
const KAPPA_SLOPE = 1 / (3 * (6 / 29) ** 2);

function linearize(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function f(t: number): number {
  return t > EPSILON ? Math.cbrt(t) : t * KAPPA_SLOPE + 4 / 29;
}

/**
 * The CIELAB coordinates under D65 of an opaque hex colour, `#rgb` or `#rrggbb`. Throws a
 * `RangeError` for anything else (see `parseHexColour`).
 */
export function labOf(hex: string): Lab {
  const { r, g, b } = parseHexColour(hex);
  const R = linearize(r);
  const G = linearize(g);
  const B = linearize(b);
  const x = M[0][0] * R + M[0][1] * G + M[0][2] * B;
  const y = M[1][0] * R + M[1][1] * G + M[1][2] * B;
  const z = M[2][0] * R + M[2][1] * G + M[2][2] * B;
  const fx = f(x / WHITE_X);
  const fy = f(y / WHITE_Y);
  const fz = f(z / WHITE_Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/** The CIELAB chroma sqrt(a*² + b*²) of an opaque hex colour (Req 5.3, 6.1). */
export function cielabChroma(hex: string): number {
  const { a, b } = labOf(hex);
  return Math.hypot(a, b);
}

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;
const POW25_7 = 25 ** 7;

/**
 * The CIELAB hue angle atan2(b*, a*) of a CIELAB colour, in degrees in [0, 360), and 0 for a
 * colour without chroma (a* = b* = 0).
 */
export function hueAngle(lab: Lab): number {
  return hueDegrees(lab.b, lab.a);
}

// The inverse of M, computed once from M itself by the adjugate, so that `labToHex` inverts
// `labOf` exactly up to floating-point rounding.
const M_INV = invert3(M);

function invert3(m: readonly (readonly [number, number, number])[]): number[][] {
  const [r0, r1, r2] = m as readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  const [a, b, c] = r0;
  const [d, e, g] = r1;
  const [h, i, k] = r2;
  const A = e * k - g * i;
  const B = -(d * k - g * h);
  const C = d * i - e * h;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * k - c * i) / det, (b * g - c * e) / det],
    [B / det, (a * k - c * h) / det, -(a * g - c * d) / det],
    [C / det, -(a * i - b * h) / det, (a * e - b * d) / det],
  ];
}

function fInverse(t: number): number {
  return t > 6 / 29 ? t ** 3 : (t - 4 / 29) / KAPPA_SLOPE;
}

function encode(linear: number): number {
  return linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
}

// Linear-light slack for floating-point rounding at the gamut edges, such as white at L* 100.
const GAMUT_SLACK = 1e-9;

/**
 * The 8-bit sRGB hex colour `#rrggbb` of a CIELAB colour under D65, the inverse of `labOf` up to
 * the 8-bit rounding, or null when the colour lies outside the sRGB gamut (a linear channel below
 * 0 or above 1).
 */
export function labToHex(lab: Lab): string | null {
  const fy = (lab.L + 16) / 116;
  const fx = fy + lab.a / 500;
  const fz = fy - lab.b / 200;
  const x = fInverse(fx) * WHITE_X;
  const y = fInverse(fy) * WHITE_Y;
  const z = fInverse(fz) * WHITE_Z;
  let hex = "#";
  for (const row of M_INV) {
    const linear = (row[0] ?? 0) * x + (row[1] ?? 0) * y + (row[2] ?? 0) * z;
    if (!(linear >= -GAMUT_SLACK && linear <= 1 + GAMUT_SLACK)) return null;
    const channel = Math.round(encode(Math.min(1, Math.max(0, linear))) * 255);
    hex += channel.toString(16).padStart(2, "0");
  }
  return hex;
}

/** A hue angle in degrees in [0, 360), 0 for a colour without chroma. */
function hueDegrees(b: number, aPrime: number): number {
  if (b === 0 && aPrime === 0) return 0;
  const h = Math.atan2(b, aPrime) * DEG;
  return h < 0 ? h + 360 : h;
}

/**
 * The CIEDE2000 colour difference ΔE00 between two CIELAB colours, with kL = kC = kH = 1.
 * Symmetric in its arguments and 0 for equal colours (Req 1.8, 2.11, 3.8, 4.11, 4.12).
 */
export function ciede2000(x: Lab, y: Lab): number {
  const c1 = Math.hypot(x.a, x.b);
  const c2 = Math.hypot(y.a, y.b);
  const cBar7 = ((c1 + c2) / 2) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + POW25_7)));
  const a1p = (1 + g) * x.a;
  const a2p = (1 + g) * y.a;
  const c1p = Math.hypot(a1p, x.b);
  const c2p = Math.hypot(a2p, y.b);
  const h1p = hueDegrees(x.b, a1p);
  const h2p = hueDegrees(y.b, a2p);

  const dLp = y.L - x.L;
  const dCp = c2p - c1p;
  const chromaProduct = c1p * c2p;
  let dhp = 0;
  if (chromaProduct !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(chromaProduct) * Math.sin((dhp / 2) * RAD);

  const lBarP = (x.L + y.L) / 2;
  const cBarP = (c1p + c2p) / 2;
  let hBarP = h1p + h2p;
  if (chromaProduct !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hBarP /= 2;
    else if (hBarP < 360) hBarP = (hBarP + 360) / 2;
    else hBarP = (hBarP - 360) / 2;
  }

  const t =
    1 -
    0.17 * Math.cos((hBarP - 30) * RAD) +
    0.24 * Math.cos(2 * hBarP * RAD) +
    0.32 * Math.cos((3 * hBarP + 6) * RAD) -
    0.2 * Math.cos((4 * hBarP - 63) * RAD);
  const dTheta = 30 * Math.exp(-(((hBarP - 275) / 25) ** 2));
  const cBarP7 = cBarP ** 7;
  const rC = 2 * Math.sqrt(cBarP7 / (cBarP7 + POW25_7));
  const lBar50 = (lBarP - 50) ** 2;
  const sL = 1 + (0.015 * lBar50) / Math.sqrt(20 + lBar50);
  const sC = 1 + 0.045 * cBarP;
  const sH = 1 + 0.015 * cBarP * t;
  const rT = -Math.sin(2 * dTheta * RAD) * rC;

  const lTerm = dLp / sL;
  const cTerm = dCp / sC;
  const hTerm = dHp / sH;
  return Math.sqrt(lTerm * lTerm + cTerm * cTerm + hTerm * hTerm + rT * cTerm * hTerm);
}
