// @vitest-environment happy-dom
// DOM test of the Health_Summary change marks (hall-polish tasks.md, task 15.6; Requirement 16,
// criteria 5 and 6), with an injected clock.
import { type EntityKey, type HealthEntry, SEVERITY_ORDER } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanUpOverlays,
  HOST_A,
  HOST_B,
  LAB_HALL,
  labHallUpdate,
  mount,
  overlayHallResponse,
  overlayListResponse,
  overlayStore,
  storeHarness,
  update,
} from "../../test/support/overlay-dom.js";
import {
  GENERIC_PUBLIC_DECLARATION,
  storageHallResponse,
} from "../../test/support/storage-hall.js";
import { receiveHall, receiveList, receiveUpdate } from "../../test/support/store-feed.js";
import type { AppStore } from "../app/store.js";
import { CHANGE_MARK_MS } from "../render-model/change-pulse.js";
import type { ChangeMarkClock } from "./change-marks.js";
import { CHANGED_COUNT_SIGN, HealthSummary } from "./HealthSummary.js";
import { FORCED_ONLY_CLASS } from "./styles.js";

afterEach(cleanUpOverlays);

/** A manual clock: `advance` moves the time and runs the timeouts that fall due. */
function fakeClock() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: ChangeMarkClock = {
    now: () => now,
    setTimeout: (callback, ms) => {
      next += 1;
      timers.set(next, { at: now + ms, callback });
      return next;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id);
        update(timer.callback);
      }
    }
  };
  return { clock, advance };
}

const healthEntry = (state: "Critical" | "Healthy"): HealthEntry =>
  state === "Healthy" ? { state } : { state, reason: { inputs: [] } };

function setHealth(store: AppStore, key: EntityKey, state: "Critical" | "Healthy"): void {
  update(() =>
    receiveUpdate(
      store,
      labHallUpdate([{ change: "equipment-health", entityKey: key, health: healthEntry(state) }]),
    ),
  );
}

const marked = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('button[data-changed="true"]'),
];

describe("HealthSummary change marks (hall-polish Req 16.5, 16.6)", () => {
  it("marks each changed count for 3 seconds without relying on colour", () => {
    const { store } = overlayStore();
    const { clock, advance } = fakeClock();
    const root = mount(h(HealthSummary, { store, clock }));
    expect(marked(root)).toEqual([]);

    // HOST_B goes from Degraded to Critical: the Critical and Degraded counts change.
    setHealth(store, HOST_B, "Critical");
    const changed = marked(root);
    expect(changed.length).toBe(2);
    for (const button of changed) {
      expect(button.getAttribute("aria-label")).toMatch(/, changed$/);
      expect(button.textContent).toContain(CHANGED_COUNT_SIGN);
      expect(button.style.borderStyle).toBe("dashed");
    }
    // The mark uses the border, so no count sets an inline outline over the focus ring, and the
    // unchanged counts reserve the same border width, transparent, so the layout does not shift.
    const all = [...root.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
    const unchanged = all.filter((button) => !changed.includes(button));
    expect(unchanged.length).toBeGreaterThan(0);
    for (const button of all) expect(button.style.outline).toBe("");
    for (const button of unchanged) {
      expect(button.style.borderStyle).toBe("solid");
      expect(button.style.borderColor).toBe("transparent");
      expect(button.style.borderWidth).toBe(changed[0]?.style.borderWidth);
    }
    const labels = changed.map((b) => b.getAttribute("aria-label") ?? "");
    expect(labels.some((l) => l.includes("Critical"))).toBe(true);
    expect(labels.some((l) => l.includes("Degraded"))).toBe(true);

    advance(CHANGE_MARK_MS - 1);
    expect(marked(root).length).toBe(2);
    advance(1);
    expect(marked(root)).toEqual([]);
  });

  it("names the Health_State in text on every count, shown under forced colors (Req 23.2)", () => {
    const { store } = overlayStore();
    const root = mount(h(HealthSummary, { store, clock: fakeClock().clock }));
    const counts = [...root.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
    expect(counts.length).toBeGreaterThan(0);
    for (const button of counts) {
      const name = button.querySelector(`.${FORCED_ONLY_CLASS}`);
      expect(name?.getAttribute("aria-hidden")).toBe("true");
      const state = name?.textContent?.trim() ?? "";
      expect(SEVERITY_ORDER).toContain(state);
      expect(button.getAttribute("aria-label")).toContain(state);
    }
  });

  it("marks nothing for the Layout and state that a reconnection loads", () => {
    const { store } = overlayStore();
    const { clock } = fakeClock();
    const root = mount(h(HealthSummary, { store, clock }));
    const reloaded = overlayHallResponse();
    reloaded.health.equipment[HOST_A] = { state: "Healthy" };
    update(() => {
      expect(receiveHall(store, reloaded)).toBe(true);
    });
    expect(root.textContent).toContain("Health summary");
    expect(marked(root)).toEqual([]);
  });
});

describe("HealthSummary with Storage_Resources (generic-resources Req 12.5)", () => {
  it("counts Storage Equipment in a row of its own, apart from Generic Equipment", () => {
    const { store } = storeHarness();
    receiveList(store, { ...overlayListResponse(), extensions: [GENERIC_PUBLIC_DECLARATION] });
    update(() => {
      store.openDataHall(LAB_HALL);
      receiveHall(store, storageHallResponse());
    });
    const root = mount(h(HealthSummary, { store, clock: fakeClock().clock }));
    const rows = [...root.querySelectorAll("tbody tr")].map((row) => [
      row.querySelector("th")?.textContent,
      ...[...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
    ]);
    expect(rows).toEqual([
      [
        "Generic Equipment",
        "Generic Equipment: 0 Critical",
        "Generic Equipment: 0 Degraded",
        "Generic Equipment: 0 Unknown",
        "Generic Equipment: 1 Healthy",
      ],
      [
        "Storage Equipment",
        "Storage Equipment: 1 Critical",
        "Storage Equipment: 0 Degraded",
        "Storage Equipment: 1 Unknown",
        "Storage Equipment: 0 Healthy",
      ],
    ]);
  });
});
