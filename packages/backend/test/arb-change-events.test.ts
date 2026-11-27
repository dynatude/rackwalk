// Sanity checks of the Change_Event sequence arbitrary (task 9.5). They check that the generated
// sequences cover each case the task lists and that each case is internally consistent: the
// canonical events are delivered (with duplicates and stale events), the delivery order is shuffled,
// and the full-refresh oracle `final` holds no dangling pair reference. Properties 25 to 28
// (tasks 9.6 to 9.9) are not here.
import type { Component, Entity, Inventory, ItemKey } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
  STEP_LABELS,
  type StepLabel,
  type SyncStep,
} from "./support/arb/change-events.js";

/** A fixed seed, so that the cross-sample coverage checks do not depend on the run. */
const SAMPLES = { numRuns: 300, seed: 9_505 };

const cases: ChangeEventSequenceCase[] = fc.sample(arbChangeEventSequence(), SAMPLES);

/** Every key that a normalized Inventory holds, across entities, Components, and Links. */
function keysOf(inventory: Inventory): Set<ItemKey> {
  const keys = new Set<ItemKey>();
  for (const entity of inventory.entities) {
    keys.add(entity.key);
  }
  for (const component of inventory.components) {
    keys.add(component.key);
  }
  for (const link of inventory.links) {
    keys.add(link.key);
  }
  return keys;
}

function holdersOf(inventory: Inventory): (Entity | Component)[] {
  return [...inventory.entities, ...inventory.components];
}

describe("arbChangeEventSequence", () => {
  it("covers each case the task lists across the generated sequences", () => {
    const seen = new Set<StepLabel>();
    for (const sequence of cases) {
      for (const step of sequence.steps) {
        for (const label of step.labels) {
          seen.add(label);
        }
      }
    }
    for (const label of STEP_LABELS) {
      expect(seen, label).toContain(label);
    }
  });

  it("delivers every canonical event and shuffles the delivery order of some sequence", () => {
    let reordered = false;
    for (const sequence of cases) {
      const delivered = new Set<SyncStep>(sequence.steps);
      for (const step of sequence.canonical) {
        expect(delivered.has(step)).toBe(true);
      }
      // The canonical events keep their object identity in `steps`; their delivered order may differ
      // from the logical order.
      const positions = sequence.canonical.map((step) => sequence.steps.indexOf(step));
      const ascending = positions.every(
        (position, index) => index === 0 || position > (positions[index - 1] ?? -1),
      );
      if (sequence.canonical.length >= 2 && !ascending) {
        reordered = true;
      }
    }
    expect(reordered).toBe(true);
  });

  it("labels duplicated and stale events and keeps them out of the oracle", () => {
    const duplicated = cases.some((sequence) =>
      sequence.steps.some((step) => step.labels.includes("duplicate")),
    );
    const stale = cases.some((sequence) =>
      sequence.steps.some((step) => step.labels.includes("stale")),
    );
    expect(duplicated).toBe(true);
    expect(stale).toBe(true);
    // A stale event is older than the baseline and a duplicate repeats a canonical event, so neither
    // adds anything the canonical events do not already carry (Req 5.3, 5.4).
    for (const sequence of cases) {
      for (const step of sequence.steps) {
        if (step.labels.includes("stale")) {
          expect(step.event.order.value).toBeLessThan(sequence.baselineOrder);
        }
      }
    }
  });

  it("gives a full-refresh oracle with no pair relationship to an absent Hall_Item", () => {
    let withPair = false;
    for (const sequence of cases) {
      const present = keysOf(sequence.final);
      for (const holder of holdersOf(sequence.final)) {
        for (const others of Object.values(holder.pairAssociations ?? {})) {
          for (const other of others) {
            withPair = true;
            expect(present.has(other), `${holder.key} -> ${other}`).toBe(true);
          }
        }
      }
    }
    expect(withPair).toBe(true);
  });

  it("holds every mutation event newer than the baseline order", () => {
    for (const sequence of cases) {
      for (const step of sequence.canonical) {
        expect(step.event.order.value).toBeGreaterThan(sequence.baselineOrder);
        expect(step.event.order.basis).toBe(sequence.orderBasis);
      }
    }
  });
});
