import { describe, expect, it } from "vitest";
import { contrastRatio, relativeLuminance } from "../a11y/contrast.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import {
  applyFog,
  BASE_FACE_SHADES,
  CUBE_FACES,
  DIM_CONTRAST_FRACTION,
  dimFactor,
  FOG_COLOUR,
  FOG_DENSITY,
  fogKeep,
  fromLinearRgb,
  onScreenColour,
  onScreenContrast,
  STATUS_LIGHT_FOG_STRENGTH,
  toLinearRgb,
} from "./shading.js";

describe("shading constants", () => {
  it("carries the face shades, fog, and dim values of the design", () => {
    expect(BASE_FACE_SHADES).toEqual({ px: 0.25, nx: 0.25, py: 1.9, ny: 0.2, pz: 1, nz: 1 });
    expect(CUBE_FACES).toEqual(["px", "nx", "py", "ny", "pz", "nz"]);
    expect(FOG_DENSITY).toBe(0.012);
    expect(STATUS_LIGHT_FOG_STRENGTH).toBe(0.5);
    expect(DIM_CONTRAST_FRACTION).toBe(0.35);
    expect(FOG_COLOUR).toBe(HALL_COLOURS.fog);
  });
});

describe("onScreenColour", () => {
  it("leaves a front face unchanged and round-trips through linear light", () => {
    expect(onScreenColour("#333435", "pz")).toBe("#333435");
    expect(onScreenColour("#ABC", "nz")).toBe("#aabbcc");
    expect(fromLinearRgb(toLinearRgb("#4f5761"))).toBe("#4f5761");
  });

  it("matches the on-screen figures of the design table", () => {
    // Floor tile seen from above, ceiling seen from below.
    expect(onScreenColour("#2a2d31", "py")).toBe("#3b3f44");
    expect(onScreenColour("#6a7079", "ny")).toBe("#2f3237");
    // Cable_Tray luminance on a face along z and on a top face.
    expect(relativeLuminance(onScreenColour("#1c1f23", "pz"))).toBeCloseTo(0.0135, 4);
    expect(relativeLuminance(onScreenColour("#1c1f23", "py"))).toBeCloseTo(0.0256, 3);
  });

  it("clamps a shaded channel at 1", () => {
    expect(onScreenColour("#ffffff", "py")).toBe("#ffffff");
  });

  it("returns an emissive surface's own colour", () => {
    expect(onScreenColour("#F6F6F6", "emissive")).toBe("#f6f6f6");
  });

  it("keeps an emissive surface's colour whatever face it is on (Req 7.3, 7.4)", () => {
    // The emissive result does not depend on a face shade, so it matches the unshaded front face
    // and is unchanged from every face direction a light can be seen on.
    for (const colour of [HALL_COLOURS.lightFixture, HEALTH_COLOURS.Critical, "#f6f6f6"]) {
      const emissive = onScreenColour(colour, "emissive");
      expect(emissive).toBe(onScreenColour(colour, "pz"));
      for (const face of CUBE_FACES) {
        if (BASE_FACE_SHADES[face] !== 1) expect(onScreenColour(colour, face)).not.toBe(emissive);
      }
    }
  });
});

describe("onScreenContrast", () => {
  it("meets the Rack_Frame face marks for the plain tint (Req 2.3, 2.4)", () => {
    const front = { colour: HALL_COLOURS.rackFrame, face: "pz" } as const;
    const side = { colour: HALL_COLOURS.rackFrame, face: "px" } as const;
    const top = { colour: HALL_COLOURS.rackFrame, face: "py" } as const;
    expect(onScreenContrast(front, side)).toBeGreaterThanOrEqual(1.35);
    expect(onScreenContrast(top, front)).toBeGreaterThanOrEqual(1.29);
    expect(onScreenContrast(front, side)).toBe(onScreenContrast(side, front));
  });

  it("gives the design table's figures for the plain frame and an appearance unit face (Req 2.3, 2.4)", () => {
    const front = { colour: HALL_COLOURS.rackFrame, face: "pz" } as const;
    const side = { colour: HALL_COLOURS.rackFrame, face: "px" } as const;
    const top = { colour: HALL_COLOURS.rackFrame, face: "py" } as const;
    const unit = { colour: HALL_COLOURS.unitFace, face: "pz" } as const;
    // The design table gives its figures to two decimals, after 8-bit rounding of the on-screen
    // colours, so they are compared at that precision.
    const twoDecimals = (x: number): number => Math.round(x * 100) / 100;
    const frontSide = twoDecimals(onScreenContrast(front, side));
    expect(frontSide).toBeGreaterThanOrEqual(1.44);
    expect(frontSide).toBeLessThanOrEqual(1.45);
    expect(twoDecimals(onScreenContrast(top, front))).toBe(1.36);
    const unitFrame = twoDecimals(onScreenContrast(unit, front));
    expect(unitFrame).toBeGreaterThanOrEqual(1.69);
    expect(unitFrame).toBeLessThanOrEqual(1.71);
  });

  it("equals the WCAG ratio of the two on-screen colours", () => {
    const a = { colour: "#ff5c5c", face: "emissive" } as const;
    const b = { colour: "#4f5761", face: "nz" } as const;
    expect(onScreenContrast(a, b)).toBe(contrastRatio("#ff5c5c", "#4f5761"));
  });
});

describe("applyFog", () => {
  it("keeps 45 to 90 percent of a colour at 30 m and at least 45 percent at 60 m (Req 5.10)", () => {
    const at30 = fogKeep(30, false);
    expect(at30).toBeGreaterThanOrEqual(0.45);
    expect(at30).toBeLessThanOrEqual(0.9);
    expect(fogKeep(60, false)).toBeGreaterThanOrEqual(0.45);
    expect(fogKeep(0, false)).toBe(1);
  });

  it("fogs status lights at half strength (Req 5.11)", () => {
    for (const d of [10, 30, 60, 120]) {
      expect(1 - fogKeep(d, true)).toBeCloseTo((1 - fogKeep(d, false)) / 2, 12);
    }
  });

  it("returns the colour at 0 m and tends to the fog colour far away", () => {
    expect(applyFog("#4f5761", 0, false)).toBe("#4f5761");
    expect(applyFog(HEALTH_COLOURS.Critical.toLowerCase(), 0, true)).toBe(
      HEALTH_COLOURS.Critical.toLowerCase(),
    );
    expect(applyFog("#4f5761", 1e5, false)).toBe(FOG_COLOUR);
  });

  it("keeps a Critical beacon band at 3:1 against the clear colour at any distance", () => {
    for (const d of [0, 30, 81, 200, 1e6]) {
      const fogged = applyFog(onScreenColour(HEALTH_COLOURS.Critical, "emissive"), d, true);
      expect(contrastRatio(fogged, FOG_COLOUR)).toBeGreaterThanOrEqual(3);
    }
  });

  it("rejects a negative or non-finite distance", () => {
    expect(() => applyFog("#4f5761", -1, false)).toThrow(RangeError);
    expect(() => applyFog("#4f5761", Number.NaN, true)).toThrow(RangeError);
  });
});

describe("dimFactor", () => {
  it("leaves 35 percent of the luminance difference from the frame (Req 14.2)", () => {
    const Y = relativeLuminance("#4f5761");
    const Yf = relativeLuminance(HALL_COLOURS.rackFrame);
    const k = dimFactor(Y, Yf);
    expect(k * Y - Yf).toBeCloseTo(0.35 * (Y - Yf), 12);
    expect(k).toBeLessThan(1);
  });

  it("raises an item darker than its frame toward the frame", () => {
    const Y = relativeLuminance("#24272c");
    const Yf = relativeLuminance(HALL_COLOURS.rackFrame);
    expect(dimFactor(Y, Yf)).toBeGreaterThan(1);
  });

  it("returns 1 for a black item and rejects luminances outside 0..1", () => {
    expect(dimFactor(0, 0.03)).toBe(1);
    expect(() => dimFactor(-0.1, 0.03)).toThrow(RangeError);
    expect(() => dimFactor(0.2, 1.5)).toThrow(RangeError);
  });
});
