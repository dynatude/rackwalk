// @vitest-environment happy-dom
// DOM tests of the Filter panel and the Overview_Map's Filter marks (hall-polish tasks.md, task
// 20.7; Requirement 14, criteria 6 to 9): checking a choice sets the Filter, the indicator shows
// that a Filter is active with the count of matching items and a clear control, the count follows
// a change set, opening another Data_Hall clears it, and the Overview_Map draws the Filter mark
// (`filterMarkPath`) on each Rack with a matching item only while a Filter is active.
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  buttonByText,
  cleanUpOverlays,
  HOST_B,
  LAB_HALL_2,
  labHallUpdate,
  mount,
  overlayStore,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveUpdate } from "../../test/support/store-feed.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { placeHall } from "../geometry/place-hall.js";
import { vec3 } from "../geometry/vec.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { FilterPanel, filterStatusText } from "./FilterPanel.js";
import { OverviewMap } from "./OverviewMap.js";
import { filterMarkPath } from "./overview-map-model.js";

afterEach(cleanUpOverlays);

/** The checkbox of `label` in the fieldset whose legend is `legend`. */
function choice(root: ParentNode, legend: string, label: string): HTMLInputElement {
  const fieldset = [...root.querySelectorAll("fieldset")].find(
    (f) => textOf(f.querySelector("legend") ?? f) === legend,
  );
  const box = [...(fieldset?.querySelectorAll("label") ?? [])].find((l) => textOf(l) === label);
  const input = box?.querySelector("input");
  if (input == null) throw new Error(`no choice ${legend} / ${label}`);
  return input;
}

function status(root: ParentNode): string | undefined {
  const node = root.querySelector('[role="status"]');
  return node === null ? undefined : textOf(node);
}

describe("FilterPanel (hall-polish Req 14.6, 14.8, 14.9)", () => {
  it("shows the indicator, the count, and a clear control only while a Filter is active", () => {
    const { store } = overlayStore();
    const root = mount(h(FilterPanel, { store, open: true }));
    expect(status(root)).toBeUndefined();
    expect(() => buttonByText(root, "Clear filter")).toThrow();

    update(() => choice(root, "Health", "Critical").click());
    expect(store.filter.value.health.has("Critical")).toBe(true);
    expect(choice(root, "Health", "Critical").checked).toBe(true);
    expect(status(root)).toBe(filterStatusText(1));
    expect(status(root)).toBe("Filter active: 1 matching equipment item");
    expect([...store.dimming.value.dimmed]).toEqual([HOST_B]);

    update(() => choice(root, "Health", "Degraded").click());
    expect(status(root)).toBe("Filter active: 2 matching equipment items");

    update(() => buttonByText(root, "Clear filter").click());
    expect(status(root)).toBeUndefined();
    expect(store.dimming.value.active).toBe(false);
    expect(choice(root, "Health", "Critical").checked).toBe(false);
  });

  it("updates the count at a change set and clears on opening another Data_Hall", () => {
    const { store } = overlayStore();
    const root = mount(h(FilterPanel, { store, open: true }));
    update(() => choice(root, "Health", "Critical").click());
    expect(status(root)).toBe(filterStatusText(1));

    update(() =>
      receiveUpdate(
        store,
        labHallUpdate([
          {
            change: "equipment-health",
            entityKey: HOST_B,
            health: { state: "Critical", reason: { inputs: [] } },
          },
        ]),
      ),
    );
    expect(status(root)).toBe(filterStatusText(2));

    update(() => store.openDataHall(LAB_HALL_2));
    expect(status(root)).toBeUndefined();
    expect(store.filter.value.health.size).toBe(0);
  });
});

describe("the Overview_Map's Filter marks (hall-polish Req 14.7)", () => {
  it("marks each Rack with a matching item while a Filter is active, and none otherwise", () => {
    const { store } = overlayStore();
    const state = store.displayed.peek();
    if (state === null) throw new Error("the Data_Hall did not load");
    const geometry = placeHall(state.layout);
    // The fixture's one Rack holds HOST_A (Critical) and HOST_B (Degraded).
    const [rack] = [...geometry.racks.values()];
    if (rack === undefined) throw new Error("no Rack");
    const root = mount(
      h(OverviewMap, {
        store,
        geometry,
        pose: { position: vec3(0, 1.6, 0), heading: 0, pitch: 0 },
        registry: buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry,
        onMove: () => {},
      }),
    );
    const marks = () => [...root.querySelectorAll('[data-filter-mark="true"]')];
    expect(marks()).toHaveLength(0);

    const panel = mount(h(FilterPanel, { store, open: true }));
    update(() => choice(panel, "Health", "Critical").click());
    expect(marks().map((m) => m.getAttribute("d"))).toEqual([filterMarkPath(rack.footprint)]);

    // A Filter that nothing matches marks no Rack.
    update(() => {
      choice(panel, "Health", "Critical").click();
      choice(panel, "Health", "Healthy").click();
    });
    expect(store.dimming.value.matching).toBe(0);
    expect(marks()).toHaveLength(0);
  });
});
