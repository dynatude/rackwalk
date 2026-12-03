// The Legend model (hall-polish tasks.md, task 22.1; design choice 17; Requirement 4, criterion 14;
// Requirement 12, criteria 2 to 6). Pure: no `three`, no DOM.
//
// `legendModel` builds the Legend entries from the same tables that the Hall_Renderer draws from,
// so the Legend cannot drift from the drawing and a new kind or appearance adds its entries with
// no change here:
// - the appearance registry, resolved per kind with `resolveAppearance`, `resolveRackLook`, and
//   `faceContentOf` (the face markers, the plain fallbacks, the state cues, the Link down-dash,
//   widths, tier cue, and beads, the Rack_Looks, and the Quantity_Gauges of the active Color_By_Mode);
// - `HEALTH_COLOURS`, `HEALTH_ICON_SHAPE` and `HEALTH_ICON`, and `LINK_HEALTH_PATTERNS`;
// - the state-cue glyph table `CUE_GLYPHS` and the Power_Indicator table `POWER_INDICATORS`;
// - the highlight style table of `highlight-instances.ts` (`SELECTED_STYLE`, `HOVER_STYLE`,
//   `FOCUS_STYLE`, `seeThroughStyle`, `CHANGE_PULSE_STYLE`, `associationStyle`, `SUMMARY_STYLE`);
// - `stepPalette`, `availabilityZoneTints`, and `AVAILABILITY_ZONE_TINTS` for the palette of the
//   active Color_By_Mode, with the value of each step from the registered mode's `QuantityScale`.
//
// One entry per cue, each with a text name (Requirement 12, criterion 6) and its sample, which
// holds the table entry itself, so `Legend.tsx` draws the sample from what the Hall_Renderer
// draws. Only the kinds of the given declarations, which are those of the enabled Extensions that
// the Data_Hall list names, are listed, and a plain fallback only where a declared kind takes it
// (Requirement 12, criterion 3). A kind name declared twice counts once, the first declaration
// winning, as in the renderer's kind indices.
//
// Choices made here:
// - A Health_State entry carries its Link pattern only where a declaration declares a Link_Kind,
//   because no Link can be drawn otherwise.
// - The Power_Indicator entries are listed where a declared Equipment_Kind shows the
//   Power_Indicator on a face (`faceContentOf(...).powerFaces`).
// - The quantity palette lists one entry per palette colour: step s takes colour s of
//   `stepPalette(min(steps + 1, STEP_PALETTE_MAX))`, and the last colour also covers every higher
//   step, as `faceColourFor` draws them. The neutral face of an item without a value follows.
// - The Availability_Zone palette names the zones of the given Rows in name order with their tints,
//   or, without Rows, the twelve tints by their order.
// - The Cold_Aisle and Hot_Aisle cues are always listed: they depend on no declaration.
// - The `block` group lists one Block_Mark per block of the open Data_Hall, in hall order, with
//   the tint of `blockTintOf` over the zone tints of the given Rows (design choice 34).
// - The gauges follow what is drawn: an appearance whose gauges have no drawn gauge area
//   (`gaugesDrawn`, the rule of `equipment-instances.ts`) lists none, and every gauge on the
//   mode's field is listed. The first takes `gauge:<appearance>:<field>`, the n-th from the second
//   on takes `gauge:<appearance>:<field>:<n>`, so each keeps a sample identifier of its own.
//
// The additions of 2026-12-03 (task 65.1; design choice 50; Requirement 46, criteria 1 and 2):
// - each face marker carries its Pattern_Zone tone (`patternTone`, else `KIND_TAG_PLATE_COLOUR`),
//   in which the Kind_Tag plate is painted, and its name places the Kind_Tag at the left of the
//   Pattern_Zone; a marker with `typeCode` states the Type_Code rule, not each provider type. The
//   Switch variants and the single and double Kind_Tag borders are these marker entries;
// - one `type-accent` entry with `TYPE_ACCENT_PALETTE` where a declared kind carries a Type_Accent;
// - the `pattern` group: each shape feature with a `legendName`, such as the ten flat patterns of
//   the Sealed_Units named by their Resource_Categories, once, with the kinds that draw it;
// - the `power` group: each Power_State symbol on the Power_Button cap with its Ring_Form from
//   `ringForm` and `ringColour`, Running once for each of the three Activity_Steps, the Pending
//   pulse with `PENDING_PULSE_LEVELS`;
// - the heavier Selected_Item highlight `SELECTED_HEAVY_STYLE`;
// - the `floor` group: the Free_Rack_Position outline and the Landing_Mark, from `floor-marks.ts`,
//   always listed, as the aisles are.
import {
  type ExtensionDeclarationPublic,
  type HealthState,
  type KindName,
  type PowerState,
  SEVERITY_ORDER,
} from "@rackwalk/contract";
import type { BlockPlacement } from "../geometry/place-hall.js";
import { POWER_INDICATORS, POWER_STATES, type PowerIndicator } from "../panels/panel-content.js";
import {
  type AppearanceRegistry,
  type FaceMarker,
  type LinkBeads,
  type OverviewOutline,
  type OverviewPattern,
  type PlainLine,
  type PlainMarker,
  type PlainUnit,
  type QuantityGauge,
  type QuantityScale,
  type RackLook,
  resolveAppearance,
  resolveRackLook,
  type ShapeFeature,
} from "../render-model/appearances.js";
import { BLOCK_OUTLINE_WIDTH } from "../render-model/block-marks.js";
import { type BlockTint, blockTintOf } from "../render-model/block-tint.js";
import {
  AVAILABILITY_ZONE_TINTS,
  availabilityZoneTints,
  type ResolvedColorBy,
  STEP_PALETTE_MAX,
  stepPalette,
} from "../render-model/color-by.js";
import { KIND_TAG_PLATE_COLOUR } from "../render-model/equipment-instances.js";
import { faceContentOf } from "../render-model/face-furniture.js";
import {
  FREE_RACK_OUTLINE_INSET,
  FREE_RACK_OUTLINE_WIDTH,
  LANDING_MARK_COLOUR,
  LANDING_MARK_INNER_RADIUS,
  LANDING_MARK_OUTER_RADIUS,
} from "../render-model/floor-marks.js";
import {
  HEALTH_ICON,
  HEALTH_ICON_SHAPE,
  type HealthIconShape,
} from "../render-model/health-icons.js";
import {
  associationStyle,
  CHANGE_PULSE_STYLE,
  FOCUS_STYLE,
  type HighlightStyle,
  HOVER_STYLE,
  SELECTED_HEAVY_STYLE,
  SELECTED_STYLE,
  SUMMARY_STYLE,
  seeThroughStyle,
} from "../render-model/highlight-instances.js";
import {
  LINK_DOWN_DASH,
  LINK_HEALTH_PATTERNS,
  LINK_MIN_PIXEL_WIDTH,
  LINK_TIER_SLEEVE,
  type LinkPattern,
  type LinkPatternName,
  PLAIN_LINE_PIXEL_WIDTH,
} from "../render-model/link-instances.js";
import {
  type ActivityStep,
  PENDING_PULSE_LEVELS,
  POWER_CAP_COLOURS,
  type RingForm,
  ringColour,
  ringForm,
} from "../render-model/power-button.js";
import { gaugesDrawn, stepsOf } from "../render-model/quantity.js";
import {
  CUE_GLYPHS,
  type CueGlyph,
  type CueSymbol,
  isCueSymbol,
} from "../render-model/state-cues.js";
import { GAUGE_OUTLINE_MIN_PIXELS } from "../render-model/text-size.js";
import { TYPE_ACCENT_PALETTE } from "../render-model/type-code.js";
import { zoneLabelText } from "../render-model/zone-label.js";
import { kindLabel } from "./overlay-text.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "./palette.js";
import { blockText } from "./position-readout-model.js";

/** The groups of the Legend, in the order that `legendModel` lists them. */
export const LEGEND_GROUPS = [
  "health",
  "equipment",
  "pattern",
  "power",
  "component",
  "link",
  "rack",
  "aisle",
  "block",
  "floor",
  "highlight",
  "gauge",
  "palette",
] as const;

export type LegendGroup = (typeof LEGEND_GROUPS)[number];

/** The table entry from which a Legend sample is drawn (see the file header). */
export type LegendSample =
  | {
      readonly kind: "health";
      readonly state: HealthState;
      readonly colour: string;
      readonly icon: HealthIconShape;
      /** The icon index that the instance buffers carry (`HEALTH_ICON`). */
      readonly iconIndex: number;
      /** The Link pattern; absent where no Link_Kind is declared. */
      readonly linkPattern?: LinkPattern;
    }
  | { readonly kind: "down-dash"; readonly dash: typeof LINK_DOWN_DASH }
  | {
      /** A face marker: its Kind_Tag at the left end of its Pattern_Zone (hall-polish Req 32). */
      readonly kind: "face-marker";
      readonly marker: FaceMarker;
      readonly plate: string;
      /** The Pattern_Zone tone, in which the Kind_Tag plate is painted (Req 32.4, 32.7). */
      readonly tone: string;
    }
  | {
      /** A flat pattern of the Pattern_Zone, such as one Resource_Category's (Req 33.2). */
      readonly kind: "flat-pattern";
      readonly feature: ShapeFeature;
      readonly plate: string;
      readonly tone: string;
    }
  | {
      /** The Type_Accent palette (Req 35.6, 35.7), without each provider type (Req 46.2). */
      readonly kind: "type-accent";
      readonly palette: readonly string[];
    }
  | { readonly kind: "plain-unit"; readonly plain: PlainUnit; readonly plate: string }
  | {
      /**
       * A Power_State symbol on the cap of the Power_Button with its Ring_Form (Req 36, 37): the
       * ring's colour, and for the Pending pulse its four levels.
       */
      readonly kind: "power";
      readonly indicator: PowerIndicator;
      readonly ring: RingForm;
      readonly ringColour: string;
      readonly pulse?: readonly string[];
      readonly cap: string;
    }
  | { readonly kind: "state-cue"; readonly symbol: CueSymbol; readonly glyph: CueGlyph }
  | { readonly kind: "plain-marker"; readonly plain: PlainMarker }
  | { readonly kind: "plain-line"; readonly plain: PlainLine; readonly pixelWidth: number }
  | { readonly kind: "link-width"; readonly width: number; readonly minPixels: number }
  | { readonly kind: "tier-cue"; readonly sleeve: typeof LINK_TIER_SLEEVE }
  | { readonly kind: "link-beads"; readonly beads: LinkBeads }
  | {
      readonly kind: "rack-look";
      readonly look: RackLook;
      /** The label of the plain Overview_Map cell; absent for a registered appearance. */
      readonly cellLabel?: string;
    }
  | {
      readonly kind: "aisle";
      readonly aisle: "cold" | "hot";
      readonly colour: string;
      readonly perforated: boolean;
    }
  | {
      /** A block's Block_Mark: its Block_Tint over the floor (design choice 34). */
      readonly kind: "block-mark";
      readonly tint: BlockTint;
      /** `BLOCK_OUTLINE_WIDTH`, the width of the floor outline strips, in metres. */
      readonly outlineWidth: number;
      /** The plain floor tile colour that the outline and the name lie on. */
      readonly floor: string;
    }
  | {
      /** The outline of a Free_Rack_Position on the floor (Req 44.5, 44.6). */
      readonly kind: "free-rack";
      readonly outline: string;
      readonly floor: string;
      /** The band's width and its inset from the footprint edge, in metres. */
      readonly width: number;
      readonly inset: number;
    }
  | {
      /** The Landing_Mark ring on the floor (Req 45.7). */
      readonly kind: "landing-mark";
      readonly colour: string;
      readonly floor: string;
      readonly innerRadius: number;
      readonly outerRadius: number;
    }
  | { readonly kind: "highlight"; readonly style: HighlightStyle }
  | {
      readonly kind: "gauge";
      readonly gauge: QuantityGauge;
      readonly steps: number;
      /** The least outline width while the gauge's Color_By_Mode is active (Req 4.9). */
      readonly outlinePixels: number;
    }
  | { readonly kind: "palette-step"; readonly colour: string };

/** One Legend entry: its group, a stable sample identifier, its text name, and its sample. */
export interface LegendEntry {
  readonly group: LegendGroup;
  readonly sampleId: string;
  readonly name: string;
  readonly sample: LegendSample;
}

/**
 * A Row as the Availability_Zone palette reads it: its zone, which picks the tint, and its
 * Zone_Label, which names the zone (hall-polish Requirement 41, criterion 7).
 */
export type LegendRow = { readonly availabilityZone: string | null; readonly zoneLabel: string };

/** A block of the open Data_Hall as the `block` group reads it. */
export type LegendBlock = Pick<BlockPlacement, "id" | "kind" | "availabilityZone" | "zoneLabel">;

// ---- Kinds -------------------------------------------------------------------------------------

/** The kinds of one category in declaration order, each name once, the first declaration winning. */
function declared<K extends { readonly name: KindName }>(
  decls: readonly ExtensionDeclarationPublic[],
  kindsOf: (decl: ExtensionDeclarationPublic) => readonly K[],
): K[] {
  const seen = new Set<KindName>();
  const out: K[] = [];
  for (const decl of decls) {
    for (const kind of kindsOf(decl)) {
      if (seen.has(kind.name)) continue;
      seen.add(kind.name);
      out.push(kind);
    }
  }
  return out;
}

/** The label of a declared field of any kind, or the field's name where none declares it. */
function fieldLabel(decls: readonly ExtensionDeclarationPublic[], field: string): string {
  for (const decl of decls) {
    for (const kind of [...decl.entityKinds, ...decl.componentKinds, ...decl.linkKinds]) {
      const found = kind.fields.find((f) => f.name === field);
      if (found !== undefined) return found.label;
    }
  }
  return field;
}

// ---- Words -------------------------------------------------------------------------------------

const PATTERN_WORDS: Readonly<Record<LinkPatternName, string>> = {
  solid: "solid",
  "long-dash": "long dashes",
  "dash-dot": "dash and dot",
  dotted: "dotted",
};

const OVERVIEW_PATTERN_WORDS: Readonly<Record<OverviewPattern, string>> = {
  none: "",
  "diagonal-hatch": "diagonal hatch",
  "cross-hatch": "cross hatch",
  dots: "dots",
  "horizontal-lines": "horizontal lines",
};

function overviewLookText(outline: OverviewOutline, pattern: OverviewPattern): string {
  const words = OVERVIEW_PATTERN_WORDS[pattern];
  return `${outline} outline${words === "" ? "" : `, ${words}`}`;
}

const MARKER_WORDS: Readonly<Record<FaceMarker["pattern"], string>> = {
  "plain-tag": "plain tag plate",
  "single-border-tag": "tag plate with a single border",
  "double-border-tag": "tag plate with a double border",
  "port-row-band": "band of port outlines",
  "dashed-port-row-band": "band of port outlines with dashed edges",
};

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

// ---- Step values -------------------------------------------------------------------------------

function trimmed(n: number): string {
  return String(Math.round(n * 100) / 100);
}

const BINARY_PREFIXES = ["", "Ki", "Mi", "Gi", "Ti", "Pi", "Ei"] as const;
const DECIMAL_PREFIXES = ["", "k", "M", "G", "T", "P", "E"] as const;

/** A value with a binary (1,024) or decimal (1,000) prefix, at most two decimals. */
function amountText(n: number, base: 1024 | 1000): string {
  if (!Number.isFinite(n)) return String(n);
  const prefixes = base === 1024 ? BINARY_PREFIXES : DECIMAL_PREFIXES;
  let value = n;
  let i = 0;
  while (Math.abs(value) >= base && i < prefixes.length - 1) {
    value /= base;
    i += 1;
  }
  return i === 0 ? trimmed(value) : `${trimmed(value)} ${prefixes[i]}`;
}

function valueText(scale: QuantityScale, n: number): string {
  switch (scale.kind) {
    case "percent":
      return `${trimmed(n)}%`;
    case "decade":
      return amountText(n, 1000);
    default:
      return amountText(n, 1024);
  }
}

/** The largest whole e with 10^e <= value, for a finite value above 0 (as `quantity.ts`). */
function floorLog10(value: number): number {
  let e = Math.floor(Math.log10(value));
  while (10 ** (e + 1) <= value) e += 1;
  while (10 ** e > value) e -= 1;
  return e;
}

/** The least value that `stepOf` places at step `s` or above, for `s` from 1 to `steps`. */
function stepLowerBound(scale: QuantityScale, s: number, steps: number): number {
  switch (scale.kind) {
    case "pips-log2":
      return 2 ** (s - 1);
    case "log2-range": {
      const span = scale.min > 0 && scale.max > scale.min ? Math.log2(scale.max / scale.min) : 0;
      if (s >= steps || !(span > 0)) return scale.max;
      return scale.min * 2 ** ((s * span) / steps);
    }
    case "percent":
      return s * scale.stepPoints;
    case "decade": {
      if (s <= 1 || !(scale.min > 0)) return scale.min;
      const e0 = floorLog10(scale.min);
      const e1 = scale.max > scale.min ? floorLog10(scale.max) : e0;
      if (e1 <= e0 || steps <= 1) return scale.min;
      return 10 ** (e0 + Math.ceil(((s - 1) * (e1 - e0)) / (steps - 1)));
    }
  }
}

/** The values of the steps `lo` to `hi` of `steps`, as text. */
function stepRangeText(scale: QuantityScale, lo: number, hi: number, steps: number): string {
  if (lo === 0 && hi >= steps) return "any value";
  if (lo === 0) return `below ${valueText(scale, stepLowerBound(scale, hi + 1, steps))}`;
  const from = valueText(scale, stepLowerBound(scale, lo, steps));
  if (hi >= steps) return `${from} or more`;
  return `${from} to below ${valueText(scale, stepLowerBound(scale, hi + 1, steps))}`;
}

// ---- The groups --------------------------------------------------------------------------------

function healthEntries(decls: readonly ExtensionDeclarationPublic[]): LegendEntry[] {
  const links = decls.some((decl) => decl.linkKinds.length > 0);
  return SEVERITY_ORDER.map((state): LegendEntry => {
    const icon = HEALTH_ICON_SHAPE[state];
    const pattern = LINK_HEALTH_PATTERNS[state];
    const base = {
      kind: "health" as const,
      state,
      colour: HEALTH_COLOURS[state],
      icon,
      iconIndex: HEALTH_ICON[state],
    };
    return {
      group: "health",
      sampleId: `health:${state}`,
      name: `${state}: ${icon} icon${links ? `, ${PATTERN_WORDS[pattern.name]} link` : ""}`,
      sample: links ? { ...base, linkPattern: pattern } : base,
    };
  });
}

/** The CPU utilization of each Activity_Step (hall-polish Requirement 37, criterion 7). */
const ACTIVITY_STEP_WORDS: Readonly<Record<ActivityStep, string>> = {
  1: "0 to 30%",
  2: "40 to 60%",
  3: "70 to 100%",
};

function ringWords(ring: RingForm): string {
  switch (ring.form) {
    case "Lit":
      return `ring lit at activity step ${ring.step} of 3, CPU ${ACTIVITY_STEP_WORDS[ring.step]}`;
    case "Dim":
      return "dim ring";
    case "Pending":
      return "ring that pulses";
  }
}

/** The Power_Button entries: each Power_State symbol on the cap with its Ring_Form (Req 46.1). */
function powerEntries(): LegendEntry[] {
  const entry = (sampleId: string, state: PowerState, step: ActivityStep): LegendEntry => {
    const indicator = POWER_INDICATORS[state];
    const ring = ringForm(state, step);
    return {
      group: "power",
      sampleId,
      name: `Power button, ${indicator.label}: "${indicator.symbol}" on the cap, ${ringWords(ring)}`,
      sample: {
        kind: "power",
        indicator,
        ring,
        ringColour: ringColour(ring),
        ...(ring.form === "Pending" ? { pulse: PENDING_PULSE_LEVELS } : {}),
        cap: POWER_CAP_COLOURS.cap,
      },
    };
  };
  return POWER_STATES.flatMap((state) =>
    state === "Running"
      ? ([1, 2, 3] as const).map((step) => entry(`power:${state}:${step}`, state, step))
      : [entry(`power:${state}`, state, 1)],
  );
}

/** The Pattern_Zone tone of an Equipment appearance, the colour of its Kind_Tag plates. */
function patternToneOf(content: ReturnType<typeof faceContentOf>): string {
  const appearance =
    content.appearance.source === "appearance" ? content.appearance.appearance : undefined;
  return appearance?.patternTone ?? KIND_TAG_PLATE_COLOUR;
}

/** The words that name a marker and its place: the Kind_Tag at the left of the Pattern_Zone. */
function markerWords(decls: readonly ExtensionDeclarationPublic[], marker: FaceMarker): string {
  const words = `"${marker.text}" with a ${MARKER_WORDS[marker.pattern]} at the left of the pattern zone`;
  if (marker.typeCode === undefined) return words;
  // The Type_Code rule, without each provider type (Requirement 46, criterion 2).
  return `${words}; where it reports a ${fieldLabel(decls, marker.typeCode.field)}, the letters are its type code, one to four letters and digits for each type`;
}

function equipmentEntries(
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
): { equipment: LegendEntry[]; pattern: LegendEntry[]; power: LegendEntry[] } {
  const equipment: LegendEntry[] = [];
  let powerShown = false;
  const accentKinds: string[] = [];
  const patterns = new Map<
    string,
    { feature: ShapeFeature; legendName: string; plate: string; tone: string; kinds: string[] }
  >();
  for (const kind of declared(decls, (d) => d.equipmentKinds)) {
    const content = faceContentOf(kind.name, decls, registry);
    const label = kindLabel(kind.name);
    const tone = patternToneOf(content);
    if (content.appearance.source === "plain") {
      equipment.push({
        group: "equipment",
        sampleId: `plain-unit:${kind.name}`,
        name: `${label}: plain unit labelled with its kind name`,
        sample: {
          kind: "plain-unit",
          plain: content.appearance.plain,
          plate: content.plateColour,
        },
      });
    }
    if (content.marker !== undefined) {
      equipment.push({
        group: "equipment",
        sampleId: `marker:${kind.name}`,
        name: `${label}: ${markerWords(decls, content.marker)}`,
        sample: { kind: "face-marker", marker: content.marker, plate: content.plateColour, tone },
      });
    }
    // Each marker variant is its own entry with its field condition (network-topology design
    // choice 21).
    for (const variant of content.markerVariants) {
      const { marker } = variant;
      const values = variant.values.map((v) => `"${v}"`).join(" or ");
      equipment.push({
        group: "equipment",
        sampleId: `marker:${kind.name}:${variant.name}`,
        name: `${label} whose ${variant.field} is ${values}: ${markerWords(decls, marker)}`,
        sample: { kind: "face-marker", marker, plate: content.plateColour, tone },
      });
    }
    if (content.powerFaces.length > 0) powerShown = true;
    if (content.typeAccent) accentKinds.push(label);
    // The flat patterns that the appearance names for the Legend: those of its shape variants,
    // then its own, each pattern once (Requirement 46, criterion 1).
    if (content.appearance.source === "appearance") {
      const appearance = content.appearance.appearance;
      const features = [
        ...(appearance.shapeVariants ?? []).flatMap((v) => v.features),
        ...(appearance.features ?? []),
      ];
      for (const feature of features) {
        if (feature.legendName === undefined) continue;
        const known = patterns.get(feature.name);
        if (known === undefined) {
          patterns.set(feature.name, {
            feature,
            legendName: feature.legendName,
            plate: content.plateColour,
            tone,
            kinds: [label],
          });
        } else if (!known.kinds.includes(label)) {
          known.kinds.push(label);
        }
      }
    }
  }
  // The Type_Accent palette with one line, not each provider type (Requirement 46, criteria 1, 2).
  if (accentKinds.length > 0) {
    equipment.push({
      group: "equipment",
      sampleId: "type-accent",
      name: `Type accent on the left rack ear of ${accentKinds.join(" and ")}: one colour means one provider type or one name stem`,
      sample: { kind: "type-accent", palette: TYPE_ACCENT_PALETTE },
    });
  }
  const pattern: LegendEntry[] = [...patterns.values()].map((p) => ({
    group: "pattern",
    sampleId: `pattern:${p.feature.name}`,
    name: `${p.legendName}: flat pattern in the pattern zone of ${p.kinds.join(" and ")}`,
    sample: { kind: "flat-pattern", feature: p.feature, plate: p.plate, tone: p.tone },
  }));
  return { equipment, pattern, power: powerShown ? powerEntries() : [] };
}

function componentEntries(
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
): LegendEntry[] {
  const entries: LegendEntry[] = [];
  for (const kind of declared(decls, (d) => d.componentKinds)) {
    const resolved = resolveAppearance({ category: "component", kind }, registry);
    const label = kindLabel(kind.name);
    if (resolved.source === "plain") {
      entries.push({
        group: "component",
        sampleId: `plain-marker:${kind.name}`,
        name: `${label}: plain marker labelled with its kind name`,
        sample: { kind: "plain-marker", plain: resolved.plain },
      });
      continue;
    }
    const cue = resolved.appearance.stateCue;
    if (cue === undefined) continue;
    const field = fieldLabel(decls, cue.field);
    for (const [value, symbol] of Object.entries(cue.symbols)) {
      if (!isCueSymbol(symbol)) continue;
      entries.push({
        group: "component",
        sampleId: `state-cue:${kind.name}:${value}`,
        name: `${label}: ${field} ${value}`,
        sample: { kind: "state-cue", symbol, glyph: CUE_GLYPHS[symbol] },
      });
    }
  }
  return entries;
}

function linkEntries(
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
): LegendEntry[] {
  const entries: LegendEntry[] = [];
  const equipmentKinds = declared(decls, (d) => d.equipmentKinds);
  for (const kind of declared(decls, (d) => d.linkKinds)) {
    const resolved = resolveAppearance({ category: "link", kind }, registry);
    const label = kindLabel(kind.name);
    if (resolved.source === "plain") {
      entries.push({
        group: "link",
        sampleId: `plain-line:${kind.name}`,
        name: `${label}: plain line, named in its tooltip`,
        sample: { kind: "plain-line", plain: resolved.plain, pixelWidth: PLAIN_LINE_PIXEL_WIDTH },
      });
      continue;
    }
    const { downField, widthBy, tierCue, beads } = resolved.appearance;
    if (downField !== undefined) {
      entries.push({
        group: "link",
        sampleId: `down-dash:${kind.name}`,
        name: `${label}: dashed where a connected component reports ${fieldLabel(decls, downField.field)} ${String(downField.value)}`,
        sample: { kind: "down-dash", dash: LINK_DOWN_DASH },
      });
    }
    if (widthBy !== undefined) {
      const field = fieldLabel(decls, widthBy.field);
      const width = (id: string, name: string, w: number): LegendEntry => ({
        group: "link",
        sampleId: `link-width:${kind.name}:${id}`,
        name: `${label}: ${name}`,
        sample: { kind: "link-width", width: w, minPixels: LINK_MIN_PIXEL_WIDTH },
      });
      widthBy.steps.forEach((step, i) => {
        entries.push(width(String(i), `${field} up to ${trimmed(step.upTo)}`, step.width));
      });
      const last = widthBy.steps.at(-1);
      entries.push(
        width(
          "above",
          last === undefined ? `${field} reported` : `${field} above ${trimmed(last.upTo)}`,
          widthBy.above,
        ),
      );
      entries.push(width("missing", `${field} not reported`, widthBy.missing));
    }
    if (tierCue !== undefined) {
      const ends = equipmentKinds
        .filter((k) => tierCue.betweenEquipment.includes(k.appearanceId))
        .map((k) => kindLabel(k.name));
      if (ends.length > 0) {
        entries.push({
          group: "link",
          sampleId: `tier-cue:${kind.name}`,
          name: `${label}: sleeve bands where both ends are ${ends.join(" or ")}`,
          sample: { kind: "tier-cue", sleeve: LINK_TIER_SLEEVE },
        });
      }
    }
    // The beads (network-topology design choice 22).
    if (beads !== undefined) {
      entries.push({
        group: "link",
        sampleId: `link-beads:${kind.name}`,
        name: `${label}: round beads along the line`,
        sample: { kind: "link-beads", beads },
      });
    }
  }
  return entries;
}

function rackEntries(
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
): LegendEntry[] {
  return declared(decls, (d) => d.rackKinds).map((kind): LegendEntry => {
    const look = resolveRackLook(registry, kind);
    const cell = resolveAppearance({ category: "overview", kind }, registry);
    const label = kindLabel(kind.name);
    const plainCell = cell.source === "plain" ? cell.plain.label : undefined;
    return {
      group: "rack",
      sampleId: `rack:${kind.name}`,
      name: `${label}: ${overviewLookText(look.band.outline, look.band.pattern)}${
        plainCell === undefined ? "" : ", labelled with its kind name"
      }`,
      sample:
        plainCell === undefined
          ? { kind: "rack-look", look }
          : { kind: "rack-look", look, cellLabel: plainCell },
    };
  });
}

const AISLE_ENTRIES: readonly LegendEntry[] = Object.freeze([
  {
    group: "aisle",
    sampleId: "aisle:cold",
    name: "Cold aisle: cool floor with perforated tiles",
    sample: { kind: "aisle", aisle: "cold", colour: HALL_COLOURS.coldAisle, perforated: true },
  },
  {
    group: "aisle",
    sampleId: "aisle:hot",
    name: "Hot aisle: warm floor with plain tiles",
    sample: { kind: "aisle", aisle: "hot", colour: HALL_COLOURS.hotAisle, perforated: false },
  },
]);

/** The floor marks of Requirements 44 and 45, which depend on no declaration. */
const FLOOR_ENTRIES: readonly LegendEntry[] = Object.freeze([
  {
    group: "floor",
    sampleId: "floor:free-rack-position",
    name: "Free rack position: thin outline on the floor where a rack can still be placed",
    sample: {
      kind: "free-rack",
      outline: HALL_COLOURS.freeRackOutline,
      floor: HALL_COLOURS.floorTile,
      width: FREE_RACK_OUTLINE_WIDTH,
      inset: FREE_RACK_OUTLINE_INSET,
    },
  },
  {
    group: "floor",
    sampleId: "floor:landing-mark",
    name: "Landing mark: ring on the floor where a click ends the walk",
    sample: {
      kind: "landing-mark",
      colour: LANDING_MARK_COLOUR,
      floor: HALL_COLOURS.floorTile,
      innerRadius: LANDING_MARK_INNER_RADIUS,
      outerRadius: LANDING_MARK_OUTER_RADIUS,
    },
  },
]);

/**
 * One Block_Mark entry per block, in hall order, with the Block_Tint that the floor, the Rack
 * tops, and the Overview_Map draw from (design choice 34). The zone tints come from the Rows, as
 * `blockTints` reads them.
 */
function blockEntries(
  blocks: readonly LegendBlock[] | undefined,
  rows: readonly LegendRow[],
): LegendEntry[] {
  if (blocks === undefined || blocks.length === 0) return [];
  const zoneTints = availabilityZoneTints(rows);
  return blocks.map((block): LegendEntry => {
    const tint = blockTintOf(block, zoneTints);
    const regional = block.kind === "regional" || block.availabilityZone === null;
    return {
      group: "block",
      sampleId: `block:${block.id}`,
      name: `${blockText(block)}: outline and name on the floor in ${
        regional ? "neutral grey" : "this tint"
      }, and the tops of its racks seen from above`,
      sample: {
        kind: "block-mark",
        tint,
        outlineWidth: BLOCK_OUTLINE_WIDTH,
        floor: HALL_COLOURS.floorTile,
      },
    };
  });
}

function highlightEntries(decls: readonly ExtensionDeclarationPublic[]): LegendEntry[] {
  const entry = (id: string, name: string, style: HighlightStyle): LegendEntry => ({
    group: "highlight",
    sampleId: `highlight:${id}`,
    name,
    sample: { kind: "highlight", style },
  });
  const entries: LegendEntry[] = [
    entry("selected", "Selected item: solid outline", SELECTED_STYLE),
    entry(
      "selected-heavy",
      "Selected item with keyboard focus: heavier solid outline",
      SELECTED_HEAVY_STYLE,
    ),
    entry("hover", "Under the pointer: thin solid outline", HOVER_STYLE),
    entry("focus", "Keyboard focus: wide solid outline", FOCUS_STYLE),
    entry(
      "see-through",
      "Highlighted item behind a rack: long dashes",
      seeThroughStyle(SELECTED_STYLE),
    ),
    entry("change-pulse", "Just changed: dotted outline that grows", CHANGE_PULSE_STYLE),
  ];
  // The ranks of `indexKinds` in `highlight-instances.ts`: each declaration's Association_Kinds,
  // then its Link_Kinds, each name of a category once.
  const seen = new Set<string>();
  for (const decl of decls) {
    for (const [category, kinds] of [
      ["association", decl.associationKinds],
      ["link", decl.linkKinds],
    ] as const) {
      for (const kind of kinds) {
        const id = `${category}:${kind.name}`;
        if (seen.has(id)) continue;
        const rank = seen.size;
        seen.add(id);
        const dashes = rank + 1;
        const verb = category === "association" ? "Associated through" : "Connected through";
        entries.push(
          entry(
            `association:${id}`,
            `${verb} ${kindLabel(kind.name)}: groups of ${dashes} ${dashes === 1 ? "dash" : "dashes"}`,
            associationStyle(rank),
          ),
        );
      }
    }
  }
  entries.push(entry("summary", "Picked in the health summary: corner brackets", SUMMARY_STYLE));
  return entries;
}

function gaugeEntries(
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
  colorBy: ResolvedColorBy,
): LegendEntry[] {
  if (colorBy.kind !== "quantity") return [];
  const { mode } = colorBy;
  const entries: LegendEntry[] = [];
  const seen = new Set<string>();
  for (const kind of declared(decls, (d) => d.equipmentKinds)) {
    const resolved = resolveAppearance({ category: "equipment", kind }, registry);
    if (resolved.source !== "appearance") continue;
    const appearance = resolved.appearance;
    // An appearance shared by several kinds is listed once, under the first kind.
    if (seen.has(appearance.id)) continue;
    seen.add(appearance.id);
    if (!mode.appearances.includes(appearance.id) || !gaugesDrawn(appearance)) continue;
    let onField = 0;
    for (const gauge of appearance.gauges ?? []) {
      if (gauge.field !== mode.field) continue;
      onField += 1;
      const base = `gauge:${appearance.id}:${gauge.field}`;
      entries.push({
        group: "gauge",
        sampleId: onField === 1 ? base : `${base}:${onField}`,
        name: `${kindLabel(kind.name)}: ${gauge.label} gauge, outlined while coloured by ${mode.label}`,
        sample: {
          kind: "gauge",
          gauge,
          steps: stepsOf(gauge.scale),
          outlinePixels: GAUGE_OUTLINE_MIN_PIXELS,
        },
      });
    }
  }
  return entries;
}

function paletteEntries(
  colorBy: ResolvedColorBy,
  rows: Iterable<LegendRow> | undefined,
): LegendEntry[] {
  const step = (id: string, name: string, colour: string): LegendEntry => ({
    group: "palette",
    sampleId: `palette:${id}`,
    name,
    sample: { kind: "palette-step", colour },
  });
  switch (colorBy.kind) {
    case "none":
      return [];
    case "availability-zone": {
      const tints = availabilityZoneTints(rows ?? []);
      const labels = new Map<string, string>();
      for (const row of rows ?? []) {
        if (row.availabilityZone !== null) labels.set(row.availabilityZone, row.zoneLabel);
      }
      const entries =
        tints.size > 0
          ? [...tints].map(([zone, tint]) =>
              step(
                `zone:${zone}`,
                zoneLabelText(labels.get(zone) ?? zone, "Availability zone"),
                tint,
              ),
            )
          : AVAILABILITY_ZONE_TINTS.map((tint, i) =>
              step(
                `tint:${i}`,
                `The ${ordinal(i + 1)} availability zone by name, and every ${ordinal(AVAILABILITY_ZONE_TINTS.length)} after it`,
                tint,
              ),
            );
      entries.push(step("neutral", "Row without an availability zone", HALL_COLOURS.unitFace));
      return entries;
    }
    case "quantity": {
      const { mode } = colorBy;
      const steps = stepsOf(mode.scale);
      const palette = stepPalette(Math.min(steps + 1, STEP_PALETTE_MAX));
      const entries = palette.map((colour, c) => {
        const hi = c === palette.length - 1 ? steps : c;
        return step(String(c), `${mode.label}: ${stepRangeText(mode.scale, c, hi, steps)}`, colour);
      });
      entries.push(
        step(
          "neutral",
          `${mode.label}: no value, or not coloured by this mode`,
          HALL_COLOURS.unitFace,
        ),
      );
      return entries;
    }
  }
}

/**
 * The Legend entries for the declarations of the enabled Extensions, the appearance registry, and
 * the active Color_By_Mode, in the order of `LEGEND_GROUPS`; see the file header. `rows` are the
 * Rows of the open Data_Hall, which name the zones of the Availability_Zone palette and the zone
 * tints of the blocks; `blocks` are its blocks in hall order, one `block` entry each.
 */
export function legendModel(
  decls: readonly ExtensionDeclarationPublic[],
  registry: AppearanceRegistry,
  colorBy: ResolvedColorBy,
  rows?: Iterable<LegendRow>,
  blocks?: readonly LegendBlock[],
): LegendEntry[] {
  const rowList = rows === undefined ? undefined : [...rows];
  const { equipment, pattern, power } = equipmentEntries(decls, registry);
  return [
    ...healthEntries(decls),
    ...equipment,
    ...pattern,
    ...power,
    ...componentEntries(decls, registry),
    ...linkEntries(decls, registry),
    ...rackEntries(decls, registry),
    ...AISLE_ENTRIES,
    ...blockEntries(blocks, rowList ?? []),
    ...FLOOR_ENTRIES,
    ...highlightEntries(decls),
    ...gaugeEntries(decls, registry, colorBy),
    ...paletteEntries(colorBy, rowList),
  ];
}
