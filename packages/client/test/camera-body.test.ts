// The Camera_Body (hall-polish Requirement 45, criterion 1; design choice 49; task 54.1): the
// camera's floor position keeps 0.3 m from every Rack footprint, Cooling_Unit, and wall in every
// walk, clamp, animated move, Guided_Walk path, View_Link pose, panel pose, the Hall_Entrance, and
// the pose after leaving the Overhead_View. Decisions item 89 is open; this checks its proposed
// wording as the design states it.
import type { EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { benchmarkWalk, walkPoseAt } from "../src/bench/benchmark-walk.js";
import {
  CAMERA_BODY,
  clampToWalkable,
  EYE_HEIGHT,
  type HallGeometry,
  isWalkable,
  type Pose,
} from "../src/geometry/place-hall.js";
import { type Rect, type Vec2, vec2, vec3 } from "../src/geometry/vec.js";
import { facePanel } from "../src/navigation/face-panel.js";
import { floorGuide } from "../src/navigation/floor-guide.js";
import {
  clampPose,
  leaveOverheadPose,
  movePose,
  OVERHEAD_HEIGHT,
  overheadPoseOver,
  planMove,
  walkStep,
} from "../src/navigation/navigation-controller.js";
import { type FixedRow, fixedHall } from "./support/fixed-hall.js";

const EPS = 1e-9;

const ROWS: FixedRow[] = [1, 2, 3, 4].map((r) => ({
  id: `row-${r}`,
  racks: [1, 2, 3].map((k) => ({
    id: `rack-${r}-${k}`,
    position: k,
    slotCount: 20,
    placements: [[`e-${r}-${k}` as EntityKey, 1, 1] as const],
  })),
}));

// The minimum, the default of 2.0 m (hall-polish design choice 51), and a wider aisle.
const halls = [1.2, 2, 3].map((aisleWidth) => ({
  aisleWidth,
  ...fixedHall(ROWS, { options: { aisleWidth } }),
}));

/** The Euclidean distance from `p` to the closed rectangle `r`; 0 inside it. */
function distanceToRect(r: Rect, p: Vec2): number {
  const dx = Math.max(r.minX - p.x, 0, p.x - r.maxX);
  const dz = Math.max(r.minZ - p.z, 0, p.z - r.maxZ);
  return Math.hypot(dx, dz);
}

/** The least distance from `p` to the walls, every Row footprint, and every Cooling_Unit. */
function clearance(g: HallGeometry, p: Vec2): number {
  const b = g.bounds;
  const walls = Math.min(p.x - b.minX, b.maxX - p.x, p.z - b.minZ, b.maxZ - p.z);
  const things = [
    ...g.obstacles,
    ...[...g.racks.values()].map((r) => r.footprint),
    ...g.decoration.coolingUnits.map((c) => ({
      minX: c.box.min.x,
      minZ: c.box.min.z,
      maxX: c.box.max.x,
      maxZ: c.box.max.z,
    })),
  ];
  return Math.min(walls, ...things.map((r) => distanceToRect(r, p)));
}

function expectBody(g: HallGeometry, p: Vec2, where: string): void {
  expect(isWalkable(g, p), `${where}: walkable`).toBe(true);
  expect(clearance(g, p), `${where}: keeps the Camera_Body`).toBeGreaterThanOrEqual(
    CAMERA_BODY - EPS,
  );
}

const floorOf = (pose: Pose): Vec2 => vec2(pose.position.x, pose.position.z);

/** Floor points on a grid over the hall and a little beyond its walls. */
function grid(g: HallGeometry, step = 0.25): Vec2[] {
  const b = g.bounds;
  const points: Vec2[] = [];
  for (let x = b.minX - 1; x <= b.maxX + 1; x += step) {
    for (let z = b.minZ - 1; z <= b.maxZ + 1; z += step) points.push(vec2(x, z));
  }
  return points;
}

describe.each(halls)("the Camera_Body with $aisleWidth m aisles", ({ geometry: g, state }) => {
  it("clamps every floor point to the nearest point that keeps 0.3 m", () => {
    for (const p of grid(g)) {
      const q = clampToWalkable(g, p, CAMERA_BODY);
      expectBody(g, q, `clamp of (${p.x}, ${p.z})`);
      expect(isWalkable(g, q, CAMERA_BODY)).toBe(true);
      // A point that already keeps the body stays where it is.
      if (isWalkable(g, p, CAMERA_BODY)) expect(q).toEqual(p);
    }
  });

  it("stops a walk into a Row or a wall 0.3 m short of it", () => {
    for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 2, Math.PI / 4]) {
      let pose: Pose = { ...g.entrance, heading };
      for (let i = 0; i < 40; i++) {
        pose = walkStep(g, pose, new Set(["forward"]), 4, 0.25);
        expectBody(g, floorOf(pose), `walk at heading ${heading}`);
      }
    }
  });

  it("clamps a View_Link pose and the pose after the Overhead_View", () => {
    for (const rack of g.racks.values()) {
      const c = vec2(
        (rack.footprint.minX + rack.footprint.maxX) / 2,
        (rack.footprint.minZ + rack.footprint.maxZ) / 2,
      );
      const clamped = clampPose(g, { position: vec3(c.x, EYE_HEIGHT, c.z), heading: 0, pitch: 0 });
      expectBody(g, floorOf(clamped), `clamp in ${rack.id}`);
      const left = leaveOverheadPose(g, overheadPoseOver(g, c, 0, OVERHEAD_HEIGHT));
      expectBody(g, floorOf(left), `leaving the Overhead_View over ${rack.id}`);
    }
  });

  it("keeps it at the Hall_Entrance, at every panel pose, and along every animated move", () => {
    expectBody(g, floorOf(g.entrance), "Hall_Entrance");
    for (const key of g.equipment.keys()) {
      for (const face of ["front", "rear"] as const) {
        const pose = facePanel(g, key, face);
        if (pose === undefined) continue;
        expectBody(g, floorOf(pose), `${face} panel of ${key}`);
        const path = floorGuide(g, floorOf(g.entrance), pose);
        for (const p of path) expectBody(g, p, `Floor_Guide to ${key}`);
        const move = planMove(g, g.entrance, pose, 0);
        for (let t = 0; t <= move.duration; t += move.duration / 50) {
          expectBody(g, floorOf(movePose(move, t).pose), `move to ${key}`);
        }
      }
    }
  });

  it("keeps it along the Guided_Walk", () => {
    const walk = benchmarkWalk(g, state);
    for (let t = 0; t <= walk.lapDuration; t += 50) {
      expectBody(g, floorOf(walkPoseAt(walk, t)), `Guided_Walk at ${t} ms`);
    }
  });
});
