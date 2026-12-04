// @vitest-environment happy-dom
// DOM tests of the banners (hall-view tasks.md, task 14.8; Requirement 6, criteria 4, 5, and 8;
// Requirement 7, criteria 2 and 3): the Disconnected_Banner, the Stale_Indicator with the time of
// the last successful refresh, the Unavailable_Banner naming the Cloud_Connection, and the notice
// while read requests fail, each appearing and clearing as the status changes, with an axe check
// of each.
import type { CloudConnectionStatus } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  axeViolations,
  buttonByText,
  cleanUpOverlays,
  describeViolations,
  labHallUpdate,
  mount,
  overlayStore,
  query,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveUpdate } from "../../test/support/store-feed.js";
import { Banners } from "./Banners.js";

afterEach(cleanUpOverlays);

const formatTime = (epochMs: number): string => `T${epochMs}`;

function status(overrides: Partial<CloudConnectionStatus>): CloudConnectionStatus {
  return {
    lastSuccessfulRefresh: 1_000,
    refreshInterval: 30_000,
    readRequestsFailing: false,
    unavailable: false,
    ...overrides,
  };
}

function alertText(root: HTMLElement): string {
  return textOf(query(root, '[role="alert"]'));
}

function statusText(root: HTMLElement): string {
  return textOf(query(root, '[role="status"]'));
}

describe("Banners (Req 6.4, 6.5, 6.8, 7.2, 7.3)", () => {
  it("shows the Disconnected_Banner until the socket connects", async () => {
    const { store } = overlayStore();
    const root = mount(h(Banners, { store, formatTime }));
    expect(alertText(root)).toBe(
      "The connection to the Rackwalk backend is lost. The data shown may be out of date.",
    );
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => store.setConnected(true));
    expect(alertText(root)).toBe("");
    update(() => store.setConnected(false));
    expect(alertText(root)).toContain("The connection to the Rackwalk backend is lost.");
  });

  it("shows the Stale_Indicator past the Staleness_Threshold and clears it on a fresh status", async () => {
    const { store, setNow, tick } = overlayStore();
    update(() => store.setConnected(true));
    const root = mount(h(Banners, { store, formatTime }));
    expect(statusText(root)).toBe("");

    // Three Refresh_Intervals of 30 s after the refresh at 1,000 ms have passed.
    setNow(100_000);
    update(tick);
    expect(statusText(root)).toBe("The data of Lab is stale. Last successful refresh: T1000.");
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() =>
      receiveUpdate(
        store,
        labHallUpdate([
          { change: "connection-status", status: status({ lastSuccessfulRefresh: 99_000 }) },
        ]),
      ),
    );
    expect(statusText(root)).toBe("");
  });

  it("shows the Unavailable_Banner naming the Cloud_Connection while it is Unavailable", async () => {
    const { store } = overlayStore();
    update(() => store.setConnected(true));
    const root = mount(h(Banners, { store, formatTime }));
    expect(alertText(root)).toBe("");

    update(() =>
      receiveUpdate(
        store,
        labHallUpdate([{ change: "connection-status", status: status({ unavailable: true }) }]),
      ),
    );
    expect(alertText(root)).toBe("The cloud connection Lab is unavailable.");
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() =>
      receiveUpdate(store, labHallUpdate([{ change: "connection-status", status: status({}) }])),
    );
    expect(alertText(root)).toBe("");
  });

  it("states that reading is failing, with the last successful refresh", async () => {
    const { store } = overlayStore();
    update(() => store.setConnected(true));
    const root = mount(h(Banners, { store, formatTime }));
    update(() =>
      receiveUpdate(
        store,
        labHallUpdate([
          { change: "connection-status", status: status({ readRequestsFailing: true }) },
        ]),
      ),
    );
    expect(statusText(root)).toBe(
      "Reading from Lab is failing; the last known data is shown. Last successful refresh: T1000.",
    );
    expect(describeViolations(await axeViolations(root))).toEqual([]);
  });
});

describe("Banners in the No_Reader state (keyless-connections Req 2.12)", () => {
  it("shows the reason with the last refresh and a Connect control, and no Unavailable_Banner", async () => {
    const { store } = overlayStore();
    update(() => store.setConnected(true));
    const connects: string[] = [];
    const root = mount(
      h(Banners, { store, formatTime, onConnect: (id: string) => connects.push(id) }),
    );
    expect(root.querySelector("button")).toBeNull();

    update(() =>
      receiveUpdate(
        store,
        labHallUpdate([{ change: "connection-status", status: status({ noReader: true }) }]),
      ),
    );
    expect(statusText(root)).toBe(
      "Lab: Nobody who can read this account is connected. Last successful refresh: T1000.",
    );
    expect(alertText(root)).toBe("");
    expect(describeViolations(await axeViolations(root))).toEqual([]);

    update(() => buttonByText(root, "Connect").click());
    expect(connects).toEqual(["c1"]);

    update(() =>
      receiveUpdate(store, labHallUpdate([{ change: "connection-status", status: status({}) }])),
    );
    expect(statusText(root)).toBe("");
    expect(root.querySelector("button")).toBeNull();
  });

  it("says awaiting first refresh before the first refresh", () => {
    const { store } = overlayStore();
    update(() => store.setConnected(true));
    const root = mount(h(Banners, { store, formatTime, onConnect: () => {} }));
    update(() =>
      receiveUpdate(
        store,
        labHallUpdate([
          {
            change: "connection-status",
            status: status({ noReader: true, lastSuccessfulRefresh: null }),
          },
        ]),
      ),
    );
    expect(statusText(root)).toBe(
      "Lab: Nobody who can read this account is connected. Last successful refresh: awaiting first refresh.",
    );
  });
});
