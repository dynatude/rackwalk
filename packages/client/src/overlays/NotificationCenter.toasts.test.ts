// @vitest-environment happy-dom
// DOM tests of the toasts of new Critical notifications and of the unread count of the
// Notification_Center (hall-polish tasks.md, tasks 21.5 and 21.6; Req 11.11 to 11.13): the
// duration, limit, order, focus, Go_To_Control, and reduced-motion form of the toasts, and the
// count of notifications that arrived since the User last opened the older ones.
import type { CriticalEquipmentPart, KindName, RackId, StateSyncUpdate } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanUpOverlays,
  HOST_A,
  LAB,
  LAB_HALL,
  mount,
  overlayStore,
  PORT_A,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveUpdate } from "../../test/support/store-feed.js";
import type { GoToTarget } from "../selection/association-panel.js";
import type { ChangeMarkClock } from "./change-marks.js";
import {
  NotificationCenter,
  NotificationToasts,
  OLDER_NOTIFICATIONS_ID,
  olderNotificationsText,
  TOAST_CLASS,
  TOAST_ENTER_CLASS,
  TOAST_LEAVE_CLASS,
  TOAST_MOTION_MS,
  TOAST_MS,
} from "./NotificationCenter.js";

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

function part(name: string): CriticalEquipmentPart {
  return {
    kind: "critical-equipment",
    dataHall: LAB_HALL,
    equipmentKind: "Host_Server" as KindName,
    entityName: name,
    rack: "rack-1" as RackId,
    reason: { inputs: [], determinedBy: PORT_A },
  };
}

function critical(...names: string[]): StateSyncUpdate {
  return { connectionId: LAB, parts: names.map(part) };
}

describe("Critical notification toasts (Req 11.11, 11.12)", () => {
  it("shows at most 3, newest first, for 8 s, without moving focus; grouped ones have no Go_To", () => {
    const { store } = overlayStore();
    const clock = fakeClock();
    const goTo: GoToTarget[] = [];
    let reduced = false;
    const root = mount(
      h(NotificationToasts, {
        store,
        clock,
        onGoTo: (target) => goTo.push(target),
        reducedMotion: () => reduced,
      }),
    );
    const focused = document.activeElement;
    update(() => receiveUpdate(store, critical("host-1", "host-2", "host-3", "host-4")));
    const toasts = () => [...root.querySelectorAll<HTMLElement>(`.${TOAST_CLASS}`)];
    expect(
      toasts()
        .map(textOf)
        .map((text) => /host-\d/.exec(text)?.[0]),
    ).toEqual(["host-4", "host-3", "host-2"]);
    expect(document.activeElement).toBe(focused);
    expect(toasts()[0]?.classList.contains(TOAST_ENTER_CLASS)).toBe(true);

    // The Go_To_Control faces the Rear_Panel of the rear Component's Equipment.
    update(() => toasts()[0]?.querySelector("button")?.click());
    expect(goTo).toEqual([{ equipment: HOST_A, face: "rear" }]);

    // A grouped notification has no Go_To_Control; under reduced motion no slide or fade.
    reduced = true;
    clock.advance(1_000);
    const many = Array.from({ length: 11 }, (_, i) => `vm-${i}`);
    update(() => receiveUpdate(store, critical(...many)));
    const group = toasts()[0];
    expect(textOf(group as HTMLElement)).toContain("11");
    expect(group?.querySelector("button")).toBeNull();
    expect(group?.classList.contains(TOAST_ENTER_CLASS)).toBe(false);
    expect(group?.classList.contains(TOAST_LEAVE_CLASS)).toBe(false);

    // The first three go 8 s after they came; the group 1 s later.
    clock.advance(TOAST_MS - 1_000);
    expect(toasts()).toHaveLength(1);
    clock.advance(1_000);
    expect(toasts()).toHaveLength(0);
  });

  it("slides each toast out before it goes, outside reduced motion", () => {
    const { store } = overlayStore();
    const clock = fakeClock();
    const root = mount(
      h(NotificationToasts, { store, clock, onGoTo: () => {}, reducedMotion: () => false }),
    );
    update(() => receiveUpdate(store, critical("host-1")));
    const toast = () => root.querySelector<HTMLElement>(`.${TOAST_CLASS}`);
    clock.advance(TOAST_MS - TOAST_MOTION_MS);
    expect(toast()?.classList.contains(TOAST_LEAVE_CLASS)).toBe(true);
    clock.advance(TOAST_MOTION_MS);
    expect(toast()).toBeNull();
  });
});

describe("the unread count of the Notification_Center (Req 11.13)", () => {
  it("counts the notifications that arrived since the User last opened the older ones", () => {
    const { store } = overlayStore();
    const root = mount(h(NotificationCenter, { store, newestOnly: true }));
    const control = () => {
      // The control of the older notifications; each per-item entry's Details control also has
      // `aria-expanded` (task 32.4).
      const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.getAttribute("aria-expanded") !== null && b.textContent?.startsWith("Show"),
      );
      if (button === undefined) throw new Error("no control of the older notifications");
      return button;
    };
    update(() => receiveUpdate(store, critical("host-1")));
    update(() => receiveUpdate(store, critical("host-2")));
    update(() => receiveUpdate(store, critical("host-3")));
    expect(control().textContent).toBe(olderNotificationsText(2, false, 3));
    expect(control().textContent).toBe("Show 2 older notifications (3 new)");

    // Opening the list marks every notification seen; closing it shows no count.
    update(() => control().click());
    expect(control().getAttribute("aria-expanded")).toBe("true");
    expect(root.querySelector(`#${OLDER_NOTIFICATIONS_ID}`)).not.toBeNull();
    update(() => control().click());
    expect(control().textContent).toBe("Show 2 older notifications");

    // Only the ones that arrive after that opening count.
    update(() => receiveUpdate(store, critical("host-4")));
    update(() => receiveUpdate(store, critical("host-5")));
    expect(control().textContent).toBe("Show 4 older notifications (2 new)");
  });
});
