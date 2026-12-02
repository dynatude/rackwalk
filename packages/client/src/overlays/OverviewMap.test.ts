// @vitest-environment happy-dom
// DOM test of the Overview_Map (turning-needs-right-button tasks.md, task 7.1; Requirement 13,
// criterion 7; Requirement 10, criteria 3, 4, and 11). The map sits in an overlay root beside a
// `#hall-view` region whose key events reach an InputController and a Navigation_Controller through
// `domInputSource`. With the map focused, the Left and Right arrows move the target cursor and
// leave the camera alone; Enter or Space moves the camera to the cursor; and after `turnBy` the
// camera marker points along the new heading.
import { h, render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { createNavigationController } from "../../test/support/navigation-fakes.js";
import {
  cleanUpOverlays,
  HOST_A,
  HOST_B,
  mount,
  overlayStore,
  query,
  update,
} from "../../test/support/overlay-dom.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { type HallGeometry, type Pose, placeHall } from "../geometry/place-hall.js";
import type { Vec2 } from "../geometry/vec.js";
import { domInputSource, InputController } from "../input/input-controller.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { OverviewMap } from "./OverviewMap.js";
import {
  CURSOR_FAST_STEP,
  CURSOR_STEP,
  cameraMarkerPoints,
  cursorDescription,
  mapMoveTarget,
  moveMapCursor,
  pointsAttribute,
} from "./overview-map-model.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  cleanUpOverlays();
});

function setup() {
  const harness = overlayStore();
  const state = harness.store.displayed.peek();
  if (state === null) throw new Error("the Data_Hall did not load");
  const geometry: HallGeometry = placeHall(state.layout);
  const { nav, clock } = createNavigationController({
    rows: [
      {
        id: "row-1",
        racks: [
          {
            id: "rack-1",
            position: 1,
            slotCount: 4,
            placements: [
              [HOST_A, 1, 1],
              [HOST_B, 2, 1],
            ],
          },
        ],
      },
    ],
  });

  // The Hall_View region with its canvas, and the overlay root beside it.
  const region = document.createElement("div");
  region.id = "hall-view";
  region.tabIndex = -1;
  const canvas = document.createElement("canvas");
  canvas.id = "hall-canvas";
  region.append(canvas);
  document.body.append(region);

  const input = new InputController({
    source: domInputSource({ region, canvas }),
    store: harness.store,
    navigation: nav,
    settings: harness.settings,
    effects: {
      announce: () => {},
      focusHallTarget: () => {},
      focusOverlays: () => {},
      openOverviewMap: () => {},
      openKeyboardHelp: () => {},
      showTooltip: () => {},
    },
    viewport: () => ({ width: 1600, height: 900 }),
    frames: clock,
  });
  cleanups.push(() => {
    input.dispose();
    nav.dispose();
  });

  const moves: Vec2[] = [];
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
  const map = (pose: Pose) =>
    h(OverviewMap, {
      store: harness.store,
      geometry,
      pose,
      registry,
      onMove: (target: Vec2) => moves.push(target),
    });
  const root = mount(map(nav.pose));
  root.id = "overlay-root";
  const rerender = (pose: Pose) => update(() => render(map(pose), root));

  const app = query(root, '[role="application"]');
  const status = query(root, '[role="status"]');
  const press = (key: string, shiftKey = false): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", {
      key,
      code: key === " " ? "Space" : key,
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    update(() => {
      app.dispatchEvent(event);
    });
    return event;
  };
  return { geometry, nav, clock, moves, app, status, press, rerender };
}

const snapshot = (pose: Pose) => ({
  heading: pose.heading,
  x: pose.position.x,
  y: pose.position.y,
  z: pose.position.z,
});

describe("OverviewMap arrow keys", () => {
  it("moves the target cursor with Left and Right and leaves the camera unchanged", () => {
    const { geometry, nav, clock, moves, app, status, press } = setup();
    const before = snapshot(nav.pose);
    update(() => app.focus());
    const start: Vec2 = { x: nav.pose.position.x, z: nav.pose.position.z };
    expect(status.textContent).toBe(cursorDescription(geometry, start));

    const left = press("ArrowLeft");
    const afterLeft = moveMapCursor(geometry, start, -CURSOR_STEP, 0);
    expect(left.defaultPrevented).toBe(true);
    expect(status.textContent).toBe(cursorDescription(geometry, afterLeft));

    press("ArrowRight", true);
    const afterFast = moveMapCursor(geometry, afterLeft, CURSOR_FAST_STEP, 0);
    const afterSlow = moveMapCursor(geometry, afterLeft, CURSOR_STEP, 0);
    expect(status.textContent).toBe(cursorDescription(geometry, afterFast));
    expect(afterFast.x).not.toBe(afterSlow.x);

    press("ArrowRight");
    const cursor = moveMapCursor(geometry, afterFast, CURSOR_STEP, 0);
    expect(status.textContent).toBe(cursorDescription(geometry, cursor));

    expect(moves).toEqual([]);
    clock.advance(1_000);
    expect(snapshot(nav.pose)).toEqual(before);

    press("Enter");
    press(" ");
    expect(moves).toEqual([mapMoveTarget(geometry, cursor), mapMoveTarget(geometry, cursor)]);
  });

  it("draws the camera marker along the heading after turnBy", () => {
    const { nav, app, rerender } = setup();
    const heading = nav.pose.heading;
    nav.turnBy(Math.PI / 2);
    expect(nav.pose.heading).not.toBe(heading);
    rerender(nav.pose);
    const marker = query(app, "polygon");
    expect(marker.getAttribute("points")).toBe(pointsAttribute(cameraMarkerPoints(nav.pose)));
  });
});
