// The Position_Readout model (hall-polish task 21.4; Requirement 10, criteria 14 and 15).
import type { EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type FixedRow, fixedHall } from "../../test/support/fixed-hall.js";
import type { Rect } from "../geometry/vec.js";
import {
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

// Four Rows: row-1 and row-2 in the near column, row-3 and row-4 in the far column.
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
    expect(readout.rows).toEqual(["row-1", "row-2"]);
    expect(positionReadoutText(readout)).toBe(
      `region-1 · ${aisle.kind === "cold" ? "Cold" : "Hot"} aisle between row-1 and row-2`,
    );
  });

  it("names the cross aisle with the Row ends beside it", () => {
    const row1 = rowOf(1);
    const p = { x: centre(geometry.crossAisle).x, z: centre(row1.footprint).z };
    expect(text(p)).toBe("region-1 · Cross aisle between row-1 and row-3");
  });

  it("names the outer aisle along a Row and the end aisle past its end", () => {
    const row1 = rowOf(1);
    const outer = row1.facing === -1 ? row1.frontAisle : row1.rearAisle;
    const along = { x: centre(row1.footprint).x, z: centre(outer.rect).z };
    expect(text(along)).toBe("region-1 · Outer aisle beside row-1");
    // Between the side wall and the Row's Cooling_Unit.
    const byEnd = { x: geometry.bounds.minX + 0.1, z: centre(row1.footprint).z };
    expect(text(byEnd)).toBe("region-1 · End aisle by row-1");
  });

  it("names the Row below the camera, and the Region alone outside the bounds", () => {
    expect(text(centre(rowOf(4).footprint))).toBe("region-1 · Above row-4");
    const outside = positionReadout(geometry, { x: -5, z: -5 }, "region-1");
    expect(positionReadoutText(outside)).toBe("region-1");
    expect(positionAnnouncement(outside)).toBe("Position: region-1.");
  });

  it("announces the Region and the place", () => {
    const row1 = rowOf(1);
    const p = { x: centre(geometry.crossAisle).x, z: centre(row1.footprint).z };
    expect(positionAnnouncement(positionReadout(geometry, p, "region-1"))).toBe(
      "Position: region-1, Cross aisle between row-1 and row-3.",
    );
  });
});
