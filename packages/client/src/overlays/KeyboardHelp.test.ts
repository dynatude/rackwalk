// @vitest-environment happy-dom
// DOM tests of the Keyboard_Help (hall-view tasks.md, task 14.8; Requirement 9, criterion 9): one
// table row per entry of the key map's help list with its keys, including the configured
// Focus_Switch_Key, inside a disclosure, and an axe check of the open list.
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  axeViolations,
  cleanUpOverlays,
  describeViolations,
  mount,
  query,
  textOf,
} from "../../test/support/overlay-dom.js";
import { COMMAND_DESCRIPTIONS, keyboardHelp } from "../input/key-map.js";
import { KeyboardHelp } from "./KeyboardHelp.js";

afterEach(cleanUpOverlays);

function listed(root: HTMLElement): { description: string; keys: string[] }[] {
  return [...root.querySelectorAll("tbody tr")].map((row) => ({
    description: textOf(query(row, "th")),
    keys: [...row.querySelectorAll("kbd")].map(textOf),
  }));
}

function keysOf(root: HTMLElement, description: string): string[] {
  return listed(root).find((entry) => entry.description === description)?.keys ?? [];
}

describe("KeyboardHelp (Req 9.9)", () => {
  it("lists every command of the key map with its keys", async () => {
    const root = mount(h(KeyboardHelp, { focusSwitchKey: "F6", open: true }));
    const details = query<HTMLDetailsElement>(root, "details");
    expect(details.open).toBe(true);
    expect(textOf(query(details, "summary"))).toBe("Keyboard help");
    expect(listed(root)).toEqual(
      keyboardHelp("F6").map((entry) => ({ description: entry.description, keys: entry.keys })),
    );
    expect(keysOf(root, COMMAND_DESCRIPTIONS.focusSwitch)).toEqual(["F6"]);
    expect(keysOf(root, COMMAND_DESCRIPTIONS.faceOtherPanel).length).toBeGreaterThan(0);
    // The look keys (bugfix `low-equipment-not-visible`, task 4.5).
    expect(keysOf(root, "Look up")).toEqual(["Page Up"]);
    expect(keysOf(root, "Look down")).toEqual(["Page Down"]);
    expect(keysOf(root, "Level the view")).toEqual(["End"]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("lists the configured Focus_Switch_Key and starts closed by default", () => {
    const root = mount(h(KeyboardHelp, { focusSwitchKey: "F2" }));
    expect(query<HTMLDetailsElement>(root, "details").open).toBe(false);
    expect(keysOf(root, COMMAND_DESCRIPTIONS.focusSwitch)).toEqual(["F2"]);
    expect(listed(root).some((entry) => entry.keys.includes("F6"))).toBe(false);
  });
});
