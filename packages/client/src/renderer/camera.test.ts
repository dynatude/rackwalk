import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { headingDirection, rect } from "../geometry/vec.js";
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
  const camera = hallCamera({ position: { x: 1, y: 1.6, z: 2 }, heading }, 16 / 9, null);
  const p = threeCameraParams(camera);
  const three = new PerspectiveCamera(p.fov, p.aspect, p.near, p.far);
  three.position.set(p.position.x, p.position.y, p.position.z);
  three.rotation.set(0, p.yaw, 0);
  three.updateMatrixWorld();
  return three;
}

describe("hallCamera", () => {
  it("has a 60-degree vertical field of view in radians and three.js degrees", () => {
    const camera = hallCamera({ position: { x: 0, y: 1.6, z: 0 }, heading: 0 }, 2, null);
    expect(camera.fovY).toBeCloseTo(Math.PI / 3, 12);
    expect(threeCameraParams(camera).fov).toBeCloseTo(60, 12);
    expect(camera.near).toBe(CAMERA_NEAR);
    expect(camera.aspect).toBe(2);
  });

  it("falls back to an aspect of 1 for an empty view", () => {
    const pose = { position: { x: 0, y: 1.6, z: 0 }, heading: 0 };
    expect(hallCamera(pose, 0, null).aspect).toBe(1);
    expect(hallCamera(pose, Number.NaN, null).aspect).toBe(1);
  });

  it("puts the far plane beyond the hall's diagonal so no Link is cut off", () => {
    const bounds = rect(0, 0, 40, 30);
    const far = cameraFar(bounds);
    expect(far).toBeGreaterThan(Math.hypot(40, 30, HALL_TOP_HEIGHT));
    expect(hallCamera({ position: { x: 0, y: 1.6, z: 0 }, heading: 0 }, 1, bounds).far).toBe(far);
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
