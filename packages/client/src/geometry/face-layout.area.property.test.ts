// Feature: component-labels-and-marker-overlap, Property 2: Bug Condition - Component markers and
// labels stay clear of the face furniture. The Component area of `faceLayout` lies inside the edge
// margins, has a positive width, and keeps `COMPONENT_CLEARANCE` from every piece of furniture.
// **Validates: Requirements 2.4, 2.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BOUND_TEXT_MEASURE, EDGE_MARGIN, type FaceFurniture, faceLayout } from "./face-layout.js";

const text = (min: number, max: number) =>
  fc.string({
    unit: fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789"),
    minLength: min,
    maxLength: max,
  });

// Kept within the face-label bound of design.md, Fix Implementation, Part 1, item 6: only a
// VM_Server front has the Power_Indicator, and its plain label "VM_Server" has 9 code points.
const arbFurniture: fc.Arbitrary<FaceFurniture> = fc.oneof(
  fc.record({
    marker: fc.option(text(1, 4), { nil: undefined }),
    power: fc.constant(false),
    label: fc.option(
      fc.oneof(
        text(1, 24).map((t) => ({ kind: "text" as const, text: t })),
        fc.constant({ kind: "field" as const }),
      ),
      { nil: undefined },
    ),
  }),
  fc.record({
    marker: fc.option(text(1, 4), { nil: undefined }),
    power: fc.constant(true),
    label: fc.option(
      text(1, 9).map((t) => ({ kind: "text" as const, text: t })),
      { nil: undefined },
    ),
  }),
);

describe("faceLayout Component area (Property 2)", () => {
  it("lies inside the margins, is wider than 0, and clears every reserved interval", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.6, max: 1.2, noNaN: true }),
        fc.double({ min: 0.02, max: 0.2, noNaN: true }),
        arbFurniture,
        (width, height, furniture) => {
          const layout = faceLayout({ width, height }, furniture, BOUND_TEXT_MEASURE);
          const { u0, u1, v0, v1 } = layout.area;
          expect(u1 - u0).toBeGreaterThan(0);
          expect(u0).toBeGreaterThanOrEqual(-width / 2 + EDGE_MARGIN - 1e-12);
          expect(u1).toBeLessThanOrEqual(width / 2 - EDGE_MARGIN + 1e-12);
          expect(v1).toBeCloseTo(0.4 * height, 12);
          expect(v0).toBeCloseTo(-0.4 * height, 12);
          expect(layout.labelOverlap).toBe(false);
          for (const r of layout.reserved) {
            expect(u1 <= r.u0 + 1e-12 || u0 >= r.u1 - 1e-12).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
