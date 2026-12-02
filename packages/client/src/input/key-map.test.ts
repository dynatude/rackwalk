import { describe, expect, it } from "vitest";
import {
  COMMAND_DESCRIPTIONS,
  HALL_KEY_BINDINGS,
  type HallCommand,
  isFocusSwitchKey,
  type KeyInput,
  keyBindings,
  keyboardHelp,
  lookOf,
  matchKey,
  movementOf,
  POINTER_HELP,
  type PointerAction,
  turnOf,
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
    expect(matchKey(press("ArrowRight", "ArrowRight", { shiftKey: true }), "F6")).toBe("turnRight");
  });

  it("ignores the character on AZERTY: KeyQ ('a') turns left and KeyZ ('w') does not move (Req 9.7)", () => {
    // AZERTY puts "a" on the Q position and "w" on the Z position; neither is a W/A/S/D code.
    expect(matchKey(press("KeyQ", "a"), "F6")).toBe("turnLeft");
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

  // hall-polish task 19.5 (Requirement 10, criterion 17).
  it("matches ? by the character, with Shift ignored, on any layout", () => {
    expect(matchKey(press("Slash", "?", { shiftKey: true }), "F6")).toBe("keyboardHelp");
    // AZERTY: ? is Shift+M position (`code` "KeyM"); matched by the key, not the code.
    expect(matchKey(press("KeyM", "?", { shiftKey: true }), "F6")).toBe("keyboardHelp");
    expect(matchKey(press("Slash", "/"), "F6")).toBeUndefined();
    expect(matchKey(press("Slash", "?", { shiftKey: true, ctrlKey: true }), "F6")).toBeUndefined();
    expect(keyboardHelp("F6").find((entry) => entry.id === "keyboardHelp")?.keys).toEqual(["?"]);
  });

  // hall-polish task 19.7 (Requirement 15, criteria 12 and 15).
  it("matches Backspace by the key as Back, and lists it in the Keyboard_Help", () => {
    expect(matchKey(press("Backspace", "Backspace"), "F6")).toBe("back");
    expect(matchKey(press("Backspace", "Backspace", { shiftKey: true }), "F6")).toBe("back");
    expect(matchKey(press("Backspace", "Backspace", { altKey: true }), "F6")).toBeUndefined();
    expect(keyboardHelp("F6").find((entry) => entry.id === "back")?.keys).toEqual(["Backspace"]);
  });

  // hall-polish task 20.6 (Requirement 14, criterion 1).
  it("matches I by the character as the Filter panel, and lists it in the Keyboard_Help", () => {
    expect(matchKey(press("KeyI", "i"), "F6")).toBe("filterPanel");
    expect(matchKey(press("KeyI", "I", { shiftKey: true }), "F6")).toBe("filterPanel");
    expect(keyboardHelp("F6").find((entry) => entry.id === "filterPanel")?.keys).toEqual(["I"]);
  });

  // hall-polish task 21.4 (Requirement 10, criterion 15).
  it("matches R by the character as the Position_Readout, and lists it in the Keyboard_Help", () => {
    expect(matchKey(press("KeyR", "r"), "F6")).toBe("positionReadout");
    expect(matchKey(press("KeyR", "R", { shiftKey: true }), "F6")).toBe("positionReadout");
    expect(keyboardHelp("F6").find((e) => e.id === "positionReadout")?.keys).toEqual(["R"]);
  });

  // hall-polish task 22.1 (Requirement 12, criterion 1).
  it("matches L by the character as the Legend, and lists it in the Keyboard_Help", () => {
    expect(matchKey(press("KeyL", "l"), "F6")).toBe("legend");
    expect(matchKey(press("KeyL", "L", { shiftKey: true }), "F6")).toBe("legend");
    expect(keyboardHelp("F6").find((e) => e.id === "legend")?.keys).toEqual(["L"]);
  });

  // hall-polish task 22.7 (Requirement 20, criteria 1 to 4).
  it("matches H, F, P, and G by the character as the presentation aids, and lists them", () => {
    expect(matchKey(press("KeyH", "h"), "F6")).toBe("hidePanels");
    expect(matchKey(press("KeyF", "F", { shiftKey: true }), "F6")).toBe("fullScreen");
    expect(matchKey(press("KeyP", "p"), "F6")).toBe("picture");
    expect(matchKey(press("KeyG", "g"), "F6")).toBe("guidedWalk");
    expect(matchKey(press("KeyP", "p", { ctrlKey: true }), "F6")).toBeUndefined();
    const keysOf = (id: string) => keyboardHelp("F6").find((e) => e.id === id)?.keys;
    expect([
      keysOf("hidePanels"),
      keysOf("fullScreen"),
      keysOf("picture"),
      keysOf("guidedWalk"),
    ]).toEqual([["H"], ["F"], ["P"], ["G"]]);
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

  // Bugfix `low-equipment-not-visible`, task 4.5: the look keys (Requirement 2.3).
  it("matches the look keys by KeyboardEvent.key, with Shift ignored", () => {
    expect(matchKey(press("PageUp", "PageUp"), "F6")).toBe("lookUp");
    expect(matchKey(press("PageDown", "PageDown"), "F6")).toBe("lookDown");
    expect(matchKey(press("End", "End"), "F6")).toBe("levelView");
    // Matched by the key, whatever the code reports.
    expect(matchKey(press("Unidentified", "PageUp"), "F6")).toBe("lookUp");
    expect(matchKey(press("PageDown", "PageDown", { shiftKey: true }), "F6")).toBe("lookDown");
    expect(matchKey(press("Home", "Home"), "F6")).toBeUndefined();
  });

  it("leaves Ctrl+Page Up, Ctrl+Page Down, and other modified look keys to the browser", () => {
    expect(matchKey(press("PageUp", "PageUp", { ctrlKey: true }), "F6")).toBeUndefined();
    expect(matchKey(press("PageDown", "PageDown", { ctrlKey: true }), "F6")).toBeUndefined();
    expect(matchKey(press("PageDown", "PageDown", { altKey: true }), "F6")).toBeUndefined();
    expect(matchKey(press("End", "End", { metaKey: true }), "F6")).toBeUndefined();
  });

  it("stops a tilt on release whatever the modifiers, and only for the held look keys", () => {
    expect(lookOf(press("PageUp", "PageUp"))).toBe("up");
    expect(lookOf(press("PageDown", "PageDown", { ctrlKey: true, shiftKey: true }))).toBe("down");
    expect(lookOf(press("End", "End"))).toBeUndefined();
    expect(lookOf(press("KeyW", "w"))).toBeUndefined();
    expect(movementOf(press("PageUp", "PageUp"))).toBeUndefined();
  });

  it("keeps the Focus_Switch_Key first when it is set to a look key", () => {
    expect(matchKey(press("End", "End"), "End")).toBe("focusSwitch");
    expect(matchKey(press("PageUp", "PageUp"), "End")).toBe("lookUp");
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
    // The look keys (bugfix `low-equipment-not-visible`, task 4.5), listed after walking.
    expect(keysOf("lookUp")).toEqual(["Page Up"]);
    expect(keysOf("lookDown")).toEqual(["Page Down"]);
    expect(keysOf("levelView")).toEqual(["End"]);
    expect(help.find((entry) => entry.id === "lookUp")?.description).toBe("Look up");
    expect(help.find((entry) => entry.id === "lookDown")?.description).toBe("Look down");
    expect(help.find((entry) => entry.id === "levelView")?.description).toBe("Level the view");
    expect(ids.indexOf("turnLeft")).toBe(ids.indexOf("moveRight") + 1);
    expect(ids.indexOf("turnRight")).toBe(ids.indexOf("turnLeft") + 1);
    expect(ids.indexOf("lookUp")).toBe(ids.indexOf("turnRight") + 1);
  });
});

// Bugfix `turning-needs-right-button`, task 2.5: the turn bindings
// (Requirements 13.4, 2.1, 2.2, 2.4, 2.5, 2.6, 2.7, 3.1, 9.1, 9.2, 9.3, 9.4).
describe("turn bindings (turning-needs-right-button)", () => {
  it("gives the turn commands for Q, E, and the arrows, with Shift ignored, and A and D still step", () => {
    for (const shiftKey of [false, true]) {
      expect(matchKey(press("KeyQ", shiftKey ? "Q" : "q", { shiftKey }), "F6")).toBe("turnLeft");
      expect(matchKey(press("ArrowLeft", "ArrowLeft", { shiftKey }), "F6")).toBe("turnLeft");
      expect(matchKey(press("KeyE", shiftKey ? "E" : "e", { shiftKey }), "F6")).toBe("turnRight");
      expect(matchKey(press("ArrowRight", "ArrowRight", { shiftKey }), "F6")).toBe("turnRight");
      expect(matchKey(press("KeyA", "a", { shiftKey }), "F6")).toBe("moveLeft");
      expect(matchKey(press("KeyD", "d", { shiftKey }), "F6")).toBe("moveRight");
    }
  });

  it("matches by physical key on AZERTY: KeyQ ('a') turns left, KeyA ('q') steps left", () => {
    expect(matchKey(press("KeyQ", "a"), "F6")).toBe("turnLeft");
    expect(matchKey(press("KeyA", "q"), "F6")).toBe("moveLeft");
  });

  it("leaves the turn keys with Ctrl, Alt, or Meta to the browser, Alt+Left included", () => {
    const turnKeys: [string, string][] = [
      ["KeyQ", "q"],
      ["KeyE", "e"],
      ["ArrowLeft", "ArrowLeft"],
      ["ArrowRight", "ArrowRight"],
    ];
    for (const [code, key] of turnKeys) {
      for (const mod of ["ctrlKey", "altKey", "metaKey"] as const) {
        expect(matchKey(press(code, key, { [mod]: true }), "F6")).toBeUndefined();
      }
    }
    expect(matchKey(press("ArrowLeft", "ArrowLeft", { altKey: true }), "F6")).toBeUndefined();
  });

  it("stops a turn on release whatever the modifiers, and only for the Turn_Keys", () => {
    const all = { shiftKey: true, ctrlKey: true, altKey: true, metaKey: true };
    expect(turnOf(press("KeyQ", "q"))).toBe("left");
    expect(turnOf(press("ArrowLeft", "ArrowLeft", { altKey: true }))).toBe("left");
    expect(turnOf(press("KeyE", "e", { ctrlKey: true }))).toBe("right");
    expect(turnOf(press("ArrowRight", "ArrowRight", all))).toBe("right");
    expect(turnOf(press("KeyQ", "a", { metaKey: true }))).toBe("left");
    expect(turnOf(press("KeyA", "q"))).toBeUndefined();
    expect(turnOf(press("KeyW", "w"))).toBeUndefined();
    expect(movementOf(press("ArrowLeft", "ArrowLeft"))).toBeUndefined();
    expect(movementOf(press("KeyE", "e"))).toBeUndefined();
    expect(lookOf(press("ArrowRight", "ArrowRight"))).toBeUndefined();
  });

  it("puts the turn bindings directly after the movement bindings, before the first key binding", () => {
    const commands = HALL_KEY_BINDINGS.map((binding) => binding.command);
    const isMove = (c: HallCommand) => c.startsWith("move");
    const isTurn = (c: HallCommand) => c === "turnLeft" || c === "turnRight";
    const lastIndex = (test: (c: HallCommand) => boolean) =>
      commands.reduce((last, c, i) => (test(c) ? i : last), -1);
    const lastMove = lastIndex(isMove);
    const firstTurn = commands.findIndex(isTurn);
    const lastTurn = lastIndex(isTurn);
    const firstByKey = HALL_KEY_BINDINGS.findIndex((binding) => binding.match.by === "key");
    expect(firstTurn).toBe(lastMove + 1);
    expect(commands.slice(firstTurn, lastTurn + 1).every(isTurn)).toBe(true);
    expect(firstByKey).toBe(lastTurn + 1);
    expect(HALL_KEY_BINDINGS.slice(firstTurn, lastTurn + 1).map((b) => [b.match, b.label])).toEqual(
      [
        [{ by: "code", value: "KeyQ" }, "Q"],
        [{ by: "code", value: "ArrowLeft" }, "Left arrow"],
        [{ by: "code", value: "KeyE" }, "E"],
        [{ by: "code", value: "ArrowRight" }, "Right arrow"],
      ],
    );
  });

  // hall-polish task 19.6 (Property 24; user decision): code bindings win over key bindings.
  it("gives a code-bound key its code command only: Dvorak KeyW producing ',' walks forward", () => {
    expect(matchKey(press("KeyW", ","), "F6")).toBe("moveForward");
    expect(matchKey(press("KeyA", "c"), "F6")).toBe("moveLeft");
    expect(matchKey(press("KeyE", "n"), "F6")).toBe("turnRight");
  });

  it("gives the focus switch to a Focus_Switch_Key of 'q' over KeyQ producing 'q'", () => {
    expect(matchKey(press("KeyQ", "q"), "q")).toBe("focusSwitch");
    expect(matchKey(press("KeyQ", "a"), "q")).toBe("turnLeft");
  });

  it("lists the turn, step, and walk entries with their keys in the Keyboard_Help", () => {
    const help = keyboardHelp("F6");
    const entry = (id: string) => help.find((e) => e.id === id);
    const expected: [HallCommand, string, string[]][] = [
      ["turnLeft", "Turn left", ["Q", "Left arrow"]],
      ["turnRight", "Turn right", ["E", "Right arrow"]],
      ["moveLeft", "Step left", ["A"]],
      ["moveRight", "Step right", ["D"]],
      ["moveForward", "Walk forward", ["W", "Up arrow"]],
      ["moveBackward", "Walk backward", ["S", "Down arrow"]],
    ];
    for (const [id, description, keys] of expected) {
      expect(entry(id)?.description).toBe(description);
      expect(entry(id)?.keys).toEqual(keys);
    }
  });
});

// Bugfix `turning-needs-right-button`, task 5.3: the Pointer_Entries (Requirements 9.5, 9.6, 9.7).
describe("POINTER_HELP (turning-needs-right-button)", () => {
  it("holds the two Pointer_Entries, and no key binding or key entry has a pointer id", () => {
    expect(POINTER_HELP).toEqual([
      {
        id: "pointerLook",
        description: "Look around",
        gesture: "right-click and hold and move the mouse",
      },
      {
        id: "pointerTurn",
        description: "Turn",
        gesture: "scroll sideways with two fingers on a touchpad",
      },
    ]);
    const pointerIds: readonly string[] = POINTER_HELP.map((entry): PointerAction => entry.id);
    for (const focusSwitchKey of ["F6", "F2"]) {
      for (const binding of keyBindings(focusSwitchKey)) {
        expect(pointerIds).not.toContain(binding.command);
      }
      for (const entry of keyboardHelp(focusSwitchKey)) {
        expect(pointerIds).not.toContain(entry.id);
      }
    }
  });
});
