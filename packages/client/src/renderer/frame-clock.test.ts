import { describe, expect, it } from "vitest";
import { FrameClock } from "./frame-clock.js";

describe("FrameClock", () => {
  it("counts time from the first frame", () => {
    const clock = new FrameClock();
    expect(clock.frame(5000)).toEqual({ time: 0, delta: 0 });
    expect(clock.frame(5016)).toEqual({ time: 16, delta: 16 });
    expect(clock.frame(5050)).toEqual({ time: 50, delta: 34 });
  });

  it("pauses while the tab is hidden and resumes where it stopped", () => {
    const clock = new FrameClock();
    clock.frame(0);
    clock.frame(100);
    clock.hide(120);
    expect(clock.hidden).toBe(true);
    expect(clock.frame(500)).toBeNull();
    clock.show(10_120);
    expect(clock.hidden).toBe(false);
    expect(clock.frame(10_130)).toEqual({ time: 130, delta: 30 });
  });

  it("ignores repeated hide or show events and time before the first frame", () => {
    const clock = new FrameClock();
    clock.show(10);
    clock.hide(0);
    clock.hide(50);
    clock.show(1000);
    expect(clock.frame(2000)).toEqual({ time: 0, delta: 0 });
    expect(clock.frame(2100)).toEqual({ time: 100, delta: 100 });
  });

  it("skips frames whose timestamps are not finite or run backwards", () => {
    const clock = new FrameClock();
    clock.frame(100);
    expect(clock.frame(Number.NaN)).toBeNull();
    expect(clock.frame(50)).toBeNull();
    expect(clock.frame(116)).toEqual({ time: 16, delta: 16 });
  });
});
