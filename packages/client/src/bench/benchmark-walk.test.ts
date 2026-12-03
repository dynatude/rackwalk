// Unit tests of the Benchmark_Walk path (hall-view tasks.md, task 19.2; design choice 26;
// Requirement 8, criterion 1). The path passes the front aisle, the rear aisle within the
// Interaction_Distance of the Rear_Panels, the cross aisle under the Cable_Trays, and the Rack with
// the most Components, stays in the Walkable_Area, and lasts at least 60 seconds.
import type {
  ComponentKey,
  EntityKey,
  PanelFace,
  RackId,
  RowId,
  WireComponent,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  type FixedHallExtras,
  type FixedRow,
  fixedComponent,
  fixedHall,
} from "../../test/support/fixed-hall.js";
import { type HallGeometry, isWalkable, type RowPlacement } from "../geometry/place-hall.js";
import { type Rect, rectContains, type Vec2, vec2 } from "../geometry/vec.js";
import { INTERACTION_DISTANCE } from "../navigation/face-panel.js";
import {
  BENCH_MIN_DURATION_MS,
  BENCH_REAR_STANDOFF,
  BENCH_STOP_MS,
  BENCH_WALK_SPEED,
  type BenchmarkWalk,
  benchmarkWalk,
  legIndexAt,
  mostComponentsRack,
  type StopSegment,
  segmentAt,
  type WalkLeg,
  type WalkSegment,
  walkLegs,
  walkPoseAt,
} from "./benchmark-walk.js";

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("missing value");
  return value;
}

/** A Row of `count` Racks, one Equipment item per Rack, entity `<id>-e-<k>`. */
function row(id: string, count: number): FixedRow {
  return {
    id,
    racks: Array.from({ length: count }, (_, i) => ({
      id: `${id}-rack-${i + 1}`,
      position: i + 1,
      slotCount: 20,
      placements: [[`${id}-e-${i + 1}` as EntityKey, 1, 1] as const],
    })),
  };
}

function ports(entity: string, face: PanelFace, count: number, prefix: string): WireComponent[] {
  return Array.from({ length: count }, (_, i) =>
    fixedComponent(`${prefix}-${i}` as ComponentKey, entity as EntityKey, face),
  );
}

interface HallCase {
  name: string;
  rows: FixedRow[];
  extras: FixedHallExtras;
  /** The expected target Rack and face, or null for no stop. */
  target: { rack: string; face: PanelFace; components: number } | null;
  row: string;
}

const CASES: HallCase[] = [
  {
    name: "front target on the far side, uneven Rows",
    rows: [row("r1", 4), row("r2", 2), row("r3", 3), row("r4", 5), row("r5", 1)],
    extras: {
      components: [...ports("r2-e-2", "front", 4, "f"), ...ports("r4-e-1", "rear", 2, "b")],
    },
    target: { rack: "r2-rack-2", face: "front", components: 4 },
    row: "r2",
  },
  {
    name: "rear target on the near side",
    rows: [row("r1", 3), row("r2", 3), row("r3", 3), row("r4", 3)],
    extras: { components: ports("r3-e-2", "rear", 3, "p") },
    target: { rack: "r3-rack-2", face: "rear", components: 3 },
    row: "r3",
  },
  {
    name: "a single Row",
    rows: [row("r1", 6)],
    extras: { components: ports("r1-e-6", "rear", 2, "p") },
    target: { rack: "r1-rack-6", face: "rear", components: 2 },
    row: "r1",
  },
  {
    name: "no Components and an empty first Row",
    rows: [row("r1", 0), row("r2", 3), row("r3", 2)],
    extras: {},
    target: null,
    row: "r2",
  },
  {
    name: "wider aisles with a front target on the far side",
    rows: [row("r1", 2), row("r2", 4), row("r3", 3), row("r4", 2)],
    extras: {
      components: ports("r4-e-1", "front", 2, "p"),
      options: { aisleWidth: 2, crossAisleWidth: 3 },
    },
    target: { rack: "r4-rack-1", face: "front", components: 2 },
    row: "r4",
  },
];

const walksOf = (walk: BenchmarkWalk, leg?: WalkLeg): WalkSegment[] =>
  walk.segments.filter(
    (s): s is WalkSegment => s.kind === "walk" && (leg === undefined || s.leg === leg),
  );
const stopsOf = (walk: BenchmarkWalk): StopSegment[] =>
  walk.segments.filter((s): s is StopSegment => s.kind === "stop");
const lengthOf = (s: WalkSegment): number => Math.hypot(s.to.x - s.from.x, s.to.z - s.from.z);
const inRect = (r: Rect, s: WalkSegment): boolean =>
  rectContains(r, s.from) && rectContains(r, s.to);
/** Whether the segment lies within the z band of the rect. */
const inBand = (r: Rect, s: WalkSegment): boolean =>
  [s.from.z, s.to.z].every((z) => z >= r.minZ && z <= r.maxZ);

/** Expects the x extent of the segments, all on one z line, to cover the Row's footprint. */
function expectCoversRow(segments: readonly WalkSegment[], row: RowPlacement, z: number): void {
  expect(segments.length).toBeGreaterThan(0);
  for (const s of segments) {
    expect(s.from.z).toBeCloseTo(z, 9);
    expect(s.to.z).toBeCloseTo(z, 9);
  }
  const xs = segments.flatMap((s) => [s.from.x, s.to.x]);
  expect(Math.min(...xs)).toBeLessThanOrEqual(row.footprint.minX);
  expect(Math.max(...xs)).toBeGreaterThanOrEqual(row.footprint.maxX);
}

/** The z of the rear faces of the Row's Racks and the z direction of their normal. */
function rearFace(geometry: HallGeometry, row: RowPlacement): { z: number; normalZ: number } {
  const face = must(geometry.racks.get(must(row.racks[0]))).rearFace;
  return { z: face.center.z, normalZ: face.normal.z };
}

describe("benchmarkWalk over fixed halls", () => {
  describe.each(CASES)("$name", ({ rows, extras, target, row: rowId }) => {
    const { state, geometry } = fixedHall(rows, extras);
    const walk = benchmarkWalk(geometry, state);
    const row = must(geometry.rows.get(rowId as RowId));
    const a = geometry.options.aisleWidth;

    it("walks the expected Row and stops at the Rack with the most Components", () => {
      expect(walk.row).toBe(rowId);
      expect(walk.target).toEqual(target);
      expect(mostComponentsRack(state, geometry)).toEqual(target);
    });

    it("lasts at least 60 seconds with the fewest whole laps", () => {
      expect(walk.duration).toBeGreaterThanOrEqual(BENCH_MIN_DURATION_MS);
      expect(walk.duration).toBeCloseTo(walk.laps * walk.lapDuration, 6);
      expect((walk.laps - 1) * walk.lapDuration).toBeLessThan(BENCH_MIN_DURATION_MS);
    });

    it("is one closed loop from the Hall_Entrance at 1.5 m/s, facing along the path", () => {
      const entrance = vec2(geometry.entrance.position.x, geometry.entrance.position.z);
      let at: Vec2 = entrance;
      let clock = 0;
      for (const s of walk.segments) {
        expect(s.start).toBeCloseTo(clock, 6);
        if (s.kind === "walk") {
          expect(s.from).toEqual(at);
          const length = lengthOf(s);
          expect(length).toBeGreaterThan(0);
          expect(s.duration).toBeCloseTo((length / BENCH_WALK_SPEED) * 1000, 6);
          // The heading's forward vector (sin h, cos h) points from `from` to `to`.
          expect(Math.sin(s.heading)).toBeCloseTo((s.to.x - s.from.x) / length, 9);
          expect(Math.cos(s.heading)).toBeCloseTo((s.to.z - s.from.z) / length, 9);
          at = s.to;
        } else {
          expect(s.at).toEqual(at);
        }
        clock += s.duration;
      }
      expect(at).toEqual(entrance);
      expect(walk.lapDuration).toBeCloseTo(clock, 6);
    });

    it("stays in the Walkable_Area at every point", () => {
      for (const s of walksOf(walk)) {
        expect(isWalkable(geometry, s.from)).toBe(true);
        expect(isWalkable(geometry, s.to)).toBe(true);
      }
      for (let t = 0; t <= walk.duration + 100; t += 100) {
        const { position } = walkPoseAt(walk, t);
        expect(isWalkable(geometry, vec2(position.x, position.z))).toBe(true);
      }
    });

    it("walks the front aisle of the Row at its middle, its full length", () => {
      const front = walksOf(walk, "front-aisle");
      const z = (row.frontAisle.rect.minZ + row.frontAisle.rect.maxZ) / 2;
      expectCoversRow(front, row, z);
      // The aisle rect ends at the cross aisle; the leg starts at the cross aisle's centre.
      for (const s of front) expect(inBand(row.frontAisle.rect, s)).toBe(true);
    });

    it("walks the rear aisle of the Row at 0.6 m from the rear faces, its full length", () => {
      const rear = walksOf(walk, "rear-aisle");
      const face = rearFace(geometry, row);
      expectCoversRow(rear, row, face.z + face.normalZ * BENCH_REAR_STANDOFF);
      for (const s of rear) {
        expect(inBand(row.rearAisle.rect, s)).toBe(true);
        expect(Math.abs(s.from.z - face.z)).toBeLessThanOrEqual(INTERACTION_DISTANCE);
      }
    });

    it("walks the cross aisle under the cross Cable_Tray", () => {
      const cross = walksOf(walk, "cross-aisle");
      for (const s of cross) expect(inRect(geometry.crossAisle, s)).toBe(true);
      const tray = must(geometry.cableTrays.find((t) => t.kind === "cross"));
      if (tray.to.z - tray.from.z === 0) return; // One Row per side: no tray between Rows.
      const under = cross.filter((s) => s.from.x === tray.from.x && s.to.x === tray.from.x);
      const overlap = Math.max(
        0,
        ...under.map(
          (s) =>
            Math.min(Math.max(s.from.z, s.to.z), tray.to.z) -
            Math.max(Math.min(s.from.z, s.to.z), tray.from.z),
        ),
      );
      expect(overlap).toBeGreaterThan(0);
    });

    it("returns along the outer aisles", () => {
      const outer = walksOf(walk, "outer-aisle");
      expect(outer.length).toBeGreaterThan(0);
      const { bounds } = geometry;
      const bands: Rect[] = [
        { minX: bounds.minX, minZ: bounds.minZ, maxX: bounds.maxX, maxZ: bounds.minZ + a },
        { minX: bounds.minX, minZ: bounds.maxZ - a, maxX: bounds.maxX, maxZ: bounds.maxZ },
        { minX: bounds.minX, minZ: bounds.minZ, maxX: bounds.minX + a, maxZ: bounds.maxZ },
      ];
      for (const s of outer) expect(bands.some((band) => inRect(band, s))).toBe(true);
    });

    it("stops for two seconds in front of the target Rack's face, facing it", () => {
      const stops = stopsOf(walk);
      if (target === null) {
        expect(stops).toEqual([]);
        return;
      }
      expect(stops).toHaveLength(1);
      const stop = must(stops[0]);
      expect(stop.duration).toBe(BENCH_STOP_MS);
      expect(stop.target).toEqual(target);
      const rack = must(geometry.racks.get(target.rack as RackId));
      const face = target.face === "front" ? rack.frontFace : rack.rearFace;
      expect(stop.at.x).toBeCloseTo((rack.footprint.minX + rack.footprint.maxX) / 2, 9);
      const offFace = (stop.at.z - face.center.z) * face.normal.z;
      expect(offFace).toBeGreaterThan(0);
      expect(offFace).toBeLessThanOrEqual(INTERACTION_DISTANCE);
      // Looking along the reverse of the face's normal.
      expect(
        Math.sin(stop.heading) * face.normal.x + Math.cos(stop.heading) * face.normal.z,
      ).toBeCloseTo(-1, 9);
      const pose = walkPoseAt(walk, stop.start + stop.duration / 2);
      expect(pose.position.x).toBeCloseTo(stop.at.x, 9);
      expect(pose.position.z).toBeCloseTo(stop.at.z, 9);
      expect(pose.heading).toBe(stop.heading);
    });
  });
});

describe("mostComponentsRack", () => {
  it("sums the Components of every Equipment item of a Rack on each face", () => {
    const rows: FixedRow[] = [
      {
        id: "r1",
        racks: [
          { id: "a", position: 1, slotCount: 20, placements: [["e-a" as EntityKey, 1, 1]] },
          {
            id: "b",
            position: 2,
            slotCount: 20,
            placements: [
              ["e-b1" as EntityKey, 1, 1],
              ["e-b2" as EntityKey, 2, 1],
            ],
          },
        ],
      },
    ];
    const components = [
      ...ports("e-a", "rear", 3, "a"),
      ...ports("e-b1", "rear", 2, "b1"),
      ...ports("e-b2", "rear", 2, "b2"),
      ...ports("e-b2", "front", 1, "b2f"),
    ];
    const { state, geometry } = fixedHall(rows, { components });
    expect(mostComponentsRack(state, geometry)).toEqual({ rack: "b", face: "rear", components: 4 });
  });

  it("keeps the first Rack in Row and Rack order on a tie, and the front face on one Rack", () => {
    const tied = fixedHall([row("r1", 2), row("r2", 2)], {
      components: [...ports("r2-e-1", "rear", 2, "x"), ...ports("r1-e-2", "rear", 2, "y")],
    });
    expect(mostComponentsRack(tied.state, tied.geometry)).toEqual({
      rack: "r1-rack-2",
      face: "rear",
      components: 2,
    });
    const faces = fixedHall([row("r1", 1)], {
      components: [...ports("r1-e-1", "rear", 2, "x"), ...ports("r1-e-1", "front", 2, "y")],
    });
    expect(mostComponentsRack(faces.state, faces.geometry)?.face).toBe("front");
  });

  it("is null without Components", () => {
    const { state, geometry } = fixedHall([row("r1", 3)]);
    expect(mostComponentsRack(state, geometry)).toBeNull();
  });
});

describe("benchmarkWalk edge cases and options", () => {
  it("stands at the Hall_Entrance for the whole minimum in a hall without Racks", () => {
    const { state, geometry } = fixedHall([row("r1", 0), row("r2", 0)]);
    const walk = benchmarkWalk(geometry, state);
    expect(walk.row).toBeNull();
    expect(walk.target).toBeNull();
    expect(walk.laps).toBe(1);
    expect(walk.duration).toBe(BENCH_MIN_DURATION_MS);
    expect(walk.segments).toHaveLength(1);
    // At the Hall_Entrance's place and heading, level: the Benchmark_Walk poses stay level while
    // the Hall_Entrance looks down by ENTRANCE_PITCH (hall-polish design choice 51).
    for (const t of [-1, 0, 30_000, 60_000, 90_000])
      expect(walkPoseAt(walk, t)).toEqual({ ...geometry.entrance, pitch: 0 });
  });

  it("scales the lap with the speed and the laps with the minimum duration", () => {
    const { state, geometry } = fixedHall([row("r1", 3), row("r2", 3)]);
    const base = benchmarkWalk(geometry, state, { minDuration: 1 });
    expect(base.laps).toBe(1);
    expect(base.duration).toBe(base.lapDuration);
    const fast = benchmarkWalk(geometry, state, { speed: BENCH_WALK_SPEED * 2, minDuration: 1 });
    expect(fast.lapDuration).toBeCloseTo(base.lapDuration / 2, 6);
    const long = benchmarkWalk(geometry, state, { minDuration: base.lapDuration * 2.5 });
    expect(long.laps).toBe(3);
  });

  it("is deterministic", () => {
    const { state, geometry } = fixedHall(must(CASES[0]).rows, must(CASES[0]).extras);
    expect(benchmarkWalk(geometry, state)).toEqual(benchmarkWalk(geometry, state));
  });
});

describe("walkPoseAt and segmentAt", () => {
  const { state, geometry } = fixedHall(must(CASES[1]).rows, must(CASES[1]).extras);
  const walk = benchmarkWalk(geometry, state);

  it("interpolates along a walk segment at the eye height", () => {
    const s = must(walksOf(walk, "front-aisle")[0]);
    const pose = walkPoseAt(walk, s.start + s.duration / 4);
    expect(pose.position.x).toBeCloseTo(s.from.x + (s.to.x - s.from.x) / 4, 9);
    expect(pose.position.z).toBeCloseTo(s.from.z + (s.to.z - s.from.z) / 4, 9);
    expect(pose.position.y).toBe(geometry.entrance.position.y);
    expect(pose.heading).toBe(s.heading);
    expect(segmentAt(walk, s.start + s.duration / 4)).toBe(s);
  });

  it("repeats every lap and clamps before the start and after the end", () => {
    expect(walk.laps).toBeGreaterThan(1);
    // The middle of the segment a third into the lap, so that rounding of t + lapDuration cannot
    // land on the neighbouring turn (hall-polish task 53.4: the 6.6 m side puts a segment start
    // exactly at a third of the lap).
    const third = must(segmentAt(walk, walk.lapDuration / 3));
    const t = third.start + third.duration / 2;
    const p = walkPoseAt(walk, t);
    const q = walkPoseAt(walk, t + walk.lapDuration);
    expect(q.position.x).toBeCloseTo(p.position.x, 6);
    expect(q.position.z).toBeCloseTo(p.position.z, 6);
    expect(q.heading).toBe(p.heading);
    expect(walkPoseAt(walk, -500)).toEqual(walkPoseAt(walk, 0));
    expect(walkPoseAt(walk, walk.duration + 500)).toEqual(walkPoseAt(walk, walk.duration));
    const end = walkPoseAt(walk, walk.duration);
    expect(end.position.x).toBeCloseTo(geometry.entrance.position.x, 9);
    expect(end.position.z).toBeCloseTo(geometry.entrance.position.z, 9);
    expect(segmentAt(walk, walk.lapDuration + 1)).toBe(walk.segments[walk.segments.length - 1]);
  });
});

// hall-polish task 22.7: the captions of the Guided_Walk (Requirement 20, criterion 6).
describe("walkLegs", () => {
  it("captions each leg with its aisle, the Row's short name and Zone_Label, and what it shows", () => {
    const { state, geometry } = fixedHall(must(CASES[0]).rows, must(CASES[0]).extras);
    const walk = benchmarkWalk(geometry, state);
    const legs = walkLegs(walk, geometry);
    // r2's front aisle is the near outer aisle, on the Hall_Entrance's line (blocks start at z = a),
    // so the walk starts on the front aisle without a cross-aisle leg.
    expect(legs.map((l) => l.leg)).toEqual([
      "front-aisle",
      "stop",
      "front-aisle",
      "row-end",
      "rear-aisle",
      "cross-aisle",
      "outer-aisle",
    ]);
    // Each caption starts with the block part of the readout at the leg's start (hall-polish
    // task 45.2, design choice 34). This hall is one zone block, so no leg splits at a Block_Aisle.
    expect(legs.map((l) => l.block)).toEqual(Array(7).fill("Zone az-1"));
    expect(legs.map((l) => l.caption)).toEqual([
      "Zone az-1. Front aisle of r2 (az-1): the front panels, with their status lights, power indicators, and VM markers.",
      "Zone az-1. Stop in the front aisle of r2 (az-1): the rack with the most components, facing its front panels.",
      "Zone az-1. Front aisle of r2 (az-1): the front panels, with their status lights, power indicators, and VM markers.",
      "Zone az-1. End of r2 (az-1): round the end of the row from its front aisle to its rear aisle.",
      "Zone az-1. Rear aisle of r2 (az-1): the rear panels, with their ports and the cables that rise to the trays overhead.",
      "Zone az-1. Cross aisle beside r2 (az-1): the aisle between the ends of the rows, under the cross cable tray that carries cables between rows.",
      "Zone az-1. Outer aisle from r2 (az-1) back to the entrance: the rack beacons along the rows and the hall walls.",
    ]);
    // The legs cover the lap end to end, and each starts at the walk's pose at its start.
    let clock = 0;
    for (const [i, leg] of legs.entries()) {
      expect(leg.start).toBeCloseTo(clock, 6);
      expect(leg.pose).toEqual(walkPoseAt(walk, leg.start));
      expect(legIndexAt(legs, leg.start + leg.duration / 2)).toBe(i);
      clock += leg.duration;
    }
    expect(clock).toBeCloseTo(walk.lapDuration, 6);
  });

  it("is one entrance stop in a hall without Racks", () => {
    const { state, geometry } = fixedHall([row("r1", 0)]);
    const legs = walkLegs(benchmarkWalk(geometry, state), geometry);
    expect(legs).toHaveLength(1);
    expect(legs[0]?.block).toBe("Zone az-1");
    expect(legs[0]?.caption).toBe(
      "Zone az-1. Hall entrance: this hall has no racks to walk past yet.",
    );
    // Level, at the Hall_Entrance's place and heading (hall-polish design choice 51).
    expect(legs[0]?.pose).toEqual({ ...geometry.entrance, pitch: 0 });
  });
});
