// Feature: access-and-audit, Property 5: The activity-report schedule follows every input within a
// minute and never reports twice within a minute.
// For all sequences of input and timer events with their times, the reports that `nextReport`
// produces satisfy: every input is followed by a report at most 60 seconds later, and no two
// reports are closer than 60 seconds.
//
// **Validates: Requirements 1.12**
//
// The test drives `nextReport` as the shell of `activity.ts` does. It keeps one timer: a step with
// a non-null `schedule` replaces the timer with one due at that time, and a step that leaves
// `state.scheduledAt` null clears it. Each timer fires at its due time plus a generated lateness,
// which models a browser that runs a timer late; stray timer events, which the schedule did not ask
// for, are mixed in at generated times. Events reach `nextReport` in time order, and the generated
// order decides ties between an input and a timer. A report sent by a timer may come late by that
// timer's lateness, so the first check reads: the first report after each input is due at most 60
// seconds after the input, and comes at most that late. Runs whose timers fire on time check the
// plain 60 seconds. The test counts reports sent at once, reports sent by a timer, and late ones,
// so the property cannot pass on runs that never schedule a report.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ActivityRun,
  arbActivityRun,
  arbOnTimeActivityRun,
} from "../../test/support/arb/activity.js";
import {
  ACTIVITY_REPORT_INTERVAL_MS,
  type ActivityEvent,
  type ActivityState,
  INITIAL_ACTIVITY_STATE,
  nextReport,
} from "./activity.js";

const NUM_RUNS = 300;

type LogEntry =
  | { readonly type: "input"; readonly at: number }
  | {
      readonly type: "report";
      readonly at: number;
      readonly lateness: number;
      readonly cause: ActivityEvent["kind"];
    };

interface Simulation {
  readonly log: readonly LogEntry[];
  readonly finalState: ActivityState;
  readonly timerLeft: boolean;
  readonly maxDelay: number;
}

/** Runs the schedule over one generated run, as the shell would (file comment). */
function simulate(run: ActivityRun): Simulation {
  const log: LogEntry[] = [];
  let state: ActivityState = INITIAL_ACTIVITY_STATE;
  let timer: number | null = null;
  let delayIndex = 0;
  let clock = run.start;
  const maxDelay = run.timerDelays.reduce((a, b) => Math.max(a, b), 0);

  function nextDelay(): number {
    if (run.timerDelays.length === 0) return 0;
    const delay = run.timerDelays[delayIndex % run.timerDelays.length] ?? 0;
    delayIndex += 1;
    return delay;
  }

  function apply(event: ActivityEvent): void {
    expect(event.at).toBeGreaterThanOrEqual(clock);
    clock = event.at;
    if (event.kind === "input") log.push({ type: "input", at: event.at });
    const before = state;
    const step = nextReport(state, event);
    state = step.state;
    if (step.schedule !== null) {
      timer = step.schedule + nextDelay();
    } else if (state.scheduledAt === null) {
      timer = null;
    }
    if (step.sendNow) {
      const lateness =
        event.kind === "timer" && before.scheduledAt !== null ? event.at - before.scheduledAt : 0;
      log.push({ type: "report", at: event.at, lateness, cause: event.kind });
    }
  }

  function fireTimer(): void {
    const at = timer as number;
    timer = null;
    apply({ kind: "timer", at });
  }

  let t = run.start;
  for (const item of run.items) {
    t += item.gap;
    while (timer !== null && (timer < t || (timer === t && !item.beforeTimerOnTie))) {
      fireTimer();
    }
    apply(item.kind === "input" ? { kind: "input", at: t } : { kind: "timer", at: t });
  }
  // Let the last scheduled report go out; each firing at or after its due time sends and clears.
  for (let guard = 0; timer !== null; guard += 1) {
    expect(guard).toBeLessThan(10);
    fireTimer();
  }
  return { log, finalState: state, timerLeft: timer !== null, maxDelay };
}

interface Counts {
  immediate: number;
  byTimer: number;
  late: number;
}

function checkRun(sim: Simulation, counts: Counts): void {
  const { log } = sim;
  // Every input is followed by a report due at most 60 seconds after it.
  for (let i = 0; i < log.length; i += 1) {
    const entry = log[i];
    if (entry?.type !== "input") continue;
    const report = log.slice(i + 1).find((e) => e.type === "report");
    expect(report, `no report after the input at ${entry.at}`).toBeDefined();
    if (report?.type !== "report") continue;
    expect(report.lateness).toBeGreaterThanOrEqual(0);
    expect(report.lateness).toBeLessThanOrEqual(sim.maxDelay);
    expect(report.at - entry.at).toBeLessThanOrEqual(ACTIVITY_REPORT_INTERVAL_MS + report.lateness);
  }
  // No two reports are closer than 60 seconds.
  const reports = log.filter((e) => e.type === "report");
  for (let i = 1; i < reports.length; i += 1) {
    const previous = reports[i - 1];
    const current = reports[i];
    if (previous === undefined || current === undefined) continue;
    expect(current.at - previous.at).toBeGreaterThanOrEqual(ACTIVITY_REPORT_INTERVAL_MS);
  }
  // Nothing is left pending once the last report is out.
  expect(sim.timerLeft).toBe(false);
  expect(sim.finalState.scheduledAt).toBeNull();

  for (const report of reports) {
    if (report.type !== "report") continue;
    if (report.cause === "input") counts.immediate += 1;
    else counts.byTimer += 1;
    if (report.lateness > 0) counts.late += 1;
  }
}

describe("Feature: access-and-audit, Property 5: The activity-report schedule follows every input within a minute and never reports twice within a minute", () => {
  it("reports within 60 seconds of every input and never twice within 60 seconds, with timers on time", () => {
    const counts: Counts = { immediate: 0, byTimer: 0, late: 0 };
    fc.assert(
      fc.property(arbOnTimeActivityRun, (run) => {
        const sim = simulate(run);
        expect(sim.maxDelay).toBe(0);
        checkRun(sim, counts);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(counts.immediate).toBeGreaterThan(0);
    expect(counts.byTimer).toBeGreaterThan(0);
    expect(counts.late).toBe(0);
  });

  it("keeps both bounds, up to the lateness of the timer, when timers fire late", () => {
    const counts: Counts = { immediate: 0, byTimer: 0, late: 0 };
    fc.assert(
      fc.property(arbActivityRun, (run) => {
        checkRun(simulate(run), counts);
      }),
      { numRuns: NUM_RUNS },
    );
    expect(counts.immediate).toBeGreaterThan(0);
    expect(counts.byTimer).toBeGreaterThan(0);
    expect(counts.late).toBeGreaterThan(0);
  });
});
