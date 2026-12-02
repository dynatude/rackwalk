// Property 8: Registered Quantity_Gauges map values to steps and mark missing values
// (hall-polish design.md, Correctness Properties; tasks.md, task 4.6).
//
// **Validates: Requirements 4.1, 4.2, 4.3, 26.17, 26.18**
//
// For all client parts (`arbClientPart`: the real Compute, Network, and Generic parts and
// generated parts with gauges of every `QuantityScale` kind and traffic marks), the gauges and
// traffic marks that the registry keeps, and all field values (absent, not a number, 0, stale,
// and numbers on and beside the step boundaries), the step is the oracle's: the number of step
// thresholds at or below the value. For `pips-log2` the thresholds are 2^0 .. 2^(maxPips − 1);
// for `log2-range`, min · (max / min)^(j / steps); for `percent`, the multiples of the step up to
// 100; for `decade`, the power of ten at or below the value placed evenly on the marks from the
// power of `min` to that of `max`. A gauge whose value is absent, not a finite number, 0 where it
// counts 0 as no value, or an Activity_Value while the Activity_Values are stale is an empty
// outline with a question mark. With the Compute part registered, the vCPU gauge has 1 to 8 pips,
// the memory gauge 12 steps from 0.5 GiB to 2 TiB, and the CPU and memory gauges steps of 10.
import type { FieldValue, FieldValues } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbClientParts,
  arbGaugeFieldValue,
  arbGaugeFieldValues,
  arbQuantityScale,
  REAL_CLIENT_PARTS,
} from "../../test/support/arb/client-parts.js";
import {
  buildAppearanceRegistry,
  type ClientAppearanceRegistry,
  type ClientExtensionPart,
  type ComponentAppearance,
  type EquipmentAppearance,
  type QuantityScale,
} from "./appearances.js";
import { type GaugeRect, layoutGauges, stepOf } from "./quantity.js";

const RUNS = { numRuns: 200 };

/** The thresholds of a scale's steps, ascending; the step is how many lie at or below the value. */
function thresholdCount(scale: QuantityScale): number {
  switch (scale.kind) {
    case "pips-log2":
      return scale.maxPips;
    case "log2-range":
      return scale.steps;
    case "percent": {
      let n = 0;
      while ((n + 1) * scale.stepPoints <= 100) n += 1;
      return n;
    }
    case "decade":
      return scale.marks;
  }
}

/** The exponent e of the largest power of ten 10^e at or below `v`, for v ≥ 1. */
function decadeOf(v: number): number {
  let e = 0;
  while (Number(`1e${e + 1}`) <= v) e += 1;
  return e;
}

/**
 * The steps the oracle accepts for a finite number `v`: one step, or, for a `log2-range` value
 * within a rounding error of a threshold, the steps on either side of it.
 */
function expectedSteps(scale: QuantityScale, v: number): number[] {
  const n = thresholdCount(scale);
  let count = 0;
  let nearThreshold = false;
  switch (scale.kind) {
    case "pips-log2":
      for (let k = 0; k < n; k += 1) if (2 ** k <= v) count += 1;
      break;
    case "log2-range":
      for (let j = 1; j <= n; j += 1) {
        const t = scale.min * (scale.max / scale.min) ** (j / n);
        if (t <= v) count += 1;
        // Within 10^-8 of a step of a threshold, rounding decides the side.
        const stepsAway = (n * Math.log2(v / t)) / Math.log2(scale.max / scale.min);
        if (v > 0 && Math.abs(stepsAway) < 1e-8) nearThreshold = true;
      }
      break;
    case "percent":
      for (let j = 1; j <= n; j += 1) if (j * scale.stepPoints <= v) count += 1;
      break;
    case "decade": {
      if (v < scale.min) break;
      const e = decadeOf(v);
      const e0 = decadeOf(scale.min);
      const e1 = decadeOf(scale.max);
      if (n === 1) {
        count = 1;
        break;
      }
      for (let j = 1; j <= n; j += 1) if ((j - 1) * (e1 - e0) <= (e - e0) * (n - 1)) count += 1;
      break;
    }
  }
  return nearThreshold ? [Math.max(0, count - 1), count, Math.min(n, count + 1)] : [count];
}

const isFiniteNumber = (v: FieldValue | undefined): v is number =>
  typeof v === "number" && Number.isFinite(v);

function fieldValueOf(fields: FieldValues, field: string): FieldValue | undefined {
  return Object.hasOwn(fields, field) ? fields[field] : undefined;
}

/** The Equipment and Component appearances that the registry keeps for the parts' identifiers. */
function registered(
  registry: ClientAppearanceRegistry,
  parts: readonly ClientExtensionPart[],
): { equipment: EquipmentAppearance[]; component: ComponentAppearance[] } {
  const equipmentIds = new Set(
    parts.flatMap((p) => (p.appearances.equipment ?? []).map((a) => a.id)),
  );
  const componentIds = new Set(
    parts.flatMap((p) => (p.appearances.component ?? []).map((a) => a.id)),
  );
  return {
    equipment: [...equipmentIds].flatMap((id) => registry.equipment(id) ?? []),
    component: [...componentIds].flatMap((id) => registry.component(id) ?? []),
  };
}

const arbArea: fc.Arbitrary<GaugeRect> = fc
  .record({
    u0: fc.double({ min: -0.5, max: 0.5, noNaN: true }),
    width: fc.double({ min: 0.01, max: 0.5, noNaN: true }),
    v0: fc.double({ min: -0.5, max: 0.5, noNaN: true }),
    height: fc.double({ min: 0.005, max: 0.2, noNaN: true }),
  })
  .map(({ u0, width, v0, height }) => ({ u0, u1: u0 + width, v0, v1: v0 + height }));

const EPS = 1e-9;

describe("Property 8: registered Quantity_Gauges map values to steps and mark missing values", () => {
  it("gives every scale's step, or no value for an absent, non-numeric, or zero-as-no-value value", () => {
    fc.assert(
      fc.property(
        arbQuantityScale,
        arbGaugeFieldValue,
        fc.boolean(),
        (scale, value, zeroIsNoValue) => {
          const step = stepOf(scale, value, zeroIsNoValue);
          if (!isFiniteNumber(value) || (value === 0 && zeroIsNoValue)) {
            expect(step).toEqual({ kind: "no-value" });
            return;
          }
          expect(step.kind).toBe("step");
          if (step.kind !== "step") return;
          expect(step.steps).toBe(thresholdCount(scale));
          expect(expectedSteps(scale, value)).toContain(step.step);
        },
      ),
      RUNS,
    );
  });

  it("lays out each registered gauge and traffic mark at its step, missing and stale values as a question mark", () => {
    fc.assert(
      fc.property(
        arbClientParts,
        arbGaugeFieldValues,
        fc.boolean(),
        arbArea,
        (parts, fields, activityStale, area) => {
          const { registry } = buildAppearanceRegistry(parts);
          const { equipment, component } = registered(registry, parts);

          for (const appearance of equipment) {
            const gauges = appearance.gauges ?? [];
            const layouts = layoutGauges(appearance, fields, area, activityStale);
            expect(layouts).toHaveLength(gauges.length);
            let previousBottom = Number.POSITIVE_INFINITY;
            layouts.forEach((layout, i) => {
              const gauge = gauges[i];
              expect(layout.gauge).toBe(gauge);
              if (gauge === undefined) return;
              const { outline } = layout;
              // One row per gauge, in drawing order from the top, within the gauge area.
              expect(outline.u0).toBe(area.u0);
              expect(outline.u1).toBe(area.u1);
              expect(outline.v0).toBeGreaterThanOrEqual(area.v0 - EPS);
              expect(outline.v1).toBeLessThanOrEqual(area.v1 + EPS);
              expect(outline.v1).toBeLessThanOrEqual(previousBottom + EPS);
              expect(outline.v1).toBeGreaterThan(outline.v0);
              previousBottom = outline.v0;

              const value = fieldValueOf(fields, gauge.field);
              const missing =
                !isFiniteNumber(value) ||
                (value === 0 && gauge.zeroIsNoValue === true) ||
                (activityStale && gauge.activity === true);
              if (missing) {
                expect(layout.step).toEqual({ kind: "no-value" });
                expect(layout.questionMark).toBe(true);
                expect(layout.fills).toEqual([]);
                expect(layout.cells).toEqual([]);
                return;
              }
              const step = layout.step;
              expect(layout.questionMark).toBe(false);
              expect(step.kind).toBe("step");
              if (step.kind !== "step" || !isFiniteNumber(value)) return;
              expect(step.steps).toBe(thresholdCount(gauge.scale));
              expect(expectedSteps(gauge.scale, value)).toContain(step.step);
              if (gauge.form === "pips") {
                expect(layout.cells).toHaveLength(step.steps);
                expect(layout.fills).toEqual(layout.cells.slice(0, step.step));
                for (const cell of layout.cells) {
                  expect(cell.u0).toBeGreaterThanOrEqual(outline.u0 - EPS);
                  expect(cell.u1).toBeLessThanOrEqual(outline.u1 + EPS);
                }
              } else {
                expect(layout.cells).toEqual([]);
                if (step.step === 0) {
                  expect(layout.fills).toEqual([]);
                } else {
                  expect(layout.fills).toHaveLength(1);
                  const fill = layout.fills[0];
                  expect(fill?.u0).toBe(outline.u0);
                  expect(fill?.v0).toBe(outline.v0);
                  expect(fill?.v1).toBe(outline.v1);
                  const share = ((fill?.u1 ?? 0) - outline.u0) / (outline.u1 - outline.u0);
                  expect(share).toBeCloseTo(step.step / step.steps, 9);
                }
              }
            });
          }

          for (const appearance of component) {
            const mark = appearance.trafficMark;
            if (mark === undefined) continue;
            for (const field of [mark.inField, mark.outField]) {
              const value = fieldValueOf(fields, field);
              const step = stepOf(mark.scale, value, false);
              if (!isFiniteNumber(value)) {
                expect(step).toEqual({ kind: "no-value" });
                continue;
              }
              expect(step.kind).toBe("step");
              if (step.kind !== "step") continue;
              expect(step.steps).toBe(thresholdCount(mark.scale));
              expect(expectedSteps(mark.scale, value)).toContain(step.step);
            }
          }
        },
      ),
      RUNS,
    );
  });

  it("gives the Compute gauges 1 to 8 vCPU pips, 12 memory steps from 0.5 GiB to 2 TiB, and load steps of 10", () => {
    const { registry } = buildAppearanceRegistry(REAL_CLIENT_PARTS);
    const vm = registry.equipment("compute-vm-server");
    const host = registry.equipment("compute-host-server");
    const scales = (a: EquipmentAppearance | undefined) => (a?.gauges ?? []).map((g) => g.scale);
    expect(scales(vm)).toEqual([
      { kind: "pips-log2", maxPips: 8 },
      { kind: "log2-range", min: 0.5 * 2 ** 30, max: 2 * 2 ** 40, steps: 12 },
      { kind: "percent", stepPoints: 10 },
      { kind: "percent", stepPoints: 10 },
    ]);
    expect(scales(host)).toEqual([
      { kind: "percent", stepPoints: 10 },
      { kind: "percent", stepPoints: 10 },
    ]);
    const vcpu = vm?.gauges?.[0];
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4096 }), (count) => {
        if (vcpu === undefined || vm === undefined) throw new Error("no vCPU gauge");
        const [layout] = layoutGauges(
          vm,
          { [vcpu.field]: count },
          { u0: 0, u1: 0.1, v0: 0, v1: 0.03 },
          false,
        );
        expect(layout?.cells).toHaveLength(8);
        const lit = layout?.fills.length ?? 0;
        expect(lit).toBeGreaterThanOrEqual(1);
        expect(lit).toBeLessThanOrEqual(8);
        expect(lit).toBe(Math.min(8, Math.floor(Math.log2(count)) + 1));
      }),
      RUNS,
    );
  });
});
