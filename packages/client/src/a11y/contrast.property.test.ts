// Feature: hall-view, Property 23: Overlay text contrast.
// For all overlay text styles the Rackwalk_Client uses, the contrast ratio of the text colour
// against its opaque panel or tooltip background is at least 4.5:1.
//
// **Validates: Requirements 9.6**
//
// The styles are drawn from `OVERLAY_TEXT_STYLES`, and every style is also passed as an explicit
// example, so each one is checked on every run whatever the seed. A second property checks the
// ratio itself on random opaque hex colours: it is symmetric in its arguments, lies in [1, 21],
// and is 1 for a colour against itself, so a palette entry cannot pass through a faulty ratio.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { OVERLAY_TEXT_STYLES } from "../overlays/palette.js";
import { contrastRatio, MIN_TEXT_CONTRAST } from "./contrast.js";

const NUM_RUNS = 200;

/** Float slack for the range and identity checks. */
const TOLERANCE = 1e-12;

/** An opaque `#rrggbb` colour, in lower or upper case. */
const arbHexColour = fc
  .tuple(fc.integer({ min: 0, max: 0xffffff }), fc.boolean())
  .map(([value, upper]) => {
    const hex = `#${value.toString(16).padStart(6, "0")}`;
    return upper ? hex.toUpperCase() : hex;
  });

describe("Feature: hall-view, Property 23: Overlay text contrast", () => {
  it("gives every overlay text style a contrast of at least 4.5:1 against its background", () => {
    expect(MIN_TEXT_CONTRAST).toBe(4.5);
    fc.assert(
      fc.property(fc.constantFrom(...OVERLAY_TEXT_STYLES), (style) => {
        const ratio = contrastRatio(style.text, style.background);
        expect(ratio, style.name).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }),
      { numRuns: NUM_RUNS, examples: OVERLAY_TEXT_STYLES.map((style) => [style]) },
    );
  });

  it("computes a symmetric ratio between 1 and 21 for any two opaque hex colours", () => {
    fc.assert(
      fc.property(arbHexColour, arbHexColour, (a, b) => {
        const ab = contrastRatio(a, b);
        expect(contrastRatio(b, a)).toBe(ab);
        expect(ab).toBeGreaterThanOrEqual(1 - TOLERANCE);
        expect(ab).toBeLessThanOrEqual(21 + TOLERANCE);
        expect(Math.abs(contrastRatio(a, a) - 1)).toBeLessThanOrEqual(TOLERANCE);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
