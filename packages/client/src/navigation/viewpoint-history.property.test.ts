// Feature: hall-polish, Property 25: Viewpoint_History is a bounded stack.
// For all sequences of camera moves that record a pose and Back presses, the Back key returns the
// camera to the most recent recorded pose and removes it, and the Viewpoint_History keeps at most
// the 20 most recent poses.
// **Validates: Requirements 15.11, 15.12**
//
// The model is a plain list: a recorded move appends, Back pops, and only the last
// VIEWPOINT_HISTORY_LIMIT entries are kept.
import type { DataHallId } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  VIEWPOINT_HISTORY_LIMIT,
  type Viewpoint,
  ViewpointHistory,
  type ViewpointMove,
} from "./viewpoint-history.js";

const MOVES: readonly ViewpointMove[] = [
  "go-to",
  "search-result",
  "next-issue",
  "off-screen-cue",
  "rear-panel",
  "overview-map",
  "floor-click",
  "overhead-view",
  "view-link",
];

const finite = fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true });

const arbViewpoint: fc.Arbitrary<Viewpoint> = fc.record({
  dataHall: fc.constantFrom("hall-a", "hall-b", "hall-c").map((id) => id as DataHallId),
  pose: fc.record({
    position: fc.record({ x: finite, y: finite, z: finite }),
    heading: fc.double({ min: -Math.PI, max: Math.PI, noNaN: true, maxExcluded: true }),
    pitch: fc.double({ min: -1, max: 1, noNaN: true }),
  }),
  move: fc.constantFrom(...MOVES),
});

type Step = { kind: "record"; viewpoint: Viewpoint } | { kind: "back" };

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: arbViewpoint.map((viewpoint) => ({ kind: "record" as const, viewpoint })),
  },
  { weight: 2, arbitrary: fc.constant({ kind: "back" as const }) },
);

describe("Feature: hall-polish, Property 25: Viewpoint_History is a bounded stack", () => {
  it("Back returns and removes the most recent pose, and at most the 20 most recent are kept", () => {
    expect(VIEWPOINT_HISTORY_LIMIT).toBe(20);
    fc.assert(
      fc.property(fc.array(arbStep, { maxLength: 80 }), (steps) => {
        const history = new ViewpointHistory();
        let model: Viewpoint[] = [];
        for (const step of steps) {
          if (step.kind === "record") {
            history.record(step.viewpoint);
            model = [...model, step.viewpoint].slice(-VIEWPOINT_HISTORY_LIMIT);
          } else {
            const expected = model.at(-1);
            model = model.slice(0, -1);
            // Same object: Back returns exactly the recorded pose, not a copy or another entry.
            expect(history.back()).toBe(expected);
          }
          expect(history.size).toBe(model.length);
          expect(history.size).toBeLessThanOrEqual(VIEWPOINT_HISTORY_LIMIT);
          expect(history.peek()).toBe(model.at(-1));
          const entries = history.entries();
          expect(entries.length).toBe(model.length);
          entries.forEach((entry, i) => {
            expect(entry).toBe(model[i]);
          });
        }
      }),
      { numRuns: 200 },
    );
  });
});
