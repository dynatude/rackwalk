// hall-polish task 46.3 (Requirement 15, criterion 10; Requirement 28, criterion 9): the block
// marks are floor marks, not Hall_Items. A click on a floor name or an outline strip picks the
// floor point beneath it, and walking there follows the Floor_Guide around the zoned Rows.
import { describe, expect, it } from "vitest";
import { type FixedRow, fixedHall } from "../../test/support/fixed-hall.js";
import type { FaceTextAlign, TextMeasure } from "../geometry/face-layout.js";
import { EYE_HEIGHT, isWalkable } from "../geometry/place-hall.js";
import { type Ray, toFloor, type Vec3, vec3 } from "../geometry/vec.js";
import { blockMarkLayout } from "../render-model/block-marks.js";
import { blockTints } from "../render-model/block-tint.js";
import { floorGuide } from "./floor-guide.js";
import { planMove } from "./navigation-controller.js";
import { type DrawnItems, type PickScreen, pickPointer } from "./pick.js";

// Every code point is 0.5 em wide, centred on the origin.
const measure: TextMeasure = {
  extent(text: string, em: number, _align: FaceTextAlign) {
    const w = Array.from(text).length * 0.5 * em;
    return { left: -w / 2, right: w / 2 };
  },
  boundWidth: (n, em) => n * 0.5 * em,
};

const rack = (id: string) => ({ id, position: 1, slotCount: 16, placements: [] });

// Two Zone_Blocks and the Regional_Block, so Block_Aisles separate them.
const ROWS: readonly FixedRow[] = [
  { id: "row-1", availabilityZone: "az-a", racks: [rack("A1")] },
  { id: "row-2", availabilityZone: "az-a", racks: [rack("A2")] },
  { id: "row-3", availabilityZone: "az-b", racks: [rack("B1")] },
  { id: "row-4", availabilityZone: null, racks: [rack("R1")] },
];

describe("pickPointer on the block marks (hall-polish task 46.3)", () => {
  const { state, geometry } = fixedHall(ROWS);
  const layout = blockMarkLayout(geometry, blockTints(geometry), measure);
  const none: DrawnItems = { components: new Set(), links: new Map() };
  // No Link is drawn, so the screen-space Link test has nothing to project.
  const screen: PickScreen = {
    viewProjection: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    width: 1,
    height: 1,
  };

  const targets: { what: string; point: Vec3 }[] = [
    ...layout.strips.map((strip, i) => ({
      what: `strip ${i} of ${strip.block}`,
      point: vec3(
        (strip.rect.minX + strip.rect.maxX) / 2,
        0,
        (strip.rect.minZ + strip.rect.maxZ) / 2,
      ),
    })),
    ...layout.names.map((name) => ({
      what: `${name.place} name of ${name.block}`,
      point: name.label.frame.center,
    })),
  ];

  it("lays out marks for every block", () => {
    expect(geometry.blocks.length).toBe(3);
    expect(layout.strips.length).toBe(12);
    expect(layout.names.length).toBe(9);
  });

  it.each(targets)("returns the floor point beneath the $what", ({ point }) => {
    expect(isWalkable(geometry, toFloor(point))).toBe(true);
    // From eye height straight above the mark: nothing but the mark lies on the ray.
    const camera = vec3(point.x, EYE_HEIGHT, point.z);
    const ray: Ray = { origin: camera, direction: vec3(0, -1, 0) };
    const hit = pickPointer(geometry, state, ray, camera, none, screen);
    expect(hit?.kind).toBe("floor");
    expect(hit?.point.x).toBeCloseTo(point.x, 9);
    expect(hit?.point.y).toBe(0);
    expect(hit?.point.z).toBeCloseTo(point.z, 9);
  });

  it.each(targets)(
    "walks from the Hall_Entrance to the $what along the Floor_Guide",
    ({ point }) => {
      const target = { position: vec3(point.x, EYE_HEIGHT, point.z), heading: 0, pitch: 0 };
      const move = planMove(geometry, geometry.entrance, target, 0);
      expect(move.path).toEqual(floorGuide(geometry, toFloor(geometry.entrance.position), target));
      const last = move.path[move.path.length - 1];
      expect(last?.x).toBeCloseTo(point.x, 9);
      expect(last?.z).toBeCloseTo(point.z, 9);
      for (const p of move.path) expect(isWalkable(geometry, p)).toBe(true);
    },
  );
});
