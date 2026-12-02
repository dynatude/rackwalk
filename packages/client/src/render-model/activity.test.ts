// The activity gauges and traffic marks with their feature and their staleness (hall-polish
// Requirement 26, criteria 17 and 18; task 32.6).
import type { CapabilitySet, FeatureId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { isActivityStale } from "../status/staleness.js";
import {
  activityReported,
  type DeclaredFields,
  shownGauges,
  trafficMarkShown,
} from "./activity.js";
import type { QuantityGauge, TrafficMark } from "./appearances.js";
import { TRAFFIC_MARK_MIN_WIDTH, trafficMarkRect } from "./component-instances.js";
import { layoutTrafficMark } from "./quantity.js";

const ACTIVITY = "vm-activity" as FeatureId;
const FIELDS: DeclaredFields = [
  { name: "size" },
  { name: "load", feature: ACTIVITY },
  { name: "in", feature: "interface-activity" as FeatureId },
  { name: "out", feature: "interface-activity" as FeatureId },
];
const PERCENT = { kind: "percent", stepPoints: 10 } as const;
const SIZE: QuantityGauge = { field: "size", label: "Size", form: "bar", scale: PERCENT };
const LOAD: QuantityGauge = {
  field: "load",
  label: "Load",
  form: "bar",
  scale: PERCENT,
  activity: true,
};
const MARK: TrafficMark = {
  inField: "in",
  outField: "out",
  scale: { kind: "decade", min: 1e3, max: 1e11, marks: 3 },
};

describe("the gauges and marks laid out with their feature (Req 26.17)", () => {
  const appearance = { id: "unit", gauges: [SIZE, LOAD] };

  it("leaves out a gauge whose field is declared under a feature the Capability_Set lacks", () => {
    const without = shownGauges(appearance, FIELDS, []);
    expect(without.gauges).toEqual([SIZE]);
    expect(without.id).toBe("unit");
    // The same object again, so a rebuild keeps the identities.
    expect(shownGauges(appearance, FIELDS, [])).toBe(without);
    expect(shownGauges(appearance, FIELDS, [ACTIVITY])).toBe(appearance);
    // A field that no declaration names is reported with its kind.
    expect(shownGauges(appearance, [], [])).toBe(appearance);
  });

  it("lays out a traffic mark only where the Capability_Set reports both fields", () => {
    expect(trafficMarkShown(MARK, FIELDS, [ACTIVITY])).toBe(false);
    expect(trafficMarkShown(MARK, FIELDS, ["interface-activity" as FeatureId])).toBe(true);
  });

  it("tells a kind with Activity_Values in the Capability_Set", () => {
    const caps: CapabilitySet = [ACTIVITY];
    expect(activityReported(FIELDS, caps)).toBe(true);
    expect(activityReported(FIELDS, [])).toBe(false);
    expect(activityReported([{ name: "size" }], caps)).toBe(false);
  });

  it("puts the mark beside the marker where the cell leaves room, and none where it does not", () => {
    const area = { u0: 0, u1: 0.1, v0: 0, v1: 0.03 };
    const one = { columns: 1, rows: 1, column: 0, row: 0 };
    const rect = trafficMarkRect(area, one, 0.01);
    // 1 mm right of the 10 mm marker, 0.8 of the marker edge wide, as tall as the marker.
    expect(rect?.u0).toBeCloseTo(0.006);
    expect(rect?.u1).toBeCloseTo(0.014);
    expect([rect?.v0, rect?.v1]).toEqual([-0.005, 0.005]);
    const narrow = { u0: 0, u1: 0.0125 + TRAFFIC_MARK_MIN_WIDTH / 2, v0: 0, v1: 0.03 };
    expect(trafficMarkRect(narrow, one, 0.01)).toBeUndefined();
  });
});

describe("the staleness of the Activity_Values (Req 26.18)", () => {
  const status = { lastActivityRead: 1_000_000, activityIntervalSeconds: 60 };

  it("is stale once the last read is more than 3 Activity_Intervals old", () => {
    expect(isActivityStale(status, 1_000_000 + 180_000)).toBe(false);
    expect(isActivityStale(status, 1_000_000 + 180_001)).toBe(true);
    expect(isActivityStale({ ...status, activityIntervalSeconds: 0 }, 9e12)).toBe(false);
    expect(isActivityStale({ ...status, lastActivityRead: null }, 9e12)).toBe(false);
    expect(isActivityStale({}, 9e12)).toBe(false);
  });

  it("draws both rows of a stale traffic mark as empty outlines", () => {
    const rect = { u0: 0, u1: 0.008, v0: -0.005, v1: 0.005 };
    const fields = { in: 1e6, out: 1e11 };
    const fresh = layoutTrafficMark(MARK, fields, rect, false);
    expect(fresh.map((row) => row.fills.length)).toEqual([1, 3]);
    expect(fresh.map((row) => row.gauge.field)).toEqual(["in", "out"]);
    for (const row of layoutTrafficMark(MARK, fields, rect, true)) {
      expect(row.questionMark).toBe(true);
      expect(row.fills).toEqual([]);
      expect(row.cells).toEqual([]);
    }
  });
});
