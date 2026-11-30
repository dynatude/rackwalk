// Feature: turning-needs-right-button, Property 2: Scroll_Pixels convert deltaX by deltaMode
//
// **Validates: Requirements 5.2, 5.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbCanvasWidth, arbDeltaMode, arbDeltaX } from "../../test/support/arb/turning.js";
import { scrollPixels, WHEEL_LINE_PX } from "./input-controller.js";

/** Canvas widths, including the non-finite ones that the page mode treats as 0. */
const arbWidth = fc.oneof(
  { weight: 5, arbitrary: arbCanvasWidth() },
  {
    weight: 1,
    arbitrary: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  },
);

/** The reference: the conversion as design.md Property 2 states it. */
function reference(deltaX: number, deltaMode: number, width: number): number {
  if (!Number.isFinite(deltaX) || deltaX === 0) return 0;
  if (deltaMode === 1) return deltaX * 16;
  if (deltaMode === 2) return deltaX * (Number.isFinite(width) && width > 0 ? width : 0);
  return deltaX;
}

describe("Feature: turning-needs-right-button, Property 2: Scroll_Pixels convert deltaX by deltaMode", () => {
  it("equals deltaX, deltaX × 16, or deltaX × the canvas width by deltaMode, and 0 for a 0 or non-finite deltaX", () => {
    expect(WHEEL_LINE_PX).toBe(16);
    fc.assert(
      fc.property(arbDeltaX(), arbDeltaMode(), arbWidth, (deltaX, deltaMode, width) => {
        const px = scrollPixels(deltaX, deltaMode, width);
        expect(px).toBe(reference(deltaX, deltaMode, width));
        expect(Number.isFinite(px)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
