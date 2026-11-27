import { describe, expect, it } from "vitest";
import { OVERLAY_TEXT_STYLES } from "../overlays/palette.js";
import { contrastRatio, MIN_TEXT_CONTRAST, parseHexColour, relativeLuminance } from "./contrast.js";

describe("contrastRatio", () => {
  it("gives the WCAG extremes: 21 for black on white and 1 for equal colours", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 10);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    expect(contrastRatio("#15191e", "#15191e")).toBe(1);
  });

  it("matches known mid-range WCAG values", () => {
    // #767676 is the darkest grey that passes 4.5:1 on white; #777777 just fails.
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#ff0000", "#ffffff")).toBeCloseTo(4.0, 2);
  });

  it("is symmetric in its arguments", () => {
    expect(contrastRatio("#ffffff", "#767676")).toBe(contrastRatio("#767676", "#ffffff"));
  });

  it("reads #rgb as #rrggbb and ignores case", () => {
    expect(contrastRatio("#000", "#FFF")).toBe(contrastRatio("#000000", "#ffffff"));
    expect(parseHexColour("#aB3")).toEqual({ r: 0xaa, g: 0xbb, b: 0x33 });
  });

  it("gives relative luminance 0 for black and 1 for white", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 12);
  });

  it("rejects colours with an alpha channel and malformed colours", () => {
    expect(() => contrastRatio("#0008", "#ffffff")).toThrow(RangeError);
    expect(() => contrastRatio("#000000", "#ffffff80")).toThrow(/alpha/);
    expect(() => contrastRatio("black", "#ffffff")).toThrow(RangeError);
    expect(() => contrastRatio("#12345", "#ffffff")).toThrow(RangeError);
    expect(() => contrastRatio("#gggggg", "#ffffff")).toThrow(RangeError);
  });
});

describe("overlay palette contrast", () => {
  it.each(OVERLAY_TEXT_STYLES)("$name meets 4.5:1", (style) => {
    expect(contrastRatio(style.text, style.background)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });
});
