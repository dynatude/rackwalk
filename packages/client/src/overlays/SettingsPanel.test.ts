// @vitest-environment happy-dom
// A brief DOM test of the Settings_Panel (hall-polish task 32.1; Requirement 17, criteria 1 to 6).
// The full DOM tests of the panel are task 32.9.
import {
  COMPONENT_DRAW_DISTANCE_RANGE,
  FIELD_OF_VIEW_RANGE,
  LOOK_SENSITIVITY_RANGE,
  WALKING_SPEED_RANGE,
} from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  buttonByText,
  cleanUpOverlays,
  mount,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { SOUND_PENDING_TEXT } from "../audio/sound.js";
import { COMMAND_DESCRIPTIONS } from "../input/key-map.js";
import { CORE_OFFERED_MODES } from "../render-model/color-by.js";
import { DEFAULT_SETTINGS, LocalStorageSettings } from "../settings/settings.js";
import {
  createSettingsPanelController,
  displacedText,
  FOCUS_SWITCH_CHANGE_ID,
  FOCUS_SWITCH_CONFIRM_ID,
  REFUSED_FOCUS_SWITCH_KEYS,
  SETTINGS_COLOR_BY_ID,
  SETTINGS_SOUND_PENDING_ID,
  SETTINGS_STEPS,
  SettingsPanel,
} from "./SettingsPanel.js";

afterEach(cleanUpOverlays);

function press(target: Element, key: string, code = ""): void {
  update(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true }));
  });
}

describe("SettingsPanel (Req 17.1 to 17.6)", () => {
  it("shows and stores values, rebinds the Focus_Switch_Key with confirmation, and resets", () => {
    const settings = new LocalStorageSettings(null);
    const applied: boolean[] = [];
    const controller = createSettingsPanelController({
      settings,
      applied: (next) => applied.push(next.reducedDetailMode),
    });
    const root = mount(h(SettingsPanel, { controller, open: true }));

    const speed = query<HTMLInputElement>(root, "#rw-settings-walking-speed");
    expect([speed.min, speed.max, speed.step, speed.value]).toEqual(["0.5", "5", "0.1", "1.5"]);
    const fov = query<HTMLInputElement>(root, "#rw-settings-field-of-view");
    expect([fov.min, fov.max, fov.step]).toEqual(["45", "75", "1"]);
    update(() => {
      speed.value = "2.3";
      speed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(settings.get().walkingSpeed).toBe(2.3);
    expect(textOf(query(root, "output[for='rw-settings-walking-speed']"))).toBe("2.3 m/s");
    update(() => query<HTMLInputElement>(root, "#rw-settings-reduced-detail").click());
    expect(settings.get().reducedDetailMode).toBe(true);
    expect(applied.at(-1)).toBe(true);

    const change = query<HTMLButtonElement>(root, `#${FOCUS_SWITCH_CHANGE_ID}`);
    update(() => change.click());
    press(change, "Tab", "Tab");
    expect(textOf(root)).toContain("Tab cannot be the focus switch key");
    press(change, "u", "KeyU");
    expect(textOf(root)).toContain(COMMAND_DESCRIPTIONS.settingsPanel);
    expect(settings.get().focusSwitchKey).toBe("F6");
    update(() => buttonByText(root, "Use U").click());
    expect(settings.get().focusSwitchKey).toBe("u");
    update(() => change.click());
    press(change, "Escape", "Escape");
    expect(settings.get().focusSwitchKey).toBe("u");

    update(() => buttonByText(root, "Reset all settings to their defaults").click());
    expect(settings.get()).toEqual(DEFAULT_SETTINGS);
    expect(query<HTMLInputElement>(root, "#rw-settings-walking-speed").value).toBe("1.5");
  });
});

// ---- hall-polish task 32.9 ----------------------------------------------------------------------

function slide(input: HTMLInputElement, value: string): void {
  update(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function panel(
  props: { soundPending?: boolean; colorByModes?: typeof CORE_OFFERED_MODES } = {},
  settings = new LocalStorageSettings(null),
) {
  const calls: string[] = [];
  const controller = createSettingsPanelController({
    settings,
    applied: () => calls.push("applied"),
    beforeReset: () => calls.push("beforeReset"),
  });
  const root = mount(h(SettingsPanel, { controller, open: true, ...props }));
  return { root, settings, calls };
}

describe("SettingsPanel controls and ranges (hall-polish task 32.9; Req 17.1, 17.3, 17.6)", () => {
  it("gives each numeric control its range and step and stores each change, snapped to a step", () => {
    const { root, settings } = panel();
    const ranges = [
      ["#rw-settings-walking-speed", WALKING_SPEED_RANGE, SETTINGS_STEPS.walkingSpeed],
      [
        "#rw-settings-draw-distance",
        COMPONENT_DRAW_DISTANCE_RANGE,
        SETTINGS_STEPS.componentDrawDistance,
      ],
      ["#rw-settings-look-sensitivity", LOOK_SENSITIVITY_RANGE, SETTINGS_STEPS.lookSensitivity],
      ["#rw-settings-field-of-view", FIELD_OF_VIEW_RANGE, SETTINGS_STEPS.fieldOfView],
    ] as const;
    for (const [selector, range, step] of ranges) {
      const input = query<HTMLInputElement>(root, selector);
      expect([input.min, input.max, input.step], selector).toEqual([
        String(range.min),
        String(range.max),
        String(step),
      ]);
    }
    expect([WALKING_SPEED_RANGE.min, WALKING_SPEED_RANGE.max]).toEqual([0.5, 5]);
    expect([COMPONENT_DRAW_DISTANCE_RANGE.min, COMPONENT_DRAW_DISTANCE_RANGE.max]).toEqual([2, 40]);
    expect([LOOK_SENSITIVITY_RANGE.min, LOOK_SENSITIVITY_RANGE.max]).toEqual([0.25, 4]);
    expect([FIELD_OF_VIEW_RANGE.min, FIELD_OF_VIEW_RANGE.max]).toEqual([45, 75]);

    slide(query(root, "#rw-settings-draw-distance"), "25");
    slide(query(root, "#rw-settings-look-sensitivity"), "2.3");
    slide(query(root, "#rw-settings-field-of-view"), "70");
    expect(settings.get()).toMatchObject({
      componentDrawDistance: 25,
      lookSensitivity: 2.25,
      fieldOfView: 70,
    });
    expect(textOf(query(root, "output[for='rw-settings-look-sensitivity']"))).toBe("2.25×");
    expect(textOf(query(root, "output[for='rw-settings-field-of-view']"))).toBe("70°");

    for (const [id, key] of [
      ["#rw-settings-reduced-motion", "reducedMotion"],
      ["#rw-settings-inverted-look", "invertedLook"],
      ["#rw-settings-sound", "sound"],
    ] as const) {
      const box = query<HTMLInputElement>(root, id);
      expect(box.checked, id).toBe(false);
      update(() => box.click());
      expect(settings.get()[key], id).toBe(true);
      expect(query<HTMLInputElement>(root, id).checked, id).toBe(true);
    }
  });

  it("sets every setting to its default, after the beforeReset hook", () => {
    const settings = new LocalStorageSettings(null);
    settings.update({
      walkingSpeed: 3,
      componentDrawDistance: 30,
      reducedMotion: true,
      focusSwitchKey: "F8",
      reducedDetailMode: true,
      lookSensitivity: 3,
      invertedLook: true,
      fieldOfView: 50,
      sound: true,
      colorByMode: "availability-zone",
    });
    const { root, calls } = panel({}, settings);
    calls.length = 0;
    update(() => buttonByText(root, "Reset all settings to their defaults").click());
    expect(settings.get()).toEqual(DEFAULT_SETTINGS);
    expect(calls).toEqual(["beforeReset", "applied"]);
    expect(query<HTMLInputElement>(root, "#rw-settings-inverted-look").checked).toBe(false);
    expect(query<HTMLSelectElement>(root, `#${SETTINGS_COLOR_BY_ID}`).value).toBe("none");
  });
});

describe("SettingsPanel Focus_Switch_Key (hall-polish task 32.9; Req 17.4, 17.5)", () => {
  it("refuses Tab, Shift, Control, Alt, Meta, and Space and keeps waiting", () => {
    const { root, settings } = panel();
    const change = query<HTMLButtonElement>(root, `#${FOCUS_SWITCH_CHANGE_ID}`);
    update(() => change.click());
    for (const [key, code, label] of [
      ["Tab", "Tab", "Tab"],
      ["Shift", "ShiftLeft", "Shift"],
      ["Control", "ControlLeft", "Control"],
      ["Alt", "AltLeft", "Alt"],
      ["Meta", "MetaLeft", "Meta"],
      [" ", "Space", "Space"],
    ] as const) {
      expect(REFUSED_FOCUS_SWITCH_KEYS.has(key)).toBe(true);
      press(change, key, code);
      expect(textOf(root), key).toContain(`${label} cannot be the focus switch key`);
      expect(change.textContent).toBe("Press a key (Escape cancels)");
      expect(settings.get().focusSwitchKey).toBe("F6");
    }
    // A free key is taken at once, without a question.
    press(change, "F8", "F8");
    expect(settings.get().focusSwitchKey).toBe("F8");
    expect(root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(textOf(root)).toContain("Focus switch key set to F8.");
  });

  it("names the command that a conflicting key will no longer start and cancels on Cancel", () => {
    const { root, settings } = panel();
    const change = query<HTMLButtonElement>(root, `#${FOCUS_SWITCH_CHANGE_ID}`);
    update(() => change.click());
    press(change, "l", "KeyL");
    const dialog = query(root, '[role="alertdialog"]');
    expect(textOf(dialog)).toContain(displacedText("l", ["legend"]));
    expect(textOf(dialog)).toContain(COMMAND_DESCRIPTIONS.legend);
    expect(document.activeElement?.id).toBe(FOCUS_SWITCH_CONFIRM_ID);
    update(() => buttonByText(root, "Cancel").click());
    expect(settings.get().focusSwitchKey).toBe("F6");
    expect(root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(textOf(root)).toContain("Focus switch key unchanged.");
  });
});

describe("SettingsPanel Color_By_Mode and sound statement (hall-polish task 32.9; Req 4.13, 22.8)", () => {
  it("shows a stored mode that is not offered as None and stores a new choice", () => {
    const settings = new LocalStorageSettings(null);
    settings.update({ colorByMode: "vm-cpu-activity" });
    const { root } = panel({ colorByModes: CORE_OFFERED_MODES }, settings);
    const menu = query<HTMLSelectElement>(root, `#${SETTINGS_COLOR_BY_ID}`);
    expect([...menu.options].map((option) => option.value)).toEqual(["none", "availability-zone"]);
    expect(menu.value).toBe("none");
    update(() => {
      menu.value = "availability-zone";
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(settings.get().colorByMode).toBe("availability-zone");
  });

  it("states that the sound starts with the next click or key press only while pending and on", () => {
    const settings = new LocalStorageSettings(null);
    const pending = panel({ soundPending: true }, settings).root;
    const statement = () => textOf(query(pending, `#${SETTINGS_SOUND_PENDING_ID}`));
    expect(statement()).toBe("");
    update(() => query<HTMLInputElement>(pending, "#rw-settings-sound").click());
    expect(statement()).toBe(SOUND_PENDING_TEXT);
    cleanUpOverlays();
    const quiet = panel({ soundPending: false }, settings).root;
    expect(textOf(query(quiet, `#${SETTINGS_SOUND_PENDING_ID}`))).toBe("");
  });
});
