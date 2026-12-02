// Unit tests of the forced-colors and increased-contrast styling of the Overlay_Panels
// (hall-polish tasks.md, task 22.8; Requirement 23, criteria 1 to 4 and 7). The browser suite
// checks the rendered result under the emulated media features (task 22.11).
import { describe, expect, it } from "vitest";
import { contrastRatio } from "../a11y/contrast.js";
import {
  CONTROL_BORDER_HIGH_CONTRAST,
  FOCUS_RING_WIDTH_HIGH_CONTRAST_PX,
  OVERLAY_TEXT_STYLES,
  OVERLAY_TEXT_STYLES_HIGH_CONTRAST,
  SURFACES_HIGH_CONTRAST,
  TEXT_COLOURS_HIGH_CONTRAST,
} from "./palette.js";
import {
  BUTTON_STYLE,
  FORCED_BORDER,
  FORCED_ONLY_CLASS,
  LEGEND_SAMPLE_CLASS,
  OVERLAY_CLASS,
  OVERLAY_STYLESHEET,
  PANEL_STYLE,
  textStyle,
  textStyleProperties,
} from "./styles.js";

/** The body of the stylesheet's `@media` block for `query`, up to the next `@media` or the end. */
function mediaBlock(query: string): string {
  const start = OVERLAY_STYLESHEET.indexOf(`@media (${query}) {`);
  expect(start, query).toBeGreaterThanOrEqual(0);
  const next = OVERLAY_STYLESHEET.indexOf("@media", start + 1);
  return OVERLAY_STYLESHEET.slice(start, next < 0 ? undefined : next);
}

/** The dark surfaces of the increased-contrast palette on which controls and the focus ring sit. */
const DARK_SURFACES = [
  SURFACES_HIGH_CONTRAST.panel,
  SURFACES_HIGH_CONTRAST.panelRaised,
  SURFACES_HIGH_CONTRAST.control,
  SURFACES_HIGH_CONTRAST.selectedRow,
  SURFACES_HIGH_CONTRAST.keyCap,
  SURFACES_HIGH_CONTRAST.bannerError,
];

describe("overlay text styles as custom properties", () => {
  it("draws every style with the plain palette as the fallback of its custom properties", () => {
    for (const style of OVERLAY_TEXT_STYLES) {
      const properties = textStyleProperties(style.name);
      const css = textStyle(style.name);
      expect(css.color).toBe(`var(${properties.text}, ${style.text})`);
      expect(css.background).toBe(`var(${properties.background}, ${style.background})`);
    }
  });

  it("gives every panel and Health_State badge a transparent border that forced colors draw", () => {
    expect(FORCED_BORDER).toBe("1px solid transparent");
    expect(PANEL_STYLE.border).toBe(FORCED_BORDER);
    for (const style of OVERLAY_TEXT_STYLES) {
      const border = textStyle(style.name).border;
      expect(border).toBe(style.name.startsWith("health-badge-") ? FORCED_BORDER : undefined);
    }
    expect(BUTTON_STYLE.borderStyle).toBe("solid");
  });
});

describe("prefers-contrast: more (Req 23.4)", () => {
  const block = mediaBlock("prefers-contrast: more");

  it("puts the increased-contrast palette in place of every text style", () => {
    for (const style of OVERLAY_TEXT_STYLES_HIGH_CONTRAST) {
      const properties = textStyleProperties(style.name);
      expect(block).toContain(`${properties.text}: ${style.text};`);
      expect(block).toContain(`${properties.background}: ${style.background};`);
    }
  });

  it("draws the focus ring at least 3 CSS pixels wide in the increased-contrast colour", () => {
    expect(FOCUS_RING_WIDTH_HIGH_CONTRAST_PX).toBeGreaterThanOrEqual(3);
    expect(block).toContain(`--rw-focus-ring: ${TEXT_COLOURS_HIGH_CONTRAST.focus};`);
    expect(block).toMatch(
      new RegExp(
        `\\.${OVERLAY_CLASS} :focus-visible \\{\\s*outline: ${FOCUS_RING_WIDTH_HIGH_CONTRAST_PX}px solid var\\(--rw-focus-ring`,
      ),
    );
    expect(block).toContain(`--rw-control-border: ${CONTROL_BORDER_HIGH_CONTRAST};`);
  });

  it("holds the control borders and the focus ring to 4.5:1 against the surfaces around them", () => {
    for (const surface of DARK_SURFACES) {
      expect(contrastRatio(CONTROL_BORDER_HIGH_CONTRAST, surface), surface).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        contrastRatio(TEXT_COLOURS_HIGH_CONTRAST.focus, surface),
        surface,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("forced-colors: active (Req 23.1 to 23.3)", () => {
  const block = mediaBlock("forced-colors: active");

  it("follows the increased-contrast block, so the system colours win where both apply", () => {
    expect(OVERLAY_STYLESHEET.indexOf("@media (forced-colors: active)")).toBeGreaterThan(
      OVERLAY_STYLESHEET.indexOf("@media (prefers-contrast: more)"),
    );
  });

  it("draws control borders in a system colour and the focus ring in the highlight colour", () => {
    expect(block).toContain(":is(button, input, select, textarea, summary)");
    expect(block).toContain("border: 1px solid ButtonText;");
    expect(block).toContain("--rw-focus-ring: Highlight;");
    expect(block).toContain("outline-color: Highlight;");
  });

  it("shows the forced-only text, hidden otherwise, and keeps the Legend samples' colours", () => {
    const hidden = OVERLAY_STYLESHEET.slice(
      OVERLAY_STYLESHEET.indexOf(`.${FORCED_ONLY_CLASS} {`),
      OVERLAY_STYLESHEET.indexOf("@media"),
    );
    expect(hidden).toContain("position: absolute;");
    expect(hidden).toContain("clip-path: inset(50%);");
    expect(block).toMatch(new RegExp(`\\.${FORCED_ONLY_CLASS} \\{\\s*position: static;`));
    expect(block).toMatch(
      new RegExp(`\\.${LEGEND_SAMPLE_CLASS} \\{\\s*forced-color-adjust: none;\\s*\\}`),
    );
  });

  it("leaves the Hall_View canvas out of every overlay rule", () => {
    expect(OVERLAY_STYLESHEET).not.toMatch(/canvas/);
  });
});
