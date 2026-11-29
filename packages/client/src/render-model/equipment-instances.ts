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
//   front and rear (Requirement 1, criteria 10, 11);
// - the Status_LED in the colour of the Equipment item's Health_State, which already counts its
//   counted Components (`equipmentHealthState`; Requirement 3, criterion 1; Requirement 10,
//   criterion 5), and beside it the icon shape of that Health_State (Requirement 3, criterion 4);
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
import {
  COMPUTE_KINDS,
  type EntityKey,
  type EquipmentKindPublic,
  type ExtensionDeclarationPublic,
  type FieldValue,
  type FieldValues,
  type HealthState,
  type KindName,
  type PanelFace,
  type PowerState,
} from "@rackwalk/contract";
import { VM_MARKER } from "../extensions/compute/appearances.js";
import type { HallGeometry } from "../geometry/place-hall.js";
import { add3, type Mat4, mat4FromBasis, type PlaneRect, scale3 } from "../geometry/vec.js";
import { equipmentHealthState } from "../health/displayed-health.js";
import { HEALTH_COLOURS, TEXT_COLOURS } from "../overlays/palette.js";
import { vmPowerIndicator } from "../panels/panel-content.js";
import type { TextLabel } from "../renderer/glyph-layout.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";
import {
  type AppearanceRegistry,
  DEFAULT_LABEL_MAX_LENGTH,
  type FaceLabel,
  type FaceMarker,
  type MarkerPattern,
  type ResolvedAppearance,
  resolveAppearance,
} from "./appearances.js";
import type { FaceIndicator } from "./draw-set.js";
import { HEALTH_ICON, HEALTH_ICON_SHAPES } from "./health-icons.js";

// ---- Dimensions and colours -------------------------------------------------------------------

/** How far the face plate stands off the Equipment face, in metres. */
export const PLATE_OFFSET = 0.0015;
/** How far the Status_LED, the icons, the hatch band, and the Power_Indicator stand off the face. */
export const INDICATOR_OFFSET = 0.003;
/** How far the face text stands off the face. */
export const TEXT_OFFSET = 0.0035;
/** The empty height between the plates of neighbouring Equipment items, in metres. */
export const PLATE_VERTICAL_GAP = 0.002;
/** The empty width between the plate and each side of the face, in metres. */
export const PLATE_SIDE_INSET = 0.004;
/** The largest side of the Status_LED, of an icon, and of the Power_Indicator, in metres. */
export const INDICATOR_MAX_SIZE = 0.02;
/** The share of the face height that the Status_LED, an icon, or the Power_Indicator may take. */
export const INDICATOR_HEIGHT_SHARE = 0.6;
/** The width of the VM_Marker's hatch band, in metres. */
export const MARKER_BAND_WIDTH = 0.08;
/** The share of the face height that the hatch band takes. */
export const MARKER_HEIGHT_SHARE = 0.8;
/** The largest em height of the marker text, in metres. */
export const MARKER_TEXT_MAX_HEIGHT = 0.03;
/** The largest em height of a face label, in metres. */
export const LABEL_MAX_HEIGHT = 0.025;
/** The share of the face height that the em of a face label or of the marker text may take. */
export const TEXT_HEIGHT_SHARE = 0.6;
/** Where a face label is centred, as a share of the face width right of the face centre. */
export const LABEL_CENTRE_SHARE = 0.1;
/**
 * The most code points that a face label draws at its full em height; a longer label is drawn at
 * `LABEL_FULL_SIZE_LENGTH / length` of it, so it takes the same width (generic-resources design
 * choice 12).
 */
export const LABEL_FULL_SIZE_LENGTH = 16;
/** What a cut field value shows on the side that it drops: three ASCII dots, which the atlas holds. */
export const LABEL_ELLIPSIS = "...";
/** The margin between the face's side edges and the indicators, in metres. */
const EDGE_MARGIN = 0.012;
/** The space between neighbouring indicators, in metres. */
const INDICATOR_GAP = 0.006;

/** The face style of the plain unit, beside the face styles that appearances name. */
export const PLAIN_FACE_STYLE = "plain-unit";

/** The plate colours: a dark face for an appearance, a lighter flat one for the plain unit. */
export const PLATE_COLOURS = { appearance: "#2f353d", plain: "#5a626c" } as const;
/** The colour of the hatch band of a face marker. */
export const MARKER_COLOUR = "#e8eaed";
/** The colour of the face text and of the Power_Indicator. */
export const FACE_TEXT_COLOUR: string = TEXT_COLOURS.primary;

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
export const UNKNOWN_POWER_TEXT = "?";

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
}

export interface PlateInstance extends QuadInstance {
  /** The face style that picks the plate's material: an appearance's, or `PLAIN_FACE_STYLE`. */
  style: string;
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
  led: LedInstance;
  icon: IconInstance;
  /** The face marker, such as the VM_Marker; undefined for none. */
  marker: MarkerInstance | undefined;
  /** The Power_Indicator: on the front of a VM_Server only. */
  power: PowerIndicatorInstance | undefined;
  /** The face labels: the plain unit's Equipment_Kind name, or the appearance's label. */
  labels: readonly TextLabel[];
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
}

// ---- Builders ---------------------------------------------------------------------------------

type EquipmentKindRef = Pick<EquipmentKindPublic, "name" | "appearanceId">;

const kindIndices = new WeakMap<
  readonly ExtensionDeclarationPublic[],
  ReadonlyMap<KindName, EquipmentKindRef>
>();

/** The Equipment_Kinds of the declarations by name; the first declaration of a name wins. */
function equipmentKinds(
  declarations: readonly ExtensionDeclarationPublic[],
): ReadonlyMap<KindName, EquipmentKindRef> {
  const cached = kindIndices.get(declarations);
  if (cached !== undefined) return cached;
  const index = new Map<KindName, EquipmentKindRef>();
  for (const decl of declarations) {
    for (const kind of decl.equipmentKinds) {
      if (!index.has(kind.name)) index.set(kind.name, kind);
    }
  }
  kindIndices.set(declarations, index);
  return index;
}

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

/** The em height of a face label of `text` whose full em height is `height`. */
export function faceLabelHeight(text: string, height: number): number {
  const length = Array.from(text).length;
  return length > LABEL_FULL_SIZE_LENGTH ? (height * LABEL_FULL_SIZE_LENGTH) / length : height;
}

/** A face label resolved for one item: the text it draws and the faces it is drawn on. */
interface ItemLabel {
  text: string;
  faces: readonly PanelFace[];
}

interface FaceContent {
  health: HealthState;
  style: string;
  plateColour: string;
  marker: FaceMarker | undefined;
  label: ItemLabel | undefined;
  /** The Power_State shown on this face, or undefined for no Power_Indicator. */
  power: PowerState | undefined;
}

function faceInstances(face: PanelFace, rect: PlaneRect, content: FaceContent): FaceInstances {
  const w = rect.width;
  const h = rect.height;
  const size = Math.min(INDICATOR_MAX_SIZE, h * INDICATOR_HEIGHT_SHARE);
  const textHeight = (max: number) => Math.min(max, h * TEXT_HEIGHT_SHARE);
  const ledU = -w / 2 + EDGE_MARGIN + size / 2;
  const iconU = ledU + size + INDICATOR_GAP;
  const afterIcons = iconU + size / 2 + INDICATOR_GAP;
  const plateHeight = Math.max(h - PLATE_VERTICAL_GAP, h / 2);

  let marker: MarkerInstance | undefined;
  if (content.marker?.faces.includes(face)) {
    const bandHeight = plateHeight * MARKER_HEIGHT_SHARE;
    marker = {
      pattern: content.marker.pattern,
      band: {
        matrix: faceQuad(
          rect,
          afterIcons + MARKER_BAND_WIDTH / 2,
          0,
          MARKER_BAND_WIDTH,
          bandHeight,
          INDICATOR_OFFSET,
        ),
        color: MARKER_COLOUR,
      },
      text: faceText(
        rect,
        afterIcons + MARKER_BAND_WIDTH + INDICATOR_GAP,
        content.marker.text,
        textHeight(MARKER_TEXT_MAX_HEIGHT),
        "start",
      ),
    };
  }

  let power: PowerIndicatorInstance | undefined;
  if (content.power !== undefined) {
    const u = w / 2 - EDGE_MARGIN - size / 2;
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
          ? faceText(rect, u, UNKNOWN_POWER_TEXT, textHeight(INDICATOR_MAX_SIZE * 1.2), "center")
          : undefined,
    };
  }

  const labels: TextLabel[] = [];
  if (content.label?.faces.includes(face)) {
    labels.push(
      faceText(
        rect,
        w * LABEL_CENTRE_SHARE,
        content.label.text,
        faceLabelHeight(content.label.text, textHeight(LABEL_MAX_HEIGHT)),
        "center",
      ),
    );
  }

  const healthColour = HEALTH_COLOURS[content.health];
  return {
    face,
    plate: {
      matrix: faceQuad(rect, 0, 0, w - 2 * PLATE_SIDE_INSET, plateHeight, PLATE_OFFSET),
      color: content.plateColour,
      style: content.style,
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
  };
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
  // A kind that no declaration names has no appearance identifier, so it is drawn as the plain unit.
  const kind = equipmentKinds(declarations).get(kindName) ?? { name: kindName, appearanceId: "" };
  const appearance = resolveAppearance({ category: "equipment", kind }, registry);
  const vmServer = kindName === COMPUTE_KINDS.vmServer;
  const hostServer = kindName === COMPUTE_KINDS.hostServer;
  const fromAppearance = appearance.source === "appearance" ? appearance.appearance : undefined;

  // Every VM_Server carries the VM_Marker, even where its appearance is missing, and no
  // Host_Server does (Requirement 1, criterion 4).
  const marker = vmServer ? VM_MARKER : hostServer ? undefined : fromAppearance?.marker;
  const faceLabel =
    appearance.source === "appearance" ? appearance.appearance.label : appearance.plain.label;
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
    style: fromAppearance?.faceStyle ?? PLAIN_FACE_STYLE,
    plateColour: fromAppearance === undefined ? PLATE_COLOURS.plain : PLATE_COLOURS.appearance,
    marker,
    label,
  };
  const frontPower: PowerState | undefined = vmServer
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
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/**
 * Groups the faces that `indicators` (`faceIndicators`) draws: each face whose Status_LED is drawn
 * draws its plate, Status_LED, icon, labels, and Power_Indicator; its marker is drawn with it, on a
 * VM_Server exactly when `vmMarker` holds. A face of an Equipment item without an instance is
 * skipped. In the order of `indicators`.
 */
export function equipmentFrameBatches(
  instances: ReadonlyMap<EntityKey, EquipmentInstance>,
  indicators: readonly FaceIndicator[],
): EquipmentFrameBatches {
  const batches: EquipmentFrameBatches = {
    plates: new Map(),
    leds: [],
    blinkingLeds: [],
    icons: HEALTH_ICON_SHAPES.map(() => []),
    markerBands: new Map(),
    powerSymbols: POWER_SYMBOL_SHAPES.map(() => []),
    labels: [],
  };
  for (const indicator of indicators) {
    if (!indicator.statusLed) continue;
    const instance = instances.get(indicator.entityKey);
    if (instance === undefined) continue;
    const face = indicator.face === "front" ? instance.front : instance.rear;
    push(batches.plates, face.plate.style, face.plate);
    (face.led.blinks ? batches.blinkingLeds : batches.leds).push(face.led);
    batches.icons[face.icon.icon]?.push(face.icon);
    batches.labels.push(...face.labels);
    const markerShown = instance.vmServer ? indicator.vmMarker : true;
    if (face.marker !== undefined && markerShown) {
      push(batches.markerBands, face.marker.pattern, face.marker.band);
      batches.labels.push(face.marker.text);
    }
    if (face.power !== undefined) {
      if (face.power.symbol !== undefined) {
        batches.powerSymbols[face.power.symbol]?.push(face.power.quad);
      } else if (face.power.label !== undefined) {
        batches.labels.push(face.power.label);
      }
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
