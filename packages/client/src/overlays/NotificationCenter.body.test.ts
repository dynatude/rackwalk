// @vitest-environment happy-dom
// DOM tests of the notification body and details (hall-polish tasks.md, task 32.4; Req 11.8 to
// 11.10): the Health_State badge, the kind and name, the Short_Row_Name, Short_Rack_Name, and
// Rack_Slot, the plain reason from the Health_Rule summary or from the input values, the time since
// arrival, the details with the Health_Rule identifier and the input values, and the same body on
// a toast.
import type {
  CriticalEquipmentPart,
  EntityKey,
  HealthRuleId,
  KindName,
  RackId,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanUpOverlays,
  LAB,
  LAB_HALL,
  mount,
  NETWORK_DECL,
  overlayHallResponse,
  overlayListResponse,
  PORT_A,
  PROD,
  PROD_HALL,
  storeHarness,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList, receiveUpdate } from "../../test/support/store-feed.js";
import type { ChangeMarkClock } from "./change-marks.js";
import { NotificationCenter, NotificationToasts, TOAST_CLASS } from "./NotificationCenter.js";

afterEach(cleanUpOverlays);

function fakeClock(): ChangeMarkClock & { advance(ms: number): void } {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    now: () => now,
    setTimeout: (callback, ms) => {
      next += 1;
      timers.set(next, { at: now + ms, callback });
      return next;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        update(timer.callback);
      }
    },
  };
}

/** The fixture store with a summary for `port-down` and PORT_A Critical under that rule. */
function storeWithSummary() {
  const harness = storeHarness();
  const list = overlayListResponse();
  list.extensions = list.extensions.map((decl) =>
    decl.name === NETWORK_DECL.name
      ? { ...decl, healthRuleSummaries: { "port-down": "The port is down" } }
      : decl,
  );
  receiveList(harness.store, list);
  harness.store.openDataHall(LAB_HALL);
  const hall = overlayHallResponse();
  hall.health.items[PORT_A] = {
    state: "Critical",
    reason: {
      rule: "port-down" as HealthRuleId,
      inputs: [{ itemKey: PORT_A, signal: "linkState", value: "Down" }],
    },
  };
  receiveHall(harness.store, hall);
  return harness.store;
}

/** Host A turned Critical by its rear port; the aggregated reason carries no Health_Rule. */
const HOST_A_PART: CriticalEquipmentPart = {
  kind: "critical-equipment",
  dataHall: LAB_HALL,
  equipmentKind: "Host_Server" as KindName,
  entityName: "host-a",
  rack: "rack-1" as RackId,
  reason: {
    inputs: [{ itemKey: PORT_A, signal: "linkState", value: "Down" }],
    determinedBy: PORT_A,
  },
};

/** An Equipment item of a Data_Hall that is not open, with a reason without a summary. */
const PROD_PART: CriticalEquipmentPart = {
  kind: "critical-equipment",
  dataHall: PROD_HALL,
  equipmentKind: "VM_Server" as KindName,
  entityName: "db-01",
  rack: "rack-9" as RackId,
  reason: {
    rule: "vm-status-fault" as HealthRuleId,
    inputs: [{ itemKey: "c2:db-01" as EntityKey, signal: "status", value: "fault" }],
  },
};

const updateOf = (connectionId: typeof LAB, part: CriticalEquipmentPart): StateSyncUpdate => ({
  connectionId,
  parts: [part],
});

describe("the notification body (Req 11.8, 11.10)", () => {
  it("shows the badge, kind, name, short names, slot, plain reason, and time since arrival", () => {
    const store = storeWithSummary();
    const clock = fakeClock();
    const root = mount(h(NotificationCenter, { store, clock }));
    update(() => receiveUpdate(store, updateOf(LAB, HOST_A_PART)));
    const entry = () => {
      const li = root.querySelector("li");
      if (li === null) throw new Error("no notification entry");
      return li;
    };
    const text = textOf(entry());
    expect(text).toContain("Critical");
    expect(text).toContain("Host Server host-a");
    expect(text).toContain("Row row-1 (az-1), Rack rack-1, slot 1, region-1 (Lab)");
    // The summary of the determining port's own Health_Rule.
    expect(text).toContain("The port is down");
    expect(text).not.toContain("linkState");
    expect(text).toContain("just now");

    clock.advance(2 * 60_000);
    expect(textOf(entry())).toContain("2 min ago");

    // A notification of a Data_Hall that is not open: the Rack, and the input values.
    update(() => receiveUpdate(store, updateOf(PROD, PROD_PART)));
    const newest = textOf(entry());
    expect(newest).toContain("VM Server db-01");
    expect(newest).toContain("Rack rack-9, region-a (Prod)");
    expect(newest).not.toContain("Row ");
    expect(newest).toContain("status is fault");
  });

  it("opens the details with the Health_Rule identifier and the input values (Req 11.9)", () => {
    const store = storeWithSummary();
    const root = mount(h(NotificationCenter, { store, clock: fakeClock() }));
    update(() => receiveUpdate(store, updateOf(LAB, HOST_A_PART)));
    const details = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Details",
    );
    if (details === undefined) throw new Error("no Details control");
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(textOf(root)).not.toContain("Health_Rule: port-down");

    update(() => details.click());
    expect(details.getAttribute("aria-expanded")).toBe("true");
    const shown = root.querySelector(`#${details.getAttribute("aria-controls")}`);
    expect(shown).not.toBeNull();
    expect(textOf(shown as Element)).toContain("Health_Rule: port-down");
    expect(textOf(shown as Element)).toContain("linkState = Down (");
  });

  it("shows the same body on the toast", () => {
    const store = storeWithSummary();
    const clock = fakeClock();
    const root = mount(
      h(NotificationToasts, { store, clock, onGoTo: () => {}, reducedMotion: () => true }),
    );
    update(() => receiveUpdate(store, updateOf(LAB, HOST_A_PART)));
    const toast = root.querySelector(`.${TOAST_CLASS}`);
    if (toast === null) throw new Error("no toast");
    const text = textOf(toast);
    expect(text).toContain("Critical");
    expect(text).toContain("Host Server host-a");
    expect(text).toContain("Row row-1 (az-1), Rack rack-1, slot 1, region-1 (Lab)");
    expect(text).toContain("The port is down");
    expect(text).toContain("just now");
  });
});
