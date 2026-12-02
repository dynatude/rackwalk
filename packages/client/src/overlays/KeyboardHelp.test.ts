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
import { KEYBOARD_HELP_SUMMARY_ID, KeyboardHelp } from "./KeyboardHelp.js";

afterEach(cleanUpOverlays);

/** The rows of the key table only; the Pointer_Entry group has a table of its own. */
function listed(root: HTMLElement): { description: string; keys: string[] }[] {
  const keyTable = [...root.querySelectorAll("table")].find(
    (table) => textOf(query(table, "caption")) === "Hall view keyboard commands",
  );
  if (keyTable === undefined) throw new Error("no key table");
  return [...keyTable.querySelectorAll("tbody tr")].map((row) => ({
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
    // hall-polish task 19.5: the key that opens the Keyboard_Help (Req 10.17, 15.15).
    expect(keysOf(root, COMMAND_DESCRIPTIONS.keyboardHelp)).toEqual(["?"]);
    // hall-polish task 19.7: the Back key (Req 15.12, 15.15).
    expect(keysOf(root, COMMAND_DESCRIPTIONS.back)).toEqual(["Backspace"]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  // Bugfix `turning-needs-right-button`, task 5.3 (Requirements 13.6, 9.1, 9.2, 9.4, 9.5, 9.6,
  // 9.7, 9.9).
  it("lists the turn and step entries, with the turns after Step right and before Look up", () => {
    const root = mount(h(KeyboardHelp, { focusSwitchKey: "F6", open: true }));
    expect(keysOf(root, "Turn left")).toEqual(["Q", "Left arrow"]);
    expect(keysOf(root, "Turn right")).toEqual(["E", "Right arrow"]);
    expect(keysOf(root, "Step left")).toEqual(["A"]);
    expect(keysOf(root, "Step right")).toEqual(["D"]);
    const descriptions = listed(root).map((entry) => entry.description);
    const stepRight = descriptions.indexOf("Step right");
    expect(descriptions.slice(stepRight, stepRight + 4)).toEqual([
      "Step right",
      "Turn left",
      "Turn right",
      "Look up",
    ]);
  });

  it("shows the Pointer_Entry group after the key table, with plain-text gestures", async () => {
    const root = mount(h(KeyboardHelp, { focusSwitchKey: "F6", open: true }));
    const tables = [...root.querySelectorAll("table")];
    const captions = tables.map((table) => textOf(query(table, "caption")));
    expect(captions).toEqual(["Hall view keyboard commands", "Pointer and touchpad"]);
    const group = tables[1];
    if (group === undefined) throw new Error("no pointer group");
    const rows = [...group.querySelectorAll("tbody tr")].map((row) => ({
      description: textOf(query(row, "th")),
      gesture: textOf(query(row, "td")),
    }));
    expect(rows).toEqual([
      { description: "Look around", gesture: "right-click and hold and move the mouse" },
      { description: "Turn", gesture: "scroll sideways with two fingers on a touchpad" },
    ]);
    expect(group.querySelectorAll("kbd")).toHaveLength(0);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("gives its summary the focus id and reports each toggle of the disclosure", () => {
    const toggles: boolean[] = [];
    const root = mount(
      h(KeyboardHelp, { focusSwitchKey: "F6", onToggle: (open) => toggles.push(open) }),
    );
    const summary = query<HTMLElement>(root, `#${KEYBOARD_HELP_SUMMARY_ID}`);
    expect(summary.tagName).toBe("SUMMARY");
    summary.focus();
    expect(document.activeElement).toBe(summary);
    const details = query<HTMLDetailsElement>(root, "details");
    // Setting `open` fires the disclosure's own toggle event, as a click on the summary does.
    details.open = true;
    expect(toggles).toEqual([true]);
  });

  it("lists the configured Focus_Switch_Key and starts closed by default", () => {
    const root = mount(h(KeyboardHelp, { focusSwitchKey: "F2" }));
    expect(query<HTMLDetailsElement>(root, "details").open).toBe(false);
    expect(keysOf(root, COMMAND_DESCRIPTIONS.focusSwitch)).toEqual(["F2"]);
    expect(listed(root).some((entry) => entry.keys.includes("F6"))).toBe(false);
  });
});
