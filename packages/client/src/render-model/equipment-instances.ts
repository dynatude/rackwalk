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
// - on the front of every VM_Server, the Power_Indicator symbol of the VM's Power_State
//   (`vmPowerIndicator`; Requirement 3, criterion 6).
//
// Which faces a frame draws comes from `faceIndicators` (`draw-set.ts`): a face's plate, Status_LED,
// icon, labels, and Power_Indicator are drawn exactly when its Status_LED is, and the VM_Marker of
// a VM_Server face exactly when `vmMarker` says so, which is the same predicate (Requirement 1,
// criterion 6; Requirement 4, criterion 18). `equipmentFrameBatches` groups the drawn faces by the
// mesh that draws them; a Critical Status_LED goes to the blinking batch, which the layer shows
// for the first half of each second, or always while reduced motion is requested
// (`criticalLedLit`; Requirement 3, criterion 5; Requirement 9, criterion 5).
//
// Face layout, in the face frame of `PlaneRect` as a viewer in front of the face sees it, from the
// left edge: the Status_LED, its Health_State icon, then on a VM_Server the hatch band and the
// letters "VM"; the label of a plain unit or of an appearance a little right of the centre; and on
// the right edge of a VM_Server's front the Power_Indicator. The plate stands `PLATE_OFFSET` off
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
  faceLabelHeight,
  furniturePositions,
  INDICATOR_OFFSET,
  LABEL_MAX_HEIGHT,
  MARKER_BAND_WIDTH,
  MARKER_TEXT_MAX_HEIGHT,
  PLATE_OFFSET,
  PLATE_SIDE_INSET,
  PLATE_VERTICAL_GAP,
  TEXT_OFFSET,
  UNKNOWN_POWER_TEXT,
  UNKNOWN_POWER_TEXT_MAX_HEIGHT,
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
import { HALL_COLOURS, HEALTH_COLOURS, LABEL_BACKING, TEXT_COLOURS } from "../overlays/palette.js";
import { declaredFields, vmPowerIndicator } from "../panels/panel-content.js";
import type { TextLabel } from "../renderer/glyph-layout.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import { shownGauges } from "./activity.js";
import {
  type AppearanceRegistry,
  type ColorByModeRegistration,
  DEFAULT_LABEL_MAX_LENGTH,
  type EquipmentAppearance,
  type FaceLabel,
  type FaceMarker,
  type MarkerPattern,
  markerOf,
  type ResolvedAppearance,
  type ShapeFeature,
  shapeFeaturesOf,
} from "./appearances.js";
import { availabilityZoneTints, faceColourFor, type ResolvedColorBy } from "./color-by.js";
import { type DimSource, dimColour, dimFactorOf, isDimmed } from "./dim.js";
import type { Camera, FaceIndicator } from "./draw-set.js";
import { faceContentOf } from "./face-furniture.js";
import { plexBoldWidthEm } from "./font-metrics.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPES } from "./health-icons.js";
import { drawnGaugeArea, type GaugeLayout, type GaugeRect, layoutGauges } from "./quantity.js";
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
  MARKER_BAND_WIDTH,
  MARKER_HEIGHT_SHARE,
  MARKER_TEXT_MAX_HEIGHT,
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
/** The colour of the hatch band of a face marker. */
export const MARKER_COLOUR = "#e8eaed";
/** The colour of the face text and of the Power_Indicator. */
export const FACE_TEXT_COLOUR: string = TEXT_COLOURS.primary;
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
  /** The face style that picks the plate's material: an appearance's, or `PLAIN_FACE_STYLE`. */
  style: string;
  /** The shape features of the face; absent for a face without any. */
  shape?: PlateShape;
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

export interface MarkerInstance {
  pattern: MarkerPattern;
  band: QuadInstance;
  text: TextLabel;
}

export interface PowerIndicatorInstance {
  power: PowerState;
  /** The index into `POWER_SYMBOL_SHAPES`, or undefined for Unknown, which `label` draws. */
  symbol: number | undefined;
  quad: QuadInstance;
  label: TextLabel | undefined;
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
  /** The face labels: the plain unit's Equipment_Kind name, or the appearance's label. */
  labels: readonly TextLabel[];
  /**
   * The dark plate behind the face label, between the plate and the text: present only while the
   * plate takes a Color_By face colour and the face draws a label (task 10.7).
   */
  labelBacking?: QuadInstance;
  /** The Quantity_Gauges on this face, in drawing order; absent for none (task 14.2). */
  gauges?: readonly GaugeInstance[];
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
): TextLabel {
  return {
    text,
    frame: {
      center: add3(add3(face.center, scale3(face.right, u)), scale3(face.normal, TEXT_OFFSET)),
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
  /** The shape features of the Equipment item on every face (`shapeFeaturesOf`); absent: none. */
  features?: readonly ShapeFeature[] | undefined;
  /** The fields of the represented entity, from which the face shader picks its variant. */
  fields?: Readonly<Record<string, FieldValue>> | undefined;
  /** The Quantity_Gauges of the appearance and what they read; absent for none. */
  gauges?: GaugeSource | undefined;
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

/** The Quantity_Gauges that `face` of `rect` draws from `source`, in drawing order. */
function gaugeInstances(
  face: PanelFace,
  rect: PlaneRect,
  source: GaugeSource | undefined,
): GaugeInstance[] {
  const area = source === undefined ? undefined : drawnGaugeArea(source.appearance, face);
  if (source === undefined || area === undefined) return [];
  // The gauge area is given in shares of the face from its centre (`FaceRect`).
  const metres: GaugeRect = {
    u0: area.rect.u0 * rect.width,
    u1: area.rect.u1 * rect.width,
    v0: area.rect.v0 * rect.height,
    v1: area.rect.v1 * rect.height,
  };
  return layoutGauges(source.appearance, source.fields, metres, source.activityStale).map(
    (layout) => {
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
    },
  );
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

/** What one face of an Equipment item draws, in the face frame of `rect`. */
export function faceInstances(
  face: PanelFace,
  rect: PlaneRect,
  content: FaceContent,
): FaceInstances {
  const w = rect.width;
  const {
    size,
    textHeight,
    ledU,
    iconU,
    plateHeight,
    bandU,
    bandHeight,
    markerTextU,
    powerU,
    labelU,
  } = furniturePositions(w, rect.height);

  let marker: MarkerInstance | undefined;
  if (content.marker?.faces.includes(face)) {
    marker = {
      pattern: content.marker.pattern,
      band: {
        matrix: faceQuad(rect, bandU, 0, MARKER_BAND_WIDTH, bandHeight, INDICATOR_OFFSET),
        color: MARKER_COLOUR,
      },
      text: faceText(
        rect,
        markerTextU,
        content.marker.text,
        textHeight(MARKER_TEXT_MAX_HEIGHT),
        "start",
      ),
    };
  }

  let power: PowerIndicatorInstance | undefined;
  if (content.power !== undefined) {
    const u = powerU;
    const symbol = content.power === "Unknown" ? undefined : POWER_SYMBOL[content.power];
    power = {
      power: content.power,
      symbol,
      quad: {
        matrix: faceQuad(rect, u, 0, size, size, INDICATOR_OFFSET),
        color: FACE_TEXT_COLOUR,
      },
      label:
        symbol === undefined
          ? faceText(
              rect,
              u,
              UNKNOWN_POWER_TEXT,
              textHeight(UNKNOWN_POWER_TEXT_MAX_HEIGHT),
              "center",
            )
          : undefined,
    };
  }

  const plateWidth = w - 2 * PLATE_SIDE_INSET;
  const labels: TextLabel[] = [];
  let labelBacking: QuadInstance | undefined;
  if (content.label?.faces.includes(face)) {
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

  const healthColour = HEALTH_COLOURS[content.health];
  const bezelRim = Math.min(STATUS_LED_BEZEL_RIM, size * STATUS_LED_BEZEL_RIM_SHARE);
  const features = content.features === undefined ? [] : featuresOnFace(content.features, face);
  const plate: PlateInstance = {
    matrix: faceQuad(rect, 0, 0, plateWidth, plateHeight, PLATE_OFFSET),
    color: content.plateColour,
    style: content.style,
  };
  if (features.length > 0) plate.shape = { features, fields: content.fields };
  const gauges = gaugeInstances(face, rect, content.gauges);
  return {
    face,
    plate,
    bezel: {
      matrix: faceQuad(rect, ledU, 0, size + 2 * bezelRim, size + 2 * bezelRim, BEZEL_OFFSET),
      color: STATUS_LED_BEZEL_COLOUR,
    },
    led: {
      matrix: faceQuad(rect, ledU, 0, size, size, INDICATOR_OFFSET),
      color: healthColour,
      health: content.health,
      blinks: content.health === "Critical",
    },
    icon: {
      matrix: faceQuad(rect, iconU, 0, size, size, INDICATOR_OFFSET),
      color: healthColour,
      health: content.health,
      icon: HEALTH_ICON[content.health],
    },
    marker,
    power,
    labels,
    ...(labelBacking === undefined ? {} : { labelBacking }),
    ...(gauges.length === 0 ? {} : { gauges }),
  };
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
  const base = {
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
  return {
    entityKey,
    equipmentKind: kindName,
    health,
    vmServer,
    appearance,
    front: faceInstances("front", placed.frontFace, { ...base, power: frontPower }),
    rear: faceInstances("rear", placed.rearFace, { ...base, power: undefined }),
  };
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
  /** The face markers' bands, by pattern. */
  markerBands: Map<MarkerPattern, QuadInstance[]>;
  /** The Power_Indicator shapes, by index into `POWER_SYMBOL_SHAPES`. */
  powerSymbols: QuadInstance[][];
  /** Every face text: labels, marker text, and the Unknown Power_Indicator. */
  labels: TextLabel[];
  /** The outline bars, pips, and filled lengths of the Quantity_Gauges of the drawn faces. */
  gauges: QuadInstance[];
  /** The question marks of the drawn gauges without a value. */
  gaugeLabels: TextLabel[];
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
  band: QuadInstance | undefined;
  markerText: TextLabel | undefined;
  powerLabel: TextLabel | undefined;
  labels: TextLabel[];
  gauges: QuadInstance[];
  gaugeLabels: TextLabel[];
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/** The parts of `face` that the batches take, under the size laws of `view` where it is given. */
function drawnFace(face: FaceInstances, view: SizeLawView | undefined): DrawnFace {
  const gauges = face.gauges ?? [];
  if (view === undefined) {
    return {
      bezel: face.bezel,
      led: face.led,
      icon: face.icon,
      band: face.marker?.band,
      markerText: face.marker?.text,
      powerLabel: face.power?.label,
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
  // The VM_Marker band: at least 2 pixels each way (criterion 6).
  let band: QuadInstance | undefined;
  if (face.marker !== undefined) {
    const b = face.marker.band;
    const far = distance3(eye, centreOf(b.matrix)) + slack;
    band = resized(
      b,
      ledWorldSize(axisLength(b.matrix, 0), far, projection),
      ledWorldSize(axisLength(b.matrix, 1), far, projection),
    );
  }
  // The texts fade and are left out by their em height on screen (criterion 5).
  const plateColour = face.plate.color;
  const labelUnder = face.labelBacking?.color ?? plateColour;
  const labels: TextLabel[] = [];
  for (const label of face.labels) {
    const drawn = fadedLabel(label, labelUnder, view);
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
    band,
    markerText: fadedLabel(face.marker?.text, plateColour, view),
    powerLabel: fadedLabel(face.power?.label, plateColour, view),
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

/**
 * Groups the faces that `indicators` (`faceIndicators`) draws: each face whose Status_LED is drawn
 * draws its plate, Status_LED, icon, labels, and Power_Indicator; its marker is drawn with it, on a
 * VM_Server exactly when `vmMarker` holds, and its Quantity_Gauges with it. A face of an Equipment
 * item without an instance is skipped. In the order of `indicators`. With a `view`, the size laws
 * of decisions item 3 apply (see the file header): the parts they change are copies, every other
 * part is the instance's own object; without one every part is drawn as built.
 */
export function equipmentFrameBatches(
  instances: ReadonlyMap<EntityKey, EquipmentInstance>,
  indicators: readonly FaceIndicator[],
  view?: SizeLawView,
  dim?: DimSource,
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
    labels: [],
    gauges: [],
    gaugeLabels: [],
  };
  for (const indicator of indicators) {
    if (!indicator.statusLed) continue;
    const instance = instances.get(indicator.entityKey);
    if (instance === undefined) continue;
    const face = indicator.face === "front" ? instance.front : instance.rear;
    const drawn = drawnFace(face, view);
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
    if (face.marker !== undefined && drawn.band !== undefined && markerShown) {
      push(batches.markerBands, face.marker.pattern, q(drawn.band));
      if (drawn.markerText !== undefined) batches.labels.push(t(drawn.markerText));
    }
    if (face.power !== undefined) {
      if (face.power.symbol !== undefined) {
        batches.powerSymbols[face.power.symbol]?.push(q(face.power.quad));
      } else if (drawn.powerLabel !== undefined) {
        batches.labels.push(t(drawn.powerLabel));
      }
    }
    for (const gauge of drawn.gauges) batches.gauges.push(q(gauge));
    for (const label of drawn.gaugeLabels) batches.gaugeLabels.push(t(label));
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
