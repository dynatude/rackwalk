// Feature: hall-polish, Property 17: Short_Rack_Name fits the top cap
// **Validates: Requirements 9.3**
import type { DataHallId, RackId, RowId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RACK_FRAME, RACK_WIDTH } from "../geometry/place-hall.js";
import { plexBoldWidthEm } from "./font-metrics.js";
import { shortRackName } from "./short-names.js";

/** The em height of the Short_Rack_Name: 56 mm (hall-polish Requirement 9, criterion 2). */
const NAME_EM_HEIGHT = 0.056;
/** The top-cap label width of the Rack_Frame: 0.560 m (design choice 11). */
const LABEL_WIDTH = RACK_WIDTH - 2 * RACK_FRAME.topCapLabelMargin;

// The identifier formats of the Layout_Mapper (backend `core/keys.ts`), which the client cannot
// import: the Data_Hall is `<encoded connection>:<region>`, a Row `<hall>/row-<n>`, and a Rack
// `<row>/rack-<n>`, with positions from 1.
function dataHallId(connectionId: string, regionName: string): DataHallId {
  const encoded = connectionId.replace(/[%:]/g, (c) => (c === "%" ? "%25" : "%3A"));
  return `${encoded}:${regionName}` as DataHallId;
}
const rowId = (hall: DataHallId, n: number): RowId => `${hall}/row-${n}` as RowId;
const rackId = (row: RowId, n: number): RackId => `${row}/rack-${n}` as RackId;

const arbHall = fc
  .tuple(fc.string({ minLength: 1, maxLength: 40 }), fc.string({ minLength: 1, maxLength: 40 }))
  .map(([connection, region]) => dataHallId(connection, region));
const arbPosition = fc.integer({ min: 1, max: 999 });

describe("Property 17: Short_Rack_Name fits the top cap", () => {
  it("measures the label width as 0.560 m", () => {
    expect(LABEL_WIDTH).toBeCloseTo(0.56, 9);
  });

  it("fits every Rack identifier at Row and Rack positions up to 999 in any Data_Hall", () => {
    fc.assert(
      fc.property(arbHall, arbPosition, arbPosition, (hall, rowPos, rackPos) => {
        const name = shortRackName(rackId(rowId(hall, rowPos), rackPos), hall);
        expect(name).toBe(`row-${rowPos}/rack-${rackPos}`);
        expect(plexBoldWidthEm(name) * NAME_EM_HEIGHT).toBeLessThanOrEqual(LABEL_WIDTH);
      }),
      { numRuns: 200 },
    );
  });

  it("fits the longest Short_Rack_Names at position 999", () => {
    const hall = dataHallId("sim-private", "sim-region-1");
    for (const [r, k] of [
      [999, 999],
      [888, 888],
      [100, 100],
    ] as const) {
      const name = shortRackName(rackId(rowId(hall, r), k), hall);
      expect(plexBoldWidthEm(name) * NAME_EM_HEIGHT).toBeLessThanOrEqual(LABEL_WIDTH);
    }
  });
});
