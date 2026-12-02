// The kind-free Color_By core (hall-polish design choice 6). Pure: no `three`, no DOM. This module
// names no kind and no field: the client part of each Extension registers its Color_By_Modes, with
// the Equipment appearances they colour, the field they read, and their scale (Requirement 1,
// criterion 3). The core provides the modes None and Availability_Zone itself.
//
// `stepPalette(n)` blends two blues in linear light, so the relative luminance rises strictly with
// the step (Requirement 4, criterion 8), from `STEP_PALETTE_ENDS.low` (luminance 0.082) to
// `STEP_PALETTE_ENDS.high` (0.314). Measured with `ciede2000` (a11y/colour.ts) over the blend at
// 201 points: at least 17.0 from each Health_State colour of `HEALTH_COLOURS`, the nearest being
// Unknown at the light end (Requirement 4, criterion 11). The low end keeps the face above the
// darkest frame front (luminance 0.0342) by more than 1.35:1.
//
// `AVAILABILITY_ZONE_TINTS` holds twelve tints in the face-luminance band of `HALL_COLOURS`
// (relative luminance 0.077 to 0.124, at most that of the plain unit face, 0.128), ordered so that consecutive
// tints lie far apart in hue. Measured with `ciede2000` (Requirement 4, criteria 11, 12):
//   - between each two tints at least 16.3 (the nearest pair is #0064b4 and #3c3cba);
//   - from the nearest Health_State colour: #066678 30.2 (Unknown), #c0005a 24.5 (Critical),
//     #007200 22.4 (Healthy), #900096 37.5 (Unknown), #8a5400 34.4 (Degraded), #0064b4 29.3
//     (Unknown), #c6001e 20.2 (Critical), #005a42 33.6 (Healthy), #7e5472 31.0 (Unknown),
//     #545436 34.9 (Healthy), #3c3cba 36.9 (Unknown), #724236 31.4 (Critical);
//   - from each neutral face colour (`unitFace`, `unitFaceAlternate`, `unitFacePlain`) at least
//     15.2, so a tinted face does not read as an uncoloured one.
//
// `offeredColorByModes` follows decisions item 49 (confirmed): a registered mode is offered only
// while the Extension whose client part registers it is enabled and the Capability_Set holds the
// feature it requires. `resolveColorBy` gives a stored mode exactly when it is offered, and None
// otherwise (Requirement 4, criterion 13).
import type { CapabilitySet, ColorByModeId, FieldValues } from "@rackwalk/contract";
import { relativeLuminance } from "../a11y/contrast.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import type {
  ClientAppearanceRegistry,
  ColorByModeRegistration,
  EquipmentAppearance,
} from "./appearances.js";
import { stepOf } from "./quantity.js";
import { fromLinearRgb, toLinearRgb } from "./shading.js";

/** The two ends of every quantity palette, low step first. */
export const STEP_PALETTE_ENDS = Object.freeze({ low: "#3848a4", high: "#7c94ea" } as const);

/** The largest palette that `stepPalette` gives. */
export const STEP_PALETTE_MAX = 256;

/** The tints of the Availability_Zone mode, reused in order beyond the twelfth zone. */
export const AVAILABILITY_ZONE_TINTS: readonly string[] = Object.freeze([
  "#066678",
  "#c0005a",
  "#007200",
  "#900096",
  "#8a5400",
  "#0064b4",
  "#c6001e",
  "#005a42",
  "#7e5472",
  "#545436",
  "#3c3cba",
  "#724236",
]);

function hex2(n: number): string {
  return n.toString(16).padStart(2, "0");
}

/** Raises the colour by one 8-bit unit in its lowest-weight channel that is not at 255. */
function nudgeUp(colour: string): string {
  const r = Number.parseInt(colour.slice(1, 3), 16);
  const g = Number.parseInt(colour.slice(3, 5), 16);
  const b = Number.parseInt(colour.slice(5, 7), 16);
  if (b < 255) return `#${hex2(r)}${hex2(g)}${hex2(b + 1)}`;
  if (r < 255) return `#${hex2(r + 1)}${hex2(g)}${hex2(b)}`;
  if (g < 255) return `#${hex2(r)}${hex2(g + 1)}${hex2(b)}`;
  throw new RangeError("stepPalette: no lighter colour");
}

/** The palettes already computed, since every Equipment item of a mode reads the same one. */
const paletteCache = new Map<number, readonly string[]>();

/**
 * The palette of a quantity with `n` steps, low step first: `n` opaque `#rrggbb` colours whose
 * relative luminance rises strictly (Requirement 4, criterion 8). `n` is a whole number from 1 to
 * `STEP_PALETTE_MAX`; anything else throws a `RangeError`.
 */
export function stepPalette(n: number): readonly string[] {
  if (!Number.isInteger(n) || n < 1 || n > STEP_PALETTE_MAX) {
    throw new RangeError(`stepPalette: n must be a whole number from 1 to ${STEP_PALETTE_MAX}`);
  }
  const cached = paletteCache.get(n);
  if (cached !== undefined) return cached;
  const low = toLinearRgb(STEP_PALETTE_ENDS.low);
  const high = toLinearRgb(STEP_PALETTE_ENDS.high);
  const palette: string[] = [];
  let previous = -1;
  for (let i = 0; i < n; i += 1) {
    const t = n === 1 ? 0 : i / (n - 1);
    let colour = fromLinearRgb({
      r: low.r + (high.r - low.r) * t,
      g: low.g + (high.g - low.g) * t,
      b: low.b + (high.b - low.b) * t,
    });
    // 8-bit rounding can tie two close steps; one unit more keeps the rise strict.
    while (relativeLuminance(colour) <= previous) colour = nudgeUp(colour);
    previous = relativeLuminance(colour);
    palette.push(colour);
  }
  const frozen = Object.freeze(palette);
  paletteCache.set(n, frozen);
  return frozen;
}

/** A Color_By_Mode as the Color_By menu offers it, in menu order. */
export interface OfferedColorByMode {
  readonly id: ColorByModeId;
  readonly label: string;
  /** The registration and its Extension, for a mode that a client part registers. */
  readonly registered?: { readonly mode: ColorByModeRegistration; readonly extension: string };
}

/** The core modes, offered in every Data_Hall (Requirement 4, criterion 4). */
export const CORE_OFFERED_MODES: readonly OfferedColorByMode[] = Object.freeze([
  { id: "none", label: "None" },
  { id: "availability-zone", label: "Availability zone" },
]);

/**
 * The Color_By_Modes offered in a Data_Hall: None, Availability_Zone, and each registered mode
 * whose client part's Extension is enabled (decisions item 49) and whose required feature, if any,
 * the Capability_Set of the Data_Hall's Cloud_Connection holds (Requirement 4, criteria 4, 5).
 */
export function offeredColorByModes(
  registry: Pick<ClientAppearanceRegistry, "colorByModes">,
  enabledExtensions: Iterable<string>,
  capabilitySet: CapabilitySet,
): readonly OfferedColorByMode[] {
  const enabled = new Set(enabledExtensions);
  const features = new Set<string>(capabilitySet);
  const offered: OfferedColorByMode[] = [...CORE_OFFERED_MODES];
  for (const { mode, extension } of registry.colorByModes()) {
    if (!enabled.has(extension)) continue;
    if (mode.requiresFeature !== undefined && !features.has(mode.requiresFeature)) continue;
    offered.push({ id: mode.id, label: mode.label, registered: { mode, extension } });
  }
  return offered;
}

/** The Color_By_Mode that applies in a Data_Hall. */
export type ResolvedColorBy =
  | { readonly kind: "none" }
  | { readonly kind: "availability-zone" }
  | {
      readonly kind: "quantity";
      readonly id: ColorByModeId;
      readonly mode: ColorByModeRegistration;
      readonly extension: string;
    };

const NONE: ResolvedColorBy = Object.freeze({ kind: "none" });

/**
 * The mode that applies for the stored identifier: the stored mode where the Data_Hall offers it,
 * and None otherwise (Requirement 4, criterion 13).
 */
export function resolveColorBy(
  stored: string | undefined,
  registry: Pick<ClientAppearanceRegistry, "colorByModes">,
  enabledExtensions: Iterable<string>,
  capabilitySet: CapabilitySet,
): ResolvedColorBy {
  if (stored === undefined) return NONE;
  return resolveOfferedColorBy(
    stored,
    offeredColorByModes(registry, enabledExtensions, capabilitySet),
  );
}

/** `resolveColorBy` over modes that `offeredColorByModes` already gave. */
export function resolveOfferedColorBy(
  stored: string | undefined,
  modes: readonly OfferedColorByMode[],
): ResolvedColorBy {
  if (stored === undefined) return NONE;
  const offered = modes.find((m) => m.id === stored);
  if (offered === undefined || offered.id === "none") return NONE;
  if (offered.registered === undefined) return { kind: "availability-zone" };
  return {
    kind: "quantity",
    id: offered.id,
    mode: offered.registered.mode,
    extension: offered.registered.extension,
  };
}

/**
 * The tint of each Availability_Zone of a Data_Hall's Rows: the zones in name order take the tints
 * of `AVAILABILITY_ZONE_TINTS` in order, reused from the first beyond the twelfth (Requirement 4,
 * criterion 12). A Row without an Availability_Zone takes no tint.
 */
export function availabilityZoneTints(
  rows: Iterable<{ readonly availabilityZone: string | null }>,
): ReadonlyMap<string, string> {
  const zones = new Set<string>();
  for (const row of rows) if (row.availabilityZone !== null) zones.add(row.availabilityZone);
  const sorted = [...zones].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const tints = new Map<string, string>();
  sorted.forEach((zone, i) => {
    tints.set(zone, AVAILABILITY_ZONE_TINTS[i % AVAILABILITY_ZONE_TINTS.length] as string);
  });
  return tints;
}

/** What `faceColourFor` reads of one Equipment item. */
export interface ColorByItem {
  /** The resolved Equipment appearance; absent for a plain unit. */
  readonly appearance?: EquipmentAppearance;
  /** The field values of the represented entity. */
  readonly fields?: FieldValues;
  /** The Availability_Zone of the Equipment item's Row, or null for a Row that holds none. */
  readonly availabilityZone: string | null;
  /** The neutral face colour; by default `unitFace`, or `unitFacePlain` for a plain unit. */
  readonly neutral?: string;
}

/**
 * The face colour of one Equipment item under the resolved mode (Requirement 4, criterion 6): the
 * palette colour of its step where the mode lists its resolved appearance and its field has a
 * value, the tint of its Row's zone in the Availability_Zone mode, and the neutral face colour
 * otherwise. A value of 0 counts as no value where the appearance's Quantity_Gauge of the same
 * field says so. Status_LEDs and Rack_Beacons never take this colour (Requirement 4, criterion 7).
 */
export function faceColourFor(
  resolved: ResolvedColorBy,
  item: ColorByItem,
  zoneTints: ReadonlyMap<string, string> = new Map(),
): string {
  const neutral =
    item.neutral ??
    (item.appearance !== undefined ? HALL_COLOURS.unitFace : HALL_COLOURS.unitFacePlain);
  switch (resolved.kind) {
    case "none":
      return neutral;
    case "availability-zone":
      return (item.availabilityZone !== null && zoneTints.get(item.availabilityZone)) || neutral;
    case "quantity": {
      const { appearance, fields } = item;
      const { mode } = resolved;
      if (appearance === undefined || !mode.appearances.includes(appearance.id)) return neutral;
      const value =
        fields !== undefined && Object.hasOwn(fields, mode.field) ? fields[mode.field] : undefined;
      const zeroIsNoValue =
        appearance.gauges?.find((g) => g.field === mode.field)?.zeroIsNoValue ?? false;
      const step = stepOf(mode.scale, value, zeroIsNoValue);
      if (step.kind === "no-value") return neutral;
      const palette = stepPalette(Math.min(step.steps + 1, STEP_PALETTE_MAX));
      return palette[Math.min(step.step, palette.length - 1)] as string;
    }
  }
}
