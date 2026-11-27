// Comparison helpers for displayed states (hall-view tasks.md, tasks 3.4 and 3.5).
//
// `applyHallPart` advances a state in place and counts the parts it applied in `version`, while
// `fromLayoutAndState` always starts at 0; and the reducer appends to each `pairsByItem` list in
// the order the relationships arrive, while a fresh build appends them in map order. `comparable`
// removes both differences, so two states that hold the same records, memberships, and pair
// relationships compare equal with `toEqual`. Sets and Maps already compare without order.
import type { DisplayedState, PairIndexEntry } from "../../src/state/displayed-state.js";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareEntries(a: PairIndexEntry, b: PairIndexEntry): number {
  return compareText(a.kind, b.kind) || compareText(a.other, b.other);
}

/** The state without its update count, with each pair index list in a fixed order. */
export function comparable(state: DisplayedState): unknown {
  const pairsByItem = new Map(
    [...state.pairsByItem].map(([key, list]) => [key, [...list].sort(compareEntries)]),
  );
  return { ...state, version: 0, pairsByItem };
}
