// Unit tests of the Floor_Guide path (task 19.1; Requirement 13, criteria 7 and 8).
import type { EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import {
  CAMERA_BODY,
  EYE_HEIGHT,
  type HallGeometry,
  isWalkable,
  type Pose,
  RACK_DEPTH,
} from "../geometry/place-hall.js";
import { distance2, type Vec2, vec2, vec3 } from "../geometry/vec.js";
import { floorGuide, pathLength } from "./floor-guide.js";

const host = "c1:host-1" as EntityKey;

function oneRowHall(): HallGeometry {
  return fixedHall([
    {
      id: "row-1",
      racks: [
        { id: "rack-1", position: 1, slotCount: 10, placements: [[host, 1, 1]] },
        { id: "rack-2", position: 2, slotCount: 10, placements: [] },
        { id: "rack-3", position: 3, slotCount: 10, placements: [] },
      ],
    },
  ]).geometry;
}

function poseAt(p: Vec2): Pose {
  return { position: vec3(p.x, EYE_HEIGHT, p.z), heading: 0, pitch: 0 };
}

/** Every point along every segment, sampled every 5 cm, is walkable and keeps the Camera_Body. */
function allWalkable(geometry: HallGeometry, path: readonly Vec2[]): boolean {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as Vec2;
    const b = path[i] as Vec2;
    const steps = Math.max(1, Math.ceil(distance2(a, b) / 0.05));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const p = vec2(a.x + t * (b.x - a.x), a.z + t * (b.z - a.z));
      if (!isWalkable(geometry, p, CAMERA_BODY)) return false;
    }
  }
  return true;
}

describe("floorGuide", () => {
  it("is the straight line within one aisle", () => {
    const geometry = oneRowHall();
    const o = geometry.obstacles[0];
    if (o === undefined) throw new Error("no obstacle");
    const from = vec2(o.minX, o.minZ - 1);
    const to = vec2(o.maxX, o.minZ - 1);
    expect(floorGuide(geometry, from, poseAt(to))).toEqual([from, to]);
  });

  it("goes around the Row, Cooling_Unit included, by the shorter end", () => {
    const geometry = oneRowHall();
    const o = geometry.obstacles[0];
    const row = [...geometry.rows.values()][0];
    if (o === undefined || row === undefined) throw new Error("no Row");
    // The obstacle takes in the Cooling_Unit beyond the Rack footprint.
    expect(o.maxX - o.minX).toBeGreaterThan(row.footprint.maxX - row.footprint.minX);
    expect(o.maxZ - o.minZ).toBeCloseTo(RACK_DEPTH);
    const x = o.minX + 0.4 * (o.maxX - o.minX);
    const from = vec2(x, o.minZ - 1);
    const to = vec2(x, o.maxZ + 0.5);
    const path = floorGuide(geometry, from, poseAt(to));
    expect(path[0]).toEqual(from);
    expect(path[path.length - 1]).toEqual(to);
    expect(allWalkable(geometry, path)).toBe(true);
    // The path keeps the Camera_Body: it turns at the corners of the obstacle grown by 0.3 m.
    const b = CAMERA_BODY;
    const viaEnd = (endX: number) =>
      Math.hypot(x - endX, 1 - b) + (o.maxZ - o.minZ + 2 * b) + Math.hypot(x - endX, 0.5 - b);
    expect(pathLength(path)).toBeCloseTo(Math.min(viaEnd(o.minX - b), viaEnd(o.maxX + b)), 9);
    // The path turns at the obstacle corners, not at the Rack footprint's corners.
    expect(path.slice(1, -1).every((p) => p.x === o.minX - b)).toBe(true);
  });

  it("clamps an unwalkable start and a panel pose outside the walls onto the Walkable_Area, keeping the Camera_Body", () => {
    const geometry = oneRowHall();
    const o = geometry.obstacles[0];
    if (o === undefined) throw new Error("no obstacle");
    const inside = vec2((o.minX + o.maxX) / 2, (o.minZ + o.maxZ) / 2);
    const outside = vec2(geometry.bounds.maxX + 5, geometry.bounds.maxZ + 5);
    const path = floorGuide(geometry, inside, poseAt(outside));
    expect(path.length).toBeGreaterThanOrEqual(2);
    expect(allWalkable(geometry, path)).toBe(true);
    expect(path[path.length - 1]).toEqual(
      vec2(geometry.bounds.maxX - CAMERA_BODY, geometry.bounds.maxZ - CAMERA_BODY),
    );
  });

  it("is a single point when both ends are the same", () => {
    const geometry = oneRowHall();
    const p = vec2(geometry.bounds.minX + 0.5, geometry.bounds.minZ + 0.5);
    expect(floorGuide(geometry, p, poseAt(p))).toEqual([p]);
  });
});
