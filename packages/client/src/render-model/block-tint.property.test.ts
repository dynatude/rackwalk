// Property 39: Block_Tints keep the zone's hue at a low chroma (hall-polish design.md; task 38.6).
// Over zoned Data_Halls of `arbZonedDataHall` laid out by `placeHall`, with the real colour,
// shading, and Color_By modules as oracles.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FRAME_TINTS } from "../../test/support/arb/hall-palette.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { hueAngle, labOf } from "../a11y/colour.js";
import { placeHall } from "../geometry/place-hall.js";
import {
  type BlockTint,
  blockTints,
  deriveBlockTint,
  REGIONAL_BLOCK_TINT,
  ZONE_BLOCK_TINTS,
} from "./block-tint.js";
import { AVAILABILITY_ZONE_TINTS, availabilityZoneTints } from "./color-by.js";
import { onScreenColour } from "./shading.js";

const frameTints = FRAME_TINTS.map((t) => t.colour);

function chromaOf(hex: string): number {
  const lab = labOf(hex);
  return Math.hypot(lab.a, lab.b);
}

function hueDifference(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The colours to check: every tone as given, and `outline` and `rackTop` under the top shade. */
function checkedColours(tint: BlockTint): string[] {
  return [
    tint.outline,
    tint.rackTop,
    tint.name,
    onScreenColour(tint.outline, "py"),
    onScreenColour(tint.rackTop, "py"),
  ];
}

describe("Property 39: Block_Tints keep the zone's hue at a low chroma", () => {
  // **Validates: Requirements 28.1, 28.5, 28.11, 28.12, 28.20**
  it("gives every block tones of the zone's hue at chroma 4 to 12, and grey Regional tones", () => {
    fc.assert(
      fc.property(arbZonedDataHall({ maxRows: 20 }), ({ dataHall, racksPerRow }) => {
        const geometry = placeHall(dataHall, { racksPerRow });
        const tints = blockTints(geometry);
        const zoneTints = availabilityZoneTints(geometry.rows.values());
        const byColourByTint = new Map<string, BlockTint>();
        for (const block of geometry.blocks) {
          const tint = tints.get(block.id);
          expect(tint).toBeDefined();
          if (tint === undefined) continue;
          if (block.kind === "regional" || block.availabilityZone === null) {
            for (const hex of checkedColours(tint)) {
              expect(chromaOf(hex)).toBeLessThanOrEqual(2);
            }
            continue;
          }
          const zoneTint = zoneTints.get(block.availabilityZone);
          expect(zoneTint).toBeDefined();
          if (zoneTint === undefined) continue;
          const hue = hueAngle(labOf(zoneTint));
          for (const hex of checkedColours(tint)) {
            const chroma = chromaOf(hex);
            expect(chroma).toBeGreaterThanOrEqual(4);
            expect(chroma).toBeLessThan(12);
            expect(hueDifference(hueAngle(labOf(hex)), hue)).toBeLessThanOrEqual(5);
          }
          // Two blocks whose zones take the same Color_By tint take the same Block_Tint.
          const seen = byColourByTint.get(zoneTint);
          if (seen === undefined) byColourByTint.set(zoneTint, tint);
          else expect(tint).toEqual(seen);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("keeps the constant table equal to deriveBlockTint over the real frame tints", () => {
    fc.assert(
      fc.property(fc.nat({ max: AVAILABILITY_ZONE_TINTS.length }), (i) => {
        const zone = AVAILABILITY_ZONE_TINTS[i];
        if (zone === undefined) {
          expect(REGIONAL_BLOCK_TINT).toEqual(deriveBlockTint(null, frameTints));
        } else {
          expect(ZONE_BLOCK_TINTS[i]).toEqual(deriveBlockTint(zone, frameTints));
        }
      }),
      { numRuns: 100 },
    );
  });
});
