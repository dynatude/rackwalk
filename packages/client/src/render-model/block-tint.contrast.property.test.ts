// Feature: hall-polish, Property 41: Block_Tint contrasts (task 38.8).
// **Validates: Requirements 28.3, 28.5, 28.11, 28.12, 28.20**

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FRAME_TINTS } from "../../test/support/arb/hall-palette.js";
import { contrastRatio } from "../a11y/contrast.js";
import { HALL_COLOURS, SURFACES } from "../overlays/palette.js";
import { REGIONAL_BLOCK_TINT, ZONE_BLOCK_TINTS } from "./block-tint.js";
import { onScreenColour } from "./shading.js";

const ALL_BLOCK_TINTS = [...ZONE_BLOCK_TINTS, REGIONAL_BLOCK_TINT];
const floor = onScreenColour(HALL_COLOURS.floorTile, "py");

describe("Property 41: Block_Tint contrasts", () => {
  it("holds for every Block_Tint against the floor, the frame tints, and the Overview_Map", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_BLOCK_TINTS),
        fc.constantFrom(...FRAME_TINTS),
        (tint, frame) => {
          const outline = onScreenColour(tint.outline, "py");
          const rackTop = onScreenColour(tint.rackTop, "py");
          const front = onScreenColour(frame.colour, "pz");
          expect(contrastRatio(outline, floor)).toBeGreaterThanOrEqual(1.5);
          expect(contrastRatio(tint.name, floor)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(rackTop, front)).toBeGreaterThanOrEqual(1.29);
          expect(contrastRatio(tint.name, rackTop)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tint.name, SURFACES.panel)).toBeGreaterThanOrEqual(3);
        },
      ),
      { numRuns: 200 },
    );
  });
});
