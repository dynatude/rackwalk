// Feature: hall-polish, Property 16: Text and icon sizes follow the fade and minimum laws.
// For all label em heights on screen, the label is at full opacity at 7 pixels or more, fades to
// transparent from 7 to 4 pixels, and is left out below 4 pixels; each Status_LED and VM_Marker is
// at least 2 pixels; the Health_State icon beside a Status_LED is at least 6 pixels where its
// Equipment item is at least 6 pixels tall, is the Equipment item's height from 4 to 6 pixels, and
// is left out below 4 pixels; the Rack_Beacon icon is at least 10 pixels; the Rack_Slot number is
// 60 percent of the Rack_Slot height and at most 20 millimetres; and the gauge outline of an active
// quantity Color_By_Mode is at least 2 pixels.
//
// **Validates: Requirements 2.12, 4.9, 9.5, 9.6, 9.7, 9.8**
//
// The oracle projects metres to pixels on its own (viewport height / (2 d tan(fov / 2))), so the
// pixel sizes are checked against the camera model, not against the module's own helpers.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  beaconIconWorldHeight,
  gaugeOutlinePixels,
  healthIconPixels,
  healthIconWorldHeight,
  labelOpacity,
  labelOpacityAt,
  ledWorldSize,
  type ScreenProjection,
  screenPixels,
  slotNumberEmMetres,
} from "./text-size.js";

const EPS = 1e-9;

const finite = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

/** Pixel sizes that cluster around the 2, 4, 6, 7, and 10 pixel thresholds. */
const pixelsArb = fc.oneof(
  finite(0, 40),
  fc.constantFrom(0, 2, 4, 6, 7, 10),
  fc.constantFrom(2, 4, 6, 7, 10).chain((t) => finite(t - 0.01, t + 0.01)),
);
const worldArb = finite(1e-5, 1);
const distanceArb = finite(0.05, 200);
const projectionArb: fc.Arbitrary<ScreenProjection> = fc.record({
  fieldOfViewDegrees: finite(10, 120),
  viewportHeightPixels: fc.integer({ min: 200, max: 4320 }),
});

function oraclePixels(world: number, distance: number, p: ScreenProjection): number {
  const tanHalf = Math.tan((p.fieldOfViewDegrees * Math.PI) / 360);
  return (world * p.viewportHeightPixels) / (2 * distance * tanHalf);
}

function oracleOpacity(em: number): number | null {
  if (em < 4) return null;
  if (em >= 7) return 1;
  return (em - 4) / 3;
}

const near = (a: number, b: number) => Math.abs(a - b) <= EPS * Math.max(1, Math.abs(b));

describe("Property 16: text and icon sizes follow the fade and minimum laws", () => {
  it("projects world sizes to pixels by distance and field of view", () => {
    fc.assert(
      fc.property(worldArb, distanceArb, projectionArb, (w, d, p) => {
        expect(near(screenPixels(w, d, p), oraclePixels(w, d, p))).toBe(true);
      }),
    );
  });

  it("labels are full from 7 px, fade from 7 to 4 px, and are left out under 4 px", () => {
    fc.assert(
      fc.property(pixelsArb, pixelsArb, (a, b) => {
        const expected = oracleOpacity(a);
        const actual = labelOpacity(a);
        if (expected === null) {
          expect(actual).toBeNull();
        } else {
          expect(actual).not.toBeNull();
          expect(near(actual as number, expected)).toBe(true);
          expect(actual as number).toBeGreaterThanOrEqual(0);
          expect(actual as number).toBeLessThanOrEqual(1);
        }
        // Opacity never falls as the em height grows.
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const oLo = labelOpacity(lo) ?? -1;
        const oHi = labelOpacity(hi) ?? -1;
        expect(oHi).toBeGreaterThanOrEqual(oLo);
      }),
    );
  });

  it("label opacity in the world follows the em height on screen", () => {
    fc.assert(
      fc.property(worldArb, distanceArb, projectionArb, (em, d, p) => {
        const px = oraclePixels(em, d, p);
        const actual = labelOpacityAt(em, d, p);
        // Away from the thresholds, the world-space opacity is the screen-space law.
        if (Math.abs(px - 4) > 1e-6) {
          const expected = oracleOpacity(px);
          if (expected === null) expect(actual).toBeNull();
          else expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1e-6);
        }
      }),
    );
  });

  it("Status_LEDs and VM_Markers are at least 2 px and never shrink", () => {
    fc.assert(
      fc.property(worldArb, distanceArb, projectionArb, (w, d, p) => {
        const size = ledWorldSize(w, d, p);
        expect(size).toBeGreaterThanOrEqual(w);
        expect(oraclePixels(size, d, p)).toBeGreaterThanOrEqual(2 - 1e-6);
        if (oraclePixels(w, d, p) >= 2 + 1e-6) expect(size).toBe(w);
      }),
    );
  });

  it("the Health_State icon beside a Status_LED follows the 6 and 4 px rules on screen", () => {
    fc.assert(
      fc.property(pixelsArb, pixelsArb, (icon, equipment) => {
        const actual = healthIconPixels(icon, equipment);
        if (equipment < 4) {
          expect(actual).toBeNull();
        } else if (equipment < 6) {
          expect(actual).toBe(equipment);
        } else {
          expect(actual).not.toBeNull();
          expect(actual as number).toBeGreaterThanOrEqual(6);
          expect(actual as number).toBeGreaterThanOrEqual(icon);
          expect(actual).toBe(Math.max(icon, 6));
        }
      }),
    );
  });

  it("the Health_State icon in the world follows the same rules by distance and field of view", () => {
    fc.assert(
      fc.property(worldArb, worldArb, distanceArb, projectionArb, (icon, equipment, d, p) => {
        const eqPx = oraclePixels(equipment, d, p);
        const iconPx = oraclePixels(icon, d, p);
        const actual = healthIconWorldHeight(icon, equipment, d, p);
        // Skip draws that sit on a threshold within rounding.
        if (Math.abs(eqPx - 4) < 1e-6 || Math.abs(eqPx - 6) < 1e-6) return;
        if (eqPx < 4) {
          expect(actual).toBeNull();
          return;
        }
        expect(actual).not.toBeNull();
        const px = oraclePixels(actual as number, d, p);
        if (eqPx < 6) {
          expect(Math.abs(px - eqPx)).toBeLessThanOrEqual(1e-6 * Math.max(1, eqPx));
        } else {
          expect(px).toBeGreaterThanOrEqual(6 - 1e-6);
          expect(px).toBeGreaterThanOrEqual(iconPx - 1e-6 * Math.max(1, iconPx));
        }
      }),
    );
  });

  it("the Rack_Beacon icon is at least 10 px and never shrinks", () => {
    fc.assert(
      fc.property(worldArb, distanceArb, projectionArb, (w, d, p) => {
        const size = beaconIconWorldHeight(w, d, p);
        expect(size).toBeGreaterThanOrEqual(w);
        expect(oraclePixels(size, d, p)).toBeGreaterThanOrEqual(10 - 1e-6);
        if (oraclePixels(w, d, p) >= 10 + 1e-6) expect(size).toBe(w);
      }),
    );
  });

  it("the Rack_Slot number is 60 percent of the slot height and at most 20 mm", () => {
    fc.assert(
      fc.property(finite(0, 0.2), (slot) => {
        const em = slotNumberEmMetres(slot);
        expect(em).toBeLessThanOrEqual(0.02);
        expect(em).toBeLessThanOrEqual(0.6 * slot + EPS);
        expect(near(em, Math.min(0.6 * slot, 0.02))).toBe(true);
      }),
    );
  });

  it("the gauge outline is at least 2 px while a quantity Color_By_Mode is active", () => {
    fc.assert(
      fc.property(pixelsArb, fc.boolean(), (outline, active) => {
        const width = gaugeOutlinePixels(outline, active);
        if (active) {
          expect(width).toBeGreaterThanOrEqual(2);
          expect(width).toBe(Math.max(outline, 2));
        } else {
          expect(width).toBe(outline);
        }
      }),
    );
  });
});
