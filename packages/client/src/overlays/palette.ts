// The overlay palette: every text style of the Hall_View overlays as a text colour on an opaque
// background, and the Health_State colours (hall-view design.md, Overview idea 5 and "Accessibility
// and the frame-rate detector"; Requirement 9, criterion 6; Requirement 3, criterion 1). Pure data:
// no DOM, no `three`. The Preact overlays and the Hall_Renderer read their colours from here, and
// Property 23 checks every entry of `OVERLAY_TEXT_STYLES` against 4.5:1.
//
// Rules that keep the check meaningful:
// - Every colour is an opaque `#rrggbb` value. Overlay text never sits on a translucent surface,
//   so its contrast does not depend on the 3D scene behind the overlay.
// - Overlay text is drawn only as one of the styles in `OVERLAY_TEXT_STYLES`. A new text colour or
//   a new surface that carries text gets a new entry here, so Property 23 covers it.
// - The colours leave a margin above 4.5:1. The least ratio in the list is about 5.8 (Critical
//   text on the panel); most are above 7.
//
// The focus ring is not text, and WCAG asks 3:1 of it (non-text contrast). It is listed with the
// text styles and held to the same 4.5:1, so one check covers every overlay colour pair.
//
// The Health_State colours are green for Healthy, amber for Degraded, red for Critical, and grey
// for Unknown (Req 3.1). The Status_LEDs, the Rack_Beacons, and the Overview_Map use them as
// colours; the overlays also use them as text on the panel and as badges with dark text, and both
// uses are entries of `OVERLAY_TEXT_STYLES`.
import type { HealthState } from "@rackwalk/contract";

/** The opaque backgrounds on which overlay text appears. */
export const SURFACES = {
  /** Overlay_Panels: the Hall_Selector, the Health_Summary, the Association_Panel, search. */
  panel: "#15191e",
  /** Raised areas within a panel: Notification_Center entries, the Keyboard_Help list. */
  panelRaised: "#232a33",
  /** Buttons and other controls, such as the Next_Issue_Control and the Clear_Selection_Control. */
  control: "#2c343e",
  /** The selected or current row of a list, such as the open Data_Hall in the Hall_Selector. */
  selectedRow: "#1f4f80",
  /** Key caps in the Keyboard_Help. */
  keyCap: "#3a4552",
  /** Tooltips over the Hall_View. */
  tooltip: "#f2f4f7",
  /** Warning banners: the Stale_Indicator. */
  bannerWarning: "#ffc233",
  /** Error banners: the Unavailable_Banner and the Disconnected_Banner. */
  bannerError: "#8b1d1d",
} as const;

export type SurfaceName = keyof typeof SURFACES;

/** The text colours that appear on the surfaces. */
export const TEXT_COLOURS = {
  /** Body text on the dark surfaces. */
  primary: "#f2f4f7",
  /** Secondary text on the dark surfaces: timestamps, counts, hints. */
  muted: "#aab3bf",
  /** Links and link-styled controls, such as the Go_To_Control. */
  link: "#8fc7ff",
  /** Error messages inside a panel, such as a failed search. */
  error: "#ff9a9a",
  /** The keyboard focus ring. */
  focus: "#ffd166",
  /** Text on the light tooltip surface. */
  onTooltip: "#15191e",
  /** Text on the warning banner. */
  onBannerWarning: "#111418",
  /** Text on the error banner. */
  onBannerError: "#ffffff",
  /** Text on a Health_State colour, such as a Health_Summary badge. */
  onHealth: "#0b0d10",
} as const;

/**
 * The Health_State colours of Requirement 3, criterion 1: green Healthy, amber Degraded, red
 * Critical, grey Unknown. Shared by the Status_LEDs, the Rack_Beacons, the Overview_Map, and the
 * overlays.
 */
export const HEALTH_COLOURS = {
  Healthy: "#4caf50",
  Degraded: "#ffb300",
  Critical: "#ff5c5c",
  Unknown: "#9aa0a6",
} as const satisfies Readonly<Record<HealthState, string>>;

/** One overlay text style: a text colour on an opaque background. */
export interface OverlayTextStyle {
  /** A stable name by which overlays and tests refer to the style. */
  readonly name: string;
  /** The text colour, opaque `#rrggbb`. */
  readonly text: string;
  /** The opaque background colour the text sits on, `#rrggbb`. */
  readonly background: string;
}

/** Every overlay text style. Property 23 iterates over this list. */
export const OVERLAY_TEXT_STYLES = [
  { name: "panel-text", text: TEXT_COLOURS.primary, background: SURFACES.panel },
  { name: "panel-muted-text", text: TEXT_COLOURS.muted, background: SURFACES.panel },
  { name: "panel-link-text", text: TEXT_COLOURS.link, background: SURFACES.panel },
  { name: "panel-error-text", text: TEXT_COLOURS.error, background: SURFACES.panel },
  { name: "notification-text", text: TEXT_COLOURS.primary, background: SURFACES.panelRaised },
  { name: "notification-muted-text", text: TEXT_COLOURS.muted, background: SURFACES.panelRaised },
  { name: "notification-link-text", text: TEXT_COLOURS.link, background: SURFACES.panelRaised },
  { name: "control-text", text: TEXT_COLOURS.primary, background: SURFACES.control },
  { name: "selected-row-text", text: TEXT_COLOURS.primary, background: SURFACES.selectedRow },
  { name: "key-cap-text", text: TEXT_COLOURS.primary, background: SURFACES.keyCap },
  { name: "tooltip-text", text: TEXT_COLOURS.onTooltip, background: SURFACES.tooltip },
  {
    name: "banner-warning-text",
    text: TEXT_COLOURS.onBannerWarning,
    background: SURFACES.bannerWarning,
  },
  { name: "banner-error-text", text: TEXT_COLOURS.onBannerError, background: SURFACES.bannerError },
  { name: "focus-ring", text: TEXT_COLOURS.focus, background: SURFACES.panel },
  { name: "focus-ring-raised", text: TEXT_COLOURS.focus, background: SURFACES.panelRaised },
  {
    name: "health-badge-healthy-text",
    text: TEXT_COLOURS.onHealth,
    background: HEALTH_COLOURS.Healthy,
  },
  {
    name: "health-badge-degraded-text",
    text: TEXT_COLOURS.onHealth,
    background: HEALTH_COLOURS.Degraded,
  },
  {
    name: "health-badge-critical-text",
    text: TEXT_COLOURS.onHealth,
    background: HEALTH_COLOURS.Critical,
  },
  {
    name: "health-badge-unknown-text",
    text: TEXT_COLOURS.onHealth,
    background: HEALTH_COLOURS.Unknown,
  },
  { name: "health-healthy-text", text: HEALTH_COLOURS.Healthy, background: SURFACES.panel },
  { name: "health-degraded-text", text: HEALTH_COLOURS.Degraded, background: SURFACES.panel },
  { name: "health-critical-text", text: HEALTH_COLOURS.Critical, background: SURFACES.panel },
  { name: "health-unknown-text", text: HEALTH_COLOURS.Unknown, background: SURFACES.panel },
] as const satisfies readonly OverlayTextStyle[];

export type OverlayTextStyleName = (typeof OVERLAY_TEXT_STYLES)[number]["name"];

const STYLE_BY_NAME: ReadonlyMap<string, OverlayTextStyle> = new Map(
  OVERLAY_TEXT_STYLES.map((style) => [style.name, style]),
);

/** The overlay text style of the given name. */
export function overlayTextStyle(name: OverlayTextStyleName): OverlayTextStyle {
  const style = STYLE_BY_NAME.get(name);
  if (style === undefined) {
    throw new Error(`Unknown overlay text style ${JSON.stringify(name)}`);
  }
  return style;
}

/** The text style of a Health_State badge: dark text on the Health_State colour. */
export const HEALTH_BADGE_STYLE = {
  Healthy: "health-badge-healthy-text",
  Degraded: "health-badge-degraded-text",
  Critical: "health-badge-critical-text",
  Unknown: "health-badge-unknown-text",
} as const satisfies Readonly<Record<HealthState, OverlayTextStyleName>>;

/** The text style of a Health_State name or count written in its colour on the panel. */
export const HEALTH_TEXT_STYLE = {
  Healthy: "health-healthy-text",
  Degraded: "health-degraded-text",
  Critical: "health-critical-text",
  Unknown: "health-unknown-text",
} as const satisfies Readonly<Record<HealthState, OverlayTextStyleName>>;
