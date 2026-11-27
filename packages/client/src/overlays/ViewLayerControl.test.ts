// @vitest-environment happy-dom
// DOM tests of the View_Layer_Control (hall-view tasks.md, task 14.8; Requirement 9, criterion 11;
// Requirement 10, criterion 12): one row per enabled Extension that declares a View_Layer, each a
// native checkbox in the tab order whose activation turns the View_Layer on or off, and an axe
// check of the control.
//
// happy-dom does not turn a Space key press into a checkbox activation, so the tests focus the
// checkbox and call `click()`, which is the activation that Space performs in a browser. The
// browser-mode suite (task 14.10) presses the real keys.
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  axeViolations,
  cleanUpOverlays,
  describeViolations,
  mount,
  overlayStore,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { ViewLayerControl } from "./ViewLayerControl.js";

afterEach(cleanUpOverlays);

function rows(root: HTMLElement): { name: string; checked: boolean; state: string }[] {
  return [...root.querySelectorAll("li label")].map((label) => {
    const [name, state] = [...label.querySelectorAll("span")].map(textOf);
    const box = label.querySelector<HTMLInputElement>("input[type=checkbox]");
    return { name: name ?? "", checked: box?.checked ?? false, state: state ?? "" };
  });
}

function checkbox(root: HTMLElement, index: number): HTMLInputElement {
  const box = root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[index];
  if (box === undefined) throw new Error(`no checkbox ${index}`);
  return box;
}

describe("ViewLayerControl (Req 9.11, 10.12)", () => {
  it("lists one row per Extension that declares a View_Layer, with whether it is on", async () => {
    const { store } = overlayStore();
    const root = mount(h(ViewLayerControl, { store }));
    expect(textOf(root.querySelector("h2") ?? root)).toBe("View layers");
    // The Plain Extension declares no View_Layer and has no row.
    expect(rows(root)).toEqual([
      { name: "Network", checked: true, state: "On" },
      { name: "Power cabling", checked: true, state: "On" },
    ]);
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("turns the focused View_Layer off and on again from the keyboard activation", async () => {
    const { store, settings } = overlayStore();
    const root = mount(h(ViewLayerControl, { store }));
    const network = checkbox(root, 0);
    expect(network.disabled).toBe(false);
    expect(network.tabIndex).toBe(0);

    network.focus();
    expect(document.activeElement).toBe(network);
    update(() => network.click());
    expect(store.layersOn.value.has("Network")).toBe(false);
    expect(store.layersOn.value.has("Power")).toBe(true);
    expect(settings.get().viewLayersOn).toEqual({ Network: false });
    expect(rows(root)[0]).toEqual({ name: "Network", checked: false, state: "Off" });
    expect(document.activeElement).toBe(network);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => network.click());
    expect(store.layersOn.value.has("Network")).toBe(true);
    expect(rows(root)[0]).toEqual({ name: "Network", checked: true, state: "On" });
  });

  it("says so when no enabled Extension declares a View_Layer", () => {
    const { store } = overlayStore();
    const root = mount(h(ViewLayerControl, { store }));
    update(() => store.setDataHallList({ dataHalls: new Map(), declarations: [] }));
    expect(root.querySelector("input")).toBeNull();
    expect(textOf(root)).toContain("No enabled extension adds a view layer.");
  });
});
