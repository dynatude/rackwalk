// fast-check arbitraries for drawing on demand (hall-polish tasks.md, task 16.3; design.md,
// Property 30). The events drive `FrameNeed` (`perf/frame-need.ts`) and `DetectorFeed`
// (`perf/detector-feed.ts`) the way the Hall_Renderer's frame loop does.
//
// A sequence is built from segments, each a run of refreshes with the side events before each
// refresh: idle spans (long gaps, no inputs), animations of each `Animation` kind (fast or slow
// frame durations, sometimes left running), hover-like runs (an input change before every
// refresh), single input changes, hidden-tab spans (with refreshes while hidden), and noise
// (overlapping animation starts and ends, repeated tab events). A segment may have a blinking
// Critical indicator, whose blink phase is `floor(t / 500) mod 2` at each refresh (1 blink per
// second, hall-view Requirement 3, criterion 5). A refresh is rarely dropped: wanted but not
// drawn.
//
// Times. Refresh timestamps rise strictly by the frame durations. The side events before a
// refresh lie strictly after the previous refresh and at or before the refresh itself, as
// `visibilitychange` and input events fall between two `requestAnimationFrame` callbacks.
//
// - `arbFrameEvents()`: any sequence.
// - `arbIdleFrameEvents()`: no continuous drawing: no animations, no dropped frames, and each
//   input change followed by a refresh without one (idle views, blink-only views, isolated
//   single input changes, hidden-tab spans).
// - `arbSlowContinuousFrameEvents()`: an idle prefix, then one animation drawn for more than
//   eleven seconds with every frame duration from 53 to 900 ms, so each second has fewer than 20
//   frames.
//
// Test support only: nothing under `src/` that is not a test imports this file.
import fc from "fast-check";
import type { Animation } from "../../../src/perf/frame-need.js";

/** Every `Animation` kind of Requirement 21, criterion 4. */
export const ANIMATIONS: readonly Animation[] = [
  "camera-move",
  "animated-move",
  "zoom",
  "arrival",
  "guided-walk",
  "change-pulse",
];

/** The half period of the Critical blink, in milliseconds. */
export const BLINK_HALF_PERIOD_MS = 500;

export type FrameEvent =
  /** One `requestAnimationFrame` callback; `blinkPhase` is `null` while nothing blinks. */
  | {
      readonly type: "refresh";
      readonly t: number;
      readonly blinkPhase: 0 | 1 | null;
      readonly dropped: boolean;
    }
  /** An input of Requirement 21, criterion 1 changed. */
  | { readonly type: "input"; readonly t: number }
  /** An animation started (`on`) or ended. */
  | {
      readonly type: "animation";
      readonly t: number;
      readonly animation: Animation;
      readonly on: boolean;
    }
  /** The tab became hidden or visible. */
  | { readonly type: "tab"; readonly t: number; readonly hidden: boolean };

type Side =
  | { readonly kind: "input" }
  | { readonly kind: "animation"; readonly animation: Animation; readonly on: boolean }
  | { readonly kind: "tab"; readonly hidden: boolean };

interface Step {
  readonly duration: number;
  readonly before: readonly Side[];
  readonly dropped: boolean;
}

interface Segment {
  readonly blinking: boolean;
  readonly steps: readonly Step[];
}

const ms = (min: number, max: number): fc.Arbitrary<number> =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

/** Frame durations at or above 30 frames per second. */
const fast = ms(4, 34);
/** Frame durations under 20 frames per second. */
const slow = ms(53, 900);
/** Gaps of an idle view, up to 4 seconds. */
const idleGap = ms(16, 4000);

const arbDropped = fc.oneof(
  { weight: 19, arbitrary: fc.constant(false) },
  { weight: 1, arbitrary: fc.constant(true) },
);
const arbAnimation = fc.constantFrom(...ANIMATIONS);
const arbSide: fc.Arbitrary<Side> = fc.oneof(
  fc.constant<Side>({ kind: "input" }),
  fc.record({ kind: fc.constant("animation" as const), animation: arbAnimation, on: fc.boolean() }),
  fc.record({ kind: fc.constant("tab" as const), hidden: fc.boolean() }),
);

const step = (
  duration: fc.Arbitrary<number>,
  before: readonly Side[],
  dropped: fc.Arbitrary<boolean>,
): fc.Arbitrary<Step> => fc.record({ duration, before: fc.constant(before), dropped });

const idleSteps = (dropped: fc.Arbitrary<boolean>): fc.Arbitrary<Step[]> =>
  fc.array(step(idleGap, [], dropped), { minLength: 1, maxLength: 15 });

/** One input change, then a refresh without one. */
const singleSteps = (dropped: fc.Arbitrary<boolean>): fc.Arbitrary<Step[]> =>
  fc.tuple(step(idleGap, [{ kind: "input" }], dropped), step(idleGap, [], dropped));

/** The tab hides, a few refreshes happen while hidden, and the tab shows again. */
const tabSteps = (dropped: fc.Arbitrary<boolean>): fc.Arbitrary<Step[]> =>
  fc
    .tuple(
      step(idleGap, [{ kind: "tab", hidden: true }], dropped),
      fc.array(step(idleGap, [], dropped), { maxLength: 3 }),
      step(idleGap, [{ kind: "tab", hidden: false }], dropped),
    )
    .map(([hide, hidden, show]) => [hide, ...hidden, show]);

const animationSteps: fc.Arbitrary<Step[]> = fc
  .record({
    animation: arbAnimation,
    durations: fc.constantFrom(fast, slow, fc.oneof(fast, slow)),
    ends: fc.oneof(
      { weight: 4, arbitrary: fc.constant(true) },
      { weight: 1, arbitrary: fc.constant(false) },
    ),
  })
  .chain(({ animation, durations, ends }) =>
    fc
      .tuple(
        step(durations, [{ kind: "animation", animation, on: true }], arbDropped),
        fc.array(
          fc.record({
            duration: durations,
            before: fc.oneof(
              { weight: 5, arbitrary: fc.constant<Side[]>([]) },
              { weight: 1, arbitrary: fc.constant<Side[]>([{ kind: "input" }]) },
            ),
            dropped: arbDropped,
          }),
          { maxLength: 250 },
        ),
        step(durations, ends ? [{ kind: "animation", animation, on: false }] : [], arbDropped),
      )
      .map(([start, middle, end]) => [start, ...middle, end]),
  );

const hoverSteps: fc.Arbitrary<Step[]> = fc
  .constantFrom(fast, slow)
  .chain((durations) =>
    fc.array(step(durations, [{ kind: "input" }], arbDropped), { minLength: 1, maxLength: 60 }),
  );

const noiseSteps: fc.Arbitrary<Step[]> = fc.array(
  fc.record({
    duration: fc.oneof(fast, slow, idleGap),
    before: fc.array(arbSide, { maxLength: 3 }),
    dropped: arbDropped,
  }),
  { minLength: 1, maxLength: 10 },
);

const segment = (steps: fc.Arbitrary<Step[]>): fc.Arbitrary<Segment> =>
  fc.record({ blinking: fc.boolean(), steps });

/** Lays the segments out on the clock from `start`. */
function toEvents(segments: readonly Segment[], start = 1000): FrameEvent[] {
  const events: FrameEvent[] = [];
  let previous = start;
  for (const { blinking, steps } of segments) {
    for (const { duration, before, dropped } of steps) {
      const t = previous + duration;
      before.forEach((side, i) => {
        // Strictly after the previous refresh, at or before this one.
        const at = previous + (duration * (i + 1)) / before.length;
        if (side.kind === "input") events.push({ type: "input", t: at });
        else if (side.kind === "animation") {
          events.push({ type: "animation", t: at, animation: side.animation, on: side.on });
        } else events.push({ type: "tab", t: at, hidden: side.hidden });
      });
      const blinkPhase = blinking ? ((Math.floor(t / BLINK_HALF_PERIOD_MS) % 2) as 0 | 1) : null;
      events.push({ type: "refresh", t, blinkPhase, dropped });
      previous = t;
    }
  }
  return events;
}

/** Any sequence of frame events. */
export function arbFrameEvents(): fc.Arbitrary<FrameEvent[]> {
  return fc
    .array(
      segment(
        fc.oneof(
          idleSteps(arbDropped),
          singleSteps(arbDropped),
          tabSteps(arbDropped),
          animationSteps,
          hoverSteps,
          noiseSteps,
        ),
      ),
      { maxLength: 10 },
    )
    .map((segments) => toEvents(segments));
}

const idleSegments = fc.array(
  segment(
    fc.oneof(
      idleSteps(fc.constant(false)),
      singleSteps(fc.constant(false)),
      tabSteps(fc.constant(false)),
    ),
  ),
  { maxLength: 10 },
);

/** Sequences without continuous drawing. */
export function arbIdleFrameEvents(): fc.Arbitrary<FrameEvent[]> {
  return idleSegments.map((segments) => toEvents(segments));
}

/** The least total of the slow animation's frame durations, in milliseconds. */
export const SLOW_RUN_MS = 11_000;

/**
 * An idle prefix, then one animation whose frame durations, each from 53 to 900 ms, total at
 * least `SLOW_RUN_MS`, ended or left running.
 */
export function arbSlowContinuousFrameEvents(): fc.Arbitrary<FrameEvent[]> {
  return fc
    .record({
      prefix: idleSegments,
      animation: arbAnimation,
      durations: fc.array(slow, { minLength: 1, maxLength: 40 }),
      blinking: fc.boolean(),
      ends: fc.boolean(),
    })
    .map(({ prefix, animation, durations, blinking, ends }) => {
      const steps: Step[] = [];
      let total = 0;
      for (let i = 0; total < SLOW_RUN_MS; i += 1) {
        const duration = durations[i % durations.length] as number;
        const before: Side[] = i === 0 ? [{ kind: "animation", animation, on: true }] : [];
        steps.push({ duration, before, dropped: false });
        total += duration;
      }
      if (ends) {
        steps.push({
          duration: 100,
          before: [{ kind: "animation", animation, on: false }],
          dropped: false,
        });
      }
      return toEvents([...prefix, { blinking, steps }]);
    });
}
