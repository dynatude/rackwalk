// The Block_Tints of the Zone_Blocks and the Regional_Block (hall-polish design choice 28;
// Requirement 28, criteria 1, 3, 5, 10 to 12, and 20). Pure: no `three`, no DOM.
//
// `deriveBlockTint` derives the three tones of a Block_Tint from the zone's Color_By tint.
// `ZONE_BLOCK_TINTS` and `REGIONAL_BLOCK_TINT` are its results over the plain frame tint and the
// frame tints of the registered Rack_Looks, written here as constants by the one-off script
// `test/support/generate-block-tints.ts`, so that no frame derives them.
//
// Figures of the generating run (2026-12-02), over the twelve zone rows and the Regional row, with
// the floor tile as drawn `#3b3f44` and the frame fronts `#283643`, `#3b313f`, `#3e3226`,
// `#1f3938`, and `#333435`:
// - `name`: CIELAB L* 90.7 to 95.1 and chroma 5.8 to 6.5 for the zone rows (Regional L* 94.8,
//   chroma 0); 20.5 to 20.6 from the nearest Health_State colour; 8.36 to 9.39:1 against the
//   floor, 7.07 to 8.08:1 against the `rackTop` tone as drawn, and 13.91 to 15.62:1 against the
//   Overview_Map background `SURFACES.panel`.
// - `rackTop`: as given L* 21.6 to 22.0 at chroma 5.5 to 6.2; as drawn L* 30.6 to 31.2 at chroma
//   6.5 to 7.9, 1.35 to 1.38:1 against the lightest frame front, and at least 34.8 from each Health_State
//   colour.
// - `outline`: as given L* 29.9 to 30.3 at chroma 5.7 to 6.4; as drawn L* 41.0 to 41.4 at chroma
//   7.1 to 8.0, 1.70 to 1.73:1 against the floor, and at least 24.0 from each Health_State colour.
// - Every zone tone, as given and as drawn, keeps a hue within 4.6 degrees of the zone tint's.

import { ciede2000, hueAngle, type Lab, labOf, labToHex } from "../a11y/colour.js";
import { contrastRatio } from "../a11y/contrast.js";
import type { BlockId } from "../geometry/blocks.js";
import type { BlockPlacement, HallGeometry } from "../geometry/place-hall.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import { AVAILABILITY_ZONE_TINTS, availabilityZoneTints } from "./color-by.js";
import { onScreenColour } from "./shading.js";

/** The three tones of one block, each a `#rrggbb` colour under Base_Lighting. */
export interface BlockTint {
  /** The floor outline of the block, drawn on the floor (a top face). */
  readonly outline: string;
  /** The Rack tops of the block in the Overhead_View (a top face). */
  readonly rackTop: string;
  /** Every block name, and the block outline on the Overview_Map; drawn unlit. */
  readonly name: string;
}

/** The CIELAB chroma of every zone tone; the Regional tones take 0. */
export const BLOCK_TINT_CHROMA = 6;

const STEP = 0.1;
const HEALTH_MARGIN = 20.5;
const NAME_CONTRAST = 4.5;
const RACK_TOP_CONTRAST = 1.35;
const OUTLINE_CONTRAST = 1.7;
const MIN_CHROMA = 4;
const MAX_CHROMA = 12;
const MAX_REGIONAL_CHROMA = 2;
const MAX_HUE_DIFFERENCE = 5;

const HEALTH_LABS: readonly Lab[] = Object.values(HEALTH_COLOURS).map(labOf);

function nearestHealth(hex: string): number {
  const lab = labOf(hex);
  return Math.min(...HEALTH_LABS.map((h) => ciede2000(lab, h)));
}

function hueDifference(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The chroma and hue rule for one colour: zone tones keep the hue, Regional tones stay grey. */
function keepsHue(hex: string, hue: number | null): boolean {
  const lab = labOf(hex);
  const chroma = Math.hypot(lab.a, lab.b);
  if (hue === null) return chroma <= MAX_REGIONAL_CHROMA;
  return (
    chroma >= MIN_CHROMA &&
    chroma < MAX_CHROMA &&
    hueDifference(hueAngle(lab), hue) <= MAX_HUE_DIFFERENCE
  );
}

/** The top shade of Base_Lighting, under which the floor and the Rack tops are drawn. */
function onTop(hex: string): string {
  return onScreenColour(hex, "py");
}

/**
 * The first in-gamut colour at chroma `chroma` and hue `hue`, scanning CIELAB L* upward from
 * `from` in steps of 0.1, that passes `test`.
 */
function scan(
  tone: keyof BlockTint,
  from: number,
  hue: number | null,
  test: (hex: string) => boolean,
): string {
  const chroma = hue === null ? 0 : BLOCK_TINT_CHROMA;
  const rad = ((hue ?? 0) * Math.PI) / 180;
  for (let step = 0; from + step * STEP <= 100; step += 1) {
    const L = Math.round((from + step * STEP) * 10) / 10;
    const hex = labToHex({ L, a: chroma * Math.cos(rad), b: chroma * Math.sin(rad) });
    if (hex !== null && test(hex)) return hex;
  }
  throw new RangeError(`no ${tone} tone passes for hue ${hue === null ? "none" : hue}`);
}

/**
 * The Block_Tint of a zone tint, or of the Regional_Block for null, over the frame tints of the
 * Rack_Looks that its Rack tops stand beside (design choice 28, "The derivation").
 */
export function deriveBlockTint(zoneTint: string | null, frameTints: readonly string[]): BlockTint {
  const hue = zoneTint === null ? null : hueAngle(labOf(zoneTint));
  const floor = onTop(HALL_COLOURS.floorTile);
  const fronts = frameTints.map((tint) => onScreenColour(tint, "pz"));
  const name = scan(
    "name",
    80,
    hue,
    (hex) =>
      keepsHue(hex, hue) &&
      nearestHealth(hex) >= HEALTH_MARGIN &&
      contrastRatio(hex, floor) >= NAME_CONTRAST,
  );
  const rackTop = scan("rackTop", 15, hue, (hex) => {
    const drawn = onTop(hex);
    return (
      keepsHue(hex, hue) &&
      keepsHue(drawn, hue) &&
      fronts.every((front) => contrastRatio(drawn, front) >= RACK_TOP_CONTRAST) &&
      nearestHealth(drawn) >= HEALTH_MARGIN &&
      contrastRatio(name, drawn) >= NAME_CONTRAST
    );
  });
  const outline = scan("outline", 20, hue, (hex) => {
    const drawn = onTop(hex);
    return (
      keepsHue(hex, hue) &&
      keepsHue(drawn, hue) &&
      contrastRatio(drawn, floor) >= OUTLINE_CONTRAST &&
      nearestHealth(drawn) >= HEALTH_MARGIN
    );
  });
  return { outline, rackTop, name };
}

/** `deriveBlockTint` of each tint of `AVAILABILITY_ZONE_TINTS`, index-aligned with it. */
export const ZONE_BLOCK_TINTS: readonly BlockTint[] = Object.freeze([
  { outline: "#3b494d", rackTop: "#29363a", name: "#e3f3f8" },
  { outline: "#514446", rackTop: "#3d3134", name: "#f1e1e4" },
  { outline: "#434940", rackTop: "#30362e", name: "#e3ebe0" },
  { outline: "#4d454c", rackTop: "#393239", name: "#f0e6f0" },
  { outline: "#4e463e", rackTop: "#3a332c", name: "#f0e5dc" },
  { outline: "#434750", rackTop: "#31343d", name: "#edf1fc" },
  { outline: "#504442", rackTop: "#3e3230", name: "#f1e1de" },
  { outline: "#3e4944", rackTop: "#2c3732", name: "#deede6" },
  { outline: "#4e444b", rackTop: "#3b3238", name: "#f1e5ed" },
  { outline: "#48483e", rackTop: "#35352c", name: "#e9e8dc" },
  { outline: "#48464f", rackTop: "#35333b", name: "#efebf7" },
  { outline: "#514441", rackTop: "#3d322f", name: "#f1e1dd" },
]);

/** `deriveBlockTint(null, …)`: the Block_Tint of the Regional_Block. */
export const REGIONAL_BLOCK_TINT: BlockTint = Object.freeze({
  outline: "#474747",
  rackTop: "#343434",
  name: "#f0f0f0",
});

/**
 * The Block_Tint of a block: the entry of `ZONE_BLOCK_TINTS` at the index in
 * `AVAILABILITY_ZONE_TINTS` of the tint that `zoneTints` gives the block's zone, or
 * `REGIONAL_BLOCK_TINT` for the Regional_Block. Throws a `RangeError` for a tint outside the table
 * (Error Handling, "Block faults").
 */
export function blockTintOf(
  block: Pick<BlockPlacement, "kind" | "availabilityZone">,
  zoneTints: ReadonlyMap<string, string>,
): BlockTint {
  if (block.kind === "regional" || block.availabilityZone === null) return REGIONAL_BLOCK_TINT;
  const tint = zoneTints.get(block.availabilityZone);
  const index = tint === undefined ? -1 : AVAILABILITY_ZONE_TINTS.indexOf(tint);
  const found = ZONE_BLOCK_TINTS[index];
  if (found === undefined) {
    throw new RangeError(`no Block_Tint for the zone tint ${tint ?? "(none)"}`);
  }
  return found;
}

/** The Block_Tint of every block of the geometry, by block identifier. */
export function blockTints(
  geometry: Pick<HallGeometry, "blocks" | "rows">,
): ReadonlyMap<BlockId, BlockTint> {
  const zoneTints = availabilityZoneTints(geometry.rows.values());
  const tints = new Map<BlockId, BlockTint>();
  for (const block of geometry.blocks) tints.set(block.id, blockTintOf(block, zoneTints));
  return tints;
}
