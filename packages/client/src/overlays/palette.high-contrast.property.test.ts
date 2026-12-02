// Feature: hall-polish, Property 31: Increased-contrast overlay text meets 7:1.
// For all overlay text styles of the increased-contrast palette, the contrast ratio between the
// text and its opaque background is at least 7:1, and every style of `OVERLAY_TEXT_STYLES` keeps
// at least 4.5:1 as hall-view Property 23 checks.
//
// **Validates: Requirements 11.20, 23.5**
//
// Three properties, each over a list of styles that is also passed as explicit examples, so every
// style is checked on every run whatever the seed:
// - every style of `OVERLAY_TEXT_STYLES_HIGH_CONTRAST` meets 7:1 (Req 23.5);
// - every style of `OVERLAY_TEXT_STYLES` meets 4.5:1 (Req 11.20);
// - every style that the sources under `src/overlays/` name, through `textStyle("…")` and the other
//   style lookups or through the Health_State style maps, has an entry in both palettes, meets 7:1
//   in the increased-contrast one and 4.5:1 in the plain one, and is the style whose custom
//   properties `OVERLAY_STYLESHEET` sets to the increased-contrast colours.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { contrastRatio, MIN_TEXT_CONTRAST } from "../a11y/contrast.js";
import {
  HEALTH_BADGE_STYLE,
  HEALTH_TEXT_STYLE,
  OVERLAY_TEXT_STYLES,
  OVERLAY_TEXT_STYLES_HIGH_CONTRAST,
  type OverlayTextStyle,
} from "./palette.js";
import { OVERLAY_STYLESHEET, textStyleProperties } from "./styles.js";

const NUM_RUNS = 200;

/** The least contrast ratio that WCAG 2.x level AAA asks of normal-size text (Req 23.4, 23.5). */
const MIN_HIGH_CONTRAST = 7;

/** The sources of the overlays, read as text at test time (Vite's `import.meta.glob`). */
const OVERLAY_SOURCES: Readonly<Record<string, string>> = import.meta.glob(
  ["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./palette.ts"],
  { query: "?raw", import: "default", eager: true },
);

/** A call that looks a text style up by a literal name. */
const STYLE_CALL =
  /\b(?:textStyle|overlayTextStyle|textStyleProperties|tagStyle)\(\s*["']([^"']+)["']/g;

/** Any single- or double-quoted string literal. */
const STRING_LITERAL = /["']([^"'\n]+)["']/g;

const PLAIN_BY_NAME: ReadonlyMap<string, OverlayTextStyle> = new Map(
  OVERLAY_TEXT_STYLES.map((style) => [style.name, style]),
);
const HIGH_CONTRAST_BY_NAME: ReadonlyMap<
  string,
  (typeof OVERLAY_TEXT_STYLES_HIGH_CONTRAST)[number]
> = new Map(OVERLAY_TEXT_STYLES_HIGH_CONTRAST.map((style) => [style.name, style]));

/**
 * The names of the text styles that the overlay sources use: every name passed literally to a
 * style lookup (known to the palette or not), every string literal that is a palette style name,
 * and every value of a Health_State style map that a source refers to.
 */
function usedStyleNames(): string[] {
  const names = new Set<string>();
  for (const source of Object.values(OVERLAY_SOURCES)) {
    for (const match of source.matchAll(STYLE_CALL)) {
      names.add(match[1] ?? "");
    }
    for (const match of source.matchAll(STRING_LITERAL)) {
      const literal = match[1] ?? "";
      if (PLAIN_BY_NAME.has(literal)) {
        names.add(literal);
      }
    }
    if (source.includes("HEALTH_BADGE_STYLE")) {
      for (const name of Object.values(HEALTH_BADGE_STYLE)) names.add(name);
    }
    if (source.includes("HEALTH_TEXT_STYLE")) {
      for (const name of Object.values(HEALTH_TEXT_STYLE)) names.add(name);
    }
  }
  return [...names].sort();
}

const USED_STYLE_NAMES = usedStyleNames();

describe("Feature: hall-polish, Property 31: Increased-contrast overlay text meets 7:1", () => {
  it("gives every style of the increased-contrast palette at least 7:1 against its background", () => {
    fc.assert(
      fc.property(fc.constantFrom(...OVERLAY_TEXT_STYLES_HIGH_CONTRAST), (style) => {
        const ratio = contrastRatio(style.text, style.background);
        expect(ratio, style.name).toBeGreaterThanOrEqual(MIN_HIGH_CONTRAST);
      }),
      { numRuns: NUM_RUNS, examples: OVERLAY_TEXT_STYLES_HIGH_CONTRAST.map((style) => [style]) },
    );
  });

  it("keeps every style of OVERLAY_TEXT_STYLES at least 4.5:1 against its background", () => {
    expect(MIN_TEXT_CONTRAST).toBe(4.5);
    fc.assert(
      fc.property(fc.constantFrom(...OVERLAY_TEXT_STYLES), (style) => {
        const ratio = contrastRatio(style.text, style.background);
        expect(ratio, style.name).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }),
      { numRuns: NUM_RUNS, examples: OVERLAY_TEXT_STYLES.map((style) => [style]) },
    );
  });

  it("draws every style the overlays use at 7:1 under increased contrast and 4.5:1 otherwise", () => {
    // The scan must find the styles the overlays are known to use, or it checks nothing.
    expect(Object.keys(OVERLAY_SOURCES).length).toBeGreaterThan(0);
    for (const name of [
      "panel-text",
      "control-text",
      "tooltip-text",
      "health-badge-critical-text",
    ]) {
      expect(USED_STYLE_NAMES).toContain(name);
    }
    fc.assert(
      fc.property(fc.constantFrom(...USED_STYLE_NAMES), (name) => {
        const plain = PLAIN_BY_NAME.get(name);
        const highContrast = HIGH_CONTRAST_BY_NAME.get(name);
        expect(plain, `${name} in OVERLAY_TEXT_STYLES`).toBeDefined();
        expect(highContrast, `${name} in OVERLAY_TEXT_STYLES_HIGH_CONTRAST`).toBeDefined();
        if (plain === undefined || highContrast === undefined) return;
        expect(contrastRatio(plain.text, plain.background), name).toBeGreaterThanOrEqual(
          MIN_TEXT_CONTRAST,
        );
        expect(
          contrastRatio(highContrast.text, highContrast.background),
          name,
        ).toBeGreaterThanOrEqual(MIN_HIGH_CONTRAST);
        // Under `prefers-contrast: more` the style's custom properties take these colours.
        const properties = textStyleProperties(highContrast.name);
        expect(OVERLAY_STYLESHEET).toContain(`${properties.text}: ${highContrast.text};`);
        expect(OVERLAY_STYLESHEET).toContain(
          `${properties.background}: ${highContrast.background};`,
        );
      }),
      { numRuns: NUM_RUNS, examples: USED_STYLE_NAMES.map((name) => [name]) },
    );
  });
});
