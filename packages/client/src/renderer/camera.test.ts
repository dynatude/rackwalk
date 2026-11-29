import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { clampPitch, PITCH_LIMIT } from "../geometry/place-hall.js";
import { headingDirection, rect, viewBasis } from "../geometry/vec.js";
import {
  CAMERA_NEAR,
  cameraFar,
  DEFAULT_CAMERA_FAR,
  HALL_FOV_Y,
  HALL_TOP_HEIGHT,
  hallCamera,
  threeCameraParams,
} from "./camera.js";

function toThree(heading: number): PerspectiveCamera {
  const camera = hallCamera({ position: { x: 1, y: 1.6, z: 2 }, heading, pitch: 0 }, 16 / 9, null);
  const p = threeCameraParams(camera);
  const three = new PerspectiveCamera(p.fov, p.aspect, p.near, p.far);
  three.position.set(p.position.x, p.position.y, p.position.z);
  three.rotation.set(0, p.yaw, 0);
  three.updateMatrixWorld();
  return three;
}

describe("hallCamera", () => {
  it("has a 60-degree vertical field of view in radians and three.js degrees", () => {
    const camera = hallCamera({ position: { x: 0, y: 1.6, z: 0 }, heading: 0, pitch: 0 }, 2, null);
    expect(camera.fovY).toBeCloseTo(Math.PI / 3, 12);
    expect(threeCameraParams(camera).fov).toBeCloseTo(60, 12);
    expect(camera.near).toBe(CAMERA_NEAR);
    expect(camera.aspect).toBe(2);
  });

  it("falls back to an aspect of 1 for an empty view", () => {
    const pose = { position: { x: 0, y: 1.6, z: 0 }, heading: 0, pitch: 0 };
    expect(hallCamera(pose, 0, null).aspect).toBe(1);
    expect(hallCamera(pose, Number.NaN, null).aspect).toBe(1);
  });

  it("puts the far plane beyond the hall's diagonal so no Link is cut off", () => {
    const bounds = rect(0, 0, 40, 30);
    const far = cameraFar(bounds);
    expect(far).toBeGreaterThan(Math.hypot(40, 30, HALL_TOP_HEIGHT));
    expect(
      hallCamera({ position: { x: 0, y: 1.6, z: 0 }, heading: 0, pitch: 0 }, 1, bounds).far,
    ).toBe(far);
    expect(cameraFar(null)).toBe(DEFAULT_CAMERA_FAR);
    expect(HALL_FOV_Y).toBeCloseTo((60 * Math.PI) / 180, 12);
  });
});

describe("threeCameraParams", () => {
  it.each([0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.7, -2.3])(
    "makes a three.js camera look along the heading %s",
    (heading) => {
      const looking = toThree(heading).getWorldDirection(new Vector3());
      const expected = headingDirection(heading);
      expect(looking.x).toBeCloseTo(expected.x, 12);
      expect(looking.y).toBeCloseTo(0, 12);
      expect(looking.z).toBeCloseTo(expected.z, 12);
    },
  );

  it("keeps the draw set's right-hand side (forward × up) on the screen's right", () => {
    const heading = 0.4;
    const three = toThree(heading);
    const forward = headingDirection(heading);
    const right = new Vector3(forward.x, 0, forward.z).cross(new Vector3(0, 1, 0));
    const point = three.position
      .clone()
      .add(new Vector3(forward.x, 0, forward.z))
      .add(right);
    expect(point.project(three).x).toBeGreaterThan(0);
  });
});

describe("threeCameraParams with a pitch (bugfix low-equipment-not-visible)", () => {
  /** A three.js camera set up as the Hall_Renderer sets up its own (`hall-renderer.ts`). */
  function toThreePitched(heading: number, pitch: number): PerspectiveCamera {
    const camera = hallCamera({ position: { x: 1, y: 1.6, z: 2 }, heading, pitch }, 16 / 9, null);
    const p = threeCameraParams(camera);
    const three = new PerspectiveCamera(p.fov, p.aspect, p.near, p.far);
    three.rotation.order = "YXZ";
    three.position.set(p.position.x, p.position.y, p.position.z);
    three.rotation.set(p.pitch, p.yaw, 0);
    three.updateMatrixWorld();
    return three;
  }

  const headings = [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.7, -2.3];
  const pitches = [0, 0.3, -0.3, PITCH_LIMIT, -PITCH_LIMIT, -0.81];
  const cases = headings.flatMap((h) => pitches.map((p) => [h, p] as const));

  it.each(cases)("looks along viewBasis forward at heading %s and pitch %s", (heading, pitch) => {
    const three = toThreePitched(heading, pitch);
    const looking = three.getWorldDirection(new Vector3());
    const { forward, right, up } = viewBasis(heading, pitch);
    expect(looking.x).toBeCloseTo(forward.x, 12);
    expect(looking.y).toBeCloseTo(forward.y, 12);
    expect(looking.z).toBeCloseTo(forward.z, 12);
    // The camera's own +x and +y axes are the view's right and up.
    const e = three.matrixWorld.elements;
    expect(e[0]).toBeCloseTo(right.x, 12);
    expect(e[1]).toBeCloseTo(right.y, 12);
    expect(e[2]).toBeCloseTo(right.z, 12);
    expect(e[4]).toBeCloseTo(up.x, 12);
    expect(e[5]).toBeCloseTo(up.y, 12);
    expect(e[6]).toBeCloseTo(up.z, 12);
  });

  it("tilts the view up for a positive pitch and down for a negative one", () => {
    expect(toThreePitched(0.4, 0.5).getWorldDirection(new Vector3()).y).toBeGreaterThan(0);
    expect(toThreePitched(0.4, -0.5).getWorldDirection(new Vector3()).y).toBeLessThan(0);
  });

  it("passes the pose's pitch through", () => {
    const camera = hallCamera(
      { position: { x: 0, y: 1.6, z: 0 }, heading: 1, pitch: -0.4 },
      1,
      null,
    );
    expect(threeCameraParams(camera).pitch).toBe(-0.4);
  });
});

describe("viewBasis", () => {
  it.each([0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.7, -2.3])(
    "is exactly the level basis at pitch 0 for heading %s",
    (heading) => {
      const { forward, right, up } = viewBasis(heading, 0);
      const level = headingDirection(heading);
      expect(forward.x).toBe(level.x);
      expect(forward.y).toBe(0);
      expect(forward.z).toBe(level.z);
      expect(right.x).toBe(-level.z);
      expect(right.y).toBe(0);
      expect(right.z).toBe(level.x);
      expect(Math.abs(up.x)).toBe(0);
      expect(up.y).toBe(1);
      expect(Math.abs(up.z)).toBe(0);
    },
  );
});

describe("clampPitch", () => {
  it("holds the pitch within ±60 degrees", () => {
    expect(PITCH_LIMIT).toBeCloseTo(Math.PI / 3, 15);
    expect(clampPitch(2)).toBe(PITCH_LIMIT);
    expect(clampPitch(-2)).toBe(-PITCH_LIMIT);
    expect(clampPitch(0.25)).toBe(0.25);
    expect(clampPitch(0)).toBe(0);
  });
});
