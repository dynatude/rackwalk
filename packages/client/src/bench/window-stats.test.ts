// Unit tests of the Benchmark_Walk window statistics (hall-view tasks.md, task 19.2; design choice
// 26; Requirement 8, criterion 1): the known averages for synthetic timestamps, without the
// warm-up and without the hidden time.
import { describe, expect, it } from "vitest";
import { BENCH_WARMUP_FRAMES, visibleFrameTimes, windowStats } from "./window-stats.js";

/** Timestamps from `start`: for each run [dt, count], `count` more frames `dt` ms apart. */
function frames(start: number, runs: readonly (readonly [number, number])[]): number[] {
  const out = [start];
  let t = start;
  for (const [dt, count] of runs) {
    for (let i = 0; i < count; i++) {
      t += dt;
      out.push(t);
    }
  }
  return out;
}

/** The default warm-up: 30 frames 10 ms apart, the last of them, at 290 ms, the origin. */
const WARMUP = [10, BENCH_WARMUP_FRAMES - 1] as const;

describe("windowStats", () => {
  it("gives the average of each back-to-back 60 s window and the slowest", () => {
    // 50 fps for 60 s, then 25 fps for 60 s.
    const stats = windowStats(frames(0, [WARMUP, [20, 3000], [40, 1500]]));
    expect(stats.frames).toBe(4500);
    expect(stats.duration).toBe(120_000);
    expect(stats.averageFps).toBe(37.5);
    expect(stats.windows).toEqual([
      { start: 0, end: 60_000, frames: 3000, fps: 50 },
      { start: 60_000, end: 120_000, frames: 1500, fps: 25 },
    ]);
    // Ties keep the earliest start: (59 980, 119 980] also holds 1500 frames.
    expect(stats.slowestWindow).toEqual({ start: 59_980, end: 119_980, frames: 1500, fps: 25 });
  });

  it("finds a slow stretch that straddles two back-to-back windows", () => {
    // 40 fps, with 10 s at 10 fps from 55 s to 65 s, for 150 s in all.
    const stats = windowStats(frames(0, [WARMUP, [25, 2200], [100, 100], [25, 3400]]));
    expect(stats.frames).toBe(5700);
    expect(stats.averageFps).toBe(38);
    expect(stats.windows.map((w) => w.fps)).toEqual([37.5, 37.5]);
    const slowest = stats.slowestWindow;
    expect(slowest?.fps).toBe(35);
    expect(slowest?.start).toBeLessThanOrEqual(55_000);
    expect(slowest?.end).toBeGreaterThanOrEqual(64_900);
    expect(stats.frameTimes?.percentiles).toEqual({ 50: 25, 90: 25, 95: 25, 99: 100 });
    expect(stats.frameTimes?.max).toBe(100);
    expect(stats.frameTimes?.mean).toBeCloseTo(150_000 / 5700, 9);
    expect(stats.longestBelowLowFps).toBe(10_000);
  });

  it("gives nearest-rank percentiles of the frame times", () => {
    const stats = windowStats([0, 40, 50, 80, 100], [], { warmupFrames: 1 });
    expect(stats.frameTimes).toEqual({
      percentiles: { 50: 20, 90: 40, 95: 40, 99: 40 },
      max: 40,
      mean: 25,
    });
  });

  it("leaves out the first 30 frames", () => {
    const timestamps = frames(0, [
      [500, BENCH_WARMUP_FRAMES - 1],
      [25, 2400],
    ]);
    const stats = windowStats(timestamps);
    expect(stats.frames).toBe(2400);
    expect(stats.duration).toBe(60_000);
    expect(stats.windows.map((w) => w.fps)).toEqual([40]);
    expect(stats.frameTimes?.max).toBe(25);
    expect(stats.longestBelowLowFps).toBe(0);
    // Without the warm-up, the 500 ms frames count.
    const all = windowStats(timestamps, [], { warmupFrames: 1 });
    expect(all.frames).toBe(2400 + BENCH_WARMUP_FRAMES - 1);
    expect(all.frameTimes?.max).toBe(500);
    expect(all.longestBelowLowFps).toBe(500 * (BENCH_WARMUP_FRAMES - 1));
  });

  it("measures nothing with no frame after the warm-up", () => {
    const empty = {
      frames: 0,
      duration: 0,
      averageFps: 0,
      windows: [],
      slowestWindow: null,
      frameTimes: null,
      longestBelowLowFps: 0,
    };
    expect(windowStats([])).toEqual(empty);
    expect(windowStats(frames(0, [[10, BENCH_WARMUP_FRAMES - 2]]))).toEqual(empty);
    expect(windowStats(frames(0, [WARMUP]))).toEqual(empty);
  });

  it("has no complete window under a minute of visible time", () => {
    const stats = windowStats(frames(0, [WARMUP, [25, 1200]]));
    expect(stats.averageFps).toBe(40);
    expect(stats.windows).toEqual([]);
    expect(stats.slowestWindow).toBeNull();
  });

  it("cuts out the hidden time and the frames stamped in it", () => {
    // 40 fps for 130 s from the origin at 290 ms; hidden for [60 315, 70 315), so 400 frames drop.
    const timestamps = frames(0, [WARMUP, [25, 5200]]);
    const stats = windowStats(timestamps, [{ start: 60_315, end: 70_315 }]);
    expect(stats.frames).toBe(4800);
    expect(stats.duration).toBe(120_000);
    expect(stats.windows.map((w) => w.fps)).toEqual([40, 40]);
    expect(stats.slowestWindow?.fps).toBe(40);
    expect(stats.frameTimes?.max).toBe(25);
    expect(stats.longestBelowLowFps).toBe(0);
  });

  it("joins the visible time across a hidden gap without frames", () => {
    const timestamps = [
      ...frames(0, [WARMUP, [25, 2400]]),
      ...frames(60_290 + 30_000 + 25, [[25, 2399]]),
    ];
    const stats = windowStats(timestamps, [{ start: 60_300, end: 90_300 }]);
    expect(stats.duration).toBe(120_000);
    expect(stats.windows.map((w) => w.fps)).toEqual([40, 40]);
    expect(stats.frameTimes?.max).toBe(25);
    expect(stats.longestBelowLowFps).toBe(0);
  });

  it("follows the window length and the low frame rate of the options", () => {
    const timestamps = frames(0, [WARMUP, [25, 1200]]);
    const stats = windowStats(timestamps, [], { windowMs: 10_000, lowFps: 50 });
    expect(stats.windows.map((w) => w.fps)).toEqual([40, 40, 40]);
    expect(stats.slowestWindow?.fps).toBe(40);
    // Every 25 ms frame is longer than 1000 / 50 = 20 ms.
    expect(stats.longestBelowLowFps).toBe(30_000);
  });
});

describe("visibleFrameTimes", () => {
  const ts = [0, 10, 20, 30, 40];

  it("drops the frames in a half-open hidden interval and shifts the later ones", () => {
    expect(visibleFrameTimes(ts, [{ start: 10, end: 30 }])).toEqual([0, 10, 20]);
  });

  it("merges overlapping and touching intervals and sorts them", () => {
    expect(
      visibleFrameTimes(ts, [
        { start: 15, end: 30 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([0, 10, 20]);
    expect(
      visibleFrameTimes(ts, [
        { start: 20, end: 30 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([0, 10, 20]);
    expect(
      visibleFrameTimes(ts, [
        { start: 30, end: 35 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([0, 10, 25]);
  });

  it("ignores unusable intervals and treats an open one as hidden to the end", () => {
    expect(
      visibleFrameTimes(ts, [
        { start: Number.NaN, end: 20 },
        { start: 15, end: Number.NaN },
        { start: 25, end: 25 },
        { start: 35, end: 30 },
      ]),
    ).toEqual(ts);
    expect(visibleFrameTimes(ts, [{ start: 25, end: Number.POSITIVE_INFINITY }])).toEqual([
      0, 10, 20,
    ]);
  });

  it("skips timestamps that are not finite or that go back in time", () => {
    expect(visibleFrameTimes([0, Number.NaN, 10, 5, Number.POSITIVE_INFINITY, 20], [])).toEqual([
      0, 10, 20,
    ]);
  });
});
