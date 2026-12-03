// Unit tests of the input controller (tasks 16.2 and 16.3). The controller runs against the real
// AppStore and Navigation_Controller with an event source that the test drives and a fake clock:
// under reduced motion every camera move is instant, and with `animated` the moves and walking
// run on the fake clock. Covered: Escape leaves Interactive_Mode before it clears the selection
// (Req 4.7, 5.13), and walking beyond Interaction_Distance leaves Interactive_Mode with the
// selection kept (Req 4.7).
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  DataHallListResponse,
  EntityKey,
  LayoutAndState,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHall, fixedHallResponse } from "../../test/support/fixed-hall.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import { AppStore } from "../app/store.js";
import { clampToWalkable, EYE_HEIGHT, PITCH_LIMIT } from "../geometry/place-hall.js";
import { add3, scale3, transformPoint4, vec2, vec3 } from "../geometry/vec.js";
import { facePanel } from "../navigation/face-panel.js";
import {
  LOOK_RADIANS_PER_PIXEL,
  type NavigationClock,
  NavigationController,
  OVERHEAD_HEIGHT,
  TURN_KEY_RADIANS_PER_SECOND,
  wrapAngle,
} from "../navigation/navigation-controller.js";
import type { TooltipTarget } from "../overlays/Tooltip.js";
import { drawnEquipment } from "../render-model/draw-set.js";
import { HALL_FOV_Y_DEGREES, hallCamera, ZOOM_MIN_FACTOR, zoomedFovY } from "../renderer/camera.js";
import { LocalStorageSettings } from "../settings/settings.js";
import {
  cameraViewProjection,
  decideKey,
  decidePointer,
  focusTooltipKey,
  hitKey,
  InputController,
  type InputHandlers,
  type InputWheelEvent,
  leavesInteraction,
  pointerRay,
  repeats,
  screenPointOf,
} from "./input-controller.js";
import type { KeyInput } from "./key-map.js";

const hall = "c1:region-1" as DataHallId;
const hostA = "c1:host-a" as EntityKey;
const hostB = "c1:host-b" as EntityKey;
const VIEWPORT = { width: 1600, height: 900 };

const ROWS = [
  {
    id: "row-1",
    racks: Array.from({ length: 8 }, (_, i) => ({
      id: `rack-${i + 1}`,
      position: i + 1,
      slotCount: 1,
      placements: i === 0 ? [[hostA, 1, 1] as const] : i === 1 ? [[hostB, 1, 1] as const] : [],
    })),
  },
];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A key event that the test can change before sending, and that records `preventDefault`. */
interface TestKeyEvent extends KeyInput {
  repeat: boolean;
  prevented: boolean;
  preventDefault(): void;
}

function key(code: string, value: string): TestKeyEvent {
  const event: TestKeyEvent = {
    code,
    key: value,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    prevented: false,
    preventDefault: () => {
      event.prevented = true;
    },
  };
  return event;
}

/**
 * A wheel event that records `preventDefault`. `deltaY` and `shiftKey` are extra fields that the
 * controller must not need: the browser reports a Shift+wheel as `deltaX`.
 */
interface TestWheelEvent extends InputWheelEvent {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  x: number;
  y: number;
  prevented: boolean;
}

/** A clock whose frames run, 16 ms apart, only when the test advances it. */
function fakeClock(): NavigationClock & { advance(ms: number): void } {
  let time = 0;
  let queue: (() => void)[] = [];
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
        time = Math.min(end, time + 16);
        const frames = queue;
        queue = [];
        for (const frame of frames) frame();
      }
    },
  };
}

/** Under `animated`, camera moves animate on the fake clock; otherwise reduced motion applies. */
function setup({ animated = false } = {}) {
  const settings = new LocalStorageSettings(null);
  const store = new AppStore({
    settings,
    serverNow: () => 0,
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  const list: DataHallListResponse = {
    dataHalls: [
      {
        id: hall,
        regionName: "region-1",
        connectionId: "c1" as ConnectionId,
        connectionName: "Lab",
        health: "Healthy",
      },
    ],
    extensions: [],
  };
  receiveList(store, list);
  store.openDataHall(hall);
  const response: LayoutAndState = fixedHallResponse(ROWS);
  receiveHall(store, response);
  const { geometry } = fixedHall(ROWS);

  const clock = fakeClock();
  const navigation = new NavigationController({
    store,
    settings,
    clock,
    prefersReducedMotion: () => !animated,
  });
  navigation.setGeometry(geometry);

  let handlers: InputHandlers | undefined;
  const announced: string[] = [];
  const hoverRuns: number[] = [];
  const effects = {
    overlays: 0,
    focused: [] as unknown[],
    announce: (text: string) => announced.push(text),
    focusHallTarget: (target: unknown) => effects.focused.push(target),
    focusOverlays: () => {
      effects.overlays += 1;
    },
    openOverviewMap: () => {},
    keyboardHelps: 0,
    openKeyboardHelp: () => {
      effects.keyboardHelps += 1;
    },
    tooltips: [] as (TooltipTarget | null)[],
    showTooltip: (target: TooltipTarget | null) => effects.tooltips.push(target),
    // The presentation aids (hall-polish task 22.7).
    hidden: false,
    shownWithFocus: 0,
    togglePanels: () => {
      effects.hidden = !effects.hidden;
    },
    panelsHidden: () => effects.hidden,
    showPanelsAndFocus: () => {
      effects.hidden = false;
      effects.shownWithFocus += 1;
    },
  };
  const input = new InputController({
    source: {
      listen: (h) => {
        handlers = h;
        return () => {
          handlers = undefined;
        };
      },
    },
    store,
    navigation,
    settings,
    effects,
    viewport: () => VIEWPORT,
    // The input controller's frames, which run only the hover pick, record the time they run.
    frames: {
      requestFrame: (callback) =>
        clock.requestFrame(() => {
          hoverRuns.push(clock.now());
          callback();
        }),
      cancelFrame: (handle) => clock.cancelFrame(handle),
    },
  });
  cleanups.push(() => {
    input.dispose();
    navigation.dispose();
    store.dispose();
  });
  const press = (code: string, value: string) => {
    const event = key(code, value);
    handlers?.keyDown(event);
    handlers?.keyUp(event);
    return event;
  };
  /** Holds the key down for `ms` of the fake clock, then releases it. */
  const hold = (code: string, value: string, ms: number) => {
    handlers?.keyDown(key(code, value));
    clock.advance(ms);
    handlers?.keyUp(key(code, value));
  };
  const click = (x: number, y: number) => {
    const event = { button: 0, x, y, movementX: 0, movementY: 0, preventDefault: () => {} };
    handlers?.pointerDown(event);
    handlers?.pointerUp(event);
  };
  const move = (x: number, y: number) => {
    handlers?.pointerMove({
      button: -1,
      x,
      y,
      movementX: 0,
      movementY: 0,
      preventDefault: () => {},
    });
  };
  const leave = () => handlers?.pointerLeave();
  const blur = () => handlers?.blur();
  /** Sends one wheel event on the canvas, by default in pixel mode at the canvas centre. */
  const wheel = (deltaX: number, edit: Partial<Omit<TestWheelEvent, "preventDefault">> = {}) => {
    const event: TestWheelEvent = {
      deltaX,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      shiftKey: false,
      x: VIEWPORT.width / 2,
      y: VIEWPORT.height / 2,
      prevented: false,
      ...edit,
      preventDefault: () => {
        event.prevented = true;
      },
    };
    handlers?.wheel(event);
    return event;
  };
  /** Sends one key-down or key-up event, built by `key` and changed by `edit`. */
  const send = (
    type: "keyDown" | "keyUp",
    code: string,
    value: string,
    edit: (event: TestKeyEvent) => void = () => {},
  ) => {
    const event = key(code, value);
    edit(event);
    handlers?.[type](event);
    return event;
  };
  return {
    store,
    navigation,
    geometry,
    input,
    effects,
    announced,
    clock,
    press,
    send,
    hold,
    click,
    move,
    leave,
    blur,
    wheel,
    hoverRuns,
    settings,
  };
}

describe("input-controller decisions", () => {
  it("maps Escape, Space, and a pick to their actions", () => {
    const panel = { kind: "panel", entityKey: hostA, face: "front" } as const;
    const ctx = {
      state: null,
      current: panel,
      interactive: { equipment: hostA, face: "front" as const },
      tabPanel: null,
    };
    expect(decideKey("escape", ctx)).toEqual({ kind: "escape" });
    expect(decideKey("toggleInteractive", ctx)).toEqual({ kind: "exitInteractive" });
    expect(decideKey("faceOtherPanel", ctx)).toEqual({
      kind: "faceOtherPanel",
      from: panel,
      swapInteractive: true,
    });
    expect(decideKey("nextFocus", ctx)).toEqual({ kind: "leave" });
    expect(
      decidePointer({
        kind: "equipment",
        entityKey: hostA,
        face: "rear",
        point: vec3(0, 0, 0),
        distance: 1,
        withinInteractionDistance: false,
      }),
    ).toEqual({ select: hostA, focus: { kind: "panel", entityKey: hostA, face: "rear" } });
  });

  it("names the item of a pick hit and of a focus target for the tooltip", () => {
    const port = "c1:port" as ComponentKey;
    const at = { point: vec3(0, 0, 0), distance: 1, withinInteractionDistance: true };
    expect(hitKey({ kind: "equipment", entityKey: hostA, face: "front", ...at })).toBe(hostA);
    expect(
      hitKey({ kind: "component", componentKey: port, entityKey: hostA, face: "rear", ...at }),
    ).toBe(port);
    const ref = { entityKey: hostA, face: "rear" } as const;
    expect(focusTooltipKey({ kind: "panel", ...ref })).toBe(hostA);
    expect(focusTooltipKey({ kind: "component", key: port, ...ref })).toBe(port);
    expect(focusTooltipKey({ kind: "control", id: "details", ...ref })).toBeNull();
  });

  it("casts the pointer ray through the pixel that the view-projection maps it to", () => {
    const camera = {
      pose: { position: vec3(1, EYE_HEIGHT, 2), heading: 0.7, pitch: 0 },
      fovY: Math.PI / 3,
      aspect: VIEWPORT.width / VIEWPORT.height,
      near: 0.05,
      far: 100,
    };
    const ray = pointerRay(camera, 300, 200, VIEWPORT);
    const p = vec3(
      ray.origin.x + ray.direction.x * 5,
      ray.origin.y + ray.direction.y * 5,
      ray.origin.z + ray.direction.z * 5,
    );
    const clip = transformPoint4(cameraViewProjection(camera), p);
    expect(((clip.x / clip.w + 1) / 2) * VIEWPORT.width).toBeCloseTo(300, 6);
    expect(((1 - clip.y / clip.w) / 2) * VIEWPORT.height).toBeCloseTo(200, 6);
  });
});

describe("InputController", () => {
  it("walks focus with Tab, toggles Interactive_Mode, and selects and clears with the keyboard", () => {
    const { store, navigation, geometry, announced, press } = setup();
    const tab = press("Tab", "Tab");
    expect(tab.prevented).toBe(true);
    expect(navigation.pose).toEqual(facePanel(geometry, hostA, "front"));
    expect(announced.at(-1)).toContain("front panel");

    press("Space", " ");
    expect(store.interactive.peek()).toEqual({ equipment: hostA, face: "front" });
    press("Escape", "Escape");
    expect(store.interactive.peek()).toBeNull();

    press("Enter", "Enter");
    expect(store.selection.peek()).toEqual({ kind: "item", key: hostA });
    expect(announced.at(-1)).toBe("No associated items");
    press("Escape", "Escape");
    expect(store.selection.peek()).toEqual({ kind: "none" });
  });

  it("picks by pointer, swaps panels with the comma, and leaves Interactive_Mode on walking away", () => {
    const { store, navigation, geometry, press, click } = setup();
    press("Tab", "Tab");
    click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    expect(store.selection.peek()).toEqual({ kind: "item", key: hostA });
    expect(store.interactive.peek()).toEqual({ equipment: hostA, face: "front" });

    press("Comma", ",");
    expect(store.interactive.peek()).toEqual({ equipment: hostA, face: "rear" });
    expect(navigation.pose).toEqual(facePanel(geometry, hostA, "rear"));

    const { bounds } = geometry;
    const far = clampToWalkable(geometry, vec2(bounds.maxX, bounds.maxZ));
    expect(
      leavesInteraction(geometry, vec3(far.x, EYE_HEIGHT, far.z), {
        equipment: hostA,
        face: "rear",
      }),
    ).toBe(true);
    navigation.moveToPoint(far);
    expect(store.interactive.peek()).toBeNull();
    expect(store.selection.peek()).toEqual({ kind: "item", key: hostA });
  });

  it("Escape leaves Interactive_Mode first and clears the selection only on the next press", () => {
    const { store, navigation, geometry, clock, press, click } = setup({ animated: true });
    press("Tab", "Tab");
    expect(navigation.moving).toBe(true);
    clock.advance(1_000);
    expect(navigation.pose).toEqual(facePanel(geometry, hostA, "front"));
    click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    expect(store.selection.peek()).toEqual({ kind: "item", key: hostA });
    expect(store.interactive.peek()).toEqual({ equipment: hostA, face: "front" });

    expect(press("Escape", "Escape").prevented).toBe(true);
    expect(store.interactive.peek()).toBeNull();
    expect(store.selection.peek()).toEqual({ kind: "item", key: hostA });

    press("Escape", "Escape");
    expect(store.selection.peek()).toEqual({ kind: "none" });
  });

  it("walking beyond Interaction_Distance leaves Interactive_Mode with the selection kept", () => {
    const { store, navigation, geometry, clock, press, hold, click } = setup({ animated: true });
    press("Tab", "Tab");
    clock.advance(1_000);
    click(VIEWPORT.width / 2, VIEWPORT.height / 2);
    const panel = { equipment: hostA, face: "front" } as const;
    expect(store.interactive.peek()).toEqual(panel);

    // A short step along the aisle stays within Interaction_Distance.
    hold("KeyA", "a", 200);
    expect(leavesInteraction(geometry, navigation.pose.position, panel)).toBe(false);
    expect(store.interactive.peek()).toEqual(panel);

    // Walking on down the aisle passes Interaction_Distance.
    hold("KeyA", "a", 6_000);
    expect(leavesInteraction(geometry, navigation.pose.position, panel)).toBe(true);
    expect(store.interactive.peek()).toBeNull();
    expect(store.selection.peek()).toEqual({ kind: "item", key: hostA });
  });

  it("picks the hovered item once per frame and falls back to the focused item (Req 3.11)", () => {
    const { effects, clock, press, move, leave } = setup();
    press("Tab", "Tab");
    const focused = effects.tooltips.at(-1);
    expect(focused?.key).toBe(hostA);

    const reports = effects.tooltips.length;
    move(790, 440);
    move(795, 445);
    move(800, 452);
    expect(effects.tooltips.length).toBe(reports);
    clock.advance(16);
    expect(effects.tooltips.slice(reports)).toEqual([{ key: hostA, at: { x: 800, y: 452 } }]);

    // Once the pointer leaves the canvas, the focused item's tooltip returns.
    leave();
    expect(effects.tooltips.at(-1)).toEqual(focused);
    press("F6", "F6");
    expect(effects.tooltips.at(-1)).toBeNull();
  });

  it("switches focus to the Overlay_Panels and back to the last Hall_View target", () => {
    const { input, effects, press } = setup();
    press("Tab", "Tab");
    press("F6", "F6");
    expect(effects.overlays).toBe(1);
    input.focusSwitch();
    expect(effects.focused.at(-1)).toEqual({ kind: "panel", entityKey: hostA, face: "front" });
  });

  // hall-polish task 19.5 (Requirement 10, criterion 17): ? opens the Keyboard_Help with focus.
  it("opens the Keyboard_Help on ?, and the Focus_Switch_Key returns to the Hall_View target", () => {
    const { input, effects, press, send } = setup();
    press("Tab", "Tab");
    const target = effects.focused.at(-1);
    expect(target).toEqual({ kind: "panel", entityKey: hostA, face: "front" });
    const event = send("keyDown", "Slash", "?", (e) => {
      e.shiftKey = true;
    });
    expect(event.prevented).toBe(true);
    expect(effects.keyboardHelps).toBe(1);
    expect(effects.tooltips.at(-1)).toBeNull();
    input.focusSwitch();
    expect(effects.focused.at(-1)).toEqual(target);
    expect(effects.overlays).toBe(0);
  });

  // hall-polish task 22.7 (Requirement 20, criteria 1 and 2).
  it("hides the panels on H, and the Focus_Switch_Key shows them and focuses them", () => {
    const { input, effects, press } = setup();
    press("Tab", "Tab");
    const target = effects.focused.at(-1);
    press("KeyH", "h");
    expect(effects.hidden).toBe(true);
    press("KeyH", "h");
    expect(effects.hidden).toBe(false);
    press("KeyH", "h");
    press("F6", "F6");
    expect(effects.hidden).toBe(false);
    expect(effects.shownWithFocus).toBe(1);
    // Focus is in the Overlay_Panels now; the next switch returns to the Hall_View target.
    input.focusSwitch();
    expect(effects.focused.at(-1)).toEqual(target);
  });
});

// Bugfix `low-equipment-not-visible`, task 4.5: the look keys Page Up, Page Down, and End
// (Requirement 2.3; design.md, Fix Implementation, Part 2, item 5).
describe("InputController look keys", () => {
  it("decides look and levelView actions, and lets look repeats through", () => {
    const ctx = { state: null, current: null, interactive: null, tabPanel: null };
    expect(decideKey("lookUp", ctx)).toEqual({ kind: "look", direction: "up" });
    expect(decideKey("lookDown", ctx)).toEqual({ kind: "look", direction: "down" });
    expect(decideKey("levelView", ctx)).toEqual({ kind: "levelView" });
    expect(repeats({ kind: "look", direction: "up" })).toBe(true);
    expect(repeats({ kind: "move", movement: "forward" })).toBe(true);
    expect(repeats({ kind: "levelView" })).toBe(false);
    expect(repeats({ kind: "nextIssue" })).toBe(false);
  });

  it("tilts the view while Page Down or Page Up is held, and stops on release", () => {
    const { navigation, clock, send } = setup();
    // From a level pose at the Hall_Entrance, which itself looks down by ENTRANCE_PITCH.
    navigation.placeAt({ ...navigation.pose, pitch: 0 });
    const start = navigation.pose;
    expect(start.pitch).toBe(0);

    expect(send("keyDown", "PageDown", "PageDown").prevented).toBe(true);
    clock.advance(1_000);
    expect(navigation.pose.pitch).toBeCloseTo(-Math.PI / 4, 9);
    // Key repeats are taken from the page (no scrolling) and do not speed up the tilt.
    const repeat = send("keyDown", "PageDown", "PageDown", (e) => {
      e.repeat = true;
    });
    expect(repeat.prevented).toBe(true);
    clock.advance(1_000);
    expect(navigation.pose.pitch).toBe(-PITCH_LIMIT);
    send("keyUp", "PageDown", "PageDown");

    expect(send("keyDown", "PageUp", "PageUp").prevented).toBe(true);
    clock.advance(500);
    send("keyUp", "PageUp", "PageUp");
    const after = navigation.pose.pitch;
    expect(after).toBeCloseTo(-PITCH_LIMIT + Math.PI / 8, 9);
    clock.advance(500);
    expect(navigation.pose.pitch).toBe(after);
    expect(navigation.pose.position).toEqual(start.position);
    expect(navigation.pose.heading).toBe(start.heading);
  });

  it("stops the tilt on release with a modifier held, and leaves Ctrl+Page Up to the browser", () => {
    const { navigation, clock, send } = setup();
    // From a level pose at the Hall_Entrance, which itself looks down by ENTRANCE_PITCH.
    navigation.placeAt({ ...navigation.pose, pitch: 0 });
    send("keyDown", "PageUp", "PageUp");
    clock.advance(200);
    send("keyUp", "PageUp", "PageUp", (e) => {
      e.ctrlKey = true;
    });
    const pitch = navigation.pose.pitch;
    expect(pitch).toBeGreaterThan(0);
    clock.advance(500);
    expect(navigation.pose.pitch).toBe(pitch);

    for (const mod of ["ctrlKey", "altKey", "metaKey"] as const) {
      const event = send("keyDown", "PageDown", "PageDown", (e) => {
        e[mod] = true;
      });
      expect(event.prevented).toBe(false);
      clock.advance(200);
      expect(navigation.pose.pitch).toBe(pitch);
    }
  });

  it("levels the view with End, keeping the position and the heading", () => {
    const { navigation, clock, send, press } = setup();
    send("keyDown", "PageDown", "PageDown");
    clock.advance(400);
    send("keyUp", "PageDown", "PageDown");
    const tilted = navigation.pose;
    expect(tilted.pitch).toBeLessThan(0);

    // A repeat of End is taken from the page but not applied; the first press levels the view.
    const repeat = send("keyDown", "End", "End", (e) => {
      e.repeat = true;
    });
    expect(repeat.prevented).toBe(true);
    expect(navigation.pose.pitch).toBe(tilted.pitch);
    expect(press("End", "End").prevented).toBe(true);
    // Reduced motion: the level pose is placed at once.
    expect(navigation.pose).toEqual({
      position: tilted.position,
      heading: tilted.heading,
      pitch: 0,
    });
  });

  it("releases a held look key when focus leaves the Hall_View", () => {
    const { navigation, clock, send, blur } = setup();
    send("keyDown", "PageDown", "PageDown");
    clock.advance(200);
    blur();
    const pitch = navigation.pose.pitch;
    clock.advance(500);
    expect(navigation.pose.pitch).toBe(pitch);
  });
});

// Spec `turning-needs-right-button`, task 4.5: the Turn_Keys and the Sideways_Scroll
// (Requirements 1.4, 1.5, 4.1, 4.2, 4.5, 5.1-5.7, 8.1-8.3, 10.6, 10.7, 13.5).
describe("InputController Turn_Keys and Sideways_Scroll", () => {
  /** The heading change since `from`, in the interval from -π to π. */
  const turned = (navigation: NavigationController, from: number) =>
    wrapAngle(navigation.pose.heading - from);
  const QUARTER_SECOND_TURN = TURN_KEY_RADIANS_PER_SECOND * 0.5;

  it("turns at the Turn_Key rate while Q, E, the Left arrow, or the Right arrow is held", () => {
    for (const [code, value, sign] of [
      ["KeyQ", "q", 1],
      ["ArrowLeft", "ArrowLeft", 1],
      ["KeyE", "e", -1],
      ["ArrowRight", "ArrowRight", -1],
    ] as const) {
      const { navigation, clock, send } = setup();
      const start = navigation.pose;
      expect(send("keyDown", code, value).prevented).toBe(true);
      clock.advance(500);
      send("keyUp", code, value);
      expect(turned(navigation, start.heading)).toBeCloseTo(sign * QUARTER_SECOND_TURN, 9);
      expect(navigation.pose.position).toEqual(start.position);
      expect(navigation.pose.pitch).toBe(start.pitch);
      const after = navigation.pose.heading;
      clock.advance(500);
      expect(navigation.pose.heading).toBe(after);
    }
  });

  it("turns at one key's rate for Q with the Left arrow, and keeps the heading for Q with E", () => {
    const { navigation, clock, send } = setup();
    let start = navigation.pose.heading;
    send("keyDown", "KeyQ", "q");
    send("keyDown", "ArrowLeft", "ArrowLeft");
    clock.advance(500);
    send("keyUp", "KeyQ", "q");
    send("keyUp", "ArrowLeft", "ArrowLeft");
    expect(turned(navigation, start)).toBeCloseTo(QUARTER_SECOND_TURN, 9);

    start = navigation.pose.heading;
    send("keyDown", "KeyQ", "q");
    send("keyDown", "KeyE", "e");
    clock.advance(500);
    expect(navigation.pose.heading).toBe(start);
    send("keyUp", "KeyQ", "q");
    send("keyUp", "KeyE", "e");
  });

  it("prevents the repeats of a held Turn_Key and keeps the rate", () => {
    const { navigation, clock, send } = setup();
    const start = navigation.pose.heading;
    send("keyDown", "KeyE", "e");
    clock.advance(250);
    for (let i = 0; i < 3; i++) {
      const repeat = send("keyDown", "KeyE", "e", (e) => {
        e.repeat = true;
      });
      expect(repeat.prevented).toBe(true);
    }
    clock.advance(250);
    send("keyUp", "KeyE", "e");
    expect(turned(navigation, start)).toBeCloseTo(-QUARTER_SECOND_TURN, 9);
  });

  it("leaves Alt+Left, Ctrl+Right, and Meta+Q to the browser without turning", () => {
    const { navigation, clock, send } = setup();
    const start = navigation.pose;
    for (const [code, value, mod] of [
      ["ArrowLeft", "ArrowLeft", "altKey"],
      ["ArrowRight", "ArrowRight", "ctrlKey"],
      ["KeyQ", "q", "metaKey"],
    ] as const) {
      const event = send("keyDown", code, value, (e) => {
        e[mod] = true;
      });
      expect(event.prevented).toBe(false);
      clock.advance(300);
      send("keyUp", code, value, (e) => {
        e[mod] = true;
      });
      expect(navigation.pose).toEqual(start);
    }
  });

  it("stops a held turn when focus leaves the Hall_View", () => {
    const { navigation, clock, send, blur } = setup();
    send("keyDown", "KeyQ", "q");
    clock.advance(200);
    blur();
    const heading = navigation.pose.heading;
    clock.advance(500);
    expect(navigation.pose.heading).toBe(heading);
  });

  it("turns by LOOK_RADIANS_PER_PIXEL per Scroll_Pixel, right for a positive deltaX", () => {
    const { navigation, wheel } = setup();
    for (const [deltaX, deltaMode, px] of [
      [100, 0, 100],
      [-40, 0, -40],
      [3, 1, 48],
      [-2, 1, -32],
      [0.25, 2, 400],
      [-0.5, 2, -800],
    ] as const) {
      const start = navigation.pose;
      const event = wheel(deltaX, { deltaMode });
      expect(event.prevented).toBe(true);
      expect(turned(navigation, start.heading)).toBeCloseTo(-px * LOOK_RADIANS_PER_PIXEL, 9);
      expect(navigation.pose.position).toEqual(start.position);
      expect(navigation.pose.pitch).toBe(start.pitch);
    }
  });

  // hall-polish task 32.2: Requirement 17, criterion 8.
  it("multiplies the Sideways_Scroll turn by the look sensitivity, read at each wheel", () => {
    const { navigation, wheel, settings } = setup();
    for (const sensitivity of [0.25, 2, 4]) {
      settings.update({ lookSensitivity: sensitivity });
      const start = navigation.pose;
      wheel(100);
      expect(turned(navigation, start.heading)).toBeCloseTo(
        -100 * sensitivity * LOOK_RADIANS_PER_PIXEL,
        9,
      );
    }
  });

  it("calls preventDefault exactly for the wheels that turn", () => {
    const { navigation, wheel } = setup();
    const start = navigation.pose;
    const kept = [
      wheel(100, { ctrlKey: true }),
      wheel(0),
      wheel(Number.NaN),
      wheel(Number.POSITIVE_INFINITY),
      wheel(Number.NEGATIVE_INFINITY, { deltaMode: 1 }),
      // A vertical wheel now zooms (hall-polish Req 15.7), except with Control.
      wheel(0, { deltaY: 120, ctrlKey: true }),
    ];
    for (const event of kept) expect(event.prevented).toBe(false);
    expect(navigation.pose).toEqual(start);

    // A Shift+wheel that the browser reports as deltaX turns the camera.
    const shifted = wheel(120, { shiftKey: true });
    expect(shifted.prevented).toBe(true);
    expect(turned(navigation, start.heading)).toBeCloseTo(-120 * LOOK_RADIANS_PER_PIXEL, 9);
  });

  it("picks under the wheel position on the next frame, and the tooltip follows or hides", () => {
    const { effects, clock, hoverRuns, press, move, wheel } = setup();
    press("Tab", "Tab");
    move(800, 450);
    clock.advance(16);
    expect(effects.tooltips.at(-1)).toEqual({ key: hostA, at: { x: 800, y: 450 } });

    // Turn away from the only row: nothing is under the pointer, and the focused panel lies
    // behind the camera, so the tooltip hides. Several wheels in one frame pick once.
    const runs = hoverRuns.length;
    const half = Math.PI / LOOK_RADIANS_PER_PIXEL;
    wheel(half / 2, { x: 790, y: 440 });
    wheel(half / 2, { x: 790, y: 440 });
    expect(hoverRuns.length).toBe(runs);
    clock.advance(16);
    expect(hoverRuns.length).toBe(runs + 1);
    expect(effects.tooltips.at(-1)).toBeNull();

    // Turning back puts the Equipment item under the wheel position again.
    wheel(-half, { x: 801, y: 451 });
    clock.advance(16);
    expect(hoverRuns.length).toBe(runs + 2);
    expect(effects.tooltips.at(-1)).toEqual({ key: hostA, at: { x: 801, y: 451 } });
  });

  it("picks at most once per frame while a Turn_Key turns, and the tooltip follows or hides", () => {
    const { effects, clock, hoverRuns, press, move, hold } = setup();
    press("Tab", "Tab");
    move(800, 450);
    clock.advance(16);
    expect(effects.tooltips.at(-1)).toEqual({ key: hostA, at: { x: 800, y: 450 } });

    const runs = hoverRuns.length;
    hold("KeyQ", "q", 2_000);
    clock.advance(16);
    const turnRuns = hoverRuns.slice(runs);
    expect(turnRuns.length).toBeGreaterThan(100);
    expect(new Set(turnRuns).size).toBe(turnRuns.length);
    expect(effects.tooltips.at(-1)).toBeNull();

    hold("KeyE", "e", 2_000);
    clock.advance(16);
    expect(effects.tooltips.at(-1)).toEqual({ key: hostA, at: { x: 800, y: 450 } });
  });

  it("moves the focused target's tooltip to its projected position for the new heading", () => {
    const { navigation, geometry, effects, press, leave, hold } = setup();
    press("Tab", "Tab");
    leave();
    const before = effects.tooltips.at(-1);
    expect(before?.key).toBe(hostA);

    hold("KeyQ", "q", 100);
    const center = geometry.equipment.get(hostA)?.frontFace.center;
    expect(center).toBeDefined();
    if (center === undefined) return;
    const camera = hallCamera(navigation.pose, VIEWPORT.width / VIEWPORT.height, geometry.bounds);
    const at = screenPointOf(cameraViewProjection(camera), center, VIEWPORT);
    expect(at).not.toBeNull();
    expect(effects.tooltips.at(-1)).toEqual({ key: hostA, at });
    expect(at?.x).not.toBe(before?.at.x);
  });
});

// hall-polish task 19.13: the zoom applies to picking and to the draw set (Requirement 15,
// criterion 8), a primary click on the floor walks there and Back returns (criteria 10, 12, 13),
// and the Overhead_View key (criteria 1 and 2).
describe("InputController movement additions", () => {
  const aspect = VIEWPORT.width / VIEWPORT.height;
  const narrowFov = zoomedFovY(HALL_FOV_Y_DEGREES, ZOOM_MIN_FACTOR);

  /** The pixel of `point` in the view of the navigation's current pose and field of view. */
  function pixelOf(
    navigation: NavigationController,
    geometry: ReturnType<typeof setup>["geometry"],
    point: { x: number; y: number; z: number },
  ) {
    const camera = hallCamera(navigation.pose, aspect, geometry.bounds, navigation.fovY);
    const at = screenPointOf(cameraViewProjection(camera), point, VIEWPORT);
    if (at === null) throw new Error("the point is behind the camera");
    return at;
  }

  it("picks with the zoomed field of view while Z is held", () => {
    const zoomed = setup();
    zoomed.navigation.goTo(hostA);
    zoomed.send("keyDown", "KeyZ", "z");
    expect(zoomed.navigation.fovY).toBeCloseTo(narrowFov, 12);
    const face = zoomed.geometry.equipment.get(hostA)?.frontFace;
    if (face === undefined) throw new Error("hostA is drawn");
    // A point inside hostA's face, near its edge: under the zoom it lies far from the centre.
    const at = pixelOf(
      zoomed.navigation,
      zoomed.geometry,
      add3(face.center, scale3(face.right, 0.2)),
    );
    zoomed.click(at.x, at.y);
    expect(zoomed.store.selection.peek()).toEqual({ kind: "item", key: hostA });

    // Without the zoom the same pixel looks past hostA's face.
    const plain = setup();
    plain.navigation.goTo(hostA);
    plain.click(at.x, at.y);
    expect(plain.store.selection.peek()).not.toEqual({ kind: "item", key: hostA });
  });

  it("culls the draw set with the zoomed field of view", () => {
    const { navigation, geometry, store, send } = setup();
    navigation.goTo(hostA);
    // Turned by about 52 degrees so that hostA lies off the view axis: inside the full field of
    // view, outside the zoomed one. The Go_To pose stands 1.0 m from the panel in the default
    // 2.0 m aisle (hall-polish design choice 51), so the near edge of hostA's box lies about
    // 17 degrees nearer the axis than its centre.
    navigation.turnBy(0.9);
    const state = store.displayed.peek();
    if (state === null) throw new Error("the hall is loaded");
    const drawn = () =>
      drawnEquipment(
        state,
        geometry,
        hallCamera(navigation.pose, aspect, geometry.bounds, navigation.fovY),
      );
    expect(drawn()).toContain(hostA);
    send("keyDown", "KeyZ", "z");
    expect(drawn()).not.toContain(hostA);
    send("keyUp", "KeyZ", "z");
    expect(drawn()).toContain(hostA);
  });

  it("walks to a clicked floor point with the selection kept, and Backspace returns", () => {
    const { navigation, geometry, store, click, press } = setup();
    const start = navigation.pose;
    const selection = store.selection.peek();
    // 2.5 m ahead of the Hall_Entrance along the cross aisle: in the hall of 2.0 m aisles
    // (hall-polish design choice 51) the far wall stands 5.0 m from the near one, and the point
    // keeps the landing clearance from it, so the camera lands on the point itself.
    const ahead = clampToWalkable(
      geometry,
      vec2(
        start.position.x + Math.sin(start.heading) * 2.5,
        start.position.z + Math.cos(start.heading) * 2.5,
      ),
    );
    const at = pixelOf(navigation, geometry, vec3(ahead.x, 0, ahead.z));
    click(at.x, at.y);
    // Reduced motion: the camera is there at once, at eye height, with the heading kept.
    expect(navigation.moving).toBe(false);
    expect(navigation.pose.position.x).toBeCloseTo(ahead.x, 6);
    expect(navigation.pose.position.z).toBeCloseTo(ahead.z, 6);
    expect(navigation.pose.position.y).toBe(EYE_HEIGHT);
    expect(navigation.pose.heading).toBe(start.heading);
    expect(store.selection.peek()).toEqual(selection);
    expect(navigation.historyEntries().map((entry) => entry.move)).toEqual(["floor-click"]);

    press("Backspace", "Backspace");
    expect(navigation.pose).toEqual(start);
    expect(navigation.historySize).toBe(0);
  });

  it("enters and leaves the Overhead_View with O", () => {
    const { navigation, press } = setup();
    press("KeyO", "o");
    expect(navigation.overheadView).toBe(true);
    expect(navigation.pose.position.y).toBe(OVERHEAD_HEIGHT);
    press("KeyO", "o");
    expect(navigation.overheadView).toBe(false);
    expect(navigation.pose.position.y).toBe(EYE_HEIGHT);
  });
});
