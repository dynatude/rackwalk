// Ties the Block_Tint table to its derivation (hall-polish design, "The zone-block tests"; task
// 38.4). Requirement 28, criteria 1 and 10.

import { describe, expect, it } from "vitest";
import { FRAME_TINTS } from "../../test/support/arb/hall-palette.js";
import {
  blockTintOf,
  deriveBlockTint,
  REGIONAL_BLOCK_TINT,
  ZONE_BLOCK_TINTS,
} from "./block-tint.js";
import { AVAILABILITY_ZONE_TINTS } from "./color-by.js";

const frameTints = FRAME_TINTS.map((t) => t.colour);

describe("the Block_Tint table", () => {
  it("has one entry per Availability_Zone tint", () => {
    expect(ZONE_BLOCK_TINTS).toHaveLength(AVAILABILITY_ZONE_TINTS.length);
  });

  it.each(AVAILABILITY_ZONE_TINTS.map((tint, i) => [i, tint] as const))(
    "ZONE_BLOCK_TINTS[%i] is deriveBlockTint(%s) over the real frame tints",
    (i, tint) => {
      expect(ZONE_BLOCK_TINTS[i]).toEqual(deriveBlockTint(tint, frameTints));
    },
  );

  it("REGIONAL_BLOCK_TINT is deriveBlockTint(null) over the real frame tints", () => {
    expect(REGIONAL_BLOCK_TINT).toEqual(deriveBlockTint(null, frameTints));
  });
});

describe("blockTintOf", () => {
  const shared = AVAILABILITY_ZONE_TINTS[3] as string;
  const zoneTints = new Map([
    ["zone-a", shared],
    ["zone-b", shared],
    ["zone-c", "#000001"],
  ]);

  it("gives two blocks whose zones take the same tint the same Block_Tint", () => {
    const a = blockTintOf({ kind: "zone", availabilityZone: "zone-a" }, zoneTints);
    const b = blockTintOf({ kind: "zone", availabilityZone: "zone-b" }, zoneTints);
    expect(a).toBe(b);
    expect(a).toBe(ZONE_BLOCK_TINTS[3]);
  });

  it("gives the Regional_Block the Regional Block_Tint", () => {
    expect(blockTintOf({ kind: "regional", availabilityZone: null }, zoneTints)).toBe(
      REGIONAL_BLOCK_TINT,
    );
  });

  it("throws a RangeError for a tint outside AVAILABILITY_ZONE_TINTS", () => {
    expect(() => blockTintOf({ kind: "zone", availabilityZone: "zone-c" }, zoneTints)).toThrow(
      RangeError,
    );
    expect(() => blockTintOf({ kind: "zone", availabilityZone: "zone-x" }, zoneTints)).toThrow(
      RangeError,
    );
  });
});
