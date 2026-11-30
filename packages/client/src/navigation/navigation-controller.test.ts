// Unit tests of the Navigation_Controller (tasks 16.1 and 16.3), driven by a fake clock: walking
// stops at the Walkable_Area edge (Req 2.1, 2.3), the Overview_Map move takes at most 1 second
// (Req 2.5), and reduced motion moves instantly (Req 9.5).
import type { DataHallId, EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import {
  clampToWalkable,
  EYE_HEIGHT,
  isWalkable,
  PITCH_LIMIT,
  type Pose,
} from "../geometry/place-hall.js";
import { toFloor, vec2, vec3 } from "../geometry/vec.js";
import { defaultSettings, type RackwalkSettings } from "../settings/settings.js";
import { facePanel } from "./face-panel.js";
import {
  clampPose,
  LOOK_KEY_RADIANS_PER_SECOND,
  LOOK_RADIANS_PER_PIXEL,
  lookStep,
  MAX_WALK_SECONDS,
  MOVE_DURATION_MS,
  movePose,
  type NavigationClock,
  NavigationController,
  type NavigationStore,
  TURN_KEY_RADIANS_PER_SECOND,
  wrapAngle,
} from "./navigation-controller.js";

const host = "c1:host-1" as EntityKey;

/** A clock whose `advance` runs 16 ms frames and whose `stall` runs one frame after `ms`. */
function fakeClock(): NavigationClock & { advance(ms: number): void; stall(ms: number): void } {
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
    stall(ms) {
      time += ms;
      const frames = queue;
      queue = [];
      for (const frame of frames) frame();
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
      pitch: 0,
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

// Bugfix `low-equipment-not-visible`, task 4.4: the pitch by pointer and by held look keys,
// `levelView`, and the moves that keep or reset the pitch (Requirements 2.3, 3.13, 3.15, 3.16,
// 3.17).
describe("NavigationController pitch", () => {
  /** The controller with its view tilted by a Pointer_Look_Mode movement of `dy` pixels. */
  function tilted(dy: number, settings: Partial<RackwalkSettings> = {}) {
    const context = setup(settings);
    context.nav.beginLook();
    context.nav.look(0, dy);
    context.nav.endLook();
    return context;
  }

  it("tilts up when the pointer moves up in Pointer_Look_Mode, and only there", () => {
    const { nav, geometry } = setup();
    nav.look(0, -100);
    expect(nav.pose).toEqual(geometry.entrance);

    nav.beginLook();
    nav.look(0, -100);
    expect(nav.pose.pitch).toBeCloseTo(100 * LOOK_RADIANS_PER_PIXEL, 12);
    expect(nav.pose.heading).toBe(geometry.entrance.heading);
    expect(nav.pose.position).toEqual(geometry.entrance.position);
    nav.look(0, 200);
    expect(nav.pose.pitch).toBeCloseTo(-100 * LOOK_RADIANS_PER_PIXEL, 12);
  });

  it("holds the pitch within ±60 degrees", () => {
    const level = setup().geometry.entrance;
    expect(lookStep(level, 0, -1e6).pitch).toBe(PITCH_LIMIT);
    expect(lookStep(level, 0, 1e6).pitch).toBe(-PITCH_LIMIT);
    expect(lookStep(level, 0, 0)).toBe(level);
    expect(lookStep(level, Number.NaN, Number.POSITIVE_INFINITY)).toBe(level);
    const turned = lookStep(level, 10, -10);
    expect(turned.heading).toBeCloseTo(level.heading - 10 * LOOK_RADIANS_PER_PIXEL, 12);
    expect(turned.pitch).toBeCloseTo(10 * LOOK_RADIANS_PER_PIXEL, 12);

    const { nav } = tilted(-1e6);
    expect(nav.pose.pitch).toBe(PITCH_LIMIT);
  });

  it("tilts at 45 degrees per second while a look key is held, and stops at the limit", () => {
    const { nav, clock } = setup();
    nav.pressLook("up");
    clock.advance(1_000);
    expect(LOOK_KEY_RADIANS_PER_SECOND).toBe(Math.PI / 4);
    expect(nav.pose.pitch).toBeCloseTo(Math.PI / 4, 10);
    clock.advance(1_000);
    expect(nav.pose.pitch).toBe(PITCH_LIMIT);
    nav.releaseLook("up");

    nav.pressLook("down");
    clock.advance(4_000);
    nav.releaseLook("down");
    expect(nav.pose.pitch).toBe(-PITCH_LIMIT);
    const after = nav.pose;
    clock.advance(1_000);
    expect(nav.pose).toBe(after);
  });

  it("caps one stalled frame of a held look key at MAX_WALK_SECONDS", () => {
    const { nav, clock } = setup();
    nav.pressLook("down");
    clock.stall(2_000);
    expect(nav.pose.pitch).toBeCloseTo(-LOOK_KEY_RADIANS_PER_SECOND * MAX_WALK_SECONDS, 12);
  });

  it("cancels out with both look keys held", () => {
    const { nav, clock, geometry } = setup();
    nav.pressLook("up");
    nav.pressLook("down");
    clock.advance(500);
    expect(nav.pose).toEqual(geometry.entrance);
  });

  it("releases the look keys with releaseAll", () => {
    const { nav, clock } = setup();
    nav.pressLook("down");
    clock.advance(200);
    nav.releaseAll();
    const pitch = nav.pose.pitch;
    expect(pitch).toBeLessThan(0);
    clock.advance(1_000);
    expect(nav.pose.pitch).toBe(pitch);
  });

  it("ends an animated move when a look key is pressed", () => {
    const { nav, geometry } = setup();
    nav.moveToPoint(clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ)));
    expect(nav.moving).toBe(true);
    nav.pressLook("up");
    expect(nav.moving).toBe(false);
  });

  it("levels the view with an animated move that keeps the position and heading", () => {
    const { nav, clock } = tilted(-200);
    const before = nav.pose;
    nav.levelView();
    expect(nav.moving).toBe(true);
    clock.advance(MOVE_DURATION_MS / 2);
    expect(nav.pose.pitch).toBeGreaterThan(0);
    expect(nav.pose.pitch).toBeLessThan(before.pitch);
    clock.advance(MOVE_DURATION_MS);
    expect(nav.moving).toBe(false);
    expect(nav.pose).toEqual({ position: before.position, heading: before.heading, pitch: 0 });
  });

  it("levels the view at once under reduced motion", () => {
    const { nav } = tilted(-200, { reducedMotion: true });
    const before = nav.pose;
    nav.levelView();
    expect(nav.moving).toBe(false);
    expect(nav.pose).toEqual({ position: before.position, heading: before.heading, pitch: 0 });
  });

  it("eases the pitch of a move with the easing of the position", () => {
    const from: Pose = { position: vec3(0, EYE_HEIGHT, 0), heading: 0, pitch: -0.8 };
    const to: Pose = { position: vec3(4, EYE_HEIGHT, 0), heading: 0, pitch: 0.4 };
    for (const now of [0, 150, 300, 450]) {
      const { pose } = movePose(null, { from, to, start: 0, duration: 600 }, now);
      const e = pose.position.x / 4;
      expect(pose.pitch).toBeCloseTo(from.pitch + (to.pitch - from.pitch) * e, 12);
    }
    expect(movePose(null, { from, to, start: 0, duration: 600 }, 600).pose).toBe(to);
  });

  it("keeps the pitch while walking, on the Overview_Map move, and in the clamp", () => {
    const { nav, clock, geometry } = tilted(-150);
    const pitch = nav.pose.pitch;
    nav.press("forward");
    clock.advance(1_000);
    nav.release("forward");
    expect(nav.pose.position.z).toBeGreaterThan(geometry.entrance.position.z);
    expect(nav.pose.pitch).toBe(pitch);

    nav.moveToPoint(clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ)));
    clock.advance(MOVE_DURATION_MS + 16);
    expect(nav.pose.pitch).toBe(pitch);

    const outside: Pose = { position: vec3(-100, EYE_HEIGHT, -100), heading: 1, pitch };
    const clamped = clampPose(geometry, outside);
    expect(isWalkable(geometry, toFloor(clamped.position))).toBe(true);
    expect(clamped.heading).toBe(1);
    expect(clamped.pitch).toBe(pitch);
  });

  it("opens a Data_Hall level at its Hall_Entrance", () => {
    const { nav, geometry } = tilted(-150);
    expect(nav.pose.pitch).not.toBe(0);
    expect(nav.openDataHall(geometry.dataHallId)).toBe(true);
    expect(nav.pose).toEqual(geometry.entrance);
    expect(nav.pose.pitch).toBe(0);
  });
});

// Spec `turning-needs-right-button`, task 1.6: the held Turn_Keys (`pressTurn`, `releaseTurn`)
// and the Turn_Entry_Point (`turnBy`) (Requirements 13.3, 1.3, 1.6, 1.8, 1.9, 1.10, 1.11, 4.3,
// 4.6, 4.7, 5.10, 6.1, 6.2, 6.4, 10.5, 10.10, 11.3).
describe("NavigationController turning", () => {
  /** Expects `actual` to equal `expected` as angles, modulo a full turn. */
  function expectHeading(actual: number, expected: number): void {
    expect(wrapAngle(actual - expected)).toBeCloseTo(0, 10);
  }

  it("turns at 90 degrees per second while a Turn_Key is held, left up and right down", () => {
    expect(TURN_KEY_RADIANS_PER_SECOND).toBe(Math.PI / 2);
    const { nav, clock, geometry } = setup();
    const start = geometry.entrance;
    nav.pressTurn("left");
    clock.advance(1_000);
    nav.releaseTurn("left");
    expectHeading(nav.pose.heading, start.heading + Math.PI / 2);
    expect(nav.pose.position).toEqual(start.position);
    expect(nav.pose.pitch).toBe(start.pitch);

    nav.pressTurn("right");
    clock.advance(500);
    nav.releaseTurn("right");
    expectHeading(nav.pose.heading, start.heading + Math.PI / 4);
    expect(nav.pose.heading).toBeGreaterThanOrEqual(-Math.PI);
    expect(nav.pose.heading).toBeLessThan(Math.PI);
  });

  it("keeps the heading with both Turn_Keys held", () => {
    const { nav, clock, geometry } = setup();
    nav.pressTurn("left");
    nav.pressTurn("right");
    clock.advance(500);
    expect(nav.pose).toEqual(geometry.entrance);
  });

  it("caps one stalled frame of a held Turn_Key at MAX_WALK_SECONDS", () => {
    const { nav, clock, geometry } = setup();
    nav.pressTurn("right");
    clock.stall(2_000);
    expectHeading(
      nav.pose.heading,
      geometry.entrance.heading - TURN_KEY_RADIANS_PER_SECOND * MAX_WALK_SECONDS,
    );
  });

  it("turns, walks, and tilts in the same frames", () => {
    const { nav, clock, geometry } = setup();
    const start = geometry.entrance;
    nav.press("forward");
    nav.pressLook("up");
    nav.pressTurn("left");
    clock.advance(500);
    nav.releaseAll();
    expectHeading(nav.pose.heading, start.heading + Math.PI / 4);
    expect(nav.pose.pitch).toBeCloseTo(LOOK_KEY_RADIANS_PER_SECOND * 0.5, 10);
    expect(nav.pose.position).not.toEqual(start.position);
    expect(isWalkable(geometry, toFloor(nav.pose.position))).toBe(true);
  });

  it("stops turning on releaseTurn, releaseAll, and dispose", () => {
    const stops: ((nav: NavigationController) => void)[] = [
      (nav) => nav.releaseTurn("left"),
      (nav) => nav.releaseAll(),
      (nav) => nav.dispose(),
    ];
    for (const stop of stops) {
      const { nav, clock, geometry } = setup();
      nav.pressTurn("left");
      clock.advance(200);
      stop(nav);
      const heading = nav.pose.heading;
      expect(heading).not.toBe(geometry.entrance.heading);
      clock.advance(1_000);
      expect(nav.pose.heading).toBe(heading);
    }
  });

  it("ends an animated move where it stands when a Turn_Key is pressed, and turns from there", () => {
    const { nav, clock, geometry } = setup();
    nav.moveToPoint(clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ)));
    clock.advance(MOVE_DURATION_MS / 2);
    expect(nav.moving).toBe(true);
    const mid = nav.pose;
    nav.pressTurn("left");
    expect(nav.moving).toBe(false);
    clock.advance(500);
    expect(nav.pose.position).toEqual(mid.position);
    expectHeading(nav.pose.heading, mid.heading + Math.PI / 4);
  });

  it("turns at the same rate under reduced motion from the settings and from the system", () => {
    for (const context of [setup(), setup({ reducedMotion: true }), setup({}, true)]) {
      const { nav, clock, geometry } = context;
      nav.pressTurn("left");
      clock.advance(1_000);
      expectHeading(nav.pose.heading, geometry.entrance.heading + Math.PI / 2);
    }
  });

  it("turns at once with turnBy outside Pointer_Look_Mode, with and without reduced motion", () => {
    for (const context of [setup(), setup({ reducedMotion: true })]) {
      const { nav, geometry } = context;
      const seen: Pose[] = [];
      nav.onPoseChange((pose) => seen.push(pose));
      expect(nav.looking).toBe(false);
      nav.turnBy(0.3);
      expect(nav.moving).toBe(false);
      expect(nav.pose.heading).toBeCloseTo(wrapAngle(geometry.entrance.heading + 0.3), 12);
      expect(nav.pose.position).toEqual(geometry.entrance.position);
      expect(nav.pose.pitch).toBe(geometry.entrance.pitch);
      expect(seen).toHaveLength(1);
      for (const angle of [0, -0, Number.NaN, Number.POSITIVE_INFINITY]) nav.turnBy(angle);
      expect(seen).toHaveLength(1);
    }
  });

  it("ends a running move at its current pose with turnBy", () => {
    const { nav, clock, geometry } = setup();
    nav.moveToPoint(clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ)));
    clock.advance(MOVE_DURATION_MS / 2);
    const mid = nav.pose;
    nav.turnBy(-0.5);
    expect(nav.moving).toBe(false);
    clock.advance(MOVE_DURATION_MS);
    expect(nav.pose.position).toEqual(mid.position);
    expect(nav.pose.heading).toBeCloseTo(wrapAngle(mid.heading - 0.5), 12);
  });

  it("still turns and tilts with look only inside Pointer_Look_Mode", () => {
    const { nav, geometry } = setup();
    nav.look(40, -40);
    expect(nav.pose).toEqual(geometry.entrance);
    nav.beginLook();
    nav.look(40, -40);
    expectHeading(nav.pose.heading, geometry.entrance.heading - 40 * LOOK_RADIANS_PER_PIXEL);
    expect(nav.pose.pitch).toBeCloseTo(40 * LOOK_RADIANS_PER_PIXEL, 12);
    nav.look(0, -1e6);
    expect(nav.pose.pitch).toBe(PITCH_LIMIT);
    nav.endLook();
  });

  it("walks along the new heading after a turn, inside the Walkable_Area", () => {
    const { nav, clock, geometry } = setup();
    nav.turnBy(Math.PI / 2);
    const start = nav.pose;
    nav.press("forward");
    clock.advance(300);
    nav.release("forward");
    const dx = nav.pose.position.x - start.position.x;
    const dz = nav.pose.position.z - start.position.z;
    const length = Math.hypot(dx, dz);
    expect(length).toBeGreaterThan(0);
    expect(dx / length).toBeCloseTo(Math.sin(start.heading), 6);
    expect(dz / length).toBeCloseTo(Math.cos(start.heading), 6);

    nav.press("forward");
    clock.advance(30_000);
    nav.release("forward");
    expect(isWalkable(geometry, toFloor(nav.pose.position))).toBe(true);
  });
});
