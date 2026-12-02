import { describe, expect, it } from "vitest";
import { type Camera, equipmentBoxInView, polylineInViewOf } from "./draw-set.js";
import { fieldOfView } from "./field-of-view.js";

// The camera and Link segment of the Property 21 counterexample (seed -422245001): the segment
// passes 6.4 mm above the top plane at the far plane, inside the draw set's 1 cm culling margin.
const camera: Camera = {
  fovY: 1.3089969389957472,
  aspect: 0.689,
  near: 0.013,
  far: 0.517,
  pose: { position: { x: 4.2, y: 1.6, z: 3.0036 }, heading: 0, pitch: 0 },
};
const above = [
  { x: 4.185, y: 2.003, z: 4.145 },
  { x: 4.185, y: 2.003, z: 3.42 },
];

describe("fieldOfView", () => {
  it("leaves out a segment within the culling margin but outside the frustum", () => {
    expect(polylineInViewOf(camera)(above)).toBe(true);
    expect(fieldOfView(camera).polyline(above)).toBe(false);
  });

  it("counts a point, a segment, and a box inside the frustum", () => {
    const view = fieldOfView(camera);
    expect(view.polyline([{ x: 4.2, y: 1.6, z: 3.3 }])).toBe(true);
    expect(
      view.polyline([
        { x: 4.2, y: 1.6, z: 2 },
        { x: 4.2, y: 1.6, z: 5 },
      ]),
    ).toBe(true);
    expect(view.box({ min: { x: 4.1, y: 1.5, z: 3.2 }, max: { x: 4.3, y: 1.7, z: 3.4 } })).toBe(
      true,
    );
  });

  it("leaves out a box within the culling margin but outside the frustum", () => {
    const box = { min: { x: 4.1, y: 2.0, z: 3.42 }, max: { x: 4.3, y: 2.01, z: 4.145 } };
    expect(equipmentBoxInView(camera)(box)).toBe(true);
    expect(fieldOfView(camera).box(box)).toBe(false);
  });
});
