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
  segmentCrossesCylinder,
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

function hallOf(rowSizes: number[]): DataHall {
  return {
    id: "conn:region-1" as DataHallId,
    connectionId: "conn" as ConnectionId,
    regionName: "region-1",
    rows: rowSizes.map((size, i) => ({
      id: `row-${i + 1}` as RowId,
      position: i + 1,
      availabilityZone: `zone-${i + 1}`,
      racks: racks(`r${i + 1}`, size),
    })),
  };
}

/**
 * The minimum aisle width, for the tests that build a specific occlusion from viewpoints 0.6 m
 * from the Rack faces (bugfix `low-equipment-not-visible` widened the default to 3.0 m).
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
    // Two Racks, default 3.0 m aisles: row-1 footprint is x 3.0..4.2, z 3.0..4.2; front aisle
    // z 0..3.0, rear 4.2..7.2.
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
      ["front-start", 2.5, 1.6, 1.5],
      ["front-end", 4.7, 1.6, 1.5],
      ["rear-start", 2.5, 1.6, 5.7],
      ["rear-end", 4.7, 1.6, 5.7],
    ]);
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
    const hall = hallOf([20, 20, 20, 7]);
    for (const g of [
      placeHall(hall, NARROW),
      placeHall(hall),
      placeHall(hall, { aisleWidth: 3, crossAisleWidth: 5 }),
    ]) {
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
