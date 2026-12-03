// The browser checks of the glyph atlases and the font metrics table (hall-polish tasks.md, task
// 17.3; design.md, design choice 10; Requirement 9, criteria 1, 3, and 9). They run in headless
// Chromium through `vitest.browser.config.ts`, with the bundled IBM Plex Sans loaded by
// `loadBundledFonts`, because tiny-sdf and `measureText` need a real canvas and a real font.
//
// The checks:
// - Mip levels 1 to 3. Each glyph of the Medium and the Bold atlas of `buildGlyphAtlases` is drawn
//   with WebGL 2 from its own atlas rectangle, as `TextQuads` draws it, at an explicit mip level
//   and with the SDF edge test of the text shader, after the glyph's own cell is cleared at every
//   level. Whatever ink is left could only come from a neighbouring glyph, so none may be left. A
//   control draws each glyph with its cell in place and expects ink at level 1.
// - Font metrics. `plexBoldWidthEm` of every atlas character, every kerning pair of the table, and
//   a sample of labels matches `measureText` with the loaded Bold 700 within 0.5 percent, against
//   the larger of the kerned and the unkerned measured width, as the table defines its width.
//
// The neighbouring-ink check is `neighbourInk` of `test/support/glyph-ink.ts`, which the Mono
// atlas check of `face-designs.browser.ts` shares.
import { beforeAll, describe, expect, it } from "vitest";
import { PLEX_BOLD_KERNING, plexBoldWidthEm } from "../../src/render-model/font-metrics.js";
import { BUNDLED_FONT_STACK, loadBundledFonts } from "../../src/renderer/fonts.js";
import { buildGlyphAtlases, type GlyphAtlases } from "../../src/renderer/glyph-atlas.js";
import { ATLAS_CHARSET } from "../../src/renderer/glyph-layout.js";
import { inkContext, neighbourInk } from "../support/glyph-ink.js";

let fontFamily = "";

beforeAll(async () => {
  fontFamily = await loadBundledFonts({
    FontFace,
    fonts: document.fonts,
    logger: { warn: (message) => console.warn(message) },
  });
});

describe("glyph atlas mip levels 1 to 3 (Req 9.1, 9.9)", () => {
  it("draws no ink of a neighbouring glyph in the Medium and the Bold atlas", () => {
    expect(fontFamily).toBe(BUNDLED_FONT_STACK);
    const atlases: GlyphAtlases = buildGlyphAtlases({ fontFamily });
    const gl = inkContext();
    try {
      for (const weight of ["medium", "bold"] as const) {
        const { failures, noOwnInk, checked } = neighbourInk(gl, weight, atlases[weight]);
        expect(checked).toBeGreaterThan(150);
        expect(noOwnInk, `${weight} glyphs without ink at level 1`).toEqual([]);
        expect(failures, `${weight} glyphs with a neighbour's ink`).toEqual([]);
      }
    } finally {
      atlases.medium.dispose();
      atlases.bold.dispose();
      atlases.mono.dispose();
    }
    // About 1,500 synchronous `readPixels`: under a second alone, but past the 15-second default
    // while the other browser files share the GPU process.
  }, 120_000);
});

describe("font-metrics.ts against measureText (Req 9.3)", () => {
  it("matches the loaded IBM Plex Sans Bold within 0.5 percent", () => {
    expect(fontFamily).toBe(BUNDLED_FONT_STACK);
    expect(document.fonts.check('700 16px "IBM Plex Sans"')).toBe(true);
    const size = 200;
    const ctx = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    ctx.font = `700 ${size}px ${BUNDLED_FONT_STACK}`;
    // The atlas draws each character as its own glyph, so no ligature (such as the font's "fi")
    // may replace two characters here: a non-zero letter spacing turns optional ligatures off.
    const spacing = 0.001;
    ctx.letterSpacing = `${spacing}px`;
    const measure = (text: string): number => {
      const extra = spacing * Array.from(text).length;
      ctx.fontKerning = "none";
      const unkerned = ctx.measureText(text).width - extra;
      ctx.fontKerning = "normal";
      const kerned = ctx.measureText(text).width - extra;
      return Math.max(unkerned, kerned);
    };
    const samples = [
      ...Array.from(ATLAS_CHARSET),
      ...Object.keys(PLEX_BOLD_KERNING),
      "R1-01",
      "R12-20",
      "A03",
      "B-07",
      "Row 7",
      "Row 12 · eu-west-1a",
      "AVATAR",
      "WAVE",
      "Tokyo",
      "LT-AY",
      "1234567890",
      "Hall Zürich Ølstykke",
      "Ýÿ Àà",
    ];
    const mismatches: { text: string; table: number; measured: number }[] = [];
    for (const text of samples) {
      const table = plexBoldWidthEm(text) * size;
      const measured = measure(text);
      if (Math.abs(table - measured) > 0.005 * measured) {
        mismatches.push({
          text,
          table: Number(table.toFixed(2)),
          measured: Number(measured.toFixed(2)),
        });
      }
    }
    expect(
      mismatches.slice(0, 30),
      `${mismatches.length} of ${samples.length} strings differ`,
    ).toEqual([]);
  });
});
