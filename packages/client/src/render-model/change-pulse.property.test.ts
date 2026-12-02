// Feature: hall-polish, Property 26: Change_Pulse targets are the nearest visible changed Equipment.
// For all State_Sync change sets and camera poses, when the change set names more than 200
// Equipment items whose Health_State or Power_State changed, `pulseTargets` returns the 200 of
// them nearest the camera that the camera's view can show, and otherwise returns exactly the
// changed Equipment items, each in white or grey only.
//
// **Validates: Requirements 16.2, 16.4**
//
// The halls come from `arbDisplayedState` with up to 250 entities of each entity kind, so that a
// hall often holds more than 200 Equipment items. Generating the state is most of this test's
// cost and grows faster than the entity count, so the bound stays as low as still reaches that;
// the run counts its cases and fails unless both branches, and the cut to 200, were exercised. A change set names up to 1,000 of the hall's
// Equipment items in any order, mixed with keys that have no Equipment in the hall (removed items,
// or items of another Data_Hall), which get no pulse. The camera is any `arbCamera` pose in the
// hall. The oracle computes the distance from the eye to each box centre itself, and checks the
// draw-set visibility that `pulseTargets` uses against the exact separating-axis view model of
// `test/support/arb/geometry.ts`: every Equipment box that the view truly reaches must count as
// one that the view can show.
import type { EntityKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { arbCamera, isBoxInView } from "../../test/support/arb/geometry.js";
import { arbDisplayedState } from "../../test/support/arb/hall-state.js";
import { type HallGeometry, placeHall } from "../geometry/place-hall.js";
import type { Box3, Vec3 } from "../geometry/vec.js";
import { CHANGE_PULSE_MAX, pulseTargets } from "./change-pulse.js";
import { type Camera, equipmentBoxInView } from "./draw-set.js";
import { CHANGE_PULSE_STYLE } from "./highlight-instances.js";

const NUM_RUNS = 100;
const TEST_TIMEOUT_MS = 180_000;
const MAX_CHANGED = 1_000;
/** Floating-point slack for comparing distances, in metres. */
const EPS = 1e-9;

interface Case {
  geometry: HallGeometry;
  /** The change set's keys, in the change set's order. */
  changed: EntityKey[];
  camera: Camera;
}

const arbCase: fc.Arbitrary<Case> = arbPublicDeclarations()
  .chain((set) =>
    arbDisplayedState(set, {
      maxZones: 3,
      maxPerKind: 250,
      maxComponentsPerEntity: 0,
      maxLinksPerKind: 0,
      maxRacksPerRow: 20,
      maxSlotCount: 48,
    }),
  )
  .map((state) => placeHall(state.layout))
  .chain((geometry) => {
    const keys = [...geometry.equipment.keys()];
    const placed = fc.oneof(
      // Often every Equipment item of the hall, up to the 1,000 limit: the most changes.
      fc.constant(keys.slice(0, MAX_CHANGED)),
      fc.shuffledSubarray(keys, { maxLength: Math.min(keys.length, MAX_CHANGED) }),
    );
    const absent = fc.uniqueArray(
      fc.nat({ max: 999 }).map((i) => `c9:absent-${i}` as EntityKey),
      { maxLength: 20 },
    );
    return fc
      .tuple(placed, absent)
      .chain(([p, a]) => {
        const all = [...p, ...a];
        return fc.shuffledSubarray(all, { minLength: all.length, maxLength: all.length });
      })
      .chain((changed) => arbCamera(geometry).map((camera) => ({ geometry, changed, camera })));
  });

function distanceToCentre(eye: Vec3, box: Box3): number {
  return Math.hypot(
    (box.min.x + box.max.x) / 2 - eye.x,
    (box.min.y + box.max.y) / 2 - eye.y,
    (box.min.z + box.max.z) / 2 - eye.z,
  );
}

describe("Property 26: Change_Pulse targets are the nearest visible changed Equipment", () => {
  it("draws the Change_Pulse in white or grey only", () => {
    const hex = CHANGE_PULSE_STYLE.colour.replace("#", "");
    const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    expect(Math.max(r ?? 0, g ?? 0, b ?? 0) - Math.min(r ?? 0, g ?? 0, b ?? 0)).toBeLessThanOrEqual(
      10,
    );
  });

  it(
    "returns every changed Equipment item up to 200, else the 200 nearest that the view can show",
    () => {
      const cases = { atMost: 0, over: 0, cut: 0 };
      fc.assert(
        fc.property(arbCase, ({ geometry, changed, camera }) => {
          const targets = pulseTargets({ equipment: new Set(changed) }, geometry, camera);
          const placed = changed.filter((k) => geometry.equipment.has(k));

          if (placed.length <= CHANGE_PULSE_MAX) {
            cases.atMost++;
            expect(targets).toEqual(placed);
            return;
          }
          cases.over++;

          const eye = camera.pose.position;
          const boxOf = (k: EntityKey): Box3 => {
            const e = geometry.equipment.get(k);
            if (e === undefined) throw new Error(`no Equipment for ${k}`);
            return e.box;
          };
          const canShow = equipmentBoxInView(camera);
          const showable = new Set(placed.filter((k) => canShow(boxOf(k))));
          if (showable.size > CHANGE_PULSE_MAX) cases.cut++;
          // The draw-set test is conservative: whatever the view truly reaches, it can show.
          for (const k of placed) {
            if (isBoxInView(camera, boxOf(k)))
              expect(showable.has(k), `${k} is in view`).toBe(true);
          }

          expect(new Set(targets).size).toBe(targets.length);
          expect(targets.length).toBe(Math.min(CHANGE_PULSE_MAX, showable.size));
          for (const k of targets) expect(showable.has(k), `${k} can be shown`).toBe(true);

          const dist = targets.map((k) => distanceToCentre(eye, boxOf(k)));
          for (let i = 1; i < dist.length; i++) {
            expect(dist[i] ?? 0).toBeGreaterThanOrEqual((dist[i - 1] ?? 0) - EPS);
          }
          const farthest = dist.at(-1) ?? Number.POSITIVE_INFINITY;
          const chosen = new Set(targets);
          for (const k of showable) {
            if (chosen.has(k)) continue;
            expect(
              distanceToCentre(eye, boxOf(k)),
              `${k} was left out but is nearer than a target`,
            ).toBeGreaterThanOrEqual(farthest - EPS);
          }
        }),
        { numRuns: NUM_RUNS },
      );
      // Coverage: both branches ran, and some runs had more showable changes than 200.
      expect(cases.atMost, "runs with at most 200 changed").toBeGreaterThanOrEqual(5);
      expect(cases.over, "runs with more than 200 changed").toBeGreaterThanOrEqual(20);
      expect(cases.cut, "runs with more than 200 showable").toBeGreaterThanOrEqual(1);
    },
    TEST_TIMEOUT_MS,
  );
});
