// @vitest-environment happy-dom
// DOM tests of the removed-Data_Hall message (hall-view tasks.md, task 14.8; design choice 18;
// Requirement 6, criterion 11): when the current Data_Hall leaves the Data_Hall list, the message
// names it, the Hall_Selector opens, and the message goes when the User dismisses it or opens a
// Data_Hall; with an axe check of the message.
import { Fragment, h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  LAB,
  LAB_HALL,
  mount,
  overlayStore,
  PROD_HALL,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveUpdate } from "../../test/support/store-feed.js";
import type { AppStore } from "../app/store.js";
import { HallSelector } from "./HallSelector.js";
import { RemovedDataHallMessage } from "./RemovedDataHallMessage.js";

afterEach(cleanUpOverlays);

function removeLabHall(store: AppStore): void {
  update(() =>
    receiveUpdate(store, {
      connectionId: LAB,
      parts: [{ kind: "data-hall-list", added: [], removed: [LAB_HALL], changed: [] }],
    }),
  );
}

function shell(store: AppStore): HTMLElement {
  return mount(h(Fragment, null, h(RemovedDataHallMessage, { store }), h(HallSelector, { store })));
}

describe("RemovedDataHallMessage (Req 6.11)", () => {
  it("names the removed current Data_Hall and opens the Hall_Selector", async () => {
    const { store } = overlayStore();
    const root = shell(store);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector("nav")).toBeNull();

    removeLabHall(store);
    const alert = root.querySelector<HTMLElement>('[role="alert"]');
    expect(alert === null ? "" : textOf(alert.querySelector("p") ?? alert)).toBe(
      "The data hall region-1 (Lab) is no longer available.",
    );
    expect(store.currentDataHall.value).toBeNull();
    expect(root.querySelector("nav")).not.toBeNull();
    expect(textOf(root.querySelector("nav") ?? root)).not.toContain("region-1");
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => buttonByText(root, "Dismiss").click());
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(store.removedDataHallMessage.value).toBeNull();
  });

  it("goes when the User opens another Data_Hall", () => {
    const { store } = overlayStore();
    const root = shell(store);
    removeLabHall(store);
    expect(root.querySelector('[role="alert"]')).not.toBeNull();

    const prod = [...root.querySelectorAll<HTMLButtonElement>("nav li button")].find((b) =>
      textOf(b).startsWith("region-a"),
    );
    update(() => prod?.click());
    expect(store.currentDataHall.value).toBe(PROD_HALL);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });
});
