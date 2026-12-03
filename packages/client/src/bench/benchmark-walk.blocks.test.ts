// The Benchmark_Walk and the Guided_Walk over zone blocks (hall-view tasks.md, task 25.7; design
// choices 26 and 30; Requirement 8, criterion 1; Requirement 11, criterion 10). For each Row as
// the walked Row, at the default and the minimum aisle width: the outer end follows `row.side`,
// the spine leg passes every Block_Aisle to the far end, the side return passes every Block_Aisle
// at the side wall, every point is walkable, the loop lasts at least 60 seconds, and the captions
// keep their text.
import type { ComponentKey, EntityKey, RowId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type FixedRow, fixedComponent, fixedHallResponse } from "../../test/support/fixed-hall.js";
import { CAMERA_BODY, COOLING_UNIT_LENGTH, isWalkable, placeHall } from "../geometry/place-hall.js";
import { vec2 } from "../geometry/vec.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import {
  BENCH_MIN_DURATION_MS,
  type BenchmarkWalk,
  benchmarkWalk,
  legCaption,
  segmentAt,
  type WalkLeg,
  type WalkSegment,
  walkLegs,
  walkPoseAt,
} from "./benchmark-walk.js";

/** Rows by zone: two blocks of uneven Rows and a third of one Row. */
const ZONES: readonly (readonly [zone: string, racks: number])[] = [
  ["az-1", 4],
  ["az-1", 2],
  ["az-1", 3],
  ["az-2", 5],
  ["az-2", 1],
  ["az-2", 3],
  ["az-3", 2],
];

const ROWS: FixedRow[] = ZONES.map(([, count], r) => ({
  id: `r${r + 1}`,
  racks: Array.from({ length: count }, (_, i) => ({
    id: `r${r + 1}-rack-${i + 1}`,
    position: i + 1,
    slotCount: 20,
    placements: [[`r${r + 1}-e-${i + 1}` as EntityKey, 1, 1] as const],
  })),
}));

/** The hall with a rear Component on the first Equipment item of the Row `target`. */
function zoneHall(target: number, aisleWidth: number) {
  const components = [
    fixedComponent("p-0" as ComponentKey, `r${target + 1}-e-1` as EntityKey, "rear"),
  ];
  const response = fixedHallResponse(ROWS, { components });
  for (const [i, row] of response.dataHall.rows.entries()) {
    row.availabilityZone = ZONES[i]?.[0] ?? "az-1";
  }
  const state = fromLayoutAndState(response);
  const geometry = placeHall(state.layout, { aisleWidth, crossAisleWidth: aisleWidth });
  return { state, geometry };
}

const walksOf = (walk: BenchmarkWalk, leg: WalkLeg): WalkSegment[] =>
  walk.segments.filter((s): s is WalkSegment => s.kind === "walk" && s.leg === leg);

/**
 * Whether some segment runs along x = `x` through z. The centre line of a Block_Aisle lies
 * 0.75 a from the Row faces beside it, beyond the front-aisle line (a / 2) and the rear-aisle
 * line (0.6 m), so a leg along the spine or the side wall always crosses it.
 */
const crossesZ = (segments: readonly WalkSegment[], x: number, z: number) =>
  segments.some(
    (s) =>
      Math.abs(s.from.x - x) < 1e-9 &&
      Math.abs(s.to.x - x) < 1e-9 &&
      Math.min(s.from.z, s.to.z) <= z &&
      Math.max(s.from.z, s.to.z) >= z,
  );
const centreZ = (r: { minZ: number; maxZ: number }) => (r.minZ + r.maxZ) / 2;

// The default aisle width of 2.0 m (hall-polish design choice 51) and the minimum of 1.2 m.
describe.each([2, 1.2])("benchmarkWalk over zone blocks at aisle width %d m", (a) => {
  it.each(ROWS.map((_, i) => i))("walks the Row r%# through every block", (target) => {
    const { state, geometry } = zoneHall(target, a);
    expect(geometry.blocks).toHaveLength(3);
    expect(geometry.blockAisles).toHaveLength(2);
    const walk = benchmarkWalk(geometry, state);
    const row = geometry.rows.get(`r${target + 1}` as RowId);
    if (row === undefined) throw new Error("missing Row");
    expect(walk.row).toBe(row.id);

    // The outer end of the Row: the smaller x on the near side, the larger on the far side, in the
    // middle of the end aisle beyond the Cooling_Unit (the Camera_Body; hall-polish task 54.1).
    const end = walksOf(walk, "row-end")[0];
    if (end === undefined) throw new Error("missing row end");
    const outer = COOLING_UNIT_LENGTH + a / 2;
    const xOut = row.side === "near" ? row.footprint.minX - outer : row.footprint.maxX + outer;
    expect(end.from.x).toBeCloseTo(xOut, 9);

    // The spine legs pass every Block_Aisle, and the walk reaches the far outer aisle on the spine.
    const spineX = geometry.entrance.position.x;
    const zFar = geometry.bounds.maxZ - a / 2;
    const cross = walksOf(walk, "cross-aisle");
    for (const aisle of geometry.blockAisles) {
      expect(crossesZ(cross, spineX, centreZ(aisle.rect))).toBe(true);
    }
    const onSpine = walk.segments.flatMap((s) => (s.kind === "walk" ? [s.from, s.to] : []));
    expect(onSpine.some((p) => p.x === spineX && Math.abs(p.z - zFar) < 1e-9)).toBe(true);

    // The return passes every Block_Aisle at the side wall, along x = a / 2.
    const outerLegs = walksOf(walk, "outer-aisle");
    for (const aisle of geometry.blockAisles) {
      expect(crossesZ(outerLegs, geometry.bounds.minX + a / 2, centreZ(aisle.rect))).toBe(true);
    }

    // Every point is walkable and keeps the Camera_Body, and the walk lasts at least 60 seconds.
    expect(walk.duration).toBeGreaterThanOrEqual(BENCH_MIN_DURATION_MS);
    for (let t = 0; t <= walk.lapDuration; t += 50) {
      const { position } = walkPoseAt(walk, t);
      expect(isWalkable(geometry, vec2(position.x, position.z), CAMERA_BODY)).toBe(true);
    }

    // The Guided_Walk walks the same loop with the same captions.
    const legs = walkLegs(walk, geometry);
    // A cross-aisle leg has no length where the Row's aisle line lies on an outer aisle's line.
    // The legs split at each Block_Aisle edge (hall-polish task 45.2), so runs of one kind collapse.
    const kinds = legs.map((l) => l.leg).filter((l) => l !== "cross-aisle");
    expect(kinds.filter((l, i) => l !== kinds[i - 1])).toEqual([
      "front-aisle",
      "row-end",
      "rear-aisle",
      "stop",
      "rear-aisle",
      "outer-aisle",
    ]);
    for (const leg of legs) {
      const segment = segmentAt(walk, leg.start);
      expect(leg.block).not.toBe("");
      // The Row by its Short_Row_Name with its Zone_Label beside it (hall-polish Req 41.7).
      const zone = ZONES[target]?.[0];
      expect(leg.caption).toBe(`${leg.block}. ${legCaption(segment, `${row.id} (${zone})`)}`);
    }
    // The cross aisle through the later blocks becomes one leg per block and per Block_Aisle.
    const crossBlocks = legs.filter((l) => l.leg === "cross-aisle").map((l) => l.block);
    expect(new Set(crossBlocks.filter((b) => b.startsWith("Block aisle between"))).size).toBe(
      geometry.blockAisles.length,
    );
    expect(legs.find((l) => l.leg === "rear-aisle")?.caption).toMatch(
      new RegExp(
        `\\. Rear aisle of ${row.id} \\(${row.zoneLabel}\\): the rear panels, with their ports and the cables that rise to the trays overhead\\.$`,
      ),
    );
  });
});
