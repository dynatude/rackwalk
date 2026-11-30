// Fakes for tests that need a Navigation_Controller outside `navigation-controller.test.ts`
// (turning-needs-right-button tasks.md, task 1.3; design.md, Testing Strategy).
//
// - `fakeNavigationClock` runs frames only when the test advances it: `advance(ms)` runs 16 ms
//   frames until `ms` has passed, and `stall(ms)` runs one frame after `ms`.
// - `fakeNavigationStore` is a minimal `NavigationStore` over the displayed state of a `fixedHall`.
// - `createNavigationController` builds a controller on these fakes, with reduced motion off, on
//   from the Rackwalk_Settings, or on from the system, and with or without the hall's geometry.
//
// Test support only: nothing under `src/` that is not a test imports this file.
import type { DataHallId, EntityKey } from "@rackwalk/contract";
import type { HallGeometry } from "../../src/geometry/place-hall.js";
import {
  type NavigationClock,
  NavigationController,
  type NavigationStore,
} from "../../src/navigation/navigation-controller.js";
import { defaultSettings, type RackwalkSettings } from "../../src/settings/settings.js";
import type { DisplayedState } from "../../src/state/displayed-state.js";
import { type FixedRow, fixedHall } from "./fixed-hall.js";

/** The milliseconds between two frames of the fake clock. */
export const FAKE_FRAME_MS = 16;

/** A `NavigationClock` whose frames run only when the test advances it. */
export interface FakeNavigationClock extends NavigationClock {
  /** Runs frames 16 ms apart until `ms` milliseconds have passed. */
  advance(ms: number): void;
  /** Runs one frame after `ms` milliseconds, as after a stalled tab. */
  stall(ms: number): void;
}

/** A clock that starts at 0 ms and runs queued frames only on `advance` or `stall`. */
export function fakeNavigationClock(): FakeNavigationClock {
  let time = 0;
  let queue: (() => void)[] = [];
  const runQueued = (): void => {
    const frames = queue;
    queue = [];
    for (const frame of frames) frame();
  };
  return {
    now: () => time,
    requestFrame: (callback) => {
      queue.push(callback);
      return queue.length;
    },
    cancelFrame: () => {
      queue = [];
    },
    advance(ms) {
      const end = time + ms;
      while (time < end) {
        time = Math.min(end, time + FAKE_FRAME_MS);
        runQueued();
      }
    },
    stall(ms) {
      time += ms;
      runQueued();
    },
  };
}

/** A `NavigationStore` over one displayed state, with no declarations and no next issue. */
export function fakeNavigationStore(state: DisplayedState): NavigationStore {
  return {
    currentDataHall: { peek: () => state.dataHallId },
    displayed: { peek: () => state },
    declarations: { peek: () => [] },
    openDataHall: (id: DataHallId) => id === state.dataHallId,
    nextIssue: () => undefined,
  };
}

/** The one Host of the default navigation hall. */
export const NAVIGATION_HOST = "c1:host-1" as EntityKey;

/** The default navigation hall: one Row with one Host_Rack of 20 Rack_Slots holding one Host. */
export const NAVIGATION_ROWS: readonly FixedRow[] = [
  {
    id: "row-1",
    racks: [{ id: "rack-1", position: 1, slotCount: 20, placements: [[NAVIGATION_HOST, 1, 1]] }],
  },
];

/** Where reduced motion comes from: nowhere, the Rackwalk_Settings, or the system preference. */
export type ReducedMotionSource = "none" | "settings" | "system";

export interface NavigationControllerOptions {
  /** Where reduced motion is on; default `"none"`. */
  readonly reducedMotion?: ReducedMotionSource;
  /** Rackwalk_Settings fields over the defaults. */
  readonly settings?: Partial<RackwalkSettings>;
  /** Whether the controller gets the hall's geometry through `setGeometry`; default true. */
  readonly withGeometry?: boolean;
  /** The Rows of the hall; default `NAVIGATION_ROWS`. */
  readonly rows?: readonly FixedRow[];
}

export interface NavigationFixture {
  readonly nav: NavigationController;
  readonly clock: FakeNavigationClock;
  readonly store: NavigationStore;
  readonly state: DisplayedState;
  /** The hall's geometry, whether or not the controller was given it. */
  readonly geometry: HallGeometry;
}

/** A Navigation_Controller on a fake clock and a fake store over a `fixedHall`. */
export function createNavigationController(
  options: NavigationControllerOptions = {},
): NavigationFixture {
  const reducedMotion = options.reducedMotion ?? "none";
  const { state, geometry } = fixedHall(options.rows ?? NAVIGATION_ROWS);
  const store = fakeNavigationStore(state);
  const clock = fakeNavigationClock();
  const settings: RackwalkSettings = {
    ...defaultSettings(),
    ...options.settings,
    ...(reducedMotion === "settings" ? { reducedMotion: true } : {}),
  };
  const nav = new NavigationController({
    store,
    settings: { get: () => settings },
    clock,
    prefersReducedMotion: () => reducedMotion === "system",
  });
  if (options.withGeometry ?? true) nav.setGeometry(geometry);
  return { nav, clock, store, state, geometry };
}
