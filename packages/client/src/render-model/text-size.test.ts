import { describe, expect, it } from "vitest";
import {
  beaconIconWorldHeight,
  gaugeOutlinePixels,
  healthIconPixels,
  healthIconWorldHeight,
  labelOpacity,
  labelOpacityAt,
  ledWorldSize,
  pixelsPerMetre,
  REFERENCE_PROJECTION,
  type ScreenProjection,
  screenPixels,
  slotNumberEmMetres,
} from "./text-size.js";

const narrow: ScreenProjection = { fieldOfViewDegrees: 30, viewportHeightPixels: 1080 };

describe("pixelsPerMetre", () => {
  it("projects 1 metre at 1 metre to 1080 / (2 tan 30°) pixels at the Reference_Resolution", () => {
    expect(pixelsPerMetre(1, REFERENCE_PROJECTION)).toBeCloseTo(1080 / (2 * Math.tan(Math.PI / 6)));
  });

  it("grows when the field of view narrows (zoom)", () => {
    expect(pixelsPerMetre(5, narrow)).toBeGreaterThan(pixelsPerMetre(5, REFERENCE_PROJECTION));
  });
});

describe("labelOpacity", () => {
  it("is full from 7 pixels, fades from 7 to 4, and leaves the label out under 4", () => {
    expect(labelOpacity(12)).toBe(1);
    expect(labelOpacity(7)).toBe(1);
    expect(labelOpacity(5.5)).toBeCloseTo(0.5);
    expect(labelOpacity(4)).toBe(0);
    expect(labelOpacity(3.9)).toBeNull();
  });

  it("takes the field of view into account", () => {
    // A 56 mm em is about 7.5 px at 7 m at 60°, 3.7 px at 14 m at 60°, and 8.1 px at 14 m at 30°.
    expect(labelOpacityAt(0.056, 7, REFERENCE_PROJECTION)).toBe(1);
    const far = labelOpacityAt(0.056, 14, REFERENCE_PROJECTION);
    const zoomed = labelOpacityAt(0.056, 14, narrow);
    expect(far).toBeNull();
    expect(zoomed).toBe(1);
  });
});

describe("Status_LED and VM_Marker", () => {
  it("are grown to 2 pixels far away and keep their size up close", () => {
    const far = ledWorldSize(0.004, 50, REFERENCE_PROJECTION);
    expect(screenPixels(far, 50, REFERENCE_PROJECTION)).toBeCloseTo(2);
    expect(ledWorldSize(0.004, 1, REFERENCE_PROJECTION)).toBe(0.004);
  });
});

describe("healthIconPixels", () => {
  it("is at least 6 px from 6 px Equipment, the Equipment height from 4 to 6, and left out under 4", () => {
    expect(healthIconPixels(3, 20)).toBe(6);
    expect(healthIconPixels(9, 20)).toBe(9);
    expect(healthIconPixels(3, 6)).toBe(6);
    expect(healthIconPixels(3, 5)).toBe(5);
    expect(healthIconPixels(3, 4)).toBe(4);
    expect(healthIconPixels(3, 3.9)).toBeNull();
  });

  it("converts back to world metres", () => {
    const d = 5;
    const h = healthIconWorldHeight(0.004, 0.044, d, REFERENCE_PROJECTION);
    expect(h).not.toBeNull();
    expect(screenPixels(h ?? 0, d, REFERENCE_PROJECTION)).toBeCloseTo(6);
  });
});

describe("Rack_Beacon icon", () => {
  it("shows at least 10 pixels at any distance", () => {
    const h = beaconIconWorldHeight(0.05, 40, REFERENCE_PROJECTION);
    expect(screenPixels(h, 40, REFERENCE_PROJECTION)).toBeCloseTo(10);
    expect(beaconIconWorldHeight(0.05, 1, REFERENCE_PROJECTION)).toBe(0.05);
  });
});

describe("slotNumberEmMetres", () => {
  it("is 60 percent of the Rack_Slot height, at most 20 mm", () => {
    expect(slotNumberEmMetres(0.02)).toBeCloseTo(0.012);
    expect(slotNumberEmMetres(0.0889)).toBe(0.02);
  });
});

describe("gaugeOutlinePixels", () => {
  it("is at least 2 pixels under an active quantity mode only", () => {
    expect(gaugeOutlinePixels(1, true)).toBe(2);
    expect(gaugeOutlinePixels(3, true)).toBe(3);
    expect(gaugeOutlinePixels(1, false)).toBe(1);
  });
});
