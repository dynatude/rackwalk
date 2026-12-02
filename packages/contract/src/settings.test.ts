import { describe, expect, it } from "vitest";
import {
  ADDED_SETTINGS_FIELDS,
  COLOR_BY_MODES,
  COMPONENT_DRAW_DISTANCE_RANGE,
  type ColorByModeId,
  completeSettings,
  DEFAULT_SETTINGS,
  FIELD_OF_VIEW_RANGE,
  FOCUS_SWITCH_KEY_MAX_LENGTH,
  LOOK_SENSITIVITY_RANGE,
  type RackwalkSettings,
  rackwalkSettingsSchema,
  VIEW_LAYER_KEY_MAX_LENGTH,
  VIEW_LAYERS_ON_MAX_ENTRIES,
  WALKING_SPEED_RANGE,
} from "./settings.js";

const valid = (overrides: Record<string, unknown> = {}) => ({ ...DEFAULT_SETTINGS, ...overrides });

const layers = (count: number): Record<string, boolean> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`Extension-${index}`, true]));

describe("COLOR_BY_MODES", () => {
  it("lists the six Color_By_Mode identifiers once each and is frozen", () => {
    const expected: readonly ColorByModeId[] = [
      "none",
      "vm-size",
      "host-cpu",
      "host-memory",
      "availability-zone",
      "vm-cpu-activity",
    ];
    expect(COLOR_BY_MODES).toEqual(expected);
    expect(new Set(COLOR_BY_MODES).size).toBe(COLOR_BY_MODES.length);
    expect(Object.isFrozen(COLOR_BY_MODES)).toBe(true);
  });
});

describe("rackwalkSettingsSchema", () => {
  it("accepts DEFAULT_SETTINGS and yields equal settings", () => {
    const parsed: RackwalkSettings = completeSettings(
      rackwalkSettingsSchema.parse(DEFAULT_SETTINGS),
    );
    expect(parsed).toEqual(DEFAULT_SETTINGS);
  });

  it("has the defaults of the added fields", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      lookSensitivity: 1,
      invertedLook: false,
      fieldOfView: 60,
      sound: false,
      colorByMode: "none",
    });
  });

  it("accepts settings that leave out every added field, and yields them without those fields", () => {
    const earlier: Record<string, unknown> = valid();
    for (const field of ADDED_SETTINGS_FIELDS) delete earlier[field];
    const result = rackwalkSettingsSchema.safeParse(earlier);
    expect(result.success).toBe(true);
    for (const field of ADDED_SETTINGS_FIELDS) expect(result.data).not.toHaveProperty(field);
  });

  it("accepts both ends of the added ranges and every Color_By_Mode", () => {
    for (const [lookSensitivity, fieldOfView] of [
      [LOOK_SENSITIVITY_RANGE.min, FIELD_OF_VIEW_RANGE.min],
      [LOOK_SENSITIVITY_RANGE.max, FIELD_OF_VIEW_RANGE.max],
    ]) {
      expect(
        rackwalkSettingsSchema.safeParse(valid({ lookSensitivity, fieldOfView })).success,
      ).toBe(true);
    }
    for (const colorByMode of COLOR_BY_MODES) {
      expect(rackwalkSettingsSchema.safeParse(valid({ colorByMode })).success).toBe(true);
    }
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
    [
      "a look sensitivity below its range",
      valid({ lookSensitivity: LOOK_SENSITIVITY_RANGE.min - 0.01 }),
    ],
    [
      "a look sensitivity above its range",
      valid({ lookSensitivity: LOOK_SENSITIVITY_RANGE.max + 0.01 }),
    ],
    ["a field of view below its range", valid({ fieldOfView: FIELD_OF_VIEW_RANGE.min - 1 })],
    ["a field of view above its range", valid({ fieldOfView: FIELD_OF_VIEW_RANGE.max + 1 })],
    ["a sound flag that is no boolean", valid({ sound: "off" })],
    ["an inverted-look flag that is no boolean", valid({ invertedLook: 0 })],
    ["an unknown Color_By_Mode", valid({ colorByMode: "rainbow" })],
    ["an added field set to undefined", valid({ sound: undefined })],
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

describe("completeSettings", () => {
  it("fills each left-out added field from the base and keeps the given ones", () => {
    const base: RackwalkSettings = {
      ...DEFAULT_SETTINGS,
      lookSensitivity: 2,
      invertedLook: true,
      fieldOfView: 70,
      sound: true,
      colorByMode: "host-cpu",
    };
    const earlier: Record<string, unknown> = valid({ walkingSpeed: 3, fieldOfView: 50 });
    for (const field of ADDED_SETTINGS_FIELDS) if (field !== "fieldOfView") delete earlier[field];
    const completed = completeSettings(rackwalkSettingsSchema.parse(earlier), base);
    expect(completed).toEqual({ ...base, walkingSpeed: 3, fieldOfView: 50 });
    expect(completeSettings(rackwalkSettingsSchema.parse(earlier))).toEqual({
      ...DEFAULT_SETTINGS,
      walkingSpeed: 3,
      fieldOfView: 50,
    });
  });
});
