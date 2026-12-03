// Feature: hall-view, Property 1: Hall geometry is deterministic and valid.
// For all Data_Hall Layouts and geometry options, `placeHall` produces the same geometry on two
// runs; every Equipment placement maps to exactly one Rack at the placement's Rack_Slots; every Row
// has a front aisle segment and a rear aisle segment, each at least 1.2 metres wide and inside the
// Walkable_Area bounds; and every Rack position is distinct.
//
// **Validates: Requirements 1.1, 1.9, 11.1, 11.16**
//
// Each case is a Data_Hall Layout of `arbDataHallLayout` (standalone Layouts and Layouts of
// generated declarations, from zero Rows up, with Rows of up to five Availability_Zones and of
// none, so zero to five Zone_Blocks with and without a Regional_Block), geometry options of
// `arbGeometryOptions` (omitted fields, widths below the 1.2 m minimum, and Racks_Per_Row values
// inside and outside 1 to 50 included), and a permutation of the Layout's Rows, of each Row's
// Racks, and of each Rack's placements. Which side of its block a Row stands on and its index on
// that side are Property 28's to check, not this file's. The property checks:
//
// - Determinism: `placeHall` on the same input twice, on a frozen deep clone, and on the permuted
//   Layout (the same Layout listed in another order) gives deep-equal geometry, and it does not
//   mutate its input.
// - Requirement 1.1 (positions and Rack_Slots): every Row and every Rack of the Layout is placed
//   once with its Layout values, in exactly one block; the Racks of a Row stand side by side along +x in `position` order inside the Row's footprint,
//   0.6 m wide, RACK_DEPTH (1.0 m) deep, 2.0 m tall, all facing the Row's front; every Equipment placement maps
//   to exactly one Rack, its own, at the heights of its Rack_Slots (Rack_Slot 1 at the bottom on the
//   plinth top at 0.08 m, each 1.80 / slotCount m tall, 2 mm off each end), 0.480 m wide between
//   the posts, with its faces 16 mm behind the Rack's faces (hall-polish, decisions item 16).
// - Distinct positions: no two Rack footprints overlap, no two Equipment items of one Rack overlap,
//   no two Row footprints overlap, and every Rack lies inside the walls.
// - Requirement 1.9 (aisles): every Row has exactly one front and one rear aisle segment, along the
//   Row's whole length on the side of its front or rear face, at least 1.2 m wide, inside the walls,
//   and clear of every Row footprint, so inside the Walkable_Area; the cross aisle is too.
//   Requirement 11.16 (Block_Aisles): one Block_Aisle between each two neighbouring blocks, between
//   those blocks in hall order, at least 1.2 m along the hall, from side wall to side wall, split
//   into its near, crossing, and far parts, and inside the Walkable_Area.
// - Reachability: a graph search over the aisle rectangles, the Block_Aisles, and the cross
//   aisle, joining two
//   rectangles that overlap or share an edge segment, reaches every aisle from the rectangle that
//   holds the Hall_Entrance.
// - The Hall_Entrance (design choice 12): at the camera height of 1.6 m, in the Walkable_Area, on the
//   cross aisle at the near end, facing toward the far wall.
//
// Rack positions are sums of 0.6 m steps, so lengths and positions are compared with a tolerance.
import type { DataHall, EquipmentPlacement, Rack, Row } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbDataHallLayout, arbGeometryOptions } from "../../test/support/arb/geometry.js";
import {
  clampToWalkable,
  EYE_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  isWalkable,
  MIN_AISLE_WIDTH,
  placeHall,
  RACK_DEPTH,
  RACK_FRAME,
  RACK_HEIGHT,
  RACK_WIDTH,
  type RowPlacement,
  SLOTS_HEIGHT,
} from "./place-hall.js";
import {
  headingDirection,
  type Rect,
  rectCenter,
  rectContains,
  rectDepthZ,
  rectsOverlap,
  rectWidthX,
  type Vec2,
} from "./vec.js";

/** The tolerance for lengths and positions, in metres. */
const EPS = 1e-9;

const RUNS = { numRuns: 200 };

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface Permutation {
  rows: number[];
  racks: number[][];
  placements: number[][][];
}

interface GeometryCase {
  dataHall: DataHall;
  options: Partial<GeometryOptions>;
  permutation: Permutation;
}

const arbPermutation = (n: number): fc.Arbitrary<number[]> =>
  fc.shuffledSubarray(
    Array.from({ length: n }, (_, i) => i),
    { minLength: n, maxLength: n },
  );

function arbPermutationOf(hall: DataHall): fc.Arbitrary<Permutation> {
  return fc.record({
    rows: arbPermutation(hall.rows.length),
    racks: fc.tuple(...hall.rows.map((row) => arbPermutation(row.racks.length))),
    placements: fc.tuple(
      ...hall.rows.map((row) =>
        fc.tuple(...row.racks.map((rack) => arbPermutation(rack.placements.length))),
      ),
    ),
  });
}

const arbCase: fc.Arbitrary<GeometryCase> = fc
  .tuple(arbDataHallLayout(), arbGeometryOptions())
  .chain(([dataHall, options]) =>
    arbPermutationOf(dataHall).map((permutation) => ({ dataHall, options, permutation })),
  );

function pick<T>(items: readonly T[], order: readonly number[]): T[] {
  return order.map((i) => {
    const item = items[i];
    if (item === undefined) throw new Error(`no item ${i}`);
    return item;
  });
}

/** The same Layout with its Rows, Racks, and placements listed in the order of `p`. */
function permute(hall: DataHall, p: Permutation): DataHall {
  const rows: Row[] = hall.rows.map((row, r) => ({
    ...row,
    racks: pick(
      row.racks.map(
        (rack, k): Rack => ({
          ...rack,
          placements: pick(rack.placements, p.placements[r]?.[k] ?? []),
        }),
      ),
      p.racks[r] ?? [],
    ),
  }));
  return { ...hall, rows: pick(rows, p.rows) };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// Rectangle helpers with a tolerance
// ---------------------------------------------------------------------------------------------

const near = (a: number, b: number): boolean => Math.abs(a - b) <= EPS;

/** `r` shrunk by EPS on every side, so that rectangles that only touch within EPS do not overlap. */
function inset(r: Rect, by = EPS): Rect {
  return { minX: r.minX + by, minZ: r.minZ + by, maxX: r.maxX - by, maxZ: r.maxZ - by };
}

function overlaps(a: Rect, b: Rect): boolean {
  return rectsOverlap(inset(a), inset(b));
}

function within(outer: Rect, inner: Rect): boolean {
  return (
    inner.minX >= outer.minX - EPS &&
    inner.maxX <= outer.maxX + EPS &&
    inner.minZ >= outer.minZ - EPS &&
    inner.maxZ <= outer.maxZ + EPS
  );
}

/** Whether one can walk from `a` into `b`: they overlap, or share an edge segment of some length. */
function joined(a: Rect, b: Rect): boolean {
  const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return overlapX >= -EPS && overlapZ >= -EPS && Math.max(overlapX, overlapZ) > EPS;
}

/** The centre and four points just inside the corners of `r`. */
function samplePoints(r: Rect): Vec2[] {
  const d = 1e-6;
  return [
    rectCenter(r),
    { x: r.minX + d, z: r.minZ + d },
    { x: r.maxX - d, z: r.minZ + d },
    { x: r.minX + d, z: r.maxZ - d },
    { x: r.maxX - d, z: r.maxZ - d },
  ];
}

const byPosition = <T extends { position: number }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => a.position - b.position);

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** Requirement 1.1: Rows, Racks, and Equipment at the Layout's positions and Rack_Slots. */
function checkPositions(hall: DataHall, g: HallGeometry): void {
  const rows = byPosition(hall.rows);
  const racks = rows.flatMap((row) => row.racks);
  const placements = racks.flatMap((rack) => rack.placements);
  expect(g.rows.size).toBe(rows.length);
  expect(g.racks.size).toBe(racks.length);
  expect(g.equipment.size).toBe(placements.length);

  // Every Row is placed with its Layout values and listed in exactly one block, its own.
  const placedRows: RowPlacement[] = rows.map((row) => {
    const placed = g.rows.get(row.id);
    expect(placed, `Row ${row.id}`).toBeDefined();
    if (placed === undefined) throw new Error("unreachable");
    expect(placed.position).toBe(row.position);
    expect(placed.availabilityZone).toBe(row.availabilityZone);
    const holding = g.blocks.filter((b) => b.near.includes(row.id) || b.far.includes(row.id));
    expect(holding.map((b) => b.id)).toEqual([placed.block]);
    return placed;
  });
  expect(g.blocks.reduce((n, b) => n + b.near.length + b.far.length, 0)).toBe(rows.length);

  for (const [r, row] of rows.entries()) {
    const placedRow = placedRows[r];
    if (placedRow === undefined) throw new Error("unreachable");
    const rowRacks = byPosition(row.racks);
    expect(placedRow.racks).toEqual(rowRacks.map((rack) => rack.id));
    const fp = placedRow.footprint;
    expect(near(rectDepthZ(fp), RACK_DEPTH)).toBe(true);
    expect(near(rectWidthX(fp), rowRacks.length * RACK_WIDTH)).toBe(true);

    let previousMaxX = fp.minX;
    for (const rack of rowRacks) {
      const placed = g.racks.get(rack.id);
      expect(placed, `Rack ${rack.id}`).toBeDefined();
      if (placed === undefined) throw new Error("unreachable");
      expect(placed.row).toBe(row.id);
      expect(placed.position).toBe(rack.position);
      expect(placed.rackKind).toBe(rack.rackKind);
      expect(placed.slotCount).toBe(rack.slotCount);
      expect(placed.facing).toBe(placedRow.facing);

      // Side by side along +x in position order, inside the Row's footprint.
      const f = placed.footprint;
      expect(near(f.minX, previousMaxX)).toBe(true);
      previousMaxX = f.maxX;
      expect(near(rectWidthX(f), RACK_WIDTH)).toBe(true);
      expect(near(f.minZ, fp.minZ) && near(f.maxZ, fp.maxZ)).toBe(true);
      expect(placed.box.min.y).toBe(0);
      expect(near(placed.box.max.y, RACK_HEIGHT)).toBe(true);
      expect(near(placed.slotHeight * rack.slotCount, SLOTS_HEIGHT)).toBe(true);

      // The front face looks into the Row's front aisle, the rear face into its rear aisle.
      expect(placed.frontFace.normal).toEqual({ x: 0, y: 0, z: placed.facing });
      expect(placed.rearFace.normal.z).toBe(-placed.facing);
      const frontZ = placed.facing === -1 ? f.minZ : f.maxZ;
      const rearZ = placed.facing === -1 ? f.maxZ : f.minZ;
      expect(near(placed.frontFace.center.z, frontZ)).toBe(true);
      expect(near(placed.rearFace.center.z, rearZ)).toBe(true);

      checkEquipment(rack, g);
    }
    expect(near(previousMaxX, fp.maxX)).toBe(true);
  }
}

/** Every placement of `rack` maps to exactly this Rack, at the heights of its Rack_Slots. */
function checkEquipment(rack: Rack, g: HallGeometry): void {
  const placed = g.racks.get(rack.id);
  if (placed === undefined) throw new Error("unreachable");
  const slot = SLOTS_HEIGHT / rack.slotCount;
  const F = RACK_FRAME;
  const centerX = (placed.box.min.x + placed.box.max.x) / 2;
  const setBack = placed.facing * F.equipmentSetBack;
  const boxes: { p: EquipmentPlacement; minY: number; maxY: number }[] = [];
  for (const p of rack.placements) {
    const e = g.equipment.get(p.entityKey);
    expect(e, `Equipment ${p.entityKey}`).toBeDefined();
    if (e === undefined) throw new Error("unreachable");
    expect(e.rack).toBe(rack.id);
    expect(e.equipmentKind).toBe(p.equipmentKind);
    expect(e.firstSlot).toBe(p.firstSlot);
    expect(e.slotSpan).toBe(p.slotSpan);
    const { min, max } = e.box;
    // Between the posts, 0.480 m wide, and 16 mm inside the Rack's outer planes front and rear.
    expect(near(min.x, centerX - F.equipmentWidth / 2)).toBe(true);
    expect(near(max.x, centerX + F.equipmentWidth / 2)).toBe(true);
    expect(near(min.z, placed.box.min.z + F.equipmentSetBack)).toBe(true);
    expect(near(max.z, placed.box.max.z - F.equipmentSetBack)).toBe(true);
    expect(near(min.y, F.slotsBottom + (p.firstSlot - 1) * slot + F.slotGap / 2)).toBe(true);
    expect(near(max.y, F.slotsBottom + (p.firstSlot - 1 + p.slotSpan) * slot - F.slotGap / 2)).toBe(
      true,
    );
    expect(min.y).toBeGreaterThanOrEqual(F.slotsBottom - EPS);
    expect(max.y).toBeLessThanOrEqual(F.slotsTop + EPS);
    expect(e.frontFace.normal).toEqual(placed.frontFace.normal);
    expect(e.rearFace.normal).toEqual(placed.rearFace.normal);
    expect(near(e.frontFace.center.z, placed.frontFace.center.z - setBack)).toBe(true);
    expect(near(e.rearFace.center.z, placed.rearFace.center.z + setBack)).toBe(true);
    expect(near(e.frontFace.width, F.equipmentWidth)).toBe(true);
    expect(near(e.frontFace.height, max.y - min.y)).toBe(true);
    boxes.push({ p, minY: min.y, maxY: max.y });
  }
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      const apart = a.maxY <= b.minY + EPS || b.maxY <= a.minY + EPS;
      expect(apart, `${a.p.entityKey} and ${b.p.entityKey} overlap`).toBe(true);
    }
  }
}

/** Distinct positions: no Rack or Row footprint overlaps another, and every Rack is inside the walls. */
function checkNoOverlaps(g: HallGeometry): void {
  const problems: string[] = [];
  const racks = [...g.racks.values()];
  for (const [i, a] of racks.entries()) {
    if (!within(g.bounds, a.footprint)) problems.push(`Rack ${a.id} outside the walls`);
    if (!g.obstacles.some((o) => within(o, a.footprint))) {
      problems.push(`Rack ${a.id} in no obstacle`);
    }
    for (const b of racks.slice(i + 1)) {
      if (overlaps(a.footprint, b.footprint)) problems.push(`Racks ${a.id} and ${b.id} overlap`);
    }
  }
  for (const [i, a] of g.obstacles.entries()) {
    for (const b of g.obstacles.slice(i + 1)) {
      if (overlaps(a, b)) problems.push("Row footprints overlap");
    }
  }
  expect(problems).toEqual([]);
}

/** A walkway inside the walls and clear of every Row footprint lies in the Walkable_Area. */
function checkInWalkableArea(g: HallGeometry, r: Rect, label: string): void {
  const problems: string[] = [];
  if (!within(g.bounds, r)) problems.push(`${label} outside the walls`);
  if (g.obstacles.some((o) => overlaps(r, o))) problems.push(`${label} crosses a Row footprint`);
  for (const rack of g.racks.values()) {
    if (overlaps(r, rack.footprint)) problems.push(`${label} crosses Rack ${rack.id}`);
  }
  for (const p of samplePoints(r)) {
    if (!isWalkable(g, p)) problems.push(`${label} not walkable at ${p.x}, ${p.z}`);
  }
  expect(problems).toEqual([]);
}

/** Requirement 1.9: a front and a rear aisle of at least 1.2 m along every Row. */
function checkAisles(hall: DataHall, g: HallGeometry): void {
  expect(g.options.aisleWidth).toBeGreaterThanOrEqual(MIN_AISLE_WIDTH);
  expect(g.options.crossAisleWidth).toBeGreaterThanOrEqual(MIN_AISLE_WIDTH);
  expect(g.aisles.length).toBe(2 * hall.rows.length);
  for (const row of hall.rows) {
    const placed = g.rows.get(row.id);
    if (placed === undefined) throw new Error("unreachable");
    const ofRow = g.aisles.filter((a) => a.row === row.id);
    expect(ofRow.filter((a) => a.face === "front")).toEqual([placed.frontAisle]);
    expect(ofRow.filter((a) => a.face === "rear")).toEqual([placed.rearAisle]);
    const fp = placed.footprint;
    for (const aisle of [placed.frontAisle, placed.rearAisle]) {
      const r = aisle.rect;
      const label = `${aisle.face} aisle of ${row.id}`;
      expect(rectDepthZ(r), `${label} width`).toBeGreaterThanOrEqual(MIN_AISLE_WIDTH - EPS);
      // Along the Row's whole length.
      expect(r.minX <= fp.minX + EPS && r.maxX >= fp.maxX - EPS, `${label} length`).toBe(true);
      // On the side of the face: the front normal points toward -z when the facing is -1.
      const towardLowZ = (aisle.face === "front") === (placed.facing === -1);
      expect(near(towardLowZ ? r.maxZ : r.minZ, towardLowZ ? fp.minZ : fp.maxZ), label).toBe(true);
      checkInWalkableArea(g, r, label);
    }
  }
  expect(rectWidthX(g.crossAisle)).toBeGreaterThanOrEqual(MIN_AISLE_WIDTH - EPS);
  checkInWalkableArea(g, g.crossAisle, "cross aisle");

  // Requirement 11.16: one Block_Aisle between each two neighbouring blocks, wall to wall.
  expect(g.blockAisles.length).toBe(Math.max(0, g.blocks.length - 1));
  for (const [i, aisle] of g.blockAisles.entries()) {
    const label = `Block_Aisle ${i}`;
    expect(aisle.between).toEqual([g.blocks[i]?.id, g.blocks[i + 1]?.id]);
    const r = aisle.rect;
    expect(rectDepthZ(r), `${label} width`).toBeGreaterThanOrEqual(MIN_AISLE_WIDTH - EPS);
    expect(near(r.minX, g.bounds.minX) && near(r.maxX, g.bounds.maxX), `${label} length`).toBe(
      true,
    );
    // The near, crossing, and far parts follow one another across the hall and make up the rect.
    const parts = [aisle.near, aisle.crossing, aisle.far];
    expect(near(aisle.near.minX, r.minX) && near(aisle.far.maxX, r.maxX), label).toBe(true);
    expect(near(aisle.near.maxX, aisle.crossing.minX), label).toBe(true);
    expect(near(aisle.crossing.maxX, aisle.far.minX), label).toBe(true);
    expect(near(aisle.crossing.minX, g.crossAisle.minX), label).toBe(true);
    expect(near(aisle.crossing.maxX, g.crossAisle.maxX), label).toBe(true);
    for (const p of parts) expect(near(p.minZ, r.minZ) && near(p.maxZ, r.maxZ), label).toBe(true);
    checkInWalkableArea(g, r, label);
  }
}

/** The Hall_Entrance at 1.6 m on the cross aisle, and every aisle reachable from it. */
function checkEntranceAndReachability(g: HallGeometry): void {
  const { position, heading } = g.entrance;
  const floor: Vec2 = { x: position.x, z: position.z };
  expect(position.y).toBe(EYE_HEIGHT);
  expect(isWalkable(g, floor)).toBe(true);
  expect(clampToWalkable(g, floor)).toEqual(floor);
  expect(rectContains(g.crossAisle, floor)).toBe(true);
  expect(floor.z).toBeLessThanOrEqual(rectCenter(g.bounds).z + EPS);
  expect(headingDirection(heading).z).toBeGreaterThan(0.99);

  const walkways: Rect[] = [
    g.crossAisle,
    ...g.aisles.map((a) => a.rect),
    ...g.blockAisles.map((a) => a.rect),
  ];
  const start = walkways.findIndex((r) => rectContains(r, floor));
  expect(start).toBeGreaterThanOrEqual(0);
  const reached = new Set<number>([start]);
  const queue = [start];
  for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
    const from = walkways[i];
    if (from === undefined) continue;
    for (const [j, to] of walkways.entries()) {
      if (!reached.has(j) && joined(from, to)) {
        reached.add(j);
        queue.push(j);
      }
    }
  }
  const unreached = g.aisles.filter((_, k) => !reached.has(k + 1));
  expect(unreached.map((a) => `${a.face} aisle of ${a.row}`)).toEqual([]);
  const firstBlockAisle = 1 + g.aisles.length;
  const unreachedBlockAisles = g.blockAisles.filter((_, k) => !reached.has(firstBlockAisle + k));
  expect(unreachedBlockAisles.map((a) => a.between.join(" | "))).toEqual([]);
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Property 1: Hall geometry is deterministic and valid", () => {
  it("places every Row, Rack, and Equipment item the same way each time, in its Rack_Slots, with walkable aisles", () => {
    fc.assert(
      fc.property(arbCase, ({ dataHall, options, permutation }) => {
        const before = structuredClone(dataHall);
        const geometry = placeHall(dataHall, options);

        // Determinism: again, on a frozen clone, and on the same Layout in another order.
        expect(placeHall(dataHall, options)).toStrictEqual(geometry);
        expect(placeHall(deepFreeze(structuredClone(dataHall)), options)).toStrictEqual(geometry);
        expect(placeHall(permute(dataHall, permutation), options)).toStrictEqual(geometry);
        expect(dataHall).toStrictEqual(before);

        checkPositions(dataHall, geometry);
        checkNoOverlaps(geometry);
        checkAisles(dataHall, geometry);
        checkEntranceAndReachability(geometry);
      }),
      RUNS,
    );
  }, 120_000);
});
