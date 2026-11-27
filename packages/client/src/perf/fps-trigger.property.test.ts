// Feature: hall-view, Property 24: Low-frame-rate detector.
// For all sequences of frame timestamps with the hidden-tab intervals marked, `fpsTrigger` reports
// a trigger exactly when there are ten consecutive 1-second windows, counting only visible time,
// each with fewer than 20 frames per second, and the offer that follows is made at most once per
// Session.
//
// **Validates: Requirements 8.4, 8.8**
//
// `fpsTrigger` is built by running `FpsMonitor`, so neither can be the reference for the other.
// Both are compared with `modelTrigger` below, a batch reading of the rule in the file comment of
// `fps-trigger.ts` that shares no code with it: a frame counts when it is finite, not below an
// earlier finite timestamp, and in no usable half-open hidden interval; its visible time is its
// timestamp minus the measure of the hidden time before it; the windows are 1 s of visible time
// from the first counted frame; a window is complete once a counted frame lies at or beyond its
// end; and the trigger is the first counted frame that completes the tenth consecutive window
// with fewer than 20 counted frames. Timestamps and interval bounds are integers, so visible times
// are exact in both forms. The test counts the cases that trigger and those that do not, so the
// property cannot pass by never triggering.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FpsMonitor,
  type FpsTriggerResult,
  fpsTrigger,
  type HiddenInterval,
  type OfferFlagStorage,
  ReducedDetailOffer,
} from "./fps-trigger.js";

const NUM_RUNS = 200;
const TEST_TIMEOUT_MS = 120_000;

// --- The reference model -------------------------------------------------------------------------

/** The intervals the rule uses: a finite start and an end above it. */
function usableIntervals(intervals: readonly HiddenInterval[]): HiddenInterval[] {
  return intervals.filter((i) => Number.isFinite(i.start) && i.end > i.start);
}

function isHidden(t: number, usable: readonly HiddenInterval[]): boolean {
  return usable.some((i) => i.start <= t && t < i.end);
}

/** The measure of the union of the hidden intervals below `t`, summed over elementary segments. */
function hiddenBefore(t: number, usable: readonly HiddenInterval[]): number {
  const points = new Set<number>([t]);
  for (const i of usable) {
    if (i.start < t) {
      points.add(i.start);
      points.add(Math.min(i.end, t));
    }
  }
  const sorted = [...points].sort((a, b) => a - b);
  let total = 0;
  for (let k = 0; k + 1 < sorted.length; k++) {
    const a = sorted[k] as number;
    const b = sorted[k + 1] as number;
    if (isHidden((a + b) / 2, usable)) total += b - a;
  }
  return total;
}

function modelTrigger(
  timestamps: readonly number[],
  intervals: readonly HiddenInterval[],
): FpsTriggerResult | null {
  const usable = usableIntervals(intervals);
  const counted: { index: number; t: number; visible: number }[] = [];
  let highest = Number.NEGATIVE_INFINITY;
  timestamps.forEach((t, index) => {
    if (!Number.isFinite(t) || t < highest) return;
    highest = t;
    if (isHidden(t, usable)) return;
    counted.push({ index, t, visible: t - hiddenBefore(t, usable) });
  });
  const first = counted[0];
  const last = counted[counted.length - 1];
  if (first === undefined || last === undefined) return null;
  const windowOf = (visible: number): number => Math.floor((visible - first.visible) / 1000);
  const counts = new Array<number>(windowOf(last.visible) + 1).fill(0);
  for (const c of counted) {
    const w = windowOf(c.visible);
    counts[w] = (counts[w] as number) + 1;
  }
  // Only the windows before the window of the last counted frame are ever complete.
  let run = 0;
  let runEnd = -1;
  for (let k = 0; k < counts.length - 1; k++) {
    run = (counts[k] as number) < 20 ? run + 1 : 0;
    if (run === 10) {
      runEnd = k;
      break;
    }
  }
  if (runEnd < 0) return null;
  const hit = counted.find((c) => windowOf(c.visible) > runEnd);
  return hit === undefined ? null : { frameIndex: hit.index, timestamp: hit.t };
}

/** The tab's visibility changes, in time order, from the union of the usable intervals. */
function visibilityChanges(
  intervals: readonly HiddenInterval[],
): { time: number; hide: boolean }[] {
  const usable = usableIntervals(intervals);
  const points = new Set<number>();
  for (const i of usable) {
    points.add(i.start);
    if (Number.isFinite(i.end)) points.add(i.end);
  }
  const changes: { time: number; hide: boolean }[] = [];
  for (const p of [...points].sort((a, b) => a - b)) {
    // Bounds are integers, so p - 0.5 lies just before p and in no other segment.
    const before = isHidden(p - 0.5, usable);
    const at = isHidden(p, usable);
    if (at && !before) changes.push({ time: p, hide: true });
    if (!at && before) changes.push({ time: p, hide: false });
  }
  return changes;
}

/** Drives an `FpsMonitor` as the frame loop does and returns the indexes at which it fired. */
function driveMonitor(
  timestamps: readonly number[],
  intervals: readonly HiddenInterval[],
  repeatEvents: boolean,
): { firedAt: number[]; fired: boolean } {
  const changes = visibilityChanges(intervals);
  const monitor = new FpsMonitor();
  const firedAt: number[] = [];
  let next = 0;
  timestamps.forEach((t, index) => {
    if (Number.isFinite(t)) {
      for (let c = changes[next]; c !== undefined && c.time <= t; c = changes[next]) {
        const call = (): void => (c.hide ? monitor.hide(c.time) : monitor.show(c.time));
        call();
        if (repeatEvents) call(); // a repeated hide while hidden, or show while visible, is ignored
        next += 1;
      }
    }
    if (monitor.frame(t)) firedAt.push(index);
  });
  return { firedAt, fired: monitor.fired };
}

// --- Arbitraries ---------------------------------------------------------------------------------

/** Frame spacing in ms: around 20 frames per second, any rate, and stalls. */
const arbStep = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 45, max: 56 }) },
  { weight: 3, arbitrary: fc.integer({ min: 5, max: 1200 }) },
  { weight: 2, arbitrary: fc.constantFrom(10, 16, 50, 100, 1000) },
  { weight: 1, arbitrary: fc.integer({ min: 1200, max: 15_000 }) },
);

const arbSegment = fc.record({
  step: arbStep,
  duration: fc.integer({ min: 0, max: 8000 }),
});

/** Non-finite and out-of-order timestamps spliced into the frame loop's rising timestamps. */
const arbNoise = fc.record({
  at: fc.nat(),
  value: fc.oneof(
    fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    fc.integer({ min: -1000, max: 60_000 }),
  ),
});

const arbTimestamps = fc
  .record({
    start: fc.integer({ min: 0, max: 5000 }),
    segments: fc.array(arbSegment, { minLength: 1, maxLength: 8 }),
    noise: fc.array(arbNoise, { maxLength: 4 }),
  })
  .map(({ start, segments, noise }) => {
    const ts: number[] = [];
    let t = start;
    for (const { step, duration } of segments) {
      const end = t + duration;
      for (; t < end; t += step) ts.push(t);
    }
    for (const { at, value } of noise) ts.splice(at % (ts.length + 1), 0, value);
    return ts;
  });

const arbInterval: fc.Arbitrary<HiddenInterval> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc
      .record({
        start: fc.integer({ min: 0, max: 60_000 }),
        length: fc.integer({ min: 1, max: 30_000 }),
      })
      .map(({ start, length }) => ({ start, end: start + length })),
  },
  {
    weight: 1,
    arbitrary: fc
      .integer({ min: 0, max: 60_000 })
      .map((start) => ({ start, end: Number.POSITIVE_INFINITY })),
  },
  {
    weight: 1,
    arbitrary: fc.oneof(
      fc.integer({ min: 0, max: 60_000 }).map((end) => ({ start: Number.NaN, end })),
      fc.integer({ min: 0, max: 60_000 }).map((start) => ({ start, end: Number.NaN })),
      fc
        .record({
          start: fc.integer({ min: 0, max: 60_000 }),
          back: fc.integer({ min: 0, max: 5000 }),
        })
        .map(({ start, back }) => ({ start, end: start - back })),
      fc.constant({ start: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY }),
    ),
  },
);

const arbIntervals = fc.array(arbInterval, { maxLength: 5 });

// --- The Session ---------------------------------------------------------------------------------

type StorageMode = "working" | "throwing" | "none";

function tabStorage(mode: StorageMode): OfferFlagStorage | null {
  if (mode === "none") return null;
  if (mode === "throwing") {
    return {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
  }
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

/** One hall visit: frames at a fixed spacing, sometimes with a hidden interval. */
const arbVisit = fc.record({
  kind: fc.constant("visit" as const),
  step: fc.integer({ min: 30, max: 150 }),
  duration: fc.integer({ min: 0, max: 15_000 }),
  hidden: fc.option(
    fc.record({
      start: fc.integer({ min: 0, max: 15_000 }),
      length: fc.integer({ min: 1, max: 10_000 }),
    }),
    { nil: undefined },
  ),
});

const arbSessionOp = fc.oneof(
  { weight: 4, arbitrary: arbVisit },
  { weight: 2, arbitrary: fc.constant({ kind: "reload" as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("newTab" as const),
      mode: fc.constantFrom<StorageMode>("working", "throwing", "none"),
    }),
  },
);

// --- Properties ----------------------------------------------------------------------------------

describe("Feature: hall-view, Property 24: Low-frame-rate detector", () => {
  it(
    "fpsTrigger and a directly driven FpsMonitor fire exactly where the reference model does",
    () => {
      let triggered = 0;
      let quiet = 0;
      fc.assert(
        fc.property(arbTimestamps, arbIntervals, fc.boolean(), (timestamps, intervals, repeat) => {
          const expected = modelTrigger(timestamps, intervals);
          if (expected === null) quiet += 1;
          else triggered += 1;

          expect(fpsTrigger(timestamps, intervals)).toEqual(expected);

          const driven = driveMonitor(timestamps, intervals, repeat);
          expect(driven.firedAt).toEqual(expected === null ? [] : [expected.frameIndex]);
          expect(driven.fired).toBe(expected !== null);
        }),
        { numRuns: NUM_RUNS },
      );
      expect(triggered).toBeGreaterThan(0);
      expect(quiet).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "the offer that follows a trigger is made at most once per Session",
    () => {
      fc.assert(
        fc.property(
          fc.constantFrom<StorageMode>("working", "throwing", "none"),
          fc.array(arbSessionOp, { maxLength: 12 }),
          (firstMode, ops) => {
            // A Session is a tab; a page is one load of it. Without a working storage only the
            // page remembers the offer.
            let mode = firstMode;
            let storage = tabStorage(mode);
            let offer = new ReducedDetailOffer(storage);
            let offeredInTab = false;
            let offeredInPage = false;
            let offersInTab = 0;
            for (const op of ops) {
              if (op.kind === "newTab") {
                mode = op.mode;
                storage = tabStorage(mode);
                offer = new ReducedDetailOffer(storage);
                offeredInTab = false;
                offeredInPage = false;
                offersInTab = 0;
              } else if (op.kind === "reload") {
                offer = new ReducedDetailOffer(storage);
                offeredInPage = false;
              } else {
                const ts: number[] = [];
                for (let t = 0; t < op.duration; t += op.step) ts.push(t);
                const intervals =
                  op.hidden === undefined
                    ? []
                    : [{ start: op.hidden.start, end: op.hidden.start + op.hidden.length }];
                const trigger = fpsTrigger(ts, intervals);
                expect(trigger).toEqual(modelTrigger(ts, intervals));
                if (trigger === null) continue;
                const remembered = offeredInPage || (mode === "working" && offeredInTab);
                expect(offer.offered).toBe(remembered);
                const shown = offer.tryOffer();
                expect(shown).toBe(!remembered);
                expect(offer.offered).toBe(true);
                if (shown) {
                  offersInTab += 1;
                  offeredInTab = true;
                  offeredInPage = true;
                }
                if (mode === "working") expect(offersInTab).toBeLessThanOrEqual(1);
              }
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    },
    TEST_TIMEOUT_MS,
  );
});
