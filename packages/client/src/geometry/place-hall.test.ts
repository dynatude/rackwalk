import type {
  ConnectionId,
  DataHall,
  DataHallId,
  EntityKey,
  KindName,
  Rack,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  BEACON_BASE_HEIGHT,
  clampToWalkable,
  DEFAULT_AISLE_WIDTH,
  EYE_HEIGHT,
  isWalkable,
  placeHall,
  TRAY_BOTTOM_HEIGHT,
} from "./place-hall.js";
import { type Rect, rayBoxInterval, segmentCrossesBox, transformPoint, type Vec3 } from "./vec.js";

function rack(id: string, position: number, slotCount: number, keys: string[] = []): Rack {
  return {
    id: id as RackId,
    position,
    rackKind: "vm-rack" as KindName,
    slotCount,
    placements: keys.map((key, i) => ({
      entityKey: key as EntityKey,
      equipmentKind: "vm-server" as KindName,
      firstSlot: 3 + i * 2,
      slotSpan: 2,
    })),
  };
}

// Three Rows: the first two fill the near column, the third the far column. Row 2 lists its Racks
// out of position order, and the Rows are listed out of position order.
const hall: DataHall = {
  id: "conn:region-1" as DataHallId,
  connectionId: "conn" as ConnectionId,
  regionName: "region-1",
  rows: [
    {
      id: "row-2" as RowId,
      position: 2,
      availabilityZone: "zone-b",
      racks: [rack("r2-c", 3, 40), rack("r2-a", 1, 40), rack("r2-b", 2, 40)],
    },
    {
      id: "row-1" as RowId,
      position: 1,
      availabilityZone: "zone-a",
      racks: [rack("r1-a", 1, 20, ["conn:vm-1"]), rack("r1-b", 2, 40)],
    },
    { id: "row-3" as RowId, position: 3, availabilityZone: null, racks: [rack("r3-a", 1, 40)] },
  ],
};

function expectRect(actual: Rect | undefined, expected: [number, number, number, number]): void {
  expect(actual).toBeDefined();
  const r = actual as Rect;
  expect([r.minX, r.minZ, r.maxX, r.maxZ].map((v) => Number(v.toFixed(9)))).toEqual(expected);
}

function expectVec(actual: Vec3 | undefined, expected: [number, number, number]): void {
  expect(actual).toBeDefined();
  const v = actual as Vec3;
  expect([v.x, v.y, v.z].map((n) => Number(n.toFixed(9)))).toEqual(expected);
}

// The arrangement tests below use the minimum aisle width of 1.2 m, so that their hand-computed
// numbers stay small; "with the default options" pins the 3.0 m default (bugfix
// `low-equipment-not-visible`).
const NARROW = { aisleWidth: 1.2 } as const;

describe("placeHall", () => {
  const g = placeHall(hall, NARROW);

  it("lays the Rows out in two columns around one cross aisle", () => {
    // Near column 1.8 m wide, cross aisle 2.4 m, far column 0.6 m, end aisles 1.2 m, and a
    // 0.6 m Cooling_Unit at the outer end of each column (decisions item 28).
    expectRect(g.bounds, [0, 0, 8.4, 6]);
    expectRect(g.crossAisle, [3.6, 0, 6, 6]);
    expect(g.rows.get("row-1" as RowId)?.column).toBe(0);
    expect(g.rows.get("row-2" as RowId)?.column).toBe(0);
    expect(g.rows.get("row-3" as RowId)?.column).toBe(1);
    expectRect(g.rows.get("row-1" as RowId)?.footprint, [2.4, 1.2, 3.6, 2.4]);
    expectRect(g.rows.get("row-2" as RowId)?.footprint, [1.8, 3.6, 3.6, 4.8]);
    expectRect(g.rows.get("row-3" as RowId)?.footprint, [6, 1.2, 6.6, 2.4]);
    // Each obstacle takes in the Row's Cooling_Unit at its outer end.
    expect(g.obstacles).toHaveLength(3);
    expectRect(g.obstacles[0], [1.8, 1.2, 3.6, 2.4]);
    expectRect(g.obstacles[2], [6, 1.2, 7.2, 2.4]);
  });

  it("places Racks side by side along x in position order", () => {
    expect(g.rows.get("row-2" as RowId)?.racks).toEqual(["r2-a", "r2-b", "r2-c"]);
    expectRect(g.racks.get("r2-a" as RackId)?.footprint, [1.8, 3.6, 2.4, 4.8]);
    expectRect(g.racks.get("r2-c" as RackId)?.footprint, [3, 3.6, 3.6, 4.8]);
    const r1a = g.racks.get("r1-a" as RackId);
    expect(r1a?.box.max.y).toBe(2);
    // The Rack_Slots fill the 1.80 m between the plinth top and the top-cap bottom (hall-polish).
    expect(r1a?.slotHeight).toBeCloseTo(0.09);
    expectVec(r1a?.beacon, [2.7, BEACON_BASE_HEIGHT, 1.8]);
  });

  it("alternates the facing so that neighbouring Rows share an aisle", () => {
    const row1 = g.rows.get("row-1" as RowId);
    const row2 = g.rows.get("row-2" as RowId);
    expect(row1?.facing).toBe(-1);
    expect(row2?.facing).toBe(1);
    expectRect(row1?.frontAisle.rect, [0, 0, 3.6, 1.2]);
    expectRect(row1?.rearAisle.rect, [0, 2.4, 3.6, 3.6]);
    expectRect(row2?.rearAisle.rect, [0, 2.4, 3.6, 3.6]);
    expectRect(row2?.frontAisle.rect, [0, 4.8, 3.6, 6]);
    expectRect(g.rows.get("row-3" as RowId)?.frontAisle.rect, [6, 0, 8.4, 1.2]);
    expect(g.aisles).toHaveLength(6);
    for (const aisle of g.aisles) {
      expect(aisle.rect.maxZ - aisle.rect.minZ).toBeGreaterThanOrEqual(1.2 - 1e-9);
    }
  });

  it("orients the Rack faces and transform to the Row's facing", () => {
    const r1a = g.racks.get("r1-a" as RackId);
    expect(r1a?.frontFace.normal).toEqual({ x: 0, y: 0, z: -1 });
    expect(r1a?.frontFace.right).toEqual({ x: -1, y: 0, z: 0 });
    expect(r1a?.rearFace.normal).toEqual({ x: 0, y: 0, z: 1 });
    expectVec(r1a?.frontFace.center, [2.7, 1, 1.2]);
    // Rack-local +z is the front normal, so the local front centre maps onto the front face.
    const local = r1a ? transformPoint(r1a.transform, { x: 0, y: 1, z: 0.6 }) : undefined;
    expectVec(local, [2.7, 1, 1.2]);
  });

  it("places Equipment in its Rack_Slots, counting from the bottom", () => {
    const vm = g.equipment.get("conn:vm-1" as EntityKey);
    expect(vm?.rack).toBe("r1-a");
    // Slots 3-4 of 20 from the plinth top at 0.08 m, 0.09 m each, 2 mm off each end.
    expect(vm?.box.min.y).toBeCloseTo(0.262);
    expect(vm?.box.max.y).toBeCloseTo(0.438);
    expect(vm?.frontFace.height).toBeCloseTo(0.176);
    expect(vm?.frontFace.center.y).toBeCloseTo(0.35);
    // The face is 0.480 m wide and 16 mm behind the Rack's outer plane (z = 1.2 for this Row).
    expect(vm?.frontFace.width).toBeCloseTo(0.48);
    expect(vm?.frontFace.center.z).toBeCloseTo(1.216);
  });

  it("puts the Cable_Trays above every Row and across the cross aisle", () => {
    expect(g.cableTrays).toHaveLength(4);
    for (const tray of g.cableTrays) expect(tray.box.min.y).toBe(TRAY_BOTTOM_HEIGHT);
    const row1 = g.rows.get("row-1" as RowId)?.tray;
    expectVec(row1?.from, [2.4, 2.85, 1.8]);
    expectVec(row1?.to, [4.8, 2.85, 1.8]);
    const cross = g.cableTrays.find((t) => t.kind === "cross");
    expectVec(cross?.from, [4.8, 2.85, 1.8]);
    expectVec(cross?.to, [4.8, 2.85, 4.2]);
  });

  it("puts a Row sign at both ends of each Row at eye height, the outer one on the Cooling_Unit", () => {
    const [start, end] = g.rows.get("row-1" as RowId)?.signs ?? [];
    expect(start?.face.normal).toEqual({ x: -1, y: 0, z: 0 });
    expect(end?.face.normal).toEqual({ x: 1, y: 0, z: 0 });
    // The outer (start) end of a near-column Row carries the Cooling_Unit, 0.6 m long.
    expectVec(start?.face.center, [1.79, EYE_HEIGHT, 1.8]);
    expectVec(end?.face.center, [3.61, EYE_HEIGHT, 1.8]);
    const [start3, end3] = g.rows.get("row-3" as RowId)?.signs ?? [];
    expectVec(start3?.face.center, [5.99, EYE_HEIGHT, 1.8]);
    expectVec(end3?.face.center, [7.21, EYE_HEIGHT, 1.8]);
  });

  it("puts the Hall_Entrance on the cross aisle at the near end, facing the far wall", () => {
    expectVec(g.entrance.position, [4.8, 1.6, 0.6]);
    expect(g.entrance.heading).toBe(0);
    expect(isWalkable(g, { x: g.entrance.position.x, z: g.entrance.position.z })).toBe(true);
  });

  it("is deterministic and raises aisle widths below 1.2 m", () => {
    expect(placeHall(hall, NARROW)).toEqual(g);
    expect(placeHall(hall)).toEqual(placeHall(hall));
    const narrow = placeHall(hall, { aisleWidth: 0.5, crossAisleWidth: 0.1 });
    expect(narrow.options).toEqual({ aisleWidth: 1.2, crossAisleWidth: 1.2 });
  });
});

describe("placeHall with the default options", () => {
  const g = placeHall(hall);

  it("uses 3.0 m aisles, the end aisles included, and the 2.4 m cross aisle", () => {
    expect(g.options).toEqual({ aisleWidth: DEFAULT_AISLE_WIDTH, crossAisleWidth: 2.4 });
    expect(DEFAULT_AISLE_WIDTH).toBe(3);
    // End aisles 3.0 m beside 0.6 m Cooling_Units, near column 1.8 m, cross aisle 2.4 m, far
    // column 0.6 m; two Rows of 1.2 m in the near column between three 3.0 m aisles.
    expectRect(g.bounds, [0, 0, 12, 11.4]);
    expectRect(g.crossAisle, [5.4, 0, 7.8, 11.4]);
    expectRect(g.rows.get("row-1" as RowId)?.footprint, [4.2, 3, 5.4, 4.2]);
    expectRect(g.rows.get("row-2" as RowId)?.footprint, [3.6, 7.2, 5.4, 8.4]);
    expectRect(g.rows.get("row-3" as RowId)?.footprint, [7.8, 3, 8.4, 4.2]);
    // The end aisle between the wall and the longest Row's Cooling_Unit keeps 3.0 m.
    expect(Math.min(...g.obstacles.map((o) => o.minX))).toBeCloseTo(3, 9);
    expect(g.bounds.maxX - Math.max(...g.obstacles.map((o) => o.maxX))).toBeCloseTo(3, 9);
    for (const aisle of g.aisles) {
      expect(aisle.rect.maxZ - aisle.rect.minZ).toBeCloseTo(3, 9);
    }
  });

  it("puts the Hall_Entrance on the cross aisle, half an aisle from the near wall, level", () => {
    expectVec(g.entrance.position, [6.6, EYE_HEIGHT, 1.5]);
    expect(g.entrance.heading).toBe(0);
    expect(g.entrance.pitch).toBe(0);
    expect(isWalkable(g, { x: g.entrance.position.x, z: g.entrance.position.z })).toBe(true);
  });
});

describe("clampToWalkable", () => {
  const g = placeHall(hall, NARROW);

  it("returns a walkable point unchanged", () => {
    const p = { x: 0.5, z: 0.5 };
    expect(clampToWalkable(g, p)).toBe(p);
    const onRackFace = { x: 2, z: 1.2 };
    expect(clampToWalkable(g, onRackFace)).toBe(onRackFace);
  });

  it("moves a point inside a Row to the nearest edge of the Row", () => {
    expect(clampToWalkable(g, { x: 2, z: 1.3 })).toEqual({ x: 2, z: 1.2 });
    const q = clampToWalkable(g, { x: 1.3, z: 4.2 });
    expect(q.x).toBeCloseTo(1.2);
    expect(q.z).toBe(4.2);
    expect(isWalkable(g, q)).toBe(true);
  });

  it("moves a point outside the walls onto the walls", () => {
    expect(clampToWalkable(g, { x: -1, z: 3 })).toEqual({ x: 0, z: 3 });
    const corner = clampToWalkable(g, { x: 10, z: 10 });
    expect(corner.x).toBeCloseTo(8.4);
    expect(corner.z).toBeCloseTo(6);
  });
});

describe("ray helpers", () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2, z: 1 } };

  it("finds the interval of a ray through a box", () => {
    const hit = rayBoxInterval(
      { origin: { x: -1, y: 1, z: 0.5 }, direction: { x: 1, y: 0, z: 0 } },
      box,
    );
    expect(hit).toEqual({ tNear: 1, tFar: 2 });
    expect(
      rayBoxInterval({ origin: { x: -1, y: 3, z: 0.5 }, direction: { x: 1, y: 0, z: 0 } }, box),
    ).toBeNull();
  });

  it("does not count a segment that only grazes the top of a box as crossing it", () => {
    expect(segmentCrossesBox({ x: -1, y: 2, z: 0.5 }, { x: 2, y: 2, z: 0.5 }, box)).toBe(false);
    expect(segmentCrossesBox({ x: -1, y: 1.9, z: 0.5 }, { x: 2, y: 2.1, z: 0.5 }, box)).toBe(true);
    expect(segmentCrossesBox({ x: -1, y: 1, z: 0.5 }, { x: -0.5, y: 1, z: 0.5 }, box)).toBe(false);
  });
});
