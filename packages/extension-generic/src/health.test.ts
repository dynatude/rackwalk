// Unit tests of the Generic_Extension's Health_Rule conditions (generic-resources Req 3.1 to 3.4).
import { type HealthConditionInput, STATUS_SIGNAL } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { GENERIC_CONDITIONS } from "./health.js";

function input(status?: string): HealthConditionInput {
  return {
    own: status === undefined ? {} : { [STATUS_SIGNAL]: status },
    fields: {},
    related: [],
    settings: {},
  };
}

const cases: ReadonlyArray<[keyof typeof GENERIC_CONDITIONS, string]> = [
  ["statusFault", "fault"],
  ["statusWarning", "warning"],
  ["statusOk", "ok"],
];

describe("GENERIC_CONDITIONS", () => {
  for (const [name, matching] of cases) {
    describe(name, () => {
      const condition = GENERIC_CONDITIONS[name];

      it.each(["ok", "warning", "fault"])("on status %s", (status) => {
        expect(condition(input(status))).toBe(status === matching);
      });

      it("does not match another value", () => {
        expect(condition(input("impaired"))).toBe(false);
      });

      it("does not match an item without status", () => {
        expect(condition(input())).toBe(false);
      });
    });
  }
});
