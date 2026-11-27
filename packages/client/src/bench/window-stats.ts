// The frame-rate statistics of the Benchmark_Walk (hall-view design.md, design choice 26 and
// "Performance: the Benchmark_Walk and the owed measurements"; tasks.md, task 19.1; Requirement 8,
// criterion 1). Pure: no `three`, no DOM, no clock.
//
// Visible time follows `../perf/fps-trigger.ts`: each hidden interval is half-open, [start, end),
// is cut out of the clock, and the visible time on either side is joined, so a hidden tab adds no
// frames and no time. Overlapping or touching intervals are merged; an interval whose start is not
// finite, or whose end is not above its start, is ignored. A frame counts when its timestamp is
// finite, is not below an earlier finite timestamp, and lies in no hidden interval.
//
// Warm-up. The first `warmupFrames` counted frames (30 by default) are left out. The last of them
// is the origin `o` of the measured time, so the first measured frame time is the interval from it
// to the first kept frame. With fewer counted frames than that there is nothing to measure.
//
// Windows. A window of length W (60 s by default) starting at visible time s holds the kept frames
// whose visible time lies in (s, s + W], and its average is their number over W in seconds. So
// frames every 25 ms from the origin give 40 frames per second in every window. A window is
// complete when s + W is at most the visible time of the last kept frame.
// - `windows` lists the back-to-back complete windows from the origin: [o, o + W), [o + W, o + 2W),
//   and so on.
// - `slowestWindow` is the complete window with the lowest average over every start s from o on,
//   which Requirement 8, criterion 1 bounds ("each period of 60 consecutive seconds"). The count is
//   piecewise constant in s and, between two frames, lowest when s is at the earlier frame, so
//   only the starts at the origin and at the kept frames need testing. Ties keep the earliest.
//
// Frame times are the visible-time intervals between consecutive kept frames, the first measured
// from the origin; the percentiles are nearest-rank. The longest time below 20 frames per second is
// the largest sum of consecutive frame times that are each longer than 1000 / 20 = 50 ms.
import type { HiddenInterval } from "../perf/fps-trigger.js";

/** The length of a measured window of visible time, in milliseconds (Req 8.1). */
export const BENCH_WINDOW_MS = 60_000;
/** The number of counted frames at the start that are left out (design choice 26). */
export const BENCH_WARMUP_FRAMES = 30;
/** The frame rate under which the longest low stretch is reported. */
export const BENCH_LOW_FPS = 20;
/** The frame-time percentiles that `windowStats` reports. */
export const BENCH_PERCENTILES = [50, 90, 95, 99] as const;

export interface WindowStatsOptions {
  windowMs?: number;
  warmupFrames?: number;
  lowFps?: number;
}

/** One window, in visible milliseconds from the origin. */
export interface WindowAverage {
  start: number;
  end: number;
  frames: number;
  fps: number;
}

export interface FrameTimeSummary {
  /** The nearest-rank percentile of the frame times, by percent: 50, 90, 95, 99. */
  percentiles: Record<(typeof BENCH_PERCENTILES)[number], number>;
  max: number;
  mean: number;
}

export interface WindowStats {
  /** The kept frames: counted frames after the warm-up. */
  frames: number;
  /** The visible time from the origin to the last kept frame, in milliseconds. */
  duration: number;
  /** The kept frames over `duration`, per second; 0 when `duration` is 0. */
  averageFps: number;
  windows: WindowAverage[];
  /** The complete window with the lowest average, or null when no window is complete. */
  slowestWindow: WindowAverage | null;
  /** Null when no frame was kept. */
  frameTimes: FrameTimeSummary | null;
  /** The longest stretch of consecutive frame times each above 1000 / lowFps ms, in milliseconds. */
  longestBelowLowFps: number;
}

/** Sorts the usable intervals and merges those that overlap or touch. */
function mergeIntervals(intervals: readonly HiddenInterval[]): HiddenInterval[] {
  const usable = intervals
    .filter((i) => Number.isFinite(i.start) && !Number.isNaN(i.end) && i.end > i.start)
    .map((i) => ({ start: i.start, end: i.end }))
    .sort((a, b) => a.start - b.start);
  const merged: HiddenInterval[] = [];
  for (const interval of usable) {
    const last = merged[merged.length - 1];
    if (last !== undefined && interval.start <= last.end)
      last.end = Math.max(last.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

/** The visible times of the counted frames, in order (see the file header). */
export function visibleFrameTimes(
  timestamps: readonly number[],
  hidden: readonly HiddenInterval[],
): number[] {
  const intervals = mergeIntervals(hidden);
  const out: number[] = [];
  let last = Number.NEGATIVE_INFINITY;
  let next = 0;
  let hiddenBefore = 0;
  for (const t of timestamps) {
    if (!Number.isFinite(t) || t < last) continue;
    last = t;
    // Every interval that ended at or before t lies wholly before the frame.
    for (let i = intervals[next]; i !== undefined && i.end <= t; i = intervals[next]) {
      hiddenBefore += i.end - i.start;
      next += 1;
    }
    const current = intervals[next];
    if (current !== undefined && current.start <= t) continue;
    out.push(t - hiddenBefore);
  }
  return out;
}

function percentile(sorted: readonly number[], percent: number): number {
  const rank = Math.max(1, Math.ceil((percent / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1] ?? 0;
}

/**
 * Counts the kept frames (from index 1 of `kept`) in (start, start + windowMs], for starts given in
 * rising order, with two pointers that only move forward.
 */
function windowCounter(kept: readonly number[], windowMs: number): (start: number) => number {
  let lo = 1;
  let hi = 1;
  return (start) => {
    while (lo < kept.length && (kept[lo] as number) <= start) lo++;
    while (hi < kept.length && (kept[hi] as number) <= start + windowMs) hi++;
    return hi - lo;
  };
}

function windowAt(start: number, windowMs: number, frames: number): WindowAverage {
  return { start, end: start + windowMs, frames, fps: frames / (windowMs / 1000) };
}

/** The statistics of one Benchmark_Walk recording; see the file header. */
export function windowStats(
  timestamps: readonly number[],
  hidden: readonly HiddenInterval[] = [],
  options: WindowStatsOptions = {},
): WindowStats {
  const windowMs = options.windowMs ?? BENCH_WINDOW_MS;
  const warmup = Math.max(1, options.warmupFrames ?? BENCH_WARMUP_FRAMES);
  const lowFrameTime = 1000 / (options.lowFps ?? BENCH_LOW_FPS);
  const visible = visibleFrameTimes(timestamps, hidden);
  const origin = visible[warmup - 1];
  const empty: WindowStats = {
    frames: 0,
    duration: 0,
    averageFps: 0,
    windows: [],
    slowestWindow: null,
    frameTimes: null,
    longestBelowLowFps: 0,
  };
  if (origin === undefined) return empty;
  // Times relative to the origin; kept[0] is the origin itself, which is not a kept frame.
  const kept = visible.slice(warmup - 1).map((v) => v - origin);
  const frames = kept.length - 1;
  const duration = kept[kept.length - 1] ?? 0;
  if (frames === 0) return empty;

  // Frame times and the longest low stretch.
  const frameTimes: number[] = [];
  let run = 0;
  let longest = 0;
  for (let k = 1; k < kept.length; k++) {
    const dt = (kept[k] as number) - (kept[k - 1] as number);
    frameTimes.push(dt);
    run = dt > lowFrameTime ? run + dt : 0;
    longest = Math.max(longest, run);
  }
  const sorted = [...frameTimes].sort((a, b) => a - b);
  const sum = frameTimes.reduce((a, b) => a + b, 0);

  const sliding = windowCounter(kept, windowMs);
  let slowest: WindowAverage | null = null;
  for (let k = 0; k < kept.length; k++) {
    const start = kept[k] as number;
    if (start + windowMs > duration) break;
    const window = windowAt(start, windowMs, sliding(start));
    if (slowest === null || window.fps < slowest.fps) slowest = window;
  }
  const backToBack = windowCounter(kept, windowMs);
  const windows: WindowAverage[] = [];
  for (let start = 0; start + windowMs <= duration; start += windowMs) {
    windows.push(windowAt(start, windowMs, backToBack(start)));
  }

  const percentiles = Object.fromEntries(
    BENCH_PERCENTILES.map((p) => [p, percentile(sorted, p)]),
  ) as FrameTimeSummary["percentiles"];
  return {
    frames,
    duration,
    averageFps: duration > 0 ? frames / (duration / 1000) : 0,
    windows,
    slowestWindow: slowest,
    frameTimes: { percentiles, max: sorted[sorted.length - 1] ?? 0, mean: sum / frameTimes.length },
    longestBelowLowFps: longest,
  };
}
