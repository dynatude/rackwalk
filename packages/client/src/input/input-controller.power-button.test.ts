// Unit tests of the Power_Button press in the input controller (hall-polish tasks.md, task 62.3;
// Requirement 36, criteria 3 to 7, 9, and 11). The controller runs against the real AppStore and
// Navigation_Controller over the Operations fixture hall (two VM_Servers and a Host_Server), with
// the Compute client part's appearances and an injected Operation context.
import type { EntityKey, OperationName, OperationPermission } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPUTE_OPS_DECL,
  HOST,
  labIdentity,
  operationsHallResponse,
  operationsListResponse,
  VM_RUN,
  VM_STOP,
} from "../../test/support/operations-hall.js";
import { LAB_HALL } from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import { AppStore } from "../app/store.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { type HallGeometry, placeHall } from "../geometry/place-hall.js";
import { add3, scale3 } from "../geometry/vec.js";
import { type NavigationClock, NavigationController } from "../navigation/navigation-controller.js";
import type { TooltipTarget } from "../overlays/Tooltip.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { FACE_WIDTH, faceDesignLayout } from "../render-model/face-design.js";
import type { PowerButtonContext } from "../render-model/power-button.js";
import { hallCamera } from "../renderer/camera.js";
import { LocalStorageSettings } from "../settings/settings.js";
import {
  cameraViewProjection,
  InputController,
  type InputHandlers,
  leavesInteraction,
  screenPointOf,
} from "./input-controller.js";

const VIEWPORT = { width: 1600, height: 900 };
const NOW = 1_700_000_000_000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function idleClock(): NavigationClock {
  return { now: () => 0, requestFrame: () => 1, cancelFrame: () => {} };
}

function setup(permission: OperationPermission = "Permitted", aisleWidth?: number) {
  const settings = new LocalStorageSettings(null);
  const store = new AppStore({
    settings,
    serverNow: () => 0,
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  receiveList(store, operationsListResponse());
  store.openDataHall(LAB_HALL);
  receiveHall(store, operationsHallResponse());
  const state = store.displayed.peek();
  if (state === null) throw new Error("no hall");
  const geometry = placeHall(state.layout, aisleWidth === undefined ? {} : { aisleWidth });
  const navigation = new NavigationController({
    store,
    settings,
    clock: idleClock(),
    prefersReducedMotion: () => true,
  });
  navigation.setGeometry(geometry);

  const requests: [EntityKey, OperationName][] = [];
  const announced: string[] = [];
  const tooltips: (TooltipTarget | null)[] = [];
  let frame: (() => void) | undefined;
  let handlers: InputHandlers | undefined;
  const context: PowerButtonContext = {
    identities: [labIdentity("connected")],
    permission: () => permission,
    permissionDeterminedAt: () => NOW - 1_000,
    authenticationFailed: new Set(),
    decls: [COMPUTE_OPS_DECL],
    now: NOW,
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
    effects: {
      announce: (text) => announced.push(text),
      focusHallTarget: () => {},
      focusOverlays: () => {},
      openOverviewMap: () => {},
      openKeyboardHelp: () => {},
      showTooltip: (target) => tooltips.push(target),
    },
    viewport: () => VIEWPORT,
    frames: {
      requestFrame: (callback) => {
        frame = callback;
        return 1;
      },
      cancelFrame: () => {
        frame = undefined;
      },
    },
    powerButton: {
      registry: buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry,
      context: () => context,
      request: (target, operation) => requests.push([target, operation]),
    },
  });
  cleanups.push(() => {
    input.dispose();
    navigation.dispose();
    store.dispose();
  });
  const pointer = (x: number, y: number) => ({
    button: 0,
    x,
    y,
    movementX: 0,
    movementY: 0,
    preventDefault: () => {},
  });
  const click = (at: { x: number; y: number }) => {
    handlers?.pointerDown(pointer(at.x, at.y));
    handlers?.pointerUp(pointer(at.x, at.y));
  };
  const hover = (at: { x: number; y: number }) => {
    handlers?.pointerMove(pointer(at.x, at.y));
    const run = frame;
    frame = undefined;
    run?.();
  };
  return { store, navigation, geometry, input, requests, announced, tooltips, click, hover };
}

/** The viewport pixel of the centre of the VM's Power_Button, or of its face's centre. */
function pixelOf(
  geometry: HallGeometry,
  navigation: NavigationController,
  vm: EntityKey,
  onButton: boolean,
) {
  const face = geometry.equipment.get(vm)?.frontFace;
  if (face === undefined) throw new Error("not placed");
  const ring = faceDesignLayout(face.height, {
    lowerLine: { kind: "none" },
    kindTag: false,
    powerButton: true,
    typeAccent: false,
    patternDetails: [],
  }).powerButton?.ring;
  if (ring === undefined) throw new Error("no Power_Button");
  const u = onButton ? (((ring.x0 + ring.x1) / 2) * face.width) / FACE_WIDTH : 0;
  const point = add3(face.center, scale3(face.right, u));
  const camera = hallCamera(
    navigation.pose,
    VIEWPORT.width / VIEWPORT.height,
    geometry.bounds,
    navigation.fovY,
  );
  const at = screenPointOf(cameraViewProjection(camera), point, VIEWPORT);
  if (at === null) throw new Error("behind the camera");
  return at;
}

describe("InputController: the Power_Button", () => {
  it("requests Power_On and Power_Off with the Selected_Item kept, and announces it", () => {
    const { store, input, requests, announced } = setup();
    store.selectItem(HOST);
    expect(input.pressPowerButton(VM_STOP)).toBe("power-on");
    expect(input.pressPowerButton(VM_RUN)).toBe("power-off");
    expect(requests).toEqual([
      [VM_STOP, "Power_On"],
      [VM_RUN, "Power_Off"],
    ]);
    expect(store.selection.peek()).toEqual({ kind: "item", key: HOST });
    expect(store.interactive.peek()).toBeNull();
    expect(announced).toEqual([
      "Power_On requested for web-02.",
      "The Confirmation_Dialog asks to confirm Power_Off of web-01.",
    ]);
  });

  it("opens the Front_Panel where the permission is not Permitted (Req 36.5)", () => {
    const { store, input, requests, announced } = setup("Refused");
    expect(input.pressPowerButton(VM_STOP)).toBe("open-panel");
    expect(requests).toEqual([]);
    expect(store.interactive.peek()).toEqual({ equipment: VM_STOP, face: "front" });
    expect(store.selection.peek()).toEqual({ kind: "none" });
    expect(announced).toEqual(["The Front_Panel of web-02 opened."]);
  });

  it("does nothing for an entity without Power_On or Power_Off", () => {
    const { input, requests } = setup();
    expect(input.pressPowerButton(HOST)).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("acts on a pointer press on the button within Interaction_Distance (Req 36.3, 36.7, 36.9)", () => {
    const { store, navigation, geometry, requests, tooltips, click, hover } = setup();
    store.selectItem(HOST);
    expect(navigation.goTo(VM_STOP)).toBe(true);
    const button = pixelOf(geometry, navigation, VM_STOP, true);
    hover(button);
    expect(tooltips.at(-1)).toMatchObject({ key: VM_STOP, actionLine: "Power on web-02" });
    click(button);
    expect(requests).toEqual([[VM_STOP, "Power_On"]]);
    expect(store.selection.peek()).toEqual({ kind: "item", key: HOST });

    // Elsewhere on the face, the press selects the VM_Server as before.
    click(pixelOf(geometry, navigation, VM_STOP, false));
    expect(requests).toHaveLength(1);
    expect(store.selection.peek()).toEqual({ kind: "item", key: VM_STOP });
  });

  it("treats a press beyond Interaction_Distance as a press on the face (Req 36.6)", () => {
    // 8 m aisles, so the camera can stand 3.5 m straight in front of the face.
    const { store, navigation, geometry, requests, click } = setup("Permitted", 8);
    const face = geometry.equipment.get(VM_STOP)?.frontFace;
    if (face === undefined) throw new Error("not placed");
    expect(navigation.goTo(VM_STOP)).toBe(true);
    const far = add3(face.center, scale3(face.normal, 3.5));
    navigation.moveToPoint({ x: far.x, z: far.z });
    expect(
      leavesInteraction(geometry, navigation.pose.position, { equipment: VM_STOP, face: "front" }),
    ).toBe(true);
    click(pixelOf(geometry, navigation, VM_STOP, true));
    expect(requests).toEqual([]);
    expect(store.selection.peek()).toEqual({ kind: "item", key: VM_STOP });
    expect(store.interactive.peek()).toBeNull();
  });
});
