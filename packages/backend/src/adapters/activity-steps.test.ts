import type { RawActivity } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  percentStep,
  stepActivity,
  stepActivityValues,
  stepPercent,
  stepTraffic,
  trafficStep,
} from "./activity-steps.js";

describe("percentStep and trafficStep", () => {
  it("rounds a percentage down to a multiple of 10 within 0 to 100", () => {
    expect(percentStep(0)).toBe(0);
    expect(percentStep(9.99)).toBe(0);
    expect(percentStep(10)).toBe(10);
    expect(percentStep(99.9)).toBe(90);
    expect(percentStep(100)).toBe(100);
    expect(percentStep(140)).toBe(100);
  });

  it("gives the power of ten at or below the traffic, 0 below 1,000", () => {
    expect(trafficStep(0)).toBe(0);
    expect(trafficStep(999)).toBe(0);
    expect(trafficStep(1000)).toBe(1000);
    expect(trafficStep(9999)).toBe(1000);
    expect(trafficStep(1e6)).toBe(1e6);
    expect(trafficStep(1e11)).toBe(1e11);
    expect(trafficStep(5e14)).toBe(1e11);
  });
});

describe("stepPercent", () => {
  it("reports the step at once with no previous value", () => {
    expect(stepPercent(undefined, 47)).toBe(40);
  });

  it("rises only 2 points past the upper boundary", () => {
    expect(stepPercent(40, 51.9)).toBe(40);
    expect(stepPercent(40, 52)).toBe(50);
    expect(stepPercent(40, 87)).toBe(80);
  });

  it("falls only 2 points past the lower boundary", () => {
    expect(stepPercent(40, 38.1)).toBe(40);
    expect(stepPercent(40, 38)).toBe(30);
    expect(stepPercent(40, 3)).toBe(0);
  });

  it("keeps the previous value for a measurement that is not a number", () => {
    expect(stepPercent(40, Number.NaN)).toBe(40);
    expect(stepPercent(40, Number.POSITIVE_INFINITY)).toBe(40);
    expect(stepPercent(undefined, Number.NaN)).toBeUndefined();
  });

  it("counts a negative measurement as 0", () => {
    expect(stepPercent(undefined, -5)).toBe(0);
    expect(stepPercent(10, -5)).toBe(0);
    expect(stepPercent(0, -5)).toBe(0);
  });
});

describe("stepTraffic", () => {
  it("reports 0 for no traffic", () => {
    expect(stepTraffic(undefined, 0)).toBe(0);
    expect(stepTraffic(1000, 0)).toBe(0);
  });

  it("rises only 20 percent past the upper boundary", () => {
    expect(stepTraffic(0, 1199)).toBe(0);
    expect(stepTraffic(0, 1200)).toBe(1000);
    expect(stepTraffic(1e6, 1.19e7)).toBe(1e6);
    expect(stepTraffic(1e6, 1.2e7)).toBe(1e7);
    expect(stepTraffic(1e10, 1e15)).toBe(1e11);
  });

  it("falls only 20 percent past the lower boundary", () => {
    expect(stepTraffic(1e6, 8.01e5)).toBe(1e6);
    expect(stepTraffic(1e6, 8e5)).toBe(1e5);
    expect(stepTraffic(1000, 801)).toBe(1000);
    expect(stepTraffic(1000, 800)).toBe(0);
  });

  it("keeps the previous value for NaN and counts negative traffic as 0", () => {
    expect(stepTraffic(1e6, Number.NaN)).toBe(1e6);
    expect(stepTraffic(undefined, Number.NaN)).toBeUndefined();
    expect(stepTraffic(undefined, -1)).toBe(0);
    expect(stepTraffic(1000, -1)).toBe(0);
  });
});

describe("stepActivityValues and stepActivity", () => {
  it("steps each field by its kind and leaves unmeasured fields absent", () => {
    const stepped = stepActivityValues(
      { cpuUtilization: 51, networkInBitsPerSecond: 51_000, networkOutBitsPerSecond: Number.NaN },
      { cpuUtilization: 40, networkInBitsPerSecond: 10_000, memoryUtilization: 70 },
    );
    expect(stepped).toEqual({ cpuUtilization: 40, networkInBitsPerSecond: 10_000 });
  });

  it("steps the values of a RawActivity", () => {
    const raw = {
      category: "component",
      kind: "virtual-interface",
      providerId: "eni-1",
      values: { trafficInBitsPerSecond: 2.5e9, trafficOutBitsPerSecond: 0 },
    } as RawActivity;
    expect(stepActivity(raw, undefined)).toEqual({
      trafficInBitsPerSecond: 1e9,
      trafficOutBitsPerSecond: 0,
    });
  });
});
