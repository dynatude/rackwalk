import { describe, expect, it } from "vitest";
import type { QuantityGauge, QuantityScale } from "./appearances.js";
import { layoutGauges, type Step, stepOf } from "./quantity.js";

const GIB = 2 ** 30;
const pips: QuantityScale = { kind: "pips-log2", maxPips: 8 };
const memory: QuantityScale = { kind: "log2-range", min: 0.5 * GIB, max: 2 * 2 ** 40, steps: 12 };
const percent: QuantityScale = { kind: "percent", stepPoints: 10 };
const decade: QuantityScale = { kind: "decade", min: 1e3, max: 1e9, marks: 3 };

const at = (step: Step): number | "none" => (step.kind === "step" ? step.step : "none");

describe("stepOf (hall-polish Req 4.1, 4.2, 4.3, 26.17)", () => {
  it("gives one pip per power of two, from 1 pip at 1 to 8 pips at 128 or more", () => {
    const values = [1, 2, 3, 4, 7, 8, 64, 127, 128, 512];
    expect(values.map((v) => at(stepOf(pips, v, true)))).toEqual([1, 2, 2, 3, 3, 4, 7, 7, 8, 8]);
    expect(stepOf(pips, 4, true)).toEqual({ kind: "step", step: 3, steps: 8 });
  });

  it("gives 12 equal base-2 logarithmic steps from 0.5 GiB to 2 TiB", () => {
    const values = [
      0.25 * GIB,
      0.5 * GIB,
      GIB,
      1.5 * GIB,
      2 * GIB,
      1024 * GIB,
      2048 * GIB,
      4096 * GIB,
    ];
    expect(values.map((v) => at(stepOf(memory, v, true)))).toEqual([0, 0, 1, 1, 2, 11, 12, 12]);
  });

  it("rounds a percentage down to a multiple of 10 points", () => {
    expect([0, 9.9, 10, 69.99, 70, 100, 130].map((v) => at(stepOf(percent, v, false)))).toEqual([
      0, 0, 1, 6, 7, 10, 10,
    ]);
  });

  it("places traffic on three marks by its power of ten, with no mark below the minimum", () => {
    expect(
      [0, 999, 1e3, 9e5, 1e6, 9e7, 1e8, 1e9, 1e11].map((v) => at(stepOf(decade, v, false))),
    ).toEqual([0, 0, 1, 1, 2, 2, 2, 3, 3]);
  });

  it("gives no value for an absent, non-numeric, or zero-as-no-value value", () => {
    expect(stepOf(pips, undefined, true)).toEqual({ kind: "no-value" });
    expect(stepOf(pips, "8", true)).toEqual({ kind: "no-value" });
    expect(stepOf(pips, true, true)).toEqual({ kind: "no-value" });
    expect(stepOf(pips, [8], true)).toEqual({ kind: "no-value" });
    expect(stepOf(pips, Number.NaN, true)).toEqual({ kind: "no-value" });
    expect(stepOf(memory, 0, true)).toEqual({ kind: "no-value" });
    expect(stepOf(percent, 0, false)).toEqual({ kind: "step", step: 0, steps: 10 });
  });
});

describe("layoutGauges (hall-polish Req 4.1, 4.2, 4.3, 26.18)", () => {
  const area = { u0: 0, u1: 0.1, v0: 0, v1: 0.03 };
  const vcpu: QuantityGauge = {
    field: "a",
    label: "A",
    form: "pips",
    scale: pips,
    zeroIsNoValue: true,
  };
  const load: QuantityGauge = {
    field: "b",
    label: "B",
    form: "bar",
    scale: percent,
    activity: true,
  };

  it("lays the gauges out in rows within the gauge area, in drawing order from the top", () => {
    const [first, second] = layoutGauges({ gauges: [vcpu, load] }, { a: 4, b: 55 }, area, false);
    expect(first?.outline.v1).toBeCloseTo(area.v1);
    expect(second?.outline.v0).toBeCloseTo(area.v0);
    for (const g of [first, second]) {
      expect(g?.outline.u0).toBe(area.u0);
      expect(g?.outline.u1).toBe(area.u1);
      expect(g?.outline.v0).toBeGreaterThanOrEqual(area.v0 - 1e-12);
      expect(g?.outline.v1).toBeLessThanOrEqual(area.v1 + 1e-12);
    }
    expect((first?.outline.v0 ?? 0) > (second?.outline.v1 ?? 1)).toBe(true);
    expect(first?.cells).toHaveLength(8);
    expect(first?.fills).toHaveLength(3);
    expect(first?.questionMark).toBe(false);
    expect(second?.fills).toHaveLength(1);
    expect(second?.fills[0]?.u1).toBeCloseTo(0.05);
  });

  it("draws an empty outline with a question mark for a missing or zero-as-no-value value", () => {
    const [first, second] = layoutGauges({ gauges: [vcpu, load] }, { a: 0 }, area, false);
    for (const g of [first, second]) {
      expect(g?.questionMark).toBe(true);
      expect(g?.fills).toEqual([]);
      expect(g?.cells).toEqual([]);
    }
  });

  it("draws only the activity gauges as empty outlines while the Activity_Values are stale", () => {
    const [first, second] = layoutGauges({ gauges: [vcpu, load] }, { a: 4, b: 55 }, area, true);
    expect(first?.questionMark).toBe(false);
    expect(second?.questionMark).toBe(true);
    expect(second?.step).toEqual({ kind: "no-value" });
  });

  it("lays out nothing for an appearance without gauges or an empty area", () => {
    expect(layoutGauges({}, { a: 4 }, area, false)).toEqual([]);
    expect(layoutGauges({ gauges: [vcpu] }, { a: 4 }, { ...area, v1: 0 }, false)).toEqual([]);
  });
});
