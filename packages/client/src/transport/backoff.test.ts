import { describe, expect, it } from "vitest";
import { BACKOFF_CAP_MS, nextBackoff } from "./backoff.js";

const justBelowOne = () => 1 - Number.EPSILON;

describe("nextBackoff", () => {
  it("doubles from 500 ms and stops at the 30 s cap", () => {
    const schedule = [0, 1, 2, 3, 4, 5, 6, 7, 20, 2_000].map((a) => nextBackoff(a, () => 1));
    expect(schedule).toEqual([
      500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000,
    ]);
  });

  it("applies full jitter within the capped delay", () => {
    expect(nextBackoff(3, () => 0)).toBe(0);
    expect(nextBackoff(3, () => 0.5)).toBe(2_000);
    expect(nextBackoff(100, justBelowOne)).toBeLessThan(BACKOFF_CAP_MS);
  });

  it("never schedules a delay above 30 s, whatever the attempt and the random factor", () => {
    const factors = [0, 0.25, 0.5, 0.75, 1 - Number.EPSILON, 1];
    for (let attempt = 0; attempt <= 64; attempt += 1) {
      for (const factor of factors) {
        const delay = nextBackoff(attempt, () => factor);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(BACKOFF_CAP_MS);
      }
    }
  });

  it("treats a negative or non-finite attempt as 0 and clamps the random factor", () => {
    expect(nextBackoff(-3, () => 1)).toBe(500);
    expect(nextBackoff(Number.NaN, () => 1)).toBe(500);
    expect(nextBackoff(Number.POSITIVE_INFINITY, () => 1)).toBe(500);
    expect(nextBackoff(10, () => 7)).toBe(BACKOFF_CAP_MS);
    expect(nextBackoff(10, () => -1)).toBe(0);
    expect(nextBackoff(10, () => Number.NaN)).toBe(0);
  });
});
