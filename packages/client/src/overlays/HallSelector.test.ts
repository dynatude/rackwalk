// @vitest-environment happy-dom
// DOM tests of the Hall_Selector (hall-view tasks.md, task 14.8; Requirement 1, criterion 7): the
// Data_Halls grouped under their Cloud_Connection, each naming its Region and Health_State, opening
// a Data_Hall from the list, and an axe check of the open and the closed Hall_Selector.
import { h } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  LAB_HALL_2,
  mount,
  overlayStore,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { HallSelector } from "./HallSelector.js";

afterEach(cleanUpOverlays);

function groupsOf(root: HTMLElement): { heading: string; halls: string[][] }[] {
  return [...query(root, "nav").querySelectorAll("section")].map((section) => ({
    heading: textOf(query(section, "h3")),
    halls: [...section.querySelectorAll("li button")].map((button) =>
      [...button.querySelectorAll("span")].map(textOf),
    ),
  }));
}

describe("HallSelector (Req 1.7)", () => {
  it("groups the Data_Halls under their Cloud_Connection with the Region and Health_State", async () => {
    const { store } = overlayStore(false);
    const root = mount(h(HallSelector, { store }));

    expect(textOf(query(root, "nav h2"))).toBe("Data halls");
    expect(groupsOf(root)).toEqual([
      {
        heading: "Lab",
        halls: [
          ["region-1", "Healthy"],
          ["region-2", "Degraded"],
        ],
      },
      { heading: "Prod", halls: [["region-a", "Critical"]] },
    ]);
    // Without a current Data_Hall the list cannot be closed.
    expect(root.querySelector("[aria-expanded]")).toBeNull();
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });

  it("opens the chosen Data_Hall, closes the list, and marks the current Data_Hall on reopening", async () => {
    const { store } = overlayStore(false);
    const onOpen = vi.fn();
    const root = mount(h(HallSelector, { store, onOpen }));

    const region2 = [...root.querySelectorAll<HTMLButtonElement>("li button")].find((b) =>
      textOf(b).startsWith("region-2"),
    );
    update(() => region2?.click());
    expect(onOpen).toHaveBeenCalledWith(LAB_HALL_2);
    expect(store.currentDataHall.value).toBe(LAB_HALL_2);

    // Closed: one button opens the list again.
    expect(root.querySelector("nav")).toBeNull();
    const reopen = buttonByText(root, "Data halls");
    expect(reopen.getAttribute("aria-expanded")).toBe("false");
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => reopen.click());
    const current = query(root, 'li button[aria-current="true"]');
    expect(textOf(current).startsWith("region-2")).toBe(true);
    expect(root.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    const close = buttonByText(root, "Close the data hall list");
    expect(close.getAttribute("aria-expanded")).toBe("true");
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });
});
