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
import { zoneBlockId } from "./blocks.js";
import {
  BEACON_BASE_HEIGHT,
  clampToWalkable,
  DEFAULT_AISLE_WIDTH,
  ENTRANCE_PITCH,
  EYE_HEIGHT,
  isWalkable,
  placeHall,
  TRAY_BOTTOM_HEIGHT,
  temperatureAisleKind,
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

// Two Zone_Blocks. zone-a holds row-1 and row-3 on the near side and row-2 on the far side;
// zone-b holds row-4, beyond one Block_Aisle. Row 3 lists its Racks out of position order, and
// the Rows are listed out of position order.
const hall: DataHall = {
  id: "conn:region-1" as DataHallId,
  connectionId: "conn" as ConnectionId,
  regionName: "region-1",
  rows: [
    {
      id: "row-3" as RowId,
      position: 3,
      availabilityZone: "zone-a",
      racks: [rack("r3-c", 3, 40), rack("r3-a", 1, 40), rack("r3-b", 2, 40)],
    },
    {
      id: "row-1" as RowId,
      position: 1,
      availabilityZone: "zone-a",
      racks: [rack("r1-a", 1, 20, ["conn:vm-1"]), rack("r1-b", 2, 40)],
    },
    { id: "row-4" as RowId, position: 4, availabilityZone: "zone-b", racks: [rack("r4-a", 1, 40)] },
    { id: "row-2" as RowId, position: 2, availabilityZone: "zone-a", racks: [rack("r2-a", 1, 40)] },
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
// `low-equipment-not-visible`). The longest Row holds 3 Racks, so W = 5 and each side is
// S = 1.2 + 0.6 + 5 × 0.6 = 4.8 m wide (hall-polish design choice 48). The Racks_Per_Row of 3
// only bounds the Free_Rack_Positions.
const NARROW = { aisleWidth: 1.2, racksPerRow: 3 } as const;

describe("placeHall", () => {
  const g = placeHall(hall, NARROW);

  it("lays the Rows of each block out on the two sides of one cross aisle", () => {
    // Sides 4.8 m wide around the 2.4 m cross aisle. With the 1.0 m Rack depth, zone-a spans z
    // 1.2 to 4.4 (two near Rows and one aisle), the Block_Aisle 1.8 m (1.5 a), zone-b z 6.2 to
    // 7.2, and an outer aisle.
    expectRect(g.bounds, [0, 0, 12, 8.4]);
    expectRect(g.crossAisle, [4.8, 0, 7.2, 8.4]);
    expect(g.blocks.map((b) => b.id)).toEqual([zoneBlockId("zone-a"), zoneBlockId("zone-b")]);
    expect(g.blocks[0]?.near).toEqual(["row-1", "row-3"]);
    expect(g.blocks[0]?.far).toEqual(["row-2"]);
    expect(g.blocks[1]?.near).toEqual(["row-4"]);
    expect(g.blockAisles).toHaveLength(1);
    expectRect(g.blockAisles[0]?.rect, [0, 4.4, 12, 6.2]);
    expectRect(g.blockAisles[0]?.crossing, [4.8, 4.4, 7.2, 6.2]);
    const placed = (id: string) => g.rows.get(id as RowId);
    expect([1, 2, 3, 4].map((n) => placed(`row-${n}`)?.side)).toEqual([
      "near",
      "far",
      "near",
      "near",
    ]);
    expect([1, 2, 3, 4].map((n) => placed(`row-${n}`)?.indexInBlock)).toEqual([0, 1, 2, 0]);
    expect([1, 2, 3, 4].map((n) => placed(`row-${n}`)?.indexOnSide)).toEqual([0, 0, 1, 0]);
    // Every Row's inner end is at the cross aisle.
    expectRect(placed("row-1")?.footprint, [3.6, 1.2, 4.8, 2.2]);
    expectRect(placed("row-2")?.footprint, [7.2, 1.2, 7.8, 2.2]);
    expectRect(placed("row-3")?.footprint, [3, 3.4, 4.8, 4.4]);
    expectRect(placed("row-4")?.footprint, [4.2, 6.2, 4.8, 7.2]);
    // Each obstacle takes in the Row's Cooling_Unit at its outer end.
    expect(g.obstacles).toHaveLength(4);
    expectRect(g.obstacles[0], [3, 1.2, 4.8, 2.2]);
    expectRect(g.obstacles[1], [7.2, 1.2, 8.4, 2.2]);
  });

  it("places Racks side by side along x in position order", () => {
    expect(g.rows.get("row-3" as RowId)?.racks).toEqual(["r3-a", "r3-b", "r3-c"]);
    expectRect(g.racks.get("r3-a" as RackId)?.footprint, [3, 3.4, 3.6, 4.4]);
    expectRect(g.racks.get("r3-c" as RackId)?.footprint, [4.2, 3.4, 4.8, 4.4]);
    const r1a = g.racks.get("r1-a" as RackId);
    expect(r1a?.box.max.y).toBe(2);
    // The Rack_Slots fill the 1.80 m between the plinth top and the top-cap bottom (hall-polish).
    expect(r1a?.slotHeight).toBeCloseTo(0.09);
    expectVec(r1a?.beacon, [3.9, BEACON_BASE_HEIGHT, 1.7]);
  });

  it("closes each Rack with a Rack_Core between the posts and the Equipment face planes", () => {
    // hall-polish Requirement 38, criterion 1; design choice 41. r1-a stands on x 3.6 to 4.2 and
    // z 1.2 to 2.2: the 0.484 m between the posts, the 1.80 m of the Rack_Slots, and the 0.968 m
    // between the Equipment boxes' front and rear planes, 16 mm inside each outer plane.
    const core = g.racks.get("r1-a" as RackId)?.core;
    expectVec(core?.min, [3.658, 0.08, 1.216]);
    expectVec(core?.max, [4.142, 1.88, 2.184]);
    const vm = g.equipment.get("conn:vm-1" as EntityKey);
    expect(vm?.box.min.z).toBeCloseTo(core?.min.z ?? Number.NaN, 9);
    expect(vm?.box.max.z).toBeCloseTo(core?.max.z ?? Number.NaN, 9);
    // The same box in a Rack without Equipment: the Rack_Core does not depend on the units.
    const empty = g.racks.get("r3-a" as RackId)?.core;
    expect((empty?.max.x ?? 0) - (empty?.min.x ?? 0)).toBeCloseTo(0.484, 9);
    expect((empty?.max.z ?? 0) - (empty?.min.z ?? 0)).toBeCloseTo(0.968, 9);
  });

  it("alternates the facing so that neighbouring Rows on one side of a block share an aisle", () => {
    const row1 = g.rows.get("row-1" as RowId);
    const row2 = g.rows.get("row-2" as RowId);
    const row3 = g.rows.get("row-3" as RowId);
    const row4 = g.rows.get("row-4" as RowId);
    expect([row1?.facing, row2?.facing, row3?.facing, row4?.facing]).toEqual([-1, -1, 1, -1]);
    expectRect(row1?.frontAisle.rect, [0, 0, 4.8, 1.2]);
    expect(row1?.frontAisle.kind).toBe("outer");
    expectRect(row1?.rearAisle.rect, [0, 2.2, 4.8, 3.4]);
    expectRect(row3?.rearAisle.rect, [0, 2.2, 4.8, 3.4]);
    expect([row1?.rearAisle.kind, row3?.rearAisle.kind]).toEqual(["shared", "shared"]);
    // row-3 faces the Block_Aisle, and row-4 faces it from beyond.
    expectRect(row3?.frontAisle.rect, [0, 4.4, 4.8, 6.2]);
    expectRect(row4?.frontAisle.rect, [0, 4.4, 4.8, 6.2]);
    expect([row3?.frontAisle.kind, row4?.frontAisle.kind]).toEqual(["block", "block"]);
    expectRect(row4?.rearAisle.rect, [0, 7.2, 4.8, 8.4]);
    // row-2, alone on the far side, has outer aisles on both faces.
    expectRect(row2?.frontAisle.rect, [7.2, 0, 12, 1.2]);
    expectRect(row2?.rearAisle.rect, [7.2, 2.2, 12, 3.4]);
    expect(row2?.rearAisle.kind).toBe("outer");
    expect(g.aisles).toHaveLength(8);
    for (const aisle of g.aisles) {
      expect(aisle.rect.maxZ - aisle.rect.minZ).toBeGreaterThanOrEqual(1.2 - 1e-9);
    }
  });

  it("orients the Rack faces and transform to the Row's facing", () => {
    const r1a = g.racks.get("r1-a" as RackId);
    expect(r1a?.frontFace.normal).toEqual({ x: 0, y: 0, z: -1 });
    expect(r1a?.frontFace.right).toEqual({ x: -1, y: 0, z: 0 });
    expect(r1a?.rearFace.normal).toEqual({ x: 0, y: 0, z: 1 });
    expectVec(r1a?.frontFace.center, [3.9, 1, 1.2]);
    // Rack-local +z is the front normal, so the local front centre, half the 1.0 m depth ahead,
    // maps onto the front face.
    const local = r1a ? transformPoint(r1a.transform, { x: 0, y: 1, z: 0.5 }) : undefined;
    expectVec(local, [3.9, 1, 1.2]);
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

  it("puts the Cable_Trays above every Row and one cross tray through every block", () => {
    expect(g.cableTrays).toHaveLength(5);
    for (const tray of g.cableTrays) expect(tray.box.min.y).toBe(TRAY_BOTTOM_HEIGHT);
    const row1 = g.rows.get("row-1" as RowId)?.tray;
    expectVec(row1?.from, [3.6, 2.85, 1.7]);
    expectVec(row1?.to, [6, 2.85, 1.7]);
    const row2 = g.rows.get("row-2" as RowId)?.tray;
    expectVec(row2?.from, [6, 2.85, 1.7]);
    expectVec(row2?.to, [7.8, 2.85, 1.7]);
    // From the first Row band of zone-a to the last of zone-b, across the Block_Aisle.
    const cross = g.cableTrays.find((t) => t.kind === "cross");
    expectVec(cross?.from, [6, 2.85, 1.7]);
    expectVec(cross?.to, [6, 2.85, 6.7]);
    // Every Row tray meets the cross tray at the spine.
    for (const row of g.rows.values()) {
      const spineEnd = row.side === "near" ? row.tray.to : row.tray.from;
      expect(spineEnd.x).toBeCloseTo(6, 9);
      expect(spineEnd.z).toBeGreaterThanOrEqual((cross?.from.z ?? 0) - 1e-9);
      expect(spineEnd.z).toBeLessThanOrEqual((cross?.to.z ?? 0) + 1e-9);
    }
  });

  it("puts a Row sign at both ends of each Row at eye height, the outer one on the Cooling_Unit", () => {
    const [start, end] = g.rows.get("row-1" as RowId)?.signs ?? [];
    expect(start?.face.normal).toEqual({ x: -1, y: 0, z: 0 });
    expect(end?.face.normal).toEqual({ x: 1, y: 0, z: 0 });
    // The outer (start) end of a near-side Row carries the Cooling_Unit, 0.6 m long.
    expectVec(start?.face.center, [2.99, EYE_HEIGHT, 1.7]);
    expectVec(end?.face.center, [4.81, EYE_HEIGHT, 1.7]);
    const [start2, end2] = g.rows.get("row-2" as RowId)?.signs ?? [];
    expectVec(start2?.face.center, [7.19, EYE_HEIGHT, 1.7]);
    expectVec(end2?.face.center, [8.41, EYE_HEIGHT, 1.7]);
  });

  it("puts the Hall_Entrance on the cross aisle at the near end, facing the far wall", () => {
    expectVec(g.entrance.position, [6, 1.6, 0.6]);
    expect(g.entrance.heading).toBe(0);
    expect(isWalkable(g, { x: g.entrance.position.x, z: g.entrance.position.z })).toBe(true);
  });

  it("is deterministic and raises aisle widths below 1.2 m", () => {
    expect(placeHall(hall, NARROW)).toEqual(g);
    expect(placeHall(hall)).toEqual(placeHall(hall));
    const narrow = placeHall(hall, { aisleWidth: 0.5, crossAisleWidth: 0.1 });
    expect(narrow.options).toEqual({ aisleWidth: 1.2, crossAisleWidth: 1.2, racksPerRow: 20 });
  });

  it("keeps a whole Racks_Per_Row from 1 to 50 and puts 20 in place of any other value", () => {
    for (const kept of [1, 7, 20, 50]) {
      expect(placeHall(hall, { racksPerRow: kept }).options.racksPerRow).toBe(kept);
    }
    for (const replaced of [0, -3, 51, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(placeHall(hall, { racksPerRow: replaced }).options.racksPerRow).toBe(20);
    }
    expect(placeHall(hall).options.racksPerRow).toBe(20);
  });
});

describe("placeHall with the default options", () => {
  const g = placeHall(hall);

  it("uses 2.0 m aisles, the end aisles included, and the 2.4 m cross aisle", () => {
    expect(g.options).toEqual({
      aisleWidth: DEFAULT_AISLE_WIDTH,
      crossAisleWidth: 2.4,
      racksPerRow: 20,
    });
    expect(DEFAULT_AISLE_WIDTH).toBe(2);
    // The longest Row holds 3 Racks, so W = 5 and each side is S = 2.0 + 0.6 + 5 × 0.6 = 5.6 m
    // wide around the 2.4 m cross aisle (hall-polish design choices 48 and 51). Along the hall,
    // with the 1.0 m Rack depth: zone-a 4.0 m (two Rows and one aisle) from z = 2, the 3.0 m
    // Block_Aisle, zone-b 1.0 m, and the 2.0 m outer aisle.
    expect(g.sideRacks).toBe(5);
    expectRect(g.bounds, [0, 0, 13.6, 12]);
    expectRect(g.crossAisle, [5.6, 0, 8, 12]);
    expectRect(g.blockAisles[0]?.rect, [0, 6, 13.6, 9]);
    expectRect(g.rows.get("row-1" as RowId)?.footprint, [4.4, 2, 5.6, 3]);
    expectRect(g.rows.get("row-2" as RowId)?.footprint, [8, 2, 8.6, 3]);
    expectRect(g.rows.get("row-3" as RowId)?.footprint, [3.8, 5, 5.6, 6]);
    expectRect(g.rows.get("row-4" as RowId)?.footprint, [5, 9, 5.6, 10]);
    // The end aisle between the side wall and a Row of r Racks with its Cooling_Unit is
    // a + 0.6 (W - r) wide.
    for (const row of g.rows.values()) {
      const obstacle = g.obstacles.find(
        (o) =>
          o.minZ === row.footprint.minZ &&
          o.minX <= row.footprint.minX &&
          o.maxX >= row.footprint.maxX,
      );
      expect(obstacle).toBeDefined();
      if (obstacle === undefined) continue;
      const endAisle = row.side === "near" ? obstacle.minX : g.bounds.maxX - obstacle.maxX;
      expect(endAisle).toBeCloseTo(2 + 0.6 * (5 - row.racks.length), 9);
    }
    for (const aisle of g.aisles) {
      expect(aisle.rect.maxZ - aisle.rect.minZ).toBeCloseTo(aisle.kind === "block" ? 3 : 2, 9);
    }
  });

  it("sizes the sides for the longest Row in steps of five, not for Racks_Per_Row", () => {
    // hall-polish Requirement 44, criteria 1 and 3: the longest Row of 3 Racks gives W = 5 and
    // S = 2.0 + 0.6 + 5 × 0.6 = 5.6 at any Racks_Per_Row.
    for (const racksPerRow of [1, 5, 50]) {
      const same = placeHall(hall, { racksPerRow });
      expect(same.sideRacks).toBe(5);
      expectRect(same.crossAisle, [5.6, 0, 8, 12]);
      expect(same.bounds.maxX).toBeCloseTo(13.6, 9);
      expect(same.entrance.position.x).toBeCloseTo(6.8, 9);
    }
    // A sixth Rack in row-3 rounds W up to 10: S = 2.0 + 0.6 + 10 × 0.6 = 8.6.
    const longer: DataHall = {
      ...hall,
      rows: hall.rows.map((row) =>
        row.id === "row-3"
          ? { ...row, racks: [...row.racks, ...[4, 5, 6].map((p) => rack(`r3-${p}`, p, 40))] }
          : row,
      ),
    };
    const ten = placeHall(longer);
    expect(ten.sideRacks).toBe(10);
    expectRect(ten.crossAisle, [8.6, 0, 11, 12]);
    expect(ten.bounds.maxX).toBeCloseTo(19.6, 9);
    expect(ten.entrance.position.x).toBeCloseTo(9.8, 9);
  });

  it("puts the Hall_Entrance on the cross aisle, half an aisle from the near wall, looking down by ENTRANCE_PITCH", () => {
    expectVec(g.entrance.position, [6.8, EYE_HEIGHT, 1]);
    expect(g.entrance.heading).toBe(0);
    expect(ENTRANCE_PITCH).toBeCloseTo((-12 * Math.PI) / 180, 12);
    expect(g.entrance.pitch).toBe(ENTRANCE_PITCH);
    expect(isWalkable(g, { x: g.entrance.position.x, z: g.entrance.position.z })).toBe(true);
  });
});

describe("clampToWalkable", () => {
  const g = placeHall(hall, NARROW);

  it("returns a walkable point unchanged", () => {
    const p = { x: 0.5, z: 0.5 };
    expect(clampToWalkable(g, p)).toBe(p);
    const onRackFace = { x: 3.2, z: 1.2 };
    expect(clampToWalkable(g, onRackFace)).toBe(onRackFace);
  });

  it("moves a point inside a Row to the nearest edge of the Row", () => {
    expect(clampToWalkable(g, { x: 3.2, z: 1.3 })).toEqual({ x: 3.2, z: 1.2 });
    const q = clampToWalkable(g, { x: 2.5, z: 4.2 });
    expect(q.x).toBeCloseTo(2.4);
    expect(q.z).toBe(4.2);
    expect(isWalkable(g, q)).toBe(true);
  });

  it("moves a point outside the walls onto the walls", () => {
    expect(clampToWalkable(g, { x: -1, z: 3 })).toEqual({ x: 0, z: 3 });
    const corner = clampToWalkable(g, { x: 13, z: 10 });
    expect(corner.x).toBeCloseTo(12);
    expect(corner.z).toBeCloseTo(8.4);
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

describe("temperatureAisleKind", () => {
  const seg = (kind: "shared" | "outer" | "block", face: "front" | "rear") => ({
    rect: { minX: 0, minZ: 0, maxX: 1, maxZ: 1 } as Rect,
    row: "r" as RowId,
    face,
    kind,
  });
  it("classes shared aisles by face and leaves outer and block aisles unclassed", () => {
    expect(temperatureAisleKind(seg("shared", "front"))).toBe("cold");
    expect(temperatureAisleKind(seg("shared", "rear"))).toBe("hot");
    for (const face of ["front", "rear"] as const) {
      expect(temperatureAisleKind(seg("outer", face))).toBeNull();
      expect(temperatureAisleKind(seg("block", face))).toBeNull();
    }
  });
});
