import type { EntityKey, KindName, RackId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { HallGeometry } from "../geometry/place-hall.js";
import { HALL_COLOURS, HEALTH_COLOURS } from "../overlays/palette.js";
import {
  dimColour,
  dimFactorOf,
  dimSourceOf,
  frameFrontLuminance,
  isDimmed,
  linearLuminance,
  NO_DIMMING,
} from "./dim.js";
import { DIM_CONTRAST_FRACTION, toLinearRgb } from "./shading.js";
import { plainRackLookOf } from "./static-hall.js";

describe("the dim factor of a Dimmed_Item (task 20.6)", () => {
  it("brings the luminance to 35 percent of its difference from the frame front", () => {
    const frame = HALL_COLOURS.rackFrame;
    const colour = HEALTH_COLOURS.Healthy;
    const c = toLinearRgb(colour);
    const k = dimFactorOf(colour, frame);
    const Y = linearLuminance(c);
    const Yf = frameFrontLuminance(frame);
    expect(k * Y - Yf).toBeCloseTo(DIM_CONTRAST_FRACTION * (Y - Yf), 12);
  });

  it("clamps the factor so that no linear channel exceeds 1", () => {
    // A dark item on a lighter frame is raised toward it, never past a channel of 1.
    const k = dimFactorOf("#000040", "#ffffff");
    expect(Math.max(...Object.values(toLinearRgb("#000040"))) * k).toBeLessThanOrEqual(1 + 1e-12);
  });

  it("keeps the ratios of the channels in the dimmed colour", () => {
    const dimmed = toLinearRgb(dimColour("#c04020", HALL_COLOURS.rackFrame));
    const base = toLinearRgb("#c04020");
    expect(dimmed.g / dimmed.r).toBeCloseTo(base.g / base.r, 1);
  });
});

describe("dimSourceOf", () => {
  it("gives the frame tint of the Rack that holds the item, and the plain one elsewhere", () => {
    const key = "c1:vm-a" as EntityKey;
    const rack = "rack-1" as RackId;
    const geometry = {
      equipment: new Map([[key, { rack }]]),
      racks: new Map([[rack, { rackKind: "VM_Rack" as KindName }]]),
    } as unknown as Pick<HallGeometry, "equipment" | "racks">;
    const lookOf = (kind: KindName) => ({ ...plainRackLookOf(kind), frameTint: "#3b313f" });
    const dim = dimSourceOf(
      { ...NO_DIMMING, active: true, dimmed: new Set([key]) },
      geometry,
      lookOf,
    );
    expect(dim.frameTintOf(key)).toBe("#3b313f");
    expect(dim.frameTintOf("c1:other" as EntityKey)).toBe(HALL_COLOURS.rackFrame);
    expect(isDimmed(dim, key)).toBe(true);
    expect(isDimmed(NO_DIMMING, key)).toBe(false);
  });
});
