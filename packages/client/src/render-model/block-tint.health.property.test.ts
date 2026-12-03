// Property 40: Block_Tint colours stay apart from the Health_State colours (hall-polish
// design.md; task 38.7). Over zoned Data_Halls of `arbZonedDataHall` laid out by `placeHall`,
// with the real colour and shading modules as oracles. Full coverage only: the coverage edges
// and the fade of Requirement 9, criterion 5 are left out (design choice 28).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { ciede2000, labOf } from "../a11y/colour.js";
import { placeHall } from "../geometry/place-hall.js";
import { HEALTH_COLOURS } from "../overlays/palette.js";
import { type BlockTint, blockTints } from "./block-tint.js";
import { onScreenColour } from "./shading.js";

const HEALTH_LABS = Object.entries(HEALTH_COLOURS).map(([state, hex]) => ({
  state,
  lab: labOf(hex),
}));

/** Every colour drawn from a Block_Tint at full coverage, named by where it is drawn. */
function drawnColours(tint: BlockTint): ReadonlyArray<readonly [string, string]> {
  return [
    // Top faces under the top shade of Base_Lighting.
    ["outline on the floor", onScreenColour(tint.outline, "py")],
    ["rackTop in the Overhead_View", onScreenColour(tint.rackTop, "py")],
    // The block names are drawn unlit, so the floor and the Rack tops show the `name` tone itself.
    ["name on the floor", tint.name],
    ["name on the Rack tops", tint.name],
    // The Overview_Map draws the block outline stroke in the `name` tone, unlit.
    ["name as the Overview_Map stroke", tint.name],
  ];
}

describe("Property 40: Block_Tint colours stay apart from the Health_State colours", () => {
  // **Validates: Requirements 28.10**
  it("keeps every drawn Block_Tint colour at CIEDE2000 20 or more from each Health_State colour", () => {
    fc.assert(
      fc.property(arbZonedDataHall({ maxRows: 20 }), ({ dataHall, racksPerRow }) => {
        const geometry = placeHall(dataHall, { racksPerRow });
        const tints = blockTints(geometry);
        for (const block of geometry.blocks) {
          const tint = tints.get(block.id);
          expect(tint).toBeDefined();
          if (tint === undefined) continue;
          for (const [where, hex] of drawnColours(tint)) {
            const lab = labOf(hex);
            for (const health of HEALTH_LABS) {
              expect(
                ciede2000(lab, health.lab),
                `${block.id} ${where} ${hex} vs ${health.state}`,
              ).toBeGreaterThanOrEqual(20);
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
