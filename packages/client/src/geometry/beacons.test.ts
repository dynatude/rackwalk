import type {
  ConnectionId,
  DataHall,
  DataHallId,
  KindName,
  Rack,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  beaconSightLinesClear,
  beaconViewpoints,
  checkBeaconSightLines,
  linkRiseBoxes,
  segmentCrossesCylinder,
  segmentCrossesPlate,
  sightLineBlocked,
  visibleBandPoint,
} from "./beacons.js";
import {
  BEACON_BAND_BOTTOM_HEIGHT,
  type HallGeometry,
  placeHall,
  type RackPlacement,
} from "./place-hall.js";
import { vec3 } from "./vec.js";

function racks(prefix: string, count: number): Rack[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}` as RackId,
    position: i + 1,
    rackKind: "vm-rack" as KindName,
    slotCount: 40,
    placements: [],
  }));
}

/**
 * A hall whose Rows, in position order, fill Availability_Zones of `rowsPerZone` Rows each; by
 * default every Row has a zone, and so a block, of its own (design choice 30).
 */
function hallOf(rowSizes: number[], rowsPerZone = 1): DataHall {
  return {
    id: "conn:region-1" as DataHallId,
    connectionId: "conn" as ConnectionId,
    regionName: "region-1",
    rows: rowSizes.map((size, i) => ({
      id: `row-${i + 1}` as RowId,
      position: i + 1,
      availabilityZone: `zone-${Math.floor(i / rowsPerZone) + 1}`,
      racks: racks(`r${i + 1}`, size),
    })),
  };
}

/**
 * The minimum aisle width, for the tests that build a specific occlusion from viewpoints 0.6 m
 * from the Rack faces (the default is 2.0 m, hall-polish design choice 51).
 */
const NARROW = { aisleWidth: 1.2 } as const;

function rackOf(g: HallGeometry, id: string): RackPlacement {
  const r = g.racks.get(id as RackId);
  if (r === undefined) throw new Error(`no rack ${id}`);
  return r;
}

/** The geometry with the box of one Rack replaced. */
function withRackBox(g: HallGeometry, id: string, maxY: number): HallGeometry {
  const racksCopy = new Map(g.racks);
  const r = rackOf(g, id);
  racksCopy.set(r.id, { ...r, box: { min: r.box.min, max: { ...r.box.max, y: maxY } } });
  return { ...g, racks: racksCopy };
}

describe("beaconViewpoints", () => {
  it("puts four viewpoints on the aisle centres, 0.5 m beyond each end Rack, at 1.6 m", () => {
    // Two Racks, default 2.0 m aisles: the longest Row of 2 Racks gives W = 5, so the near side
    // is S = 2 + 0.6 + 0.6 × 5 = 5.6 m wide (hall-polish design choices 48 and 51), and the Row's
    // inner end is at the cross aisle, so row-1's footprint is x 4.4..5.6, z 2.0..3.0 with the
    // 1.0 m Rack depth; front aisle z 0..2.0 and rear 3.0..5.0, both outer aisles.
    const g = placeHall(hallOf([2]));
    const row = g.rows.get("row-1" as RowId);
    expect(row).toBeDefined();
    const points = beaconViewpoints(row as NonNullable<typeof row>).map((v) => [
      v.name,
      Number(v.position.x.toFixed(9)),
      v.position.y,
      Number(v.position.z.toFixed(9)),
    ]);
    expect(points).toEqual([
      ["front-start", 3.9, 1.6, 1],
      ["front-end", 6.1, 1.6, 1],
      ["rear-start", 3.9, 1.6, 4],
      ["rear-end", 6.1, 1.6, 4],
    ]);
  });

  it("puts the viewpoints of a face onto a Block_Aisle on its centre line, 0.5 + 0.75 a from the Row's centre line", () => {
    // Two blocks of one Row each, default 2.0 m aisles: row-1 faces -z with its rear onto the
    // Block_Aisle (z 3.0..6.0), and row-2 (z 6.0..7.0) faces -z with its front onto it.
    const g = placeHall(hallOf([2, 2]));
    const [aisle] = g.blockAisles;
    expect(g.blockAisles).toHaveLength(1);
    const centreZ = ((aisle?.rect.minZ ?? 0) + (aisle?.rect.maxZ ?? 0)) / 2;
    expect(centreZ).toBeCloseTo(4.5, 9);
    const zOf = (id: string, name: string): number | undefined => {
      const row = g.rows.get(id as RowId);
      return beaconViewpoints(row as NonNullable<typeof row>).find((v) => v.name === name)?.position
        .z;
    };
    for (const name of ["rear-start", "rear-end"]) expect(zOf("row-1", name)).toBeCloseTo(4.5, 9);
    for (const name of ["front-start", "front-end"]) expect(zOf("row-2", name)).toBeCloseTo(4.5, 9);
    // 0.5 + 0.75 × 2.0 = 2.0 m from each Row's centre line, half the 1.0 m Rack depth plus half
    // the 1.5 a Block_Aisle.
    const rowCentreZ = (id: string): number => {
      const f = g.rows.get(id as RowId)?.footprint;
      return f === undefined ? Number.NaN : (f.minZ + f.maxZ) / 2;
    };
    expect(centreZ - rowCentreZ("row-1")).toBeCloseTo(2, 9);
    expect(rowCentreZ("row-2") - centreZ).toBeCloseTo(2, 9);
    expect(g.rows.get("row-1" as RowId)?.rearAisle.kind).toBe("block");
    expect(g.rows.get("row-2" as RowId)?.frontAisle.kind).toBe("block");
    expect(checkBeaconSightLines(g).failures).toEqual([]);
  });

  it("gives no viewpoints for a Row without Racks", () => {
    const g = placeHall(hallOf([0, 1]));
    const row = g.rows.get("row-1" as RowId);
    expect(beaconViewpoints(row as NonNullable<typeof row>)).toEqual([]);
  });
});

describe("beaconSightLinesClear", () => {
  it("passes for a small hall", () => {
    const g = placeHall(hallOf([3, 1, 2]));
    const report = checkBeaconSightLines(g);
    expect(report).toEqual({ clear: true, checked: 4 * 6, failures: [] });
    expect(beaconSightLinesClear(g)).toBe(true);
  });

  it("passes for full Rows of 20 Racks, with minimum, default, and wide aisles", () => {
    // One block of four Rows, two on each side of the cross aisle, sharing their aisles.
    const hall = hallOf([20, 20, 20, 7], 4);
    for (const g of [
      placeHall(hall, NARROW),
      placeHall(hall),
      placeHall(hall, { aisleWidth: 4.5, crossAisleWidth: 5 }),
    ]) {
      expect([...g.rows.values()].map((row) => row.side)).toEqual(["near", "far", "near", "far"]);
      const report = checkBeaconSightLines(g);
      expect(report.failures).toEqual([]);
      expect(report.checked).toBe(4 * 67);
    }
  });

  it("sees only part of a far beacon past the nearer ones", () => {
    // From the start of a 20-Rack Row, the line to the centre of the last beacon passes through
    // the neighbouring mast, but the edge of its light band stays visible. The 1.2 m aisle puts
    // the viewpoint close enough to the Row's centre line for the line to cross that mast.
    const g = placeHall(hallOf([20]), NARROW);
    const row = g.rows.get("row-1" as RowId);
    const start = beaconViewpoints(row as NonNullable<typeof row>)[0];
    expect(start?.name).toBe("front-start");
    const from = (start as NonNullable<typeof start>).position;
    const last = rackOf(g, "r1-20");
    const centre = vec3(last.beacon.x, BEACON_BAND_BOTTOM_HEIGHT + 0.05, last.beacon.z);
    expect(sightLineBlocked(g, from, centre, last.id)).toBe(true);
    const visible = visibleBandPoint(g, from, last);
    expect(visible).not.toBeNull();
    expect(sightLineBlocked(g, from, visible as NonNullable<typeof visible>, last.id)).toBe(false);
  });

  it("fails when a tall obstacle stands in a Row", () => {
    // Rack 3 of 5 rises to 3 m: from each end it hides its own beacon and the ones beyond it.
    const g = withRackBox(placeHall(hallOf([5]), NARROW), "r1-3", 3);
    const report = checkBeaconSightLines(g);
    expect(report.clear).toBe(false);
    expect(beaconSightLinesClear(g)).toBe(false);
    const hidden = (name: string): string[] =>
      report.failures.filter((f) => f.viewpoint === name).map((f) => f.rack);
    expect(hidden("front-start")).toEqual(["r1-3", "r1-4", "r1-5"]);
    expect(hidden("rear-start")).toEqual(["r1-3", "r1-4", "r1-5"]);
    expect(hidden("front-end")).toEqual(["r1-1", "r1-2", "r1-3"]);
    expect(hidden("rear-end")).toEqual(["r1-1", "r1-2", "r1-3"]);
    expect(report.failures.every((f) => f.row === "row-1")).toBe(true);
  });

  it("fails when a Cable_Tray hangs down over the beacons", () => {
    const g = placeHall(hallOf([4]));
    const [tray, ...rest] = g.cableTrays;
    expect(tray?.kind).toBe("row");
    const t = tray as NonNullable<typeof tray>;
    const low = { ...t, box: { min: { ...t.box.min, y: 2.1 }, max: { ...t.box.max, y: 2.7 } } };
    const report = checkBeaconSightLines({ ...g, cableTrays: [low, ...rest] });
    expect(report.clear).toBe(false);
    expect(report.failures).toHaveLength(4 * 4);
  });

  it("counts the rises of Links as blockers", () => {
    // A rise 0.5 m wide from the top of Rack 3 into the tray covers that Rack's beacon and hides
    // it, but none nearer the viewpoint; without the Link, or with a 6 mm rise, every beacon
    // stays seen.
    const g = placeHall(hallOf([5]), NARROW);
    const r3 = rackOf(g, "r1-3");
    const route = [vec3(r3.beacon.x, 2.003, r3.beacon.z), vec3(r3.beacon.x, 2.9, r3.beacon.z)];
    expect(checkBeaconSightLines(g).clear).toBe(true);
    expect(checkBeaconSightLines(g, { routes: [route] }).clear).toBe(true);
    const report = checkBeaconSightLines(g, { routes: [route], width: 0.5 });
    const hidden = report.failures.filter((f) => f.viewpoint === "front-start").map((f) => f.rack);
    expect(hidden).toContain("r1-3");
    expect(hidden).not.toContain("r1-1");
    expect(hidden).not.toContain("r1-2");
    expect(beaconSightLinesClear(g, { routes: [route], width: 0.5 })).toBe(false);
  });

  it("counts the Decoration as blockers", () => {
    // A Cooling_Unit box moved over Rack 3 and raised to 3 m hides as a tall Rack does.
    const g = placeHall(hallOf([5]), NARROW);
    const [unit] = g.decoration.coolingUnits;
    expect(unit).toBeDefined();
    const box = rackOf(g, "r1-3").box;
    const tall = {
      ...(unit as NonNullable<typeof unit>),
      box: { min: box.min, max: { ...box.max, y: 3 } },
    };
    const moved = { ...g, decoration: { ...g.decoration, coolingUnits: [tall] } };
    const report = checkBeaconSightLines(moved);
    expect(report.failures.filter((f) => f.viewpoint === "front-start").map((f) => f.rack)).toEqual(
      ["r1-3", "r1-4", "r1-5"],
    );
  });
});

describe("linkRiseBoxes", () => {
  it("keeps the run across the top cap and the rise, not the face run or the tray run", () => {
    const g = placeHall(hallOf([2]));
    const tray = g.cableTrays.find((t) => t.kind === "row");
    const t = tray as NonNullable<typeof tray>;
    const lane = vec3(
      t.box.min.x + 0.1,
      (t.box.min.y + t.box.max.y) / 2,
      (t.box.min.z + t.box.max.z) / 2,
    );
    // Up the rear of Rack 2 (x 5.0..5.6, rear face at z 3.0 with the default 2.0 m aisles),
    // across its top cap, up into the tray lane, and along the lane to 0.1 m from the tray's
    // outer end.
    const x = rackOf(g, "r1-2").beacon.x + 0.1;
    const rearZ = rackOf(g, "r1-2").box.max.z - 0.1;
    expect(rearZ).toBeCloseTo(2.9, 9);
    const route = [
      vec3(x, 1, rearZ),
      vec3(x, 2.003, rearZ),
      vec3(x, 2.003, lane.z),
      vec3(x, lane.y, lane.z),
      vec3(lane.x, lane.y, lane.z),
    ];
    const boxes = linkRiseBoxes(g, [route]);
    expect(boxes).toHaveLength(2);
    const [run, rise] = boxes;
    expect(run?.min.y).toBeCloseTo(2.0, 9);
    expect(run?.max.y).toBeCloseTo(2.006, 9);
    expect(rise?.max.y).toBeCloseTo(lane.y + 0.003, 9);
    expect(rise?.max.x).toBeCloseTo(x + 0.003, 9);
  });
});

describe("segmentCrossesPlate", () => {
  const plate = {
    center: vec3(0, 2, 0),
    normal: vec3(0, 0, 1),
    right: vec3(1, 0, 0),
    up: vec3(0, 1, 0),
    width: 1,
    height: 0.5,
  };
  it("counts a segment through the plate and not one that misses or only touches it", () => {
    expect(segmentCrossesPlate(vec3(0, 2, -1), vec3(0, 2, 1), plate)).toBe(true);
    expect(segmentCrossesPlate(vec3(0, 3, -1), vec3(0, 3, 1), plate)).toBe(false);
    expect(segmentCrossesPlate(vec3(0, 2, 0), vec3(0, 2, 1), plate)).toBe(false);
    expect(segmentCrossesPlate(vec3(-1, 2, 0), vec3(1, 2, 0), plate)).toBe(false);
  });
});

describe("segmentCrossesCylinder", () => {
  it("counts a segment through the cylinder and not one that misses or only touches it", () => {
    const through = segmentCrossesCylinder(vec3(-1, 1, 0), vec3(1, 1, 0), 0, 0, 0.1, 0, 2);
    expect(through).toBe(true);
    expect(segmentCrossesCylinder(vec3(-1, 1, 0.2), vec3(1, 1, 0.2), 0, 0, 0.1, 0, 2)).toBe(false);
    expect(segmentCrossesCylinder(vec3(-1, 1, 0.1), vec3(1, 1, 0.1), 0, 0, 0.1, 0, 2)).toBe(false);
    expect(segmentCrossesCylinder(vec3(-1, 3, 0), vec3(1, 3, 0), 0, 0, 0.1, 0, 2)).toBe(false);
    expect(segmentCrossesCylinder(vec3(-1, 1, 0), vec3(-0.5, 1, 0), 0, 0, 0.1, 0, 2)).toBe(false);
    expect(segmentCrossesCylinder(vec3(-1, 1.5, 0), vec3(1, 2.5, 0), 0, 0, 0.1, 0, 2)).toBe(true);
  });
});
