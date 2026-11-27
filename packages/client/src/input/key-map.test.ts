import { describe, expect, it } from "vitest";
import {
  COMMAND_DESCRIPTIONS,
  type HallCommand,
  isFocusSwitchKey,
  type KeyInput,
  keyboardHelp,
  matchKey,
  movementOf,
} from "./key-map.js";

function press(code: string, key: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { code, key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods };
}

describe("matchKey (design choice 13)", () => {
  it("matches movement by physical key, whatever the layout produces", () => {
    // AZERTY: the W position produces "z", the A position "q".
    expect(matchKey(press("KeyW", "z"), "F6")).toBe("moveForward");
    expect(matchKey(press("KeyA", "q"), "F6")).toBe("moveLeft");
    expect(matchKey(press("KeyS", "s"), "F6")).toBe("moveBackward");
    expect(matchKey(press("KeyD", "d"), "F6")).toBe("moveRight");
    expect(matchKey(press("ArrowUp", "ArrowUp"), "F6")).toBe("moveForward");
    expect(matchKey(press("ArrowRight", "ArrowRight", { shiftKey: true }), "F6")).toBe("moveRight");
  });

  it("ignores the character on AZERTY: KeyQ ('a') and KeyZ ('w') do not move (Req 9.7)", () => {
    // AZERTY puts "a" on the Q position and "w" on the Z position; neither is a W/A/S/D code.
    expect(matchKey(press("KeyQ", "a"), "F6")).toBeUndefined();
    expect(matchKey(press("KeyZ", "w"), "F6")).toBeUndefined();
    expect(movementOf(press("KeyQ", "a"))).toBeUndefined();
    expect(movementOf(press("KeyW", "z"))).toBe("forward");
  });

  it("matches other commands by the character, letters case-insensitively", () => {
    expect(matchKey(press("KeyN", "n"), "F6")).toBe("nextIssue");
    expect(matchKey(press("KeyN", "N", { shiftKey: true }), "F6")).toBe("nextIssue");
    expect(matchKey(press("KeyC", "C"), "F6")).toBe("clearSelection");
    // AZERTY: the comma sits on the M position, and "m" on the Semicolon position.
    expect(matchKey(press("KeyM", ","), "F6")).toBe("faceOtherPanel");
    expect(matchKey(press("Semicolon", "m"), "F6")).toBe("overviewMap");
    expect(matchKey(press("Enter", "Enter"), "F6")).toBe("select");
    expect(matchKey(press("Space", " "), "F6")).toBe("toggleInteractive");
    expect(matchKey(press("Escape", "Escape"), "F6")).toBe("escape");
  });

  it("tells Tab from Shift+Tab", () => {
    expect(matchKey(press("Tab", "Tab"), "F6")).toBe("nextFocus");
    expect(matchKey(press("Tab", "Tab", { shiftKey: true }), "F6")).toBe("previousFocus");
  });

  it("leaves keys with Ctrl, Alt, or Meta to the browser", () => {
    expect(matchKey(press("KeyW", "w", { ctrlKey: true }), "F6")).toBeUndefined();
    expect(matchKey(press("ArrowLeft", "ArrowLeft", { altKey: true }), "F6")).toBeUndefined();
    expect(matchKey(press("KeyN", "n", { metaKey: true }), "F6")).toBeUndefined();
    expect(matchKey(press("KeyX", "x"), "F6")).toBeUndefined();
  });

  it("honours the configured Focus_Switch_Key", () => {
    expect(matchKey(press("F6", "F6"), "F6")).toBe("focusSwitch");
    expect(matchKey(press("F2", "F2"), "F2")).toBe("focusSwitch");
    expect(matchKey(press("F6", "F6"), "F2")).toBeUndefined();
    expect(isFocusSwitchKey(press("KeyG", "G", { shiftKey: true }), "g")).toBe(true);
  });

  it("stops a movement on release whatever the modifiers", () => {
    expect(movementOf(press("KeyW", "w", { ctrlKey: true }))).toBe("forward");
    expect(movementOf(press("ArrowDown", "ArrowDown"))).toBe("backward");
    expect(movementOf(press("KeyN", "n"))).toBeUndefined();
  });
});

describe("keyboardHelp (Requirement 9, criterion 9)", () => {
  it("lists every command with its keys from the same table, and the overlay keys", () => {
    const help = keyboardHelp("F2");
    const ids = help.map((entry) => entry.id);
    for (const command of Object.keys(COMMAND_DESCRIPTIONS) as HallCommand[]) {
      expect(ids).toContain(command);
    }
    const keysOf = (id: string) => help.find((entry) => entry.id === id)?.keys;
    expect(keysOf("focusSwitch")).toEqual(["F2"]);
    expect(keysOf("faceOtherPanel")).toEqual(["Comma (,)"]);
    expect(keysOf("moveForward")).toEqual(["W", "Up arrow"]);
    expect(keysOf("clearSelection")).toEqual(["C", "Escape"]);
    expect(keysOf("viewLayerToggle")).toEqual(["Space"]);
    expect(help.find((entry) => entry.id === "viewLayerToggle")?.description).toContain("F2");
    expect(keysOf("goTo")).toEqual(["Enter"]);
  });
});
