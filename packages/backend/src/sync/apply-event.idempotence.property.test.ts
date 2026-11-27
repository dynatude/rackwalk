// Feature: hall-model, Property 25: Change_Event idempotence.
// For all displayed states and Change_Events, including Change_Events whose new values change a
// holder's pair Association_Kind relationships, applying a Change_Event once and applying it two or
// more times yield the same state of every entity, Component, Link, membership, and pair
// Association_Kind relationship.
//
// **Validates: Requirements 5.4**
//
// Each case is one `arbChangeEventSequence` case and a plan of repeats. The once-sequence is the
// case's delivered `steps` with each event kept at its first delivery only, so it holds every
// canonical Change_Event and read result and every stale event exactly once. The once-run applies
// it to the state after a full refresh of `initial` at `baselineOrder` (`test/support/
// sync-sequence.ts`). Two repeated runs apply the same once-sequence with copies added:
// - the planned run adds, for each repeat of the plan, one to three copies of one step of the
//   once-sequence, right after the step (so the step is applied two to four times in a row) or
//   after a later step (so other events, among them events that change the same holder or remove
//   an item it names, come between the applications);
// - the delivered run applies the case's `steps` as they are, with the duplicates that the
//   arbitrary placed at shuffled positions.
// After each step of the once-sequence, together with the copies that follow it, the state of a
// repeated run must equal the state of the once-run after the same step: every entity, Component,
// and Link whole, every member's memberships (`groupEntities`), every holder's `pairAssociations`
// (the Hosting_Association of each VM among them), and the reverse index of the holders that name
// each key. The order of the items in the Inventory's lists is not compared, only their keys and
// values.
//
// Receipt stamps. `applyChangeEvent` stamps the Health_Signals of an applied value with its `now`.
// Every copy is delivered with a later receipt time than the step it repeats (and each step of the
// once-sequence with the same time in every run), and the comparison includes the `reportedAt`
// stamps: a repeated Change_Event changes nothing, so it must not refresh them either, which would
// make the data look newer than its last applied report and delay the Staleness_Threshold
// (Req 4.9).
//
// The coverage test checks that the repeated events include events whose first application changed
// a holder's `pairAssociations` (added, removed, and retargeted relationships, Hosting_Association
// changes, relationships across Data_Halls, and removals that drop relationships through the
// cascade), read results, and copies applied both right after the step and after later steps.
import type { Entity, Inventory, ItemKey, PairAssociations } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
  type StepLabel,
  type SyncStep,
} from "../../test/support/arb/change-events.js";
import { NOW } from "../../test/support/sync-hall.js";
import { applyStep, initialStateOf } from "../../test/support/sync-sequence.js";
import type { WorldState } from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const TEST_TIMEOUT_MS = 180_000;
/** The receipt time of step `j` of the once-sequence is `FIRST_RECEIPT + j * RECEIPT_GAP`. */
const FIRST_RECEIPT = NOW + 5_000;
const RECEIPT_GAP = 1_000;

/** Copies of one step of the once-sequence, applied after the step `delay` steps later. */
interface Repeat {
  readonly step: number;
  readonly copies: number;
  readonly delay: number;
}

interface IdempotenceCase {
  readonly sequence: ChangeEventSequenceCase;
  readonly repeats: readonly Repeat[];
}

const arbRepeat: fc.Arbitrary<Repeat> = fc.record({
  step: fc.nat({ max: 1_000_000 }),
  copies: fc.integer({ min: 1, max: 3 }),
  delay: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 20 })),
});

const arbIdempotenceCase: fc.Arbitrary<IdempotenceCase> = fc.record({
  sequence: arbChangeEventSequence(),
  repeats: fc.array(arbRepeat, { minLength: 1, maxLength: 8 }),
});

/** One step of the once-sequence and the copies applied after it. */
interface Segment {
  readonly step: SyncStep;
  readonly copies: readonly SyncStep[];
}

/** The delivered steps with each event at its first delivery only. */
function onceSequence(steps: readonly SyncStep[]): SyncStep[] {
  const seen = new Set<SyncStep["event"]>();
  const once: SyncStep[] = [];
  for (const step of steps) {
    if (!seen.has(step.event)) {
      seen.add(step.event);
      once.push(step);
    }
  }
  return once;
}

/** The delivered steps as segments: each later delivery of an event is a copy. */
function deliveredSegments(steps: readonly SyncStep[]): Segment[] {
  const seen = new Set<SyncStep["event"]>();
  const segments: { step: SyncStep; copies: SyncStep[] }[] = [];
  for (const step of steps) {
    const last = segments.at(-1);
    if (seen.has(step.event) && last !== undefined) {
      last.copies.push(step);
    } else {
      seen.add(step.event);
      segments.push({ step, copies: [] });
    }
  }
  return segments;
}

/** Where the plan places each copy: the step it repeats and the step after which it comes. */
interface PlacedCopy {
  readonly of: number;
  readonly after: number;
}

function placedCopies(onceLength: number, repeats: readonly Repeat[]): PlacedCopy[] {
  if (onceLength === 0) {
    return [];
  }
  const placed: PlacedCopy[] = [];
  for (const { step, copies, delay } of repeats) {
    const of = step % onceLength;
    const after = Math.min(of + delay, onceLength - 1);
    for (let copy = 0; copy < copies; copy += 1) {
      placed.push({ of, after });
    }
  }
  return placed;
}

/** The once-sequence as segments, with the plan's copies added. */
function plannedSegments(once: readonly SyncStep[], placed: readonly PlacedCopy[]): Segment[] {
  return once.map((step, index) => ({
    step,
    copies: placed
      .filter(({ after }) => after === index)
      .map(({ of }) => once[of])
      .filter((copy): copy is SyncStep => copy !== undefined),
  }));
}

/** The state after each segment, from the state after the initial full refresh. */
function run(sequence: ChangeEventSequenceCase, segments: readonly Segment[]): WorldState[] {
  let state = initialStateOf(sequence, NOW);
  const after: WorldState[] = [];
  segments.forEach(({ step, copies }, index) => {
    const receipt = FIRST_RECEIPT + index * RECEIPT_GAP;
    state = applyStep(state, step, receipt);
    copies.forEach((copy, offset) => {
      state = applyStep(state, copy, receipt + 1 + offset);
    });
    after.push(state);
  });
  return after;
}

// ---------------------------------------------------------------------------------------------
// What is compared
// ---------------------------------------------------------------------------------------------

function byKey<T extends { readonly key: ItemKey }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedPairs(pairs: PairAssociations | undefined): [string, string[]][] {
  return Object.entries(pairs ?? {})
    .map(([kind, keys]): [string, string[]] => [kind, [...keys].sort(compareStrings)])
    .sort(([a], [b]) => compareStrings(a, b));
}

/** Every holder's `pairAssociations`, by holder key. */
function pairsOf(inventory: Inventory): [ItemKey, [string, string[]][]][] {
  const holders: readonly (Entity | Inventory["components"][number])[] = [
    ...inventory.entities,
    ...inventory.components,
  ];
  return byKey(holders).map(({ key, pairAssociations }) => [key, sortedPairs(pairAssociations)]);
}

/** Every member's memberships, by member key. */
function membershipsOf(inventory: Inventory): [ItemKey, string[]][] {
  const members = [...inventory.entities, ...inventory.components, ...inventory.links];
  return byKey(members).map(({ key, groupEntities }) => [
    key,
    [...((groupEntities ?? []) as readonly string[])].sort(compareStrings),
  ]);
}

function reverseIndexOf(state: WorldState): [string, [string, string[]][]][] {
  return [...state.reverseIndex]
    .map(([key, byKind]): [string, [string, string[]][]] => [
      key,
      [...byKind]
        .map(([kind, holders]): [string, string[]] => [kind, [...holders].sort(compareStrings)])
        .sort(([a], [b]) => compareStrings(a, b)),
    ])
    .sort(([a], [b]) => compareStrings(a, b));
}

/** The state that Property 25 compares (file header). */
function observed(state: WorldState): unknown {
  const { inventory } = state;
  return {
    entities: byKey(inventory.entities),
    components: byKey(inventory.components),
    links: byKey(inventory.links),
    memberships: membershipsOf(inventory),
    pairAssociations: pairsOf(inventory),
    reverseIndex: reverseIndexOf(state),
  };
}

function expectSameAfterEachStep(
  repeated: readonly WorldState[],
  once: readonly WorldState[],
  run: string,
): void {
  expect(repeated.length).toBe(once.length);
  repeated.forEach((state, index) => {
    const expected = once[index];
    if (expected === undefined) {
      throw new Error(`the once-run has no state after step ${index}`);
    }
    expect(observed(state), `${run} run, after step ${index}`).toStrictEqual(observed(expected));
  });
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 25: Change_Event idempotence", () => {
  it(
    "gives the same entities, Components, Links, memberships, pair relationships, and reverse index whether each Change_Event is applied once or two or more times",
    () => {
      fc.assert(
        fc.property(arbIdempotenceCase, ({ sequence, repeats }) => {
          const once = onceSequence(sequence.steps);
          const onceRun = run(
            sequence,
            once.map((step) => ({ step, copies: [] })),
          );
          const placed = placedCopies(once.length, repeats);
          expectSameAfterEachStep(run(sequence, plannedSegments(once, placed)), onceRun, "planned");
          expectSameAfterEachStep(
            run(sequence, deliveredSegments(sequence.steps)),
            onceRun,
            "delivered",
          );
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "repeats events that change pair relationships, Hosting_Associations, relationships across Data_Halls, and removals that drop relationships, as Change_Events and read results, right after the step and after later steps",
    () => {
      const cases = fc.sample(arbIdempotenceCase, { numRuns: 100, seed: 2_525 });
      const counts = {
        relationshipChanged: 0,
        pairAdded: 0,
        pairRemoved: 0,
        pairRetargeted: 0,
        hostingChanged: 0,
        crossHall: 0,
        removalDropsRelationships: 0,
        readResult: 0,
        immediate: 0,
        afterLaterSteps: 0,
        deliveredDuplicates: 0,
      };
      for (const { sequence, repeats } of cases) {
        const once = onceSequence(sequence.steps);
        const onceRun = run(
          sequence,
          once.map((step) => ({ step, copies: [] })),
        );
        const initial = initialStateOf(sequence, NOW);
        const pairsChangedBy = once.map((_, index) => {
          const before = index === 0 ? initial : onceRun[index - 1];
          const after = onceRun[index];
          return (
            before !== undefined &&
            after !== undefined &&
            JSON.stringify(pairsOf(before.inventory)) !== JSON.stringify(pairsOf(after.inventory))
          );
        });
        const copies = placedCopies(once.length, repeats);
        counts.deliveredDuplicates += sequence.steps.length - once.length;
        for (const { of, after } of copies) {
          const step = once[of];
          if (step === undefined) {
            continue;
          }
          const { labels } = step;
          if (after === of) {
            counts.immediate += 1;
          } else {
            counts.afterLaterSteps += 1;
          }
          if (step.via === "read-result") {
            counts.readResult += 1;
          }
          if (pairsChangedBy[of] !== true) {
            continue;
          }
          counts.relationshipChanged += 1;
          const has = (label: StepLabel): boolean => labels.includes(label);
          counts.pairAdded += has("pair-added") ? 1 : 0;
          counts.pairRemoved += has("pair-removed") ? 1 : 0;
          counts.pairRetargeted += has("pair-retargeted") ? 1 : 0;
          counts.hostingChanged += has("hosting-association-change") ? 1 : 0;
          counts.crossHall += has("cross-hall-pair") ? 1 : 0;
          // The removed item was named by a holder, so the cascade dropped a relationship.
          counts.removalDropsRelationships += has("other-end-removal") ? 1 : 0;
        }
      }
      for (const [name, count] of Object.entries(counts)) {
        expect(count, name).toBeGreaterThan(0);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
