import type { RowId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import { REGIONAL_BLOCK_ID, zoneBlockId } from "../geometry/blocks.js";
import { placeHall } from "../geometry/place-hall.js";
import { rectContainsRect } from "../geometry/vec.js";
import { NO_AVAILABILITY_ZONE_TEXT } from "../render-model/static-hall.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  BLOCK_LABEL_MAX_SIZE,
  blockOutlines,
  LABEL_CHAR_WIDTH,
  LABEL_MARGIN,
} from "./overview-map-model.js";

const rack = (id: string) => ({ id, position: 1, slotCount: 4, placements: [] });

/** Three Rows: two in az-1 (one without Racks), one without an Availability_Zone. */
function hall() {
  const response = fixedHallResponse([
    { id: "row-1", racks: [rack("A")] },
    { id: "row-2", racks: [] },
    { id: "row-3", racks: [rack("C")] },
  ]);
  for (const row of response.dataHall.rows) {
    if (row.id === ("row-3" as RowId)) row.availabilityZone = null;
    if (row.id === ("row-2" as RowId)) row.availabilityZone = "az-2";
  }
  return placeHall(fromLayoutAndState(response).layout);
}

describe("blockOutlines", () => {
  it("gives one outline per block in hall order, with the block's outline and name", () => {
    const geometry = hall();
    const outlines = blockOutlines(geometry);
    expect(outlines.map((o) => o.block)).toEqual(geometry.blocks.map((b) => b.id));
    expect(outlines.map((o) => o.block).sort()).toEqual(
      [zoneBlockId("az-1"), zoneBlockId("az-2"), REGIONAL_BLOCK_ID].sort(),
    );
    for (const [i, outline] of outlines.entries()) {
      const block = geometry.blocks[i];
      expect(outline.rect).toEqual(block?.outline);
      expect(outline.label).toBe(block?.availabilityZone ?? NO_AVAILABILITY_ZONE_TEXT);
    }
    // The block whose Row holds no Rack still has its outline.
    expect(outlines.some((o) => o.label === "az-2")).toBe(true);
  });

  it("places each label in the cross aisle and within its outline", () => {
    const geometry = hall();
    const a = geometry.options.aisleWidth;
    const { crossAisle } = geometry;
    for (const { rect, label, labelLayout } of blockOutlines(geometry)) {
      expect(labelLayout.rotate).toBe(90);
      expect(labelLayout.x).toBeCloseTo((crossAisle.minX + crossAisle.maxX) / 2);
      expect(labelLayout.fontSize).toBeGreaterThan(0);
      expect(labelLayout.fontSize).toBeLessThanOrEqual(BLOCK_LABEL_MAX_SIZE);
      expect(labelLayout.fontSize).toBeLessThanOrEqual(
        crossAisle.maxX - crossAisle.minX - 2 * LABEL_MARGIN,
      );
      const length = label.length * LABEL_CHAR_WIDTH * labelLayout.fontSize;
      const start = labelLayout.y - length / 2;
      expect(start).toBeCloseTo(rect.minZ + a);
      const box = {
        minX: labelLayout.x - labelLayout.fontSize / 2,
        maxX: labelLayout.x + labelLayout.fontSize / 2,
        minZ: start,
        maxZ: start + length,
      };
      expect(rectContainsRect(rect, box)).toBe(true);
      expect(rectContainsRect(crossAisle, box)).toBe(true);
    }
  });
});
