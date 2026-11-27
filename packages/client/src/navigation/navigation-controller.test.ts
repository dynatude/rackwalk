// Unit tests of the Navigation_Controller (tasks 16.1 and 16.3), driven by a fake clock: walking
// stops at the Walkable_Area edge (Req 2.1, 2.3), the Overview_Map move takes at most 1 second
// (Req 2.5), and reduced motion moves instantly (Req 9.5).
import type { DataHallId, EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { clampToWalkable, EYE_HEIGHT, isWalkable, type Pose } from "../geometry/place-hall.js";
import { toFloor, vec2, vec3 } from "../geometry/vec.js";
import { defaultSettings, type RackwalkSettings } from "../settings/settings.js";
import { facePanel } from "./face-panel.js";
import {
  MOVE_DURATION_MS,
  type NavigationClock,
  NavigationController,
  type NavigationStore,
} from "./navigation-controller.js";

const host = "c1:host-1" as EntityKey;

function fakeClock(): NavigationClock & { advance(ms: number): void } {
  let time = 0;
  let queue: (() => void)[] = [];
  return {
    now: () => time,
    requestFrame: (callback) => {
      queue.push(callback);
      return queue.length;
    },
    cancelFrame: () => {
      queue = [];
    },
    advance(ms) {
      const end = time + ms;
      while (time < end) {
        time = Math.min(end, time + 16);
        const frames = queue;
        queue = [];
        for (const frame of frames) frame();
      }
    },
  };
}

function setup(settings: Partial<RackwalkSettings> = {}, prefersReducedMotion = false) {
  const { state, geometry } = fixedHall([
    {
      id: "row-1",
      racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [[host, 1, 1]] }],
    },
  ]);
  const store: NavigationStore = {
    currentDataHall: { peek: () => state.dataHallId },
    displayed: { peek: () => state },
    declarations: { peek: () => [] },
    openDataHall: (id: DataHallId) => id === state.dataHallId,
    nextIssue: () => undefined,
  };
  const clock = fakeClock();
  const nav = new NavigationController({
    store,
    settings: { get: () => ({ ...defaultSettings(), ...settings }) },
    clock,
    prefersReducedMotion: () => prefersReducedMotion,
  });
  nav.setGeometry(geometry);
  return { nav, clock, geometry };
}

describe("NavigationController", () => {
  it("starts at the Hall_Entrance and walks inside the Walkable_Area", () => {
    const { nav, clock, geometry } = setup();
    expect(nav.pose).toEqual(geometry.entrance);
    nav.press("forward");
    clock.advance(10_000);
    nav.release("forward");
    expect(nav.pose.position.z).toBeGreaterThan(geometry.entrance.position.z);
    expect(isWalkable(geometry, toFloor(nav.pose.position))).toBe(true);
  });

  it("stops walking at the walls and at a Row's footprint, every frame inside the Walkable_Area", () => {
    const { nav, clock, geometry } = setup();
    const frames: Pose[] = [];
    nav.onPoseChange((pose) => frames.push(pose));
    const start = geometry.entrance.position;

    // Forward along the cross aisle to the far wall, then held against it.
    nav.press("forward");
    clock.advance(30_000);
    expect(nav.pose.position.z).toBe(geometry.bounds.maxZ);
    expect(nav.pose.position.x).toBe(start.x);
    const atWall = nav.pose;
    clock.advance(2_000);
    nav.release("forward");
    expect(nav.pose).toBe(atWall);

    // Back to the near wall.
    nav.press("backward");
    clock.advance(30_000);
    nav.release("backward");
    expect(nav.pose.position.z).toBe(geometry.bounds.minZ);

    // In the aisle in front of the Row, walking forward stops at the Row's footprint.
    const row = geometry.obstacles[0];
    if (row === undefined) throw new Error("the hall has a Row");
    const midX = (row.minX + row.maxX) / 2;
    nav.moveToPoint(vec2(midX, row.minZ / 2));
    clock.advance(MOVE_DURATION_MS + 16);
    nav.press("forward");
    clock.advance(5_000);
    nav.release("forward");
    expect(nav.pose.position.z).toBe(row.minZ);
    expect(nav.pose.position.x).toBe(midX);

    expect(frames.length).toBeGreaterThan(100);
    for (const pose of frames) expect(isWalkable(geometry, toFloor(pose.position))).toBe(true);
  });

  it("moves to an Overview_Map point within 1 second, keeping the heading", () => {
    const { nav, clock, geometry } = setup();
    const point = clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ));
    let arrivedAt: number | undefined;
    nav.onPoseChange((pose) => {
      if (arrivedAt === undefined && pose.position.x === point.x && pose.position.z === point.z) {
        arrivedAt = clock.now();
      }
    });

    expect(nav.moveToPoint(point)).toBe(true);
    expect(nav.moving).toBe(true);
    expect(arrivedAt).toBeUndefined();
    clock.advance(1_000);
    expect(arrivedAt).toBeDefined();
    expect(arrivedAt).toBeLessThanOrEqual(1_000);
    expect(nav.moving).toBe(false);
    expect(nav.pose).toEqual({
      position: vec3(point.x, EYE_HEIGHT, point.z),
      heading: geometry.entrance.heading,
    });
  });

  it("jumps to an Overview_Map point under reduced motion from the settings or the system", () => {
    for (const instant of [setup({ reducedMotion: true }), setup({}, true)]) {
      const { nav, geometry } = instant;
      const point = clampToWalkable(geometry, vec2(geometry.bounds.minX, geometry.bounds.maxZ));
      nav.moveToPoint(point);
      expect(nav.moving).toBe(false);
      expect(nav.pose.position).toEqual(vec3(point.x, EYE_HEIGHT, point.z));
    }
  });

  it("animates Go_To within the move duration, and jumps under reduced motion", () => {
    const target = setup().geometry;
    const expected = facePanel(target, host, "front");

    const animated = setup();
    expect(animated.nav.goTo(host)).toBe(true);
    expect(animated.nav.pose).not.toEqual(expected);
    animated.clock.advance(MOVE_DURATION_MS + 16);
    expect(animated.nav.pose).toEqual(expected);

    const instant = setup({ reducedMotion: true });
    instant.nav.goTo(host);
    expect(instant.nav.pose).toEqual(expected);
  });
});
