// Feature: hall-polish, Property 4: Rack_Look tints are distinct and still meet the contrasts
// (hall-polish design.md, Correctness Properties; tasks.md, task 3.3).
//
// **Validates: Requirements 2.10, 2.11**
//
// For all pairs of frame tints among the Rack_Looks that the Rackwalk_Client registers and the
// plain frame tint, the CIEDE2000 colour difference between the two tints is at least 6, and
// criteria 3 to 5 of Requirement 2 hold for each frame tint: the frame front against its side at
// least 1.35, its top against its front at least 1.29, and each unit face of `HALL_COLOURS` (the
// appearance face plate, its alternate shade, and the plain unit) against the frame front at least
// 1.35, all as On_Screen_Contrasts under Base_Lighting.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbFrameTint,
  FRAME_TINTS,
  REGISTERED_RACK_LOOKS,
} from "../../test/support/arb/hall-palette.js";
import { ciede2000, labOf } from "../a11y/colour.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import { onScreenContrast } from "./shading.js";

const UNIT_FACES = [
  { name: "unitFace", colour: HALL_COLOURS.unitFace },
  { name: "unitFaceAlternate", colour: HALL_COLOURS.unitFaceAlternate },
  { name: "unitFacePlain", colour: HALL_COLOURS.unitFacePlain },
] as const;

describe("Property 4: Rack_Look tints are distinct and still meet the contrasts", () => {
  it("covers the Rack_Looks of the Compute, Network, and Generic client parts", () => {
    expect(REGISTERED_RACK_LOOKS.map((look) => look.frameTint).sort()).toEqual(
      ["#1f3938", "#283643", "#3b313f", "#3e3226"].sort(),
    );
    expect(FRAME_TINTS).toHaveLength(REGISTERED_RACK_LOOKS.length + 1);
  });

  it("keeps every pair of frame tints at least 6 apart and each tint within criteria 3 to 5", () => {
    fc.assert(
      fc.property(
        arbFrameTint(),
        arbFrameTint(),
        fc.constantFrom(...UNIT_FACES),
        (tint, other, unit) => {
          if (tint.name !== other.name) {
            expect(
              ciede2000(labOf(tint.colour), labOf(other.colour)),
              `${tint.name} vs ${other.name}`,
            ).toBeGreaterThanOrEqual(6);
          }
          const front = { colour: tint.colour, face: "pz" } as const;
          expect(
            onScreenContrast(front, { colour: tint.colour, face: "px" }),
            `${tint.name} front vs side`,
          ).toBeGreaterThanOrEqual(1.35);
          expect(
            onScreenContrast({ colour: tint.colour, face: "py" }, front),
            `${tint.name} top vs front`,
          ).toBeGreaterThanOrEqual(1.29);
          expect(
            onScreenContrast({ colour: unit.colour, face: "pz" }, front),
            `${unit.name} vs ${tint.name} front`,
          ).toBeGreaterThanOrEqual(1.35);
        },
      ),
      { numRuns: 300 },
    );
  });
});
