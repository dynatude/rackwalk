import { describe, expect, it } from "vitest";
import { HEALTH_ICON_SHAPES } from "./health-icons.js";
import { CUE_SYMBOLS, isCueSymbol } from "./state-cues.js";

describe("CUE_SYMBOLS", () => {
  it("are distinct and none is a Health_State icon shape (Req 10.4, 10.5)", () => {
    expect(new Set(CUE_SYMBOLS).size).toBe(CUE_SYMBOLS.length);
    for (const shape of HEALTH_ICON_SHAPES) {
      expect(isCueSymbol(shape)).toBe(false);
    }
  });

  it("recognises exactly the listed symbols", () => {
    for (const symbol of CUE_SYMBOLS) {
      expect(isCueSymbol(symbol)).toBe(true);
    }
    expect(isCueSymbol("sparkle")).toBe(false);
  });
});
