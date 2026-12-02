// Feature: hall-polish, Property 14: Link brightness stays within its Health_State colour
//
// For all Links, the brightness of the Link's colour is varied by a factor between 0.85 and 1.15
// chosen from the Link's key with the hue kept, and the resulting colour stays nearer, by
// CIEDE2000, to the colour of its own Health_State than to the colour of any other Health_State
// (decisions item 4, confirmed).
//
// **Validates: Requirements 8.5**
//
// The drawn colour is `scaledLinearColour(HEALTH_COLOURS[health], linkBrightness(key))`, as
// `linkInstance` computes it. It is measured as the screen shows it: linear light back to 8-bit
// sRGB, then CIELAB (`labOf`).
import type { HealthState } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbLinkKey } from "../../test/support/arb/links.js";
import { ciede2000, labOf } from "../a11y/colour.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { srgbHexToLinear } from "../renderer/glyph-layout.js";
import { LINK_BRIGHTNESS_RANGE, linkBrightness, scaledLinearColour } from "./link-instances.js";

const RUNS = { numRuns: 200 };
const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];

/** The 8-bit sRGB hex colour of a linear-light colour with channels in [0, 1]. */
function linearToHex(linear: readonly number[]): string {
  const byte = (c: number): string => {
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, s)) * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${linear.map(byte).join("")}`;
}

describe("Property 14: Link brightness stays within its Health_State colour", () => {
  it("varies by a factor in [0.85, 1.15] from the key, keeps the hue, and stays nearest its own Health_State", () => {
    fc.assert(
      fc.property(arbLinkKey, fc.constantFrom(...HEALTH_STATES), (key, health) => {
        const factor = linkBrightness(key);
        expect(factor).toBeGreaterThanOrEqual(LINK_BRIGHTNESS_RANGE.min);
        expect(factor).toBeLessThanOrEqual(LINK_BRIGHTNESS_RANGE.max);
        expect(LINK_BRIGHTNESS_RANGE).toEqual({ min: 0.85, max: 1.15 });
        // Chosen from the key alone.
        expect(linkBrightness(key)).toBe(factor);

        const base = srgbHexToLinear(HEALTH_COLOURS[health]);
        const drawn = scaledLinearColour(HEALTH_COLOURS[health], factor);

        // The hue is kept: one scale for all three channels, within the factor, and no channel
        // past 1 (the scale is lowered so the brightest channel ends at 1).
        const peak = Math.max(...base);
        const scale = peak > 0 ? Math.min(factor, 1 / peak) : factor;
        for (let i = 0; i < 3; i++) {
          expect(drawn[i]).toBeCloseTo((base[i] ?? 0) * scale, 12);
          expect(drawn[i]).toBeGreaterThanOrEqual(0);
          expect(drawn[i]).toBeLessThanOrEqual(1);
        }
        expect(scale).toBeLessThanOrEqual(factor);

        // Nearer to its own Health_State colour than to any other, by CIEDE2000.
        const lab = labOf(linearToHex(drawn));
        const own = ciede2000(lab, labOf(HEALTH_COLOURS[health]));
        for (const other of HEALTH_STATES) {
          if (other === health) continue;
          const toOther = ciede2000(lab, labOf(HEALTH_COLOURS[other]));
          expect(own, `${health} at ${factor} vs ${other}`).toBeLessThan(toOther);
        }
      }),
      RUNS,
    );
  });
});
