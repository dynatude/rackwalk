import type { CapabilitySet, FeatureId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { ciede2000, labOf } from "../a11y/colour.js";
import { relativeLuminance } from "../a11y/contrast.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import type { EquipmentAppearance, RegisteredColorByMode } from "./appearances.js";
import {
  AVAILABILITY_ZONE_TINTS,
  availabilityZoneTints,
  faceColourFor,
  offeredColorByModes,
  resolveColorBy,
  stepPalette,
} from "./color-by.js";

const MODES: readonly RegisteredColorByMode[] = [
  {
    extension: "ext-a",
    mode: {
      id: "vm-size",
      label: "Size",
      appearances: ["a-unit"],
      field: "count",
      scale: { kind: "pips-log2", maxPips: 8 },
    },
  },
  {
    extension: "ext-a",
    mode: {
      id: "vm-cpu-activity",
      label: "Activity",
      appearances: ["a-unit"],
      field: "load",
      scale: { kind: "percent", stepPoints: 10 },
      requiresFeature: "feat-x",
    },
  },
  {
    extension: "ext-b",
    mode: {
      id: "host-cpu",
      label: "Load",
      appearances: ["b-unit"],
      field: "load",
      scale: { kind: "percent", stepPoints: 10 },
    },
  },
];
const registry = { colorByModes: () => MODES };
const caps = (...f: string[]): CapabilitySet => f as FeatureId[];
const unit = (id: string, zeroIsNoValue = false): EquipmentAppearance => ({
  id,
  faceStyle: "s",
  statusLed: true,
  gauges: [
    {
      field: "count",
      label: "c",
      form: "pips",
      scale: { kind: "pips-log2", maxPips: 8 },
      zeroIsNoValue,
    },
  ],
});
const healthLabs = Object.values(HEALTH_COLOURS).map(labOf);

describe("stepPalette", () => {
  it("rises strictly in luminance and keeps 15 from the Health_State colours", () => {
    for (const n of [1, 2, 9, 11, 13, 101, 256]) {
      const p = stepPalette(n);
      expect(p).toHaveLength(n);
      for (let i = 1; i < n; i += 1) {
        expect(relativeLuminance(p[i] as string)).toBeGreaterThan(
          relativeLuminance(p[i - 1] as string),
        );
      }
      if (n <= 13)
        for (const c of p)
          for (const h of healthLabs) expect(ciede2000(labOf(c), h)).toBeGreaterThanOrEqual(15);
    }
  });
  it("rejects a size out of range", () => {
    expect(() => stepPalette(0)).toThrow(RangeError);
    expect(() => stepPalette(1.5)).toThrow(RangeError);
  });
});

describe("AVAILABILITY_ZONE_TINTS", () => {
  it("has 12 tints, 15 apart and 15 from each Health_State colour, in the face band", () => {
    const labs = AVAILABILITY_ZONE_TINTS.map(labOf);
    expect(labs.length).toBeGreaterThanOrEqual(12);
    for (let i = 0; i < labs.length; i += 1) {
      for (let j = i + 1; j < labs.length; j += 1) {
        expect(ciede2000(labs[i] as never, labs[j] as never)).toBeGreaterThanOrEqual(15);
      }
      for (const h of healthLabs) expect(ciede2000(labs[i] as never, h)).toBeGreaterThanOrEqual(15);
      const y = relativeLuminance(AVAILABILITY_ZONE_TINTS[i] as string);
      expect(y).toBeGreaterThanOrEqual(0.075);
      expect(y).toBeLessThanOrEqual(relativeLuminance(HALL_COLOURS.unitFacePlain) + 1e-9);
    }
  });
  it("assigns tints in zone-name order and reuses them beyond twelve", () => {
    const rows = Array.from({ length: 13 }, (_, i) => ({
      availabilityZone: `z-${String(i).padStart(2, "0")}`,
    }));
    const tints = availabilityZoneTints([...rows.reverse(), { availabilityZone: null }]);
    expect(tints.size).toBe(13);
    expect(tints.get("z-00")).toBe(AVAILABILITY_ZONE_TINTS[0]);
    expect(tints.get("z-12")).toBe(AVAILABILITY_ZONE_TINTS[0]);
  });
});

describe("offeredColorByModes and resolveColorBy", () => {
  it("offers core modes always, registered modes only with their Extension and feature", () => {
    const ids = (e: string[], c: CapabilitySet) =>
      offeredColorByModes(registry, e, c).map((m) => m.id);
    expect(ids([], caps())).toEqual(["none", "availability-zone"]);
    expect(ids(["ext-a"], caps())).toEqual(["none", "availability-zone", "vm-size"]);
    expect(ids(["ext-a", "ext-b"], caps("feat-x"))).toEqual([
      "none",
      "availability-zone",
      "vm-size",
      "vm-cpu-activity",
      "host-cpu",
    ]);
  });
  it("resolves a stored mode that is not offered to None", () => {
    expect(resolveColorBy("vm-size", registry, ["ext-b"], caps()).kind).toBe("none");
    expect(resolveColorBy("vm-cpu-activity", registry, ["ext-a"], caps()).kind).toBe("none");
    expect(resolveColorBy("host-memory", registry, ["ext-a", "ext-b"], caps()).kind).toBe("none");
    expect(resolveColorBy("bogus", registry, ["ext-a"], caps()).kind).toBe("none");
    expect(resolveColorBy("availability-zone", registry, [], caps()).kind).toBe(
      "availability-zone",
    );
    expect(resolveColorBy("vm-size", registry, ["ext-a"], caps())).toMatchObject({
      kind: "quantity",
      id: "vm-size",
    });
  });
});

describe("faceColourFor", () => {
  const size = resolveColorBy("vm-size", registry, ["ext-a"], caps());
  it("colours a listed appearance by its step", () => {
    const palette = stepPalette(9);
    expect(
      faceColourFor(size, {
        appearance: unit("a-unit"),
        fields: { count: 4 },
        availabilityZone: "z",
      }),
    ).toBe(palette[3]);
  });
  it("gives the neutral face where the mode does not apply or the field has no value", () => {
    const neutral = HALL_COLOURS.unitFace;
    expect(
      faceColourFor(size, {
        appearance: unit("b-unit"),
        fields: { count: 4 },
        availabilityZone: null,
      }),
    ).toBe(neutral);
    expect(
      faceColourFor(size, { appearance: unit("a-unit"), fields: {}, availabilityZone: null }),
    ).toBe(neutral);
    expect(
      faceColourFor(size, {
        appearance: unit("a-unit"),
        fields: { count: "x" },
        availabilityZone: null,
      }),
    ).toBe(neutral);
    expect(
      faceColourFor(size, {
        appearance: unit("a-unit", true),
        fields: { count: 0 },
        availabilityZone: null,
      }),
    ).toBe(neutral);
    expect(faceColourFor(size, { fields: { count: 4 }, availabilityZone: null })).toBe(
      HALL_COLOURS.unitFacePlain,
    );
    expect(
      faceColourFor(
        { kind: "none" },
        { appearance: unit("a-unit"), fields: { count: 4 }, availabilityZone: "z" },
      ),
    ).toBe(neutral);
  });
  it("colours every item by its Row's zone in the Availability_Zone mode", () => {
    const tints = availabilityZoneTints([{ availabilityZone: "a" }, { availabilityZone: "b" }]);
    const az = { kind: "availability-zone" } as const;
    expect(faceColourFor(az, { availabilityZone: "b" }, tints)).toBe(AVAILABILITY_ZONE_TINTS[1]);
    expect(faceColourFor(az, { appearance: unit("x"), availabilityZone: null }, tints)).toBe(
      HALL_COLOURS.unitFace,
    );
  });
});
