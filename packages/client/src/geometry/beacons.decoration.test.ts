// hall-polish Requirement 5, criterion 13: the ceiling, the walls, the door, the aisle signs, the
// Light_Fixtures, and the Cooling_Units stay out of the sight lines of Requirement 2, criterion 13.
// The design gives no property for this criterion, so this test proves it (task 9.10).
//
// **Validates: Requirements 5.13**
//
// The sight lines are those of hall-view design choice 11: from each of the four viewpoints of a
// Row (`beaconViewpoints`) to points across the whole visible half of the light band of every
// Rack_Beacon in that Row. Each sight line is tested against each Decoration item on its own, with
// the same segment tests that `beacons.ts` uses, so a failure names the item that blocks. The
// floor is tested too. Rack boxes, masts, Cable_Trays, and Link rises are left out: they are not
// Decoration, and hall-view Property 2 covers them.
import type {
  ConnectionId,
  DataHall,
  DataHallId,
  KindName,
  Rack,
  RackId,
  RowId,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbDataHallLayout, arbGeometryOptions } from "../../test/support/arb/geometry.js";
import { arbZonedDataHall } from "../../test/support/arb/zoned-hall.js";
import { beaconViewpoints, segmentCrossesPlate } from "./beacons.js";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  BEACON_BASE_HEIGHT,
  BEACON_RADIUS,
  BEACON_TOP_HEIGHT,
  type GeometryOptions,
  type HallGeometry,
  placeHall,
  type RackPlacement,
} from "./place-hall.js";
import {
  type Box3,
  type PlaneRect,
  type Rect,
  rectCenter,
  segmentCrossesBox,
  type Vec3,
  vec3,
} from "./vec.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 120_000;

const ARC_FRACTIONS: readonly number[] = [0, -0.5, 0.5, -0.95, 0.95];
const BAND_FRACTIONS: readonly number[] = [0, 0.5, 1];

type Blocker =
  | { name: string; box: Box3; plate?: undefined }
  | { name: string; plate: PlaneRect; box?: undefined };

function horizontalPlate(r: Rect, y: number): PlaneRect {
  const c = rectCenter(r);
  return {
    center: vec3(c.x, y, c.z),
    normal: vec3(0, 1, 0),
    right: vec3(1, 0, 0),
    up: vec3(0, 0, -1),
    width: r.maxX - r.minX,
    height: r.maxZ - r.minZ,
  };
}

/** Every Decoration item of the geometry, each named for the failure report. */
function decorationBlockers(g: HallGeometry): Blocker[] {
  const d = g.decoration;
  return [
    { name: "floor", plate: horizontalPlate(d.floor.rect, 0) },
    { name: "ceiling", plate: horizontalPlate(d.ceiling.rect, d.ceiling.height) },
    ...d.walls.map((box, i) => ({ name: `wall ${i}`, box })),
    { name: "door", box: d.door.box },
    ...d.lightFixtures.map((f, i) => ({ name: `Light_Fixture ${i} (${f.aisle})`, box: f.box })),
    ...d.coolingUnits.map((u) => ({ name: `Cooling_Unit of ${u.row}`, box: u.box })),
    ...d.aisleSigns.map((s, i) => ({
      name: `aisle sign ${i} (${s.kind}, ${s.end})`,
      plate: s.face,
    })),
  ];
}

/** Points across the visible half of the light band of `rack`'s Rack_Beacon, seen from `from`. */
function bandPoints(from: Vec3, rack: RackPlacement): Vec3[] {
  const c = rack.beacon;
  const dx = from.x - c.x;
  const dz = from.z - c.z;
  const d = Math.hypot(dx, dz);
  if (d <= BEACON_RADIUS) return [];
  const ux = dx / d;
  const uz = dz / d;
  const halfArc = Math.acos(BEACON_RADIUS / d);
  const bottom = c.y + (BEACON_BAND_BOTTOM_HEIGHT - BEACON_BASE_HEIGHT);
  const top = c.y + (BEACON_TOP_HEIGHT - BEACON_BASE_HEIGHT);
  const points: Vec3[] = [];
  for (const arc of ARC_FRACTIONS) {
    const phi = arc * halfArc;
    const ox = Math.cos(phi) * ux - Math.sin(phi) * uz;
    const oz = Math.sin(phi) * ux + Math.cos(phi) * uz;
    for (const band of BAND_FRACTIONS) {
      points.push(
        vec3(c.x + BEACON_RADIUS * ox, bottom + band * (top - bottom), c.z + BEACON_RADIUS * oz),
      );
    }
  }
  return points;
}

/** Each (Row, viewpoint, Rack, Decoration item) whose item blocks a sight line, and the count. */
function decorationBlocks(g: HallGeometry): { blocked: string[]; sightLines: number } {
  const blockers = decorationBlockers(g);
  const blocked = new Set<string>();
  let sightLines = 0;
  for (const row of g.rows.values()) {
    const racks = row.racks
      .map((id) => g.racks.get(id))
      .filter((r): r is RackPlacement => r !== undefined);
    for (const viewpoint of beaconViewpoints(row)) {
      const from = viewpoint.position;
      for (const rack of racks) {
        for (const to of bandPoints(from, rack)) {
          sightLines += 1;
          for (const b of blockers) {
            const hit =
              b.box !== undefined
                ? segmentCrossesBox(from, to, b.box)
                : segmentCrossesPlate(from, to, b.plate);
            if (hit) blocked.add(`${row.id} ${viewpoint.name} ${rack.id}: ${b.name}`);
          }
        }
      }
    }
  }
  return { blocked: [...blocked], sightLines };
}

function racksOf(prefix: string, count: number): Rack[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}` as RackId,
    position: i + 1,
    rackKind: "vm-rack" as KindName,
    slotCount: 40,
    placements: [],
  }));
}

/**
 * A hall whose Rows, in position order, fill Availability_Zones of `rowsPerZone` Rows each, so
 * each zone becomes one Zone_Block with Rows on both sides of the cross aisle (design choice 30).
 */
function hallOf(rowSizes: number[], rowsPerZone: number): DataHall {
  return {
    id: "conn:region-1" as DataHallId,
    connectionId: "conn" as ConnectionId,
    regionName: "region-1",
    rows: rowSizes.map((size, i) => ({
      id: `row-${i + 1}` as RowId,
      position: i + 1,
      availabilityZone: `zone-${Math.floor(i / rowsPerZone) + 1}`,
      racks: racksOf(`r${i + 1}`, size),
    })),
  };
}

const EXAMPLES: readonly {
  name: string;
  rows: number[];
  rowsPerZone: number;
  options?: Partial<GeometryOptions>;
}[] = [
  { name: "one Rack", rows: [1], rowsPerZone: 1 },
  { name: "three short Rows", rows: [3, 1, 2], rowsPerZone: 3 },
  {
    name: "full Rows, 1.2 m aisles",
    rows: [20, 20, 20, 7],
    rowsPerZone: 4,
    options: { aisleWidth: 1.2 },
  },
  { name: "full Rows, default aisles", rows: [20, 20, 20, 7], rowsPerZone: 4 },
  {
    name: "full Rows, wide aisles",
    rows: [20, 20, 20, 7],
    rowsPerZone: 4,
    options: { aisleWidth: 4.5, crossAisleWidth: 5 },
  },
  { name: "many Rows", rows: [20, 12, 20, 5, 20, 20, 1, 20, 9, 20], rowsPerZone: 3 },
];

describe("Requirement 5, criterion 13: the Decoration blocks no beacon sight line", () => {
  for (const example of EXAMPLES) {
    it(`holds for the example hall with ${example.name}`, () => {
      const g = placeHall(hallOf(example.rows, example.rowsPerZone), example.options);
      const d = g.decoration;
      // The hall holds every kind of Decoration item, so the check is not empty.
      expect(d.lightFixtures.length).toBeGreaterThan(0);
      expect(d.coolingUnits.length).toBeGreaterThan(0);
      // A hall of one Rack has no aisle signs; every other example has them, because a side of
      // one of its blocks holds two Rows.
      if (example.rows.length > 1) expect(d.aisleSigns.length).toBeGreaterThan(0);
      // The hall of many Rows has four blocks, so some viewpoints stand on Block_Aisles.
      if (example.name === "many Rows") {
        expect(g.blockAisles).toHaveLength(3);
        // Each Block_Aisle has its two `block` Light_Fixtures among the Decoration items.
        expect(d.lightFixtures.filter((f) => f.aisle === "block")).toHaveLength(6);
        expect(
          [...g.rows.values()].some(
            (row) => row.frontAisle.kind === "block" || row.rearAisle.kind === "block",
          ),
        ).toBe(true);
      }
      const { blocked, sightLines } = decorationBlocks(g);
      expect(blocked).toEqual([]);
      const pairs = example.rows.reduce((sum, n) => sum + 4 * n, 0);
      expect(sightLines).toBe(pairs * ARC_FRACTIONS.length * BAND_FRACTIONS.length);
    });
  }

  it(
    "holds for generated Layouts and geometry options",
    () => {
      let sightLinesInAll = 0;
      let blockFixtures = 0;
      // Half the halls are zoned, so that Block_Aisles and their `block` Light_Fixtures occur.
      const arbHall = fc.oneof(
        fc.tuple(arbDataHallLayout(), arbGeometryOptions()).map(([hall, options]) => ({
          hall,
          options,
        })),
        fc
          .tuple(arbZonedDataHall({ maxRows: 12 }), arbGeometryOptions())
          .map(([{ dataHall, racksPerRow }, options]) => ({
            hall: dataHall,
            options: { ...options, racksPerRow },
          })),
      );
      fc.assert(
        fc.property(arbHall, ({ hall, options }) => {
          const g = placeHall(hall, options);
          const { blocked, sightLines } = decorationBlocks(g);
          expect(blocked).toEqual([]);
          sightLinesInAll += sightLines;
          blockFixtures += g.decoration.lightFixtures.filter((f) => f.aisle === "block").length;
        }),
        { numRuns: NUM_RUNS },
      );
      expect(sightLinesInAll).toBeGreaterThan(NUM_RUNS * 4 * ARC_FRACTIONS.length);
      expect(blockFixtures, "block Light_Fixtures among the Decoration items").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
