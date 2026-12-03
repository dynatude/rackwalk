// Unit tests for the room Decoration of `placeHall` (hall-polish task 8.6): the door, ceiling,
// walls, Cooling_Units with their Row signs, aisle signs, and Light_Fixtures.
// Requirements 5.1, 5.4, 5.5, 5.6, 5.7, 6.1.
import type {
  ConnectionId,
  DataHall,
  DataHallId,
  EntityKey,
  KindName,
  Rack,
  RackId,
  Row,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  AISLE_SIGN_BOTTOM_HEIGHT,
  FLOOR_TILE_SIZE,
  type HallGeometry,
  placeHall,
  RACK_HEIGHT,
  ROW_SIGN_OFFSET,
  temperatureAisleKind,
} from "./place-hall.js";
import { headingDirection, type PlaneRect, type Rect } from "./vec.js";

const EPS = 1e-9;
const HALL_ID = "sim:region-1" as DataHallId;

function rack(row: number, position: number): Rack {
  return {
    id: `${HALL_ID}/row-${row}/rack-${position}` as RackId,
    position,
    rackKind: "vm-rack" as KindName,
    slotCount: 40,
    placements: [
      {
        entityKey: `sim:vm-${row}-${position}` as EntityKey,
        equipmentKind: "vm-server" as KindName,
        firstSlot: 1,
        slotSpan: 1,
      },
    ],
  };
}

function row(n: number, rackCount: number, zone = "zone-a"): Row {
  return {
    id: `${HALL_ID}/row-${n}` as RowId,
    position: n,
    availabilityZone: zone,
    racks: Array.from({ length: rackCount }, (_, k) => rack(n, k + 1)),
  };
}

// Two Zone_Blocks. zone-a holds six Rows: row-1, row-3, and row-5 on the near side, row-2,
// row-4, and row-6 on the far side; row-6 is empty. zone-b holds row-7, beyond one Block_Aisle.
const hall: DataHall = {
  id: HALL_ID,
  connectionId: "sim" as ConnectionId,
  regionName: "region-1",
  rows: [row(1, 3), row(2, 2), row(3, 4), row(4, 1), row(5, 2), row(6, 0), row(7, 2, "zone-b")],
};

const g: HallGeometry = placeHall(hall);
const d = g.decoration;
const rowId = (n: number): RowId => `${HALL_ID}/row-${n}` as RowId;

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPS;
}

function rectOf(r: Rect): number[] {
  return [r.minX, r.minZ, r.maxX, r.maxZ];
}

describe("placeHall room Decoration", () => {
  it("lays 0.6 m floor tiles over the bounds (5.1)", () => {
    expect(rectOf(d.floor.rect)).toEqual(rectOf(g.bounds));
    expect(d.floor.tileSize).toBe(FLOOR_TILE_SIZE);
    expect(d.floor.jointWidth).toBeGreaterThan(0);
  });

  it("puts the door in the wall behind the Hall_Entrance, centred on its heading (5.6)", () => {
    const e = g.entrance.position;
    const forward = headingDirection(g.entrance.heading);
    const c = d.door.face.center;
    const dx = c.x - e.x;
    const dz = c.z - e.z;
    // On the line of the heading, behind the entrance, facing it.
    expect(Math.abs(dx * forward.z - dz * forward.x)).toBeLessThanOrEqual(EPS);
    expect(dx * forward.x + dz * forward.z).toBeLessThan(0);
    expect(d.door.face.normal.x * forward.x + d.door.face.normal.z * forward.z).toBeGreaterThan(0);
    // In the near wall, which lies behind a heading of 0.
    const near = d.walls[0];
    expect(d.door.box.min.z).toBeLessThanOrEqual(near.max.z);
    expect(d.door.box.max.z).toBeGreaterThanOrEqual(near.max.z);
    expect(d.door.box.min.x).toBeGreaterThanOrEqual(near.min.x);
    expect(d.door.box.max.x).toBeLessThanOrEqual(near.max.x);
    expect(d.door.box.max.y).toBeLessThanOrEqual(d.ceiling.height);
  });

  it("hangs the ceiling at least 3.4 m over the whole floor (5.5)", () => {
    expect(d.ceiling.height).toBeGreaterThanOrEqual(3.4);
    expect(rectOf(d.ceiling.rect)).toEqual(rectOf(g.bounds));
  });

  it("closes the bounds with walls from the floor to the ceiling (5.5)", () => {
    const b = g.bounds;
    const [near, far, start, end] = d.walls;
    for (const w of d.walls) {
      expect(w.min.y).toBe(0);
      expect(w.max.y).toBe(d.ceiling.height);
    }
    expect(near.max.z).toBe(b.minZ);
    expect(far.min.z).toBe(b.maxZ);
    for (const w of [near, far]) {
      expect(w.min.x).toBeLessThanOrEqual(b.minX);
      expect(w.max.x).toBeGreaterThanOrEqual(b.maxX);
    }
    expect(start.max.x).toBe(b.minX);
    expect(end.min.x).toBe(b.maxX);
    for (const w of [start, end]) {
      expect(w.min.z).toBeLessThanOrEqual(b.minZ);
      expect(w.max.z).toBeGreaterThanOrEqual(b.maxZ);
    }
  });

  it("stands a Cooling_Unit at the outer end of each Row with Racks, with the Row sign on its end face (5.7)", () => {
    expect(d.coolingUnits.map((u) => u.row).sort()).toEqual([1, 2, 3, 4, 5, 7].map(rowId).sort());
    for (const unit of d.coolingUnits) {
      const placement = g.rows.get(unit.row);
      expect(placement).toBeDefined();
      if (placement === undefined) continue;
      const f = placement.footprint;
      expect(unit.end).toBe(placement.side === "near" ? "start" : "end");
      if (unit.end === "start") expect(unit.box.max.x).toBe(f.minX);
      else expect(unit.box.min.x).toBe(f.maxX);
      expect([unit.box.min.z, unit.box.max.z]).toEqual([f.minZ, f.maxZ]);
      expect(unit.box.min.y).toBe(0);
      expect(unit.box.max.y).toBeLessThanOrEqual(RACK_HEIGHT);

      const outerX = unit.end === "start" ? unit.box.min.x : unit.box.max.x;
      expect(unit.endFace.center.x).toBe(outerX);
      const sign = placement.signs.find((s) => s.end === unit.end);
      expect(sign).toBeDefined();
      if (sign !== undefined) expectOnFace(sign.face, unit.endFace);
    }
    const empty = g.rows.get(rowId(6));
    expect(empty?.racks).toEqual([]);
  });

  it("hangs an aisle sign at least 2.7 m high above each end of each Cold_Aisle and Hot_Aisle (5.4)", () => {
    // Only neighbouring Rows on one side of one block pair up; row-7, alone in zone-b, and the
    // Block_Aisle before it take no aisle sign.
    const aisles = d.temperatureAisles.map((a) => `${a.kind} ${a.rows.join(" ")}`).sort();
    expect(aisles).toEqual(
      [
        `hot ${rowId(1)} ${rowId(3)}`,
        `cold ${rowId(3)} ${rowId(5)}`,
        `hot ${rowId(2)} ${rowId(4)}`,
        `cold ${rowId(4)} ${rowId(6)}`,
      ].sort(),
    );
    const signs = d.aisleSigns.map((s) => `${s.title} ${s.end} ${s.rowNames.join(" ")}`).sort();
    const expected = [
      ["Hot aisle", "row-1 row-3"],
      ["Cold aisle", "row-3 row-5"],
      ["Hot aisle", "row-2 row-4"],
      ["Cold aisle", "row-4 row-6"],
    ].flatMap(([title, names]) => [`${title} start ${names}`, `${title} end ${names}`]);
    expect(signs).toEqual(expected.sort());
    // Each kind is the one that temperatureAisleKind gives the shared aisle segment it covers.
    for (const ta of d.temperatureAisles) {
      const z = (ta.rect.minZ + ta.rect.maxZ) / 2;
      const kinds = g.aisles
        .filter((a) => close((a.rect.minZ + a.rect.maxZ) / 2, z))
        .map(temperatureAisleKind);
      expect(kinds.length).toBeGreaterThan(0);
      for (const k of kinds) expect(k).toBe(ta.kind);
    }
    for (const s of d.aisleSigns) {
      expect(s.title).toBe(s.kind === "cold" ? "Cold aisle" : "Hot aisle");
      expect(s.face.center.y - s.face.height / 2).toBeGreaterThanOrEqual(
        AISLE_SIGN_BOTTOM_HEIGHT - EPS,
      );
      expect(AISLE_SIGN_BOTTOM_HEIGHT).toBeGreaterThanOrEqual(2.7);
    }
  });

  it("runs a Light_Fixture at least 2.7 m high along every front, rear, outer, block, and cross aisle (6.1)", () => {
    for (const f of d.lightFixtures) {
      expect(f.from.y).toBeGreaterThanOrEqual(2.7);
      expect(f.box.min.y).toBeGreaterThanOrEqual(2.7);
      expect(f.box.max.y).toBeLessThanOrEqual(d.ceiling.height);
    }
    const missing: string[] = [];
    for (const aisle of g.aisles) {
      const r = aisle.rect;
      const z = (r.minZ + r.maxZ) / 2;
      const kind = aisle.kind === "shared" ? aisle.face : aisle.kind;
      const found = d.lightFixtures.some(
        (f) =>
          f.aisle === kind &&
          close(f.from.z, z) &&
          close(f.to.z, z) &&
          Math.min(f.from.x, f.to.x) >= r.minX - EPS &&
          Math.max(f.from.x, f.to.x) <= r.maxX + EPS &&
          Math.max(f.from.x, f.to.x) - Math.min(f.from.x, f.to.x) >= (r.maxX - r.minX) / 2,
      );
      if (!found) missing.push(`${aisle.face} aisle of ${aisle.row} (${kind})`);
    }
    expect(missing).toEqual([]);

    // One Block_Aisle, lit by one fixture on each side of the cross aisle.
    expect(g.blockAisles).toHaveLength(1);
    const block = d.lightFixtures.filter((f) => f.aisle === "block");
    expect(block).toHaveLength(2);
    const bz = g.blockAisles.map((b) => (b.rect.minZ + b.rect.maxZ) / 2)[0] ?? Number.NaN;
    for (const f of block) expect(close(f.from.z, bz) && close(f.to.z, bz)).toBe(true);

    const cross = d.lightFixtures.filter((f) => f.aisle === "cross");
    expect(cross).toHaveLength(1);
    const cx = (g.crossAisle.minX + g.crossAisle.maxX) / 2;
    const c = cross[0];
    expect(c !== undefined && close(c.from.x, cx) && close(c.to.x, cx)).toBe(true);
    expect(d.lightFixtures.some((f) => f.aisle === "front")).toBe(true);
    expect(d.lightFixtures.some((f) => f.aisle === "rear")).toBe(true);
  });

  it("gives the Block_Aisle between two zones no temperature aisle and no sign, only its two block Light_Fixtures (5.2, 5.4, 5.14, 6.1)", () => {
    const twoZones: DataHall = {
      ...hall,
      rows: [row(1, 2), row(2, 2), row(3, 2), row(4, 2, "zone-b"), row(5, 2, "zone-b")],
    };
    const g2 = placeHall(twoZones);
    const d2 = g2.decoration;
    expect(g2.blockAisles).toHaveLength(1);
    const br = g2.blockAisles[0]?.rect;
    expect(br).toBeDefined();
    if (br === undefined) return;
    const insideZ = (z: number) => z > br.minZ + EPS && z < br.maxZ - EPS;
    for (const ta of d2.temperatureAisles) {
      expect(ta.rect.maxZ <= br.minZ + EPS || ta.rect.minZ >= br.maxZ - EPS).toBe(true);
    }
    for (const s of d2.aisleSigns) expect(insideZ(s.face.center.z)).toBe(false);
    const block = d2.lightFixtures.filter((f) => f.aisle === "block");
    expect(block).toHaveLength(2);
    const bz = (br.minZ + br.maxZ) / 2;
    for (const f of block) expect(close(f.from.z, bz) && close(f.to.z, bz)).toBe(true);
  });
});

/** The sign lies just off `face`, facing the same way, within its extent. */
function expectOnFace(sign: PlaneRect, face: PlaneRect): void {
  expect(sign.normal).toEqual(face.normal);
  const off =
    (sign.center.x - face.center.x) * face.normal.x +
    (sign.center.z - face.center.z) * face.normal.z;
  expect(off).toBeGreaterThanOrEqual(0);
  expect(off).toBeLessThanOrEqual(ROW_SIGN_OFFSET + EPS);
  expect(Math.abs(sign.center.z - face.center.z) + sign.width / 2).toBeLessThanOrEqual(
    face.width / 2 + EPS,
  );
  expect(Math.abs(sign.center.y - face.center.y) + sign.height / 2).toBeLessThanOrEqual(
    face.height / 2 + EPS,
  );
}
