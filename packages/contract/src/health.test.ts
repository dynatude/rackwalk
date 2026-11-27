import { describe, expect, it } from "vitest";
import { type HealthState, SEVERITY_ORDER } from "./health.js";

describe("SEVERITY_ORDER", () => {
  it("ranks Health_States from most to least severe", () => {
    expect(SEVERITY_ORDER).toEqual(["Critical", "Degraded", "Unknown", "Healthy"]);
  });

  it("lists every Health_State exactly once", () => {
    const all: Record<HealthState, true> = {
      Healthy: true,
      Degraded: true,
      Critical: true,
      Unknown: true,
    };
    expect([...SEVERITY_ORDER].sort()).toEqual(Object.keys(all).sort());
  });
});
