// The dimming of the Dimmed_Items of an active Filter (hall-polish design choice 15; Requirement
// 14, criteria 2 and 3; decisions item 52). Pure: no `three`, no DOM.
//
// A Dimmed_Item keeps its hue: its linear RGB is scaled by one factor k, `dimFactor` of
// `shading.ts`, which brings its luminance Y to Y_f + 0.35 × (Y − Y_f), where Y_f is the
// luminance of the front of the Rack_Frame of its Rack (the frame tint of its Rack_Look under the
// front face shade of 1). `dimFactorOfLinear` clamps k so that no linear channel exceeds 1, as
// `dimFactor` asks of its callers. The renderer layers write k into a per-instance attribute that
// their shaders multiply the colour by, before the fog; texts take `dimColour`, the scaled colour.
//
// `Dimming` is what the store derives from the Filter (`filterDimming` in
// `../selection/filter.ts`), and `DimSource` adds the frame tint of each Equipment item's Rack,
// which a layer resolves from its geometry and its Rack_Looks (`dimSourceOf`).
import type { EntityKey, RackId } from "@rackwalk/contract";
import type { HallGeometry } from "../geometry/place-hall.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import { dimFactor, fromLinearRgb, type LinearRgb, toLinearRgb } from "./shading.js";
import type { RackLookOf } from "./static-hall.js";

/** The Dimmed_Items of the active Filter, as the store derives them. */
export interface Dimming {
  /** Whether a Filter is active. */
  readonly active: boolean;
  /** The Equipment items of the current Data_Hall that the Filter does not match. */
  readonly dimmed: ReadonlySet<EntityKey>;
  /** The Racks that hold at least one matching Equipment item (Req 14.3, 14.7). */
  readonly matchingRacks: ReadonlySet<RackId>;
  /** The count of the matching Equipment items (Req 14.6). */
  readonly matching: number;
}

/** No Filter is active: nothing is dimmed. */
export const NO_DIMMING: Dimming = Object.freeze({
  active: false,
  dimmed: new Set<EntityKey>(),
  matchingRacks: new Set<RackId>(),
  matching: 0,
});

/** A `Dimming` with the frame tint of each Equipment item's Rack. */
export interface DimSource extends Dimming {
  /** The Rack_Frame tint of the Rack that holds the Equipment item. */
  frameTintOf(entityKey: EntityKey): string;
}

/**
 * The `DimSource` of `dimming` over `geometry`, with the Rack_Looks of `rackLookOf`. Its
 * `frameTintOf` resolves the frame tint whether or not a Filter is active, so the Overhead_View dim
 * (`OverheadDim.frameTintOf`, hall-polish Req 28.15) can take it with `NO_DIMMING`.
 */
export function dimSourceOf(
  dimming: Dimming,
  geometry: Pick<HallGeometry, "equipment" | "racks">,
  rackLookOf: RackLookOf,
): DimSource {
  return {
    ...dimming,
    frameTintOf: (entityKey) => {
      const rack = geometry.equipment.get(entityKey)?.rack;
      const kind = rack === undefined ? undefined : geometry.racks.get(rack)?.rackKind;
      return kind === undefined ? HALL_COLOURS.rackFrame : rackLookOf(kind).frameTint;
    },
  };
}

/** Whether the Equipment item is a Dimmed_Item of `dim`. */
export function isDimmed(dim: Dimming | undefined, entityKey: EntityKey): boolean {
  return dim?.active === true && dim.dimmed.has(entityKey);
}

/** The relative luminance of linear RGB. */
export function linearLuminance(c: LinearRgb): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

const frameLuminances = new Map<string, number>();

/** The luminance of the front of a Rack_Frame of the tint (front face shade 1). */
export function frameFrontLuminance(frameTint: string): number {
  let y = frameLuminances.get(frameTint);
  if (y === undefined) {
    y = linearLuminance(toLinearRgb(frameTint));
    frameLuminances.set(frameTint, y);
  }
  return y;
}

/**
 * The dim factor of linear RGB against the frame front luminance `frameY`: `dimFactor`, clamped
 * so that no linear channel exceeds 1.
 */
export function dimFactorOfLinear(c: LinearRgb, frameY: number): number {
  const max = Math.max(c.r, c.g, c.b);
  const y = Math.min(1, Math.max(0, linearLuminance(c)));
  const k = dimFactor(y, Math.min(1, Math.max(0, frameY)));
  return max > 0 ? Math.min(k, 1 / max) : k;
}

const factors = new Map<string, number>();

/** The clamped dim factor of an opaque `#rrggbb` colour on a Rack of the frame tint. */
export function dimFactorOf(colour: string, frameTint: string): number {
  const key = `${colour}|${frameTint}`;
  let k = factors.get(key);
  if (k === undefined) {
    k = dimFactorOfLinear(toLinearRgb(colour), frameFrontLuminance(frameTint));
    factors.set(key, k);
  }
  return k;
}

/** The colour scaled by its clamped dim factor, as `#rrggbb`, for the texts of a Dimmed_Item. */
export function dimColour(colour: string, frameTint: string): string {
  const k = dimFactorOf(colour, frameTint);
  const c = toLinearRgb(colour);
  return fromLinearRgb({ r: c.r * k, g: c.g * k, b: c.b * k });
}
