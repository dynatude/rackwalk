// @vitest-environment happy-dom
// DOM tests of the block outline tint on the Overview_Map (hall-polish tasks.md, task 44.2;
// Requirement 28, criterion 20): each block outline is stroked in its block's Block_Tint `name`
// tone, the Regional_Block's outline in the neutral tone, and the dash pattern and width are
// unchanged.
import type { RowId } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import { cleanUpOverlays, mount, overlayStore } from "../../test/support/overlay-dom.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { REGIONAL_BLOCK_ID, zoneBlockId } from "../geometry/blocks.js";
import { placeHall } from "../geometry/place-hall.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { blockTintOf, REGIONAL_BLOCK_TINT, ZONE_BLOCK_TINTS } from "../render-model/block-tint.js";
import { availabilityZoneTints } from "../render-model/color-by.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { OverviewMap } from "./OverviewMap.js";
import { BLOCK_OUTLINE_DASH, BLOCK_OUTLINE_WIDTH } from "./overview-map-model.js";

afterEach(cleanUpOverlays);

const rack = (id: string) => ({ id, position: 1, slotCount: 4, placements: [] });

/** Three blocks: az-1, az-2, and the Regional_Block of a Row without an Availability_Zone. */
function hall() {
  const response = fixedHallResponse([
    { id: "row-1", racks: [rack("A")] },
    { id: "row-2", racks: [rack("B")] },
    { id: "row-3", racks: [rack("C")] },
  ]);
  for (const row of response.dataHall.rows) {
    if (row.id === ("row-2" as RowId)) row.availabilityZone = "az-2";
    if (row.id === ("row-3" as RowId)) row.availabilityZone = null;
  }
  return placeHall(fromLayoutAndState(response).layout);
}

describe("OverviewMap block outline tint (hall-polish Req 28.20)", () => {
  it("strokes each outline in its block's name tone, keeping the dash and width", () => {
    const { store } = overlayStore();
    const geometry = hall();
    const root = mount(
      h(OverviewMap, {
        store,
        geometry,
        pose: { position: vec3(0, 1.6, 0), heading: 0, pitch: 0 },
        registry: buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry,
        onMove: () => {},
      }),
    );
    const outlineRect = (block: string): Element => {
      const rect = root.querySelector(`g[data-block-outline="${block}"] > rect`);
      if (rect === null) throw new Error(`no outline for ${block}`);
      return rect;
    };

    const zoneTints = availabilityZoneTints(geometry.rows.values());
    const zoneNames = new Set(ZONE_BLOCK_TINTS.map((t) => t.name));
    const strokes: string[] = [];
    for (const block of geometry.blocks) {
      const rect = outlineRect(block.id);
      const stroke = rect.getAttribute("stroke");
      expect(stroke).toBe(blockTintOf(block, zoneTints).name);
      expect(rect.getAttribute("stroke-dasharray")).toBe(BLOCK_OUTLINE_DASH);
      expect(rect.getAttribute("stroke-width")).toBe(String(BLOCK_OUTLINE_WIDTH));
      if (stroke !== null) strokes.push(stroke);
    }
    expect(strokes).toHaveLength(3);

    for (const zone of ["az-1", "az-2"]) {
      expect(zoneNames.has(outlineRect(zoneBlockId(zone)).getAttribute("stroke") ?? "")).toBe(true);
    }
    expect(outlineRect(zoneBlockId("az-1")).getAttribute("stroke")).not.toBe(
      outlineRect(zoneBlockId("az-2")).getAttribute("stroke"),
    );
    expect(outlineRect(REGIONAL_BLOCK_ID).getAttribute("stroke")).toBe(REGIONAL_BLOCK_TINT.name);
  });
});
