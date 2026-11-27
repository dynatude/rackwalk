// A grouping window reduces its Change_Events with shared working data and maps the Layout and
// computes the Health_States once (`applyChangeEventWindow`; Req 7.2, 8.11). This property holds
// the window to the reducer that the State_Sync properties 25 to 28 test: for every
// `arbChangeEventSequence` case, cut into windows of generated sizes, the windows give the
// Inventory, the reverse index, the recorded orders, the `hostsAbsent` flag, and the structure
// problems that applying the same Change_Events one at a time with `applyChangeEvent` gives, and
// no window changes the state that it started from.
//
// The Layout and the Health_States are left out of the comparison: a window maps and rates the
// Inventory after its last Change_Event once, where the single steps map every Inventory in
// between, so two Equipment items that one window adds can stand in the other order.
//
// A read result of the case is delivered as the Change_Event with the same key, order, and value,
// to both sides, because a window holds Change_Events only.
import type { ChangeEvent, ReadResult } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbChangeEventSequence, type SyncStep } from "../../test/support/arb/change-events.js";
import { initialStateOf } from "../../test/support/sync-sequence.js";
import { applyChangeEvent } from "./apply-event.js";
import { applyChangeEventWindow, type ReceivedChangeEvent } from "./state-sync.js";
import type { WorldState } from "./world-state.js";

const NOW = 1_000_000;
const TEST_TIMEOUT_MS = 120_000;

function eventOf(step: SyncStep): ChangeEvent {
  if (step.via === "change-event") {
    return step.event as ChangeEvent;
  }
  const result = step.event as ReadResult;
  return result.result === "not-found"
    ? { change: "removal", key: result.key, order: result.order }
    : { change: "values", key: result.key, order: result.order, item: result.item };
}

/** What the reducers own of a WorldState: everything but the Layout and the Health_States. */
function reduced(state: WorldState): unknown {
  return {
    inventory: state.inventory,
    reverseIndex: state.reverseIndex,
    lastApplied: state.lastApplied,
    hostsAbsent: state.hostsAbsent,
    structure: state.problems.structure,
  };
}

/** A copy of the same parts that later changes in place cannot reach. */
function snapshot(state: WorldState): unknown {
  return {
    inventory: structuredClone(state.inventory),
    reverseIndex: structuredClone(state.reverseIndex),
    lastApplied: structuredClone(state.lastApplied),
    hostsAbsent: state.hostsAbsent,
    structure: structuredClone(state.problems.structure),
  };
}

const arbWindowCase = fc.record({
  sequence: arbChangeEventSequence(),
  sizes: fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 8 }),
});

describe("applyChangeEventWindow", () => {
  it(
    "gives what applying its Change_Events one at a time gives, and leaves its start state as it was (Req 7.2, 8.11)",
    () => {
      let windowsOfSeveral = 0;
      fc.assert(
        fc.property(arbWindowCase, ({ sequence, sizes }) => {
          const received: ReceivedChangeEvent[] = sequence.steps.map((step, index) => ({
            event: eventOf(step),
            receivedAt: NOW + 1 + index,
          }));
          const start = initialStateOf(sequence, NOW);
          let single = start;
          let windowed = start;
          let from = 0;
          for (let turn = 0; from < received.length; turn += 1) {
            const size = sizes[turn % sizes.length] ?? 1;
            const batch = received.slice(from, from + size);
            from += batch.length;
            windowsOfSeveral += batch.length > 1 ? 1 : 0;

            const before = snapshot(windowed);
            const startOfWindow = windowed;
            windowed = applyChangeEventWindow(startOfWindow, batch, (error) => {
              throw error;
            });
            for (const { event, receivedAt } of batch) {
              single = applyChangeEvent(single, event, receivedAt);
            }

            expect(reduced(windowed), `after the window that ends at ${from}`).toEqual(
              reduced(single),
            );
            expect(reduced(startOfWindow), "the state before the window").toEqual(before);
          }
        }),
      );
      expect(windowsOfSeveral).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
