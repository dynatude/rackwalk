// The size of the floor at the scale target (hall-view tasks.md, task 25.13; Requirements 8.1 to
// 8.3): 55 Rows in three Zone_Blocks and the Regional_Block. Across the hall the floor is
// 2 S + c with S = a + 0.6 + 0.6 R; along it, Z = (Σ n_b)(D + a) + a + 0.5 a (B − 1), where n_b
// is the larger side's Row count of block b and B the number of blocks (design choice 30). With
// the 1.0 m Rack depth D (hall-polish design choice 39) and the default aisle a = 2.0 m (design
// choice 51), 29 sides of 3.0 m give at most 29 × 3.0 + 2.0 + 3 × 1.0 = 92.0 m.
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
  DEFAULT_AISLE_WIDTH,
  DEFAULT_GEOMETRY_OPTIONS,
  type HallGeometry,
  placeHall,
  RACK_DEPTH,
} from "./place-hall.js";

const EPS = 1e-9;
const HALL_ID = "sim:region-1" as DataHallId;
/** The largest Component_Draw_Distance (design choice 27). */
const MAX_COMPONENT_DRAW_DISTANCE = 40;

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

/** A hall whose blocks hold `counts` Rows each, the last block regional, every Row `racks` long. */
function scaleHall(counts: readonly number[], racks: number): DataHall {
  const rows: Row[] = [];
  let n = 0;
  counts.forEach((count, b) => {
    const zone = b === counts.length - 1 ? null : `zone-${b + 1}`;
    for (let i = 0; i < count; i++) {
      n += 1;
      rows.push({
        id: `${HALL_ID}/row-${n}` as RowId,
        position: n,
        availabilityZone: zone,
        racks: Array.from({ length: racks }, (_, k) => rack(n, k + 1)),
      });
    }
  });
  return { id: HALL_ID, connectionId: "sim" as ConnectionId, regionName: "region-1", rows };
}

const width = (g: HallGeometry): number => g.bounds.maxX - g.bounds.minX;
const depth = (g: HallGeometry): number => g.bounds.maxZ - g.bounds.minZ;

function expectedDepth(counts: readonly number[], a: number): number {
  const sides = counts.reduce((sum, count) => sum + Math.ceil(count / 2), 0);
  return sides * (RACK_DEPTH + a) + a + 0.5 * a * (counts.length - 1);
}

describe("placeHall at the scale target (task 25.13)", () => {
  const a = DEFAULT_AISLE_WIDTH;

  it.each([[[18, 18, 18, 1]], [[17, 17, 17, 4]], [[20, 20, 14, 1]]])(
    "55 Rows in blocks %j give a floor 31.6 m wide and at most 92.0 m deep",
    (counts) => {
      const g = placeHall(scaleHall(counts, DEFAULT_GEOMETRY_OPTIONS.racksPerRow));
      expect(g.blocks.map((block) => block.kind).sort()).toEqual([
        "regional",
        "zone",
        "zone",
        "zone",
      ]);
      expect(g.rows.size).toBe(55);
      expect(width(g)).toBeCloseTo(31.6, 9);
      expect(depth(g)).toBeCloseTo(expectedDepth(counts, a), 9);
      expect(depth(g)).toBeLessThanOrEqual(92.0 + EPS);
    },
  );

  it("reaches the 92.0 m depth when every block holds an odd number of Rows but one", () => {
    expect(depth(placeHall(scaleHall([17, 17, 17, 4], 20)))).toBeCloseTo(92.0, 9);
  });

  it("is 67.6 m wide at a Racks_Per_Row of 50, with every Row aisle below the 40 m draw distance", () => {
    const g = placeHall(scaleHall([18, 18, 18, 1], 50), { racksPerRow: 50 });
    expect(width(g)).toBeCloseTo(67.6, 9);
    const side = (width(g) - DEFAULT_GEOMETRY_OPTIONS.crossAisleWidth) / 2;
    expect(side).toBeCloseTo(32.6, 9);
    const longest = Math.max(...g.aisles.map(({ rect }) => rect.maxX - rect.minX));
    expect(longest).toBeLessThanOrEqual(side + EPS);
    expect(longest).toBeLessThan(MAX_COMPONENT_DRAW_DISTANCE);
  });
});
