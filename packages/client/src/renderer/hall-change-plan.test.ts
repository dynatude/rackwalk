// Unit tests of `planHallChange` (hall-view tasks.md, task 15.6; Requirement 6, criteria 1 to 3;
// Requirement 8, criterion 3): what the Hall_Renderer rebuilds for one change set.
import type { ComponentKey, EntityKey, LinkKey, RackId, RowId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  type FixedRow,
  fixedComponent,
  fixedHall,
  fixedLink,
} from "../../test/support/fixed-hall.js";
import { placeHall } from "../geometry/place-hall.js";
import { emptyChangeSet, type HallChangeSet } from "../state/displayed-state.js";
import { planHallChange } from "./hall-change-plan.js";

const e = (s: string) => s as EntityKey;
const c = (s: string) => s as ComponentKey;
const l = (s: string) => s as LinkKey;
const r = (s: string) => s as RackId;

const ROWS: FixedRow[] = [
  {
    id: "row-1",
    racks: [
      {
        id: "rack-1",
        position: 1,
        slotCount: 20,
        placements: [
          [e("e1"), 1, 2],
          [e("e2"), 3, 2],
        ],
      },
      { id: "rack-2", position: 2, slotCount: 20, placements: [[e("e3"), 1, 2]] },
    ],
  },
  {
    id: "row-2",
    racks: [{ id: "rack-3", position: 1, slotCount: 20, placements: [[e("e4"), 1, 2]] }],
  },
];

const EXTRAS = {
  components: [fixedComponent(c("c1"), e("e1"), "rear"), fixedComponent(c("c4"), e("e4"), "rear")],
  links: [fixedLink(l("l1"), c("c1"), c("c4"))],
};

function changeSet(parts: Partial<HallChangeSet>): HallChangeSet {
  return { ...emptyChangeSet(), ...parts };
}

describe("planHallChange", () => {
  it("re-colours only the named beacons and Equipment when nothing moved", () => {
    const { state, geometry } = fixedHall(ROWS, EXTRAS);
    const plan = planHallChange(
      geometry,
      state,
      changeSet({ racks: new Set([r("rack-1")]), equipment: new Set([e("e2")]) }),
    );
    expect(plan.geometry).toBe(geometry);
    expect(plan.staticHall).toBe(false);
    expect(plan.beacons).toEqual(new Set([r("rack-1")]));
    expect(plan.equipment).toEqual(new Set([e("e2")]));
    expect(plan.components).toEqual(new Set([e("e2")]));
    expect(plan.links).toEqual(new Set());
  });

  it("rebuilds a moved Equipment item with its Components and the Links that end at them", () => {
    const { geometry } = fixedHall(ROWS, EXTRAS);
    const [row1, row2] = ROWS;
    const [rack1, rack2] = row1?.racks ?? [];
    if (row1 === undefined || row2 === undefined || rack1 === undefined || rack2 === undefined) {
      throw new Error("fixture");
    }
    const placements: FixedRow["racks"][number]["placements"] = [
      [e("e1"), 10, 2],
      [e("e2"), 3, 2],
    ];
    const { state } = fixedHall(
      [{ ...row1, racks: [{ ...rack1, placements }, rack2] }, row2],
      EXTRAS,
    );
    const plan = planHallChange(
      geometry,
      state,
      changeSet({ racks: new Set([r("rack-1")]), equipment: new Set([e("e1")]) }),
    );
    expect(plan.geometry).toStrictEqual(placeHall(state.layout));
    const row2Id = row2.id as RowId;
    expect(plan.geometry.rows.get(row2Id)).toBe(geometry.rows.get(row2Id));
    // The empty Rack_Slots of rack-1 changed, so its Blanking_Panels are drawn again, and e2 is
    // now the first unit of rack-1, so its unit shade flips (hall-polish Requirement 2, 7 and 8).
    // The static hall build draws every beacon again, so no beacon is named on its own.
    expect(plan.staticHall).toBe(true);
    expect(plan.beacons).toEqual(new Set());
    expect(plan.equipment).toEqual(new Set([e("e1"), e("e2")]));
    // A change of shade alone redraws e2's plate, not its Components.
    expect(plan.components).toEqual(new Set([e("e1")]));
    expect(plan.links).toEqual(new Set([l("l1")]));
  });

  it("builds the static hall again when a Row added in front moves the others", () => {
    const { geometry } = fixedHall(ROWS, EXTRAS);
    const added: FixedRow = {
      id: "row-0",
      racks: [{ id: "rack-0", position: 1, slotCount: 20, placements: [[e("e0"), 1, 2]] }],
    };
    const { state } = fixedHall([added, ...ROWS], EXTRAS);
    const plan = planHallChange(
      geometry,
      state,
      changeSet({
        rows: new Set([added.id as RowId]),
        racks: new Set([r("rack-0")]),
        equipment: new Set([e("e0")]),
      }),
    );
    expect(plan.geometry).toStrictEqual(placeHall(state.layout));
    expect(plan.staticHall).toBe(true);
    expect(plan.beacons).toEqual(new Set());
    // Row 1 changes sides of its column, so its Equipment moves with it.
    expect([...plan.equipment]).toEqual(expect.arrayContaining(["e0", "e1", "e2", "e3"].map(e)));
    expect(plan.links).toEqual(new Set([l("l1")]));
  });

  it("places and names everything without a previous geometry", () => {
    const { state } = fixedHall(ROWS, EXTRAS);
    const plan = planHallChange(null, state, emptyChangeSet());
    expect(plan.geometry).toStrictEqual(placeHall(state.layout));
    expect(plan.staticHall).toBe(true);
    expect(plan.equipment).toEqual(new Set(["e1", "e2", "e3", "e4"].map(e)));
  });
});
