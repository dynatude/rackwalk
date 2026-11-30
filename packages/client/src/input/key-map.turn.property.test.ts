// Feature: turning-needs-right-button, Property 4: Turn_Keys are matched by physical key
//
// **Validates: Requirements 2.1, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbTurnKeyCase,
  arbTurnKeyPress,
  TURN_KEY_CHARACTERS,
} from "../../test/support/arb/turning.js";
import { lookOf, matchKey, movementOf, turnOf } from "./key-map.js";

const RUNS = { numRuns: 200 };

function isLetter(key: string): boolean {
  return key.length === 1 && key.toLowerCase() !== key.toUpperCase();
}

/** Whether a produced key equals the Focus_Switch_Key: exactly, or as one letter in either case. */
function equalsFocusSwitchKey(key: string, focusSwitchKey: string): boolean {
  if (key === focusSwitchKey) return true;
  return (
    isLetter(key) && isLetter(focusSwitchKey) && key.toLowerCase() === focusSwitchKey.toLowerCase()
  );
}

describe("Property 4: Turn_Keys are matched by physical key", () => {
  it("matchKey gives the turn by code without Ctrl/Alt/Meta, unless the key is the Focus_Switch_Key", () => {
    let focusCases = 0;
    let turnCases = 0;
    fc.assert(
      fc.property(arbTurnKeyCase({ modifiers: "none" }), ({ input, direction, focusSwitchKey }) => {
        const command = matchKey(input, focusSwitchKey);
        if (equalsFocusSwitchKey(input.key, focusSwitchKey)) {
          focusCases++;
          expect(command).toBe("focusSwitch");
        } else {
          turnCases++;
          expect(command).toBe(direction === "left" ? "turnLeft" : "turnRight");
        }
      }),
      RUNS,
    );
    expect(focusCases).toBeGreaterThan(0);
    expect(turnCases).toBeGreaterThan(0);
  });

  it("matchKey gives no command while Ctrl, Alt, or Meta is held", () => {
    fc.assert(
      fc.property(arbTurnKeyCase({ modifiers: "some" }), ({ input, focusSwitchKey }) => {
        expect(matchKey(input, focusSwitchKey)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("turnOf gives the direction by code whatever the modifiers; movementOf and lookOf give nothing", () => {
    fc.assert(
      fc.property(arbTurnKeyPress({ modifiers: "any" }), ({ input, direction }) => {
        expect(turnOf(input)).toBe(direction);
        expect(movementOf(input)).toBeUndefined();
        // lookOf reads `key`; every character a Turn_Key can produce gives no look direction.
        if (TURN_KEY_CHARACTERS.includes(input.key)) expect(lookOf(input)).toBeUndefined();
      }),
      RUNS,
    );
  });
});
