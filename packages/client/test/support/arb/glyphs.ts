// fast-check arbitraries for glyph atlas layouts (bugfix `component-labels-and-marker-overlap`,
// design.md, Exploratory Bug Condition Checking): random advances from 0.3 to 1.0 em and ink tops
// from 0.4 to 0.8 em for every character of `ATLAS_CHARSET`.
import fc from "fast-check";
import { ATLAS_CHARSET, type GlyphAtlasLayout } from "../../../src/renderer/glyph-layout.js";
import { type GlyphShape, syntheticAtlasLayout } from "../glyph-atlas.js";

const CHAR_COUNT = Array.from(ATLAS_CHARSET).length;

const arbShape: fc.Arbitrary<GlyphShape> = fc.record({
  advanceEm: fc.integer({ min: 30, max: 100 }).map((n) => n / 100),
  topEm: fc.integer({ min: 40, max: 80 }).map((n) => n / 100),
});

/** A synthetic atlas with random glyph metrics. */
export function arbAtlasLayout(): fc.Arbitrary<GlyphAtlasLayout> {
  return fc
    .array(arbShape, { minLength: CHAR_COUNT, maxLength: CHAR_COUNT })
    .map((shapes) => syntheticAtlasLayout((i) => shapes[i] as GlyphShape));
}
