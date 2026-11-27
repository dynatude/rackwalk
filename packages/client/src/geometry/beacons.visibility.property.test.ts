// Feature: hall-view, Property 2: Every Rack_Beacon in a Row is visible from either end.
// For all Data_Hall Layouts and geometry options, from each of the four viewpoints of every Row
// (the centre of the front aisle and of the rear aisle, 0.5 m beyond each end Rack, at the eye
// height of 1.6 m), some part of the light band of each Rack_Beacon in that Row is reached by a
// sight line that no Rack box, no other Rack_Beacon, and no Cable_Tray blocks.
//
// **Validates: Requirements 3.3**
//
// The Layouts come from `arbDataHallLayout` (task 4.4), and half of them have every Row filled to
// the Racks_Per_Row limit of 20 Racks, the longest Row and so the hardest case for a far beacon
// behind its neighbours (design choice 11). The options come from `arbGeometryOptions`, with aisle
// widths below, at, and above the 1.2 m minimum. The number of (viewpoint, beacon) pairs that the
// check reports is compared with a count taken from the Layout itself, four per Rack of each Row
// that holds Racks, so the property cannot pass by checking nothing.
import type { DataHall, Rack, RackId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbDataHallLayout, arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { MAX_RACKS_PER_ROW } from "../../test/support/arb/hall-state.js";
import { checkBeaconSightLines } from "./beacons.js";
import { placeHall } from "./place-hall.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 120_000;

/** The Layout with every Row that holds Racks filled to `MAX_RACKS_PER_ROW` empty Racks. */
function fillRows(hall: DataHall): DataHall {
  return {
    ...hall,
    rows: hall.rows.map((row) => {
      const [first] = row.racks;
      if (first === undefined) return row;
      const filler: Rack[] = [];
      for (let position = row.racks.length + 1; position <= MAX_RACKS_PER_ROW; position++) {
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

const arbLayout: fc.Arbitrary<DataHall> = fc.oneof(
  { weight: 1, arbitrary: arbDataHallLayout() },
  { weight: 1, arbitrary: arbDataHallLayout({ minRows: 1 }).map(fillRows) },
);

/** Four viewpoints for each Rack of each Row that holds Racks, counted from the Layout. */
function expectedPairs(hall: DataHall): number {
  return hall.rows.reduce((sum, row) => sum + 4 * row.racks.length, 0);
}

describe("Feature: hall-view, Property 2: Every Rack_Beacon in a Row is visible from either end", () => {
  it(
    "reaches some part of each Rack_Beacon's light band from all four viewpoints of its Row",
    () => {
      let runs = 0;
      let runsWithFullRow = 0;
      let pairs = 0;
      fc.assert(
        fc.property(arbLayout, arbGeometryOptions(), (hall, options) => {
          const report = checkBeaconSightLines(placeHall(hall, options));
          expect(report.failures).toEqual([]);
          expect(report.clear).toBe(true);
          expect(report.checked).toBe(expectedPairs(hall));
          runs += 1;
          pairs += report.checked;
          if (hall.rows.some((r) => r.racks.length === MAX_RACKS_PER_ROW)) runsWithFullRow += 1;
        }),
        { numRuns: NUM_RUNS },
      );
      // The cases reach full 20-Rack Rows often and check many beacons in all.
      expect(runs).toBe(NUM_RUNS);
      expect(runsWithFullRow).toBeGreaterThanOrEqual(NUM_RUNS / 3);
      expect(pairs).toBeGreaterThan(NUM_RUNS * 4 * 20);
    },
    TEST_TIMEOUT_MS,
  );
});
