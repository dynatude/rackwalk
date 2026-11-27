// @vitest-environment happy-dom
// DOM tests of the Association_Panel's Go_To_Controls (hall-view tasks.md, task 14.8;
// Requirement 5, criteria 7 to 9 and 24): one Go_To_Control per placed Associated_Item, named
// after the panel and the item it goes to, that hands the Front_Panel or, for a rear Component,
// the Rear_Panel to `onGoTo` and leaves the selection as it is; with an axe check of the panel.
import { h } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  axeViolations,
  cleanUpOverlays,
  describeViolations,
  HOST_A,
  HOST_B,
  mount,
  NET,
  overlayStore,
  PORT_A,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { AssociationPanel } from "./AssociationPanel.js";

afterEach(cleanUpOverlays);

function goToControls(root: HTMLElement): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => textOf(button) === "Go to",
  );
}

function goTo(root: HTMLElement, label: string): HTMLButtonElement {
  const button = goToControls(root).find((b) => b.getAttribute("aria-label") === label);
  if (button === undefined) throw new Error(`no Go_To_Control "${label}"`);
  return button;
}

describe("AssociationPanel Go_To_Controls (Req 5.7, 5.8, 5.9, 5.24)", () => {
  it("renders nothing while nothing is selected", () => {
    const { store } = overlayStore();
    const root = mount(h(AssociationPanel, { store, onGoTo: vi.fn() }));
    expect(root.childElementCount).toBe(0);
  });

  it("goes to the rear or front panel of each member of the Selected_Group_Entity", async () => {
    const { store } = overlayStore();
    const onGoTo = vi.fn();
    const root = mount(h(AssociationPanel, { store, onGoTo }));
    update(() => store.selectGroupEntity(NET));
    expect(textOf(query(root, "h2"))).toBe("Members of net-1");

    const rear = goTo(root, "Go to the rear panel of c1:port-a of c1:host-a");
    const front = goTo(root, "Go to the front panel of c1:port-b of c1:host-b");
    expect(goToControls(root)).toHaveLength(2);
    for (const button of goToControls(root)) expect(button.type).toBe("button");
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    const selection = store.selection.value;
    update(() => rear.click());
    expect(onGoTo).toHaveBeenLastCalledWith({ equipment: HOST_A, face: "rear" });
    update(() => front.click());
    expect(onGoTo).toHaveBeenLastCalledWith({ equipment: HOST_B, face: "front" });
    expect(store.selection.value).toBe(selection);
  });

  it("goes to the other end of a selected Component's Link", async () => {
    const { store } = overlayStore();
    const onGoTo = vi.fn();
    const root = mount(h(AssociationPanel, { store, onGoTo }));
    update(() => store.selectItem(PORT_A));
    expect(textOf(query(root, "h2"))).toBe("Associated with c1:port-a");
    expect(goToControls(root).length).toBeGreaterThan(0);
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => goTo(root, "Go to the front panel of c1:port-b of c1:host-b").click());
    expect(onGoTo).toHaveBeenLastCalledWith({ equipment: HOST_B, face: "front" });
    expect(store.selection.value).toEqual({ kind: "item", key: PORT_A });
  });
});
