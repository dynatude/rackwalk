// Unit tests of the Floor_Guide layer (task 20.3; Requirement 13, criteria 7 and 11).
import type { EntityKey } from "@rackwalk/contract";
import { Scene } from "three";
import { describe, expect, it } from "vitest";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { clampToWalkable, type Pose } from "../geometry/place-hall.js";
import { distance2, toFloor, vec2 } from "../geometry/vec.js";
import { facePanel } from "../navigation/face-panel.js";
import type { Selection } from "../selection/types.js";
import { hallCamera } from "./camera.js";
import {
  FLOOR_GUIDE_MIN_DISTANCE,
  FLOOR_MARK_SPACING,
  FloorGuideLayer,
  floorGuideMarks,
} from "./floor-guide-layer.js";

const host = "c1:host-1" as EntityKey;

function hall() {
  return fixedHall([
    {
      id: "row-1",
      racks: [
        { id: "rack-1", position: 1, slotCount: 10, placements: [[host, 1, 1]] },
        { id: "rack-2", position: 2, slotCount: 10, placements: [] },
        { id: "rack-3", position: 3, slotCount: 10, placements: [] },
      ],
    },
  ]);
}

describe("floorGuideMarks", () => {
  it("places marks at the spacing along the path, headed along it, with one at the end", () => {
    const marks = floorGuideMarks([vec2(0, 0), vec2(0, 3.25)], 1, 0.5);
    expect(marks.map((m) => m.z)).toEqual([0.5, 1.5, 2.5, 3.25]);
    // No end mark within half a spacing of the last mark.
    expect(floorGuideMarks([vec2(0, 0), vec2(0, 2.75)], 1, 0.5).map((m) => m.z)).toEqual([
      0.5, 1.5, 2.5,
    ]);
    expect(marks.every((m) => m.x === 0 && m.heading === 0)).toBe(true);
  });

  it("gives no marks for a path of one point", () => {
    expect(floorGuideMarks([vec2(1, 1)])).toEqual([]);
  });
});

describe("FloorGuideLayer", () => {
  const { state, geometry } = hall();
  const target = facePanel(geometry, host, "front") as Pose;
  const scene = new Scene();
  let selection: Selection = { kind: "item", key: host };
  const layer = new FloorGuideLayer({ scene, source: () => ({ state, geometry, selection }) });
  const frameAt = (pose: Pose) => ({
    camera: hallCamera(pose, 16 / 9, geometry.bounds, Math.PI / 3),
    time: 0,
    delta: 0,
    reducedDetail: false,
  });

  it("draws the guide from a camera more than 3 m from the panel pose", () => {
    const far = clampToWalkable(geometry, vec2(geometry.bounds.maxX, geometry.bounds.maxZ));
    const pose: Pose = { ...target, position: { x: far.x, y: target.position.y, z: far.z } };
    expect(distance2(far, toFloor(target.position))).toBeGreaterThan(FLOOR_GUIDE_MIN_DISTANCE);
    layer.update(frameAt(pose));
    expect(layer.marks.length).toBeGreaterThan(1);
    const last = layer.marks[layer.marks.length - 1];
    expect(last && distance2(last, toFloor(target.position))).toBeLessThan(FLOOR_MARK_SPACING);
    expect(scene.getObjectByName("floor-guide")?.visible).toBe(true);
  });

  it("draws nothing within 3 m of the panel pose or without a Selected_Item", () => {
    layer.update(frameAt(target));
    expect(layer.marks).toEqual([]);
    expect(scene.getObjectByName("floor-guide")?.visible).toBe(false);
    selection = { kind: "none" };
    layer.update(
      frameAt({ ...target, position: { ...target.position, x: target.position.x + 10 } }),
    );
    expect(layer.marks).toEqual([]);
  });
});
