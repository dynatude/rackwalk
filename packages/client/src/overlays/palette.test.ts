import { SEVERITY_ORDER } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { parseHexColour } from "../a11y/contrast.js";
import {
  HEALTH_BADGE_STYLE,
  HEALTH_COLOURS,
  HEALTH_TEXT_STYLE,
  OVERLAY_TEXT_STYLES,
  overlayTextStyle,
} from "./palette.js";

const OPAQUE_HEX = /^#[0-9a-f]{6}$/;

describe("overlay palette", () => {
  it("gives every style a unique name and opaque #rrggbb colours", () => {
    const names = OVERLAY_TEXT_STYLES.map((style) => style.name);
    expect(new Set(names).size).toBe(names.length);
    for (const style of OVERLAY_TEXT_STYLES) {
      expect(style.text).toMatch(OPAQUE_HEX);
      expect(style.background).toMatch(OPAQUE_HEX);
    }
  });

  it("looks a style up by name", () => {
    expect(overlayTextStyle("tooltip-text").name).toBe("tooltip-text");
  });

  it("has a badge style and a text style on each Health_State colour", () => {
    for (const state of SEVERITY_ORDER) {
      expect(overlayTextStyle(HEALTH_BADGE_STYLE[state]).background).toBe(HEALTH_COLOURS[state]);
      expect(overlayTextStyle(HEALTH_TEXT_STYLE[state]).text).toBe(HEALTH_COLOURS[state]);
    }
  });

  it("uses green for Healthy, amber for Degraded, red for Critical, and grey for Unknown", () => {
    const healthy = parseHexColour(HEALTH_COLOURS.Healthy);
    expect(healthy.g).toBeGreaterThan(healthy.r);
    expect(healthy.g).toBeGreaterThan(healthy.b);

    const degraded = parseHexColour(HEALTH_COLOURS.Degraded);
    expect(degraded.r).toBeGreaterThan(degraded.g);
    expect(degraded.g).toBeGreaterThan(degraded.b + 100);

    const critical = parseHexColour(HEALTH_COLOURS.Critical);
    expect(critical.r).toBeGreaterThan(critical.g + 100);
    expect(critical.r).toBeGreaterThan(critical.b + 100);

    const unknown = parseHexColour(HEALTH_COLOURS.Unknown);
    const channels = [unknown.r, unknown.g, unknown.b];
    expect(Math.max(...channels) - Math.min(...channels)).toBeLessThanOrEqual(16);
  });
});
