// @vitest-environment happy-dom
// DOM tests of the Arrival_Card and the keyboard hint line (hall-polish tasks.md, task 21.3;
// Requirement 10, criteria 9 and 16): the card's content, its 10-second timeout, hiding on the
// first camera move, the one announcement, and the dismissal of the hint line. Task 21.6 adds the
// rest of the DOM tests.
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  buttonByText,
  cleanUpOverlays,
  LAB_HALL,
  LAB_HALL_2,
  mount,
  overlayStore,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import {
  ARRIVAL_CARD_ID,
  ARRIVAL_CARD_MS,
  ARRIVAL_HINT_ID,
  ArrivalCard,
  ArrivalController,
  ArrivalHint,
} from "./ArrivalCard.js";

afterEach(cleanUpOverlays);

function harness() {
  const { store } = overlayStore();
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  const announced: string[] = [];
  let arriving = false;
  const arrival = new ArrivalController({
    store,
    timers: {
      setTimeout: (callback, ms) => {
        pending.set(next, { callback, ms });
        return next++;
      },
      clearTimeout: (handle) => {
        pending.delete(handle as number);
      },
    },
    announce: (text) => announced.push(text),
    arriving: () => arriving,
  });
  const root = mount(
    h("div", null, h(ArrivalCard, { store, arrival }), h(ArrivalHint, { store, arrival })),
  );
  return {
    store,
    arrival,
    root,
    announced,
    pending,
    setArriving: (on: boolean) => {
      arriving = on;
    },
    runTimers: () => {
      for (const [handle, timer] of [...pending]) {
        pending.delete(handle);
        timer.callback();
      }
    },
  };
}

const card = (root: HTMLElement) => root.querySelector(`#${ARRIVAL_CARD_ID}`);
const hint = (root: HTMLElement) => root.querySelector<HTMLElement>(`#${ARRIVAL_HINT_ID}`);

describe("ArrivalCard (Req 10.9, 10.16)", () => {
  it("shows the Region, the Cloud_Connection, the counts, and the keys, and announces once", () => {
    const t = harness();
    expect(card(t.root)).toBeNull();
    expect(hint(t.root)).toBeNull();
    update(() => t.arrival.arrived(LAB_HALL));
    const shown = card(t.root);
    expect(shown).not.toBeNull();
    const text = textOf(shown as Element);
    expect(text).toContain("region-1");
    expect(text).toContain("Lab");
    expect(text).toContain("1 row, 2 equipment items");
    expect(text).toContain("Walk: W, Up arrow, A, S, Down arrow, D.");
    expect(text).toContain("Turn: Q, Left arrow, E, Right arrow.");
    expect(text).toContain("Look: Page Up, Page Down.");
    expect(t.announced).toHaveLength(1);
    expect(t.announced[0]).toContain("Arrived in region-1, Lab: 1 row, 2 equipment items.");
    // Neither part takes keyboard focus.
    expect(document.activeElement).toBe(document.body);
  });

  it("hides the card after 10 seconds and keeps the hint line", () => {
    const t = harness();
    update(() => t.arrival.arrived(LAB_HALL));
    expect([...t.pending.values()].map((timer) => timer.ms)).toEqual([ARRIVAL_CARD_MS]);
    update(() => t.runTimers());
    expect(card(t.root)).toBeNull();
    expect(hint(t.root)).not.toBeNull();
  });

  it("ignores pose changes of the Arrival_Transition and hides both on the first camera move", () => {
    const t = harness();
    t.setArriving(true);
    update(() => t.arrival.cameraMoved());
    t.setArriving(false);
    update(() => t.arrival.arrived(LAB_HALL));
    t.setArriving(true);
    update(() => t.arrival.cameraMoved());
    expect(card(t.root)).not.toBeNull();
    t.setArriving(false);
    update(() => t.arrival.cameraMoved());
    expect(card(t.root)).toBeNull();
    expect(hint(t.root)).toBeNull();
    expect(t.pending.size).toBe(0);
    // The hint line stays hidden for the Session; the card shows again at the next arrival.
    update(() => t.arrival.arrived(LAB_HALL));
    expect(card(t.root)).not.toBeNull();
    expect(hint(t.root)).toBeNull();
  });

  it("lists the keys and the Keyboard_Help key on the hint line, which dismiss hides", () => {
    const t = harness();
    update(() => t.arrival.arrived(LAB_HALL));
    const line = hint(t.root) as HTMLElement;
    expect(textOf(line)).toContain("Walk: W, Up arrow, A, S, Down arrow, D.");
    expect(textOf(line)).toContain("Keyboard help: ?");
    update(() => buttonByText(line, "Dismiss").click());
    expect(hint(t.root)).toBeNull();
    expect(card(t.root)).not.toBeNull();
    update(() => t.arrival.arrived(LAB_HALL));
    expect(hint(t.root)).toBeNull();
  });

  // Task 21.6: another Data_Hall opening ends the card, and its placement is no camera move.
  it("hides the card when another Data_Hall opens and keeps the hint line through its placement", () => {
    const t = harness();
    update(() => t.arrival.arrived(LAB_HALL));
    update(() => t.store.openDataHall(LAB_HALL_2));
    expect(card(t.root)).toBeNull();
    update(() => t.arrival.cameraMoved());
    expect(hint(t.root)).not.toBeNull();
    update(() => t.arrival.opening());
    expect(t.pending.size).toBe(0);
    update(() => t.arrival.cameraMoved());
    expect(hint(t.root)).not.toBeNull();
    expect(t.announced).toHaveLength(1);
  });
});
