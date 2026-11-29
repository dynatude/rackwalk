// @vitest-environment happy-dom
// A DOM test of the hover and focus tooltips (hall-view tasks.md, task 21.2; Requirement 3,
// criteria 11, 20, and 21; Requirement 9, criterion 6): the whole client through `bootstrap` with
// the null renderer, a fake `fetch`, a fake State_Sync socket, and animation frames that run only
// when the test runs them. Pointer movement over the canvas shows the tooltip of the Equipment
// item, the Component, or the Link under the pointer, and leaving the canvas hides it; keyboard
// focus on a panel, on a Component entry, or on a Link entry shows the tooltip of that item, and
// moving focus to the Overlay_Panels hides it.
import {
  type EntityKey,
  HALL_DATA_ROUTES,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
} from "@rackwalk/contract";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import {
  type BootstrapElements,
  bootstrap,
  createNullRenderer,
  type RackwalkClient,
} from "../src/app/bootstrap.js";
import { TOOLTIP_ID } from "../src/app/Shell.js";
import { componentPosition } from "../src/geometry/component-position.js";
import { routeLink } from "../src/geometry/link-route.js";
import { add3, scale3, sub3, type Vec3, vec2 } from "../src/geometry/vec.js";
import { cameraViewProjection } from "../src/input/input-controller.js";
import { type Pixel, projectToViewport } from "../src/panels/placement.js";
import { hallCamera } from "../src/renderer/camera.js";
import { fakeFetch, fakeWebSocketCtor, flush } from "./support/fake-transport.js";
import {
  CABLE,
  HOST_A,
  HOST_B,
  LAB_HALL,
  overlayHallResponse,
  overlayListResponse,
  PORT_B,
} from "./support/overlay-dom.js";
import { accessDeps, sessionInfo, sessionRouteResponse } from "./support/session-info.js";

const BASE_URL = "http://rackwalk.test";
const VIEWPORT = { width: 1600, height: 900 };

function pageElements(): BootstrapElements {
  const hallRegion = document.createElement("main");
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  Object.defineProperty(canvas, "clientWidth", { value: VIEWPORT.width });
  Object.defineProperty(canvas, "clientHeight", { value: VIEWPORT.height });
  const panelHost = document.createElement("div");
  const overlayHost = document.createElement("div");
  hallRegion.append(canvas, panelHost);
  document.body.append(hallRegion, overlayHost);
  return { hallRegion, canvas, panelHost, overlayHost };
}

/** Animation frames that run only on `runFrames`. */
function manualFrames() {
  let queue: (() => void)[] = [];
  return {
    now: () => 0,
    requestFrame: (callback: () => void) => {
      queue.push(callback);
      return queue.length;
    },
    cancelFrame: () => {
      queue = [];
    },
    runFrames: () => {
      const frames = queue;
      queue = [];
      for (const frame of frames) frame();
    },
  };
}

let running: RackwalkClient | undefined;

afterEach(() => {
  act(() => running?.dispose());
  running = undefined;
  document.body.replaceChildren();
  document.head.replaceChildren();
});

/**
 * The Layout and state of `LAB_HALL` with both Hosts in the top Rack_Slots, near the eye height,
 * so that both Hosts and the Port of `HOST_B` lie in the view of the Go_To pose of `HOST_A`.
 */
function hallResponse(): LayoutAndState {
  const response = overlayHallResponse();
  const rack = response.dataHall.rows[0]?.racks[0];
  if (rack === undefined) throw new Error("The fixture has no Rack.");
  rack.placements = rack.placements.map((placement) => ({
    ...placement,
    firstSlot: placement.entityKey === HOST_A ? 4 : 3,
  }));
  return response;
}

/** The client with `LAB_HALL` open and loaded; every camera move is instant (reduced motion). */
async function openLabHall() {
  const info = sessionInfo();
  const sockets = fakeWebSocketCtor();
  const transport = fakeFetch((url) => {
    const session = sessionRouteResponse(url, info);
    if (session !== undefined) return session;
    if (url.pathname === HALL_DATA_ROUTES.dataHallList) {
      return { status: 200, body: overlayListResponse() };
    }
    if (url.pathname === layoutAndStatePath(LAB_HALL)) {
      return { status: 200, body: hallResponse() };
    }
    return { status: 404 };
  });
  const elements = pageElements();
  const frames = manualFrames();
  let result: ReturnType<typeof bootstrap> | undefined;
  act(() => {
    result = bootstrap({
      document,
      elements,
      baseUrl: BASE_URL,
      fetch: transport.fetch,
      WebSocket: sockets.Ctor,
      storage: null,
      offerStorage: null,
      createRenderer: createNullRenderer,
      logger: { warn: () => {} },
      timers: {
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
      },
      now: () => 2_000,
      random: () => 0,
      navigationClock: frames,
      prefersReducedMotion: () => true,
      ...accessDeps(info),
    });
  });
  if (result?.kind !== "started") throw new Error("The client did not start.");
  const client = result.client;
  running = client;
  const socket = sockets.sockets[0];
  socket?.fireOpen();
  const ack = (dataHalls: string[]) =>
    socket?.fireMessage(JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls }));
  await act(async () => {
    ack([]);
    await flush();
  });
  act(() => {
    client.store.openDataHall(LAB_HALL);
  });
  await act(async () => {
    ack([LAB_HALL]);
    await flush();
  });
  if (client.navigation.geometry?.dataHallId !== LAB_HALL) throw new Error("No hall geometry.");
  return { client, elements, frames };
}

type Harness = Awaited<ReturnType<typeof openLabHall>>;

/** The viewport pixel of a world point from the current camera, or a failed test. */
function pixelOf(client: RackwalkClient, point: Vec3): Pixel {
  const geometry = client.navigation.geometry;
  if (geometry === null) throw new Error("No hall geometry.");
  const camera = hallCamera(
    client.navigation.pose,
    VIEWPORT.width / VIEWPORT.height,
    geometry.bounds,
  );
  const pixel = projectToViewport(cameraViewProjection(camera), point, VIEWPORT);
  if (pixel === null) throw new Error("The point is not on the screen.");
  return pixel;
}

/**
 * A point of the Front_Panel of `entity`, a quarter of the panel width right of its centre. The
 * Cable runs up the centre line of the Rack's front face, 5 mm in front of it, and a pointer on
 * the Cable picks the Cable (`pick.ts`), so the point keeps clear of it.
 */
function facePoint(client: RackwalkClient, entity: EntityKey): Vec3 {
  const placed = client.navigation.geometry?.equipment.get(entity);
  if (placed === undefined) throw new Error(`${entity} is not placed.`);
  const face = placed.frontFace;
  return add3(face.center, scale3(face.right, face.width / 4));
}

/** Faces the Rack of both Hosts from half a metre farther back than the Go_To pose. */
function standBack(client: RackwalkClient): void {
  act(() => {
    client.navigation.goTo(HOST_A);
  });
  const normal = client.navigation.geometry?.equipment.get(HOST_A)?.frontFace.normal;
  if (normal === undefined) throw new Error(`${HOST_A} is not placed.`);
  const { position } = client.navigation.pose;
  act(() => {
    client.navigation.moveToPoint(vec2(position.x + normal.x * 0.5, position.z + normal.z * 0.5));
  });
}

/** Moves the pointer over the canvas and runs the frame in which the controller picks. */
function hover(h: Harness, at: Pixel): void {
  act(() => {
    h.elements.canvas.dispatchEvent(
      new PointerEvent("pointermove", { clientX: at.x, clientY: at.y, bubbles: true }),
    );
    h.frames.runFrames();
  });
}

function leaveCanvas(h: Harness): void {
  act(() => {
    h.elements.canvas.dispatchEvent(new PointerEvent("pointerleave"));
  });
}

/** The text of the tooltip, with runs of white space joined, or null without a tooltip. */
function tooltipText(h: Harness): string | null {
  const tooltip = h.elements.panelHost.querySelector(`#${TOOLTIP_ID}`);
  if (tooltip === null) return null;
  expect(tooltip.getAttribute("role")).toBe("tooltip");
  return (tooltip.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("hover tooltips", () => {
  it("shows the tooltip of the Equipment item under the pointer and hides it on leaving (3.11)", async () => {
    const h = await openLabHall();
    expect(tooltipText(h)).toBeNull();
    standBack(h.client);
    hover(h, pixelOf(h.client, facePoint(h.client, HOST_A)));
    expect(tooltipText(h)).toContain(`Server_Entity: ${HOST_A}`);
    expect(tooltipText(h)).toContain("Critical");
    leaveCanvas(h);
    expect(tooltipText(h)).toBeNull();
  });

  it("shows the tooltip of the Component under the pointer (3.20)", async () => {
    const h = await openLabHall();
    standBack(h.client);
    const state = h.client.store.displayed.peek();
    const geometry = h.client.navigation.geometry;
    if (state === null || geometry === null) throw new Error("No hall.");
    const port = componentPosition(geometry, state, PORT_B);
    if (port === undefined) throw new Error("PORT_B has no position.");
    hover(h, pixelOf(h.client, port));
    expect(tooltipText(h)).toContain(`Port: ${PORT_B}`);
    expect(tooltipText(h)).toContain(`Belongs to ${HOST_B}`);
    leaveCanvas(h);
    expect(tooltipText(h)).toBeNull();
  });

  it("shows the tooltip of the Link under the pointer (3.21)", async () => {
    const h = await openLabHall();
    standBack(h.client);
    const state = h.client.store.displayed.peek();
    const geometry = h.client.navigation.geometry;
    const link = state?.links.get(CABLE);
    if (state === null || geometry === null || link === undefined) throw new Error("No hall.");
    const route = routeLink(geometry, state, link, { route: "overhead-trays" }) ?? [];
    // Points along the Cable's route that lie on the screen, away from the Ports at its ends.
    const candidates: Pixel[] = [];
    for (let i = 0; i + 1 < route.length; i++) {
      const a = route[i];
      const b = route[i + 1];
      if (a === undefined || b === undefined) continue;
      for (const t of [0.25, 0.5, 0.75]) {
        const point = add3(a, scale3(sub3(b, a), t));
        try {
          candidates.push(pixelOf(h.client, point));
        } catch {
          // Off the screen.
        }
      }
    }
    const shown = candidates.some((at) => {
      hover(h, at);
      return tooltipText(h)?.startsWith("Cable") === true;
    });
    expect(shown).toBe(true);
    expect(tooltipText(h)).toContain(`${PORT_B} (${HOST_B})`);
    leaveCanvas(h);
    expect(tooltipText(h)).toBeNull();
  });
});

describe("focus tooltips", () => {
  it("shows the tooltip of the focused panel, Component, and Link and hides it when focus leaves", async () => {
    const h = await openLabHall();
    const { canvas, panelHost, overlayHost } = h.elements;

    // Tab onto the first Front_Panel of the Hall_View (3.11).
    act(() => {
      canvas.focus();
      canvas.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true }),
      );
    });
    expect(tooltipText(h)).toMatch(/^Server_Entity: c1:host-[ab]/);

    // The Front_Panel of HOST_B in Interactive_Mode lists its Port and the Cable after it.
    act(() => {
      h.client.navigation.goTo(HOST_B);
      h.client.store.enterInteractive(HOST_B, "front");
    });
    const component = panelHost.querySelector<HTMLButtonElement>("button.rw-entry:not(.rw-link)");
    const cable = panelHost.querySelector<HTMLButtonElement>("button.rw-link");
    if (component === null || cable === null) throw new Error("No Component or Link entry.");

    act(() => component.focus());
    expect(tooltipText(h)).toContain(`Port: ${PORT_B}`);
    act(() => cable.focus());
    expect(tooltipText(h)).toMatch(/^Cable/);

    // Focus moves to the Overlay_Panels: the tooltip goes.
    const overlayButton = overlayHost.querySelector<HTMLButtonElement>("button");
    if (overlayButton === null) throw new Error("No overlay button.");
    act(() => overlayButton.focus());
    expect(tooltipText(h)).toBeNull();
  });
});
