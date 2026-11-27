// @vitest-environment happy-dom
// The composition of the client (hall-view tasks.md, task 17.1) with a fake `fetch`, a fake
// State_Sync socket, and the null renderer: the startup flow applies the stored View_Layers to the
// Data_Hall list (Req 10.15), opening a Data_Hall from the Hall_Selector reports the open set and
// loads it with the camera at the Hall_Entrance (Req 1.7, 1.8, 6.12), a `hall` part that arrives
// between the acknowledgement and the Layout and state reaches the store, and a browser without
// WebGL 2 gets a plain message.
import {
  HALL_DATA_ROUTES,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, fakeWebSocketCtor, flush } from "../../test/support/fake-transport.js";
import {
  HOST_B,
  LAB_HALL,
  labHallUpdate,
  overlayHallResponse,
  overlayListResponse,
} from "../../test/support/overlay-dom.js";
import { WebGL2UnavailableError } from "../renderer/viewport.js";
import { SETTINGS_STORAGE_KEY, type SettingsStorage } from "../settings/settings.js";
import {
  type BootstrapDeps,
  type BootstrapElements,
  bootstrap,
  createNullRenderer,
  type RackwalkClient,
  WEBGL2_UNAVAILABLE_MESSAGE,
} from "./bootstrap.js";

const BASE_URL = "http://rackwalk.test";

function memoryStorage(initial: Record<string, string> = {}): SettingsStorage {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
}

function pageElements(): BootstrapElements {
  const hallRegion = document.createElement("main");
  const canvas = document.createElement("canvas");
  const panelHost = document.createElement("div");
  const overlayHost = document.createElement("div");
  hallRegion.append(canvas, panelHost);
  document.body.append(hallRegion, overlayHost);
  return { hallRegion, canvas, panelHost, overlayHost };
}

function harness(overrides: Partial<BootstrapDeps> = {}) {
  const sockets = fakeWebSocketCtor();
  const transport = fakeFetch((url) => {
    if (url.pathname === HALL_DATA_ROUTES.dataHallList) {
      return { status: 200, body: overlayListResponse() };
    }
    if (url.pathname === layoutAndStatePath(LAB_HALL)) {
      return { status: 200, body: overlayHallResponse() };
    }
    return { status: 404 };
  });
  const elements = pageElements();
  const deps: BootstrapDeps = {
    document,
    elements,
    baseUrl: BASE_URL,
    fetch: transport.fetch,
    WebSocket: sockets.Ctor,
    storage: memoryStorage(),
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
    navigationClock: { now: () => 0, requestFrame: () => 0, cancelFrame: () => {} },
    prefersReducedMotion: () => false,
    ...overrides,
  };
  return { deps, elements, sockets: sockets.sockets, requests: transport.requests };
}

function ack(dataHalls: string[]): string {
  return JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls });
}

let running: RackwalkClient | undefined;

afterEach(() => {
  act(() => running?.dispose());
  running = undefined;
  document.body.replaceChildren();
  document.head.replaceChildren();
});

function start(h: ReturnType<typeof harness>): RackwalkClient {
  let result: ReturnType<typeof bootstrap> | undefined;
  act(() => {
    result = bootstrap(h.deps);
  });
  if (result?.kind !== "started") throw new Error("The client did not start.");
  running = result.client;
  return result.client;
}

describe("bootstrap", () => {
  it("runs the startup flow and applies the stored View_Layers to the list (Req 10.15)", async () => {
    const h = harness({
      storage: memoryStorage({
        [SETTINGS_STORAGE_KEY]: JSON.stringify({ viewLayersOn: { Network: false } }),
      }),
    });
    const client = start(h);
    const socket = h.sockets[0];
    expect(socket?.url).toBe(`ws://rackwalk.test${STATE_SYNC_PATH}`);
    socket?.fireOpen();
    expect(socket?.sentOpenSets()).toEqual([[]]);
    expect(h.requests).toEqual([]);

    await act(async () => {
      socket?.fireMessage(ack([]));
      await flush();
    });
    expect(h.requests).toEqual([`${BASE_URL}${HALL_DATA_ROUTES.dataHallList}`]);
    expect(client.store.dataHallList.value?.dataHalls.size).toBe(3);
    expect([...client.store.layersOn.value]).toEqual(["Power"]);
    expect(client.store.connected.value).toBe(true);
    expect(h.elements.overlayHost.textContent).toContain("region-1");
    expect(document.head.querySelector("style")?.textContent).toContain(":focus-visible");
  });

  it("opens a Data_Hall from the Hall_Selector at its Hall_Entrance (Req 1.7, 1.8, 6.12)", async () => {
    const h = harness();
    const client = start(h);
    const socket = h.sockets[0];
    socket?.fireOpen();
    await act(async () => {
      socket?.fireMessage(ack([]));
      await flush();
    });

    const button = [...h.elements.overlayHost.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("region-1"),
    );
    expect(button).toBeDefined();
    act(() => button?.click());
    expect(client.store.currentDataHall.value).toBe(LAB_HALL);
    expect(socket?.sentOpenSets()).toEqual([[], [LAB_HALL]]);

    // A `hall` part after the acknowledgement and before the Layout and state is replayed.
    await act(async () => {
      socket?.fireMessage(ack([LAB_HALL]));
      socket?.fireMessage(
        JSON.stringify(
          labHallUpdate([
            {
              change: "equipment-health",
              entityKey: HOST_B,
              health: { state: "Critical", reason: { inputs: [] } },
            },
          ]),
        ),
      );
      await flush();
    });
    expect(h.requests).toContain(`${BASE_URL}${layoutAndStatePath(LAB_HALL)}`);
    const state = client.store.displayed.value;
    expect(state?.dataHallId).toBe(LAB_HALL);
    expect(state?.health.equipment[HOST_B]?.state).toBe("Critical");
    // One displayed state: the store holds the session's, not a copy (Req 6.1).
    expect(state).toBe(client.session.displayedState());
    expect(client.store.dataHallList.value).toBe(client.session.dataHallList());
    expect(client.navigation.geometry?.dataHallId).toBe(LAB_HALL);
    expect(client.navigation.pose).toEqual(client.navigation.geometry?.entrance);
    expect(client.store.hallSelectorOpen.value).toBe(false);

    // A live update after the load reaches the store once.
    await act(async () => {
      socket?.fireMessage(
        JSON.stringify(
          labHallUpdate([
            {
              change: "equipment-health",
              entityKey: HOST_B,
              health: { state: "Healthy" },
            },
          ]),
        ),
      );
      await flush();
    });
    expect(client.store.displayed.value?.health.equipment[HOST_B]?.state).toBe("Healthy");
    expect(client.store.displayed.value).toBe(state);
  });

  it("shows a plain message when WebGL 2 is not available", () => {
    const h = harness({
      createRenderer: () => {
        throw new WebGL2UnavailableError();
      },
    });
    let result: ReturnType<typeof bootstrap> | undefined;
    act(() => {
      result = bootstrap(h.deps);
    });
    expect(result).toEqual({ kind: "webgl2-unavailable", message: WEBGL2_UNAVAILABLE_MESSAGE });
    const message = h.elements.hallRegion.querySelector('[role="alert"]');
    expect(message?.textContent).toBe(WEBGL2_UNAVAILABLE_MESSAGE);
    expect(h.elements.hallRegion.contains(h.elements.canvas)).toBe(false);
    expect(h.sockets).toEqual([]);
  });
});
