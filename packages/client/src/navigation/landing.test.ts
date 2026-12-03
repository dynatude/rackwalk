// Unit tests of the reach and the landing pose of a click (hall-polish design choice 49;
// Requirement 45, criteria 2, 5, and 6).
import type { EntityKey } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type FixedRow, fixedHall } from "../../test/support/fixed-hall.js";
import { CAMERA_BODY, EYE_HEIGHT, type HallGeometry, isWalkable } from "../geometry/place-hall.js";
import {
  CLICK_REACH,
  isLandingPoint,
  landingClearance,
  landingPoint,
  landingPose,
  withinClickReach,
} from "./landing.js";

/** Three Rows of one Rack: Rows 1 and 3 on the near side share the rear aisle between them. */
function rows(): FixedRow[] {
  return [1, 2, 3].map((n) => ({
    id: `row-${n}`,
    racks: [
      {
        id: `R${n}`,
        position: 1,
        slotCount: 20,
        placements: [[`c1:e${n}` as EntityKey, 1, 1]],
      },
    ],
  }));
}

function hall(aisleWidth: number): HallGeometry {
  return fixedHall(rows(), { options: { aisleWidth } }).geometry;
}

/** The footprint of the Rack of Row `n`. */
function footprint(geometry: HallGeometry, n: number) {
  const rack = [...geometry.racks.values()].find((r) => r.id === `R${n}`);
  if (rack === undefined) throw new Error(`no Rack R${n}`);
  return { rack, footprint: rack.footprint };
}

describe("withinClickReach (Requirement 45, criterion 2)", () => {
  it("allows a floor point at 20 m and not one just beyond", () => {
    expect(CLICK_REACH).toBe(20);
    expect(withinClickReach({ x: 1, z: 1 }, { x: 13, z: 17 })).toBe(true);
    expect(withinClickReach({ x: 0, z: 0 }, { x: 0, z: 20.001 })).toBe(false);
    expect(withinClickReach({ x: 0, z: 0 }, { x: 25, z: 0 })).toBe(false);
  });
});

describe("landingPoint (Requirement 45, criterion 5)", () => {
  it("lands 1.0 m from a Rack face in the default 2.0 m aisle, on its centre line, in a 3.0 m aisle, and 0.6 m in a 1.2 m aisle", () => {
    for (const [aisle, clearance] of [
      [2.0, 1.0],
      [3.0, 1.0],
      [1.2, 0.6],
    ] as const) {
      const geometry = hall(aisle);
      const { rack, footprint: f } = footprint(geometry, 1);
      const x = rack.beacon.x;
      // By Row 1's rear face, in the aisle it shares with Row 3.
      const rear = landingPoint(geometry, { x, z: f.maxZ + 0.1 });
      expect(rear.x).toBeCloseTo(x, 9);
      expect(rear.z).toBeCloseTo(f.maxZ + clearance, 9);
      // By Row 1's front face, in the outer aisle at the wall behind the Hall_Entrance.
      const front = landingPoint(geometry, { x, z: f.minZ - 0.1 });
      expect(front.x).toBeCloseTo(x, 9);
      expect(front.z).toBeCloseTo(f.minZ - clearance, 9);
      expect(landingClearance(geometry, rear)).toBeCloseTo(clearance, 9);
    }
  });

  it("keeps a clicked point that already keeps the clearance", () => {
    const geometry = hall(3.0);
    const { rack, footprint: f } = footprint(geometry, 1);
    const centre = { x: rack.beacon.x, z: f.maxZ + 1.5 };
    expect(landingPoint(geometry, centre)).toEqual(centre);
  });

  it("keeps the landing clearance and the Camera_Body at a wall and at a Row's end", () => {
    const geometry = hall(1.2);
    const { footprint: f } = footprint(geometry, 1);
    const clicks = [
      { x: 0.05, z: 0.05 },
      { x: geometry.bounds.maxX - 0.01, z: geometry.bounds.maxZ - 0.2 },
      // Just past the outer end of Row 1's Cooling_Unit, beside the Row.
      { x: f.minX - 0.7, z: f.maxZ + 0.05 },
    ];
    for (const click of clicks) {
      const p = landingPoint(geometry, click);
      expect(isLandingPoint(geometry, p)).toBe(true);
      expect(isWalkable(geometry, p, CAMERA_BODY)).toBe(true);
    }
  });

  it("is deterministic", () => {
    const geometry = hall(1.2);
    const click = { x: 0.3, z: 0.4 };
    expect(landingPoint(geometry, click)).toEqual(landingPoint(geometry, click));
  });
});

describe("landingPose (Requirement 45, criterion 6)", () => {
  it("is level at the eye height over the landing point, with the heading kept", () => {
    const geometry = hall(3.0);
    const { rack, footprint: f } = footprint(geometry, 1);
    const clicked = { x: rack.beacon.x, z: f.maxZ + 0.1 };
    const pose = landingPose(geometry, clicked, 1.25);
    const p = landingPoint(geometry, clicked);
    expect(pose).toEqual({ position: { x: p.x, y: EYE_HEIGHT, z: p.z }, heading: 1.25, pitch: 0 });
  });
});
