// Unit tests of the IBM Plex Mono table of `font-metrics.ts` (hall-polish tasks.md, task 56.1;
// design choice 36; Requirement 9, criterion 1).
import { describe, expect, it } from "vitest";
import { ATLAS_CHARSET } from "../renderer/glyph-layout.js";
import { PLEX_MONO_ADVANCES, PLEX_MONO_UNITS_PER_EM, plexMonoWidthEm } from "./font-metrics.js";

describe("plexMonoWidthEm", () => {
  it("gives every character of the atlas charset 0.600 em", () => {
    for (const char of ATLAS_CHARSET) {
      expect((PLEX_MONO_ADVANCES[char] ?? 0) / PLEX_MONO_UNITS_PER_EM).toBe(0.6);
    }
  });

  it("measures a line as 0.600 em per code point, a character outside the charset included", () => {
    expect(plexMonoWidthEm("")).toBe(0);
    expect(plexMonoWidthEm("web-01")).toBeCloseTo(3.6, 12);
    expect(plexMonoWidthEm("a\u{1F600}b")).toBeCloseTo(1.8, 12);
  });
});
