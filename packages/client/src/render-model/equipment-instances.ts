// The instance data of the Equipment layer (hall-view tasks.md, task 15.3; design choices 2, 9,
// 14; Requirement 1, criteria 4, 5, 6, 10, 11; Requirement 3, criteria 1, 4, 5, 6; Requirement
// 4, criterion 18; Requirement 9, criterion 5; Requirement 10, criterion 5). Pure: no `three`, no
// DOM (design choice 3). `../renderer/equipment-layer.ts` writes what this module returns into
// instanced meshes and text quads.
//
// One `EquipmentInstance` per resolved Equipment item of the geometry, with the data of both of
// its faces:
// - the face plate in the kind's appearance (its face style) or as the plain unit
//   (`resolveAppearance`, Property 3), with the plain unit labelled with the Equipment_Kind name on
//   front and rear (Requirement 1, criteria 10, 11); the plate takes the two alternating unit
//   shades of `PLATE_COLOURS` by the order of the first Rack_Slots within each Rack
//   (`unitShadeIndex`; hall-polish Requirement 2, criteria 4 to 6). Empty Rack_Slots hold
//   Blanking_Panels, which `static-hall.ts` draws: they are no Equipment item here and carry no
//   Status_LED, label, face marker, or shape feature (hall-polish Requirement 2, criterion 8);
// - the Status_LED in the colour of the Equipment item's Health_State, which already counts its
//   counted Components (`equipmentHealthState`; Requirement 3, criterion 1; Requirement 10,
//   criterion 5), and beside it the icon shape of that Health_State (Requirement 3, criterion 4);
//   the Status_LED sits in a dark bezel window (`STATUS_LED_BEZEL_COLOUR`), the face around it in
//   every Health_State and Color_By_Mode (hall-polish Requirement 7, criterion 3);
// - while the plate takes a Color_By face colour (`EquipmentInstanceInput.faceColour`), a dark
//   backing behind the face label (`LABEL_BACKING_COLOUR`), so the label keeps 4.5 over the
//   lighter palette colours (hall-polish Requirement 9, criterion 11; task 10.7, user decision);
// - on every VM_Server, the VM_Marker on both faces: a bold diagonal hatch band and the letters
//   "VM" (design choice 14; Requirement 1, criteria 4, 5). A Host_Server never has it;
// - on the front of every VM_Server, the Power_Button (hall-polish task 62.4; Requirements 36 and
//   37): the ring in the Ring_Form of the displayed Power_State and Activity_Step (`ringForm`),
//   the cap, and on the cap the Power_Indicator symbol of the VM's Power_State
//   (`vmPowerIndicator`; Requirement 3, criterion 6), which fades from 7 to 4 pixels while the cap
//   and ring keep their size at every distance.
//
// Which faces a frame draws comes from `faceIndicators` (`draw-set.ts`): a face's plate, Status_LED,
// icon, labels, and Power_Indicator are drawn exactly when its Status_LED is, and the VM_Marker of
// a VM_Server face exactly when `vmMarker` says so, which is the same predicate (Requirement 1,
// criterion 6; Requirement 4, criterion 18). `equipmentFrameBatches` groups the drawn faces by the
// mesh that draws them; a Critical Status_LED goes to the blinking batch, which the layer shows
// for the first half of each second, or always while reduced motion is requested
// (`criticalLedLit`; Requirement 3, criterion 5; Requirement 9, criterion 5).
//
// Face layout, in the face frame of `PlaneRect` as a viewer in front of the face sees it (hall-polish
// task 60.2): the front follows the zones of its Face_Design (`faceDesignLayout`): the Type_Accent
// on the left rack ear; in the Name_Zone the entity's name on the upper line and on the lower line
// the Quantity_Gauges side by side, or the Resource_Category_Icon and the face label of a
// Sealed_Unit, or the face label; the Kind_Tag at the left end of the Pattern_Zone with a
// variant's caption beside it; and in the Control_Zone the Status_LED, its icon, and the
// Power_Indicator of a VM_Server. Each text lies in its Text_Window, cut by `fitText` with the
// Mono measure (`EquipmentInstanceInput.textMeasure`). The plate carries its Face_Design layer
// (`PlateInstance.faceLayer`) and its Type_Accent. The rear, from the left edge: the Type_Accent,
// the Status_LED, its icon, the Kind_Tag plate, and the face label a little right of the centre.
// The plate stands `PLATE_OFFSET` off
// the face, the indicators and the text a little further, and all of them stay closer to the face
// than the Components (`COMPONENT_FACE_OFFSET`), so a Component is never hidden behind them.
//
// Hall-polish task 14.2 adds:
// - the Quantity_Gauges of an appearance on the faces of its gauge area (`layoutGauges`,
//   `EquipmentAppearance.gaugeArea`): per gauge an outline of four bars, the lit and unlit pips or
//   the filled length, and a question mark for a gauge without a value (Requirement 4, criteria 1
//   to 3), drawn by the layer as extra instances of its flat mesh;
// - the Color_By face colour (`colorByFaces`, from `faceColourFor`), which only the plates take:
//   the Status_LEDs keep the colour of their Health_State (Requirement 4, criteria 6, 7);
// - the size laws of `text-size.ts` (decisions item 3, confirmed), which `equipmentFrameBatches`
//   applies for a `SizeLawView`: each Status_LED, its bezel window, and each VM_Marker band at
//   least 2 pixels each way (Requirement 9, criterion 6); the Health_State icon beside each
//   Status_LED at least 6 pixels, as tall as the Equipment item from 4 to 6 pixels, and left out
//   under 4 (criterion 7), moved right where it grows so it stays clear of the Status_LED; each
//   face text at full strength from an em height of 7 pixels, faded from 7 to 4, and left out
//   under 4 (criterion 5); and the outline of the gauges of an active quantity Color_By_Mode at
//   least 2 pixels (Requirement 4, criterion 9). A label fades by blending its colour into the
//   opaque surface behind it (the backing or the plate), which is what an alpha fade over that
//   surface shows, so the opaque text pipeline is unchanged.
//
// Hall-polish task 32.6 lays out a gauge only where the Capability_Set reports its field
// (`shownGauges`: the feature under which the field is declared, Requirement 26, criterion 17),
// and draws the activity gauges as empty outlines while `activityStale` holds (criterion 18).
import type {
  EntityKey,
  ExtensionDeclarationPublic,
  FieldValue,
  FieldValues,
  HealthState,
  KindName,
  PanelFace,
  PowerState,
  RackId,
} from "@rackwalk/contract";
import {
  type FaceFurniture,
  type FaceLocalRect,
  faceLabelHeight,
  furniturePositions,
  INDICATOR_OFFSET,
  type KindTagPlacement,
  kindTagPlacement,
  LABEL_MAX_HEIGHT,
  MONO_BOUND_TEXT_MEASURE,
  PLATE_OFFSET,
  PLATE_SIDE_INSET,
  PLATE_VERTICAL_GAP,
  rearIndicatorShift,
  TEXT_OFFSET,
  type TextMeasure,
  typeAccentPlacement,
  UNKNOWN_POWER_TEXT,
} from "../geometry/face-layout.js";
import type { EquipmentGeometry, HallGeometry } from "../geometry/place-hall.js";
import {
  add3,
  distance3,
  type Mat4,
  mat4FromBasis,
  type PlaneRect,
  scale3,
  type Vec3,
} from "../geometry/vec.js";
import { equipmentHealthState } from "../health/displayed-health.js";
import {
  HALL_COLOURS,
  HALL_TEXT_COLOURS,
  HEALTH_COLOURS,
  LABEL_BACKING,
  TEXT_COLOURS,
  TEXT_WINDOW_BACKLIGHT,
  TEXT_WINDOW_BACKLIGHT_DARK,
} from "../overlays/palette.js";
import { declaredFields, vmPowerIndicator } from "../panels/panel-content.js";
import type { TextLabel } from "../renderer/glyph-layout.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import { shownGauges } from "./activity.js";
import {
  type AppearanceRegistry,
  type ColorByModeRegistration,
  DEFAULT_LABEL_MAX_LENGTH,
  type EquipmentAppearance,
  type FaceCaption,
  type FaceLabel,
  type FaceMarker,
  type MarkerPattern,
  markerOf,
  type ResolvedAppearance,
  type ShapeFeature,
  shapeFeaturesOf,
  shapeVariantOf,
} from "./appearances.js";
import { availabilityZoneTints, faceColourFor, type ResolvedColorBy } from "./color-by.js";
import { type DimSource, dimColour, dimFactorOf, isDimmed } from "./dim.js";
import type { Camera, FaceIndicator } from "./draw-set.js";
import {
  FACE_WIDTH,
  type FaceDesignKey,
  type FaceDesignParts,
  type FaceDesignRect,
  faceDesignKey,
  faceDesignLayout,
  faceSize,
  NAME_ZONE_LINE_GAP,
  NAME_ZONE_SIDE_PAD,
} from "./face-design.js";
import { faceContentOf } from "./face-furniture.js";
import { plexBoldWidthEm } from "./font-metrics.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPES } from "./health-icons.js";
import {
  activityStep,
  POWER_CAP_COLOURS,
  POWER_PRESS_SCALE,
  type RingForm,
  ringColour,
  ringForm,
} from "./power-button.js";
import { drawnGaugeArea, type GaugeLayout, type GaugeRect, layoutGauges } from "./quantity.js";
import { onScreenContrast } from "./shading.js";
import {
  gaugeOutlinePixels,
  healthIconWorldHeight,
  labelOpacityAt,
  ledWorldSize,
  REFERENCE_PROJECTION,
  type ScreenProjection,
  screenPixels,
  worldMetresForPixels,
} from "./text-size.js";
import { fitText, msToNextScrollStep, scrollStep } from "./text-window.js";
import { sealedUnitAccentKey, typeAccentColour, vmAccentKey } from "./type-code.js";

// ---- Dimensions and colours -------------------------------------------------------------------

// The face constants live in `../geometry/face-layout.ts`, which the Component grid shares; they
// are re-exported here so that every existing import is unchanged.
export {
  faceLabelHeight,
  INDICATOR_HEIGHT_SHARE,
  INDICATOR_MAX_SIZE,
  INDICATOR_OFFSET,
  LABEL_CENTRE_SHARE,
  LABEL_FULL_SIZE_LENGTH,
  LABEL_MAX_HEIGHT,
  PLATE_OFFSET,
  PLATE_SIDE_INSET,
  PLATE_VERTICAL_GAP,
  TEXT_HEIGHT_SHARE,
  TEXT_OFFSET,
  UNKNOWN_POWER_TEXT,
} from "../geometry/face-layout.js";

/** What a cut field value shows on the side that it drops: three ASCII dots, which the atlas holds. */
export const LABEL_ELLIPSIS = "...";

// The face style of the plain unit and the plate colours live in `face-furniture.ts`, which
// resolves the face content of each Equipment_Kind; re-exported so every import is unchanged.
export { PLAIN_FACE_STYLE, PLATE_COLOURS } from "./face-furniture.js";
/** The colour of the face text and of the Power_Indicator. */
export const FACE_TEXT_COLOUR: string = TEXT_COLOURS.primary;
/**
 * The colour of the instanced Kind_Tag plate of a face whose appearance states no Pattern_Zone tone
 * (`FaceContent.patternTone`), such as a VM_Server without its appearance: the unit face tone, in
 * which the Face_Design painter paints such a plate. A face with a tone draws its plate in it, on
 * the front over the painted plate and on the rear (hall-polish Requirement 32, criterion 7).
 */
export const KIND_TAG_PLATE_COLOUR: string = HALL_COLOURS.unitFace;
/** The colour of every Resource_Category_Icon quad; the icon material holds the icon's colour. */
export const CATEGORY_ICON_QUAD_COLOUR = "#ffffff";
/**
 * The dark bezel window around each Status_LED: the face around the LED, whatever colour the plate
 * takes in a Color_By_Mode, so the LED keeps its contrast (hall-polish Requirement 7, criterion 3).
 */
export const STATUS_LED_BEZEL_COLOUR: string = HALL_COLOURS.statusLedBezel;
/**
 * The rim of the bezel window on each side of the Status_LED, in metres: less than half of
 * `INDICATOR_GAP` (6 mm), so the window stays clear of the Health_State icon beside it, and within
 * `EDGE_MARGIN` (12 mm), so it stays on the face and inside the reserved furniture interval.
 */
export const STATUS_LED_BEZEL_RIM = 0.002;
/** The largest rim as a share of the LED side, so the window of a very short face stays small. */
export const STATUS_LED_BEZEL_RIM_SHARE = 0.15;
/** How far the bezel window stands off the face: between the plate and the Status_LED. */
export const BEZEL_OFFSET = (PLATE_OFFSET + INDICATOR_OFFSET) / 2;
/**
 * The dark plate behind each face label while the plate takes a Color_By face colour
 * (`EquipmentInstanceInput.faceColour`; hall-polish task 10.7, user decision): the lighter
 * `stepPalette` colours leave white text below 4.5, the plate keeps it at 18 (Property 18). A
 * face in its unit shade has no backing, and its label keeps at least 4.5 against the plate.
 */
export const LABEL_BACKING_COLOUR: string = LABEL_BACKING;
/** The backing's margin beyond the label's IBM Plex Sans Bold width on each side, in em. */
export const LABEL_BACKING_PAD_EM = 0.3;
/** The backing's margin beyond the label's em box above and below, in em. */
export const LABEL_BACKING_PAD_V_EM = 0.15;
/** How far the backing stands off the face: in front of the plate, behind the text. */
export const LABEL_BACKING_OFFSET = BEZEL_OFFSET;

/** The width of each bar of a Quantity_Gauge outline, in metres, before the size laws. */
export const GAUGE_OUTLINE_WIDTH = 0.001;
/** The colour of a gauge outline, its filled length, and its lit pips: the face text colour. */
export const GAUGE_COLOUR: string = TEXT_COLOURS.primary;
/** The colour of an unlit pip: the dark of the Status_LED bezel window. */
export const GAUGE_PIP_OFF_COLOUR: string = HALL_COLOURS.statusLedBezel;
/** How far the gauge parts stand off the face: with the label backing, in front of the plate. */
export const GAUGE_OFFSET = BEZEL_OFFSET;
/** The text of a gauge without a value (Requirement 4, criterion 3). */
export const GAUGE_NO_VALUE_TEXT = "?";
/** The em height of the question mark as a share of the gauge row height. */
export const GAUGE_NO_VALUE_HEIGHT_SHARE = 0.9;
/**
 * How far, in metres, the camera may move before the layer writes the size laws again; the
 * minimum sizes are computed this much farther away, so they hold until the next write.
 */
export const SIZE_LAW_SLACK = 0.05;

// ---- Icons and symbols ------------------------------------------------------------------------

// The Health_State icon beside each Status_LED takes its shape and index from the shared table of
// `health-icons.ts` (Requirement 3, criterion 4).

/** The Power_Indicator shapes, in the order of their indices. */
export type PowerSymbolShape = "play" | "square" | "pause" | "ring";
export const POWER_SYMBOL_SHAPES: readonly PowerSymbolShape[] = ["play", "square", "pause", "ring"];
/**
 * The shape index of each Power_State that is drawn as a shape: the symbols of `POWER_INDICATORS`
 * (▶ Running, ■ Stopped, ❚❚ Suspended, ⟳ Pending). Unknown is drawn as the text "?", which the
 * glyph atlas holds while it lacks the other symbols.
 */
export const POWER_SYMBOL: Readonly<Record<Exclude<PowerState, "Unknown">, number>> = {
  Running: 0,
  Stopped: 1,
  Suspended: 2,
  Pending: 3,
};

/** The length of one Critical blink, in milliseconds: one blink per second (Requirement 3, criterion 5). */
export const CRITICAL_BLINK_PERIOD_MS = 1000;

/**
 * Whether a blinking Critical Status_LED or Rack_Beacon is lit at the clock time: lit in the first
 * half of each second, and always lit while reduced motion is requested, when the static icon
 * beside it carries the Health_State (Requirement 3, criterion 5; Requirement 9, criterion 5).
 */
export function criticalLedLit(timeMs: number, reducedMotion: boolean): boolean {
  if (reducedMotion) return true;
  const phase =
    ((timeMs % CRITICAL_BLINK_PERIOD_MS) + CRITICAL_BLINK_PERIOD_MS) % CRITICAL_BLINK_PERIOD_MS;
  return phase < CRITICAL_BLINK_PERIOD_MS / 2;
}

// ---- Types ------------------------------------------------------------------------------------

/** One instance of a unit shape centred on the origin of its local x-y plane, facing +z. */
export interface QuadInstance {
  /** Shape-local to world, column-major, as `InstancedMesh.instanceMatrix` holds it. */
  matrix: Mat4;
  /** An opaque `#rrggbb` sRGB colour. */
  color: string;
  /**
   * The dim factor that the layer writes to the per-instance dim attribute; absent: 1, undimmed.
   * Hall-polish task 20.6 sets it for the Dimmed_Items of a Filter.
   */
  dim?: number;
}

/**
 * The shape features that the face shader of a plate draws (hall-polish task 14.1), with the
 * fields of the represented entity from which the style's three.js part picks its material
 * variant (`ThreeAppearancePart.faceVariant`).
 */
export interface PlateShape {
  /** The features on this face, one list object per appearance or variant and face. */
  features: readonly ShapeFeature[];
  fields: Readonly<Record<string, FieldValue>> | undefined;
}

export interface PlateInstance extends QuadInstance {
  /** The face style that picks the plate's mesh: an appearance's, or `PLAIN_FACE_STYLE`. */
  style: string;
  /** The shape features of the face; absent for a face without any. */
  shape?: PlateShape;
  /**
   * The colour layer of the shared Face_Design texture that the face shader samples (hall-polish
   * design choice 36): the layer of the front's Face_Design (`EquipmentInstanceInput.faceLayerOf`),
   * or 0, the plain unit face, for a rear face, the plain unit, and a design without a layer.
   */
  faceLayer: number;
  /** The Face_Design key of a front face with an appearance; absent otherwise. */
  faceDesign?: FaceDesignKey;
  /**
   * The Type_Accent, which the face shader draws from its coverage of each pixel with no smallest
   * size in pixels, in its palette colour whatever the plate's colour, and dimmed with the plate
   * (hall-polish Requirement 35, criteria 6, 12, 13); absent for none.
   */
  accent?: TypeAccentMark;
  /**
   * The Text_Windows on the plate that hold a drawn text, face-local metres from the plate centre,
   * at most `PLATE_TEXT_WINDOWS`; the face shader draws them in `backlight` while it is set
   * (hall-polish Requirement 31, criterion 11). Absent for none.
   */
  windows?: readonly FaceLocalRect[];
  /**
   * The backlight colour of the lit Text_Windows (`textWindowBacklight`), set per frame on the
   * plates of the lit Equipment items only (`equipmentFrameBatches`); absent: unlit.
   */
  backlight?: string;
}

/** The most Text_Windows on one plate: the name, the lower-line label, and a variant's caption. */
export const PLATE_TEXT_WINDOWS = 3;

/**
 * A text cut in its Text_Window, which scrolls while its Equipment item is lit (hall-polish
 * Requirement 31, criteria 6, 7): the cut label as built, which the scrolled label replaces, and
 * what `scrollStep` and the placement of its slice need.
 */
export interface ScrollingText {
  label: TextLabel;
  face: PlaneRect;
  /** The Text_Window, face-local metres. */
  window: FaceLocalRect;
  /** The whole text. */
  text: string;
  em: number;
}

/** The Type_Accent of one face: its palette colour and its face-local rectangle, in metres. */
export interface TypeAccentMark {
  /** An opaque `#rrggbb` sRGB colour of the Type_Accent palette. */
  color: string;
  /** Face-local metres from the face centre, which is the plate's centre. */
  rect: FaceLocalRect;
}

/** The Resource_Category_Icon of a Sealed_Unit front, drawn by the mesh of its `key`. */
export interface CategoryIconInstance {
  /** `categoryIconKey(style, variant)`: the face style and the resolved shape variant. */
  key: string;
  quad: QuadInstance;
}

/** The key of the Resource_Category_Icon mesh of a face style and a shape variant ("" for none). */
export function categoryIconKey(style: string, variant: string): string {
  return `${style}\u0000${variant}`;
}

/** The face style and the variant of a `categoryIconKey`. */
export function parseCategoryIconKey(key: string): { style: string; variant: string } {
  const at = key.indexOf("\u0000");
  return at < 0
    ? { style: key, variant: "" }
    : { style: key.slice(0, at), variant: key.slice(at + 1) };
}

export interface LedInstance extends QuadInstance {
  health: HealthState;
  /** Whether the Status_LED blinks: it shows Critical. */
  blinks: boolean;
}

export interface IconInstance extends QuadInstance {
  health: HealthState;
  /** The index into `HEALTH_ICON_SHAPES` (`health-icons.ts`). */
  icon: number;
}

/**
 * The face marker of one face: the Kind_Tag plate, at the left end of the Pattern_Zone on the front
 * and right of the Status_LED and its icon on the rear, with the Kind_Tag letters in their
 * Text_Window (hall-polish design choice 46). The 80 mm band is gone.
 */
export interface MarkerInstance {
  pattern: MarkerPattern;
  /** The Kind_Tag plate. */
  plate: QuadInstance;
  /** The Kind_Tag letters, or undefined where they give way (Requirement 30, criterion 4). */
  text: TextLabel | undefined;
  /** The Kind_Tag letters where they are cut, which scroll while the item is lit; absent: not cut. */
  scrolling?: ScrollingText;
}

export interface PowerIndicatorInstance {
  power: PowerState;
  /** The index into `POWER_SYMBOL_SHAPES`, or undefined for Unknown, which `label` draws. */
  symbol: number | undefined;
  /** The symbol, in `FACE_TEXT_COLOUR`, on the cap. */
  quad: QuadInstance;
  label: TextLabel | undefined;
  /**
   * The Power_Button's cap (hall-polish Requirement 36, criterion 1): the bounding square of the
   * round cap, in `POWER_CAP_COLOURS.cap`, at the size of Requirement 30 at every distance.
   */
  cap: QuadInstance;
  /**
   * The bounding square of the round ring around the cap, in the colour of its still Ring_Form
   * (`ringColour`; `RING_COLOURS.mid` for Pending, whose pulse the layer steps), at the size of
   * Requirement 30 at every distance (Requirement 37, criteria 3, 4).
   */
  ring: QuadInstance;
  /** The Ring_Form of the displayed Power_State and the Activity_Step (Requirement 37, criterion 3). */
  ringForm: RingForm;
}

/** What one face of an Equipment item draws. */
export interface FaceInstances {
  face: PanelFace;
  plate: PlateInstance;
  /** The dark bezel window around the Status_LED, between the plate and the LED (Req 7.3). */
  bezel: QuadInstance;
  led: LedInstance;
  icon: IconInstance;
  /** The face marker, such as the VM_Marker; undefined for none. */
  marker: MarkerInstance | undefined;
  /** The Power_Indicator: on the front of a VM_Server only. */
  power: PowerIndicatorInstance | undefined;
  /**
   * The face texts: on the front the name, the face label (the plain unit's Equipment_Kind name or
   * the appearance's label), and a variant's caption, each in its Text_Window in the Mono font
   * (`TextLabel.font`); on the rear the face label.
   */
  labels: readonly TextLabel[];
  /** The texts of `labels` that are cut in their Text_Windows (Req 31.6); absent for none. */
  scrolling?: readonly ScrollingText[];
  /**
   * The dark plate behind the face label, between the plate and the text: present only while the
   * plate takes a Color_By face colour and the face draws a label (task 10.7).
   */
  labelBacking?: QuadInstance;
  /** The Quantity_Gauges on this face, in drawing order; absent for none (task 14.2). */
  gauges?: readonly GaugeInstance[];
  /** The Resource_Category_Icon of a Sealed_Unit front (Requirement 33, criterion 3); absent for none. */
  categoryIcon?: CategoryIconInstance;
}

/** One Quantity_Gauge as one face draws it. */
export interface GaugeInstance {
  /** The field that the gauge reads. */
  field: string;
  /**
   * Whether the active quantity Color_By_Mode colours the Equipment item by this gauge's field,
   * so that the outline is at least 2 pixels wide (Requirement 4, criterion 9).
   */
  colorBy: boolean;
  /** The face the gauge lies on, for laying out its outline again under the size laws. */
  face: PlaneRect;
  /** The gauge as `layoutGauges` lays it out, in metres from the face centre. */
  layout: GaugeLayout;
  /** The outline bars, then the pips or the filled length, at `GAUGE_OUTLINE_WIDTH`. */
  quads: readonly QuadInstance[];
  /** The question mark of a gauge without a value; undefined otherwise. */
  questionMark: TextLabel | undefined;
}

export interface EquipmentInstance {
  entityKey: EntityKey;
  equipmentKind: KindName;
  health: HealthState;
  /** Whether the Equipment item is a VM_Server, whose VM_Marker follows `FaceIndicator.vmMarker`. */
  vmServer: boolean;
  appearance: ResolvedAppearance<"equipment">;
  front: FaceInstances;
  rear: FaceInstances;
}

/** What the instance data is built from. */
export interface EquipmentInstanceInput {
  state: DisplayedState;
  geometry: HallGeometry;
  registry: AppearanceRegistry;
  /** The public Extension_Declarations of the Data_Hall list, which name each appearance identifier. */
  declarations: readonly ExtensionDeclarationPublic[];
  /**
   * The Color_By face colour of each Equipment item (`faceColourFor`) while a Color_By_Mode other
   * than None is active, or undefined. Where it gives a colour, the plate takes it in place of its
   * unit shade and each face label gets the dark backing (`LABEL_BACKING_COLOUR`); absent, every
   * plate keeps its unit shade. Task 14.2 sets it from the active mode (`colorByFaces`).
   */
  faceColour?: (entityKey: EntityKey) => string | undefined;
  /**
   * The active quantity Color_By_Mode, whose gauges of its field on the appearances it lists get
   * the outline of at least 2 pixels (Requirement 4, criterion 9); absent for any other mode.
   */
  colorByQuantity?: Pick<ColorByModeRegistration, "field" | "appearances">;
  /** Whether the Activity_Values are stale, so the activity gauges show no value (Req 26.18). */
  activityStale?: boolean;
  /**
   * The measure of the atlas that draws the texts of the Text_Windows, the Mono atlas in the
   * Hall_Renderer (hall-polish design choice 36); absent: the measure of the geometry's face
   * furniture table, else `MONO_BOUND_TEXT_MEASURE`.
   */
  textMeasure?: TextMeasure;
  /**
   * The colour layer of each Face_Design key in the shared Face_Design texture
   * (`FacePaint.layersOf`, `renderer/face-paint.ts`); absent: every face draws layer 0, the plain
   * unit face.
   */
  faceLayerOf?: (key: FaceDesignKey) => number;
}

/**
 * The parts of `EquipmentInstanceInput` that the resolved Color_By_Mode sets: none for None; for
 * Availability_Zone and a quantity mode the face colour of `faceColourFor` of each Equipment item
 * where it is not the neutral face, so the neutral items keep their alternating unit shades; and
 * for a quantity mode the mode's field and appearances.
 */
export function colorByFaces(
  resolved: ResolvedColorBy,
  hall: Pick<EquipmentInstanceInput, "state" | "geometry" | "registry" | "declarations">,
): Pick<EquipmentInstanceInput, "faceColour" | "colorByQuantity"> {
  if (resolved.kind === "none") return {};
  const { state, geometry, registry, declarations } = hall;
  const tints =
    resolved.kind === "availability-zone"
      ? availabilityZoneTints(geometry.rows.values())
      : new Map<string, string>();
  const faceColour = (entityKey: EntityKey): string | undefined => {
    const placed = geometry.equipment.get(entityKey);
    if (placed === undefined) return undefined;
    const rack = geometry.racks.get(placed.rack);
    const zone =
      rack === undefined ? null : (geometry.rows.get(rack.row)?.availabilityZone ?? null);
    const { appearance } = faceContentOf(placed.equipmentKind, declarations, registry);
    const fields = state.entities.get(entityKey)?.fields;
    // The empty neutral tells the neutral face apart from every palette colour.
    const colour = faceColourFor(
      resolved,
      {
        ...(appearance.source === "appearance" ? { appearance: appearance.appearance } : {}),
        ...(fields === undefined ? {} : { fields }),
        availabilityZone: zone,
        neutral: "",
      },
      tints,
    );
    return colour === "" ? undefined : colour;
  };
  if (resolved.kind === "quantity") {
    const { field, appearances } = resolved.mode;
    return { faceColour, colorByQuantity: { field, appearances } };
  }
  return { faceColour };
}

// ---- Builders ---------------------------------------------------------------------------------

/** The transform of a `width` × `height` shape centred at (u, v) on the face, `offset` off it. */
function faceQuad(
  face: PlaneRect,
  u: number,
  v: number,
  width: number,
  height: number,
  offset: number,
): Mat4 {
  const centre = add3(
    add3(face.center, scale3(face.right, u)),
    add3(scale3(face.up, v), scale3(face.normal, offset)),
  );
  return mat4FromBasis(scale3(face.right, width), scale3(face.up, height), face.normal, centre);
}

function faceText(
  face: PlaneRect,
  u: number,
  text: string,
  height: number,
  align: TextLabel["align"],
  v = 0,
): TextLabel {
  return {
    text,
    frame: {
      center: add3(
        add3(face.center, scale3(face.right, u)),
        add3(scale3(face.up, v), scale3(face.normal, TEXT_OFFSET)),
      ),
      right: face.right,
      up: face.up,
      normal: face.normal,
    },
    height,
    color: FACE_TEXT_COLOUR,
    align: align ?? "center",
  };
}

/** The text of a field value for a face label; empty where the value is absent or empty. */
function labelValueText(value: FieldValue | undefined): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.map(String).join(", ") : String(value);
}

/** Cuts `text` to `maxLength` code points, with `LABEL_ELLIPSIS` on the side that `keep` drops. */
function cutLabel(text: string, maxLength: number, keep: "start" | "end"): string {
  const points = Array.from(text);
  if (points.length <= maxLength) return text;
  const kept = Math.max(0, maxLength - LABEL_ELLIPSIS.length);
  return keep === "end"
    ? LABEL_ELLIPSIS + points.slice(points.length - kept).join("")
    : points.slice(0, kept).join("") + LABEL_ELLIPSIS;
}

/**
 * The text that a face label draws for an item with the given field values: the label's static
 * `text`, or, for a label with a `field`, the field's value (a list joined with ", ") cut to the
 * label's `maxLength` code points, and `text` where the value is absent or empty
 * (generic-resources design choice 12).
 */
export function faceLabelText(label: FaceLabel, fields: FieldValues | undefined): string {
  if (label.field === undefined) return label.text;
  const value =
    fields !== undefined && Object.hasOwn(fields, label.field) ? fields[label.field] : undefined;
  const text = labelValueText(value);
  if (text === "") return label.text;
  return cutLabel(text, label.maxLength ?? DEFAULT_LABEL_MAX_LENGTH, label.keep ?? "start");
}

/** A face label resolved for one item: the text it draws and the faces it is drawn on. */
export interface ItemLabel {
  text: string;
  faces: readonly PanelFace[];
}

/** What `faceInstances` draws on one face. */
export interface FaceContent {
  health: HealthState;
  style: string;
  plateColour: string;
  /** Whether `plateColour` is a Color_By face colour, which puts the backing behind the label. */
  colorByFace: boolean;
  marker: FaceMarker | undefined;
  label: ItemLabel | undefined;
  /** The Power_State shown on this face, or undefined for no Power_Indicator. */
  power: PowerState | undefined;
  /**
   * The Ring_Form of the Power_Button on this face (hall-polish Requirement 37, criterion 3);
   * absent: the Ring_Form of `power` at Activity_Step 1.
   */
  ringForm?: RingForm | undefined;
  /** The shape features of the Equipment item on every face (`shapeFeaturesOf`); absent: none. */
  features?: readonly ShapeFeature[] | undefined;
  /** The fields of the represented entity, from which the face shader picks its variant. */
  fields?: Readonly<Record<string, FieldValue>> | undefined;
  /** The Quantity_Gauges of the appearance and what they read; absent for none. */
  gauges?: GaugeSource | undefined;
  /**
   * The name of the represented entity, on the upper line of the front Name_Zone (hall-polish
   * Requirement 29, criterion 4); absent or empty: the front face label takes that line.
   */
  name?: string | undefined;
  /** The Face_Design key of the front face; absent for the plain unit. */
  faceDesign?: FaceDesignKey | undefined;
  /** The colour layer of the front's Face_Design (`EquipmentInstanceInput.faceLayerOf`); absent: 0. */
  faceLayer?: number | undefined;
  /**
   * Whether the kind's faces keep the place of a Type_Accent (`KindFaceContent.typeAccent`), as the
   * face furniture table reserves it, whether or not this unit draws one.
   */
  typeAccentSlot?: boolean | undefined;
  /** The Type_Accent colour of this unit, or undefined where it has none (Requirement 35, crit. 6). */
  typeAccent?: string | undefined;
  /**
   * Whether the lower line of the front Name_Zone holds the Resource_Category_Icon and, right of
   * it, the face label (Requirement 33, criterion 3).
   */
  categoryLine?: boolean | undefined;
  /** The static caption of the front's Face_Design variant, such as SUBNET (Req 34.2, 34.3). */
  caption?: FaceCaption | undefined;
  /** The Pattern_Zone tone of the appearance, the colour of its Kind_Tag plates (Req 32.7). */
  patternTone?: string | undefined;
  /** The resolved shape variant's name, or "" for none: the key of the Resource_Category_Icon. */
  variant?: string | undefined;
}

/** What the Quantity_Gauges of one Equipment item are laid out from. */
export interface GaugeSource {
  appearance: Pick<EquipmentAppearance, "gauges" | "gaugeArea">;
  fields: FieldValues | undefined;
  activityStale: boolean;
  /** The field of the active quantity Color_By_Mode where it applies to the item; else undefined. */
  colorByField: string | undefined;
}

/** The quad of a face-local rectangle in metres, or undefined for an empty one. */
function gaugeRectQuad(face: PlaneRect, r: GaugeRect, color: string): QuadInstance | undefined {
  const width = r.u1 - r.u0;
  const height = r.v1 - r.v0;
  if (!(width > 0) || !(height > 0)) return undefined;
  const matrix = faceQuad(face, (r.u0 + r.u1) / 2, (r.v0 + r.v1) / 2, width, height, GAUGE_OFFSET);
  return { matrix, color };
}

/**
 * The quads of one laid-out gauge with outline bars `width` metres wide: the top, bottom, left,
 * and right bars, then, inside them, each pip (lit in `GAUGE_COLOUR`, unlit in
 * `GAUGE_PIP_OFF_COLOUR`) or the filled length. No two quads overlap. The bar width is held to
 * half the outline, where the outline is then filled.
 */
export function gaugeQuads(face: PlaneRect, layout: GaugeLayout, width: number): QuadInstance[] {
  const o = layout.outline;
  const t = Math.max(0, Math.min(width, (o.u1 - o.u0) / 2, (o.v1 - o.v0) / 2));
  const inner: GaugeRect = { u0: o.u0 + t, u1: o.u1 - t, v0: o.v0 + t, v1: o.v1 - t };
  const parts: [GaugeRect, string][] = [
    [{ u0: o.u0, u1: o.u1, v0: o.v1 - t, v1: o.v1 }, GAUGE_COLOUR],
    [{ u0: o.u0, u1: o.u1, v0: o.v0, v1: o.v0 + t }, GAUGE_COLOUR],
    [{ u0: o.u0, u1: inner.u0, v0: inner.v0, v1: inner.v1 }, GAUGE_COLOUR],
    [{ u0: inner.u1, u1: o.u1, v0: inner.v0, v1: inner.v1 }, GAUGE_COLOUR],
  ];
  const clip = (r: GaugeRect): GaugeRect => ({
    u0: Math.max(r.u0, inner.u0),
    u1: Math.min(r.u1, inner.u1),
    v0: Math.max(r.v0, inner.v0),
    v1: Math.min(r.v1, inner.v1),
  });
  if (layout.cells.length > 0) {
    for (const cell of layout.cells) {
      const lit = layout.fills.includes(cell);
      parts.push([clip(cell), lit ? GAUGE_COLOUR : GAUGE_PIP_OFF_COLOUR]);
    }
  } else {
    for (const fill of layout.fills) parts.push([clip(fill), GAUGE_COLOUR]);
  }
  const quads: QuadInstance[] = [];
  for (const [r, colour] of parts) {
    const quad = gaugeRectQuad(face, r, colour);
    if (quad !== undefined) quads.push(quad);
  }
  return quads;
}

/**
 * The Quantity_Gauges that `face` of `rect` draws from `source`, in drawing order: on the front
 * side by side in `frontLine`, the lower line of the Name_Zone (hall-polish Requirement 29,
 * criterion 5), with `gap` between neighbours; on the rear in rows in the appearance's gauge area.
 */
function gaugeInstances(
  face: PanelFace,
  rect: PlaneRect,
  source: GaugeSource | undefined,
  frontLine?: { area: GaugeRect; gap: number },
): GaugeInstance[] {
  const area = source === undefined ? undefined : drawnGaugeArea(source.appearance, face);
  if (source === undefined || area === undefined) return [];
  const layouts =
    face === "front"
      ? frontLine === undefined
        ? []
        : layoutGauges(source.appearance, source.fields, frontLine.area, source.activityStale, {
            kind: "side-by-side",
            gap: frontLine.gap,
          })
      : layoutGauges(
          source.appearance,
          source.fields,
          // The gauge area is given in shares of the face from its centre (`FaceRect`).
          {
            u0: area.rect.u0 * rect.width,
            u1: area.rect.u1 * rect.width,
            v0: area.rect.v0 * rect.height,
            v1: area.rect.v1 * rect.height,
          },
          source.activityStale,
        );
  return layouts.map((layout) => {
    const o = layout.outline;
    const questionMark = layout.questionMark
      ? {
          ...faceText(
            rect,
            (o.u0 + o.u1) / 2,
            GAUGE_NO_VALUE_TEXT,
            (o.v1 - o.v0) * GAUGE_NO_VALUE_HEIGHT_SHARE,
            "center",
          ),
          frame: {
            center: add3(
              add3(rect.center, scale3(rect.right, (o.u0 + o.u1) / 2)),
              add3(scale3(rect.up, (o.v0 + o.v1) / 2), scale3(rect.normal, TEXT_OFFSET)),
            ),
            right: rect.right,
            up: rect.up,
            normal: rect.normal,
          },
        }
      : undefined;
    return {
      field: layout.gauge.field,
      colorBy: layout.gauge.field === source.colorByField,
      face: rect,
      layout,
      quads: gaugeQuads(rect, layout, GAUGE_OUTLINE_WIDTH),
      questionMark,
    };
  });
}

const featuresByFace = new WeakMap<
  readonly ShapeFeature[],
  Partial<Record<PanelFace, readonly ShapeFeature[]>>
>();

/** The features of `features` on `face`, as one list object per list and face. */
export function featuresOnFace(
  features: readonly ShapeFeature[],
  face: PanelFace,
): readonly ShapeFeature[] {
  let byFace = featuresByFace.get(features);
  if (byFace === undefined) {
    byFace = {};
    featuresByFace.set(features, byFace);
  }
  let onFace = byFace[face];
  if (onFace === undefined) {
    onFace = features.filter((feature) => feature.faces.includes(face));
    byFace[face] = onFace;
  }
  return onFace;
}

/**
 * The size of the dark backing behind a face label of `text` at em height `em`: the label's IBM
 * Plex Sans Bold width and its em box, each with its margin, within the plate.
 */
export function labelBackingSize(
  text: string,
  em: number,
  plateWidth: number,
  plateHeight: number,
): { width: number; height: number } {
  return {
    width: Math.min(plateWidth, (plexBoldWidthEm(text) + 2 * LABEL_BACKING_PAD_EM) * em),
    height: Math.min(plateHeight, (1 + 2 * LABEL_BACKING_PAD_V_EM) * em),
  };
}

/** The bezel window, the Status_LED, and its Health_State icon of a face, centred in v. */
function ledParts(
  rect: PlaneRect,
  ledU: number,
  iconU: number,
  width: number,
  height: number,
  health: HealthState,
): Pick<FaceInstances, "bezel" | "led" | "icon"> {
  const healthColour = HEALTH_COLOURS[health];
  const bezelRim = Math.min(
    STATUS_LED_BEZEL_RIM,
    Math.min(width, height) * STATUS_LED_BEZEL_RIM_SHARE,
  );
  return {
    bezel: {
      matrix: faceQuad(rect, ledU, 0, width + 2 * bezelRim, height + 2 * bezelRim, BEZEL_OFFSET),
      color: STATUS_LED_BEZEL_COLOUR,
    },
    led: {
      matrix: faceQuad(rect, ledU, 0, width, height, INDICATOR_OFFSET),
      color: healthColour,
      health,
      blinks: health === "Critical",
    },
    icon: {
      matrix: faceQuad(rect, iconU, 0, width, height, INDICATOR_OFFSET),
      color: healthColour,
      health,
      icon: HEALTH_ICON[health],
    },
  };
}

/** A text placed in its Text_Window, with the face-local rectangle of its ink and em box. */
interface PlacedText {
  label: TextLabel;
  box: FaceLocalRect;
  /** The Text_Window. */
  window: FaceLocalRect;
  /** Present where the text is cut, so that it scrolls while the item is lit. */
  scrolling?: ScrollingText;
}

/** `shown`, a fitted text or a scroll slice, with its ink at the window's left edge. */
function placeInWindow(
  face: PlaneRect,
  window: FaceLocalRect,
  shown: string,
  em: number,
  measure: TextMeasure,
): { label: TextLabel; box: FaceLocalRect } {
  const { left, right } = measure.extent(shown, em, "start");
  const v = (window.v0 + window.v1) / 2;
  return {
    label: { ...faceText(face, window.u0 - left, shown, em, "start", v), font: "mono" },
    box: { u0: window.u0, u1: window.u0 + (right - left), v0: v - em / 2, v1: v + em / 2 },
  };
}

/**
 * `text` in the Text_Window `window` (face-local metres) at em height `em`, in the Mono font: cut
 * by `fitText` with `measure`, its ink starting at the window's left edge and its em box centred
 * in the window's height, so that the drawn text lies in the window (hall-polish Requirement 31,
 * criteria 2 to 5). Undefined for an empty text or one of which not even the ellipsis fits.
 */
function windowText(
  face: PlaneRect,
  window: FaceLocalRect,
  text: string,
  em: number,
  measure: TextMeasure,
): PlacedText | undefined {
  if (text === "" || !(em > 0)) return undefined;
  const fitted = fitText(text, window.u1 - window.u0, em, measure);
  if (fitted === "") return undefined;
  const placed = placeInWindow(face, window, fitted, em, measure);
  return {
    ...placed,
    window,
    ...(fitted === text ? {} : { scrolling: { label: placed.label, face, window, text, em } }),
  };
}

/**
 * The label of a cut text `elapsedMs` into the scroll of its lit Equipment item: the slice of
 * `scrollStep` in whole code points, without an ellipsis, at the window's left edge (hall-polish
 * Requirement 31, criteria 6, 7). Undefined where no code point fits.
 */
export function scrolledLabel(
  scrolling: ScrollingText,
  elapsedMs: number,
  measure: TextMeasure,
): TextLabel | undefined {
  const { face, window, text, em } = scrolling;
  const shown = scrollStep(text, window.u1 - window.u0, em, elapsedMs, measure);
  if (shown === "") return undefined;
  return placeInWindow(face, window, shown, em, measure).label;
}

/** The cut texts of one face, the Kind_Tag letters among them. */
function scrollingTextsOf(face: FaceInstances): ScrollingText[] {
  const list = [...(face.scrolling ?? [])];
  if (face.marker?.scrolling !== undefined) list.push(face.marker.scrolling);
  return list;
}

/**
 * The time from `elapsedMs` into the scroll of a lit Equipment item to the next step of any of its
 * cut texts, so that the frame loop draws a frame only at a step (Requirement 46, criterion 6);
 * undefined where no text of the item scrolls.
 */
export function msToNextItemScrollStep(
  instance: EquipmentInstance,
  elapsedMs: number,
  measure: TextMeasure,
): number | undefined {
  let next: number | undefined;
  for (const face of [instance.front, instance.rear]) {
    for (const s of scrollingTextsOf(face)) {
      const ms = msToNextScrollStep(s.text, s.window.u1 - s.window.u0, s.em, elapsedMs, measure);
      if (ms !== undefined && (next === undefined || ms < next)) next = ms;
    }
  }
  return next;
}

/**
 * The backlight of the lit Text_Windows of a plate in `plateColour` (hall-polish Requirement 31,
 * criterion 12): `TEXT_WINDOW_BACKLIGHT` where it keeps at least 1.3:1 against the unlit plate,
 * else `TEXT_WINDOW_BACKLIGHT_DARK` where that does, else the one of the two with the larger
 * contrast.
 */
export function textWindowBacklight(plateColour: string): string {
  const against = (c: string) =>
    onScreenContrast({ colour: c, face: "pz" }, { colour: plateColour, face: "pz" });
  const light = against(TEXT_WINDOW_BACKLIGHT);
  if (light >= TEXT_WINDOW_BACKLIGHT_CONTRAST) return TEXT_WINDOW_BACKLIGHT;
  const dark = against(TEXT_WINDOW_BACKLIGHT_DARK);
  if (dark >= TEXT_WINDOW_BACKLIGHT_CONTRAST) return TEXT_WINDOW_BACKLIGHT_DARK;
  return dark > light ? TEXT_WINDOW_BACKLIGHT_DARK : TEXT_WINDOW_BACKLIGHT;
}

/** The least On_Screen_Contrast of a backlight against its unlit window (Req 31.12). */
export const TEXT_WINDOW_BACKLIGHT_CONTRAST = 1.3;

/** The colour of the texts in a lit Text_Window (`TEXT_WINDOW_BACKLIGHT`; Req 31.13). */
export const LIT_TEXT_COLOUR: string = HALL_TEXT_COLOURS.faceLabel;

/** The Kind_Tag plate in `plateColour` and its letters in their Text_Window, in the Mono font. */
function kindTagInstance(
  rect: PlaneRect,
  marker: FaceMarker,
  tag: KindTagPlacement,
  plateColour: string,
  measure: TextMeasure,
): MarkerInstance {
  const p = tag.plate;
  const letters =
    tag.letters === undefined
      ? undefined
      : windowText(rect, tag.letters.rect, marker.text, tag.letters.em, measure);
  return {
    ...(letters?.scrolling === undefined ? {} : { scrolling: letters.scrolling }),
    pattern: marker.pattern,
    plate: {
      matrix: faceQuad(
        rect,
        (p.u0 + p.u1) / 2,
        (p.v0 + p.v1) / 2,
        p.u1 - p.u0,
        p.v1 - p.v0,
        INDICATOR_OFFSET,
      ),
      color: plateColour,
    },
    text: letters?.label,
  };
}

/**
 * How far the Power_Button's cap stands off the face: in front of its ring, which stands at the
 * bezel window's standoff, and behind the symbol at `INDICATOR_OFFSET`.
 */
export const POWER_CAP_OFFSET = (BEZEL_OFFSET + INDICATOR_OFFSET) / 2;

/**
 * The colour of the ring quads of the Pending Ring_Form in the batches: the layer's meshes of the
 * Pending rings give the colour by their material, the pulse level or `RING_COLOURS.mid` for the
 * still ring of reduced motion, so a pulse step writes no buffer (Requirement 37, criteria 5, 6).
 */
export const PENDING_RING_QUAD_COLOUR = "#ffffff";

/**
 * The Power_Button of a VM_Server (hall-polish Requirements 36 and 37): the ring of side
 * `ringSide` in its Ring_Form colour, the cap of side `capSide`, and on the cap the Power_Indicator
 * symbol of side `side`, or the text "?" for Unknown, all centred at u.
 */
function powerIndicator(
  rect: PlaneRect,
  power: PowerState,
  form: RingForm,
  u: number,
  side: number,
  capSide: number,
  ringSide: number,
): PowerIndicatorInstance {
  const symbol = power === "Unknown" ? undefined : POWER_SYMBOL[power];
  return {
    power,
    symbol,
    quad: { matrix: faceQuad(rect, u, 0, side, side, INDICATOR_OFFSET), color: FACE_TEXT_COLOUR },
    label: symbol === undefined ? faceText(rect, u, UNKNOWN_POWER_TEXT, side, "center") : undefined,
    cap: {
      matrix: faceQuad(rect, u, 0, capSide, capSide, POWER_CAP_OFFSET),
      color: POWER_CAP_COLOURS.cap,
    },
    ring: {
      matrix: faceQuad(rect, u, 0, ringSide, ringSide, BEZEL_OFFSET),
      color: ringColour(form),
    },
    ringForm: form,
  };
}

/** The plate of a face: the colour layer of its Face_Design and its Type_Accent, if any. */
function plateInstance(
  face: PanelFace,
  rect: PlaneRect,
  content: FaceContent,
  plateHeight: number,
  accent: FaceLocalRect | undefined,
  windows: readonly FaceLocalRect[] = [],
): PlateInstance {
  const plateWidth = rect.width - 2 * PLATE_SIDE_INSET;
  const features = content.features === undefined ? [] : featuresOnFace(content.features, face);
  const front = face === "front";
  const plate: PlateInstance = {
    matrix: faceQuad(rect, 0, 0, plateWidth, plateHeight, PLATE_OFFSET),
    color: content.plateColour,
    style: content.style,
    faceLayer: front ? (content.faceLayer ?? 0) : 0,
  };
  if (front && content.faceDesign !== undefined) plate.faceDesign = content.faceDesign;
  if (features.length > 0) plate.shape = { features, fields: content.fields };
  if (content.typeAccent !== undefined && accent !== undefined) {
    plate.accent = { color: content.typeAccent, rect: accent };
  }
  if (windows.length > 0) plate.windows = windows.slice(0, PLATE_TEXT_WINDOWS);
  return plate;
}

/**
 * The front face (hall-polish Requirements 29 to 32 and 35; design choice 36): the zones of the
 * Face_Design layout (`faceDesignLayout`) at the face's height, scaled in u from the 0.480 m face to
 * the face's width. The Name_Zone holds the name on its upper line and on its lower line the
 * Quantity_Gauges side by side, or on a Sealed_Unit the Resource_Category_Icon and the face label,
 * or, on a face without gauges, the face label; the Pattern_Zone the Kind_Tag at its left end and
 * a variant's caption; the Control_Zone the Status_LED, its icon, and the Power_Indicator; the left
 * rack ear the Type_Accent. Every text lies in its Text_Window (`windowText`).
 */
function frontFaceInstances(
  rect: PlaneRect,
  content: FaceContent,
  measure: TextMeasure,
): FaceInstances {
  const w = rect.width;
  const h = rect.height;
  const k = w / FACE_WIDTH;
  const local = (r: FaceDesignRect): FaceLocalRect => ({
    u0: r.x0 * k,
    u1: r.x1 * k,
    v0: r.y0,
    v1: r.y1,
  });
  const centre = (r: FaceLocalRect) => ({ u: (r.u0 + r.u1) / 2, v: (r.v0 + r.v1) / 2 });
  const marker = content.marker?.faces.includes("front") ? content.marker : undefined;
  const gaugeAppearance = content.gauges?.appearance;
  const gaugeCount =
    gaugeAppearance !== undefined && drawnGaugeArea(gaugeAppearance, "front") !== undefined
      ? (gaugeAppearance.gauges?.length ?? 0)
      : 0;
  const categoryLine = content.categoryLine === true;
  const parts: FaceDesignParts = {
    lowerLine: categoryLine
      ? { kind: "categoryLabel" }
      : gaugeCount > 0
        ? { kind: "gauges", count: gaugeCount }
        : { kind: "none" },
    kindTag: marker !== undefined,
    powerButton: content.power !== undefined,
    typeAccent: content.typeAccentSlot === true || content.typeAccent !== undefined,
    patternDetails: [],
  };
  const design = faceDesignLayout(h, parts);
  const { plateHeight } = furniturePositions(w, h);

  // The Control_Zone: the Status_LED with its icon, and the Power_Indicator on the Power_Button.
  const led = local(design.statusLed);
  const leds = ledParts(
    rect,
    centre(led).u,
    centre(local(design.healthIcon)).u,
    led.u1 - led.u0,
    led.v1 - led.v0,
    content.health,
  );
  let power: PowerIndicatorInstance | undefined;
  if (content.power !== undefined && design.powerButton !== undefined) {
    const button = design.powerButton;
    power = powerIndicator(
      rect,
      content.power,
      content.ringForm ?? ringForm(content.power, 1),
      centre(local(button.cap)).u,
      button.symbolHeight,
      button.cap.x1 - button.cap.x0,
      button.ring.x1 - button.ring.x0,
    );
  }

  // The Kind_Tag at the left end of the Pattern_Zone.
  let kindTag: MarkerInstance | undefined;
  if (marker !== undefined && design.kindTagPlate !== undefined) {
    const letters = design.kindTagLetters;
    kindTag = kindTagInstance(
      rect,
      marker,
      {
        plate: local(design.kindTagPlate),
        letters: letters === undefined ? undefined : { rect: local(letters.rect), em: letters.em },
      },
      content.patternTone ?? KIND_TAG_PLATE_COLOUR,
      measure,
    );
  }

  // The Name_Zone: the name above, the face label below (or above, where there is no name).
  const name = content.name ?? "";
  const label = content.label?.faces.includes("front") === true ? content.label.text : undefined;
  const upper = name !== "" ? name : categoryLine ? undefined : label;
  const lower = categoryLine || name !== "" ? label : undefined;
  const nameZoneTexts: PlacedText[] = [];
  const place = (window: FaceLocalRect, text: string | undefined, em: number) => {
    if (text === undefined) return;
    const placed = windowText(rect, window, text, em, measure);
    if (placed !== undefined) nameZoneTexts.push(placed);
  };
  if (design.name !== undefined) place(local(design.name.rect), upper, design.name.em);
  if (categoryLine && design.providerTypeLabel !== undefined) {
    place(local(design.providerTypeLabel.rect), lower, design.providerTypeLabel.em);
  } else if (!categoryLine && gaugeCount === 0 && lower !== undefined) {
    const zone = design.zones.nameZone;
    const em = faceSize("providerTypeEm", h);
    const y0 = -h / 2 + NAME_ZONE_LINE_GAP;
    place(
      local({
        x0: zone.x0 + NAME_ZONE_SIDE_PAD,
        x1: zone.x1 - NAME_ZONE_SIDE_PAD,
        y0,
        y1: y0 + em,
      }),
      lower,
      em,
    );
  }
  const labels: TextLabel[] = nameZoneTexts.map((t) => t.label);
  // Every text drawn in a Text_Window of the plate, for the backlight and the scroll (Req 31).
  const windowTexts: PlacedText[] = [...nameZoneTexts];
  // While the plate takes a Color_By face colour, one dark backing behind the Name_Zone texts.
  let labelBacking: QuadInstance | undefined;
  if (content.colorByFace && nameZoneTexts.length > 0) {
    const zone = local(design.zones.nameZone);
    const boxes = nameZoneTexts.map(({ box, label: l }) => ({
      u0: box.u0 - LABEL_BACKING_PAD_EM * l.height,
      u1: box.u1 + LABEL_BACKING_PAD_EM * l.height,
      v0: box.v0 - LABEL_BACKING_PAD_V_EM * l.height,
      v1: box.v1 + LABEL_BACKING_PAD_V_EM * l.height,
    }));
    const u0 = Math.max(zone.u0, Math.min(...boxes.map((b) => b.u0)));
    const u1 = Math.min(zone.u1, Math.max(...boxes.map((b) => b.u1)));
    const v0 = Math.max(-plateHeight / 2, Math.min(...boxes.map((b) => b.v0)));
    const v1 = Math.min(plateHeight / 2, Math.max(...boxes.map((b) => b.v1)));
    labelBacking = {
      matrix: faceQuad(rect, (u0 + u1) / 2, (v0 + v1) / 2, u1 - u0, v1 - v0, LABEL_BACKING_OFFSET),
      color: LABEL_BACKING_COLOUR,
    };
  }
  // A variant's static caption beside the Kind_Tag, such as SUBNET (Requirement 34, criteria 2, 3).
  if (content.caption?.faces.includes("front") === true) {
    const c = content.caption.rect;
    const window = { u0: c.u0 * w, u1: c.u1 * w, v0: c.v0 * h, v1: c.v1 * h };
    const em = Math.min(faceSize("kindTagLettersEm", h), window.v1 - window.v0);
    const placed = windowText(rect, window, content.caption.text, em, measure);
    if (placed !== undefined) {
      labels.push(placed.label);
      windowTexts.push(placed);
    }
  }

  // The Quantity_Gauges side by side on the lower line (Requirement 29, criterion 5).
  const first = design.quantityGauges[0];
  const last = design.quantityGauges[design.quantityGauges.length - 1];
  const gauges = gaugeInstances(
    "front",
    rect,
    content.gauges,
    first === undefined || last === undefined
      ? undefined
      : {
          area: { u0: first.x0 * k, u1: last.x1 * k, v0: first.y0, v1: first.y1 },
          gap: NAME_ZONE_SIDE_PAD * k,
        },
  );

  // The Resource_Category_Icon left of the face label of a Sealed_Unit (Requirement 33, crit. 3).
  let categoryIcon: CategoryIconInstance | undefined;
  if (categoryLine && design.categoryIcon !== undefined) {
    const r = local(design.categoryIcon);
    const c = centre(r);
    categoryIcon = {
      key: categoryIconKey(content.style, content.variant ?? ""),
      quad: {
        matrix: faceQuad(rect, c.u, c.v, r.u1 - r.u0, r.v1 - r.v0, INDICATOR_OFFSET),
        color: CATEGORY_ICON_QUAD_COLOUR,
      },
    };
  }

  const accent = design.typeAccent === undefined ? undefined : local(design.typeAccent);
  const windows = windowTexts.map((t) => t.window);
  const scrolling = windowTexts.flatMap((t) => (t.scrolling === undefined ? [] : [t.scrolling]));
  return {
    face: "front",
    plate: plateInstance("front", rect, content, plateHeight, accent, windows),
    ...leds,
    marker: kindTag,
    power,
    labels,
    ...(scrolling.length === 0 ? {} : { scrolling }),
    ...(labelBacking === undefined ? {} : { labelBacking }),
    ...(gauges.length === 0 ? {} : { gauges }),
    ...(categoryIcon === undefined ? {} : { categoryIcon }),
  };
}

/**
 * The rear face (hall-polish Requirement 29, criterion 12): no Pattern_Zone; from the left edge
 * the Type_Accent, the Status_LED with its icon (`rearIndicatorShift` right of the Type_Accent),
 * the Kind_Tag plate, and the face label a little right of the centre.
 */
function rearFaceInstances(
  rect: PlaneRect,
  content: FaceContent,
  measure: TextMeasure,
): FaceInstances {
  const w = rect.width;
  const h = rect.height;
  const size2 = { width: w, height: h };
  const { size, textHeight, ledU, iconU, plateHeight, labelU } = furniturePositions(w, h);
  const marker = content.marker?.faces.includes("rear") ? content.marker : undefined;
  const furniture: FaceFurniture = {
    face: "rear",
    marker: marker?.text,
    power: false,
    label: undefined,
    typeAccent: content.typeAccentSlot === true || content.typeAccent !== undefined,
  };
  const shift = rearIndicatorShift(size2, furniture);
  const leds = ledParts(rect, ledU + shift, iconU + shift, size, size, content.health);

  let kindTag: MarkerInstance | undefined;
  if (marker !== undefined) {
    // The Kind_Tag from the same placement that the Component_Area reserves (`face-layout.ts`).
    const tag = kindTagPlacement(size2, furniture);
    if (tag !== undefined) {
      kindTag = kindTagInstance(
        rect,
        marker,
        tag,
        content.patternTone ?? KIND_TAG_PLATE_COLOUR,
        measure,
      );
    }
  }

  const plateWidth = w - 2 * PLATE_SIDE_INSET;
  const labels: TextLabel[] = [];
  let labelBacking: QuadInstance | undefined;
  if (content.label?.faces.includes("rear")) {
    const em = faceLabelHeight(content.label.text, textHeight(LABEL_MAX_HEIGHT));
    labels.push(faceText(rect, labelU, content.label.text, em, "center"));
    if (content.colorByFace) {
      const backing = labelBackingSize(content.label.text, em, plateWidth, plateHeight);
      labelBacking = {
        matrix: faceQuad(rect, labelU, 0, backing.width, backing.height, LABEL_BACKING_OFFSET),
        color: LABEL_BACKING_COLOUR,
      };
    }
  }

  const gauges = gaugeInstances("rear", rect, content.gauges);
  const accent = typeAccentPlacement(size2, furniture);
  return {
    face: "rear",
    plate: plateInstance("rear", rect, content, plateHeight, accent),
    ...leds,
    marker: kindTag,
    power: undefined,
    labels,
    ...(labelBacking === undefined ? {} : { labelBacking }),
    ...(gauges.length === 0 ? {} : { gauges }),
  };
}

/**
 * What one face of an Equipment item draws, in the face frame of `rect`, with the texts of its
 * Text_Windows fitted by `measure` (absent: `MONO_BOUND_TEXT_MEASURE`).
 */
export function faceInstances(
  face: PanelFace,
  rect: PlaneRect,
  content: FaceContent,
  measure: TextMeasure = MONO_BOUND_TEXT_MEASURE,
): FaceInstances {
  return face === "front"
    ? frontFaceInstances(rect, content, measure)
    : rearFaceInstances(rect, content, measure);
}

/** The Equipment items of each Rack in the order of their first Rack_Slots, and each one's place. */
export interface UnitShadeOrder {
  /** The Equipment items of each Rack, by ascending first Rack_Slot. */
  byRack: ReadonlyMap<RackId, readonly EntityKey[]>;
  /** The 0-based place of each Equipment item in its Rack's list. */
  place: ReadonlyMap<EntityKey, number>;
}

const unitShadeOrders = new WeakMap<HallGeometry, UnitShadeOrder>();

/**
 * The order of the Equipment items within each Rack of `geometry` by first Rack_Slot (hall-polish
 * Requirement 2, criterion 6), computed once per geometry object. Ties, which a valid Layout does
 * not have, fall back to the entity key.
 */
export function unitShadeOrder(geometry: HallGeometry): UnitShadeOrder {
  const cached = unitShadeOrders.get(geometry);
  if (cached !== undefined) return cached;
  const lists = new Map<RackId, EquipmentGeometry[]>();
  for (const item of geometry.equipment.values()) {
    const list = lists.get(item.rack);
    if (list === undefined) lists.set(item.rack, [item]);
    else list.push(item);
  }
  const byRack = new Map<RackId, EntityKey[]>();
  const place = new Map<EntityKey, number>();
  for (const [rack, list] of lists) {
    list.sort(
      (a, b) =>
        a.firstSlot - b.firstSlot ||
        (a.entityKey < b.entityKey ? -1 : a.entityKey > b.entityKey ? 1 : 0),
    );
    byRack.set(
      rack,
      list.map((item) => item.entityKey),
    );
    list.forEach((item, i) => {
      place.set(item.entityKey, i);
    });
  }
  const order: UnitShadeOrder = { byRack, place };
  unitShadeOrders.set(geometry, order);
  return order;
}

/**
 * Which of the two alternating unit shades the Equipment item takes: 0 for the first, third, ...
 * item of its Rack by first Rack_Slot, 1 for the second, fourth, ... (Requirement 2, criterion 6).
 * A Blanking_Panel is no Equipment item and takes no place in the order.
 */
export function unitShadeIndex(geometry: HallGeometry, entityKey: EntityKey): 0 | 1 {
  return (unitShadeOrder(geometry).place.get(entityKey) ?? 0) % 2 === 1 ? 1 : 0;
}

/**
 * The instance data of the entity's Equipment item, or undefined when the Equipment item is not
 * resolved (`isEquipmentResolved`) or has no geometry.
 */
export function equipmentInstance(
  input: EquipmentInstanceInput,
  entityKey: EntityKey,
): EquipmentInstance | undefined {
  const { state, geometry, registry, declarations } = input;
  if (!isEquipmentResolved(state, entityKey)) return undefined;
  const placed = geometry.equipment.get(entityKey);
  if (placed === undefined) return undefined;
  const kindName = placed.equipmentKind;
  const {
    appearance,
    vmServer,
    marker,
    markerVariants,
    faceLabel,
    style,
    plateColour: firstShade,
    plateColourAlternate,
    powerFaces,
    typeAccent: typeAccentSlot,
  } = faceContentOf(kindName, declarations, registry);
  const colorBy = input.faceColour?.(entityKey);
  const plateColour =
    colorBy ?? (unitShadeIndex(geometry, entityKey) === 1 ? plateColourAlternate : firstShade);
  const health = equipmentHealthState(state, entityKey);
  const entity = state.entities.get(entityKey);
  // A field label reads the entity's current value, so a rebuild after a change of the entity
  // draws the new value (generic-resources design choice 12).
  const label: ItemLabel | undefined =
    faceLabel === undefined
      ? undefined
      : { text: faceLabelText(faceLabel, entity?.fields), faces: faceLabel.faces };
  const fromAppearance = appearance.source === "appearance" ? appearance.appearance : undefined;
  // The Face_Design of the appearance and of the shape variant that the entity's fields pick,
  // and its layer of the shared Face_Design texture (hall-polish design choice 36).
  const variant =
    fromAppearance === undefined ? undefined : shapeVariantOf(fromAppearance, entity?.fields);
  const faceDesign =
    fromAppearance === undefined ? undefined : faceDesignKey(fromAppearance.id, variant?.name);
  const base = {
    name: entity?.name,
    faceDesign,
    faceLayer: faceDesign === undefined ? 0 : (input.faceLayerOf?.(faceDesign) ?? 0),
    typeAccentSlot,
    typeAccent: typeAccentSlot ? typeAccentOf(vmServer, marker, entity) : undefined,
    categoryLine: fromAppearance?.categoryLine === true,
    caption: variant?.caption,
    patternTone: fromAppearance?.patternTone,
    variant: variant?.name ?? "",
    health,
    style,
    plateColour,
    colorByFace: colorBy !== undefined,
    // The marker of the first marker variant that the entity's fields pick, else the base marker
    // (network-topology design choice 21). Face markers are not fine detail, so the
    // Reduced_Detail_Mode keeps them.
    marker: markerOf({ marker, markerVariants }, entity?.fields),
    label,
    // The shape features of the appearance or of the variant that the entity's fields pick
    // (hall-polish Requirement 3, criterion 5); the plain unit has none.
    features:
      appearance.source === "appearance"
        ? shapeFeaturesOf(appearance.appearance, entity?.fields)
        : undefined,
    fields: entity?.fields,
    // The Quantity_Gauges of the appearance (hall-polish Requirement 4, criteria 1 to 3).
    // A gauge whose field is declared under a feature that the Capability_Set lacks is left out
    // of the layout (hall-polish Requirement 26, criterion 17; `shownGauges`).
    gauges:
      appearance.source === "appearance" && (appearance.appearance.gauges?.length ?? 0) > 0
        ? {
            appearance:
              entity === undefined
                ? appearance.appearance
                : shownGauges(
                    appearance.appearance,
                    declaredFields(declarations, "entity", entity.kind),
                    state.capabilitySet,
                  ),
            fields: entity?.fields,
            activityStale: input.activityStale === true,
            colorByField: input.colorByQuantity?.appearances.includes(appearance.appearance.id)
              ? input.colorByQuantity.field
              : undefined,
          }
        : undefined,
  };
  const frontPower: PowerState | undefined = powerFaces.includes("front")
    ? entity === undefined
      ? "Unknown"
      : vmPowerIndicator(entity).state
    : undefined;
  // The Ring_Form of the displayed Power_State: the caller's state carries the accepted-Operation
  // overlay (`withPendingOverlay`), and a Running ring takes the Activity_Step of the stepped
  // `cpuUtilization`, step 1 where none is read or the read is stale (Req 36.12, 37.3, 37.7, 37.8).
  const frontRing: RingForm | undefined =
    frontPower === undefined
      ? undefined
      : ringForm(
          frontPower,
          activityStep(entity?.fields.cpuUtilization, input.activityStale === true),
        );
  const measure =
    input.textMeasure ?? geometry.options.faceFurniture?.measure ?? MONO_BOUND_TEXT_MEASURE;
  return {
    entityKey,
    equipmentKind: kindName,
    health,
    vmServer,
    appearance,
    front: faceInstances(
      "front",
      placed.frontFace,
      { ...base, power: frontPower, ringForm: frontRing },
      measure,
    ),
    rear: faceInstances("rear", placed.rearFace, { ...base, power: undefined }, measure),
  };
}

/**
 * The Type_Accent colour of an Equipment item whose kind has one (hall-polish Requirement 35,
 * criteria 6, 7, 14): on a VM_Server the colour of the Name_Stem of the VM's name; on another unit,
 * such as a Sealed_Unit, the colour of the provider type that the Kind_Tag's Type_Code reads
 * (`FaceMarker.typeCode.field`), in lower case. None where the unit reports no such name or type.
 */
function typeAccentOf(
  vmServer: boolean,
  marker: FaceMarker | undefined,
  entity: { readonly name: string; readonly fields?: FieldValues | undefined } | undefined,
): string | undefined {
  if (entity === undefined) return undefined;
  if (vmServer) return entity.name === "" ? undefined : typeAccentColour(vmAccentKey(entity.name));
  const field = marker?.typeCode?.field;
  const fields = entity.fields;
  if (field === undefined || fields === undefined || !Object.hasOwn(fields, field)) {
    return undefined;
  }
  const value = fields[field];
  return typeof value === "string" && value !== ""
    ? typeAccentColour(sealedUnitAccentKey(value))
    : undefined;
}

/** The instance data of every resolved Equipment item of the geometry, in Layout order. */
export function buildEquipmentInstances(
  input: EquipmentInstanceInput,
): Map<EntityKey, EquipmentInstance> {
  const out = new Map<EntityKey, EquipmentInstance>();
  for (const key of input.geometry.equipment.keys()) {
    const instance = equipmentInstance(input, key);
    if (instance !== undefined) out.set(key, instance);
  }
  return out;
}

/**
 * Rebuilds the instances of the named Equipment items in `instances`, in place: each one that is
 * resolved is replaced, and each one that no longer is, is removed. Every other instance is left
 * as it was, object identity included. Returns the named keys whose instance was set or removed.
 * Deterministic and without I/O; it changes only the map that the caller owns, as the reducer does
 * with the displayed state (design choice 25).
 */
export function rebuildEquipmentInstances(
  instances: Map<EntityKey, EquipmentInstance>,
  input: EquipmentInstanceInput,
  keys: Iterable<EntityKey>,
): EntityKey[] {
  const touched: EntityKey[] = [];
  for (const key of new Set(keys)) {
    const instance = equipmentInstance(input, key);
    if (instance !== undefined) {
      instances.set(key, instance);
      touched.push(key);
    } else if (instances.delete(key)) {
      touched.push(key);
    }
  }
  return touched;
}

// ---- Frame batches ----------------------------------------------------------------------------

/** The drawn faces of one frame, grouped by the mesh that draws them. */
export interface EquipmentFrameBatches {
  /** The face plates, by face style. */
  plates: Map<string, PlateInstance[]>;
  /** The bezel windows of the drawn Status_LEDs, blinking or not: always drawn. */
  bezels: QuadInstance[];
  /** The dark backings behind the face labels of the drawn faces that have one. */
  labelBackings: QuadInstance[];
  /** The Status_LEDs that do not blink. */
  leds: LedInstance[];
  /** The Critical Status_LEDs, which blink (`criticalLedLit`). */
  blinkingLeds: LedInstance[];
  /** The Health_State icons, by index into `HEALTH_ICON_SHAPES`. */
  icons: IconInstance[][];
  /** The face markers' Kind_Tag plates, by pattern. */
  markerBands: Map<MarkerPattern, QuadInstance[]>;
  /** The Power_Indicator shapes, by index into `POWER_SYMBOL_SHAPES`. */
  powerSymbols: QuadInstance[][];
  /** The Power_Button caps, each up or in its press form (hall-polish Req 36.1, 36.8). */
  powerCaps: QuadInstance[];
  /** The rings in the still Ring_Forms Lit and Dim, each in its colour (Req 37.3, 37.9). */
  powerRings: QuadInstance[];
  /**
   * The rings in the Ring_Form Pending, in `PENDING_RING_QUAD_COLOUR` with the dim factor of
   * `RING_COLOURS.mid`: the layer draws them as the pulse or, under reduced motion, as the still
   * ring of eight segments (Req 37.5, 37.6).
   */
  pendingRings: QuadInstance[];
  /** Every face text: labels, marker text, and the Unknown Power_Indicator. */
  labels: TextLabel[];
  /** The outline bars, pips, and filled lengths of the Quantity_Gauges of the drawn faces. */
  gauges: QuadInstance[];
  /** The question marks of the drawn gauges without a value. */
  gaugeLabels: TextLabel[];
  /** The Resource_Category_Icons of the drawn faces, by `categoryIconKey`. */
  categoryIcons: Map<string, QuadInstance[]>;
}

/** Where a frame is seen from, for the size laws of `text-size.ts` (decisions item 3). */
export interface SizeLawView {
  eye: Vec3;
  /** The camera's vertical field of view and the drawing buffer height. */
  projection: ScreenProjection;
  /** How far the camera may move before the next write (`SIZE_LAW_SLACK`); absent: 0. */
  slack?: number;
}

/**
 * The view of a frame of the Hall_Renderer: the camera's eye and vertical field of view, the
 * drawing buffer height (absent: the Reference_Resolution's 1080), and `SIZE_LAW_SLACK`.
 */
export function sizeLawView(camera: Camera, viewportHeight?: number): SizeLawView {
  return {
    eye: camera.pose.position,
    projection: {
      fieldOfViewDegrees: (camera.fovY * 180) / Math.PI,
      viewportHeightPixels: viewportHeight ?? REFERENCE_PROJECTION.viewportHeightPixels,
    },
    slack: SIZE_LAW_SLACK,
  };
}

function centreOf(m: Mat4): Vec3 {
  return { x: m[12], y: m[13], z: m[14] };
}

/** The length of the shape's width (0) or height (1) axis in `m`. */
function axisLength(m: Mat4, axis: 0 | 1): number {
  const i = axis * 4;
  return Math.hypot(m[i] as number, m[i + 1] as number, m[i + 2] as number);
}

/**
 * `quad` with the given width and height about its centre, moved `shift` metres along its width
 * axis; the same object where nothing changes, so an unchanged quad keeps its identity.
 */
function resized<T extends QuadInstance>(quad: T, width: number, height: number, shift = 0): T {
  const m = quad.matrix;
  const w0 = axisLength(m, 0);
  const h0 = axisLength(m, 1);
  if (width === w0 && height === h0 && shift === 0) return quad;
  const sw = w0 > 0 ? width / w0 : 1;
  const sh = h0 > 0 ? height / h0 : 1;
  const su = w0 > 0 ? shift / w0 : 0;
  // biome-ignore format: keep the four columns on four lines
  const matrix: Mat4 = [
    m[0] * sw, m[1] * sw, m[2] * sw, m[3],
    m[4] * sh, m[5] * sh, m[6] * sh, m[7],
    m[8], m[9], m[10], m[11],
    m[12] + m[0] * su, m[13] + m[1] * su, m[14] + m[2] * su, m[15],
  ];
  return { ...quad, matrix };
}

function hexByte(hex: string, i: number): number {
  return Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
}

/** `top` drawn at `opacity` over the opaque `under`, as an opaque `#rrggbb` colour. */
export function overColour(top: string, under: string, opacity: number): string {
  let out = "#";
  for (let i = 0; i < 3; i++) {
    const c = Math.round(hexByte(top, i) * opacity + hexByte(under, i) * (1 - opacity));
    out += Math.min(255, Math.max(0, c)).toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * The label as the fade of Requirement 9, criterion 5 draws it over the opaque `under`: the same
 * object at full strength, its colour blended into `under` while it fades, and undefined where it
 * is left out.
 */
function fadedLabel(
  label: TextLabel | undefined,
  under: string,
  view: SizeLawView,
): TextLabel | undefined {
  if (label === undefined) return undefined;
  const opacity = labelOpacityAt(
    label.height,
    distance3(view.eye, label.frame.center),
    view.projection,
  );
  if (opacity === null) return undefined;
  return opacity >= 1 ? label : { ...label, color: overColour(label.color, under, opacity) };
}

/**
 * The height of the Equipment item of a face from its plate: the plate is a `PLATE_VERTICAL_GAP`
 * shorter than the Equipment item of at least one Rack_Slot (`furniturePositions`).
 */
export function equipmentHeightOfPlate(plate: QuadInstance): number {
  return axisLength(plate.matrix, 1) + PLATE_VERTICAL_GAP;
}

/** What one drawn face puts into the batches, after the size laws where a view is given. */
interface DrawnFace {
  bezel: QuadInstance;
  led: LedInstance;
  icon: IconInstance | undefined;
  /** The Kind_Tag plate. */
  kindTag: QuadInstance | undefined;
  markerText: TextLabel | undefined;
  powerLabel: TextLabel | undefined;
  /** The Power_Indicator symbol on the cap, faded or left out as a label (Req 37.2). */
  powerSymbol: QuadInstance | undefined;
  /** The Power_Button's cap, in its press form while pressed (Req 36.8). */
  powerCap: QuadInstance | undefined;
  labels: TextLabel[];
  gauges: QuadInstance[];
  gaugeLabels: TextLabel[];
}

/** The form of the Power_Button's cap in a frame (hall-polish Requirement 36, criterion 8). */
export type CapForm = "up" | "pressed" | "pressed-still";

/**
 * The cap in its form: as built while `up`; while pressed, in `POWER_CAP_COLOURS.pressed` at
 * `POWER_PRESS_SCALE` of its diameter, or at its full diameter under reduced motion
 * (`pressed-still`).
 */
export function capInForm(cap: QuadInstance, form: CapForm): QuadInstance {
  if (form === "up") return cap;
  const pressed = { ...cap, color: POWER_CAP_COLOURS.pressed };
  if (form === "pressed-still") return pressed;
  const w = axisLength(cap.matrix, 0) * POWER_PRESS_SCALE;
  const h = axisLength(cap.matrix, 1) * POWER_PRESS_SCALE;
  return resized(pressed, w, h);
}

/**
 * The Power_Indicator symbol as the fade of Requirement 37, criterion 2 draws it over the cap
 * colour `under`: as built from 7 pixels of height on screen, blended into `under` from 7 to 4
 * pixels, and undefined under 4 pixels, as `fadedLabel` does for a label.
 */
function fadedSymbol(
  symbol: QuadInstance,
  under: string,
  view: SizeLawView,
): QuadInstance | undefined {
  const opacity = labelOpacityAt(
    axisLength(symbol.matrix, 1),
    distance3(view.eye, centreOf(symbol.matrix)),
    view.projection,
  );
  if (opacity === null) return undefined;
  return opacity >= 1 ? symbol : { ...symbol, color: overColour(symbol.color, under, opacity) };
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/**
 * The lit Equipment items of a frame (`litItems` of `text-window.ts`; hall-polish Requirement 31,
 * criteria 6 to 11): each with the time since it became lit, whether the cut texts scroll (not
 * under reduced motion, criterion 9), and the measure of the Mono atlas that placed them.
 */
export interface LitTextWindows {
  /** The lit Equipment items, each with the milliseconds since it became lit. */
  elapsed: ReadonlyMap<EntityKey, number>;
  scroll: boolean;
  measure: TextMeasure;
}

/**
 * `face` with its Text_Windows lit (Requirement 31, criteria 6, 7, 11 to 13): the plate carries its
 * backlight, which the Kind_Tag plate and a Color_By label backing take too; each text in a
 * Text_Window is drawn in `LIT_TEXT_COLOUR`, a cut one as its scroll slice at `elapsedMs` where
 * `scroll` holds and else in its cut form.
 */
export function litFace(
  face: FaceInstances,
  elapsedMs: number,
  scroll: boolean,
  measure: TextMeasure,
): FaceInstances {
  const backlight = textWindowBacklight(face.plate.color);
  const replaced = new Map<TextLabel, TextLabel | undefined>();
  if (scroll) {
    for (const s of scrollingTextsOf(face)) {
      replaced.set(s.label, scrolledLabel(s, elapsedMs, measure));
    }
  }
  const lit = (label: TextLabel | undefined): TextLabel | undefined => {
    const shown = replaced.has(label as TextLabel) ? replaced.get(label as TextLabel) : label;
    return shown === undefined || shown.font !== "mono"
      ? shown
      : { ...shown, color: LIT_TEXT_COLOUR };
  };
  const labels = face.labels.flatMap((label) => {
    const shown = lit(label);
    return shown === undefined ? [] : [shown];
  });
  const marker =
    face.marker === undefined
      ? undefined
      : {
          ...face.marker,
          plate: { ...face.marker.plate, color: backlight },
          text: lit(face.marker.text),
        };
  return {
    ...face,
    plate: { ...face.plate, backlight },
    labels,
    marker,
    ...(face.labelBacking === undefined
      ? {}
      : { labelBacking: { ...face.labelBacking, color: backlight } }),
  };
}

/** The parts of `face` that the batches take, under the size laws of `view` where it is given. */
function drawnFace(
  face: FaceInstances,
  view: SizeLawView | undefined,
  capForm: CapForm = "up",
): DrawnFace {
  const gauges = face.gauges ?? [];
  // The cap and the ring keep the size of Requirement 30 at every distance (Req 37.4).
  const powerCap = face.power === undefined ? undefined : capInForm(face.power.cap, capForm);
  const builtSymbol = face.power?.symbol === undefined ? undefined : face.power.quad;
  if (view === undefined) {
    return {
      bezel: face.bezel,
      led: face.led,
      icon: face.icon,
      kindTag: face.marker?.plate,
      markerText: face.marker?.text,
      powerLabel: face.power?.label,
      powerSymbol: builtSymbol,
      powerCap,
      labels: [...face.labels],
      gauges: gauges.flatMap((g) => g.quads),
      gaugeLabels: gauges.flatMap((g) => (g.questionMark === undefined ? [] : [g.questionMark])),
    };
  }
  const { eye, projection } = view;
  const slack = view.slack ?? 0;
  // The Status_LED and its bezel window: at least 2 pixels each way (Requirement 9, criterion 6).
  const ledCentre = centreOf(face.led.matrix);
  const ledFar = distance3(eye, ledCentre) + slack;
  const ledW0 = axisLength(face.led.matrix, 0);
  const ledH0 = axisLength(face.led.matrix, 1);
  const ledW = ledWorldSize(ledW0, ledFar, projection);
  const ledH = ledWorldSize(ledH0, ledFar, projection);
  const led = resized(face.led, ledW, ledH);
  const bezel = resized(
    face.bezel,
    axisLength(face.bezel.matrix, 0) + (ledW - ledW0),
    axisLength(face.bezel.matrix, 1) + (ledH - ledH0),
  );
  // The Health_State icon beside it (criterion 7), moved right where it or the LED grows.
  const iconCentre = centreOf(face.icon.matrix);
  const icon0 = axisLength(face.icon.matrix, 1);
  const iconH = healthIconWorldHeight(
    icon0,
    equipmentHeightOfPlate(face.plate),
    distance3(eye, iconCentre) + slack,
    projection,
  );
  let icon: IconInstance | undefined;
  if (iconH !== null) {
    const size = nearlyEqual(iconH, icon0) ? icon0 : iconH;
    const iconW0 = axisLength(face.icon.matrix, 0);
    const width = size === icon0 ? iconW0 : size;
    // The gap between the two edges stays as built: the icon moves by what both grew on the side
    // they face each other.
    const shift = Math.max(0, (ledW - ledW0) / 2 + (width - iconW0) / 2);
    icon = resized(face.icon, width, size, shift);
  }
  // The Kind_Tag plate: at least 2 pixels each way (criterion 6; hall-polish Req 32.5).
  let kindTag: QuadInstance | undefined;
  if (face.marker !== undefined) {
    const b = face.marker.plate;
    const far = distance3(eye, centreOf(b.matrix)) + slack;
    kindTag = resized(
      b,
      ledWorldSize(axisLength(b.matrix, 0), far, projection),
      ledWorldSize(axisLength(b.matrix, 1), far, projection),
    );
  }
  // The texts fade and are left out by their em height on screen (criterion 5).
  const plateColour = face.plate.color;
  const labelUnder = face.labelBacking?.color ?? plateColour;
  // A text of a lit Text_Window fades into the backlight behind it (`litFace`).
  const windowUnder = face.labelBacking?.color ?? face.plate.backlight ?? plateColour;
  const labels: TextLabel[] = [];
  for (const label of face.labels) {
    const drawn = fadedLabel(label, label.font === "mono" ? windowUnder : labelUnder, view);
    if (drawn !== undefined) labels.push(drawn);
  }
  // The gauge outlines of the active quantity Color_By_Mode: at least 2 pixels (Req 4.9).
  const gaugeQuadList: QuadInstance[] = [];
  const gaugeLabels: TextLabel[] = [];
  for (const g of gauges) {
    let quads = g.quads;
    if (g.colorBy) {
      const far = distance3(eye, g.face.center) + slack;
      const pixels = screenPixels(GAUGE_OUTLINE_WIDTH, far, projection);
      const wanted = gaugeOutlinePixels(pixels, true);
      if (wanted > pixels) {
        quads = gaugeQuads(g.face, g.layout, worldMetresForPixels(wanted, far, projection));
      }
    }
    gaugeQuadList.push(...quads);
    const mark = fadedLabel(g.questionMark, plateColour, view);
    if (mark !== undefined) gaugeLabels.push(mark);
  }
  return {
    bezel,
    led,
    icon,
    kindTag,
    markerText: fadedLabel(face.marker?.text, face.marker?.plate.color ?? plateColour, view),
    // The symbol and the "?" fade into the cap they stand on (Req 37.2).
    powerLabel: fadedLabel(face.power?.label, powerCap?.color ?? plateColour, view),
    powerSymbol:
      builtSymbol === undefined || powerCap === undefined
        ? undefined
        : fadedSymbol(builtSymbol, powerCap.color, view),
    powerCap,
    labels,
    gauges: gaugeQuadList,
    gaugeLabels,
  };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The Power_Button state of one frame that the batches read (hall-polish Req 36.8). */
export interface PowerButtonFrame {
  /** The VMs whose Power_Button cap shows the press form in this frame. */
  pressed: ReadonlySet<EntityKey>;
  /** Whether reduced motion is requested: the press form keeps the cap's full diameter. */
  reducedMotion: boolean;
}

/**
 * Groups the faces that `indicators` (`faceIndicators`) draws: each face whose Status_LED is drawn
 * draws its plate, Status_LED, icon, labels, and Power_Indicator; its marker is drawn with it, on a
 * VM_Server exactly when `vmMarker` holds, and its Quantity_Gauges with it. A face of an Equipment
 * item without an instance is skipped. In the order of `indicators`. With a `view`, the size laws
 * of decisions item 3 apply (see the file header): the parts they change are copies, every other
 * part is the instance's own object; without one every part is drawn as built. The faces of the
 * Equipment items of `lit` are drawn by `litFace`, every other face unlit. The Power_Button of a
 * front face puts its ring into `powerRings` or `pendingRings` by its Ring_Form, its cap into
 * `powerCaps`, in the press form for the VMs of `power.pressed` (`capInForm`), and its symbol,
 * faded under the size laws (Req 37.2), into `powerSymbols`.
 */
export function equipmentFrameBatches(
  instances: ReadonlyMap<EntityKey, EquipmentInstance>,
  indicators: readonly FaceIndicator[],
  view?: SizeLawView,
  dim?: DimSource,
  lit?: LitTextWindows,
  power?: PowerButtonFrame,
): EquipmentFrameBatches {
  const batches: EquipmentFrameBatches = {
    plates: new Map(),
    bezels: [],
    labelBackings: [],
    leds: [],
    blinkingLeds: [],
    icons: HEALTH_ICON_SHAPES.map(() => []),
    markerBands: new Map(),
    powerSymbols: POWER_SYMBOL_SHAPES.map(() => []),
    powerCaps: [],
    powerRings: [],
    pendingRings: [],
    labels: [],
    gauges: [],
    gaugeLabels: [],
    categoryIcons: new Map(),
  };
  for (const indicator of indicators) {
    if (!indicator.statusLed) continue;
    const instance = instances.get(indicator.entityKey);
    if (instance === undefined) continue;
    const built = indicator.face === "front" ? instance.front : instance.rear;
    // The faces of a lit Equipment item draw their Text_Windows lit (Req 31.11).
    const elapsed = lit?.elapsed.get(indicator.entityKey);
    const face =
      lit === undefined || elapsed === undefined
        ? built
        : litFace(built, elapsed, lit.scroll, lit.measure);
    const pressed = indicator.face === "front" && power?.pressed.has(indicator.entityKey) === true;
    const drawn = drawnFace(
      face,
      view,
      !pressed ? "up" : power?.reducedMotion === true ? "pressed-still" : "pressed",
    );
    // A Dimmed_Item of the Filter: every part takes its dim factor against the frame of its Rack,
    // the texts their dimmed colour (hall-polish Req 14.2); every other item is drawn unchanged.
    const tint = isDimmed(dim, indicator.entityKey)
      ? dim?.frameTintOf(indicator.entityKey)
      : undefined;
    const q = <T extends QuadInstance>(quad: T): T =>
      tint === undefined ? quad : { ...quad, dim: dimFactorOf(quad.color, tint) };
    const t = (label: TextLabel): TextLabel =>
      tint === undefined ? label : { ...label, color: dimColour(label.color, tint) };
    push(batches.plates, face.plate.style, q(face.plate));
    batches.bezels.push(q(drawn.bezel));
    (drawn.led.blinks ? batches.blinkingLeds : batches.leds).push(q(drawn.led));
    if (drawn.icon !== undefined) batches.icons[drawn.icon.icon]?.push(q(drawn.icon));
    for (const label of drawn.labels) batches.labels.push(t(label));
    if (face.labelBacking !== undefined) batches.labelBackings.push(q(face.labelBacking));
    const markerShown = instance.vmServer ? indicator.vmMarker : true;
    if (face.marker !== undefined && drawn.kindTag !== undefined && markerShown) {
      push(batches.markerBands, face.marker.pattern, q(drawn.kindTag));
      if (drawn.markerText !== undefined) batches.labels.push(t(drawn.markerText));
    }
    if (face.power !== undefined) {
      // The Power_Button: the ring in its Ring_Form, the cap, and the symbol on the cap.
      if (face.power.ringForm.form === "Pending") {
        batches.pendingRings.push({ ...q(face.power.ring), color: PENDING_RING_QUAD_COLOUR });
      } else {
        batches.powerRings.push(q(face.power.ring));
      }
      if (drawn.powerCap !== undefined) batches.powerCaps.push(q(drawn.powerCap));
      if (face.power.symbol !== undefined) {
        if (drawn.powerSymbol !== undefined) {
          batches.powerSymbols[face.power.symbol]?.push(q(drawn.powerSymbol));
        }
      } else if (drawn.powerLabel !== undefined) {
        batches.labels.push(t(drawn.powerLabel));
      }
    }
    for (const gauge of drawn.gauges) batches.gauges.push(q(gauge));
    for (const label of drawn.gaugeLabels) batches.gaugeLabels.push(t(label));
    if (face.categoryIcon !== undefined) {
      push(batches.categoryIcons, face.categoryIcon.key, q(face.categoryIcon.quad));
    }
  }
  return batches;
}

/** Whether two `faceIndicators` results draw the same faces with the same indicators. */
export function sameFaceIndicators(
  a: readonly FaceIndicator[],
  b: readonly FaceIndicator[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as FaceIndicator;
    const y = b[i] as FaceIndicator;
    if (
      x.entityKey !== y.entityKey ||
      x.face !== y.face ||
      x.statusLed !== y.statusLed ||
      x.vmMarker !== y.vmMarker
    ) {
      return false;
    }
  }
  return true;
}
