// Feature: component-labels-and-marker-overlap, Property 2: Bug Condition - Component markers and
// labels stay clear of the face furniture. The Component area of `faceLayout` lies inside the edge
// margins, has a positive width, and keeps `COMPONENT_CLEARANCE` from every piece of furniture.
// **Validates: Requirements 2.4, 2.5**
//
// The widths start at the 0.480 m Equipment face of hall-polish (decisions item 16). On a rear face
// a Kind_Tag and a full-size face label together can leave no free interval; only then may the area
// fall back to ignoring the face label (design.md, Fix Implementation, Part 1, item 6), and it still
// clears every other piece of furniture (user decision during hall-polish task 6.3).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BOUND_TEXT_MEASURE,
  COMPONENT_CLEARANCE,
  EDGE_MARGIN,
  type FaceFurniture,
  faceLayout,
  kindTagPlacement,
  typeAccentPlacement,
  type UInterval,
} from "./face-layout.js";
import { RACK_FRAME } from "./place-hall.js";

/** Whether `reserved` leaves no gap of positive width inside [lo, hi]. */
function covers(reserved: readonly UInterval[], lo: number, hi: number): boolean {
  let cursor = lo;
  for (const r of [...reserved].sort((a, b) => a.u0 - b.u0)) {
    if (r.u0 > cursor) return false;
    cursor = Math.max(cursor, r.u1);
  }
  return cursor >= hi;
}

const text = (min: number, max: number) =>
  fc.string({
    unit: fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789"),
    minLength: min,
    maxLength: max,
  });

// Kept within the face-label bound of design.md, Fix Implementation, Part 1, item 6: only a
// VM_Server front has the Power_Indicator, and its plain label "VM_Server" has 9 code points.
// Since hall-polish task 57 the marker is the Kind_Tag (one to four letters) and either face may
// carry the Type_Accent; the front lays out the Face_Design zones (Requirement 32, criterion 8).
const arbFace = fc.constantFrom("front" as const, "rear" as const);
const arbFurniture: fc.Arbitrary<FaceFurniture> = fc.oneof(
  fc.record({
    face: arbFace,
    marker: fc.option(text(1, 4), { nil: undefined }),
    power: fc.constant(false),
    typeAccent: fc.boolean(),
    label: fc.option(
      fc.oneof(
        text(1, 24).map((t) => ({ kind: "text" as const, text: t })),
        fc.constant({ kind: "field" as const }),
      ),
      { nil: undefined },
    ),
  }),
  fc.record({
    face: arbFace,
    marker: fc.option(text(1, 4), { nil: undefined }),
    power: fc.constant(true),
    typeAccent: fc.boolean(),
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
        fc.double({ min: RACK_FRAME.equipmentWidth, max: 1.2, noNaN: true }),
        fc.double({ min: 0.02, max: 0.2, noNaN: true }),
        arbFurniture,
        (width, height, furniture) => {
          const layout = faceLayout({ width, height }, furniture, BOUND_TEXT_MEASURE);
          // Without shape features the furniture always leaves a free interval once the face label
          // is ignored, so the area is never empty here (hall-polish task 7.2).
          expect(layout.area).toBeDefined();
          if (layout.area === undefined) return;
          const { u0, u1, v0, v1 } = layout.area;
          expect(u1 - u0).toBeGreaterThan(0);
          expect(u0).toBeGreaterThanOrEqual(-width / 2 + EDGE_MARGIN - 1e-12);
          expect(u1).toBeLessThanOrEqual(width / 2 - EDGE_MARGIN + 1e-12);
          expect(v1).toBeCloseTo(0.4 * height, 12);
          expect(v0).toBeCloseTo(-0.4 * height, 12);
          let clearOf = layout.reserved;
          if (layout.labelOverlap) {
            // Only a marker and a face label together, and only when they leave no free interval.
            expect(furniture.marker).toBeDefined();
            expect(furniture.label).toBeDefined();
            expect(covers(layout.reserved, -width / 2 + EDGE_MARGIN, width / 2 - EDGE_MARGIN)).toBe(
              true,
            );
            // The face label's interval is the last one reserved.
            clearOf = layout.reserved.slice(0, -1);
          }
          for (const r of clearOf) {
            expect(u1 <= r.u0 + 1e-12 || u0 >= r.u1 - 1e-12).toBe(true);
          }
          // The Kind_Tag plate and the Type_Accent take the place of the marker band: the area
          // keeps `COMPONENT_CLEARANCE` from both on either face.
          const gap = COMPONENT_CLEARANCE;
          const size = { width, height };
          const parts = [
            kindTagPlacement(size, furniture)?.plate,
            typeAccentPlacement(size, furniture),
          ];
          for (const r of parts) {
            if (r === undefined) continue;
            expect(u1 <= r.u0 - gap + 1e-12 || u0 >= r.u1 + gap - 1e-12).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
