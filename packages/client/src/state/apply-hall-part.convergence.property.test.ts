// Feature: hall-view, Property 17: State_Sync client reducer prefix-replay convergence.
// For all sequences of backend states S0 to Sn of one Data_Hall and the `hall` parts P1 to Pn
// between consecutive states, for every j from 0 to n, applying Pj+1 to Pn in order with
// `applyHallPart` to a fresh `fromLayoutAndState(Sj)` leaves that state equal to
// `fromLayoutAndState(Sn)`, where group memberships and pair relationships are compared as sets;
// a removal removes only the named record and its Health_State; and no intermediate step throws
// even when a part holds a reference that is not yet resolvable.
//
// **Validates: Requirements 6.1, 6.2, 6.3, 6.13**
//
// Each case is a set of public declarations (`arbPublicDeclarations`) and a sequence of backend
// states over it with the parts between them (`arbStateSequence`); `parts[j]` takes `states[j]` to
// `states[j + 1]`. Half the sequences are dangling: every state holds references that do not
// resolve (a Component of a missing entity, a Link to a missing Component, a relationship or a
// membership with a missing end), so the parts carry them too.
//
// Every subsequence Sj to Sk of a sequence is itself a sequence, so the property is checked for
// every start j and every end k >= j: a fresh `fromLayoutAndState(Sj)`, built for that start
// alone because the reducer mutates the state it is given, is advanced part by part, and after
// the part that reaches Sk it must equal `fromLayoutAndState(Sk)`. The comparison (`comparable`)
// ignores `version`, which counts applied parts, and orders each `pairsByItem` list; the
// membership indices are Sets and compare without order.
//
// At every step, every record and Health_State that the state held before the part is still held
// after it unless the part removes it, and each record and Health_State that the part removes and
// does not also add is gone. Finally, the backend states and parts are unchanged after all the
// replays, so no prefix shares mutable structure with another.
import type { HallPart } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPublicDeclarations } from "../../test/support/arb/declarations.js";
import { arbStateSequence } from "../../test/support/arb/state-sequence.js";
import { comparable } from "../../test/support/state-compare.js";
import { applyHallPart } from "./apply-hall-part.js";
import { type DisplayedState, fromLayoutAndState, pairKey } from "./displayed-state.js";

/** Everything the state holds that a part can remove, as tagged keys. */
function heldKeys(state: DisplayedState): Set<string> {
  const held = new Set<string>();
  for (const row of state.layout.rows) {
    held.add(`row:${row.id}`);
    for (const rack of row.racks) {
      held.add(`rack:${rack.id}`);
    }
  }
  for (const id of state.unresolvedRacks.keys()) {
    held.add(`rack:${id}`);
  }
  for (const key of state.placements.keys()) held.add(`placement:${key}`);
  for (const key of state.entities.keys()) held.add(`entity:${key}`);
  for (const key of state.components.keys()) held.add(`component:${key}`);
  for (const key of state.links.keys()) held.add(`link:${key}`);
  for (const key of state.pairs.keys()) held.add(`pair:${key}`);
  for (const id of Object.keys(state.health.rows)) held.add(`row-health:${id}`);
  for (const id of Object.keys(state.health.racks)) held.add(`rack-health:${id}`);
  for (const key of Object.keys(state.health.equipment)) held.add(`equipment-health:${key}`);
  for (const key of Object.keys(state.health.items)) held.add(`item-health:${key}`);
  return held;
}

/** The tagged keys that the part removes, and those that it adds or replaces. */
function namedKeys(part: HallPart): { removed: Set<string>; added: Set<string> } {
  const removed = new Set<string>();
  const added = new Set<string>();
  for (const change of part.changes) {
    switch (change.change) {
      case "row":
        added.add(`row:${change.row.id}`);
        break;
      case "rack":
        added.add(`rack:${change.rack.id}`);
        break;
      case "entity":
        added.add(`entity:${change.entity.key}`);
        break;
      case "placement":
        added.add(`placement:${change.placement.entityKey}`);
        break;
      case "component":
        added.add(`component:${change.component.key}`);
        break;
      case "link":
        added.add(`link:${change.link.key}`);
        break;
      case "row-removed":
        removed.add(`row:${change.id}`).add(`row-health:${change.id}`);
        break;
      case "rack-removed":
        removed.add(`rack:${change.id}`).add(`rack-health:${change.id}`);
        break;
      case "placement-removed":
        removed.add(`placement:${change.entityKey}`).add(`equipment-health:${change.entityKey}`);
        break;
      case "entity-removed":
        removed.add(`entity:${change.key}`).add(`item-health:${change.key}`);
        break;
      case "component-removed":
        removed.add(`component:${change.key}`).add(`item-health:${change.key}`);
        break;
      case "link-removed":
        removed.add(`link:${change.key}`).add(`item-health:${change.key}`);
        break;
      case "row-health":
        added.add(`row-health:${change.id}`);
        break;
      case "rack-health":
        added.add(`rack-health:${change.id}`);
        break;
      case "equipment-health":
        added.add(`equipment-health:${change.entityKey}`);
        break;
      case "item-health":
        added.add(`item-health:${change.key}`);
        break;
      default:
        break;
    }
  }
  for (const rel of part.associations.removed) removed.add(`pair:${pairKey(rel)}`);
  for (const rel of part.associations.added) added.add(`pair:${pairKey(rel)}`);
  return { removed, added };
}

/** Applies the part and checks that it removed exactly what it names, and nothing else. */
function applyChecked(state: DisplayedState, part: HallPart): void {
  const before = heldKeys(state);
  expect(() => applyHallPart(state, part)).not.toThrow();
  const after = heldKeys(state);
  const { removed, added } = namedKeys(part);
  const lost = [...before].filter((key) => !after.has(key) && !removed.has(key));
  expect(lost).toEqual([]);
  const kept = [...removed].filter((key) => after.has(key) && !added.has(key));
  expect(kept).toEqual([]);
}

const arbCase = fc
  .boolean()
  .chain((dangling) =>
    arbPublicDeclarations().chain((set) =>
      arbStateSequence(set, { dangling, minSteps: 1, maxSteps: 6 }),
    ),
  );

// 200 runs each replay up to 7 states from every start; under the parallel load of `npm test`
// that takes longer than Vitest's default 5-second test timeout.
const TEST_TIMEOUT_MS = 120_000;

describe("Property 17: State_Sync client reducer prefix-replay convergence", () => {
  it(
    "converges from every fresh start Sj to every later state Sk",
    () => {
      fc.assert(
        fc.property(arbCase, ({ states, parts }) => {
          const original = structuredClone({ states, parts });
          const expected = states.map((s) => comparable(fromLayoutAndState(s)));

          for (let j = 0; j < states.length; j += 1) {
            const start = states[j];
            if (start === undefined) throw new Error("missing state");
            const state = fromLayoutAndState(start);
            expect(comparable(state)).toEqual(expected[j]);
            for (let k = j + 1; k < states.length; k += 1) {
              const part = parts[k - 1];
              if (part === undefined) throw new Error("missing part");
              applyChecked(state, part);
              expect(comparable(state)).toEqual(expected[k]);
            }
          }

          expect({ states, parts }).toEqual(original);
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );
});
