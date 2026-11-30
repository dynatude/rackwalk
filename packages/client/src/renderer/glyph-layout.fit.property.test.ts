// Feature: component-labels-and-marker-overlap, Property 1: Bug Condition - Component labels show
// in front of the plate (the label fit: the text lies inside its label box, drawn at scale k ≤ 1,
// and at k = 1 whenever it fits).
// **Validates: Requirements 2.1, 2.2, 2.3, 2.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbAtlasLayout } from "../../test/support/arb/glyphs.js";
import { fitScale, layoutText, type TextBounds, type TextQuad } from "./glyph-layout.js";

const EPS = 1e-12;

function extent(quads: readonly TextQuad[]) {
  return {
    minX: Math.min(...quads.map((q) => q.x)),
    maxX: Math.max(...quads.map((q) => q.x + q.width)),
    minY: Math.min(...quads.map((q) => q.y)),
    maxY: Math.max(...quads.map((q) => q.y + q.height)),
  };
}

const arbBounds: fc.Arbitrary<TextBounds> = fc.record({
  left: fc.double({ min: -0.2, max: -0.001, noNaN: true }),
  right: fc.double({ min: 0.001, max: 0.2, noNaN: true }),
  bottom: fc.double({ min: -0.02, max: -0.001, noNaN: true }),
  top: fc.double({ min: 0.001, max: 0.02, noNaN: true }),
});

const arbText = fc.stringMatching(/^[ -~]{1,40}$/);

describe("layoutText fit (Property 1)", () => {
  it("lays the quads inside the bounds, at k ≤ 1, and at k = 1 when they fit", () => {
    fc.assert(
      fc.property(
        arbAtlasLayout(),
        arbText,
        fc.constantFrom<"start" | "center" | "end">("start", "center", "end"),
        arbBounds,
        (atlas, text, align, bounds) => {
          const plain = layoutText(atlas, text, 0.009, align);
          const fitted = layoutText(atlas, text, 0.009, align, bounds);
          expect(fitted.quads).toHaveLength(plain.quads.length);
          if (plain.quads.length === 0) return;
          const k = fitScale(plain.quads, bounds);
          expect(k).toBeLessThanOrEqual(1);
          const before = extent(plain.quads);
          const fits =
            before.minX >= bounds.left &&
            before.maxX <= bounds.right &&
            before.minY >= bounds.bottom &&
            before.maxY <= bounds.top;
          if (fits) {
            expect(k).toBe(1);
            expect(fitted).toEqual(plain);
          }
          const after = extent(fitted.quads);
          expect(after.minX).toBeGreaterThanOrEqual(bounds.left - EPS);
          expect(after.maxX).toBeLessThanOrEqual(bounds.right + EPS);
          expect(after.minY).toBeGreaterThanOrEqual(bounds.bottom - EPS);
          expect(after.maxY).toBeLessThanOrEqual(bounds.top + EPS);
        },
      ),
      { numRuns: 100 },
    );
  });
});
