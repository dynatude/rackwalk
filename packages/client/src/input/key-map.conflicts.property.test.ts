// Feature: hall-polish, Property 24: No two commands share a key event.
// For all key events of the key map, at most one Hall_View command matches, except that the
// escape command and the Clear_Selection_Control both match Escape.
//
// **Validates: Requirements 15.16**
//
// The bindings come from `keyBindings(focusSwitchKey)`, and the generated events draw their
// `code` and `key` values from pools that include every value the table binds, so a key that a
// later task adds to the table is covered without a change here. An event is generated the way a
// keyboard layout can produce it: a named key (Enter, Tab, Page Up, F6, an arrow, ...) with its own
// `code`, or a printable character on any character-producing physical key, with any Shift, Ctrl,
// Alt, and Meta state.
//
// A binding matches an event by the documented rules of `input/key-map.ts`: a `code` binding by the
// exact `KeyboardEvent.code`, a `key` binding by the `KeyboardEvent.key` with single letters
// compared case-insensitively and Shift checked only where the binding names it; no binding
// matches while Ctrl, Alt, or Meta is held. The Focus_Switch_Key is checked before every other
// binding (hall-view design choice 10), and the Settings_Panel lets a User give it the key of
// another command after confirming that the other command no longer starts on it (hall-polish task
// 32.1), so where the Focus_Switch_Key matches, it is the one command of the event. Otherwise the
// `code` bindings (movement and Turn_Keys) take precedence over the `key` bindings (user decision,
// design choice 16): where the event's `code` is code-bound, that command is the event's only
// command and its `key` is not matched. `matchKey` is checked against the same rules, so the oracle
// cannot drift from the implementation.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  HALL_KEY_BINDINGS,
  type HallCommand,
  type KeyBinding,
  type KeyInput,
  keyBindings,
  matchKey,
} from "./key-map.js";

const NUM_RUNS = 500;

/** The one pair of commands that Requirement 15, criterion 16 lets share a key event. */
const ESCAPE_PAIR: ReadonlySet<HallCommand> = new Set<HallCommand>(["escape", "clearSelection"]);

function isLetter(key: string): boolean {
  return key.length === 1 && key.toLowerCase() !== key.toUpperCase();
}

function bindingMatches(binding: KeyBinding, event: KeyInput): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  const { match } = binding;
  if (match.by === "code") return event.code === match.value;
  if (match.shift !== undefined && match.shift !== event.shiftKey) return false;
  if (event.key === match.value) return true;
  return (
    isLetter(event.key) &&
    isLetter(match.value) &&
    event.key.toLowerCase() === match.value.toLowerCase()
  );
}

/**
 * The distinct commands that an event starts, in table order: the Focus_Switch_Key alone where it
 * matches; otherwise the `code` bindings that match, which take precedence over every `key`
 * binding (user decision, design choice 16); otherwise the `key` bindings that match.
 */
function commandsOf(table: readonly KeyBinding[], event: KeyInput): HallCommand[] {
  const matching = table.filter((binding) => bindingMatches(binding, event));
  if (matching.some((binding) => binding.command === "focusSwitch")) return ["focusSwitch"];
  const byCode = matching.filter((binding) => binding.match.by === "code");
  const winners = byCode.length > 0 ? byCode : matching;
  return [...new Set(winners.map((binding) => binding.command))];
}

// ---- Value pools, extended by every value the table binds ------------------------------------

const LETTER_CODES = Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`);
const DIGIT_CODES = Array.from({ length: 10 }, (_, i) => `Digit${i}`);
/** The physical keys that produce printable characters, whose character depends on the layout. */
const CHARACTER_CODES = new Set<string>([
  ...LETTER_CODES,
  ...DIGIT_CODES,
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Backquote",
  "Comma",
  "Period",
  "Slash",
  "IntlBackslash",
]);

const PRINTABLE_KEYS = new Set<string>([
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  ...",.;:'\"/?\\|[]{}-_=+`~!@#$%^&*()<>",
  "é",
  "ü",
  "ß",
  "ç",
]);

const FUNCTION_KEYS = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);

/** Named keys, each with the physical keys that produce it on every layout. */
const NAMED_KEYS = new Map<string, string[]>([
  ["Enter", ["Enter", "NumpadEnter"]],
  ["Tab", ["Tab"]],
  ["Escape", ["Escape"]],
  [" ", ["Space"]],
  ["Backspace", ["Backspace"]],
  ["Delete", ["Delete", "NumpadDecimal"]],
  ["Insert", ["Insert", "Numpad0"]],
  ["Home", ["Home", "Numpad7"]],
  ["End", ["End", "Numpad1"]],
  ["PageUp", ["PageUp", "Numpad9"]],
  ["PageDown", ["PageDown", "Numpad3"]],
  ["ArrowUp", ["ArrowUp", "Numpad8"]],
  ["ArrowDown", ["ArrowDown", "Numpad2"]],
  ["ArrowLeft", ["ArrowLeft", "Numpad4"]],
  ["ArrowRight", ["ArrowRight", "Numpad6"]],
  ...FUNCTION_KEYS.map((key): [string, string[]] => [key, [key]]),
]);

for (const { match } of HALL_KEY_BINDINGS) {
  if (match.by === "code") {
    if (/^(Key|Digit)/.test(match.value)) CHARACTER_CODES.add(match.value);
    else if (!CHARACTER_CODES.has(match.value)) {
      const codes = NAMED_KEYS.get(match.value) ?? [];
      if (!codes.includes(match.value)) NAMED_KEYS.set(match.value, [...codes, match.value]);
    }
  } else if (match.value.length === 1 && match.value !== " ") {
    PRINTABLE_KEYS.add(match.value);
    if (isLetter(match.value)) {
      PRINTABLE_KEYS.add(match.value.toLowerCase());
      PRINTABLE_KEYS.add(match.value.toUpperCase());
    }
  } else if (!NAMED_KEYS.has(match.value)) {
    NAMED_KEYS.set(match.value, [match.value]);
  }
}

/** Ctrl, Alt, and Meta each held in about one event in eight; Shift in half. */
const arbCommandModifier = fc.oneof(
  { weight: 7, arbitrary: fc.constant(false) },
  { weight: 1, arbitrary: fc.constant(true) },
);
const arbModifiers = fc.record({
  shiftKey: fc.boolean(),
  ctrlKey: arbCommandModifier,
  altKey: arbCommandModifier,
  metaKey: arbCommandModifier,
});

const arbNamedEvent = fc
  .constantFrom(...NAMED_KEYS.entries())
  .chain(([key, codes]) => fc.record({ key: fc.constant(key), code: fc.constantFrom(...codes) }));

/** The values the table binds, drawn as often as all other values together. */
const BOUND_CODES = [...CHARACTER_CODES].filter((code) =>
  HALL_KEY_BINDINGS.some(({ match }) => match.by === "code" && match.value === code),
);
const BOUND_KEYS = [...PRINTABLE_KEYS].filter((key) =>
  HALL_KEY_BINDINGS.some(
    ({ match }) =>
      match.by === "key" &&
      (match.value === key || (isLetter(key) && match.value === key.toLowerCase())),
  ),
);

function biased(bound: string[], all: Iterable<string>): fc.Arbitrary<string> {
  const every = fc.constantFrom(...all);
  return bound.length === 0 ? every : fc.oneof(fc.constantFrom(...bound), every);
}

const arbCharacterEvent = fc.record({
  key: biased(BOUND_KEYS, PRINTABLE_KEYS),
  code: biased(BOUND_CODES, CHARACTER_CODES),
});

const arbKeyEvent: fc.Arbitrary<KeyInput> = fc
  .tuple(fc.oneof(arbNamedEvent, arbCharacterEvent), arbModifiers)
  .map(([{ key, code }, modifiers]) => ({ key, code, ...modifiers }));

/** The keys the Settings_Panel refuses as the Focus_Switch_Key (hall-polish task 32.1). */
const REFUSED_FOCUS_SWITCH_KEYS = new Set(["Tab", "Shift", "Control", "Alt", "Meta"]);

const arbFocusSwitchKey = fc
  .constantFrom(...new Set([...FUNCTION_KEYS, ...NAMED_KEYS.keys(), ...PRINTABLE_KEYS]))
  .filter((key) => !REFUSED_FOCUS_SWITCH_KEYS.has(key));

describe("Feature: hall-polish, Property 24: No two commands share a key event", () => {
  it("starts at most one command per key event, except escape and clearSelection on Escape", () => {
    fc.assert(
      fc.property(arbFocusSwitchKey, arbKeyEvent, (focusSwitchKey, event) => {
        const table = keyBindings(focusSwitchKey);
        const commands = commandsOf(table, event);
        if (commands.length > 1) {
          expect(commands.every((command) => ESCAPE_PAIR.has(command))).toBe(true);
          expect(event.key).toBe("Escape");
        }
        expect(matchKey(event, focusSwitchKey)).toBe(commands[0]);
      }),
      {
        numRuns: NUM_RUNS,
        examples: [
          [
            "F6",
            {
              key: "Escape",
              code: "Escape",
              shiftKey: false,
              ctrlKey: false,
              altKey: false,
              metaKey: false,
            },
          ],
          // A code-bound key producing a key-bound character: the code binding wins.
          [
            "F6",
            {
              key: "c",
              code: "KeyA",
              shiftKey: false,
              ctrlKey: false,
              altKey: false,
              metaKey: false,
            },
          ],
          [
            "F6",
            {
              key: "Tab",
              code: "Tab",
              shiftKey: true,
              ctrlKey: false,
              altKey: false,
              metaKey: false,
            },
          ],
        ],
      },
    );
  });
});
