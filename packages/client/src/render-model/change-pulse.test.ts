import type { EntityKey, RackId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { cameraAt } from "../../test/support/arb/geometry.js";
import { fixedHall } from "../../test/support/fixed-hall.js";
import { vec3 } from "../geometry/vec.js";
import { CHANGE_PULSE_MAX, pulseTargets } from "./change-pulse.js";

const low = "c1:host-low" as EntityKey;
const mid = "c1:host-mid" as EntityKey;
const high = "c1:host-high" as EntityKey;
const gone = "c1:host-gone" as EntityKey;

/**
 * One Rack (ending at the cross aisle, front face at z = 3.0, facing -z) with Hosts in slots 2,
 * 16, and 20.
 */
function hall() {
  return fixedHall([
    {
      id: "row-1",
      racks: [
        {
          id: "rack-1",
          position: 1,
          slotCount: 20,
          placements: [
            [low, 2, 1],
            [mid, 16, 1],
            [high, 20, 1],
          ],
        },
      ],
    },
  ]);
}

/** The x of the Rack's centre line. */
const RACK_X = (() => {
  const rack = hall().geometry.racks.get("rack-1" as RackId);
  if (rack === undefined) throw new Error("rack-1 is not placed");
  return rack.frontFace.center.x;
})();

/** At eye height in the front aisle, in line with the Rack, facing the Rack's front. */
const FACING = cameraAt(vec3(RACK_X, 1.6, 0.5), 0);
/** At the same place, facing away from the Rack. */
const AWAY = cameraAt(vec3(RACK_X, 1.6, 0.5), Math.PI);

const changed = (...keys: EntityKey[]) => ({ equipment: new Set(keys) });

describe("pulseTargets", () => {
  it("caps at 200 by default", () => {
    expect(CHANGE_PULSE_MAX).toBe(200);
  });

  it("gives every changed Equipment item at or below the cap, in view or not", () => {
    const { geometry } = hall();
    expect(pulseTargets(changed(low, mid, high), geometry, AWAY, 3)).toEqual([low, mid, high]);
  });

  it("gives no pulse for a key without Equipment in the geometry", () => {
    const { geometry } = hall();
    expect(pulseTargets(changed(gone, mid), geometry, FACING, 3)).toEqual([mid]);
  });

  it("above the cap, gives the nearest items that the view can show, nearest first", () => {
    const { geometry } = hall();
    // The eye at 1.6 m is nearest the Host in slot 16, then slot 20, then slot 2.
    expect(pulseTargets(changed(low, mid, high), geometry, FACING, 2)).toEqual([mid, high]);
  });

  it("above the cap, gives nothing that the view cannot show", () => {
    const { geometry } = hall();
    expect(pulseTargets(changed(low, mid, high), geometry, AWAY, 2)).toEqual([]);
  });
});
