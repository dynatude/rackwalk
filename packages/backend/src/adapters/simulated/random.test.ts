import type { RandomSource } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { createRandomSource } from "./random.js";

function draws(random: RandomSource, count = 20): number[] {
  return Array.from({ length: count }, () => random.integer(0, 1_000_000));
}

describe("createRandomSource", () => {
  it("gives the same numbers for the same seed and different numbers for another seed", () => {
    expect(draws(createRandomSource(42))).toEqual(draws(createRandomSource(42)));
    expect(draws(createRandomSource(42))).not.toEqual(draws(createRandomSource(43)));
  });

  it("gives forks that depend on the seed and the label only, not on earlier draws", () => {
    const drawn = createRandomSource(7);
    draws(drawn, 50);
    drawn.fork("other").integer(0, 10);
    expect(draws(drawn.fork("region:a"))).toEqual(draws(createRandomSource(7).fork("region:a")));
  });

  it("gives different streams to different labels and to the parent", () => {
    const root = createRandomSource(7);
    const parent = draws(createRandomSource(7));
    const a = draws(root.fork("a"));
    const b = draws(root.fork("b"));
    expect(a).not.toEqual(b);
    expect(a).not.toEqual(parent);
    expect(draws(root.fork("a").fork("a"))).not.toEqual(a);
  });

  it("draws whole numbers within both bounds and fractions from 0 to below 1", () => {
    const random = createRandomSource(0);
    const seen = new Set<number>();
    for (let index = 0; index < 300; index += 1) {
      const value = random.integer(3, 5);
      expect(Number.isInteger(value)).toBe(true);
      seen.add(value);
      const fraction = random.fraction();
      expect(fraction).toBeGreaterThanOrEqual(0);
      expect(fraction).toBeLessThan(1);
    }
    expect([...seen].sort()).toEqual([3, 4, 5]);
    expect(random.integer(9, 9)).toBe(9);
  });

  it("rejects an empty range and a seed outside the unsigned 32-bit integers", () => {
    expect(() => createRandomSource(1).integer(5, 3)).toThrow(RangeError);
    expect(() => createRandomSource(1).integer(0.5, 3)).toThrow(RangeError);
    expect(() => createRandomSource(-1)).toThrow(RangeError);
    expect(() => createRandomSource(2 ** 32)).toThrow(RangeError);
    expect(draws(createRandomSource(0xffff_ffff))).toHaveLength(20);
  });
});
