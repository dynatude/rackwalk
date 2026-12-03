// Feature: hall-view, Property 2: Every Rack_Beacon in a Row is visible from either end.
// For all Data_Hall Layouts, Racks_Per_Row values, and geometry options, from each of the four
// viewpoints of every Row (on the centre line of the Row's front aisle and of its rear aisle,
// 0.5 m beyond each end Rack, at the eye height of 1.6 m), some part of the light band of each
// Rack_Beacon in that Row is reached by a sight line that no Rack box, no other Rack_Beacon, and
// no Cable_Tray blocks. For a face onto a Block_Aisle, the aisle centre line is the Block_Aisle's
// centre line, 0.6 + 0.75 a from the Row's centre line (design choice 11).
//
// **Validates: Requirements 3.3**
//
// The Layouts are the zone Layouts of `arbDataHallLayout` (task 23.2), so Zone_Blocks, the
// Regional_Block, and faces onto Block_Aisles occur, with a Racks_Per_Row that every Row fits
// within (`arbBeaconCase`). Half of the cases have every Row filled to that Racks_Per_Row, up to
// 50 Racks, the longest Row and so the hardest case for a far beacon behind its neighbours. The
// aisle widths come from `arbGeometryOptions`, below, at, and above the 1.2 m minimum. The number
// of (viewpoint, beacon) pairs that the check reports is compared with a count taken from the
// Layout itself, four per Rack of each Row that holds Racks, so the property cannot pass by
// checking nothing.
import type { DataHall } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbBeaconCase } from "../../test/support/arb/beacon-cases.js";
import { arbDataHallLayout } from "../../test/support/arb/geometry.js";
import { checkBeaconSightLines } from "./beacons.js";
import { placeHall } from "./place-hall.js";

const NUM_RUNS = 150;
const TEST_TIMEOUT_MS = 180_000;

const arbCase = arbBeaconCase<DataHall>(
  arbDataHallLayout({ minRows: 1 }),
  (hall) => hall,
  (_hall, filled) => filled,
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
      let runsWithBlockAisle = 0;
      let pairs = 0;
      fc.assert(
        fc.property(arbCase, ({ input: hall, options, racksPerRow, filled }) => {
          const geometry = placeHall(hall, options);
          const report = checkBeaconSightLines(geometry);
          expect(report.failures).toEqual([]);
          expect(report.clear).toBe(true);
          expect(report.checked).toBe(expectedPairs(hall));
          runs += 1;
          pairs += report.checked;
          if (filled && racksPerRow >= 20) runsWithFullRow += 1;
          if (geometry.blockAisles.length > 0) runsWithBlockAisle += 1;
        }),
        { numRuns: NUM_RUNS },
      );
      // The cases reach long full Rows and Block_Aisles often and check many beacons in all.
      expect(runs).toBe(NUM_RUNS);
      expect(runsWithFullRow).toBeGreaterThanOrEqual(NUM_RUNS / 5);
      expect(runsWithBlockAisle).toBeGreaterThanOrEqual(NUM_RUNS / 5);
      expect(pairs).toBeGreaterThan(NUM_RUNS * 4 * 20);
    },
    TEST_TIMEOUT_MS,
  );
});
