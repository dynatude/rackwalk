// Property 10: Fog keeps colour fractions and the Critical beacon contrast
// (hall-polish design.md, Correctness Properties; tasks.md, task 2.6).
//
// **Validates: Requirements 5.10, 5.11**
//
// For all surface colours of the hall palette and camera distances within a Data_Hall (0 to 200
// metres), `applyFog` leaves between 45 and 90 percent of the surface's own colour at 30 metres
// and at least 45 percent at 60 metres, fogs a status light at no more than half that strength,
// and keeps a Critical Rack_Beacon band at an On_Screen_Contrast of at least 3 against the clear
// colour. The output is rounded to 8-bit sRGB, so channel checks allow one sRGB step.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbSurfaceColour } from "../../test/support/arb/hall-palette.js";
import { contrastRatio } from "../a11y/contrast.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import {
  applyFog,
  FOG_COLOUR,
  fogKeep,
  fromLinearRgb,
  onScreenColour,
  toLinearRgb,
} from "./shading.js";

const RUNS = { numRuns: 200 };
const HALL_DISTANCE = fc.double({ min: 0, max: 200, noNaN: true });

/** The 8-bit sRGB channels of a hex colour. */
function channels(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** The hex colour that keeps fraction `k` of `surface` in linear light toward the fog colour. */
function mix(surface: string, k: number): string {
  const s = toLinearRgb(surface);
  const f = toLinearRgb(FOG_COLOUR);
  return fromLinearRgb({
    r: k * s.r + (1 - k) * f.r,
    g: k * s.g + (1 - k) * f.g,
    b: k * s.b + (1 - k) * f.b,
  });
}

/** Each channel of `out` lies between the mixes at `kLow` and `kHigh`, within one sRGB step. */
function expectKeptBetween(surface: string, out: string, kLow: number, kHigh: number): void {
  const lo = channels(mix(surface, kLow));
  const hi = channels(mix(surface, kHigh));
  const got = channels(out);
  for (let i = 0; i < 3; i += 1) {
    const a = lo[i] as number;
    const b = hi[i] as number;
    const g = got[i] as number;
    expect(g).toBeGreaterThanOrEqual(Math.min(a, b) - 1);
    expect(g).toBeLessThanOrEqual(Math.max(a, b) + 1);
  }
}

describe("Property 10: Fog keeps colour fractions and the Critical beacon contrast", () => {
  it("keeps 45 to 90 percent of a surface at 30 m and at least 45 percent at 60 m", () => {
    expect(fogKeep(30, false)).toBeGreaterThanOrEqual(0.45);
    expect(fogKeep(30, false)).toBeLessThanOrEqual(0.9);
    expect(fogKeep(60, false)).toBeGreaterThanOrEqual(0.45);
    fc.assert(
      fc.property(arbSurfaceColour(), ({ onScreen }) => {
        expectKeptBetween(onScreen, applyFog(onScreen, 30, false), 0.45, 0.9);
        expectKeptBetween(onScreen, applyFog(onScreen, 60, false), 0.45, 1);
      }),
      RUNS,
    );
  });

  it("fogs status lights at no more than half the strength of other surfaces", () => {
    fc.assert(
      fc.property(arbSurfaceColour(), HALL_DISTANCE, ({ onScreen }, d) => {
        const fullAmount = 1 - fogKeep(d, false);
        const halfAmount = 1 - fogKeep(d, true);
        expect(halfAmount).toBeLessThanOrEqual(0.5 * fullAmount + 1e-12);
        // The status-light result keeps at least 1 - fullAmount / 2 of the surface.
        expectKeptBetween(onScreen, applyFog(onScreen, d, true), 1 - 0.5 * fullAmount, 1);
      }),
      RUNS,
    );
  });

  it("keeps a Critical Rack_Beacon band at 3:1 or more against the clear colour", () => {
    const band = onScreenColour(HEALTH_COLOURS.Critical, "emissive");
    fc.assert(
      fc.property(HALL_DISTANCE, (d) => {
        expect(contrastRatio(applyFog(band, d, true), FOG_COLOUR)).toBeGreaterThanOrEqual(3);
      }),
      RUNS,
    );
    // The far edge of the Data_Hall, where the band is foggiest.
    expect(contrastRatio(applyFog(band, 200, true), FOG_COLOUR)).toBeGreaterThanOrEqual(3);
  });
});
