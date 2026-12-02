import { SEVERITY_ORDER } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseHexColour, relativeLuminance } from "../a11y/contrast.js";
import { onScreenContrast } from "../render-model/shading.js";
import {
  HALL_COLOURS,
  HALL_TEXT_COLOURS,
  HEALTH_BADGE_STYLE,
  HEALTH_COLOURS,
  HEALTH_COLOURS_HIGH_CONTRAST,
  HEALTH_TEXT_STYLE,
  OVERLAY_TEXT_STYLES,
  OVERLAY_TEXT_STYLES_HIGH_CONTRAST,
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

  it("has one increased-contrast style, opaque, for each style and under the same name", () => {
    expect(OVERLAY_TEXT_STYLES_HIGH_CONTRAST.map((style) => style.name)).toEqual(
      OVERLAY_TEXT_STYLES.map((style) => style.name),
    );
    for (const style of OVERLAY_TEXT_STYLES_HIGH_CONTRAST) {
      expect(style.text).toMatch(OPAQUE_HEX);
      expect(style.background).toMatch(OPAQUE_HEX);
    }
  });

  it("keeps green, amber, red, and grey for the increased-contrast Health_State colours", () => {
    const { Healthy, Degraded, Critical, Unknown } = HEALTH_COLOURS_HIGH_CONTRAST;
    const healthy = parseHexColour(Healthy);
    expect(healthy.g).toBeGreaterThan(Math.max(healthy.r, healthy.b));
    const degraded = parseHexColour(Degraded);
    expect(degraded.r).toBeGreaterThan(degraded.g);
    expect(degraded.g).toBeGreaterThan(degraded.b + 100);
    const critical = parseHexColour(Critical);
    expect(critical.r).toBeGreaterThan(Math.max(critical.g, critical.b) + 100);
    const unknown = parseHexColour(Unknown);
    const channels = [unknown.r, unknown.g, unknown.b];
    expect(Math.max(...channels) - Math.min(...channels)).toBeLessThanOrEqual(16);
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

describe("hall palette", () => {
  it("carries the design values of the Base_Lighting table as opaque #rrggbb colours", () => {
    expect(HALL_COLOURS).toEqual({
      rackFrame: "#333435",
      unitFace: "#4f5761",
      unitFaceAlternate: "#555d68",
      unitFacePlain: "#5c6570",
      unitFacePlainAlternate: "#626b77",
      blankingPanel: "#24272c",
      floorTile: "#2a2d31",
      cableTray: "#1c1f23",
      powerStrip: "#26282b",
      cableManager: "#2c2e31",
      statusLedBezel: "#0e1012",
      coldAisle: "#26313a",
      hotAisle: "#3a2f2a",
      wall: "#3b3f45",
      door: "#474c53",
      coolingUnit: "#43474c",
      aisleSign: "#1e2329",
      ceiling: "#6a7079",
      lightFixture: "#f6f6f6",
      fog: "#1b1f24",
    });
    for (const colour of Object.values(HALL_COLOURS)) {
      expect(colour).toMatch(OPAQUE_HEX);
    }
  });

  it("keeps the two appearance shades between 1.05:1 and 1.2:1 apart", () => {
    const ratio = contrastRatio(HALL_COLOURS.unitFace, HALL_COLOURS.unitFaceAlternate);
    expect(ratio).toBeGreaterThanOrEqual(1.05);
    expect(ratio).toBeLessThanOrEqual(1.2);
  });

  it("makes the Blanking_Panel and the Cable_Tray darker than the plain frame, the Light_Fixture brightest", () => {
    const frame = relativeLuminance(HALL_COLOURS.rackFrame);
    expect(relativeLuminance(HALL_COLOURS.blankingPanel)).toBeLessThan(frame);
    expect(relativeLuminance(HALL_COLOURS.cableTray)).toBeLessThan(frame);
    for (const [name, colour] of Object.entries(HALL_COLOURS)) {
      if (name !== "lightFixture") {
        expect(relativeLuminance(colour)).toBeLessThan(
          relativeLuminance(HALL_COLOURS.lightFixture),
        );
      }
    }
  });

  it("draws every hall label colour at 4.5:1 at least over the surfaces behind it", () => {
    const frames = [HALL_COLOURS.rackFrame, "#283643", "#3b313f", "#1f3938", "#3e3226"];
    const plates = [
      HALL_COLOURS.unitFace,
      HALL_COLOURS.unitFaceAlternate,
      HALL_COLOURS.unitFacePlain,
      HALL_COLOURS.unitFacePlainAlternate,
    ];
    const behind: Record<keyof typeof HALL_TEXT_COLOURS, readonly string[]> = {
      rackLabel: frames,
      rowSign: [HALL_COLOURS.coolingUnit],
      rowSignDetail: [HALL_COLOURS.coolingUnit],
      aisleSign: [HALL_COLOURS.aisleSign],
      slotNumber: frames,
      faceLabel: plates,
    };
    for (const [name, text] of Object.entries(HALL_TEXT_COLOURS)) {
      expect(text).toMatch(OPAQUE_HEX);
      for (const surface of behind[name as keyof typeof HALL_TEXT_COLOURS]) {
        const ratio = onScreenContrast(
          { colour: text, face: "pz" },
          { colour: surface, face: "pz" },
        );
        expect(ratio, `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("leaves the Health_State colours unchanged", () => {
    expect(HEALTH_COLOURS).toEqual({
      Healthy: "#4caf50",
      Degraded: "#ffb300",
      Critical: "#ff5c5c",
      Unknown: "#9aa0a6",
    });
  });
});
