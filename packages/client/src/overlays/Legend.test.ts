// @vitest-environment happy-dom
// DOM tests of the Legend's Block_Mark samples (hall-polish tasks.md, task 45.6; Requirement 12,
// criteria 2 and 6; Requirement 23, criterion 3): each block's sample has the floor colour, a
// border in its Block_Tint `outline` tone, and a bold "Aa" in its `name` tone, beside its text
// name, and the sample keeps those colours under `forced-colors: active`. happy-dom does not apply
// media features, so the forced-colors check reads the sample's class and the stylesheet rule.
import type { RowId } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import { cleanUpOverlays, mount, overlayStore } from "../../test/support/overlay-dom.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { placeHall } from "../geometry/place-hall.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { blockTintOf } from "../render-model/block-tint.js";
import { availabilityZoneTints } from "../render-model/color-by.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { Legend } from "./Legend.js";
import { legendModel } from "./legend-model.js";
import { HALL_COLOURS } from "./palette.js";
import { LEGEND_SAMPLE_CLASS, OVERLAY_STYLESHEET } from "./styles.js";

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

describe("Legend Block_Mark samples (hall-polish Req 12.2, 12.6, 23.3)", () => {
  it("draws each block's floor, outline tone, and name tone beside its text name", () => {
    const { store } = overlayStore();
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
    const geometry = hall();
    const root = mount(h(Legend, { store, registry, geometry, open: true }));

    const section = root.querySelector('section[aria-label="Zone blocks"]');
    expect(section).not.toBeNull();
    const zoneTints = availabilityZoneTints(geometry.rows.values());
    const names = new Map(
      legendModel(
        store.declarations.value,
        registry,
        { kind: "none" },
        geometry.rows.values(),
        geometry.blocks,
      )
        .filter((e) => e.group === "block")
        .map((e) => [e.sampleId, e.name]),
    );
    expect(geometry.blocks).toHaveLength(3);

    for (const block of geometry.blocks) {
      const item = section?.querySelector(`li[data-legend-sample="block:${block.id}"]`);
      if (item === null || item === undefined) throw new Error(`no sample for ${block.id}`);
      const tint = blockTintOf(block, zoneTints);

      const svg = item.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.getAttribute("class")).toBe(LEGEND_SAMPLE_CLASS);
      const square = svg?.querySelector("rect");
      expect(square?.getAttribute("fill")).toBe(HALL_COLOURS.floorTile);
      expect(square?.getAttribute("stroke")).toBe(tint.outline);
      expect(Number(square?.getAttribute("stroke-width"))).toBeGreaterThanOrEqual(1.5);
      const text = svg?.querySelector("text");
      expect(text?.textContent).toBe("Aa");
      expect(text?.getAttribute("fill")).toBe(tint.name);
      expect(text?.getAttribute("font-weight")).toBe("700");

      const name = item.querySelector("span")?.textContent ?? "";
      expect(name).toBe(names.get(`block:${block.id}`));
      expect(name.length).toBeGreaterThan(0);
    }
  });

  it("keeps the sample colours under forced-colors: active", () => {
    const start = OVERLAY_STYLESHEET.indexOf("@media (forced-colors: active)");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(OVERLAY_STYLESHEET.slice(start)).toMatch(
      new RegExp(`\\.${LEGEND_SAMPLE_CLASS} \\{\\s*forced-color-adjust: none;\\s*\\}`),
    );
  });
});
