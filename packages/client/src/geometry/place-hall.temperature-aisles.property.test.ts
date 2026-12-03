// Property 46 (hall-polish design.md): Cold_Aisles and Hot_Aisles lie within one side of one
// block, and Block_Aisles are plain and lit. Task 39.3; task 40.2 adds the Light_Fixture clause.
//
// Each case is a zoned Layout of `arbZonedDataHall` (Rows of up to 14 zones in interleaved or
// grouped positions, so the geometry holds Block_Aisles) and geometry options of
// `arbGeometryOptions`, with the Racks_Per_Row of the zoned Layout.
//
// **Validates: Requirements 5.2, 5.3, 5.4, 5.14, 6.1**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { HALL_COLOURS } from "../overlays/palette.js";
import { floorTileInstances } from "../renderer/decoration-layer.js";
import {
  type AisleSegment,
  type HallGeometry,
  placeHall,
  type RowPlacement,
  temperatureAisleKind,
} from "./place-hall.js";
import type { Rect } from "./vec.js";

const EPS = 1e-9;

const arbZonedGeometry: fc.Arbitrary<HallGeometry> = fc
  .tuple(arbZonedDataHall({ minRows: 2, maxRows: 16 }), arbGeometryOptions())
  .map(([{ dataHall, racksPerRow }, options]) => placeHall(dataHall, { ...options, racksPerRow }));

/** Whether two rectangles share any point, edges included. */
function touches(a: Rect, b: Rect): boolean {
  return (
    a.minX <= b.maxX + EPS &&
    b.minX <= a.maxX + EPS &&
    a.minZ <= b.maxZ + EPS &&
    b.minZ <= a.maxZ + EPS
  );
}

/** Whether the open interiors of two rectangles overlap. */
function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.minX < b.maxX - EPS && b.minX < a.maxX - EPS && a.minZ < b.maxZ - EPS && b.minZ < a.maxZ - EPS
  );
}

function inside(r: Rect, x: number, z: number): boolean {
  return x > r.minX + EPS && x < r.maxX - EPS && z > r.minZ + EPS && z < r.maxZ - EPS;
}

function sameZ(a: Rect, b: Rect): boolean {
  return Math.abs(a.minZ - b.minZ) < 1e-6 && Math.abs(a.maxZ - b.maxZ) < 1e-6;
}

function rowOf(g: HallGeometry, id: string): RowPlacement {
  const row = g.rows.get(id as RowPlacement["id"]);
  if (row === undefined) throw new Error(`no Row ${id}`);
  return row;
}

function checkPartition(g: HallGeometry): void {
  for (const aisle of g.aisles) {
    const kind = temperatureAisleKind(aisle);
    if (aisle.kind !== "shared") {
      expect(kind).toBeNull();
      continue;
    }
    expect(kind).toBe(aisle.face === "front" ? "cold" : "hot");
    // The other Row of a shared aisle faces it with the same face, on the same side of the same
    // block, one step along that side.
    const row = rowOf(g, aisle.row);
    const partners = g.aisles.filter(
      (o: AisleSegment) => o.row !== aisle.row && o.kind === "shared" && sameZ(o.rect, aisle.rect),
    );
    const neighbours = partners.filter((o) => {
      const other = rowOf(g, o.row);
      return other.block === row.block && other.side === row.side;
    });
    expect(neighbours).toHaveLength(1);
    const partner = neighbours[0] as AisleSegment;
    expect(partner.face).toBe(aisle.face);
    expect(Math.abs(rowOf(g, partner.row).indexOnSide - row.indexOnSide)).toBe(1);
  }
}

function checkTemperatureAisles(g: HallGeometry): void {
  const { temperatureAisles, aisleSigns } = g.decoration;
  for (const ta of temperatureAisles) {
    const [a, b] = ta.rows.map((id) => rowOf(g, id)) as [RowPlacement, RowPlacement];
    expect(a.block).toBe(b.block);
    expect(a.side).toBe(b.side);
    expect(Math.abs(a.indexOnSide - b.indexOnSide)).toBe(1);
    expect(ta.pattern).toBe(ta.kind === "cold" ? "perforated" : "plain");
    // The aisle segments of both Rows along this aisle are of its kind.
    for (const row of [a, b]) {
      const segment = [row.frontAisle, row.rearAisle].find((s) => sameZ(s.rect, ta.rect));
      expect(segment).toBeDefined();
      expect(temperatureAisleKind(segment as AisleSegment)).toBe(ta.kind);
    }
    for (const ba of g.blockAisles) {
      expect(touches(ta.rect, ba.rect)).toBe(false);
    }
    // Exactly two signs, one at each end, of the aisle's kind.
    const zMid = (ta.rect.minZ + ta.rect.maxZ) / 2;
    const signs = aisleSigns.filter(
      (s) =>
        Math.abs(s.face.center.z - zMid) < 1e-6 &&
        (Math.abs(s.face.center.x - ta.rect.minX) < 1e-6 ||
          Math.abs(s.face.center.x - ta.rect.maxX) < 1e-6),
    );
    expect(signs).toHaveLength(2);
    expect(signs.map((s) => s.end).sort()).toEqual(["end", "start"]);
    for (const s of signs) expect(s.kind).toBe(ta.kind);
  }
  expect(aisleSigns).toHaveLength(2 * temperatureAisles.length);
  // No sign's plate lies above a Block_Aisle: its footprint is a segment along z at one x.
  for (const s of aisleSigns) {
    const half = (Math.abs(s.face.right.z) * s.face.width) / 2;
    const halfX = (Math.abs(s.face.right.x) * s.face.width) / 2;
    const plate: Rect = {
      minX: s.face.center.x - halfX,
      maxX: s.face.center.x + halfX,
      minZ: s.face.center.z - half,
      maxZ: s.face.center.z + half,
    };
    for (const ba of g.blockAisles) {
      const inZ = plate.minZ < ba.rect.maxZ - EPS && ba.rect.minZ < plate.maxZ - EPS;
      const inX = plate.minX <= ba.rect.maxX + EPS && ba.rect.minX <= plate.maxX + EPS;
      expect(inZ && inX).toBe(false);
    }
  }
}

function checkFloor(g: HallGeometry): void {
  if (g.blockAisles.length === 0) return;
  for (const tile of floorTileInstances(g.decoration)) {
    const cx = (tile.rect.minX + tile.rect.maxX) / 2;
    const cz = (tile.rect.minZ + tile.rect.maxZ) / 2;
    // A floor piece is split only along Cold_Aisle and Hot_Aisle edges, so a piece that overlaps
    // a Block_Aisle and lies in no TemperatureAisle takes the plain tile.
    if (!g.blockAisles.some((ba) => inside(ba.rect, cx, cz) || overlaps(ba.rect, tile.rect))) {
      continue;
    }
    if (g.decoration.temperatureAisles.some((ta) => inside(ta.rect, cx, cz))) continue;
    expect(tile.color).toBe(HALL_COLOURS.floorTile);
    expect(tile.perforated).toBe(false);
  }
}

function checkLights(g: HallGeometry): void {
  const fixtures = g.decoration.lightFixtures;
  for (const ba of g.blockAisles) {
    const zMid = (ba.rect.minZ + ba.rect.maxZ) / 2;
    // Exactly one `block` fixture on each side of the cross aisle, on the centre line.
    for (const part of [ba.near, ba.far]) {
      const own = fixtures.filter(
        (f) =>
          f.aisle === "block" &&
          Math.min(f.from.x, f.to.x) >= part.minX - EPS &&
          Math.max(f.from.x, f.to.x) <= part.maxX + EPS &&
          f.from.z > ba.rect.minZ - EPS &&
          f.from.z < ba.rect.maxZ + EPS,
      );
      expect(own).toHaveLength(1);
      const f = own[0] as (typeof fixtures)[number];
      expect(Math.abs(f.from.z - zMid)).toBeLessThan(1e-6);
      expect(Math.abs(f.to.z - zMid)).toBeLessThan(1e-6);
      expect(Math.min(f.from.y, f.to.y, f.box.min.y)).toBeGreaterThanOrEqual(2.7);
    }
    // No front, rear, or outer fixture lies inside the Block_Aisle.
    for (const f of fixtures) {
      if (f.aisle !== "front" && f.aisle !== "rear" && f.aisle !== "outer") continue;
      const footprint: Rect = {
        minX: f.box.min.x,
        maxX: f.box.max.x,
        minZ: f.box.min.z,
        maxZ: f.box.max.z,
      };
      expect(overlaps(footprint, ba.rect)).toBe(false);
    }
  }
}

describe("Property 46: Cold_Aisles and Hot_Aisles lie within one side of one block", () => {
  it("partitions the aisles, keeps the Block_Aisles plain and without signs, and lights them", () => {
    fc.assert(
      fc.property(arbZonedGeometry, (g) => {
        checkPartition(g);
        checkTemperatureAisles(g);
        checkFloor(g);
        checkLights(g);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
