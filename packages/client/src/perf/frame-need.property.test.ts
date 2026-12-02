// Feature: hall-polish, Property 30: On-demand drawing never starves the blink nor the idle view.
//
// For all sequences of refreshes with timestamps, input changes of Requirement 21, criterion 1,
// starts and ends of the running animations of criterion 4, Critical blink phases, tab visibility
// changes, and drawn frames, `FrameNeed` wants a frame at a refresh exactly when an input changed
// since the last drawn frame, an animation runs, or the blink phase changed; `DetectorFeed` feeds
// `FpsMonitor` exactly the frames drawn at continuous refreshes in a visible tab, calling `hide`
// when the first of the two hidden causes begins and `show` only when both have ended; a sequence
// without continuous drawing never triggers the low-frame-rate offer; and the offer triggers
// exactly where `fpsTrigger` triggers over the continuous frames with every span without
// continuous drawing or with a hidden tab as a hidden interval.
//
// **Validates: Requirements 21.1, 21.2, 21.3, 21.4, 21.5, 21.6**
//
// The driver plays the Hall_Renderer's frame loop (design.md, Architecture, "The frame loop becomes
// on-demand"): each input change calls `markDirty`; each animation start and end calls
// `setAnimating` and `markDirty`, as the renderer does; each refresh passes whether the blink phase
// differs from the one last drawn, draws a wanted frame unless the event drops it, calls `tookFrame`
// after a drawn frame, and hands the refresh to `DetectorFeed`. Beside it runs an independent
// model of the same rules, which gives the expected answers, monitor calls, and hidden intervals.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbFrameEvents,
  arbIdleFrameEvents,
  arbSlowContinuousFrameEvents,
  type FrameEvent,
} from "../../test/support/arb/frame-events.js";
import { DetectorFeed } from "./detector-feed.js";
import { FpsMonitor, fpsTrigger, type HiddenInterval } from "./fps-trigger.js";
import { type Animation, FrameNeed } from "./frame-need.js";

type Call = { readonly kind: "hide" | "show" | "frame"; readonly t: number };

/** A real `FpsMonitor` that records each call it receives. */
class RecordingMonitor extends FpsMonitor {
  readonly calls: Call[] = [];
  override hide(t: number): void {
    this.calls.push({ kind: "hide", t });
    super.hide(t);
  }
  override show(t: number): void {
    this.calls.push({ kind: "show", t });
    super.show(t);
  }
  override frame(t: number): boolean {
    this.calls.push({ kind: "frame", t });
    return super.frame(t);
  }
}

interface RunResult {
  readonly continuousRefreshes: number;
  readonly fed: readonly number[];
  /** The indices in `fed` of the frames at which the offer triggered. */
  readonly triggers: readonly number[];
  readonly blinkFrames: number;
}

function fail(message: string, t: number): never {
  throw new Error(`${message} at t=${t}`);
}

function run(events: readonly FrameEvent[]): RunResult {
  const need = new FrameNeed();
  const monitor = new RecordingMonitor();
  const feed = new DetectorFeed(monitor);

  // The model.
  const running = new Set<Animation>();
  let changedSinceDrawn = false;
  let dirtyAtPrevious = false;
  let lastDrawnPhase: 0 | 1 | null = null;
  let tabHidden = false;
  let started = false;
  let continuousNow = false;
  let combinedHidden = false;
  let hiddenSince: number | null = null;
  const expectedCalls: Call[] = [];
  const hidden: HiddenInterval[] = [];
  const fed: number[] = [];
  const triggers: number[] = [];
  let continuousRefreshes = 0;
  let blinkFrames = 0;

  const sync = (t: number): void => {
    const h = tabHidden || (started && !continuousNow);
    if (h && !combinedHidden) {
      expectedCalls.push({ kind: "hide", t });
      hiddenSince = t;
    } else if (!h && combinedHidden) {
      expectedCalls.push({ kind: "show", t });
      hidden.push({ start: hiddenSince as number, end: t });
      hiddenSince = null;
    }
    combinedHidden = h;
  };

  for (const e of events) {
    switch (e.type) {
      case "input":
        need.markDirty();
        changedSinceDrawn = true;
        break;
      case "animation":
        need.setAnimating(e.animation, e.on);
        need.markDirty();
        if (e.on) running.add(e.animation);
        else running.delete(e.animation);
        changedSinceDrawn = true;
        break;
      case "tab":
        feed.tabHidden(e.t, e.hidden);
        tabHidden = e.hidden;
        sync(e.t);
        break;
      case "refresh": {
        const blinkChanged = e.blinkPhase !== null && e.blinkPhase !== lastDrawnPhase;
        const answer = need.refresh(blinkChanged);
        const wanted = changedSinceDrawn || running.size > 0 || blinkChanged;
        const continuous = running.size > 0 || (changedSinceDrawn && dirtyAtPrevious);
        if (answer.wanted !== wanted) fail(`wanted ${answer.wanted}, expected ${wanted}`, e.t);
        if (answer.continuous !== continuous) {
          fail(`continuous ${answer.continuous}, expected ${continuous}`, e.t);
        }
        dirtyAtPrevious = changedSinceDrawn;
        const drawn = answer.wanted && !e.dropped;
        if (drawn) {
          need.tookFrame();
          changedSinceDrawn = false;
          if (blinkChanged) blinkFrames += 1;
          lastDrawnPhase = e.blinkPhase;
        }
        if (continuous) continuousRefreshes += 1;
        started = true;
        continuousNow = continuous;
        sync(e.t);
        const triggered = feed.refresh(e.t, answer, drawn);
        if (drawn && continuous && !tabHidden) {
          expectedCalls.push({ kind: "frame", t: e.t });
          fed.push(e.t);
          if (triggered) triggers.push(fed.length - 1);
        } else if (triggered) {
          fail("the offer triggered at a frame not fed to the monitor", e.t);
        }
        break;
      }
    }
  }
  if (hiddenSince !== null) hidden.push({ start: hiddenSince, end: Number.POSITIVE_INFINITY });

  expect(monitor.calls).toEqual(expectedCalls);
  const reference = fpsTrigger(fed, hidden);
  expect(triggers).toEqual(reference === null ? [] : [reference.frameIndex]);
  return { continuousRefreshes, fed, triggers, blinkFrames };
}

describe("Feature: hall-polish, Property 30: On-demand drawing never starves the blink nor the idle view", () => {
  it("wants frames exactly as the rules say and triggers exactly where fpsTrigger does over the continuous frames", () => {
    let triggered = 0;
    let continuous = 0;
    fc.assert(
      fc.property(arbFrameEvents(), (events) => {
        const result = run(events);
        if (result.triggers.length > 0) triggered += 1;
        if (result.continuousRefreshes > 0) continuous += 1;
        if (result.continuousRefreshes === 0) expect(result.triggers).toEqual([]);
      }),
      { numRuns: 100 },
    );
    expect(continuous).toBeGreaterThan(0);
    expect(triggered).toBeGreaterThan(0);
  });

  it("never triggers the offer for an idle view, blink-only frames, or isolated input changes", () => {
    let blinkFrames = 0;
    fc.assert(
      fc.property(arbIdleFrameEvents(), (events) => {
        const result = run(events);
        expect(result.continuousRefreshes).toBe(0);
        expect(result.fed).toEqual([]);
        expect(result.triggers).toEqual([]);
        blinkFrames += result.blinkFrames;
      }),
      { numRuns: 100 },
    );
    expect(blinkFrames).toBeGreaterThan(0);
  });

  it("triggers the offer once after ten seconds of continuous drawing under 20 frames per second", () => {
    fc.assert(
      fc.property(arbSlowContinuousFrameEvents(), (events) => {
        expect(run(events).triggers).toHaveLength(1);
      }),
      { numRuns: 100 },
    );
  });
});
