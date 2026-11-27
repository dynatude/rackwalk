import { SIMULATION_SEED_RANGE } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { chooseSimulationSeed, resolveSimulationSeed } from "./seed.js";

describe("resolveSimulationSeed", () => {
  it("uses the configured seed, also 0, without choosing one", () => {
    const choose = () => {
      throw new Error("chosen");
    };
    expect(resolveSimulationSeed({ seed: 1234 }, choose)).toBe(1234);
    expect(resolveSimulationSeed({ seed: 0 }, choose)).toBe(0);
  });

  it("chooses a seed where none is configured", () => {
    expect(resolveSimulationSeed({}, () => 99)).toBe(99);
    const seed = resolveSimulationSeed({});
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(SIMULATION_SEED_RANGE.min);
    expect(seed).toBeLessThanOrEqual(SIMULATION_SEED_RANGE.max);
  });

  it("chooses seeds among the unsigned 32-bit integers", () => {
    for (let index = 0; index < 50; index += 1) {
      const seed = chooseSimulationSeed();
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(0xffff_ffff);
    }
  });
});
