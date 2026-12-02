// Synthetic glyph atlases for the bugfix `component-labels-and-marker-overlap` (design.md,
// Exploratory Bug Condition Checking). `assembleAtlas` packs synthetic `SdfGlyph`s for every
// character of `ATLAS_CHARSET`, so the text layout runs on realistic metrics without tiny-sdf or
// a canvas. Advances lie from 0.3 to 1.0 em; ink stands from the baseline up to about 0.7 em, and
// the descender letters reach 0.2 em below it.
import { createAtlasTexture, type GlyphAtlas } from "../../src/renderer/glyph-atlas.js";
import {
  type AssembledAtlas,
  ATLAS_CHARSET,
  assembleAtlas,
  type GlyphAtlasLayout,
  type SdfGlyph,
} from "../../src/renderer/glyph-layout.js";

/** The font size and the distance buffer of the synthetic atlases, as in the real atlas. */
export const TEST_ATLAS_FONT_SIZE = 32;
export const TEST_ATLAS_BUFFER = 3;

const DESCENDERS = new Set(Array.from("gjpqy,;"));

/** The metrics of one synthetic glyph, in em. */
export interface GlyphShape {
  /** The advance, from 0.3 to 1.0 em. */
  advanceEm: number;
  /** The ink top above the baseline, from 0.4 to 0.8 em. */
  topEm: number;
}

/** A synthetic glyph of the given shape; a space has no ink. */
function glyphOf(char: string, shape: GlyphShape): SdfGlyph {
  const fs = TEST_ATLAS_FONT_SIZE;
  const advance = Math.round(shape.advanceEm * fs);
  const empty = char.trim() === "";
  const glyphWidth = empty ? 0 : Math.max(1, advance - 2);
  const descent = DESCENDERS.has(char) ? Math.round(0.2 * fs) : 0;
  const glyphTop = Math.round(shape.topEm * fs);
  const glyphHeight = empty ? 0 : glyphTop + descent;
  const width = glyphWidth + 2 * TEST_ATLAS_BUFFER;
  const height = glyphHeight + 2 * TEST_ATLAS_BUFFER;
  return {
    data: new Uint8ClampedArray(width * height),
    width,
    height,
    glyphWidth,
    glyphHeight,
    glyphTop,
    glyphLeft: empty ? 0 : 1,
    glyphAdvance: advance,
  };
}

/**
 * The assembled atlas of `ATLAS_CHARSET` with the shape that `shapeAt(i)` gives the i-th
 * character; every byte of a glyph's bitmap holds `fill`, so its cell shows in the atlas data.
 */
export function syntheticAtlas(shapeAt: (index: number) => GlyphShape, fill = 0): AssembledAtlas {
  const drawn = Array.from(ATLAS_CHARSET, (char, i) => {
    const glyph = glyphOf(char, shapeAt(i));
    glyph.data.fill(fill);
    return { char, glyph };
  });
  return assembleAtlas(drawn, TEST_ATLAS_FONT_SIZE, TEST_ATLAS_BUFFER);
}

/** The atlas layout of `ATLAS_CHARSET` with the shape that `shapeAt(i)` gives the i-th character. */
export function syntheticAtlasLayout(shapeAt: (index: number) => GlyphShape): GlyphAtlasLayout {
  return syntheticAtlas(shapeAt).layout;
}

let fixed: GlyphAtlasLayout | undefined;

/** A deterministic atlas: advances spread from 0.3 to 1.0 em, tops from 0.5 to 0.75 em. */
export function fixedAtlasLayout(): GlyphAtlasLayout {
  fixed ??= syntheticAtlasLayout((i) => ({
    advanceEm: 0.3 + (0.7 * ((i * 37) % 71)) / 70,
    topEm: 0.5 + (0.25 * ((i * 13) % 11)) / 10,
  }));
  return fixed;
}

/** A `GlyphAtlas` of an assembled atlas, with the mipmapped texture that `buildGlyphAtlas` makes. */
export function glyphAtlasOf({ layout, data }: AssembledAtlas, edge = 0.75): GlyphAtlas {
  const texture = createAtlasTexture(data, layout.width, layout.height);
  return { layout, texture, edge, dispose: () => texture.dispose() };
}
