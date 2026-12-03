// @vitest-environment happy-dom
// DOM tests of the Position_Readout and its controller (hall-polish tasks.md, task 21.6;
// Requirement 10, criteria 14 and 15): the text for each kind of aisle, the throttle that follows
// each camera move within 250 ms, and the announcement in the Screen_Reader_Live_Region. The
// place rules themselves are tested in `position-readout-model.test.ts`.
import { signal } from "@preact/signals";
import type { EntityKey } from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { type FixedRow, fixedHall } from "../../test/support/fixed-hall.js";
import {
  cleanUpOverlays,
  LAB_HALL_2,
  mount,
  overlayStore,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { type Announcement, LiveRegion, nextAnnouncement } from "../a11y/LiveRegion.js";
import type { Rect, Vec2 } from "../geometry/vec.js";
import {
  POSITION_READOUT_ID,
  POSITION_READOUT_THROTTLE_MS,
  PositionReadout,
  PositionReadoutController,
} from "./PositionReadout.js";

afterEach(cleanUpOverlays);

const HALL = "c1:region-1";

function row(n: number): FixedRow {
  return {
    id: `${HALL}/row-${n}`,
    racks: [1, 2].map((position) => ({
      id: `${HALL}/row-${n}/rack-${position}`,
      position,
      slotCount: 20,
      placements: [[`c1:e-${n}-${position}` as EntityKey, 1, 1] as const],
    })),
  };
}

// Four Rows in one block: row-1 and row-3 on the near side, row-2 and row-4 on the far side
// (Requirement 11, criterion 6), so the cross aisle passes the ends of row-1 and row-2.
const { geometry } = fixedHall([row(1), row(2), row(3), row(4)]);
const centre = (r: Rect): Vec2 => ({ x: (r.minX + r.maxX) / 2, z: (r.minZ + r.maxZ) / 2 });
const rowOf = (n: number) => {
  const placement = [...geometry.rows.values()].find((r) => r.id === `${HALL}/row-${n}`);
  if (placement === undefined) throw new Error(`no row-${n}`);
  return placement;
};
const row1 = rowOf(1);
const CROSS: Vec2 = { x: centre(geometry.crossAisle).x, z: centre(row1.footprint).z };
const OUTER_RECT = row1.facing === -1 ? row1.frontAisle.rect : row1.rearAisle.rect;
const OUTER: Vec2 = { x: centre(row1.footprint).x, z: centre(OUTER_RECT).z };
const END: Vec2 = { x: geometry.bounds.minX + 0.1, z: centre(row1.footprint).z };

function harness() {
  const { store } = overlayStore();
  let position: Vec2 = CROSS;
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  const announcement = signal<Announcement | null>(null);
  const controller = new PositionReadoutController({
    store,
    geometry: () => geometry,
    position: () => position,
    timers: {
      setTimeout: (callback, ms) => {
        pending.set(next, { callback, ms });
        return next++;
      },
      clearTimeout: (handle) => {
        pending.delete(handle as number);
      },
    },
    announce: (text) => {
      announcement.value = nextAnnouncement(announcement.peek(), text);
    },
  });
  const Live = () => h(LiveRegion, { announcement: announcement.value });
  const root = mount(h("div", null, h(PositionReadout, { store, controller }), h(Live, null)));
  return {
    store,
    controller,
    root,
    pending,
    moveTo: (p: Vec2) => {
      position = p;
    },
    runTimers: () => {
      for (const [handle, timer] of [...pending]) {
        pending.delete(handle);
        update(timer.callback);
      }
    },
  };
}

const shown = (root: HTMLElement): string | null => {
  const element = root.querySelector(`#${POSITION_READOUT_ID}`);
  return element === null ? null : textOf(element);
};

describe("PositionReadout (Req 10.14, 10.15)", () => {
  it("shows the Region and the place for each kind of aisle", () => {
    const t = harness();
    const cases: [Vec2, string][] = [
      [CROSS, "region-1 · Zone az-1 · Cross aisle between row-1 (az-1) and row-2 (az-1)"],
      [OUTER, "region-1 · Zone az-1 · Outer aisle beside row-1 (az-1)"],
      [END, "region-1 · Zone az-1 · End aisle by row-1 (az-1)"],
    ];
    const aisles = geometry.decoration.temperatureAisles;
    expect(aisles.length).toBeGreaterThan(0);
    for (const aisle of aisles) {
      const [a, b] = aisle.rows.map((id) => id.split("/").at(-1));
      const name = aisle.kind === "cold" ? "Cold aisle" : "Hot aisle";
      cases.push([
        centre(aisle.rect),
        `region-1 · Zone az-1 · ${name} between ${a} (az-1) and ${b} (az-1)`,
      ]);
    }
    for (const [p, text] of cases) {
      t.moveTo(p);
      update(() => t.controller.refresh());
      expect(shown(t.root)).toBe(text);
    }
  });

  it("follows each camera move within 250 ms, folding the moves of one period into one update", () => {
    const t = harness();
    expect(POSITION_READOUT_THROTTLE_MS).toBeLessThanOrEqual(250);
    t.moveTo(OUTER);
    update(() => t.controller.cameraMoved());
    expect(shown(t.root)).toBe("region-1 · Zone az-1 · Outer aisle beside row-1 (az-1)");
    expect([...t.pending.values()].map((timer) => timer.ms)).toEqual([
      POSITION_READOUT_THROTTLE_MS,
    ]);
    // Moves within the period wait for its end, then show the latest position.
    t.moveTo(END);
    update(() => t.controller.cameraMoved());
    t.moveTo(CROSS);
    update(() => t.controller.cameraMoved());
    expect(shown(t.root)).toBe("region-1 · Zone az-1 · Outer aisle beside row-1 (az-1)");
    t.runTimers();
    expect(shown(t.root)).toBe(
      "region-1 · Zone az-1 · Cross aisle between row-1 (az-1) and row-2 (az-1)",
    );
    // A quiet period ends the throttle; the next move shows at once.
    expect(t.pending.size).toBe(1);
    t.runTimers();
    expect(t.pending.size).toBe(0);
    t.moveTo(END);
    update(() => t.controller.cameraMoved());
    expect(shown(t.root)).toBe("region-1 · Zone az-1 · End aisle by row-1 (az-1)");
    t.controller.dispose();
    expect(t.pending.size).toBe(0);
  });

  it("announces the position in the live region, and shows nothing while another hall opens", () => {
    const t = harness();
    t.moveTo(CROSS);
    update(() => t.controller.announce());
    const live = t.root.querySelector('[role="status"]');
    expect(live?.textContent?.trim()).toBe(
      "Position: region-1, Zone az-1, Cross aisle between row-1 (az-1) and row-2 (az-1).",
    );
    expect(document.activeElement).toBe(document.body);

    update(() => t.controller.refresh());
    expect(shown(t.root)).not.toBeNull();
    update(() => t.store.openDataHall(LAB_HALL_2));
    update(() => t.controller.refresh());
    expect(shown(t.root)).toBeNull();
    expect(t.controller.current()).toBeNull();
  });
});
