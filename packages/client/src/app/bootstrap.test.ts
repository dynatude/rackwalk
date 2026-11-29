// @vitest-environment happy-dom
// The composition of the client (hall-view tasks.md, task 17.1; access-and-audit tasks.md, task
// 11.8) with a fake `fetch`, a fake State_Sync socket, and the null renderer: the startup flow
// applies the stored View_Layers to the Data_Hall list (Req 10.15), opening a Data_Hall from the
// Hall_Selector reports the open set and loads it with the camera at the Hall_Entrance (Req 1.7,
// 1.8, 6.12), a `hall` part that arrives between the acknowledgement and the Layout and state
// reaches the store, and a browser without WebGL 2 gets a plain message.
//
// Access: `startClient` fetches the SessionInfo first and leaves for the sign-in at a 401 (Req
// 1.11, 1.15, 2.5); the Rackwalk_Settings live on the backend, with the settings of this browser
// moved there once (Req 1.15, 1.16); an ended Session leaves for the sign-in without the
// Disconnected_Banner (Req 1.10, 1.11); input is reported as User activity (Req 1.12); the
// session messages reach the AccountPanel (Req 3.9, 3.10); and the Reduced_Detail_Mode offer is
// made once per `sessionTag`.
//
// Administration (task 14.5; Req 1.16): an Administrator gets the admin Overlay_Panels, whose
// results reach the Screen_Reader_Live_Region, and a Member gets none and sends no admin request.
import {
  ACCESS_ROUTES,
  ADMIN_ROUTES,
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  HALL_DATA_ROUTES,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPERATION_ROUTES,
  SESSION_ENDED_CLOSE_CODE,
  type SessionInfo,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import {
  type FakeResponse,
  fakeFetch,
  fakeWebSocketCtor,
  flush,
} from "../../test/support/fake-transport.js";
import {
  HOST_B,
  LAB_HALL,
  labHallUpdate,
  overlayHallResponse,
  overlayListResponse,
} from "../../test/support/overlay-dom.js";
import {
  accessDeps,
  identityStatus,
  sessionInfo,
  sessionRouteResponse,
} from "../../test/support/session-info.js";
import { loadedAnnouncement } from "../admin/records-model.js";
import { ACCOUNT_PANEL_TEXTS, roleText, signedInText } from "../overlays/account-panel-model.js";
import { REDUCED_DETAIL_OFFER_KEY } from "../perf/fps-trigger.js";
import { WebGL2UnavailableError } from "../renderer/viewport.js";
import { SETTINGS_STORAGE_KEY, type SettingsStorage } from "../settings/settings.js";
import {
  type BootstrapDeps,
  type BootstrapElements,
  bootstrap,
  createNullRenderer,
  type RackwalkClient,
  type RendererContext,
  type StartResult,
  startClient,
  WEBGL2_UNAVAILABLE_MESSAGE,
} from "./bootstrap.js";

const BASE_URL = "http://rackwalk.test";

function memoryStorage(initial: Record<string, string> = {}): SettingsStorage & {
  items: Map<string, string>;
} {
  const items = new Map(Object.entries(initial));
  return {
    items,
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

interface HarnessOptions {
  info?: SessionInfo;
  /** Answers a path before the default answers; undefined falls through to them. */
  respond?: (url: URL) => FakeResponse | undefined;
  deps?: Partial<BootstrapDeps>;
}

function harness(options: HarnessOptions = {}) {
  const info = options.info ?? sessionInfo();
  const sockets = fakeWebSocketCtor();
  const transport = fakeFetch((url) => {
    const answer = options.respond?.(url) ?? sessionRouteResponse(url, info);
    if (answer !== undefined) return answer;
    if (url.pathname === HALL_DATA_ROUTES.dataHallList) {
      return { status: 200, body: overlayListResponse() };
    }
    if (url.pathname === layoutAndStatePath(LAB_HALL)) {
      return { status: 200, body: overlayHallResponse() };
    }
    return { status: 404 };
  });
  const elements = pageElements();
  const access = accessDeps(info);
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
    ...access,
    ...options.deps,
  };
  /** The requests to the hall data routes, in order. */
  const hallRequests = () => transport.requests.filter((url) => !url.includes("/api/session"));
  return {
    deps,
    elements,
    sockets: sockets.sockets,
    requests: transport.requests,
    calls: transport.calls,
    hallRequests,
    navigated: access.navigated,
  };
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

async function startThroughSession(h: ReturnType<typeof harness>): Promise<StartResult> {
  const { sessionInfo: _fetched, ...deps } = h.deps;
  let result: StartResult | undefined;
  await act(async () => {
    result = await startClient(deps);
    await flush();
  });
  if (result === undefined) throw new Error("startClient did not settle.");
  if (result.kind === "started") running = result.client;
  return result;
}

/** Opens the socket and acknowledges the empty open set, so the Data_Hall list loads. */
async function connect(h: ReturnType<typeof harness>) {
  const socket = h.sockets[0];
  if (socket === undefined) throw new Error("No State_Sync socket was opened.");
  socket.fireOpen();
  await act(async () => {
    socket.fireMessage(ack([]));
    await flush();
  });
  return socket;
}

const SETTINGS_PUT = `${BASE_URL}${ACCESS_ROUTES.settings}`;

/** The heading ids of the admin Overlay_Panels (administration task 14.5). */
const ADMIN_PANEL_HEADINGS = [
  "rw-connections-heading",
  "rw-layout-definitions-heading",
  "rw-topology-definitions-heading",
  "rw-admin-records-heading",
];

/** The Overlay_Panel section labelled by the heading with the id. */
function overlaySection(h: ReturnType<typeof harness>, headingId: string): Element | null {
  return h.elements.overlayHost.querySelector(`section[aria-labelledby="${headingId}"]`);
}

describe("bootstrap", () => {
  it("runs the startup flow and applies the stored View_Layers to the list (Req 10.15)", async () => {
    // The backend stores nothing yet; this browser holds the settings of `LocalStorageSettings`.
    const storage = memoryStorage({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({ viewLayersOn: { Network: false } }),
    });
    const h = harness({ deps: { storage } });
    const client = start(h);
    const socket = h.sockets[0];
    expect(socket?.url).toBe(`ws://rackwalk.test${STATE_SYNC_PATH}`);
    socket?.fireOpen();
    expect(socket?.sentOpenSets()).toEqual([[]]);
    expect(h.hallRequests().filter((url) => url !== SETTINGS_PUT)).toEqual([]);

    await act(async () => {
      socket?.fireMessage(ack([]));
      await flush();
    });
    // The connection also reads the Session's Operations (vm-operations Req 5.23).
    expect(h.hallRequests().filter((url) => url !== SETTINGS_PUT)).toEqual([
      `${BASE_URL}${HALL_DATA_ROUTES.dataHallList}`,
      `${BASE_URL}${OPERATION_ROUTES.operations}`,
    ]);
    expect(client.store.dataHallList.value?.dataHalls.size).toBe(3);
    expect([...client.store.layersOn.value]).toEqual(["Power"]);
    expect(client.store.connected.value).toBe(true);
    expect(h.elements.overlayHost.textContent).toContain("region-1");
    expect(document.head.querySelector("style")?.textContent).toContain(":focus-visible");

    // The local settings moved to the backend once, and the local key is gone (Req 1.15, 1.16).
    const put = h.calls.filter((call) => call.url === SETTINGS_PUT);
    expect(put).toHaveLength(1);
    expect(put[0]?.init?.method).toBe("PUT");
    expect(JSON.parse(put[0]?.init?.body ?? "null")).toMatchObject({
      viewLayersOn: { Network: false },
    });
    expect(storage.items.has(SETTINGS_STORAGE_KEY)).toBe(false);
  });

  it("opens a Data_Hall from the Hall_Selector at its Hall_Entrance (Req 1.7, 1.8, 6.12)", async () => {
    const h = harness();
    const client = start(h);
    const socket = await connect(h);

    const button = [...h.elements.overlayHost.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("region-1"),
    );
    expect(button).toBeDefined();
    act(() => button?.click());
    expect(client.store.currentDataHall.value).toBe(LAB_HALL);
    expect(socket.sentOpenSets()).toEqual([[], [LAB_HALL]]);

    // A `hall` part after the acknowledgement and before the Layout and state is replayed.
    await act(async () => {
      socket.fireMessage(ack([LAB_HALL]));
      socket.fireMessage(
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
      socket.fireMessage(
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
      deps: {
        createRenderer: () => {
          throw new WebGL2UnavailableError();
        },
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

describe("startClient and access (access-and-audit task 11.8)", () => {
  it("fetches the SessionInfo first and starts with the backend's settings, Role, and Cloud_Identities (Req 1.15, 2.5, 3.10)", async () => {
    const info = sessionInfo({
      role: "Administrator",
      settings: {
        walkingSpeed: 2,
        reducedMotion: false,
        focusSwitchKey: "F6",
        componentDrawDistance: 10,
        viewLayersOn: { Network: false },
        reducedDetailMode: false,
      },
    });
    const storage = memoryStorage({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({ walkingSpeed: 3 }),
    });
    const h = harness({ info, deps: { storage } });
    const result = await startThroughSession(h);
    if (result.kind !== "started") throw new Error(`The client did not start: ${result.kind}`);
    const client = result.client;

    expect(h.requests[0]).toBe(`${BASE_URL}${ACCESS_ROUTES.session}`);
    expect(h.calls[0]?.init?.credentials).toBe("same-origin");
    expect(client.sessionInfo.role).toBe("Administrator");
    expect(client.sessionInfo.permittedActions).toContain("view-administrator-records");
    // The backend's settings win; the browser's are not moved over them.
    expect(client.settings.get().walkingSpeed).toBe(2);
    expect(h.requests).not.toContain(SETTINGS_PUT);
    expect(storage.items.has(SETTINGS_STORAGE_KEY)).toBe(true);

    await connect(h);
    expect([...client.store.layersOn.value]).toEqual(["Power"]);
    const text = h.elements.overlayHost.textContent ?? "";
    expect(text).toContain(ACCOUNT_PANEL_TEXTS.heading);
    expect(text).toContain(signedInText("Ana Ruiz"));
    expect(text).toContain(roleText("Administrator"));
    expect(text).toContain(ACCOUNT_PANEL_TEXTS.notConnected);
  });

  it("shows the admin panels to an Administrator and announces their results (administration Req 1.16)", async () => {
    const info = sessionInfo({ role: "Administrator" });
    const h = harness({
      info,
      respond: (url) => {
        if (url.pathname === ADMIN_ROUTES.connections) return { status: 200, body: [] };
        if (url.pathname === ADMIN_ROUTES.records) {
          return { status: 200, body: { byConnection: [] } };
        }
        return undefined;
      },
    });
    start(h);
    await connect(h);
    await act(async () => {
      await flush();
    });
    for (const heading of ADMIN_PANEL_HEADINGS) {
      expect(overlaySection(h, heading), heading).not.toBeNull();
    }
    // The RecordsPanel's load result reaches the Screen_Reader_Live_Region of the Hall_View.
    expect(h.elements.panelHost.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      loadedAnnouncement([]),
    );
    expect(h.requests).toContain(`${BASE_URL}${ADMIN_ROUTES.records}`);
  });

  it("shows no admin panel to a Member and sends no admin request (administration Req 1.16)", async () => {
    const h = harness();
    start(h);
    await connect(h);
    for (const heading of ADMIN_PANEL_HEADINGS) {
      expect(overlaySection(h, heading), heading).toBeNull();
    }
    expect(h.requests.some((url) => url.includes("/api/admin/"))).toBe(false);
  });

  it("leaves for the sign-in at once when the SessionInfo request answers 401 (Req 1.11)", async () => {
    const h = harness({
      respond: (url) => (url.pathname === ACCESS_ROUTES.session ? { status: 401 } : undefined),
      deps: { location: { pathname: "/halls", search: "?hall=a" } },
    });
    const result = await startThroughSession(h);
    expect(result.kind).toBe("session-ended");
    expect(h.navigated).toEqual([`/auth/sign-in?returnTo=${encodeURIComponent("/halls?hall=a")}`]);
    expect(h.sockets).toEqual([]);
    expect(h.requests).toEqual([`${BASE_URL}${ACCESS_ROUTES.session}`]);
  });

  it("shows the reason and starts nothing when the SessionInfo cannot be loaded", async () => {
    const h = harness({
      respond: (url) => (url.pathname === ACCESS_ROUTES.session ? { status: 503 } : undefined),
    });
    const result = await startThroughSession(h);
    expect(result.kind).toBe("session-unavailable");
    if (result.kind !== "session-unavailable") return;
    expect(h.elements.hallRegion.querySelector('[role="alert"]')?.textContent).toBe(result.message);
    expect(h.sockets).toEqual([]);
    expect(h.navigated).toEqual([]);
  });

  it("leaves for the sign-in when the socket closes with 4401, without the Disconnected_Banner (Req 1.10, 1.11)", async () => {
    const h = harness({ deps: { location: { pathname: "/", search: "" } } });
    const client = start(h);
    const socket = await connect(h);

    await act(async () => {
      socket.fireClose(SESSION_ENDED_CLOSE_CODE);
      await flush();
    });
    expect(h.navigated).toEqual([`/auth/sign-in?returnTo=${encodeURIComponent("/")}`]);
    expect(client.session.connectionStatus()).toBe("session-ended");
    expect(client.store.connected.value).toBe(true);
    expect(h.sockets).toHaveLength(1);
  });

  it("leaves for the sign-in once when a hall data request answers 401 (Req 1.11)", async () => {
    const h = harness({
      respond: (url) =>
        url.pathname === HALL_DATA_ROUTES.dataHallList ? { status: 401 } : undefined,
    });
    start(h);
    await connect(h);
    await act(async () => {
      await flush();
    });
    expect(h.navigated).toEqual([`/auth/sign-in?returnTo=${encodeURIComponent("/")}`]);
  });

  it("reports keyboard input at the document as User activity (Req 1.12)", async () => {
    const h = harness();
    start(h);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "w" }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "w" }));
      await flush();
    });
    const reports = h.calls.filter((call) => call.url === `${BASE_URL}${ACCESS_ROUTES.activity}`);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.init?.method).toBe("POST");
  });

  it("hands the session messages of the socket to the AccountPanel (Req 3.9, 3.10)", async () => {
    const h = harness();
    start(h);
    const socket = await connect(h);
    await act(async () => {
      socket.fireMessage(
        JSON.stringify({
          type: CLOUD_IDENTITIES_MESSAGE_TYPE,
          identities: [identityStatus({ state: "connected", identityName: "ana@sim" })],
        }),
      );
      await flush();
    });
    expect(h.elements.overlayHost.textContent).toContain("ana@sim");
    expect(h.elements.panelHost.textContent).toContain("ana@sim");
  });

  it("makes the Reduced_Detail_Mode offer once per sessionTag", () => {
    const offerStorage = memoryStorage();
    const contexts: RendererContext[] = [];
    const capture = (context: RendererContext) => {
      contexts.push(context);
      return createNullRenderer(context);
    };
    const offeredIn = (tag: string): boolean => {
      const h = harness({
        info: sessionInfo({ sessionTag: tag }),
        deps: { offerStorage, createRenderer: capture },
      });
      const client = start(h);
      act(() => contexts.at(-1)?.onLowFrameRate());
      const offered = client.store.reducedDetailOffered.value;
      act(() => client.dispose());
      running = undefined;
      return offered;
    };
    expect(offeredIn("session-a")).toBe(true);
    expect(offerStorage.items.get(REDUCED_DETAIL_OFFER_KEY)).toBe("session-a");
    expect(offeredIn("session-a")).toBe(false);
    expect(offeredIn("session-b")).toBe(true);
  });
});
