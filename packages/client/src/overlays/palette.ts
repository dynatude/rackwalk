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

/**
 * The hall palette: the Base_Lighting surface colours of the Hall_View, distinct from the overlay
 * palette above (hall-polish design.md, design choice 2 and the table of "The shading model and
 * Base_Lighting"). Every value is an opaque `#rrggbb` sRGB base colour before the face shades of
 * `render-model/shading.ts`. The frame tints of the Rack_Kinds live in their Rack_Looks (design
 * choice 4), and the Availability_Zone tints in `render-model/color-by.ts` (design choice 6);
 * Properties 3, 4, and 12 check these values together with those two sources.
 */
export const HALL_COLOURS = {
  /** The plain Rack_Frame tint: a neutral grey at CIELAB L* about 22 (Req 2.3). */
  rackFrame: "#333435",
  /** The face plate of a unit drawn with its appearance (Req 2.4). */
  unitFace: "#4f5761",
  /** The alternate shade of an appearance face plate, 1.10:1 against `unitFace` (Req 2.5). */
  unitFaceAlternate: "#555d68",
  /** The face plate of a plain unit without an appearance (Req 2.4). */
  unitFacePlain: "#5c6570",
  /**
   * The alternate shade of a plain face plate, 1.10:1 against `unitFacePlain` (Req 2.6): its
   * linear RGB scaled by one factor, so the hue stays (hall-polish task 6.5).
   */
  unitFacePlainAlternate: "#626b77",
  /**
   * The one neutral colour of every light of a drive bay and every link light of a port of a
   * Face_Design, the same whatever the state of the Equipment item (hall-polish Requirement 29,
   * criterion 11; decisions item 65): CIELAB L* 40.6, relative luminance 0.116, CIEDE2000 from
   * the Health_State colours Healthy 37.7, Degraded 46.7, Critical 36.7, Unknown 24.4 (at least
   * 20), measured with `labOf` and `ciede2000`.
   */
  patternLight: "#5c6066",
  /** The Blanking_Panel over an empty Rack_Slot, darker than every frame front (Req 2.6, 2.8). */
  blankingPanel: "#24272c",
  /**
   * The Rack_Core that closes each Rack between its Equipment face planes (hall-polish
   * Requirement 38, criteria 1 and 3; design choice 41; drawn by task 60.4). On a face along z,
   * luminance 0.0085: below the Blanking_Panel's 0.0201 and the darkest of the 357 face colours
   * that a plate can take (the four neutral faces, `PLATE_COLOURS`, every colour of
   * `stepPalette(1)` to `stepPalette(256)`, and the twelve `AVAILABILITY_ZONE_TINTS`), 0.0771 for
   * `#005a42`. CIEDE2000 from the Health_State colours: Healthy 54.8, Degraded 71.9, Critical
   * 52.8, Unknown 48.7 (at least 20; Req 1.8).
   */
  rackCore: "#15171a",
  /** The floor tile, a top face (Req 7.1). */
  floorTile: "#2a2d31",
  /**
   * The floor outline of each Free_Rack_Position (hall-polish Requirement 44, criteria 5 and 6;
   * design choice 48), drawn on the plain floor tile of the end aisle. Measured with
   * `onScreenContrast` on a top face against `floorTile` on a top face: 1.21 (1.1 to 1.3,
   * quieter than the block outlines at 1.5). CIEDE2000 from the Health_State colours as drawn on
   * a top face: Healthy 43.3, Degraded 54.6, Critical 41.8, Unknown 33.7 (at least 20; Req 1.8).
   */
  freeRackOutline: "#33363a",
  /** The Cable_Trays and the Rack_Beacon masts, darker than every frame front (Req 7.1, 7.2). */
  cableTray: "#1c1f23",
  /**
   * The vertical power strip in each rear channel, a plain bar without Health_State lights
   * (Req 7.5, 7.6). On a face along z, luminance 0.0210; 1.18 to 1.20 against the rear face of each
   * of the five frame tints (at most 1.3).
   */
  powerStrip: "#26282b",
  /**
   * The vertical cable manager at each rear opening, a plain bar (Req 7.5, 7.6). On a face along
   * z, luminance 0.0271; 1.09 to 1.10 against the rear face of each frame tint (at most 1.3).
   */
  cableManager: "#2c2e31",
  /**
   * The dark bezel window in which each Status_LED sits, the face around the LED in every
   * Health_State and Color_By_Mode (Req 7.3). Measured with `onScreenContrast` (the LED emissive,
   * the window on a face along z, luminance 0.0051), against the 357 face colours that a plate
   * can take: the four neutral faces, `PLATE_COLOURS`, every colour of `stepPalette(1)` to
   * `stepPalette(256)`, and the twelve `AVAILABILITY_ZONE_TINTS`. The Status_LED against its
   * window: Healthy 6.86, Degraded 10.62, Critical 6.30, Unknown 7.22, so at least 6.30 whatever
   * the plate colour (at least 3; the design's scratch check found at least 6). The window against
   * the plate around it: at least 2.31. Without the window, the LED against the nearest plate colour
   * would fall to 1.00 (Critical), 1.03 (Healthy), 1.09 (Unknown), and 1.60 (Degraded).
   */
  statusLedBezel: "#0e1012",
  /**
   * The cool tint of each Cold_Aisle floor (Req 5.3): CIELAB L* 19.7, chroma 7.5 (at most 12);
   * on a top face, luminance 0.055, below the lightest Equipment face (Req 7.4).
   */
  coldAisle: "#26313a",
  /** The warm tint of each Hot_Aisle floor (Req 5.3): CIELAB L* 20.4, chroma 6.5 (at most 12). */
  hotAisle: "#3a2f2a",
  /** The walls (Req 5.5): a neutral grey, CIELAB L* 26.5, chroma 4.2. */
  wall: "#3b3f45",
  /** The door behind the Hall_Entrance (Req 5.6), lighter than the wall: L* 32.1. */
  door: "#474c53",
  /**
   * The Cooling_Units at the outer Row ends (Req 5.7): L* 30.0, chroma 3.6; on a top face,
   * luminance 0.118, below the lightest Equipment face (Req 7.4).
   */
  coolingUnit: "#43474c",
  /** The plate of each aisle sign (Req 5.4), dark behind its light text: L* 13.5. */
  aisleSign: "#1e2329",
  /** The ceiling, seen from below under the bottom shade (Req 7.2). */
  ceiling: "#6a7079",
  /** The Light_Fixtures, emissive: the one Decoration brighter than the faces (Req 7.4). */
  lightFixture: "#f6f6f6",
  /** The fog colour, which is also the clear colour of the Hall_View. */
  fog: "#1b1f24",
} as const;

export type HallColourName = keyof typeof HALL_COLOURS;

/**
 * The text colours of the labels drawn over the hall surfaces (hall-polish task 10.6; Req 9.11):
 * opaque `#rrggbb` colours, light on the dark hall palette, each at least 4.5:1 against the surface
 * behind it under Base_Lighting with a margin (Property 18 measures them with `onScreenContrast`).
 * Kept apart from `HALL_COLOURS`, whose entries are surface colours that the hierarchy and
 * Decoration properties check.
 */
export const HALL_TEXT_COLOURS = {
  /** The Rack label on the top cap, over the Rack_Frame tint of its Rack_Look. */
  rackLabel: "#f2f4f7",
  /** The title line of a Row sign, the Short_Row_Name, over the Cooling_Unit's end face. */
  rowSign: "#f2f4f7",
  /** The secondary line of a Row sign, such as the Availability_Zone, over the same face. */
  rowSignDetail: "#d5dbe2",
  /** The text of an aisle sign, over its plate (`HALL_COLOURS.aisleSign`). */
  aisleSign: "#f2f4f7",
  /** The Rack_Slot numbers on the Rack_Frame posts, over the Rack_Frame tint. */
  slotNumber: "#c9d0d8",
  /** The face labels of Equipment, over the face plates and their Color_By colours. */
  faceLabel: "#ffffff",
} as const;

export type HallTextColourName = keyof typeof HALL_TEXT_COLOURS;

/**
 * The dark plate behind each face label while the face takes a Color_By face colour (hall-polish
 * task 10.7, user decision: a dark backing, the `stepPalette` palettes kept). The lighter step
 * colours, up to `#7c94ea`, leave white text at 2.88 (4.5 needed); over this plate, on a face
 * along z, the face label `#ffffff` keeps 18.0 and `#f2f4f7` 16.3. Not a Health_State colour.
 * Kept apart from `HALL_COLOURS`, whose entries the hierarchy and Decoration properties check.
 */
export const LABEL_BACKING = "#14171a";

/**
 * The backlight of the lit Text_Windows of the Equipment item under the pointer, with keyboard
 * focus, or selected (hall-polish Requirement 31, criteria 11 to 13; design choice 37; task 60.5).
 * Measured with `labOf`, `ciede2000`, `relativeLuminance`, and `onScreenContrast` on a face along
 * z: CIELAB L* 48.0, chroma 0.00, relative luminance 0.168, below every Health_State colour
 * (Critical 0.297 the lowest). CIEDE2000 from the Health_State colours: Healthy 30.2, Degraded
 * 38.5, Critical 30.2, Unknown 16.6 (at least 15). Against the unlit window, the Name_Zone of an
 * appearance face: `unitFace` 1.52, `unitFaceAlternate` 1.39 (at least 1.3). The texts of a lit
 * Text_Window are drawn in `HALL_TEXT_COLOURS.faceLabel`, 4.81 against it (at least 4.5), because
 * `TEXT_COLOURS.primary`, the unlit face text, would keep only 4.36. Not a Health_State colour;
 * kept apart from `HALL_COLOURS` as `LABEL_BACKING` is.
 */
export const TEXT_WINDOW_BACKLIGHT = "#727272";

/**
 * The backlight of a lit Text_Window on a face whose plate `TEXT_WINDOW_BACKLIGHT` leaves under
 * 1.3:1, the plain unit faces (`unitFacePlain` 1.23, `unitFacePlainAlternate` 1.12 against it):
 * a darker neutral, chosen by `textWindowBacklight` (`render-model/equipment-instances.ts`).
 * Measured as above: CIELAB L* 34.0, chroma 0.00, relative luminance 0.080; CIEDE2000 Healthy 39.8,
 * Degraded 50.3, Critical 38.5, Unknown 31.8; against `unitFacePlain` 1.36 and
 * `unitFacePlainAlternate` 1.49; `HALL_TEXT_COLOURS.faceLabel` against it 8.06.
 */
export const TEXT_WINDOW_BACKLIGHT_DARK = "#505050";

/**
 * The dark rim of at least `OUTLINE_RIM_PIXELS` (`render-model/highlight-instances.ts`) on both
 * sides of every highlight line, so each outline is seen against the rim whatever face, Color_By
 * colour, or Rack_Frame lies around it (hall-polish task 10.7, user decision). Every highlight
 * colour keeps at least 6.79 against it (the Health_Summary `#e070ff`; the outlines of Req 10.3
 * at least 10.79, the Association_Highlight `#4fd8ff`); without it the Association_Highlight fell
 * to 1.72 over the lightest step colour (3 needed). Not a Health_State colour.
 */
export const OUTLINE_RIM = "#14171a";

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

/**
 * The increased-contrast surfaces (hall-polish task 22.8; Requirement 23, criterion 4), used in
 * place of `SURFACES` by the Overlay_Panels while the browser reports `prefers-contrast: more`:
 * darker panels, a lighter tooltip, and banners whose text keeps 7:1.
 */
export const SURFACES_HIGH_CONTRAST = {
  panel: "#0b0d10",
  panelRaised: "#15191e",
  control: "#1c2128",
  selectedRow: "#0a3a6b",
  keyCap: "#2a323c",
  tooltip: "#ffffff",
  bannerWarning: "#ffd24d",
  bannerError: "#6b0f0f",
} as const satisfies Readonly<Record<SurfaceName, string>>;

/** The increased-contrast text colours, used in place of `TEXT_COLOURS` (Req 23.4). */
export const TEXT_COLOURS_HIGH_CONTRAST = {
  primary: "#ffffff",
  muted: "#d0d6de",
  link: "#b8dcff",
  error: "#ffbdbd",
  focus: "#ffe08a",
  onTooltip: "#000000",
  onBannerWarning: "#000000",
  onBannerError: "#ffffff",
  onHealth: "#000000",
} as const satisfies Readonly<Record<keyof typeof TEXT_COLOURS, string>>;

/**
 * The Health_State colours of the overlays under increased contrast: the same green, amber, red,
 * and grey, lighter, so that black badge text and the colours as text on the panel keep 7:1 (Req
 * 23.4). Only the Overlay_Panels use them: the Hall_View canvas and the Legend's samples keep
 * `HEALTH_COLOURS` (Req 23.3, 23.7).
 */
export const HEALTH_COLOURS_HIGH_CONTRAST = {
  Healthy: "#5fd068",
  Degraded: "#ffc233",
  Critical: "#ff8080",
  Unknown: "#b8bec6",
} as const satisfies Readonly<Record<HealthState, string>>;

/**
 * The colour of every control border and of the focus ring under increased contrast. It is held
 * to 4.5:1 against every dark surface of `SURFACES_HIGH_CONTRAST` around a control (Req 23.4).
 */
export const CONTROL_BORDER_HIGH_CONTRAST = TEXT_COLOURS_HIGH_CONTRAST.muted;

/** The width of the focus ring under increased contrast, in CSS pixels (Req 23.4: at least 3). */
export const FOCUS_RING_WIDTH_HIGH_CONTRAST_PX = 3;

const HC_SURFACE = SURFACES_HIGH_CONTRAST;
const HC_TEXT = TEXT_COLOURS_HIGH_CONTRAST;
const HC_HEALTH = HEALTH_COLOURS_HIGH_CONTRAST;

/**
 * The increased-contrast overlay palette (hall-polish design choice 23; Requirement 23, criteria 4
 * and 5): one entry for each entry of `OVERLAY_TEXT_STYLES`, under the same name, each at least
 * 7:1. `overlays/styles.ts` puts these colours in place of the plain ones while the browser reports
 * `prefers-contrast: more`; Property 31 checks every entry against 7:1.
 */
export const OVERLAY_TEXT_STYLES_HIGH_CONTRAST = [
  { name: "panel-text", text: HC_TEXT.primary, background: HC_SURFACE.panel },
  { name: "panel-muted-text", text: HC_TEXT.muted, background: HC_SURFACE.panel },
  { name: "panel-link-text", text: HC_TEXT.link, background: HC_SURFACE.panel },
  { name: "panel-error-text", text: HC_TEXT.error, background: HC_SURFACE.panel },
  { name: "notification-text", text: HC_TEXT.primary, background: HC_SURFACE.panelRaised },
  { name: "notification-muted-text", text: HC_TEXT.muted, background: HC_SURFACE.panelRaised },
  { name: "notification-link-text", text: HC_TEXT.link, background: HC_SURFACE.panelRaised },
  { name: "control-text", text: HC_TEXT.primary, background: HC_SURFACE.control },
  { name: "selected-row-text", text: HC_TEXT.primary, background: HC_SURFACE.selectedRow },
  { name: "key-cap-text", text: HC_TEXT.primary, background: HC_SURFACE.keyCap },
  { name: "tooltip-text", text: HC_TEXT.onTooltip, background: HC_SURFACE.tooltip },
  {
    name: "banner-warning-text",
    text: HC_TEXT.onBannerWarning,
    background: HC_SURFACE.bannerWarning,
  },
  { name: "banner-error-text", text: HC_TEXT.onBannerError, background: HC_SURFACE.bannerError },
  { name: "focus-ring", text: HC_TEXT.focus, background: HC_SURFACE.panel },
  { name: "focus-ring-raised", text: HC_TEXT.focus, background: HC_SURFACE.panelRaised },
  { name: "health-badge-healthy-text", text: HC_TEXT.onHealth, background: HC_HEALTH.Healthy },
  { name: "health-badge-degraded-text", text: HC_TEXT.onHealth, background: HC_HEALTH.Degraded },
  { name: "health-badge-critical-text", text: HC_TEXT.onHealth, background: HC_HEALTH.Critical },
  { name: "health-badge-unknown-text", text: HC_TEXT.onHealth, background: HC_HEALTH.Unknown },
  { name: "health-healthy-text", text: HC_HEALTH.Healthy, background: HC_SURFACE.panel },
  { name: "health-degraded-text", text: HC_HEALTH.Degraded, background: HC_SURFACE.panel },
  { name: "health-critical-text", text: HC_HEALTH.Critical, background: HC_SURFACE.panel },
  { name: "health-unknown-text", text: HC_HEALTH.Unknown, background: HC_SURFACE.panel },
] as const satisfies readonly (OverlayTextStyle & { readonly name: OverlayTextStyleName })[];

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
