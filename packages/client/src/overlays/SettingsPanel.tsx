// The Settings_Panel (hall-polish tasks.md, task 32.1; Requirement 17, criteria 1 to 6): one
// Overlay_Panel with a control, showing the current value, for each Rackwalk_Setting that the User
// changes by hand: the walking speed, the Component_Draw_Distance, the reduced-motion preference,
// the Focus_Switch_Key, the Reduced_Detail_Mode, the look sensitivity, the inverted look, the field
// of view, the sound, and the Color_By_Mode, and a control that sets every setting to its default.
//
// The controls sit in a native `<details>` disclosure, as the Keyboard_Help's list does. The `u`
// key of the Hall_View opens it through the `open` prop and moves focus to its summary,
// `SETTINGS_PANEL_SUMMARY_ID`; `onToggle` reports each open and close.
//
// Each change goes through the `SettingsPanelController`, which stores it with `Settings.update`
// (`BackendSettings` sends it to the Rackwalk_Backend and marks the frame dirty through its
// `onUpdate`, so it applies by the next frame; Requirement 17, criterion 2), bumps `revision`, and
// hands the new settings to `applied` for the effects that are not read per frame, such as the
// Reduced_Detail_Mode of the renderer. The look sensitivity, the inverted look, and the field of
// view take effect where task 32.2 reads them, the sound where task 32.8 plays it (with the
// statement, under the sound checkbox, that the sound starts with the next click or key press
// while the browser holds it back, `soundPending`), and the
// Color_By_Mode, chosen in the ColorByControl over `colorByModes`, where the store resolves it
// (task 32.3; the `applied` callback of bootstrap.ts calls `AppStore.settingsChanged`).
//
// Changing the Focus_Switch_Key (Requirement 17, criteria 4 and 5): the Change control waits for
// the next key pressed on it. Escape cancels. Tab, Shift, Control, Alt, and Meta are refused, and
// so is Space, which the Rackwalk_Settings cannot hold (`sanitizeSettings`); the control keeps
// waiting. A key that starts another Hall_View command (`commandsDisplacedBy` of the key map)
// names each such command and asks for confirmation before it is stored, because the
// Focus_Switch_Key is checked before every other binding.
import type { ReadonlySignal } from "@preact/signals";
import { signal } from "@preact/signals";
import {
  COMPONENT_DRAW_DISTANCE_RANGE,
  FIELD_OF_VIEW_RANGE,
  LOOK_SENSITIVITY_RANGE,
  type RackwalkSettings,
  type RackwalkSettingsRange,
  WALKING_SPEED_RANGE,
} from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { SOUND_PENDING_TEXT } from "../audio/sound.js";
import {
  COMMAND_DESCRIPTIONS,
  commandsDisplacedBy,
  type HallCommand,
  keyLabel,
} from "../input/key-map.js";
import { CORE_OFFERED_MODES, type OfferedColorByMode } from "../render-model/color-by.js";
import { defaultSettings, type Settings } from "../settings/settings.js";
import { ColorByControl } from "./ColorByControl.js";
import {
  BUTTON_STYLE,
  ERROR_STYLE,
  MUTED_STYLE,
  OVERLAY_CLASS,
  PANEL_STYLE,
  textStyle,
} from "./styles.js";

/** The id of the Settings_Panel's summary, which receives keyboard focus on `u`. */
export const SETTINGS_PANEL_SUMMARY_ID = "rw-settings-summary";

/** The id of the statement beside the sound checkbox (hall-polish task 32.8; Req 22.8). */
export const SETTINGS_SOUND_PENDING_ID = "rw-settings-sound-pending";

/** The id of the Settings_Panel's Color_By menu (hall-polish task 32.3). */
export const SETTINGS_COLOR_BY_ID = "rw-settings-color-by";

/** The steps of the numeric controls (Requirement 17, criterion 3). */
export const SETTINGS_STEPS = Object.freeze({
  walkingSpeed: 0.1,
  componentDrawDistance: 1,
  lookSensitivity: 0.25,
  fieldOfView: 1,
});

/** The keys refused as the Focus_Switch_Key (Requirement 17, criterion 4), plus Space. */
export const REFUSED_FOCUS_SWITCH_KEYS: ReadonlySet<string> = new Set([
  "Tab",
  "Shift",
  "Control",
  "Alt",
  "Meta",
  " ",
]);

/** The store, the redraw, and the side effects of the Settings_Panel's changes. */
export interface SettingsPanelController {
  readonly settings: Pick<Settings, "get">;
  /** Bumped after each change, so the panel and its readers render the new values. */
  readonly revision: ReadonlySignal<number>;
  change(patch: Partial<RackwalkSettings>): void;
  /** Sets every Rackwalk_Setting to its default (Requirement 17, criterion 6). */
  reset(): void;
}

export interface SettingsPanelControllerDeps {
  settings: Settings;
  /** Called with the stored settings after each change and reset. */
  applied?: (next: RackwalkSettings) => void;
  /** Called before a reset, such as for the store to turn every View_Layer on. */
  beforeReset?: () => void;
}

/** The controller of the file header. */
export function createSettingsPanelController(
  deps: SettingsPanelControllerDeps,
): SettingsPanelController {
  const revision = signal(0);
  const done = (): void => {
    revision.value = revision.peek() + 1;
    deps.applied?.(deps.settings.get());
  };
  return {
    settings: deps.settings,
    revision,
    change(patch) {
      deps.settings.update(patch);
      done();
    },
    reset() {
      deps.beforeReset?.();
      deps.settings.update(defaultSettings());
      done();
    },
  };
}

export interface SettingsPanelProps {
  controller: SettingsPanelController;
  /** The Color_By_Modes offered in the open Data_Hall; absent: the core modes. */
  colorByModes?: readonly OfferedColorByMode[];
  /** Whether the controls are open. */
  open?: boolean;
  /** Called with the disclosure's open state after each open and close. */
  onToggle?: (open: boolean) => void;
  /** Whether the browser has not yet allowed sound (hall-polish task 32.8; Req 22.8). */
  soundPending?: boolean;
}

/** The value rounded to whole steps of `step` within the range, without float residue. */
export function toStep(
  value: number,
  range: Readonly<RackwalkSettingsRange>,
  step: number,
): number {
  const steps = Math.round((value - range.min) / step);
  const rounded = Number((range.min + steps * step).toFixed(4));
  return Math.min(range.max, Math.max(range.min, rounded));
}

const ROW_STYLE: CSSProperties = {
  ...textStyle("panel-text"),
  display: "flex",
  alignItems: "center",
  gap: "8px",
  margin: "4px 0",
};

function RangeControl({
  id,
  label,
  value,
  range,
  step,
  unit,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  range: Readonly<RackwalkSettingsRange>;
  step: number;
  unit: string;
  onChange: (value: number) => void;
}): JSX.Element {
  return (
    <div style={ROW_STYLE}>
      <label for={id}>{label}</label>
      <input
        id={id}
        type="range"
        min={range.min}
        max={range.max}
        step={step}
        value={value}
        onInput={(event) =>
          onChange(toStep(Number((event.currentTarget as HTMLInputElement).value), range, step))
        }
      />
      <output for={id}>{`${value}${unit}`}</output>
    </div>
  );
}

function CheckControl({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div style={ROW_STYLE}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange((event.currentTarget as HTMLInputElement).checked)}
      />
      <label for={id}>{label}</label>
    </div>
  );
}

/** The state of the Focus_Switch_Key change. */
type KeyCapture =
  | { phase: "idle"; message?: string }
  | { phase: "waiting"; refused?: string }
  | { phase: "confirm"; key: string; commands: HallCommand[] };

/** The text that names the commands a new Focus_Switch_Key takes over (Requirement 17, criterion 5). */
export function displacedText(key: string, commands: readonly HallCommand[]): string {
  const label = keyLabel(key);
  const names = commands.map((command) => `"${COMMAND_DESCRIPTIONS[command]}"`).join(", ");
  const subject = commands.length === 1 ? "this command" : "these commands";
  return `${label} is the key of ${names}. As the focus switch key, ${label} will no longer start ${subject}. Use ${label} anyway?`;
}

export const FOCUS_SWITCH_CHANGE_ID = "rw-settings-focus-switch-change";
export const FOCUS_SWITCH_CONFIRM_ID = "rw-settings-focus-switch-confirm";

function FocusSwitchControl({
  current,
  onChoose,
}: {
  current: string;
  onChoose: (key: string) => void;
}): JSX.Element {
  const [capture, setCapture] = useState<KeyCapture>({ phase: "idle" });
  const confirmRef = useRef<HTMLButtonElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (capture.phase === "confirm") confirmRef.current?.focus();
  }, [capture.phase]);
  const choose = (key: string): void => {
    onChoose(key);
    setCapture({ phase: "idle", message: `Focus switch key set to ${keyLabel(key)}.` });
    changeRef.current?.focus();
  };
  const cancel = (message: string): void => {
    setCapture({ phase: "idle", message });
    changeRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (capture.phase !== "waiting") return;
    // The pressed key is taken here only: no Hall_View or overlay command, no focus move.
    event.preventDefault();
    event.stopPropagation();
    const { key } = event;
    if (key === "Escape") {
      cancel("Focus switch key unchanged.");
      return;
    }
    if (REFUSED_FOCUS_SWITCH_KEYS.has(key)) {
      setCapture({ phase: "waiting", refused: keyLabel(key) });
      return;
    }
    const commands = key === current ? [] : commandsDisplacedBy(event);
    if (commands.length === 0) choose(key);
    else setCapture({ phase: "confirm", key, commands });
  };
  const waiting = capture.phase === "waiting";
  return (
    <div>
      <div style={ROW_STYLE}>
        <span id="rw-settings-focus-switch-label">Focus switch key</span>
        <kbd>{keyLabel(current)}</kbd>
        <button
          ref={changeRef}
          id={FOCUS_SWITCH_CHANGE_ID}
          type="button"
          style={BUTTON_STYLE}
          aria-describedby="rw-settings-focus-switch-label"
          onClick={() => {
            if (capture.phase !== "waiting") setCapture({ phase: "waiting" });
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (capture.phase === "waiting") setCapture({ phase: "idle" });
          }}
        >
          {waiting ? "Press a key (Escape cancels)" : "Change"}
        </button>
      </div>
      <div role="status">
        {capture.phase === "waiting" && capture.refused !== undefined ? (
          <p style={ERROR_STYLE}>
            {`${capture.refused} cannot be the focus switch key. Press another key, or Escape to cancel.`}
          </p>
        ) : null}
        {capture.phase === "idle" && capture.message !== undefined ? (
          <p style={MUTED_STYLE}>{capture.message}</p>
        ) : null}
      </div>
      {capture.phase === "confirm" ? (
        <div role="alertdialog" aria-labelledby="rw-settings-focus-switch-question">
          <p id="rw-settings-focus-switch-question" style={MUTED_STYLE}>
            {displacedText(capture.key, capture.commands)}
          </p>
          <div style={ROW_STYLE}>
            <button
              ref={confirmRef}
              id={FOCUS_SWITCH_CONFIRM_ID}
              type="button"
              style={BUTTON_STYLE}
              onClick={() => choose(capture.key)}
            >
              {`Use ${keyLabel(capture.key)}`}
            </button>
            <button
              type="button"
              style={BUTTON_STYLE}
              onClick={() => cancel("Focus switch key unchanged.")}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The Settings_Panel; see the file header. */
export function SettingsPanel({
  controller,
  colorByModes = CORE_OFFERED_MODES,
  open = false,
  onToggle,
  soundPending = false,
}: SettingsPanelProps): JSX.Element {
  void controller.revision.value;
  const current = controller.settings.get();
  const change = controller.change;
  return (
    <details
      class={OVERLAY_CLASS}
      style={PANEL_STYLE}
      open={open}
      onToggle={
        onToggle === undefined
          ? undefined
          : (event) => onToggle((event.currentTarget as HTMLDetailsElement).open)
      }
    >
      <summary
        id={SETTINGS_PANEL_SUMMARY_ID}
        style={{ ...textStyle("panel-text"), fontWeight: 600, cursor: "pointer" }}
      >
        Settings
      </summary>
      <RangeControl
        id="rw-settings-walking-speed"
        label="Walking speed"
        value={current.walkingSpeed}
        range={WALKING_SPEED_RANGE}
        step={SETTINGS_STEPS.walkingSpeed}
        unit=" m/s"
        onChange={(walkingSpeed) => change({ walkingSpeed })}
      />
      <RangeControl
        id="rw-settings-draw-distance"
        label="Component draw distance"
        value={current.componentDrawDistance}
        range={COMPONENT_DRAW_DISTANCE_RANGE}
        step={SETTINGS_STEPS.componentDrawDistance}
        unit=" m"
        onChange={(componentDrawDistance) => change({ componentDrawDistance })}
      />
      <CheckControl
        id="rw-settings-reduced-motion"
        label="Reduce motion"
        checked={current.reducedMotion}
        onChange={(reducedMotion) => change({ reducedMotion })}
      />
      <FocusSwitchControl
        current={current.focusSwitchKey}
        onChoose={(focusSwitchKey) => change({ focusSwitchKey })}
      />
      <CheckControl
        id="rw-settings-reduced-detail"
        label="Reduced detail mode"
        checked={current.reducedDetailMode}
        onChange={(reducedDetailMode) => change({ reducedDetailMode })}
      />
      <RangeControl
        id="rw-settings-look-sensitivity"
        label="Look sensitivity"
        value={current.lookSensitivity}
        range={LOOK_SENSITIVITY_RANGE}
        step={SETTINGS_STEPS.lookSensitivity}
        unit="×"
        onChange={(lookSensitivity) => change({ lookSensitivity })}
      />
      <CheckControl
        id="rw-settings-inverted-look"
        label="Invert vertical look"
        checked={current.invertedLook}
        onChange={(invertedLook) => change({ invertedLook })}
      />
      <RangeControl
        id="rw-settings-field-of-view"
        label="Field of view"
        value={current.fieldOfView}
        range={FIELD_OF_VIEW_RANGE}
        step={SETTINGS_STEPS.fieldOfView}
        unit="°"
        onChange={(fieldOfView) => change({ fieldOfView })}
      />
      <CheckControl
        id="rw-settings-sound"
        label="Sound"
        checked={current.sound}
        onChange={(sound) => change({ sound })}
      />
      {/* While the browser holds the sound back (hall-polish task 32.8; Req 22.8). */}
      <p id={SETTINGS_SOUND_PENDING_ID} role="status" style={{ ...MUTED_STYLE, margin: 0 }}>
        {soundPending && current.sound ? SOUND_PENDING_TEXT : ""}
      </p>
      <ColorByControl
        id={SETTINGS_COLOR_BY_ID}
        modes={colorByModes}
        value={current.colorByMode}
        onChoose={(colorByMode) => change({ colorByMode })}
      />
      <button type="button" style={BUTTON_STYLE} onClick={() => controller.reset()}>
        Reset all settings to their defaults
      </button>
    </details>
  );
}
