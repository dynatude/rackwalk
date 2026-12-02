// Feature: hall-polish, Property 5: Beacon sight lines hold with the new Rack geometry.
// For all Data_Hall Layouts, sets of Links, and geometry options, every part of a Rack other than
// its Rack_Beacon lies at or below 2.0 metres, and from each of the four viewpoints of every Row
// some part of each Rack_Beacon's light band is reached by a sight line that no Rack box, no other
// beacon mast, no Cable_Tray, and no rise of a Link from a top cap into a Cable_Tray blocks
// (design choice 9; decisions item 51; hall-view Property 2 over the new geometry).
//
// **Validates: Requirements 2.13**
//
// The Layouts and Links come from `arbLinkSet`, with Components on both faces and Links within one
// Row and across Rows; half of the cases have every Row filled with empty Racks to the
// Racks_Per_Row limit of 20, the hardest case for a far beacon. The routes are those of
// `routeLink` over the geometry of the drawn options, and the rises are counted at the drawn Link
// width (`LINK_RISE_WIDTH`). The pair count and the rise count are checked so that the property
// cannot pass by checking nothing.
import type { DataHall, Rack, RackId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { MAX_RACKS_PER_ROW } from "../../test/support/arb/hall-state.js";
import { arbLinkSet, type LinkSetCase } from "../../test/support/arb/links.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { checkBeaconSightLines, linkRiseBoxes } from "./beacons.js";
import { routeLink } from "./link-route.js";
import { BEACON_BASE_HEIGHT, type HallGeometry, placeHall, RACK_HEIGHT } from "./place-hall.js";
import type { Box3, Vec3 } from "./vec.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 180_000;
const EPS = 1e-9;
const overhead = { route: "overhead-trays" } as const;

/** The Layout with every Row that holds Racks filled to `MAX_RACKS_PER_ROW` empty Racks. */
function fillRows(hall: DataHall): DataHall {
  return {
    ...hall,
    rows: hall.rows.map((row) => {
      const [first] = row.racks;
      if (first === undefined) return row;
      const filler: Rack[] = [];
      const top = Math.max(...row.racks.map((r) => r.position));
      for (let position = top + 1; position <= MAX_RACKS_PER_ROW; position++) {
        filler.push({
          id: `${row.id}-fill-${position}` as RackId,
          position,
          rackKind: first.rackKind,
          slotCount: first.slotCount,
          placements: [],
        });
      }
      return { ...row, racks: [...row.racks, ...filler] };
    }),
  };
}

const arbCase: fc.Arbitrary<LinkSetCase> = fc.oneof(
  { weight: 1, arbitrary: arbLinkSet(24) },
  {
    weight: 1,
    arbitrary: arbLinkSet(24).map((c) => ({
      ...c,
      response: { ...c.response, dataHall: fillRows(c.response.dataHall) },
    })),
  },
);

/** Every box of a Rack's parts other than its Rack_Beacon, with the Equipment it holds. */
function rackPartBoxes(g: HallGeometry): Box3[] {
  const boxes: Box3[] = [];
  for (const rack of g.racks.values()) {
    const f = rack.frame;
    boxes.push(rack.box, ...f.sidePanels, f.topCap, f.plinth, ...Object.values(f.posts));
    boxes.push(...rack.rearFittings.cableManagers, ...rack.rearFittings.powerStrips);
  }
  for (const e of g.equipment.values()) boxes.push(e.box);
  return boxes;
}

describe("Feature: hall-polish, Property 5: Beacon sight lines hold with the new Rack geometry", () => {
  it(
    "keeps every Rack part at or below 2.0 m and reaches each light band past the rises",
    () => {
      let pairs = 0;
      let rises = 0;
      let runsWithFullRow = 0;
      fc.assert(
        fc.property(arbCase, arbGeometryOptions(), (c, options) => {
          const g = placeHall(c.response.dataHall, options);
          const s = fromLayoutAndState(c.response);

          // Every part of a Rack other than its Rack_Beacon lies at or below 2.0 m.
          for (const b of rackPartBoxes(g)) expect(b.max.y).toBeLessThanOrEqual(RACK_HEIGHT + EPS);
          for (const rack of g.racks.values()) {
            for (const ch of rack.cableManagerLanes.channels) {
              expect(ch.top).toBeLessThanOrEqual(RACK_HEIGHT + EPS);
            }
            expect(rack.beacon.y).toBeGreaterThanOrEqual(RACK_HEIGHT - EPS);
          }
          expect(BEACON_BASE_HEIGHT).toBeGreaterThanOrEqual(RACK_HEIGHT);

          const routes: Vec3[][] = [];
          for (const link of c.response.links) {
            const held = s.links.get(link.key) ?? link;
            const route = routeLink(g, s, held, overhead);
            if (route !== undefined) routes.push(route);
          }
          rises += linkRiseBoxes(g, routes).length;

          const report = checkBeaconSightLines(g, { routes });
          expect(report.failures).toEqual([]);
          expect(report.clear).toBe(true);
          expect(report.checked).toBe(
            c.response.dataHall.rows.reduce((sum, row) => sum + 4 * row.racks.length, 0),
          );
          pairs += report.checked;
          if (c.response.dataHall.rows.some((r) => r.racks.length === MAX_RACKS_PER_ROW)) {
            runsWithFullRow += 1;
          }
        }),
        { numRuns: NUM_RUNS },
      );
      expect(runsWithFullRow).toBeGreaterThanOrEqual(NUM_RUNS / 4);
      expect(rises).toBeGreaterThan(NUM_RUNS);
      expect(pairs).toBeGreaterThan(NUM_RUNS * 4 * 5);
    },
    TEST_TIMEOUT_MS,
  );
});
