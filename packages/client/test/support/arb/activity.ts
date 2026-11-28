// fast-check arbitraries for the activity-report schedule (access-and-audit tasks.md, task 11.4;
// design.md, Testing Strategy, Property 5).
//
// `arbActivityRun` draws one run of the Rackwalk_Client as the shell of `activity.ts` sees it: a
// start time, a sequence of User inputs and stray timer firings with the gaps between them, and
// the lateness of each timer that the schedule asks for. Gaps cluster around 0 and around the
// 60-second report interval, so ties and the boundary of the interval come up often. A stray timer
// is a timer event that the schedule did not ask for at that time, such as a timer that fires
// early or one left over after nothing is scheduled; `nextReport` must cope with both. Timer
// lateness is often 0, so many runs have every timer fire exactly on time.
import fc from "fast-check";

/** One generated event: a User input, or a stray timer firing, after a gap in milliseconds. */
export interface ActivityRunItem {
  readonly kind: "input" | "stray-timer";
  readonly gap: number;
  /** Where the scheduled timer is due at the same time as this item, whether this item goes first. */
  readonly beforeTimerOnTie: boolean;
}

export interface ActivityRun {
  readonly start: number;
  readonly items: readonly ActivityRunItem[];
  /** The lateness of the scheduled timers, used in turn; empty means every timer fires on time. */
  readonly timerDelays: readonly number[];
}

const INTERVAL = 60_000;

const arbGap: fc.Arbitrary<number> = fc.oneof(
  fc.constantFrom(0, 1, INTERVAL - 1, INTERVAL, INTERVAL + 1),
  fc.integer({ min: 0, max: 1_000 }),
  fc.integer({ min: INTERVAL - 1_000, max: INTERVAL + 1_000 }),
  fc.integer({ min: 0, max: 3 * INTERVAL }),
);

const arbItem: fc.Arbitrary<ActivityRunItem> = fc.record({
  kind: fc.oneof(
    { weight: 5, arbitrary: fc.constant<"input">("input") },
    { weight: 1, arbitrary: fc.constant<"stray-timer">("stray-timer") },
  ),
  gap: arbGap,
  beforeTimerOnTie: fc.boolean(),
});

const arbDelay: fc.Arbitrary<number> = fc.oneof(
  { weight: 3, arbitrary: fc.constant(0) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 5_000 }) },
);

/** A run with timers that may fire late. */
export const arbActivityRun: fc.Arbitrary<ActivityRun> = fc.record({
  start: fc.integer({ min: 0, max: 1_000_000 }),
  items: fc.array(arbItem, { minLength: 1, maxLength: 60 }),
  timerDelays: fc.oneof(fc.constant([]), fc.array(arbDelay, { minLength: 1, maxLength: 8 })),
});

/** A run whose timers all fire exactly when the schedule asks. */
export const arbOnTimeActivityRun: fc.Arbitrary<ActivityRun> = arbActivityRun.map((run) => ({
  ...run,
  timerDelays: [],
}));
