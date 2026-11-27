// Shared inline styles of the Preact Overlay_Panels (hall-view design.md, design choice 5;
// Requirement 9, criterion 6). Every text colour here is one entry of `OVERLAY_TEXT_STYLES` in
// `palette.ts`, on the opaque background of that entry, so Property 23 covers what the overlays
// draw. Pure data: no DOM access.
//
// Inline styles cannot state `:focus-visible`, so `OVERLAY_STYLESHEET` holds the focus ring and
// the few rules that need selectors. The shell adds it once to the page (one `<style>` element)
// and every overlay root carries `OVERLAY_CLASS`.
import type { CSSProperties } from "preact";
import { type OverlayTextStyleName, overlayTextStyle, TEXT_COLOURS } from "./palette.js";

/** The class of every overlay root, which `OVERLAY_STYLESHEET` targets. */
export const OVERLAY_CLASS = "rw-overlay";

/** The text colour and opaque background of a palette text style. */
export function textStyle(name: OverlayTextStyleName): CSSProperties {
  const style = overlayTextStyle(name);
  return { color: style.text, background: style.background };
}

/** The rules that inline styles cannot express: the focus ring and key caps. */
export const OVERLAY_STYLESHEET = `
.${OVERLAY_CLASS} :focus-visible {
  outline: 2px solid ${TEXT_COLOURS.focus};
  outline-offset: 2px;
}
.${OVERLAY_CLASS} kbd {
  ${cssText(textStyle("key-cap-text"))}
  border-radius: 3px;
  padding: 0 4px;
  font-family: inherit;
}
`;

function cssText(style: CSSProperties): string {
  return `color: ${String(style.color)}; background: ${String(style.background)};`;
}

/** An Overlay_Panel: opaque panel surface with body text. */
export const PANEL_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  font: "14px/1.4 system-ui, sans-serif",
  padding: "8px 12px",
  borderRadius: "6px",
  boxSizing: "border-box",
  maxWidth: "360px",
};

/** The heading of an Overlay_Panel. */
export const HEADING_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  fontSize: "15px",
  fontWeight: 600,
  margin: "0 0 6px",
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
  border: `1px solid ${TEXT_COLOURS.muted}`,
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
  font: "14px/1.4 system-ui, sans-serif",
  padding: "6px 12px",
  margin: "0 0 4px",
  borderRadius: "4px",
};

/** An error banner (the Unavailable_Banner and the Disconnected_Banner). */
export const ERROR_BANNER_STYLE: CSSProperties = {
  ...textStyle("banner-error-text"),
  font: "14px/1.4 system-ui, sans-serif",
  padding: "6px 12px",
  margin: "0 0 4px",
  borderRadius: "4px",
};

/** A notice on the raised surface, such as the refresh notice or the removed-Data_Hall message. */
export const NOTICE_STYLE: CSSProperties = {
  ...textStyle("notification-text"),
  font: "14px/1.4 system-ui, sans-serif",
  padding: "6px 12px",
  margin: "0 0 4px",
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
