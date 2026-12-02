// Shared inline styles of the Preact Overlay_Panels (hall-view design.md, design choice 5;
// Requirement 9, criterion 6). Every text colour here is one entry of `OVERLAY_TEXT_STYLES` in
// `palette.ts`, on the opaque background of that entry, so Property 23 covers what the overlays
// draw. Pure data: no DOM access.
//
// Inline styles cannot state `:focus-visible`, so `OVERLAY_STYLESHEET` holds the focus ring and
// the few rules that need selectors. The shell adds it once to the page (one `<style>` element)
// and every overlay root carries `OVERLAY_CLASS`.
import type { CSSProperties } from "preact";
import {
  BUNDLED_FONT_FAMILY,
  BUNDLED_FONT_FILES,
  BUNDLED_FONT_STACK,
  fontFaceSource,
} from "../renderer/fonts.js";
import {
  CONTROL_BORDER_HIGH_CONTRAST,
  FOCUS_RING_WIDTH_HIGH_CONTRAST_PX,
  OVERLAY_TEXT_STYLES_HIGH_CONTRAST,
  type OverlayTextStyleName,
  overlayTextStyle,
  TEXT_COLOURS,
  TEXT_COLOURS_HIGH_CONTRAST,
} from "./palette.js";

/** The class of every overlay root, which `OVERLAY_STYLESHEET` targets. */
export const OVERLAY_CLASS = "rw-overlay";

/**
 * The attribute that names each region of the Overlay_Panels over the Hall_View (hall-polish
 * tasks.md, task 21.1; Requirement 11, criteria 1, 2, 6, and 7): `top` (the top bar), `side` (the
 * side panel) with `pinned` and `selection` inside it, and `folds` (the folded controls). A region
 * lets pointer input through to the Hall_View between its panels; each panel in it takes pointer
 * input. The administration Overlay_Panel is a panel of its own in the grid, not a region.
 */
export const OVERLAY_REGION_ATTRIBUTE = "data-overlay-region";

/** Set on each item of the `folds` region while its panel is open. */
export const FOLD_OPEN_ATTRIBUTE = "data-fold-open";

// ---- Forced colors and increased contrast (hall-polish task 22.8; Requirement 23) --------------
// Inline styles cannot hold media queries, so every colour that changes with the browser's
// contrast setting is a CSS custom property with the plain colour as its fallback. Without the
// media features nothing defines the properties and the overlays draw as before.
//
// - `prefers-contrast: more`: `OVERLAY_STYLESHEET` defines the properties of every text style from
//   `OVERLAY_TEXT_STYLES_HIGH_CONTRAST` (7:1), the control border and the focus ring from
//   `CONTROL_BORDER_HIGH_CONTRAST` and the increased-contrast focus colour (4.5:1), and widens the
//   focus ring to `FOCUS_RING_WIDTH_HIGH_CONTRAST_PX` (Req 23.4).
// - `forced-colors: active`: the browser draws text, backgrounds, and borders in the system
//   colours. Every panel and Health_State badge carries `FORCED_BORDER`, a transparent border that
//   the browser then draws in the system text colour, and every control a border; the focus ring
//   takes the system colour for highlights, and the `FORCED_ONLY_CLASS` text shows, such as the
//   Health_State name on each Health_Summary count (Req 23.1, 23.2). The Legend's samples
//   (`LEGEND_SAMPLE_CLASS`) keep their own colours (Req 23.3). Overlay icons are text glyphs in
//   the current text colour, so the browser draws them in the system text colour.
// - An inline style uses a `var()` only in a longhand property (`color`, `background`,
//   `border-color`), never inside a border shorthand.
// - The Hall_View canvas keeps its own colours in both modes (Req 23.7): `index.html` sets
//   `forced-color-adjust: none` on `#hall-canvas`, and the Hall_Renderer reads neither feature.

/** The custom properties that carry the text colour and the background of a text style. */
export function textStyleProperties(name: OverlayTextStyleName): {
  text: `--rw-${string}`;
  background: `--rw-${string}`;
} {
  return { text: `--rw-${name}-fg`, background: `--rw-${name}-bg` };
}

/**
 * The border of every panel and badge: transparent, so it does not show, until the browser forces
 * colors and draws it in the system text colour (Req 23.1).
 */
export const FORCED_BORDER = "1px solid transparent";

/** The colour of every control border; the increased-contrast and the system colour replace it. */
const CONTROL_BORDER_COLOUR = `var(--rw-control-border, ${TEXT_COLOURS.muted})`;

/** The colour of the focus ring; the increased-contrast and the system colour replace it. */
const FOCUS_RING_COLOUR = `var(--rw-focus-ring, ${TEXT_COLOURS.focus})`;

/**
 * Text hidden visually unless the browser forces colors, where colour no longer tells a badge's
 * Health_State apart (Req 23.2). Screen readers do not need it: such text is `aria-hidden`
 * beside an accessible name that states the Health_State.
 */
export const FORCED_ONLY_CLASS = "rw-forced-only";

/** The colour samples of the Legend, which keep their own colours under forced colors (Req 23.3). */
export const LEGEND_SAMPLE_CLASS = "rw-legend-sample";

/**
 * The text colour and opaque background of a palette text style, as custom properties whose
 * fallbacks are the plain palette; a Health_State badge style also carries `FORCED_BORDER`.
 */
export function textStyle(name: OverlayTextStyleName): CSSProperties {
  const style = overlayTextStyle(name);
  const properties = textStyleProperties(name);
  const colours: CSSProperties = {
    color: `var(${properties.text}, ${style.text})`,
    background: `var(${properties.background}, ${style.background})`,
  };
  return name.startsWith("health-badge-") ? { ...colours, border: FORCED_BORDER } : colours;
}

/** The custom properties of the increased-contrast palette, one declaration per line. */
const HIGH_CONTRAST_PROPERTIES = [
  ...OVERLAY_TEXT_STYLES_HIGH_CONTRAST.flatMap((style) => {
    const properties = textStyleProperties(style.name);
    return [`${properties.text}: ${style.text};`, `${properties.background}: ${style.background};`];
  }),
  `--rw-control-border: ${CONTROL_BORDER_HIGH_CONTRAST};`,
  `--rw-focus-ring: ${TEXT_COLOURS_HIGH_CONTRAST.focus};`,
].join("\n    ");

/** The overlay text font: the bundled IBM Plex Sans (hall-polish design choice 10). */
const OVERLAY_FONT = `14px/1.4 ${BUNDLED_FONT_STACK}`;

/** One `@font-face` rule per bundled weight, on the same asset URLs as `renderer/fonts.ts`. */
const FONT_FACE_RULES = BUNDLED_FONT_FILES.map(
  (file) => `@font-face {
  font-family: "${BUNDLED_FONT_FAMILY}";
  font-style: normal;
  font-weight: ${file.weight};
  font-display: swap;
  src: ${fontFaceSource(file)};
}`,
).join("\n");

/** The rules that inline styles cannot express: the bundled font, the focus ring, and key caps. */
export const OVERLAY_STYLESHEET = `
${FONT_FACE_RULES}
.${OVERLAY_CLASS} :focus-visible {
  outline: 2px solid ${FOCUS_RING_COLOUR};
  outline-offset: 2px;
}
.${FORCED_ONLY_CLASS} {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-contrast: more) {
  :root {
    ${HIGH_CONTRAST_PROPERTIES}
  }
  .${OVERLAY_CLASS} :focus-visible {
    outline: ${FOCUS_RING_WIDTH_HIGH_CONTRAST_PX}px solid ${FOCUS_RING_COLOUR};
  }
  .${OVERLAY_CLASS} :is(input:not([type="checkbox"]):not([type="radio"]), select, textarea) {
    border: 1px solid ${CONTROL_BORDER_COLOUR};
  }
}
@media (forced-colors: active) {
  :root {
    --rw-control-border: ButtonText;
    --rw-focus-ring: Highlight;
  }
  .${OVERLAY_CLASS} :is(button, input, select, textarea, summary) {
    border: 1px solid ButtonText;
  }
  .${OVERLAY_CLASS} :focus-visible {
    outline-color: Highlight;
  }
  .${FORCED_ONLY_CLASS} {
    position: static;
    width: auto;
    height: auto;
    margin: 0;
    overflow: visible;
    clip: auto;
    clip-path: none;
    white-space: normal;
  }
  .${LEGEND_SAMPLE_CLASS} {
    forced-color-adjust: none;
  }
}
.${OVERLAY_CLASS} kbd {
  ${cssText(textStyle("key-cap-text"))}
  border-radius: 3px;
  padding: 0 4px;
  font-family: inherit;
}
[${OVERLAY_REGION_ATTRIBUTE}] {
  pointer-events: none;
}
[${OVERLAY_REGION_ATTRIBUTE}] > :not([${OVERLAY_REGION_ATTRIBUTE}]) {
  pointer-events: auto;
}
[${OVERLAY_REGION_ATTRIBUTE}="top"] > * {
  max-height: 40vh;
  overflow-y: auto;
}
[${OVERLAY_REGION_ATTRIBUTE}="folds"] > [${FOLD_OPEN_ATTRIBUTE}] {
  order: 1;
  flex-basis: 100%;
  max-height: 100%;
  overflow-y: auto;
}
`;

function cssText(style: CSSProperties): string {
  return `color: ${String(style.color)}; background: ${String(style.background)};`;
}

/**
 * An Overlay_Panel: opaque panel surface with body text. The padding, and the heading margin
 * below, are tight because the pinned panels must fit a 1366×768 viewport within 25 percent of
 * its area (hall-polish task 22.11; Requirement 11, criterion 5).
 */
export const PANEL_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  font: OVERLAY_FONT,
  padding: "6px 10px",
  border: FORCED_BORDER,
  borderRadius: "6px",
  boxSizing: "border-box",
  maxWidth: "360px",
};

/** The heading of an Overlay_Panel. */
export const HEADING_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  fontSize: "15px",
  fontWeight: 600,
  margin: "0 0 4px",
};

/** A sub-heading within an Overlay_Panel, such as a Cloud_Connection in the Hall_Selector. */
export const SUBHEADING_STYLE: CSSProperties = {
  ...textStyle("panel-muted-text"),
  fontSize: "13px",
  fontWeight: 600,
  margin: "8px 0 4px",
};

/** Secondary text on the panel: counts, hints, empty states. */
export const MUTED_STYLE: CSSProperties = { ...textStyle("panel-muted-text"), margin: "4px 0" };

/** An error message on the panel. */
export const ERROR_STYLE: CSSProperties = { ...textStyle("panel-error-text"), margin: "4px 0" };

/** A list without bullets or indent. */
export const LIST_STYLE: CSSProperties = { listStyle: "none", margin: 0, padding: 0 };

/** A button on the control surface. */
export const BUTTON_STYLE: CSSProperties = {
  ...textStyle("control-text"),
  font: "inherit",
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: CONTROL_BORDER_COLOUR,
  borderRadius: "4px",
  padding: "4px 8px",
  margin: "2px 0",
  cursor: "pointer",
};

/** A full-width list button, such as a Data_Hall or a search result. */
export const ROW_BUTTON_STYLE: CSSProperties = {
  ...BUTTON_STYLE,
  display: "flex",
  justifyContent: "space-between",
  gap: "8px",
  width: "100%",
  textAlign: "left",
};

/** The selected or current row, such as the open Data_Hall in the Hall_Selector. */
export const SELECTED_ROW_BUTTON_STYLE: CSSProperties = {
  ...ROW_BUTTON_STYLE,
  ...textStyle("selected-row-text"),
};

/** A warning banner (the Stale_Indicator). */
export const WARNING_BANNER_STYLE: CSSProperties = {
  ...textStyle("banner-warning-text"),
  font: OVERLAY_FONT,
  padding: "6px 12px",
  margin: "0 0 4px",
  border: FORCED_BORDER,
  borderRadius: "4px",
};

/** An error banner (the Unavailable_Banner and the Disconnected_Banner). */
export const ERROR_BANNER_STYLE: CSSProperties = {
  ...textStyle("banner-error-text"),
  font: OVERLAY_FONT,
  padding: "6px 12px",
  margin: "0 0 4px",
  border: FORCED_BORDER,
  borderRadius: "4px",
};

/** A notice on the raised surface, such as the refresh notice or the removed-Data_Hall message. */
export const NOTICE_STYLE: CSSProperties = {
  ...textStyle("notification-text"),
  font: OVERLAY_FONT,
  padding: "6px 12px",
  margin: "0 0 4px",
  border: FORCED_BORDER,
  borderRadius: "4px",
};

/** A definition list of label and value pairs. */
export const FIELD_LIST_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "max-content 1fr",
  columnGap: "8px",
  rowGap: "2px",
  margin: "4px 0",
};

/** The label of a field in `FIELD_LIST_STYLE`. */
export const FIELD_LABEL_STYLE: CSSProperties = { ...textStyle("panel-muted-text"), margin: 0 };

/** The value of a field in `FIELD_LIST_STYLE`. */
export const FIELD_VALUE_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  margin: 0,
  overflowWrap: "anywhere",
};

/** Hidden visually, still read by screen readers, such as a `<legend>` that names a group. */
export const VISUALLY_HIDDEN: CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  margin: "-1px",
  padding: "0",
  border: "0",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};

// ---- The regions of the Overlay_Panels (hall-polish task 21.1) ----------------------------------
// `#overlay-root` in `index.html` is a fixed grid over the Hall_View: the side panel's column, the
// open hall, and the folded controls' column, in a row for the top bar and a row below it. Each
// region below places itself in that grid.

/** The top bar: the Position_Readout, the banners and messages, and the search field. */
export const TOP_BAR_STYLE: CSSProperties = {
  gridColumn: "1 / 3",
  gridRow: "1",
  display: "flex",
  flexWrap: "wrap",
  alignItems: "flex-start",
  gap: "8px",
  minWidth: 0,
};

/** The side panel: the pinned controls, then the Association_Panel and the details. */
export const SIDE_PANEL_STYLE: CSSProperties = {
  gridColumn: "1",
  gridRow: "2",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  minHeight: 0,
  overflowY: "auto",
};

/** The pinned controls of the side panel, which keep their height. */
export const PINNED_STYLE: CSSProperties = {
  flex: "none",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

/** The Association_Panel and the details, which scroll on their own (Req 11.6). */
export const SELECTION_AREA_STYLE: CSSProperties = {
  flex: "0 1 auto",
  minHeight: 0,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

/** The folded controls at the top right; an open one takes a line of its own below them. */
export const FOLDS_STYLE: CSSProperties = {
  gridColumn: "3",
  gridRow: "1 / 3",
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "flex-end",
  alignContent: "flex-start",
  alignItems: "flex-start",
  gap: "6px",
  maxWidth: "400px",
  minHeight: 0,
  overflowY: "auto",
};

/** One folded control and, while it is open, its panel. */
export const FOLD_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-end",
  gap: "4px",
};

/** The administration Overlay_Panel over the open hall, apart from the pinned controls (Req 11.7). */
export const ADMIN_OVERLAY_STYLE: CSSProperties = {
  ...PANEL_STYLE,
  gridColumn: "2",
  gridRow: "2",
  alignSelf: "start",
  justifySelf: "center",
  width: "min(720px, 100%)",
  maxWidth: "none",
  maxHeight: "100%",
  overflowY: "auto",
};
