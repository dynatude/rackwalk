// The appearance registry and the plain fallback (hall-view design.md, Overview idea 3, design
// choices 9 and 14, "Appearance registry, geometry, camera, and draw set"; Requirement 1, criteria
// 10, 11; Requirement 3, criteria 10, 19; Requirement 10, criteria 2, 3, 9, 10).
//
// Every Equipment_Kind, Component_Kind, and Link_Kind names an appearance identifier
// (`appearanceId`), and every Rack_Kind names an Overview_Map appearance identifier
// (`overviewAppearanceId`, hall-model Requirement 8, criterion 23). The client parts of the
// Extensions register their appearances here under those identifiers. `resolveAppearance` gives a
// kind the appearance that the registry provides for its identifier and otherwise the plain
// fallback: a plain unit labelled with the Equipment_Kind name on front and rear, a plain marker
// labelled with the Component_Kind name, a plain line labelled with the Link_Kind name in the
// tooltip, or an Overview_Map cell labelled with the Rack_Kind name. A resolution is one or the
// other, never both (Property 3).
//
// Pure data and pure functions: no DOM and no `three`. The three.js materials for an appearance
// come from the Extension's own three.js part (for the Compute_Extension,
// `extensions/compute/three-appearances.ts`), which reads the style names below.
//
// Registration is the one interface through which every Extension's client part registers, the
// Compute client part (`extensions/compute/appearances.ts`) included (design choice 9). It is
// immutable and deterministic: `registerClientPart` returns a new registry, the first registration
// of an identifier wins, and every later registration of it is reported as a conflict, in the
// order of the parts and of the entries within each part.
import {
  COLOR_BY_MODES,
  type ColorByModeId,
  type ComponentKindPublic,
  type EquipmentKindPublic,
  type FieldValue,
  type KindName,
  type LinkKindPublic,
  type PanelFace,
  type RackKindPublic,
} from "@rackwalk/contract";
import type { FaceRect } from "../geometry/face-layout.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import { isCueSymbol } from "./state-cues.js";
import { type TypeCodeFallback, typeCode } from "./type-code.js";

// ---------------------------------------------------------------------------------------------
// Appearances
// ---------------------------------------------------------------------------------------------

/** Both Panel_Faces, front first. */
export const BOTH_FACES: readonly PanelFace[] = ["front", "rear"];

/** The longest field value, in code points, that a face label draws uncut (generic-resources design choice 12). */
export const DEFAULT_LABEL_MAX_LENGTH = 24;

/**
 * Text drawn on the named faces of each Equipment item: static `text`, or the value of a `field`
 * of the represented entity where the entity has a usable value of it (generic-resources design
 * choice 12). A field value longer than `maxLength` code points is cut, keeping the `keep` end.
 */
export interface FaceLabel {
  /** The text drawn, or, with `field`, the text drawn where the field has no usable value. */
  readonly text: string;
  /** A declared field of the represented entity whose value the label draws. */
  readonly field?: string;
  /** The longest value drawn uncut, in code points; `DEFAULT_LABEL_MAX_LENGTH` when absent. */
  readonly maxLength?: number;
  /** Which end of a cut value stays; `start` when absent. */
  readonly keep?: "start" | "end";
  readonly faces: readonly PanelFace[];
}

/**
 * The pattern of a face marker: the VM_Marker's plain Kind_Tag plate, or the Switch_Equipment
 * cue, a band holding a row of small square port outlines (network-topology Requirement 10,
 * criterion 2), or the Virtual_Switch cue, the same row of port outlines with dashed edges
 * (network-topology design choice 21; Requirement 10, criterion 12), or the Kind_Tag plate of a
 * Sealed_Unit with a single border (Generic_Equipment) or a double border (Storage_Equipment;
 * generic-resources Requirement 12, criterion 2).
 */
export type MarkerPattern =
  /**
   * The plain Kind_Tag plate of the VM_Marker, without a border pattern, on the front and the rear
   * (hall-polish Requirement 32, criterion 1; design choice 46).
   */
  | "plain-tag"
  | "port-row-band"
  | "dashed-port-row-band"
  /**
   * The Kind_Tag plate of a Sealed_Unit with a single border (Generic_Equipment) or a double
   * border (Storage_Equipment), on the front and the rear (hall-polish Requirement 33,
   * criterion 5; design choice 42).
   */
  | "single-border-tag"
  | "double-border-tag";

/**
 * A shape-and-text cue drawn across the named faces of each Equipment item, readable without
 * colour perception. The Compute_Extension's VM_Marker is one (Requirement 1, criterion 5).
 */
export interface FaceMarker {
  readonly pattern: MarkerPattern;
  readonly weight: "bold" | "regular";
  /** The letters; with `typeCode`, the letters where the field gives no Type_Code. */
  readonly text: string;
  readonly faces: readonly PanelFace[];
  /**
   * The letters are the Type_Code (`type-code.ts`) of this field of the represented entity, and
   * `text`, the fallback RES or STO, where the entity reports no value of it (hall-polish
   * Requirement 35, criterion 1).
   */
  readonly typeCode?: { readonly field: string; readonly fallback: TypeCodeFallback };
}

/**
 * A variant of an appearance's face marker for the Equipment items whose entity has, in `field`, a
 * text value equal to one of `values` without regard to letter case, such as the Virtual_Switch
 * marker of `network-switch` (network-topology design choice 21). Matched as `ShapeVariant` is.
 */
export interface MarkerVariant {
  readonly name: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly marker: FaceMarker;
}

/**
 * How a field value becomes a step of a Quantity_Gauge, a traffic mark, or a Color_By_Mode
 * (hall-polish design choice 6). `render-model/quantity.ts` applies it.
 * - `pips-log2`: one pip at 1 and one more per doubling, up to `maxPips` (Requirement 4, criterion 1).
 * - `log2-range`: `steps` equal steps of the base-2 logarithm from `min` to `max` (Requirement 4, criterion 1).
 * - `percent`: the percentage rounded down to a step of `stepPoints` points (Requirement 4, criterion 2;
 *   Requirement 26, criterion 17).
 * - `decade`: `marks` marks over the powers of ten from `min` to `max` (Requirement 26, criteria 10, 17).
 */
export type QuantityScale =
  | { readonly kind: "pips-log2"; readonly maxPips: number }
  | {
      readonly kind: "log2-range";
      readonly min: number;
      readonly max: number;
      readonly steps: number;
    }
  | { readonly kind: "percent"; readonly stepPoints: number }
  | { readonly kind: "decade"; readonly min: number; readonly max: number; readonly marks: number };

/**
 * A Quantity_Gauge on the faces of each Equipment item: the field of the represented entity that
 * it reads, its label, its form, and its scale (hall-polish design choice 6).
 */
export interface QuantityGauge {
  readonly field: string;
  readonly label: string;
  readonly form: "bar" | "pips";
  readonly scale: QuantityScale;
  /** A value of 0 counts as no value; false when absent. */
  readonly zeroIsNoValue?: boolean;
  /** The field is an Activity_Value, drawn stale with the activity (Requirement 26, criterion 18). */
  readonly activity?: boolean;
}

/** The traffic mark of a Component: its inbound and outbound traffic fields (Requirement 26, criterion 17). */
export interface TrafficMark {
  readonly inField: string;
  readonly outField: string;
  readonly scale: QuantityScale;
}

export type { FaceRect };

/**
 * A shape feature of an Equipment face, such as a bezel rail, a handle, or a row of drive-bay
 * outlines (hall-polish design choice 5; Requirement 3): face-relative rectangles with the colour
 * that the face shaders draw them in. `face-furniture.ts` reserves every rectangle from the
 * Component_Area of the faces it is on (Requirement 3, criterion 10).
 */
export interface ShapeFeature {
  /** The feature's name, such as `bezel` or `drive-bays`; data for the shaders and the tests. */
  readonly name: string;
  readonly rects: readonly FaceRect[];
  /** An opaque `#rrggbb` sRGB base colour, before the face shades of `shading.ts`. */
  readonly colour: string;
  /** A filled rectangle, or its outline only. */
  readonly fill: "solid" | "outline";
  /** Repeated outlines or slots: each rectangle split into `columns` × `rows` cells. */
  readonly cells?: { readonly columns: number; readonly rows: number };
  /**
   * The mark that each cell holds, filled or outlined as `fill` says: a rectangle (the default),
   * a disc, a chevron pointing right, or a diamond, such as the flat patterns of the Sealed_Units
   * (hall-polish Requirement 33). The Face_Design painter draws the shape; a face shader without
   * it draws the cell's rectangle.
   */
  readonly cellShape?: "rect" | "disc" | "chevron" | "diamond";
  /**
   * An outline drawn in dashes, such as the ports of a Virtual_Switch (hall-polish Requirement 34,
   * criteria 2 and 3); false when absent. Only an `outline` feature is dashed.
   */
  readonly dashed?: boolean;
  /**
   * Where the slot of a repeated solid feature lies in its cell: centred, `FEATURE_SLOT_DUTY` of
   * the cell wide (the default), or `corner`, a square as tall as the rectangle at the right end of
   * the cell, inside the outline of a feature in the same cells, such as the light in an upper
   * corner of a drive bay (hall-polish Requirement 29, criterion 8). The Face_Design painter
   * (`renderer/face-paint.ts`) reads it; a face shader without it draws the centred slot.
   */
  readonly slot?: "centre" | "corner";
  readonly faces: readonly PanelFace[];
  /**
   * Fine detail that the Reduced_Detail_Mode leaves out (Requirement 3, criterion 11). The
   * Face_Design painter gives fine detail a painted relief and draws every other feature as flat
   * print.
   */
  readonly fineDetail?: boolean;
  /**
   * The name under which the Legend lists the feature as a pattern of its own, such as the
   * Resource_Category of a Sealed_Unit's flat pattern (hall-polish Requirement 46, criterion 1);
   * absent for a feature that is only part of its face and has no entry.
   */
  readonly legendName?: string;
}

/**
 * A variant of an appearance's shape features for the Equipment items whose entity has, in
 * `field`, a text value equal to one of `values` without regard to letter case, such as the
 * disk-shelf of `generic-unit` (Requirement 3, criterion 5). The variant's features replace the
 * appearance's.
 */
export interface ShapeVariant {
  readonly name: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly features: readonly ShapeFeature[];
  /**
   * Static text that the variant's Face_Design prints in the Pattern_Zone beside the Kind_Tag,
   * such as SUBNET on the subnet Switch (hall-polish Requirement 34, criteria 2 and 3); absent for
   * none. Its rectangle is the Text_Window that the text is fitted to.
   */
  readonly caption?: FaceCaption;
}

/** A static text of a Face_Design and the face-relative Text_Window that it is fitted to. */
export interface FaceCaption {
  readonly text: string;
  readonly rect: FaceRect;
  readonly faces: readonly PanelFace[];
}

/** Where the Quantity_Gauges of an appearance are laid out (`quantity.ts`, `layoutGauges`). */
export interface GaugeArea {
  readonly rect: FaceRect;
  readonly faces: readonly PanelFace[];
}

/** The appearance of the Equipment of an Equipment_Kind. */
export interface EquipmentAppearance {
  readonly id: string;
  /**
   * The face style, a name that the Extension's three.js part turns into materials, such as
   * `server` for the Compute_Extension.
   */
  readonly faceStyle: string;
  /**
   * Every Equipment item shows a Status_LED on its Front_Panel and its Rear_Panel, so no appearance
   * can leave it out.
   */
  readonly statusLed: true;
  /** Static text on the faces; absent for none. */
  readonly label?: FaceLabel;
  /** A face marker, such as the VM_Marker; absent for none. */
  readonly marker?: FaceMarker;
  /** The Quantity_Gauges on the faces, in drawing order; absent for none. */
  readonly gauges?: readonly QuantityGauge[];
  /** The face-relative area in which the gauges are laid out; needed where `gauges` is set. */
  readonly gaugeArea?: GaugeArea;
  /** The shape features of the faces (hall-polish design choice 5); absent for none. */
  readonly features?: readonly ShapeFeature[];
  /** Variants of `features` chosen by a field value; the first that matches applies. */
  readonly shapeVariants?: readonly ShapeVariant[];
  /** Variants of `marker` chosen by a field value; the first that matches applies. */
  readonly markerVariants?: readonly MarkerVariant[];
  /**
   * Whether the faces carry a Type_Accent (hall-polish Requirement 35), such as each Sealed_Unit;
   * false when absent. Every VM_Server carries one whatever its appearance states.
   */
  readonly typeAccent?: boolean;
  /**
   * Whether the lower line of the front Name_Zone holds the Resource_Category_Icon and, right of
   * it, the Text_Window of the face label, as on each Sealed_Unit (hall-polish Requirement 33,
   * criterion 3); false when absent.
   */
  readonly categoryLine?: boolean;
  /**
   * The average tone of the front Pattern_Zone with its Kind_Tag, an opaque `#rrggbb` sRGB colour
   * (hall-polish Requirement 32, criterion 4; decisions item 98). The Face_Design painter paints the
   * Kind_Tag plate in it and chooses the Pattern_Zone's background, in its hue, so that the painted
   * Pattern_Zone averages to its relative luminance; every variant of the appearance shares it.
   * `HALL_COLOURS.unitFace` when absent.
   */
  readonly patternTone?: string;
}

/** The first of `variants` whose field holds one of its values, letter case aside, if any. */
function firstMatching<V extends { readonly field: string; readonly values: readonly string[] }>(
  variants: readonly V[] | undefined,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): V | undefined {
  if (fields === undefined) return undefined;
  for (const variant of variants ?? []) {
    const value = Object.hasOwn(fields, variant.field) ? fields[variant.field] : undefined;
    if (typeof value !== "string") continue;
    const key = value.toLowerCase();
    if (variant.values.some((v) => v.toLowerCase() === key)) return variant;
  }
  return undefined;
}

/** The variant of `appearance` that applies to an entity with `fields`, or undefined for none. */
export function shapeVariantOf(
  appearance: Pick<EquipmentAppearance, "shapeVariants">,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): ShapeVariant | undefined {
  return firstMatching(appearance.shapeVariants, fields);
}

/**
 * The face marker of the Equipment item of an entity with `fields`: that of the first marker
 * variant that matches, else the appearance's (network-topology design choice 21). A marker with
 * `typeCode` takes as its letters the Type_Code of the entity's value of that field, or its
 * fallback where the entity reports no text value (hall-polish Requirement 35, criterion 1).
 */
export function markerOf(
  appearance: {
    readonly marker?: FaceMarker | undefined;
    readonly markerVariants?: readonly MarkerVariant[] | undefined;
  },
  fields: Readonly<Record<string, FieldValue>> | undefined,
): FaceMarker | undefined {
  const marker = firstMatching(appearance.markerVariants, fields)?.marker ?? appearance.marker;
  if (marker?.typeCode === undefined) return marker;
  const { field, fallback } = marker.typeCode;
  const value = fields !== undefined && Object.hasOwn(fields, field) ? fields[field] : undefined;
  const text = typeCode(typeof value === "string" && value !== "" ? value : undefined, fallback);
  return text === marker.text ? marker : { ...marker, text };
}

/**
 * The shape features of the Equipment item of an entity with `fields`: those of the first
 * variant that matches, else the appearance's (Requirement 3, criterion 5).
 */
export function shapeFeaturesOf(
  appearance: Pick<EquipmentAppearance, "features" | "shapeVariants">,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): readonly ShapeFeature[] {
  return shapeVariantOf(appearance, fields)?.features ?? appearance.features ?? [];
}

/**
 * A state cue of a Component: a declared field of the Component and, for each value of the field,
 * the cue symbol (`state-cues.ts`) drawn beside the Health_State icon (network-topology design
 * choice 12). The registry leaves out a Component appearance whose cue names a symbol that is not
 * a cue symbol.
 */
export interface StateCue {
  readonly field: string;
  /** The cue symbol of each value of the field, keyed by the value's text. */
  readonly symbols: Readonly<Record<string, string>>;
}

/** The appearance of the Components of a Component_Kind. */
export interface ComponentAppearance {
  readonly id: string;
  /** The marker style, a name that the Extension's three.js part turns into a shape and materials. */
  readonly markerStyle: string;
  /** A field of the Component and a cue symbol per value, drawn beside the Health_State icon. */
  readonly stateCue?: StateCue;
  /** The traffic mark drawn beside the marker; absent for none. */
  readonly trafficMark?: TrafficMark;
}

/**
 * The condition that dashes a Link: a field of the Link's connected Components and the value of it
 * that either connected Component reports (network-topology design choice 12).
 */
export interface DownField {
  readonly field: string;
  readonly value: FieldValue;
}

/** One step of a `LinkWidthBy`: the width of a Link whose value is at most `upTo`. */
export interface LinkWidthStep {
  readonly upTo: number;
  /** The world width, in metres. */
  readonly width: number;
}

/**
 * The world width of a Link by a numeric field of the Link (hall-polish Requirement 8,
 * criterion 7). Kind-free: the appearance names the field and the steps, and the Link layer keeps
 * every width at least `LINK_MIN_PIXEL_WIDTH` pixels wide.
 */
export interface LinkWidthBy {
  /** A numeric field of the Link. */
  readonly field: string;
  /** In ascending `upTo` order; the first step whose `upTo` the value does not pass applies. */
  readonly steps: readonly LinkWidthStep[];
  /** The width, in metres, of a value above the last step. */
  readonly above: number;
  /** The width, in metres, of a Link that reports no finite number in the field. */
  readonly missing: number;
}

/** The world width, in metres, of a Link with `fields` under `widthBy`. */
export function linkWidthOf(
  widthBy: LinkWidthBy,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): number {
  const value =
    fields !== undefined && Object.hasOwn(fields, widthBy.field)
      ? fields[widthBy.field]
      : undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return widthBy.missing;
  for (const step of widthBy.steps) {
    if (value <= step.upTo) return step.width;
  }
  return widthBy.above;
}

/**
 * The tier cue of a Link (hall-polish Requirement 8, criteria 8 and 9): the Link carries it where
 * the Equipment items at both of its ends take one of the `betweenEquipment` appearance
 * identifiers. Kind-free: it names Equipment appearances, not kinds. The Link layer draws it as
 * sleeve bands (`LINK_TIER_SLEEVE` in `link-instances.ts`).
 */
export interface LinkTierCue {
  readonly betweenEquipment: readonly string[];
}

/**
 * Whether a Link with the Equipment appearance identifiers `ends` at its two ends carries the tier
 * cue; an end without Equipment, or whose Equipment has no appearance identifier, has `undefined`.
 */
export function linkHasTierCue(
  tierCue: LinkTierCue | undefined,
  ends: readonly [string | undefined, string | undefined],
): boolean {
  if (tierCue === undefined) return false;
  return ends.every((id) => id !== undefined && tierCue.betweenEquipment.includes(id));
}

/**
 * Round beads centred on a Link's line (network-topology design choice 22): one every `spacing`
 * metres along the line, of `radius` times the ribbon's half width. The shader lights a bead only
 * where the line itself is lit, so a dashed Link stays dashed through its beads.
 */
export interface LinkBeads {
  /** The distance between bead centres, in metres; greater than 0. */
  readonly spacing: number;
  /** The bead radius as a multiple of the ribbon's half width; greater than 0. */
  readonly radius: number;
}

/** The appearance of the Links of a Link_Kind while the Reduced_Detail_Mode is inactive. */
export interface LinkAppearance {
  readonly id: string;
  /** The line style, a name that the Extension's three.js part turns into geometry and materials. */
  readonly lineStyle: string;
  /** Dash the Link when a connected Component reports this value of this field. */
  readonly downField?: DownField;
  /** The world width by a numeric field of the Link; absent for `LINK_RIBBON_WIDTH`. */
  readonly widthBy?: LinkWidthBy;
  /** The tier cue by the Equipment appearances at the Link's two ends; absent for none. */
  readonly tierCue?: LinkTierCue;
  /** Round beads along the line; absent for none. Dropped in the Reduced_Detail_Mode. */
  readonly beads?: LinkBeads;
}

/** The outline of an Overview_Map cell. */
export type OverviewOutline = "solid" | "double" | "dashed" | "dotted" | "thick";

/** The fill pattern of an Overview_Map cell. */
export type OverviewPattern =
  | "none"
  | "diagonal-hatch"
  | "cross-hatch"
  | "dots"
  | "horizontal-lines";

/**
 * The shape and pattern of an Overview_Map cell, by which the Racks of one Rack_Kind differ from
 * those of every other Rack_Kind without colour (Requirement 3, criterion 10).
 */
export interface OverviewLook {
  readonly outline: OverviewOutline;
  readonly pattern: OverviewPattern;
}

/**
 * What a client part adds to an Overview_Map appearance for the Racks of its Rack_Kind in the 3D
 * hall (hall-polish design choice 4): the Rack_Frame tint. The top-cap band takes the outline and
 * pattern of the Overview_Map cell, so the hall and the map share one vocabulary.
 */
export interface RackLookSpec {
  /** The Rack_Frame tint under Base_Lighting, a `#rrggbb` colour. */
  readonly frameTint: string;
}

/** The Overview_Map appearance of the Racks of a Rack_Kind. */
export interface OverviewAppearance extends OverviewLook {
  readonly id: string;
  /** The Rack_Look of the Rack_Kind; absent for the plain frame tint. */
  readonly rackLook?: RackLookSpec;
}

// ---------------------------------------------------------------------------------------------
// The plain fallback
// ---------------------------------------------------------------------------------------------

/** A plain unit labelled with the Equipment_Kind name on front and rear (Requirement 1, criterion 11). */
export interface PlainUnit {
  readonly shape: "plain-unit";
  readonly statusLed: true;
  readonly label: FaceLabel;
}

/** A plain marker labelled with the Component_Kind name (Requirement 10, criterion 3). */
export interface PlainMarker {
  readonly shape: "plain-marker";
  readonly label: string;
}

/** A plain line labelled with the Link_Kind name in the Link's tooltip (Requirement 10, criterion 10). */
export interface PlainLine {
  readonly shape: "plain-line";
  readonly tooltipLabel: string;
}

/**
 * The look of the labelled Overview_Map cell. No registered Overview_Map appearance may take it,
 * so a Rack_Kind with an appearance also differs from every Rack_Kind drawn as a plain cell.
 */
export const PLAIN_OVERVIEW_LOOK: OverviewLook = { outline: "dotted", pattern: "none" };

/** An Overview_Map cell labelled with the Rack_Kind name (Requirement 3, criterion 19). */
export interface PlainOverviewCell extends OverviewLook {
  readonly shape: "labelled-cell";
  readonly label: string;
}

// ---------------------------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------------------------

/** The four tables of the registry, in the terms of the kinds whose identifiers key them. */
export type AppearanceCategory = "equipment" | "component" | "link" | "overview";

/** The appearances keyed by appearance identifier (design.md, "Appearance registry"). */
export interface AppearanceRegistry {
  equipment(id: string): EquipmentAppearance | undefined;
  component(id: string): ComponentAppearance | undefined;
  link(id: string): LinkAppearance | undefined;
  overview(id: string): OverviewAppearance | undefined;
}

/** The appearances that one Extension's client part provides, each list in its own order. */
export interface ClientAppearances {
  readonly equipment?: readonly EquipmentAppearance[];
  readonly component?: readonly ComponentAppearance[];
  readonly link?: readonly LinkAppearance[];
  readonly overview?: readonly OverviewAppearance[];
}

/**
 * The client part of one Extension: what the Rackwalk_Client draws for the Extension's kinds. The
 * Compute client part and every later Extension package's client part take this shape.
 */
export interface ClientExtensionPart {
  /** The Extension's name, as its Extension_Declaration states it. */
  readonly extension: string;
  readonly appearances: ClientAppearances;
  /** The Color_By_Modes that the part provides, in menu order; absent for none. */
  readonly colorByModes?: readonly ColorByModeRegistration[];
}

/** The Color_By_Modes that the core provides itself, so no client part may register them. */
export const CORE_COLOR_BY_MODES = Object.freeze(["none", "availability-zone"] as const);

/** A Color_By_Mode that a client part can register: any of `COLOR_BY_MODES` but the core ones. */
export type RegisteredColorByModeId = Exclude<ColorByModeId, (typeof CORE_COLOR_BY_MODES)[number]>;

/**
 * A Color_By_Mode that one Extension's client part registers (hall-polish design choice 6): the
 * Equipment appearances it colours, the field it reads, its scale, and the Capability_Set feature
 * without which it is not offered.
 */
export interface ColorByModeRegistration {
  readonly id: RegisteredColorByModeId;
  /** The label of the Color_By menu entry, such as "VM size". */
  readonly label: string;
  /** The Equipment appearance identifiers whose Equipment the mode colours. */
  readonly appearances: readonly string[];
  readonly field: string;
  readonly scale: QuantityScale;
  /** A Capability_Set feature the mode needs, such as `vm-activity` (Requirement 4, criterion 5). */
  readonly requiresFeature?: string;
}

/** A registered Color_By_Mode with the Extension whose client part registered it. */
export interface RegisteredColorByMode {
  readonly mode: ColorByModeRegistration;
  readonly extension: string;
}

/** A registry built by registration, which also tells which part registered each identifier. */
export interface ClientAppearanceRegistry extends AppearanceRegistry {
  /** The Extensions whose client parts are registered, in registration order. */
  readonly extensions: readonly string[];
  /** The Extension whose client part registered the identifier in the category, if any. */
  registeredBy(category: AppearanceCategory, id: string): string | undefined;
  /** The registered Color_By_Modes, in the order of the parts and of the modes within each part. */
  colorByModes(): readonly RegisteredColorByMode[];
}

/** A registration that was left out, with the reason. */
export type AppearanceConflict =
  | {
      /** A second client part for an Extension that already has one; the whole part is left out. */
      readonly type: "duplicate-part";
      readonly extension: string;
    }
  | {
      /** An identifier that is already registered in the category; the first registration stays. */
      readonly type: "duplicate-id";
      readonly category: AppearanceCategory;
      readonly id: string;
      readonly extension: string;
      readonly registeredBy: string;
    }
  | {
      /**
       * An Overview_Map appearance whose outline and pattern equal those of a registered one, or of
       * the plain cell (`registeredBy` absent), so its Rack_Kind would not differ from that other
       * one (Requirement 3, criterion 10).
       */
      readonly type: "same-overview-look";
      readonly id: string;
      readonly extension: string;
      readonly sameAs?: { readonly id: string; readonly registeredBy: string };
    }
  | {
      /**
       * A Component appearance whose state cue gives a value a symbol that is not a cue symbol
       * (`state-cues.ts`), so the Hall_Renderer has no glyph to draw for it; the appearance is left
       * out, reported once for each such value in the order the cue lists them.
       */
      readonly type: "unknown-cue-symbol";
      readonly id: string;
      readonly extension: string;
      readonly field: string;
      readonly value: string;
      readonly symbol: string;
    }
  | {
      /**
       * A Color_By_Mode whose identifier is not in `COLOR_BY_MODES`, or is one the core provides
       * (`none`, `availability-zone`); the mode is left out and the part's other registrations stay.
       */
      readonly type: "unknown-color-by-mode";
      readonly id: string;
      readonly extension: string;
    }
  | {
      /** A Color_By_Mode that is already registered; the first registration stays. */
      readonly type: "duplicate-color-by-mode";
      readonly id: string;
      readonly extension: string;
      readonly registeredBy: string;
    };

export interface RegistrationResult {
  readonly registry: ClientAppearanceRegistry;
  /** The registrations left out, in the order the part lists them; empty when none was. */
  readonly conflicts: readonly AppearanceConflict[];
}

interface Entry<A> {
  readonly appearance: A;
  readonly extension: string;
}

interface Tables {
  readonly equipment: ReadonlyMap<string, Entry<EquipmentAppearance>>;
  readonly component: ReadonlyMap<string, Entry<ComponentAppearance>>;
  readonly link: ReadonlyMap<string, Entry<LinkAppearance>>;
  readonly overview: ReadonlyMap<string, Entry<OverviewAppearance>>;
  readonly colorByModes: readonly RegisteredColorByMode[];
}

/** The tables behind each registry that this module built, reachable for `registerClientPart` only. */
const TABLES = new WeakMap<ClientAppearanceRegistry, Tables>();

function registryOf(tables: Tables, extensions: readonly string[]): ClientAppearanceRegistry {
  const registry: ClientAppearanceRegistry = Object.freeze({
    extensions: Object.freeze([...extensions]),
    equipment: (id: string) => tables.equipment.get(id)?.appearance,
    component: (id: string) => tables.component.get(id)?.appearance,
    link: (id: string) => tables.link.get(id)?.appearance,
    overview: (id: string) => tables.overview.get(id)?.appearance,
    registeredBy: (category: AppearanceCategory, id: string) => tables[category].get(id)?.extension,
    colorByModes: () => tables.colorByModes,
  });
  TABLES.set(registry, tables);
  return registry;
}

function tablesOf(registry: ClientAppearanceRegistry): Tables {
  const tables = TABLES.get(registry);
  if (tables === undefined) {
    throw new Error("registerClientPart takes a registry built by this module");
  }
  return tables;
}

/** The registry that provides no appearance. */
export const EMPTY_APPEARANCE_REGISTRY: ClientAppearanceRegistry = registryOf(
  {
    equipment: new Map(),
    component: new Map(),
    link: new Map(),
    overview: new Map(),
    colorByModes: Object.freeze([]),
  },
  [],
);

const REGISTRABLE_COLOR_BY_MODES: ReadonlySet<string> = new Set(
  COLOR_BY_MODES.filter((id) => !(CORE_COLOR_BY_MODES as readonly string[]).includes(id)),
);

/**
 * Adds a part's Color_By_Modes after the registered ones, leaving out and reporting each mode
 * whose identifier no client part may register and each that is already registered.
 */
function addColorByModes(
  registered: readonly RegisteredColorByMode[],
  modes: readonly ColorByModeRegistration[] | undefined,
  extension: string,
  conflicts: AppearanceConflict[],
): readonly RegisteredColorByMode[] {
  if (modes === undefined || modes.length === 0) {
    return registered;
  }
  const next = [...registered];
  for (const mode of modes) {
    const id: string = mode.id;
    const existing = next.find((entry) => entry.mode.id === id);
    if (!REGISTRABLE_COLOR_BY_MODES.has(id)) {
      conflicts.push({ type: "unknown-color-by-mode", id, extension });
    } else if (existing !== undefined) {
      conflicts.push({
        type: "duplicate-color-by-mode",
        id,
        extension,
        registeredBy: existing.extension,
      });
    } else {
      next.push(Object.freeze({ mode, extension }));
    }
  }
  return Object.freeze(next);
}

const sameLook = (a: OverviewLook, b: OverviewLook): boolean =>
  a.outline === b.outline && a.pattern === b.pattern;

/** Adds the entries of one category, reporting each identifier that is already registered. */
function addEntries<A extends { readonly id: string }>(
  category: AppearanceCategory,
  table: ReadonlyMap<string, Entry<A>>,
  appearances: readonly A[] | undefined,
  extension: string,
  conflicts: AppearanceConflict[],
  accept: (appearance: A, table: ReadonlyMap<string, Entry<A>>) => boolean = () => true,
): ReadonlyMap<string, Entry<A>> {
  if (appearances === undefined || appearances.length === 0) {
    return table;
  }
  const next = new Map(table);
  for (const appearance of appearances) {
    const existing = next.get(appearance.id);
    if (existing !== undefined) {
      conflicts.push({
        type: "duplicate-id",
        category,
        id: appearance.id,
        extension,
        registeredBy: existing.extension,
      });
    } else if (accept(appearance, next)) {
      next.set(appearance.id, { appearance, extension });
    }
  }
  return next;
}

/**
 * Registers one Extension's client part and returns the new registry; the given registry is not
 * changed. A second part for the same Extension is left out whole. Within a category, the first
 * registration of an identifier stays and each later one is reported. An Overview_Map appearance
 * that looks like a registered one, or like the plain cell, is left out and reported, so each
 * Rack_Kind with an appearance differs from every other Rack_Kind. A Component appearance whose
 * state cue names a symbol that is not a cue symbol is left out and reported, so its
 * Component_Kind is drawn as the plain marker. A Color_By_Mode whose identifier is not in
 * `COLOR_BY_MODES`, or is `none` or `availability-zone`, is left out as `unknown-color-by-mode`, and
 * one already registered is left out as `duplicate-color-by-mode`; the part's other registrations
 * stay (hall-polish design choice 6).
 */
export function registerClientPart(
  registry: ClientAppearanceRegistry,
  part: ClientExtensionPart,
): RegistrationResult {
  if (registry.extensions.includes(part.extension)) {
    return { registry, conflicts: [{ type: "duplicate-part", extension: part.extension }] };
  }
  const tables = tablesOf(registry);
  const conflicts: AppearanceConflict[] = [];
  const { extension, appearances } = part;
  const next: Tables = {
    equipment: addEntries(
      "equipment",
      tables.equipment,
      appearances.equipment,
      extension,
      conflicts,
    ),
    component: addEntries(
      "component",
      tables.component,
      appearances.component,
      extension,
      conflicts,
      (appearance) => {
        const cue = appearance.stateCue;
        if (cue === undefined) {
          return true;
        }
        let known = true;
        for (const [value, symbol] of Object.entries(cue.symbols)) {
          if (!isCueSymbol(symbol)) {
            conflicts.push({
              type: "unknown-cue-symbol",
              id: appearance.id,
              extension,
              field: cue.field,
              value,
              symbol,
            });
            known = false;
          }
        }
        return known;
      },
    ),
    link: addEntries("link", tables.link, appearances.link, extension, conflicts),
    overview: addEntries(
      "overview",
      tables.overview,
      appearances.overview,
      extension,
      conflicts,
      (appearance, table) => {
        if (sameLook(appearance, PLAIN_OVERVIEW_LOOK)) {
          conflicts.push({ type: "same-overview-look", id: appearance.id, extension });
          return false;
        }
        for (const [id, entry] of table) {
          if (sameLook(appearance, entry.appearance)) {
            conflicts.push({
              type: "same-overview-look",
              id: appearance.id,
              extension,
              sameAs: { id, registeredBy: entry.extension },
            });
            return false;
          }
        }
        return true;
      },
    ),
    colorByModes: addColorByModes(tables.colorByModes, part.colorByModes, extension, conflicts),
  };
  return { registry: registryOf(next, [...registry.extensions, extension]), conflicts };
}

/** Registers the client parts in order, starting from the empty registry. */
export function buildAppearanceRegistry(parts: readonly ClientExtensionPart[]): RegistrationResult {
  let registry = EMPTY_APPEARANCE_REGISTRY;
  const conflicts: AppearanceConflict[] = [];
  for (const part of parts) {
    const result = registerClientPart(registry, part);
    registry = result.registry;
    conflicts.push(...result.conflicts);
  }
  return { registry, conflicts };
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

interface CategoryTypes {
  equipment: {
    kind: Pick<EquipmentKindPublic, "name" | "appearanceId">;
    appearance: EquipmentAppearance;
    plain: PlainUnit;
  };
  component: {
    kind: Pick<ComponentKindPublic, "name" | "appearanceId">;
    appearance: ComponentAppearance;
    plain: PlainMarker;
  };
  link: {
    kind: Pick<LinkKindPublic, "name" | "appearanceId">;
    appearance: LinkAppearance;
    plain: PlainLine;
  };
  overview: {
    kind: Pick<RackKindPublic, "name" | "overviewAppearanceId">;
    appearance: OverviewAppearance;
    plain: PlainOverviewCell;
  };
}

/**
 * A kind to resolve: an Equipment_Kind, Component_Kind, or Link_Kind with its appearance
 * identifier, or a Rack_Kind (`overview`) with its Overview_Map appearance identifier.
 */
export type KindRef<C extends AppearanceCategory = AppearanceCategory> =
  C extends AppearanceCategory
    ? { readonly category: C; readonly kind: CategoryTypes[C]["kind"] }
    : never;

/** The resolution of a kind: its registered appearance, or else the plain fallback, never both. */
export type ResolvedAppearance<C extends AppearanceCategory = AppearanceCategory> =
  C extends AppearanceCategory
    ?
        | {
            readonly category: C;
            readonly kindName: KindName;
            readonly source: "appearance";
            readonly appearance: CategoryTypes[C]["appearance"];
          }
        | {
            readonly category: C;
            readonly kindName: KindName;
            readonly source: "plain";
            readonly plain: CategoryTypes[C]["plain"];
          }
    : never;

/** The plain fallback of a kind, labelled with the kind's name. */
export function plainFallback<C extends AppearanceCategory>(
  category: C,
  kindName: KindName,
): CategoryTypes[C]["plain"];
export function plainFallback(
  category: AppearanceCategory,
  kindName: KindName,
): PlainUnit | PlainMarker | PlainLine | PlainOverviewCell {
  switch (category) {
    case "equipment":
      return {
        shape: "plain-unit",
        statusLed: true,
        label: { text: kindName, faces: BOTH_FACES },
      };
    case "component":
      return { shape: "plain-marker", label: kindName };
    case "link":
      return { shape: "plain-line", tooltipLabel: kindName };
    case "overview":
      return { shape: "labelled-cell", label: kindName, ...PLAIN_OVERVIEW_LOOK };
  }
}

function lookup(ref: KindRef, registry: AppearanceRegistry) {
  switch (ref.category) {
    case "equipment":
      return registry.equipment(ref.kind.appearanceId);
    case "component":
      return registry.component(ref.kind.appearanceId);
    case "link":
      return registry.link(ref.kind.appearanceId);
    case "overview":
      return registry.overview(ref.kind.overviewAppearanceId);
  }
}

/**
 * The appearance that the registry provides for the kind's identifier, or else the kind's plain
 * fallback (Property 3).
 */
export function resolveAppearance<C extends AppearanceCategory>(
  ref: KindRef<C>,
  registry: AppearanceRegistry,
): ResolvedAppearance<C> {
  const { category, kind } = ref as KindRef;
  const appearance = lookup(ref as KindRef, registry);
  const resolved =
    appearance !== undefined
      ? { category, kindName: kind.name, source: "appearance" as const, appearance }
      : {
          category,
          kindName: kind.name,
          source: "plain" as const,
          plain: plainFallback(category, kind.name),
        };
  return resolved as ResolvedAppearance<C>;
}

// ---------------------------------------------------------------------------------------------
// Rack_Looks (hall-polish design choice 4; Requirement 1, criterion 2; Requirement 2, criteria 9, 10)
// ---------------------------------------------------------------------------------------------

/**
 * The Rack_Look of a Rack_Kind in the 3D hall: the Rack_Frame tint and the top-cap band, whose
 * outline and pattern are those of the Rack_Kind's Overview_Map cell. `source` is `plain` where
 * the frame tint is the plain one because no client part registers a Rack_Look for the kind.
 */
export interface RackLook {
  readonly kindName: KindName;
  readonly source: "appearance" | "plain";
  readonly frameTint: string;
  readonly band: OverviewLook;
}

/** The plain Rack_Look: the plain frame tint of `HALL_COLOURS` and the dotted outline of the plain cell. */
export const PLAIN_RACK_LOOK: Omit<RackLook, "kindName" | "source"> = Object.freeze({
  frameTint: HALL_COLOURS.rackFrame,
  band: PLAIN_OVERVIEW_LOOK,
});

/**
 * The Rack_Look of a Rack_Kind: the frame tint that the registered Overview_Map appearance's
 * `rackLook` gives and a band with that appearance's outline and pattern, or the plain Rack_Look
 * where the registry provides no Overview_Map appearance with a `rackLook`. A registered
 * Overview_Map appearance without a `rackLook` keeps its band, so the band always matches the
 * Overview_Map cell, and takes the plain frame tint.
 */
export function resolveRackLook(
  registry: AppearanceRegistry,
  rackKind: Pick<RackKindPublic, "name" | "overviewAppearanceId">,
): RackLook {
  const appearance = registry.overview(rackKind.overviewAppearanceId);
  if (appearance === undefined) {
    return { kindName: rackKind.name, source: "plain", ...PLAIN_RACK_LOOK };
  }
  const band: OverviewLook = { outline: appearance.outline, pattern: appearance.pattern };
  return appearance.rackLook === undefined
    ? { kindName: rackKind.name, source: "plain", frameTint: PLAIN_RACK_LOOK.frameTint, band }
    : {
        kindName: rackKind.name,
        source: "appearance",
        frameTint: appearance.rackLook.frameTint,
        band,
      };
}
