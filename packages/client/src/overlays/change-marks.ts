// The timing of the change marks on the Overview_Map and the Health_Summary (hall-polish tasks.md,
// task 15.5; Requirement 16, criteria 4 and 6). Pure apart from the injected clock: each mark
// lasts `CHANGE_MARK_MS` from the time it was set, and the overlays re-render at the next expiry
// through the clock's `setTimeout`, so tests drive the marks with a fake clock.
import { type HealthState, type KindName, SEVERITY_ORDER } from "@rackwalk/contract";
import type { SummaryCounts, SummaryPick } from "../health/summary.js";
import { CHANGE_MARK_MS } from "../render-model/change-pulse.js";

/** The clock of the change marks; `BROWSER_CHANGE_MARK_CLOCK` outside tests. */
export interface ChangeMarkClock {
  /** Milliseconds on a monotonic clock. */
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const BROWSER_CHANGE_MARK_CLOCK: ChangeMarkClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Keys marked until a time each: a key set again lasts from the later time. */
export class ExpiringMarks<K> {
  readonly #until = new Map<K, number>();

  mark(keys: Iterable<K>, now: number, duration: number = CHANGE_MARK_MS): void {
    for (const key of keys) this.#until.set(key, now + duration);
  }

  clear(): void {
    this.#until.clear();
  }

  /** The keys still marked at `now`; drops the expired ones. */
  live(now: number): Set<K> {
    const live = new Set<K>();
    for (const [key, until] of this.#until) {
      if (until > now) live.add(key);
      else this.#until.delete(key);
    }
    return live;
  }

  /** The milliseconds from `now` to the next expiry, or undefined while nothing is marked. */
  nextExpiry(now: number): number | undefined {
    let next: number | undefined;
    for (const until of this.#until.values()) {
      if (until > now && (next === undefined || until < next)) next = until;
    }
    return next === undefined ? undefined : next - now;
  }
}

/** The key of one Health_Summary count. */
export function summaryCountKey(
  category: SummaryPick["category"],
  kind: KindName,
  state: HealthState,
): string {
  return `${category}\u0000${kind}\u0000${state}`;
}

/**
 * The keys of the counts that differ between two Health_Summaries of one displayed state; a kind
 * that only one of them lists, as after a View_Layer change, is no changed count.
 */
export function changedSummaryCounts(previous: SummaryCounts, next: SummaryCounts): string[] {
  const changed: string[] = [];
  for (const category of ["equipment", "link"] as const) {
    const before = category === "equipment" ? previous.equipment : previous.links;
    const after = category === "equipment" ? next.equipment : next.links;
    const byKind = new Map(before.map((row) => [row.kind, row.counts]));
    for (const row of after) {
      const old = byKind.get(row.kind);
      if (old === undefined) continue;
      for (const state of SEVERITY_ORDER) {
        if (old[state] !== row.counts[state])
          changed.push(summaryCountKey(category, row.kind, state));
      }
    }
  }
  return changed;
}
