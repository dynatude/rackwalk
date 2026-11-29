// The keyboard map of the Hall_View (hall-view design.md, design choices 10 and 13; Requirement 2,
// criterion 1; Requirement 9, criteria 1, 2, 7 to 9, 12 to 14) and the Keyboard_Help list that is
// built from the same table. Pure: no `three`, no DOM; events are matched on a minimal shape of
// `KeyboardEvent`, so tests need no DOM.
//
// Movement keys are matched by physical key through `KeyboardEvent.code` (`KeyW`, `KeyA`, `KeyS`,
// `KeyD`, and the arrow codes), so the keys in the W, A, S, and D positions move the camera on any
// layout. Every other command is matched by the character it produces, through
// `KeyboardEvent.key`, with single letters compared case-insensitively, so N, C, M, Enter, Space,
// Escape, Tab, the comma of the face-the-other-panel command, and the Focus_Switch_Key follow the
// layout's labels.
//
// The look keys (user decision, bugfix `low-equipment-not-visible`, Requirement 2.3) are command
// keys too, matched by `KeyboardEvent.key`: Page Up ("PageUp") and Page Down ("PageDown") tilt the
// view up and down while held, and End ("End") levels it. These named keys give the same `key` on
// every layout, Mac laptops produce them with Fn+Up, Fn+Down, and Fn+Right, and no other binding
// uses them.
//
// Modifiers: no command matches while Ctrl, Alt, or Meta is held, so browser and system shortcuts
// such as Ctrl+W, Alt+Left, Cmd+N, or Ctrl+Page Up keep their usual meaning. Shift is ignored
// except where a binding names it (Tab and Shift+Tab). The release of a movement key is matched by
// `movementOf`, and the release of a look key by `lookOf`; both ignore every modifier, so a key
// released while a modifier is held still stops the camera.
//
// The Focus_Switch_Key (Rackwalk_Settings `focusSwitchKey`, a `KeyboardEvent.key` value, default
// "F6") is checked before every other binding: it is the documented way out of the Hall_View and
// the Overlay_Panels (Requirement 9, criterion 10), so a User who configures a key that another
// command uses gets the focus switch on it.
import type { LookDirection } from "../navigation/navigation-controller.js";

/** The minimal shape of a `KeyboardEvent` that the key map reads. */
export interface KeyInput {
  code: string;
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** The movement directions of Requirement 2, criterion 1. */
export type Movement = "forward" | "left" | "backward" | "right";

/** The Hall_View keyboard commands. */
export type HallCommand =
  | "moveForward"
  | "moveLeft"
  | "moveBackward"
  | "moveRight"
  /** Tilt the view up while held (Page Up; bugfix `low-equipment-not-visible`). */
  | "lookUp"
  /** Tilt the view down while held (Page Down). */
  | "lookDown"
  /** Level the view (End). */
  | "levelView"
  /** Select the focused Equipment item, Component, or Link (Enter). */
  | "select"
  /** Enter Interactive_Mode on the focused panel, or leave it (Space). */
  | "toggleInteractive"
  /** Leave Interactive_Mode, or clear the selection when no panel is interactive (Escape). */
  | "escape"
  /** The Clear_Selection_Control (C). */
  | "clearSelection"
  /** Tab: the next Equipment item, or the next entry of the panel in Interactive_Mode. */
  | "nextFocus"
  /** Shift+Tab: the previous Equipment item or panel entry. */
  | "previousFocus"
  /** Face the other panel of the focused Equipment item (comma; Requirement 9, criteria 12, 13). */
  | "faceOtherPanel"
  /** The Next_Issue_Control (N). */
  | "nextIssue"
  /** Open the Overview_Map (M). */
  | "overviewMap"
  /** The Focus_Switch_Key (design choice 10). */
  | "focusSwitch";

/** How a binding matches an event. */
export type KeyMatch =
  | { by: "code"; value: string }
  /** `shift` true or false requires that Shift state; absent, Shift is ignored. */
  | { by: "key"; value: string; shift?: boolean };

/** One row of the key table. */
export interface KeyBinding {
  command: HallCommand;
  match: KeyMatch;
  /** The key as the Keyboard_Help names it. */
  label: string;
}

/** The movement of each movement command. */
export const MOVEMENT_OF_COMMAND: Readonly<Partial<Record<HallCommand, Movement>>> = Object.freeze({
  moveForward: "forward",
  moveLeft: "left",
  moveBackward: "backward",
  moveRight: "right",
});

/** The look direction of each held look command. */
export const LOOK_OF_COMMAND: Readonly<Partial<Record<HallCommand, LookDirection>>> = Object.freeze(
  {
    lookUp: "up",
    lookDown: "down",
  },
);

/** The fixed bindings of design choice 13, in Keyboard_Help order. */
export const HALL_KEY_BINDINGS: readonly KeyBinding[] = Object.freeze([
  { command: "moveForward", match: { by: "code", value: "KeyW" }, label: "W" },
  { command: "moveForward", match: { by: "code", value: "ArrowUp" }, label: "Up arrow" },
  { command: "moveLeft", match: { by: "code", value: "KeyA" }, label: "A" },
  { command: "moveLeft", match: { by: "code", value: "ArrowLeft" }, label: "Left arrow" },
  { command: "moveBackward", match: { by: "code", value: "KeyS" }, label: "S" },
  { command: "moveBackward", match: { by: "code", value: "ArrowDown" }, label: "Down arrow" },
  { command: "moveRight", match: { by: "code", value: "KeyD" }, label: "D" },
  { command: "moveRight", match: { by: "code", value: "ArrowRight" }, label: "Right arrow" },
  { command: "lookUp", match: { by: "key", value: "PageUp" }, label: "Page Up" },
  { command: "lookDown", match: { by: "key", value: "PageDown" }, label: "Page Down" },
  { command: "levelView", match: { by: "key", value: "End" }, label: "End" },
  { command: "select", match: { by: "key", value: "Enter" }, label: "Enter" },
  { command: "toggleInteractive", match: { by: "key", value: " " }, label: "Space" },
  { command: "escape", match: { by: "key", value: "Escape" }, label: "Escape" },
  { command: "clearSelection", match: { by: "key", value: "c" }, label: "C" },
  { command: "clearSelection", match: { by: "key", value: "Escape" }, label: "Escape" },
  { command: "nextFocus", match: { by: "key", value: "Tab", shift: false }, label: "Tab" },
  {
    command: "previousFocus",
    match: { by: "key", value: "Tab", shift: true },
    label: "Shift+Tab",
  },
  { command: "faceOtherPanel", match: { by: "key", value: "," }, label: "Comma (,)" },
  { command: "nextIssue", match: { by: "key", value: "n" }, label: "N" },
  { command: "overviewMap", match: { by: "key", value: "m" }, label: "M" },
]);

/**
 * The full key table for the configured Focus_Switch_Key: the Focus_Switch_Key first, then the
 * fixed bindings. Both `matchKey` and `keyboardHelp` read this table.
 */
export function keyBindings(focusSwitchKey: string): KeyBinding[] {
  return [
    {
      command: "focusSwitch",
      match: { by: "key", value: focusSwitchKey },
      label: keyLabel(focusSwitchKey),
    },
    ...HALL_KEY_BINDINGS,
  ];
}

/** The Keyboard_Help label of a `KeyboardEvent.key` value. */
export function keyLabel(key: string): string {
  if (key === " ") return "Space";
  if (key === ",") return "Comma (,)";
  return isLetter(key) ? key.toUpperCase() : key;
}

function isLetter(key: string): boolean {
  return key.length === 1 && key.toLowerCase() !== key.toUpperCase();
}

/** Whether `key` equals the binding value, single letters compared case-insensitively. */
function sameKey(key: string, value: string): boolean {
  if (key === value) return true;
  return isLetter(key) && isLetter(value) && key.toLowerCase() === value.toLowerCase();
}

function hasCommandModifier(event: KeyInput): boolean {
  return event.ctrlKey || event.altKey || event.metaKey;
}

function matches(binding: KeyBinding, event: KeyInput): boolean {
  const { match } = binding;
  if (match.by === "code") return event.code === match.value;
  if (match.shift !== undefined && match.shift !== event.shiftKey) return false;
  return sameKey(event.key, match.value);
}

/**
 * The Hall_View command of a key press, or undefined when the key has none or Ctrl, Alt, or Meta
 * is held. Escape gives `escape`; the shell clears the selection when no panel is interactive.
 */
export function matchKey(event: KeyInput, focusSwitchKey: string): HallCommand | undefined {
  if (hasCommandModifier(event)) return undefined;
  for (const binding of keyBindings(focusSwitchKey)) {
    if (matches(binding, event)) return binding.command;
  }
  return undefined;
}

/** Whether the event is the Focus_Switch_Key, for the Overlay_Panels' own key handling. */
export function isFocusSwitchKey(event: KeyInput, focusSwitchKey: string): boolean {
  return matchKey(event, focusSwitchKey) === "focusSwitch";
}

/**
 * The movement of a movement key by its `KeyboardEvent.code`, whatever the modifiers; for key
 * releases, so that a held movement stops when its key is released.
 */
export function movementOf(event: Pick<KeyInput, "code">): Movement | undefined {
  for (const binding of HALL_KEY_BINDINGS) {
    if (binding.match.by === "code" && binding.match.value === event.code) {
      return MOVEMENT_OF_COMMAND[binding.command];
    }
  }
  return undefined;
}

/**
 * The look direction of a held look key (Page Up, Page Down) by its `KeyboardEvent.key`, whatever
 * the modifiers; for key releases, so that a held tilt stops when its key is released.
 */
export function lookOf(event: Pick<KeyInput, "key">): LookDirection | undefined {
  for (const binding of HALL_KEY_BINDINGS) {
    if (binding.match.by === "key" && binding.match.value === event.key) {
      const look = LOOK_OF_COMMAND[binding.command];
      if (look !== undefined) return look;
    }
  }
  return undefined;
}

// ---- Keyboard_Help (Requirement 9, criterion 9) -----------------------------------------------

/** One line of the Keyboard_Help: what the keys do and the keys. */
export interface KeyboardHelpEntry {
  /** The command, or the overlay action for the keys used in the Overlay_Panels. */
  id: HallCommand | OverlayAction;
  description: string;
  keys: string[];
}

/** The overlay actions that the Keyboard_Help also lists (Requirement 9, criteria 1, 9, 11). */
export type OverlayAction = "overlayMove" | "viewLayerToggle" | "goTo";

/** The Keyboard_Help description of each Hall_View command. */
export const COMMAND_DESCRIPTIONS: Readonly<Record<HallCommand, string>> = Object.freeze({
  focusSwitch: "Move keyboard focus between the hall and the overlay panels",
  moveForward: "Walk forward",
  moveLeft: "Walk left",
  moveBackward: "Walk backward",
  moveRight: "Walk right",
  lookUp: "Look up",
  lookDown: "Look down",
  levelView: "Level the view",
  select: "Select the focused equipment, component, or link",
  toggleInteractive: "Open the focused panel for interaction, or close it",
  escape: "Close the open panel, or clear the selection when no panel is open",
  clearSelection: "Clear the selection",
  nextFocus: "Focus the next equipment, or the next item on the open panel",
  previousFocus: "Focus the previous equipment, or the previous item on the open panel",
  faceOtherPanel: "Turn to the other panel (front or rear) of the focused equipment",
  nextIssue: "Go to the next Critical or Degraded equipment",
  overviewMap: "Open the overview map",
});

/**
 * The Keyboard_Help list: one entry per Hall_View command with its keys, in the order of the key
 * table, built from `keyBindings`, then the keys that reach and operate the controls in the
 * Overlay_Panels, including the View_Layer_Control and the Go_To_Controls.
 */
export function keyboardHelp(focusSwitchKey: string): KeyboardHelpEntry[] {
  const entries: KeyboardHelpEntry[] = [];
  const byCommand = new Map<HallCommand, KeyboardHelpEntry>();
  for (const binding of keyBindings(focusSwitchKey)) {
    let entry = byCommand.get(binding.command);
    if (entry === undefined) {
      entry = {
        id: binding.command,
        description: COMMAND_DESCRIPTIONS[binding.command],
        keys: [],
      };
      byCommand.set(binding.command, entry);
      entries.push(entry);
    }
    if (!entry.keys.includes(binding.label)) entry.keys.push(binding.label);
  }
  const switchLabel = keyLabel(focusSwitchKey);
  entries.push(
    {
      id: "overlayMove",
      description: `Move between the controls of the overlay panels (after ${switchLabel})`,
      keys: ["Tab", "Shift+Tab"],
    },
    {
      id: "viewLayerToggle",
      description: `Turn the focused view layer on or off (${switchLabel}, then Tab to the view layer control)`,
      keys: ["Space"],
    },
    {
      id: "goTo",
      description: `Go to the focused associated item (${switchLabel}, then Tab to its Go to control)`,
      keys: ["Enter"],
    },
  );
  return entries;
}
