import { describe, expect, it } from "vitest";
import {
  COMPONENT_DRAW_DISTANCE_RANGE,
  DEFAULT_SETTINGS,
  FOCUS_SWITCH_KEY_MAX_LENGTH,
  type RackwalkSettings,
  rackwalkSettingsSchema,
  VIEW_LAYER_KEY_MAX_LENGTH,
  VIEW_LAYERS_ON_MAX_ENTRIES,
  WALKING_SPEED_RANGE,
} from "./settings.js";

const valid = (overrides: Record<string, unknown> = {}) => ({ ...DEFAULT_SETTINGS, ...overrides });

const layers = (count: number): Record<string, boolean> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`Extension-${index}`, true]));

describe("rackwalkSettingsSchema", () => {
  it("accepts DEFAULT_SETTINGS and yields equal settings", () => {
    const parsed: RackwalkSettings = rackwalkSettingsSchema.parse(DEFAULT_SETTINGS);
    expect(parsed).toEqual(DEFAULT_SETTINGS);
  });

  it("accepts both ends of each range and the largest allowed values", () => {
    const ends = [
      valid({
        walkingSpeed: WALKING_SPEED_RANGE.min,
        componentDrawDistance: COMPONENT_DRAW_DISTANCE_RANGE.min,
      }),
      valid({
        walkingSpeed: WALKING_SPEED_RANGE.max,
        componentDrawDistance: COMPONENT_DRAW_DISTANCE_RANGE.max,
        focusSwitchKey: "k".repeat(FOCUS_SWITCH_KEY_MAX_LENGTH),
        viewLayersOn: {
          ...layers(VIEW_LAYERS_ON_MAX_ENTRIES - 1),
          ["n".repeat(VIEW_LAYER_KEY_MAX_LENGTH)]: false,
        },
      }),
    ];
    for (const settings of ends) {
      expect(rackwalkSettingsSchema.safeParse(settings).success).toBe(true);
    }
  });

  it.each([
    ["a walking speed below its range", valid({ walkingSpeed: WALKING_SPEED_RANGE.min - 0.01 })],
    ["a walking speed above its range", valid({ walkingSpeed: WALKING_SPEED_RANGE.max + 0.01 })],
    ["a walking speed that is NaN", valid({ walkingSpeed: Number.NaN })],
    ["a walking speed that is a string", valid({ walkingSpeed: "1.5" })],
    [
      "a Component_Draw_Distance below its range",
      valid({ componentDrawDistance: COMPONENT_DRAW_DISTANCE_RANGE.min - 1 }),
    ],
    [
      "a Component_Draw_Distance above its range",
      valid({ componentDrawDistance: COMPONENT_DRAW_DISTANCE_RANGE.max + 1 }),
    ],
    [
      "an infinite Component_Draw_Distance",
      valid({ componentDrawDistance: Number.POSITIVE_INFINITY }),
    ],
    ["an empty Focus_Switch_Key", valid({ focusSwitchKey: "" })],
    [
      "a Focus_Switch_Key that is too long",
      valid({ focusSwitchKey: "k".repeat(FOCUS_SWITCH_KEY_MAX_LENGTH + 1) }),
    ],
    ["a Focus_Switch_Key with surrounding white space", valid({ focusSwitchKey: " F6" })],
    ["a reduced-motion flag that is no boolean", valid({ reducedMotion: "false" })],
    ["a missing field", { ...valid(), reducedDetailMode: undefined }],
    ["a View_Layer entry that is no boolean", valid({ viewLayersOn: { Network: "on" } })],
  ])("rejects %s", (_label, value) => {
    expect(rackwalkSettingsSchema.safeParse(value).success).toBe(false);
  });

  it("rejects an unknown key", () => {
    const result = rackwalkSettingsSchema.safeParse(valid({ theme: "dark" }));
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
  });

  it("rejects an oversized viewLayersOn", () => {
    const tooMany = valid({ viewLayersOn: layers(VIEW_LAYERS_ON_MAX_ENTRIES + 1) });
    const result = rackwalkSettingsSchema.safeParse(tooMany);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["viewLayersOn"]);
  });

  it("keeps viewLayersOn keys that are Object.prototype members as ordinary entries", () => {
    const stored = JSON.parse(
      JSON.stringify(valid()).replace(
        '"viewLayersOn":{}',
        '"viewLayersOn":{"__proto__":false,"constructor":true,"toString":false}',
      ),
    );
    const parsed = rackwalkSettingsSchema.parse(stored);
    expect(Object.entries(parsed.viewLayersOn)).toEqual([
      ["__proto__", false],
      ["constructor", true],
      ["toString", false],
    ]);
    expect(Object.getPrototypeOf(parsed.viewLayersOn)).toBe(Object.prototype);
  });

  it("rejects a viewLayersOn that is no plain object", () => {
    for (const viewLayersOn of [null, [], ["Network", true], "Network", 1]) {
      expect(rackwalkSettingsSchema.safeParse(valid({ viewLayersOn })).success).toBe(false);
    }
  });

  it("rejects a viewLayersOn key that is empty or too long", () => {
    for (const key of ["", "n".repeat(VIEW_LAYER_KEY_MAX_LENGTH + 1)]) {
      expect(
        rackwalkSettingsSchema.safeParse(valid({ viewLayersOn: { [key]: true } })).success,
      ).toBe(false);
    }
  });
});
