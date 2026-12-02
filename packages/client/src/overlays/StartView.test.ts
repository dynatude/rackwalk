// @vitest-environment happy-dom
// DOM tests of the Start_View and the loading, failure, and empty states of the Hall_View area
// (hall-polish tasks.md, task 21.6; Requirement 10, criteria 10 to 13 and 18).
import { signal } from "@preact/signals";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import {
  buttonByText,
  cleanUpOverlays,
  LAB_HALL,
  mount,
  overlayListResponse,
  overlayStore,
  storeHarness,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import type { AppStore } from "../app/store.js";
import type { HallLoadStatus } from "../transport/hall-session.js";
import { HALL_AREA_IDS, type HallAreaClock, HallAreaState, LOADING_TICK_MS } from "./StartView.js";

afterEach(cleanUpOverlays);

function fakeClock(): HallAreaClock & { set(now: number): void; intervals: number[] } {
  let now = 0;
  const callbacks: (() => void)[] = [];
  const intervals: number[] = [];
  return {
    intervals,
    now: () => now,
    setInterval: (callback, ms) => {
      callbacks.push(callback);
      intervals.push(ms);
      return callbacks.length;
    },
    clearInterval: () => {},
    set(value) {
      now = value;
      update(() => {
        for (const callback of callbacks) callback();
      });
    },
  };
}

function render(store: AppStore, options: { reducedMotion?: boolean } = {}) {
  const loadStatus = signal<HallLoadStatus | null>(null);
  const clock = fakeClock();
  let retries = 0;
  const root = mount(
    h(HallAreaState, {
      store,
      loadStatus,
      clock,
      reducedMotion: () => options.reducedMotion ?? false,
      onRetry: () => {
        retries += 1;
      },
    }),
  );
  return { root, loadStatus, clock, retries: () => retries };
}

describe("Start_View (Req 10.10, 10.18)", () => {
  it("shows Rackwalk's name, the loading statement, then the counts, and opens the Hall_Selector", () => {
    const { store } = storeHarness();
    const { root } = render(store);
    const start = root.querySelector<HTMLElement>(`#${HALL_AREA_IDS.start}`);
    expect(start).not.toBeNull();
    expect(start?.querySelector("h1")?.textContent).toBe("Rackwalk");
    expect(start?.querySelector('[role="status"]')?.textContent).toContain(
      "Loading the list of data halls",
    );
    update(() => receiveList(store, overlayListResponse()));
    const text = textOf(start as HTMLElement);
    expect(text).toContain("Lab: 2 data halls");
    expect(text).toContain("Prod: 1 data hall");
    expect(text).not.toContain("Loading the list");
    update(() => store.setHallSelectorOpen(false));
    update(() => buttonByText(root, "Choose a data hall").click());
    expect(store.hallSelectorOpen.value).toBe(true);
  });

  it("draws the backdrop drifting, and standing still under reduced motion", () => {
    const moving = render(storeHarness().store).root;
    const still = render(storeHarness().store, { reducedMotion: true }).root;
    const backdrop = (root: HTMLElement) => root.querySelector('[data-testid="rw-start-backdrop"]');
    expect(backdrop(moving)?.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop(moving)?.querySelector("g.rw-start-drift")).not.toBeNull();
    expect(backdrop(still)).not.toBeNull();
    expect(backdrop(still)?.querySelector("g.rw-start-drift")).toBeNull();
  });
});

describe("loading, failure, and empty states (Req 10.11 to 10.13)", () => {
  it("shows the Region, each stage with the megabytes, and the elapsed seconds twice a second", () => {
    const { store } = overlayStore(false);
    update(() => store.openDataHall(LAB_HALL));
    const { root, loadStatus, clock } = render(store);
    expect(root.querySelector(`#${HALL_AREA_IDS.start}`)).toBeNull();
    update(() => {
      loadStatus.value = {
        kind: "loading",
        dataHall: LAB_HALL,
        stage: "waiting",
        bytes: 0,
        startedAt: 0,
      };
    });
    const loading = () => root.querySelector<HTMLElement>(`#${HALL_AREA_IDS.loading}`);
    expect(textOf(loading() as HTMLElement)).toContain("Opening region-1");
    expect(loading()?.querySelector('[role="status"]')?.textContent).toBe(
      "Waiting for the Rackwalk backend",
    );
    expect(textOf(loading() as HTMLElement)).toContain("0 s elapsed");
    expect(clock.intervals).toEqual([LOADING_TICK_MS]);
    expect(LOADING_TICK_MS).toBeLessThanOrEqual(500);
    clock.set(2_600);
    expect(textOf(loading() as HTMLElement)).toContain("2 s elapsed");

    update(() => {
      loadStatus.value = {
        kind: "loading",
        dataHall: LAB_HALL,
        stage: "receiving",
        bytes: 2_400_000,
        startedAt: 0,
      };
    });
    expect(loading()?.querySelector('[role="status"]')?.textContent).toBe(
      "Receiving the hall data",
    );
    expect(textOf(loading() as HTMLElement)).toContain("2.4 MB received, 2 s elapsed");
    update(() => {
      loadStatus.value = {
        kind: "loading",
        dataHall: LAB_HALL,
        stage: "building",
        bytes: 2_400_000,
        startedAt: 0,
      };
    });
    expect(loading()?.querySelector('[role="status"]')?.textContent).toBe("Building the hall");

    // The loaded Data_Hall with Racks shows none of the states.
    update(() => {
      receiveHall(
        store,
        fixedHallResponse([
          { id: "row-1", racks: [{ id: "rack-1", position: 1, slotCount: 4, placements: [] }] },
        ]),
      );
    });
    expect(root.textContent).toBe("");
  });

  it("names the Data_Hall and the failure, with controls that load it again and open the Hall_Selector", () => {
    const { store } = overlayStore(false);
    update(() => store.openDataHall(LAB_HALL));
    const t = render(store);
    update(() => {
      t.loadStatus.value = {
        kind: "failed",
        dataHall: LAB_HALL,
        failure: "The Rackwalk backend answered 503.",
        startedAt: 0,
      };
    });
    const failed = t.root.querySelector<HTMLElement>(`#${HALL_AREA_IDS.failed}`) as HTMLElement;
    expect(failed.querySelector('[role="alert"]')).not.toBeNull();
    expect(textOf(failed)).toContain("region-1");
    expect(textOf(failed)).toContain("The Rackwalk backend answered 503.");
    update(() => buttonByText(failed, "Load it again").click());
    expect(t.retries()).toBe(1);
    update(() => store.setHallSelectorOpen(false));
    update(() => buttonByText(failed, "Choose a data hall").click());
    expect(store.hallSelectorOpen.value).toBe(true);
  });

  it("states that a Data_Hall without a Rack holds no equipment yet", () => {
    const { store } = overlayStore(false);
    update(() => store.openDataHall(LAB_HALL));
    update(() => {
      receiveHall(store, fixedHallResponse([]));
    });
    const { root } = render(store);
    const empty = root.querySelector<HTMLElement>(`#${HALL_AREA_IDS.empty}`) as HTMLElement;
    expect(textOf(empty)).toContain("region-1");
    expect(textOf(empty)).toContain("This data hall holds no equipment yet.");
    update(() => store.setHallSelectorOpen(false));
    update(() => buttonByText(empty, "Choose a data hall").click());
    expect(store.hallSelectorOpen.value).toBe(true);
  });
});
