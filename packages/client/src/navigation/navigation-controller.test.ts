// Unit tests of the Navigation_Controller (tasks 16.1 and 16.3), driven by a fake clock: walking
// stops at the Walkable_Area edge (Req 2.1, 2.3), the Overview_Map move takes at most 1 second
// (Req 2.5), and reduced motion moves instantly (Req 9.5).
import type { DataHallId, EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { benchmarkWalk, walkLegs, walkPoseAt } from "../bench/benchmark-walk.js";
import {
  CAMERA_BODY,
  clampToWalkable,
  ENTRANCE_PITCH,
  EYE_HEIGHT,
  isWalkable,
  PITCH_LIMIT,
  type Pose,
} from "../geometry/place-hall.js";
import { distance2, toFloor, vec2, vec3 } from "../geometry/vec.js";
import { HALL_FOV_Y_DEGREES, ZOOM_MIN_FACTOR, zoomedFovY } from "../renderer/camera.js";
import { defaultSettings, type RackwalkSettings } from "../settings/settings.js";
import { facePanel } from "./face-panel.js";
import { floorGuide, pathLength } from "./floor-guide.js";
import { landingPoint } from "./landing.js";
import {
  ARRIVAL_DURATION_MS,
  arrivalStartPose,
  clampPose,
  GUIDED_WALK_STEP_MS,
  LOOK_KEY_RADIANS_PER_SECOND,
  LOOK_RADIANS_PER_PIXEL,
  lookRadiansPerPixel,
  lookStep,
  MAX_MOVE_DURATION_MS,
  MAX_RUN_SPEED,
  MAX_WALK_SECONDS,
  MIN_MOVE_DURATION_MS,
  moveDurationMs,
  movePose,
  type NavigationAnimation,
  type NavigationClock,
  NavigationController,
  type NavigationStore,
  type NavigationTimers,
  OVERHEAD_HEIGHT,
  OVERHEAD_MAX_HEIGHT,
  OVERHEAD_MIN_HEIGHT,
  OVERHEAD_PITCH,
  overheadViewCentre,
  planMove,
  TURN_KEY_RADIANS_PER_SECOND,
  walkSpeed,
  wrapAngle,
  ZOOM_DURATION_MS,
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

function setup(
  settings: Partial<RackwalkSettings> = {},
  prefersReducedMotion = false,
  baseFovDegrees?: () => number,
) {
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
    ...(baseFovDegrees === undefined ? {} : { baseFovDegrees }),
  });
  nav.setGeometry(geometry);
  return { nav, clock, geometry };
}

/**
 * `setup`, with the camera placed level at the Hall_Entrance's place and heading, for the tests of
 * the pitch: the Hall_Entrance itself looks down by ENTRANCE_PITCH (hall-polish design choice 51).
 */
function levelSetup(...args: Parameters<typeof setup>) {
  const context = setup(...args);
  const level: Pose = { ...context.geometry.entrance, pitch: 0 };
  context.nav.placeAt(level);
  expect(context.nav.pose).toEqual(level);
  return { ...context, level };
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
    // The camera keeps the Camera_Body of 0.3 m from the wall (hall-polish task 54.1).
    expect(nav.pose.position.z).toBe(geometry.bounds.maxZ - CAMERA_BODY);
    expect(nav.pose.position.x).toBe(start.x);
    const atWall = nav.pose;
    clock.advance(2_000);
    nav.release("forward");
    expect(nav.pose).toBe(atWall);

    // Back to the near wall.
    nav.press("backward");
    clock.advance(30_000);
    nav.release("backward");
    expect(nav.pose.position.z).toBe(geometry.bounds.minZ + CAMERA_BODY);

    // In the aisle in front of the Row, walking forward stops at the Row's footprint.
    const row = geometry.obstacles[0];
    if (row === undefined) throw new Error("the hall has a Row");
    const midX = (row.minX + row.maxX) / 2;
    nav.moveToPoint(vec2(midX, row.minZ / 2));
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    nav.press("forward");
    clock.advance(5_000);
    nav.release("forward");
    expect(nav.pose.position.z).toBe(row.minZ - CAMERA_BODY);
    expect(nav.pose.position.x).toBe(midX);

    expect(frames.length).toBeGreaterThan(100);
    for (const pose of frames) {
      expect(isWalkable(geometry, toFloor(pose.position), CAMERA_BODY)).toBe(true);
    }
  });

  it("moves to an Overview_Map point within 1 second, keeping the heading", () => {
    const { nav, clock, geometry } = setup();
    const point = clampToWalkable(
      geometry,
      vec2(geometry.bounds.maxX, geometry.bounds.maxZ),
      CAMERA_BODY,
    );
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
      // The move keeps the pitch too: the Hall_Entrance's ENTRANCE_PITCH (design choice 51).
      pitch: geometry.entrance.pitch,
    });
  });

  it("jumps to an Overview_Map point under reduced motion from the settings or the system", () => {
    for (const instant of [setup({ reducedMotion: true }), setup({}, true)]) {
      const { nav, geometry } = instant;
      const point = clampToWalkable(
        geometry,
        vec2(geometry.bounds.minX, geometry.bounds.maxZ),
        CAMERA_BODY,
      );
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
    animated.clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(animated.nav.pose).toEqual(expected);

    const instant = setup({ reducedMotion: true });
    instant.nav.goTo(host);
    expect(instant.nav.pose).toEqual(expected);
  });
});

// hall-polish task 19.3: animated moves follow the Floor_Guide path, ease in and out, and last
// 0.4 seconds plus 1 second for each 15 metres, at most 1 second (Requirement 10, criterion 5).
describe("NavigationController eased moves along the walkable path", () => {
  it("lasts 0.4 seconds plus 1 second for each 15 metres, at most 1 second", () => {
    expect(moveDurationMs(0)).toBe(MIN_MOVE_DURATION_MS);
    expect(moveDurationMs(3)).toBeCloseTo(600, 9);
    expect(moveDurationMs(9)).toBe(MAX_MOVE_DURATION_MS);
    expect(moveDurationMs(100)).toBe(MAX_MOVE_DURATION_MS);
    expect(moveDurationMs(-1)).toBe(MIN_MOVE_DURATION_MS);
  });

  it("walks around a Row along the floorGuide path, eased, every frame walkable", () => {
    const { nav, clock, geometry } = setup();
    const row = geometry.obstacles[0];
    if (row === undefined) throw new Error("the hall has a Row");
    const midX = (row.minX + row.maxX) / 2;
    const front = clampToWalkable(geometry, vec2(midX, row.minZ - 0.5));
    const rear = clampToWalkable(geometry, vec2(midX, row.maxZ + 0.5));
    nav.moveToPoint(front);
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(toFloor(nav.pose.position)).toEqual(front);

    const target: Pose = { position: vec3(rear.x, EYE_HEIGHT, rear.z), heading: 0, pitch: 0 };
    const path = floorGuide(geometry, front, target);
    expect(path.length).toBeGreaterThan(2);
    const duration = moveDurationMs(pathLength(path));
    const frames: { at: number; pose: Pose }[] = [];
    nav.onPoseChange((pose) => frames.push({ at: clock.now(), pose }));
    const start = clock.now();
    nav.moveToPoint(rear);
    clock.advance(MAX_MOVE_DURATION_MS + 16);

    expect(nav.moving).toBe(false);
    const last = frames[frames.length - 1];
    expect(last?.pose.position).toEqual(vec3(rear.x, EYE_HEIGHT, rear.z));
    expect(last?.at).toBeGreaterThanOrEqual(start + duration);
    expect(last?.at).toBeLessThan(start + duration + 16);
    for (const { pose } of frames) expect(isWalkable(geometry, toFloor(pose.position))).toBe(true);

    // Eased: the first and the last frame cover less ground than a frame in the middle.
    const steps = frames
      .slice(1)
      .map((f, i) =>
        distance2(toFloor(f.pose.position), toFloor((frames[i] as typeof f).pose.position)),
      );
    const middle = steps[Math.floor(steps.length / 2)] as number;
    expect(steps[0]).toBeLessThan(middle);
    expect(steps[steps.length - 1]).toBeLessThan(middle);
  });

  it("goes around a Row at once under reduced motion", () => {
    const { nav, geometry } = setup({ reducedMotion: true });
    const row = geometry.obstacles[0];
    if (row === undefined) throw new Error("the hall has a Row");
    const rear = clampToWalkable(geometry, vec2((row.minX + row.maxX) / 2, row.maxZ + 0.5));
    nav.moveToPoint(rear);
    expect(nav.moving).toBe(false);
    expect(nav.pose.position).toEqual(vec3(rear.x, EYE_HEIGHT, rear.z));
  });
});

// Bugfix `low-equipment-not-visible`, task 4.4: the pitch by pointer and by held look keys,
// `levelView`, and the moves that keep or reset the pitch (Requirements 2.3, 3.13, 3.15, 3.16,
// 3.17).
describe("NavigationController pitch", () => {
  /** The controller with its view tilted by a Pointer_Look_Mode movement of `dy` pixels. */
  function tilted(dy: number, settings: Partial<RackwalkSettings> = {}) {
    const context = levelSetup(settings);
    context.nav.beginLook();
    context.nav.look(0, dy);
    context.nav.endLook();
    return context;
  }

  it("tilts up when the pointer moves up in Pointer_Look_Mode, and only there", () => {
    const { nav, level } = levelSetup();
    nav.look(0, -100);
    expect(nav.pose).toEqual(level);

    nav.beginLook();
    nav.look(0, -100);
    expect(nav.pose.pitch).toBeCloseTo(100 * LOOK_RADIANS_PER_PIXEL, 12);
    expect(nav.pose.heading).toBe(level.heading);
    expect(nav.pose.position).toEqual(level.position);
    nav.look(0, 200);
    expect(nav.pose.pitch).toBeCloseTo(-100 * LOOK_RADIANS_PER_PIXEL, 12);
  });

  it("holds the pitch within ±60 degrees", () => {
    const { level } = levelSetup();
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

  // hall-polish task 32.2: Requirement 17, criteria 8 and 9.
  it("multiplies the Pointer_Look_Mode turn by the look sensitivity, read at each movement", () => {
    const settings: Partial<RackwalkSettings> = { lookSensitivity: 2 };
    const { nav, level: start } = levelSetup(settings);
    nav.beginLook();
    nav.look(10, -10);
    expect(wrapAngle(nav.pose.heading - start.heading + 20 * LOOK_RADIANS_PER_PIXEL)).toBeCloseTo(
      0,
      10,
    );
    expect(nav.pose.pitch).toBeCloseTo(20 * LOOK_RADIANS_PER_PIXEL, 12);
    settings.lookSensitivity = 0.25;
    nav.look(0, 40);
    expect(nav.pose.pitch).toBeCloseTo(10 * LOOK_RADIANS_PER_PIXEL, 12);
    expect(lookRadiansPerPixel(4)).toBeCloseTo(4 * LOOK_RADIANS_PER_PIXEL, 15);
    for (const bad of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(lookRadiansPerPixel(bad)).toBe(LOOK_RADIANS_PER_PIXEL);
    }
  });

  it("tilts down for an upward pointer move while the inverted look is on", () => {
    expect(tilted(-100, { invertedLook: true }).nav.pose.pitch).toBeCloseTo(
      -100 * LOOK_RADIANS_PER_PIXEL,
      12,
    );
    expect(tilted(100, { invertedLook: true }).nav.pose.pitch).toBeCloseTo(
      100 * LOOK_RADIANS_PER_PIXEL,
      12,
    );
    // The horizontal turn is not inverted.
    const { nav, geometry } = setup({ invertedLook: true });
    nav.beginLook();
    nav.look(10, 0);
    expect(
      wrapAngle(nav.pose.heading - geometry.entrance.heading + 10 * LOOK_RADIANS_PER_PIXEL),
    ).toBeCloseTo(0, 10);
    expect(nav.pose.pitch).toBe(geometry.entrance.pitch);
  });

  // hall-polish task 32.2: Requirement 17, criterion 10.
  it("draws with the base field of view of the settings, read live and narrowed by the zoom", () => {
    let base = 70;
    const { nav } = setup({}, true, () => base);
    expect(nav.fovY).toBeCloseTo(zoomedFovY(70, 1), 12);
    base = 45;
    expect(nav.fovY).toBeCloseTo(zoomedFovY(45, 1), 12);
    nav.pressZoom();
    expect(nav.fovY).toBeCloseTo(zoomedFovY(45, ZOOM_MIN_FACTOR), 12);
    base = 75;
    expect(nav.fovY).toBeCloseTo(((75 * Math.PI) / 180) * ZOOM_MIN_FACTOR, 12);
    nav.releaseZoom();
    expect(nav.fovY).toBeCloseTo(zoomedFovY(75, 1), 12);
  });

  it("tilts at 45 degrees per second while a look key is held, and stops at the limit", () => {
    const { nav, clock } = levelSetup();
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
    const { nav, clock } = levelSetup();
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
    nav.moveToPoint(
      clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ), CAMERA_BODY),
    );
    expect(nav.moving).toBe(true);
    nav.pressLook("up");
    expect(nav.moving).toBe(false);
  });

  it("levels the view with an animated move that keeps the position and heading", () => {
    const { nav, clock } = tilted(-200);
    const before = nav.pose;
    nav.levelView();
    expect(nav.moving).toBe(true);
    clock.advance(MIN_MOVE_DURATION_MS / 2);
    expect(nav.pose.pitch).toBeGreaterThan(0);
    expect(nav.pose.pitch).toBeLessThan(before.pitch);
    clock.advance(MAX_MOVE_DURATION_MS);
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
    const move = planMove(null, from, to, 0);
    expect(move.duration).toBeCloseTo(moveDurationMs(4), 12);
    for (const now of [0, 150, 300, 450]) {
      const { pose } = movePose(move, now);
      const e = pose.position.x / 4;
      expect(pose.pitch).toBeCloseTo(from.pitch + (to.pitch - from.pitch) * e, 12);
    }
    expect(movePose(move, move.duration).pose).toBe(to);
  });

  it("keeps the pitch while walking, on the Overview_Map move, and in the clamp", () => {
    const { nav, clock, geometry } = tilted(-150);
    const pitch = nav.pose.pitch;
    nav.press("forward");
    clock.advance(1_000);
    nav.release("forward");
    expect(nav.pose.position.z).toBeGreaterThan(geometry.entrance.position.z);
    expect(nav.pose.pitch).toBe(pitch);

    nav.moveToPoint(
      clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ), CAMERA_BODY),
    );
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(nav.pose.pitch).toBe(pitch);

    const outside: Pose = { position: vec3(-100, EYE_HEIGHT, -100), heading: 1, pitch };
    const clamped = clampPose(geometry, outside);
    expect(isWalkable(geometry, toFloor(clamped.position))).toBe(true);
    expect(clamped.heading).toBe(1);
    expect(clamped.pitch).toBe(pitch);
  });

  it("opens a Data_Hall at its Hall_Entrance, looking down by ENTRANCE_PITCH", () => {
    const { nav, geometry } = tilted(-150);
    expect(nav.pose.pitch).not.toBe(ENTRANCE_PITCH);
    expect(nav.openDataHall(geometry.dataHallId)).toBe(true);
    expect(nav.pose).toEqual(geometry.entrance);
    expect(nav.pose.pitch).toBe(ENTRANCE_PITCH);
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
    const { nav, clock, geometry, level: start } = levelSetup();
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
    nav.moveToPoint(
      clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ), CAMERA_BODY),
    );
    clock.advance(MIN_MOVE_DURATION_MS / 2);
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
    nav.moveToPoint(
      clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ), CAMERA_BODY),
    );
    clock.advance(MIN_MOVE_DURATION_MS / 2);
    const mid = nav.pose;
    nav.turnBy(-0.5);
    expect(nav.moving).toBe(false);
    clock.advance(MAX_MOVE_DURATION_MS);
    expect(nav.pose.position).toEqual(mid.position);
    expect(nav.pose.heading).toBeCloseTo(wrapAngle(mid.heading - 0.5), 12);
  });

  it("still turns and tilts with look only inside Pointer_Look_Mode", () => {
    const { nav, level } = levelSetup();
    nav.look(40, -40);
    expect(nav.pose).toEqual(level);
    nav.beginLook();
    nav.look(40, -40);
    expectHeading(nav.pose.heading, level.heading - 40 * LOOK_RADIANS_PER_PIXEL);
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

// hall-polish task 19.7: the Viewpoint_History and Back (Requirement 15, criteria 11 and 12).
describe("NavigationController Viewpoint_History", () => {
  it("records the pose from before a recorded move, and Back returns to it and removes it", () => {
    const { nav, geometry } = setup({ reducedMotion: true });
    const sizes: number[] = [];
    nav.onHistoryChange((size) => sizes.push(size));
    const start = nav.pose;
    expect(nav.recordedMove("go-to", () => nav.goTo(host))).toBe(true);
    const facing = facePanel(geometry, host, "front");
    expect(nav.pose).toEqual(facing);
    expect(nav.historyEntries()).toEqual([
      { dataHall: geometry.dataHallId, pose: start, move: "go-to" },
    ]);
    expect(nav.back()).toBe(true);
    expect(nav.pose).toEqual(start);
    expect(nav.historySize).toBe(0);
    expect(nav.back()).toBe(false);
    expect(sizes).toEqual([1, 0]);
  });

  it("records nothing for a move that does not happen, and once for nested recorded moves", () => {
    const { nav } = setup({ reducedMotion: true });
    expect(nav.recordedMove("go-to", () => nav.goTo("c1:missing" as EntityKey))).toBe(false);
    expect(nav.historySize).toBe(0);
    nav.recordedMove("go-to", () => nav.recordedMove("rear-panel", () => nav.faceRearPanel(host)));
    expect(nav.historyEntries().map((entry) => entry.move)).toEqual(["go-to"]);
    // A Tab focus move (plain `goTo`) is no move of criterion 11.
    nav.goTo(host);
    expect(nav.historySize).toBe(1);
  });

  it("animates Back like every camera move", () => {
    const { nav, clock, geometry } = setup();
    const start = nav.pose;
    nav.recordedMove("overview-map", () =>
      nav.moveToPoint(
        clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ), CAMERA_BODY),
      ),
    );
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(nav.back()).toBe(true);
    expect(nav.moving).toBe(true);
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(nav.moving).toBe(false);
    expect(nav.pose).toEqual(clampPose(geometry, start));
  });
});

// hall-polish task 19.13: the movement additions of Requirement 15 on the fake clock: the zoom in
// steps under reduced motion (criteria 6, 7, 14), the run speed cap (criterion 9), the walk to a
// clicked floor point and Back (criteria 10, 12, 13), and the Overhead_View (criteria 1 to 4).
describe("NavigationController movement additions", () => {
  const baseFov = zoomedFovY(HALL_FOV_Y_DEGREES, 1);
  const narrowFov = zoomedFovY(HALL_FOV_Y_DEGREES, ZOOM_MIN_FACTOR);

  /** The animations that start, as [animation, running] pairs. */
  function motions(nav: NavigationController): [NavigationAnimation, boolean][] {
    const seen: [NavigationAnimation, boolean][] = [];
    nav.onMotionChange((animation, running) => seen.push([animation, running]));
    return seen;
  }

  it("zooms at once and in steps under reduced motion", () => {
    const { nav } = setup({ reducedMotion: true });
    const fovs: number[] = [];
    nav.onFovChange((fov) => fovs.push(fov));
    const seen = motions(nav);

    nav.pressZoom();
    expect(nav.fovY).toBeCloseTo(narrowFov, 12);
    expect(fovs).toHaveLength(1);
    nav.releaseZoom();
    expect(nav.fovY).toBeCloseTo(baseFov, 12);
    expect(fovs).toHaveLength(2);

    // 100 pixels of scroll up are one 10 percent step; less than that is kept for the next scroll.
    nav.zoomByPixels(-60);
    expect(fovs).toHaveLength(2);
    nav.zoomByPixels(-40);
    expect(nav.zoomFactor).toBeCloseTo(0.9, 12);
    nav.zoomByPixels(-200);
    expect(nav.zoomFactor).toBeCloseTo(0.729, 12);
    nav.zoomByPixels(100);
    expect(nav.zoomFactor).toBeCloseTo(0.81, 12);
    // One field-of-view change per step, each applied at once, and no zoom animation.
    expect(fovs).toHaveLength(5);
    expect(seen.some(([animation]) => animation === "zoom")).toBe(false);
  });

  it("eases the zoom over ZOOM_DURATION_MS when motion is allowed", () => {
    const { nav, clock } = setup();
    const seen = motions(nav);
    nav.pressZoom();
    expect(nav.fovY).toBeCloseTo(baseFov, 12);
    clock.advance(16);
    expect(nav.fovY).toBeLessThan(baseFov);
    expect(nav.fovY).toBeGreaterThan(narrowFov);
    clock.advance(ZOOM_DURATION_MS);
    expect(nav.fovY).toBeCloseTo(narrowFov, 12);
    expect(seen.filter(([animation]) => animation === "zoom")).toEqual([
      ["zoom", true],
      ["zoom", false],
    ]);
  });

  it("runs at 3 times the walking speed while Shift is held, at most 8 m/s", () => {
    expect(walkSpeed(1.5, false)).toBe(1.5);
    expect(walkSpeed(1.5, true)).toBeCloseTo(4.5, 12);
    expect(walkSpeed(4, true)).toBe(MAX_RUN_SPEED);
    for (const [walkingSpeed, speed] of [
      [1, 3],
      [4, 8],
    ] as const) {
      const { nav, clock, geometry } = setup({ walkingSpeed });
      const z0 = nav.pose.position.z;
      expect(geometry.bounds.maxZ - z0).toBeGreaterThan(speed * 0.25);
      nav.setRunning(true);
      nav.press("forward");
      clock.advance(250);
      nav.release("forward");
      expect(nav.pose.position.z - z0).toBeCloseTo(speed * 0.25, 6);
    }
  });

  it("walks to a clicked floor point along the walkable path, and Back returns", () => {
    const { nav, clock, geometry } = setup();
    const start = nav.pose;
    const point = clampToWalkable(
      geometry,
      vec2(geometry.bounds.maxX, geometry.bounds.maxZ),
      CAMERA_BODY,
    );
    const frames: Pose[] = [];
    nav.onPoseChange((pose) => frames.push(pose));
    // The walk ends at the landing pose of the point, level, with the heading kept (hall-polish
    // Requirement 45, criteria 5 and 6).
    const landing = landingPoint(geometry, point);

    expect(nav.walkToFloorPoint(point)).toBe(true);
    expect(nav.moving).toBe(true);
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(nav.moving).toBe(false);
    expect(nav.pose).toEqual({
      position: vec3(landing.x, EYE_HEIGHT, landing.z),
      heading: start.heading,
      pitch: 0,
    });
    expect(frames.length).toBeGreaterThan(10);
    for (const pose of frames) {
      expect(isWalkable(geometry, toFloor(pose.position), CAMERA_BODY)).toBe(true);
    }
    expect(nav.historyEntries()).toEqual([
      { dataHall: geometry.dataHallId, pose: start, move: "floor-click" },
    ]);

    expect(nav.back()).toBe(true);
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(nav.pose).toEqual(start);
    expect(nav.historySize).toBe(0);
  });

  it("walks to a clicked floor point at once under reduced motion", () => {
    const { nav, geometry } = setup({ reducedMotion: true });
    const point = clampToWalkable(
      geometry,
      vec2(geometry.bounds.maxX, geometry.bounds.maxZ),
      CAMERA_BODY,
    );
    nav.walkToFloorPoint(point);
    expect(nav.moving).toBe(false);
    const landing = landingPoint(geometry, point);
    expect(nav.pose.position).toEqual(vec3(landing.x, EYE_HEIGHT, landing.z));
  });

  it("raises the camera into the Overhead_View, sets its height from 6 to 30 m, and pans within the walls", () => {
    const { nav, clock, geometry } = setup({ reducedMotion: true, walkingSpeed: 1 });
    const states: boolean[] = [];
    nav.onOverheadChange((active) => states.push(active));
    const start = nav.pose;

    expect(nav.toggleOverheadView()).toBe(true);
    expect(nav.moving).toBe(false);
    expect(nav.overheadView).toBe(true);
    expect(nav.pose.position.y).toBe(OVERHEAD_HEIGHT);
    expect(nav.pose.pitch).toBe(OVERHEAD_PITCH);
    expect(nav.pose.heading).toBe(start.heading);
    expect(states).toEqual([true]);

    // The look keys set the height, held from 6 to 30 metres; the pitch stays.
    nav.pressLook("up");
    clock.advance(10_000);
    nav.releaseLook("up");
    expect(nav.pose.position.y).toBe(OVERHEAD_MAX_HEIGHT);
    nav.pressLook("down");
    clock.advance(10_000);
    nav.releaseLook("down");
    expect(nav.pose.position.y).toBe(OVERHEAD_MIN_HEIGHT);
    expect(nav.pose.pitch).toBe(OVERHEAD_PITCH);

    // The movement keys pan parallel to the floor at 4 times the walking speed.
    const before = nav.pose.position;
    nav.press("forward");
    clock.advance(250);
    nav.release("forward");
    expect(nav.pose.position.z - before.z).toBeCloseTo(4 * 0.25, 6);
    expect(nav.pose.position.x).toBe(before.x);
    expect(nav.pose.position.y).toBe(OVERHEAD_MIN_HEIGHT);

    // The pan stops at the walls, not at the Racks.
    nav.press("forward");
    nav.press("right");
    clock.advance(60_000);
    nav.release("forward");
    nav.release("right");
    const { x, z } = nav.pose.position;
    expect(z).toBe(geometry.bounds.maxZ);
    expect(x === geometry.bounds.minX || x === geometry.bounds.maxX).toBe(true);

    // The turn keys turn; the height and the pitch stay.
    const heading = nav.pose.heading;
    nav.pressTurn("left");
    clock.advance(250);
    nav.releaseTurn("left");
    expect(wrapAngle(nav.pose.heading - heading)).toBeCloseTo(TURN_KEY_RADIANS_PER_SECOND / 4, 6);
    expect(nav.pose.position.y).toBe(OVERHEAD_MIN_HEIGHT);
    expect(nav.pose.pitch).toBe(OVERHEAD_PITCH);
  });

  it("leaves the Overhead_View at eye height, level, at the walkable point nearest the view centre", () => {
    const { nav, geometry } = setup({ reducedMotion: true });
    const states: boolean[] = [];
    nav.onOverheadChange((active) => states.push(active));
    nav.toggleOverheadView();
    // Centre the view on the Row, whose footprint is not walkable.
    const row = geometry.obstacles[0];
    if (row === undefined) throw new Error("the hall has a Row");
    nav.moveToPoint(vec2((row.minX + row.maxX) / 2, (row.minZ + row.maxZ) / 2));
    const above = nav.pose;
    expect(above.position.y).toBe(OVERHEAD_HEIGHT);

    expect(nav.toggleOverheadView()).toBe(true);
    // The nearest point that keeps the Camera_Body (hall-polish task 54.1).
    const floor = clampToWalkable(geometry, overheadViewCentre(above), CAMERA_BODY);
    expect(nav.pose).toEqual({
      position: vec3(floor.x, EYE_HEIGHT, floor.z),
      heading: above.heading,
      pitch: 0,
    });
    expect(isWalkable(geometry, floor, CAMERA_BODY)).toBe(true);
    expect(nav.overheadView).toBe(false);

    // Both moves are in the Viewpoint_History; Back returns to the view from above.
    expect(nav.historyEntries().map((entry) => entry.move)).toEqual([
      "overhead-view",
      "overhead-view",
    ]);
    nav.back();
    expect(nav.pose).toEqual(above);
    expect(states).toEqual([true, false, true]);
  });

  it("animates the rise into the Overhead_View when motion is allowed", () => {
    const { nav, clock } = setup();
    nav.toggleOverheadView();
    expect(nav.moving).toBe(true);
    expect(nav.overheadView).toBe(true);
    clock.advance(MAX_MOVE_DURATION_MS + 16);
    expect(nav.moving).toBe(false);
    expect(nav.pose.position.y).toBe(OVERHEAD_HEIGHT);
  });
});

// hall-polish task 21.3: the Arrival_Transition (Requirement 10, criteria 6 to 8; decisions item 8).
describe("NavigationController Arrival_Transition", () => {
  function arriving(settings: Partial<RackwalkSettings> = {}, prefersReducedMotion = false) {
    const context = setup(settings, prefersReducedMotion);
    const motion: [NavigationAnimation, boolean][] = [];
    const arrived: DataHallId[] = [];
    context.nav.onMotionChange((animation, on) => motion.push([animation, on]));
    context.nav.onArrived((id) => arrived.push(id));
    return { ...context, motion, arrived };
  }

  it("moves from behind the door, unclamped, to the Hall_Entrance within 1.5 seconds", () => {
    const { nav, clock, geometry, motion, arrived } = arriving();
    expect(ARRIVAL_DURATION_MS).toBeLessThanOrEqual(1500);
    expect(nav.openDataHall(geometry.dataHallId, { transition: true })).toBe(true);
    expect(nav.arriving).toBe(true);
    expect(nav.pose).toEqual(arrivalStartPose(geometry));
    // Behind the near wall, outside the Walkable_Area.
    expect(nav.pose.position.z).toBeLessThan(geometry.bounds.minZ);
    expect(motion).toEqual([["arrival", true]]);
    const zs: number[] = [];
    let door = 0;
    nav.onPoseChange((pose) => {
      zs.push(pose.position.z);
      door = Math.max(door, nav.doorOpen);
    });
    clock.advance(ARRIVAL_DURATION_MS - 100);
    expect(nav.arriving).toBe(true);
    expect(arrived).toEqual([]);
    clock.advance(100 + 16);
    expect(nav.arriving).toBe(false);
    expect(nav.pose).toEqual(geometry.entrance);
    expect(nav.doorOpen).toBe(0);
    expect(door).toBe(1);
    expect(zs.every((z, i) => i === 0 || z >= (zs[i - 1] as number))).toBe(true);
    expect(motion.at(-1)).toEqual(["arrival", false]);
    expect(arrived).toEqual([geometry.dataHallId]);
    // Opening a Data_Hall is not a move of the Viewpoint_History.
    expect(nav.historySize).toBe(0);
  });

  it("ends at the Hall_Entrance on a movement, turn, or look key or Pointer_Look_Mode", () => {
    const inputs: ((nav: NavigationController) => void)[] = [
      (nav) => nav.press("forward"),
      (nav) => nav.pressTurn("left"),
      (nav) => nav.pressLook("up"),
      (nav) => nav.beginLook(),
    ];
    for (const input of inputs) {
      const { nav, clock, geometry, arrived } = arriving();
      nav.openDataHall(geometry.dataHallId, { transition: true });
      clock.advance(400);
      input(nav);
      expect(nav.arriving).toBe(false);
      expect(nav.pose).toEqual(geometry.entrance);
      expect(nav.doorOpen).toBe(0);
      expect(arrived).toEqual([geometry.dataHallId]);
    }
  });

  it("applies the key that ended it, walking on from the Hall_Entrance", () => {
    const { nav, clock, geometry } = arriving();
    nav.arrive();
    clock.advance(300);
    nav.press("forward");
    clock.advance(200);
    nav.release("forward");
    expect(nav.pose.position.z).toBeGreaterThan(geometry.entrance.position.z);
    expect(nav.pose.position.x).toBeCloseTo(geometry.entrance.position.x, 9);
  });

  it("places the camera at once under reduced motion or with transition: false", () => {
    for (const context of [
      { ...arriving({ reducedMotion: true }), options: {} },
      { ...arriving({}, true), options: {} },
      { ...arriving(), options: { transition: false } },
    ]) {
      const { nav, geometry, motion, arrived, options } = context;
      nav.turnBy(1);
      expect(nav.arrive(options)).toBe(true);
      expect(nav.arriving).toBe(false);
      expect(nav.pose).toEqual(geometry.entrance);
      expect(motion.some(([animation]) => animation === "arrival")).toBe(false);
      expect(arrived).toEqual([geometry.dataHallId]);
      expect(nav.historySize).toBe(0);
    }
  });
});

// hall-polish task 22.7: the Guided_Walk (Requirement 20, criteria 5 to 8).
describe("NavigationController Guided_Walk", () => {
  function fakeTimers(): NavigationTimers & { advance(ms: number): void; pending(): number } {
    let time = 0;
    let next = 1;
    const queue = new Map<number, { at: number; callback: () => void }>();
    return {
      setTimeout: (callback, ms) => {
        const id = next++;
        queue.set(id, { at: time + ms, callback });
        return id;
      },
      clearTimeout: (handle) => {
        queue.delete(handle as number);
      },
      advance(ms) {
        const end = time + ms;
        for (;;) {
          const due = [...queue.entries()]
            .filter(([, t]) => t.at <= end)
            .sort((a, b) => a[1].at - b[1].at)[0];
          if (due === undefined) break;
          queue.delete(due[0]);
          time = due[1].at;
          due[1].callback();
        }
        time = end;
      },
      pending: () => queue.size,
    };
  }

  function guided(settings: Partial<RackwalkSettings> = {}) {
    const rows = ["r1", "r2"].map((id) => ({
      id,
      racks: [1, 2, 3].map((k) => ({
        id: `${id}-rack-${k}`,
        position: k,
        slotCount: 20,
        placements: [[`${id}-e-${k}` as EntityKey, 1, 1] as const],
      })),
    }));
    const { state, geometry } = fixedHall(rows);
    const store: NavigationStore = {
      currentDataHall: { peek: () => state.dataHallId },
      displayed: { peek: () => state },
      declarations: { peek: () => [] },
      openDataHall: (id: DataHallId) => id === state.dataHallId,
      nextIssue: () => undefined,
    };
    const all = { ...defaultSettings(), ...settings };
    const clock = fakeClock();
    const timers = fakeTimers();
    const nav = new NavigationController({ store, settings: { get: () => all }, clock, timers });
    nav.setGeometry(geometry);
    const captions: (string | null)[] = [];
    nav.onGuidedCaption((caption) => captions.push(caption));
    const motion: [NavigationAnimation, boolean][] = [];
    nav.onMotionChange((animation, on) => motion.push([animation, on]));
    const walk = benchmarkWalk(geometry, state, { speed: all.walkingSpeed });
    return { nav, clock, timers, captions, motion, walk, legs: walkLegs(walk, geometry) };
  }

  it("walks the Benchmark_Walk loop at the walking speed with a caption per leg, again and again", () => {
    const { nav, clock, captions, motion, walk, legs } = guided();
    expect(legs.length).toBeGreaterThan(3);
    // One zone block: every caption carries its block prefix (hall-polish task 45.2).
    for (const l of legs) expect(l.caption.startsWith("Zone az-1. ")).toBe(true);
    expect(nav.startGuidedWalk()).toBe(true);
    expect(nav.guidedWalking).toBe(true);
    expect(motion).toContainEqual(["guided-walk", true]);
    expect(captions).toEqual([legs[0]?.caption]);
    expect(nav.pose).toEqual(walkPoseAt(walk, 0));

    clock.advance(Math.ceil(walk.lapDuration / 16) * 16 + 16);
    // Every leg's caption once, in order, then the first again as the next lap starts.
    expect(captions).toEqual([...legs.map((l) => l.caption), legs[0]?.caption]);
    expect(nav.guidedWalking).toBe(true);

    const leg = legs[1];
    if (leg === undefined) throw new Error("missing leg");
    const before = captions.length;
    clock.advance(Math.floor(leg.start / 16) * 16 + 16);
    expect(captions.length).toBeGreaterThan(before);
    expect(captions.at(-1)).toBe(leg.caption);
  });

  it("stops where the camera is, hides the caption, and ends the animation", () => {
    const { nav, clock, captions, motion } = guided();
    nav.startGuidedWalk();
    clock.advance(1000);
    const pose = nav.pose;
    expect(nav.stopGuidedWalk()).toBe(true);
    expect(nav.stopGuidedWalk()).toBe(false);
    expect(captions.at(-1)).toBeNull();
    expect(motion.at(-1)).toEqual(["guided-walk", false]);
    clock.advance(1000);
    expect(nav.pose).toBe(pose);
    // Any other camera input stops it too.
    nav.startGuidedWalk();
    clock.advance(500);
    nav.press("forward");
    expect(nav.guidedWalking).toBe(false);
    expect(captions.at(-1)).toBeNull();
  });

  it("moves at once to the start of each leg every 6 seconds under reduced motion", () => {
    const { nav, clock, timers, captions, motion, legs } = guided({ reducedMotion: true });
    nav.startGuidedWalk();
    expect(motion.some(([animation]) => animation === "guided-walk")).toBe(false);
    expect(nav.pose).toEqual(legs[0]?.pose);
    clock.advance(5000);
    timers.advance(GUIDED_WALK_STEP_MS - 1);
    expect(nav.pose).toEqual(legs[0]?.pose);
    timers.advance(1);
    expect(nav.pose).toEqual(legs[1]?.pose);
    expect(captions).toEqual([legs[0]?.caption, legs[1]?.caption]);
    timers.advance(GUIDED_WALK_STEP_MS * (legs.length - 1));
    expect(nav.pose).toEqual(legs[0]?.pose);
    nav.stopGuidedWalk();
    expect(timers.pending()).toBe(0);
    expect(captions.at(-1)).toBeNull();
  });
});
