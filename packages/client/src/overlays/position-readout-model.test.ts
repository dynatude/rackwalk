// The Position_Readout model (hall-polish task 21.4; Requirement 10, criteria 14 and 15).
import type { EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type FixedRow, fixedHall } from "../../test/support/fixed-hall.js";
import type { Rect } from "../geometry/vec.js";
import {
  blockAt,
  blockText,
  positionAnnouncement,
  positionReadout,
  positionReadoutText,
} from "./position-readout-model.js";

const HALL = "c1:region-1";

function row(n: number): FixedRow {
  return {
    id: `${HALL}/row-${n}`,
    racks: [1, 2].map((position) => ({
      id: `${HALL}/row-${n}/rack-${position}`,
      position,
      slotCount: 20,
      placements: [[`c1:e-${n}-${position}` as EntityKey, 1, 1] as const],
    })),
  };
}

// Four Rows in one block: row-1 and row-3 on the near side, row-2 and row-4 on the far side
// (Requirement 11, criterion 6), so the cross aisle passes the ends of row-1 and row-2.
const { geometry } = fixedHall([row(1), row(2), row(3), row(4)]);
const centre = (r: Rect) => ({ x: (r.minX + r.maxX) / 2, z: (r.minZ + r.maxZ) / 2 });
const rowOf = (n: number) => {
  const placement = [...geometry.rows.values()].find((r) => r.id === `${HALL}/row-${n}`);
  if (placement === undefined) throw new Error(`no row-${n}`);
  return placement;
};
const text = (p: { x: number; z: number }) =>
  positionReadoutText(positionReadout(geometry, p, "region-1"));

describe("positionReadout", () => {
  it("names the Cold_Aisle or Hot_Aisle between two Rows by their Short_Row_Names", () => {
    const [aisle] = geometry.decoration.temperatureAisles;
    if (aisle === undefined) throw new Error("no temperature aisle");
    const readout = positionReadout(geometry, centre(aisle.rect), "region-1");
    expect(readout.place).toBe(aisle.kind);
    expect(readout.rows).toEqual(["row-1 (az-1)", "row-3 (az-1)"]);
    expect(positionReadoutText(readout)).toBe(
      `region-1 · Zone az-1 · ${aisle.kind === "cold" ? "Cold" : "Hot"} aisle between row-1 (az-1) and row-3 (az-1)`,
    );
  });

  it("names the cross aisle with the Row ends beside it", () => {
    const row1 = rowOf(1);
    const p = { x: centre(geometry.crossAisle).x, z: centre(row1.footprint).z };
    expect(text(p)).toBe(
      "region-1 · Zone az-1 · Cross aisle between row-1 (az-1) and row-2 (az-1)",
    );
  });

  it("names the outer aisle along a Row and the end aisle past its end", () => {
    const row1 = rowOf(1);
    const outer = row1.facing === -1 ? row1.frontAisle : row1.rearAisle;
    const along = { x: centre(row1.footprint).x, z: centre(outer.rect).z };
    expect(text(along)).toBe("region-1 · Zone az-1 · Outer aisle beside row-1 (az-1)");
    // Between the side wall and the Row's Cooling_Unit.
    const byEnd = { x: geometry.bounds.minX + 0.1, z: centre(row1.footprint).z };
    expect(text(byEnd)).toBe("region-1 · Zone az-1 · End aisle by row-1 (az-1)");
  });

  it("names the Row below the camera, and the Region alone outside the bounds", () => {
    expect(text(centre(rowOf(4).footprint))).toBe("region-1 · Zone az-1 · Above row-4 (az-1)");
    const outside = positionReadout(geometry, { x: -5, z: -5 }, "region-1");
    expect(positionReadoutText(outside)).toBe("region-1");
    expect(positionAnnouncement(outside)).toBe("Position: region-1.");
  });

  it("announces the Region and the place", () => {
    const row1 = rowOf(1);
    const p = { x: centre(geometry.crossAisle).x, z: centre(row1.footprint).z };
    expect(positionAnnouncement(positionReadout(geometry, p, "region-1"))).toBe(
      "Position: region-1, Zone az-1, Cross aisle between row-1 (az-1) and row-2 (az-1).",
    );
  });
});

describe("blockAt and the block part (hall-polish task 45.1, design choice 34)", () => {
  // Two blocks: Zone az-a with row-1 and row-2, and the Regional_Block with row-3.
  const zoned = fixedHall([
    { ...row(1), availabilityZone: "az-a" },
    { ...row(2), availabilityZone: "az-a" },
    { ...row(3), availabilityZone: null },
  ]).geometry;
  const [blockAisle] = zoned.blockAisles;
  if (blockAisle === undefined) throw new Error("no block aisle");
  const nameOf = (id: string) => {
    const block = zoned.blocks.find((b) => b.id === id);
    if (block === undefined) throw new Error(`no block ${id}`);
    return blockText(block);
  };
  const between = `Block aisle between ${nameOf(blockAisle.between[0])} and ${nameOf(blockAisle.between[1])}`;

  it("names the blocks by their Zone_Label or as No Availability Zone", () => {
    expect(blockText({ zoneLabel: "az-a" })).toBe("Zone az-a");
    expect(blockText({ zoneLabel: "No Availability Zone" })).toBe("No Availability Zone");
    // A Zone_Label that already holds the word "zone" stands alone (decisions item 105).
    expect(blockText({ zoneLabel: "westeurope zone 2" })).toBe("westeurope zone 2");
    expect(zoned.blocks.map(blockText)).toEqual(["Zone az-a", "No Availability Zone"]);
  });

  it("gives the block of the nearest Row, and null outside the bounds", () => {
    for (const block of zoned.blocks) {
      const at = blockAt(zoned, centre(block.rowsSpan));
      expect(at?.kind === "block" && at.block.id).toBe(block.id);
    }
    expect(blockAt(zoned, { x: -5, z: -5 })).toBeNull();
  });

  it("names the crossing of a Block_Aisle and the cross aisle", () => {
    const readout = positionReadout(zoned, centre(blockAisle.crossing), "us-east-1");
    expect(readout.place).toBe("block-aisle");
    expect(readout.crossing).toBe(true);
    expect(positionReadoutText(readout)).toBe(`us-east-1 · ${between}, in the cross aisle`);
    expect(positionAnnouncement(readout)).toBe(
      `Position: us-east-1, ${between}, in the cross aisle.`,
    );
  });

  it("names a side part of a Block_Aisle with the Rows that face it", () => {
    // Along the Racks of row-1 (near side), where the Rows' x extents hold the point.
    const row1 = [...zoned.rows.values()].find((r) => r.id === `${HALL}/row-1`);
    if (row1 === undefined) throw new Error("no row-1");
    const p = { x: centre(row1.footprint).x, z: centre(blockAisle.near).z };
    const readout = positionReadout(zoned, p, "us-east-1");
    expect(readout.place).toBe("block-aisle");
    expect(readout.crossing).toBe(false);
    expect(readout.rows.length).toBeGreaterThan(0);
    expect(positionReadoutText(readout)).toBe(
      `us-east-1 · ${between}, by ${readout.rows.join(" and ")}`,
    );
  });

  it("puts the block before the place outside the Block_Aisles", () => {
    const row3 = [...zoned.rows.values()].find((r) => r.id === `${HALL}/row-3`);
    if (row3 === undefined) throw new Error("no row-3");
    expect(positionReadoutText(positionReadout(zoned, centre(row3.footprint), "us-east-1"))).toBe(
      "us-east-1 · No Availability Zone · Above row-3 (No Availability Zone)",
    );
  });
});
