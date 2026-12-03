// @vitest-environment happy-dom
// DOM tests of the overlay hierarchy of the shell (hall-polish tasks.md, task 21.6; Requirement 11,
// criteria 1 to 4 and 19; Requirement 10, criterion 15), through the composed client of
// `bootstrap.ts` with a fake `fetch`, a fake State_Sync socket, and the null renderer:
// - while a Data_Hall is open, the top bar holds the Position_Readout and the search field, the
//   pinned part of the side panel holds the Health_Summary, the Next_Issue_Control, the
//   Clear_Selection_Control, the Overview_Map control, and the newest notification, and every
//   other panel is folded into one control that shows it;
// - the Association_Panel shows while a Hall_Item is selected and folds when the selection is
//   cleared;
// - the Focus_Switch_Key and Tab reach the pinned controls first, then the Association_Panel, then
//   the folded controls;
// - the `r` key speaks the Position_Readout in the Screen_Reader_Live_Region.
// The admin Overlay_Panel and its Escape are covered by `bootstrap.test.ts`. The folded controls
// are found by their roles and states, not by a fixed list, so a fold added later still passes.
import {
  CONSOLE_LINK_KEY_PARAMETER,
  type ConsoleLinkResponse,
  HALL_DATA_ROUTES,
  type ItemKey,
  type KindName,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  type RackId,
  type StateSyncUpdate,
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
  HOST_A,
  LAB,
  LAB_HALL,
  overlayHallResponse,
  overlayListResponse,
  PORT_A,
  query,
} from "../../test/support/overlay-dom.js";
import { accessDeps, sessionInfo, sessionRouteResponse } from "../../test/support/session-info.js";
import {
  AMBIENT_GAIN,
  CHIME_MIN_INTERVAL_MS,
  SOUND_PENDING_TEXT,
  type SoundContext,
  type SoundParam,
} from "../audio/sound.js";
import { benchmarkWalk, walkLegs } from "../bench/benchmark-walk.js";
import {
  GUIDED_WALK_STEP_MS,
  LOOK_RADIANS_PER_PIXEL,
  type NavigationClock,
} from "../navigation/navigation-controller.js";
import {
  CONSOLE_LINK_TEXTS,
  CONSOLE_LINK_WINDOW_FEATURES,
} from "../overlays/EntityDetailsPanel.js";
import { LEGEND_SUMMARY_ID } from "../overlays/Legend.js";
import { POSITION_READOUT_ID } from "../overlays/PositionReadout.js";
import {
  FOCUS_SWITCH_CHANGE_ID,
  SETTINGS_COLOR_BY_ID,
  SETTINGS_PANEL_SUMMARY_ID,
  SETTINGS_SOUND_PENDING_ID,
} from "../overlays/SettingsPanel.js";
import { SOUND_CONTROL_ID, SOUND_PENDING_ID } from "../overlays/SoundControl.js";
import { FOLD_OPEN_ATTRIBUTE, OVERLAY_REGION_ATTRIBUTE } from "../overlays/styles.js";
import type { RenderSettings } from "../render-model/draw-set.js";
import { zoomedFovY } from "../renderer/camera.js";
import { DEFAULT_SETTINGS, type SettingsStorage } from "../settings/settings.js";
import {
  type BootstrapDeps,
  type BootstrapElements,
  bootstrap,
  createNullRenderer,
  type RackwalkClient,
} from "./bootstrap.js";
import { PANELS_HINT_MS, panelsHiddenHint } from "./presentation.js";
import { COLOR_BY_FOLD_SELECT_ID, FOLD_IDS, foldToggleId } from "./Shell.js";

const BASE_URL = "http://rackwalk.test";

function memoryStorage(): SettingsStorage {
  const items = new Map<string, string>();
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

let running: RackwalkClient | undefined;

afterEach(() => {
  act(() => running?.dispose());
  running = undefined;
  document.body.replaceChildren();
  document.head.replaceChildren();
});

const ack = (dataHalls: string[]) => JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls });

/**
 * A started client with `LAB_HALL` open and loaded, the camera at its Hall_Entrance; `overrides`
 * replace dependencies such as the timers, the clocks, and the renderer.
 */
async function openHall(
  overrides: Partial<BootstrapDeps> = {},
  /** Answers a path before the default answers; undefined falls through to them. */
  respond?: (url: URL) => FakeResponse | undefined,
): Promise<{
  client: RackwalkClient;
  elements: BootstrapElements;
  socket: ReturnType<typeof fakeWebSocketCtor>["sockets"][number];
}> {
  const info = sessionInfo();
  const sockets = fakeWebSocketCtor();
  const transport = fakeFetch((url) => {
    const answer = respond?.(url) ?? sessionRouteResponse(url, info);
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
    ...accessDeps(info),
    ...overrides,
  };
  let result: ReturnType<typeof bootstrap> | undefined;
  act(() => {
    result = bootstrap(deps);
  });
  if (result?.kind !== "started") throw new Error("The client did not start.");
  const client = result.client;
  running = client;
  const socket = sockets.sockets[0];
  if (socket === undefined) throw new Error("No State_Sync socket was opened.");
  socket.fireOpen();
  await act(async () => {
    socket.fireMessage(ack([]));
    await flush();
  });
  act(() => {
    client.store.openDataHall(LAB_HALL);
  });
  await act(async () => {
    socket.fireMessage(ack([LAB_HALL]));
    await flush();
  });
  // End the Arrival_Transition at the Hall_Entrance (hall-polish Req 10.7).
  act(() => {
    client.navigation.beginLook();
    client.navigation.endLook();
  });
  if (client.store.displayed.value?.dataHallId !== LAB_HALL) throw new Error("No hall loaded.");
  return { client, elements, socket };
}

function region(host: ParentNode, name: string): HTMLElement {
  const element = host.querySelector<HTMLElement>(`[${OVERLAY_REGION_ATTRIBUTE}="${name}"]`);
  if (element === null) throw new Error(`no overlay region ${name}`);
  return element;
}

const TABBABLE =
  "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, a[href], [tabindex]";

/** The elements that Tab reaches in the overlay host, in DOM order. */
function tabbables(host: ParentNode): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) => {
    if (element.tabIndex < 0 || element.closest("[hidden]") !== null) return false;
    const details = element.closest("details");
    return details === null || details.open || element.parentElement === details;
  });
}

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  );
  if (button === undefined) throw new Error(`no button "${name}"`);
  return button;
}

describe("OverlayShell hierarchy (hall-polish Req 11.1 to 11.4, 11.19)", () => {
  it("pins what is used every minute and folds every other panel into one control", async () => {
    const { client, elements } = await openHall();
    const host = elements.overlayHost;
    const regions = [...host.querySelectorAll(`[${OVERLAY_REGION_ATTRIBUTE}]`)].map((element) =>
      element.getAttribute(OVERLAY_REGION_ATTRIBUTE),
    );
    expect(regions).toEqual(["top", "side", "pinned", "selection", "toasts", "folds"]);

    const top = region(host, "top");
    expect(top.querySelector(`#${POSITION_READOUT_ID}`)?.textContent).toContain("region-1");
    expect(top.querySelector('input[type="search"]')).not.toBeNull();

    const pinned = region(host, "pinned");
    expect(pinned.textContent).toContain("Health");
    expect(pinned.textContent).toContain("Notifications");
    buttonNamed(pinned, "Next issue");
    buttonNamed(pinned, "Clear selection");
    // The Overview_Map's control, open or closed (M toggles it).
    const overview = [...pinned.querySelectorAll("button")].find((b) =>
      /^(Show|Hide) overview map$/.test(b.getAttribute("aria-label") ?? ""),
    );
    expect(overview).toBeDefined();

    // Each item of the folds is one control in its folded state, and nothing is open.
    const folds = region(host, "folds");
    const slots = [...folds.children] as HTMLElement[];
    // A Member: the Hall_Selector, View_Layer_Control, Filter, Keyboard_Help, account panel, and
    // Operation list at least; the Legend and Settings_Panel join them when they are built.
    expect(slots.length).toBeGreaterThanOrEqual(6);
    for (const slot of slots) {
      expect(slot.hasAttribute(FOLD_OPEN_ATTRIBUTE)).toBe(false);
      const control =
        slot.querySelector('button[aria-expanded="false"]') ??
        slot.querySelector("details:not([open]) > summary");
      expect(control, slot.outerHTML.slice(0, 120)).not.toBeNull();
    }
    for (const label of ["View layers", "Account", "Operations"]) buttonNamed(folds, label);

    // A folded control shows its panel and marks its slot open.
    const viewLayers = buttonNamed(folds, "View layers");
    const panel = host.querySelector<HTMLElement>(
      `#${viewLayers.getAttribute("aria-controls") ?? ""}`,
    );
    expect(panel?.hidden).toBe(true);
    act(() => viewLayers.click());
    expect(viewLayers.getAttribute("aria-expanded")).toBe("true");
    expect(panel?.hidden).toBe(false);
    expect(viewLayers.closest(`[${FOLD_OPEN_ATTRIBUTE}]`)).not.toBeNull();

    // The Hall_Selector is folded into its control, which shows it.
    expect(client.store.hallSelectorOpen.value).toBe(false);
    const selectorToggle = [...folds.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-expanded") === "false" && b.closest("details") === null,
    );
    expect(selectorToggle).toBeDefined();
    act(() => selectorToggle?.click());
    expect(client.store.hallSelectorOpen.value).toBe(true);
  });

  it("shows the Association_Panel for a selection and folds it when the selection clears", async () => {
    const { client, elements } = await openHall();
    const selection = region(elements.overlayHost, "selection");
    const heading = () =>
      [...selection.querySelectorAll("h2")].find((h) =>
        h.textContent?.startsWith("Associated with"),
      );
    expect(heading()).toBeUndefined();
    act(() => client.store.selectItem(PORT_A as ItemKey));
    expect(heading()).toBeDefined();
    act(() => buttonNamed(region(elements.overlayHost, "pinned"), "Clear selection").click());
    expect(client.store.selection.value.kind).toBe("none");
    expect(heading()).toBeUndefined();
  });

  it("orders the focus: pinned controls, then the Association_Panel, then the folded controls", async () => {
    const { client, elements } = await openHall();
    const host = elements.overlayHost;
    act(() => client.store.selectItem(PORT_A as ItemKey));
    const order = tabbables(host);
    const first = (name: string) => {
      const inRegion = region(host, name);
      return order.findIndex((element) => inRegion.contains(element));
    };
    // No positive tabindex reorders the DOM order.
    const positive = [...host.querySelectorAll<HTMLElement>("[tabindex]")].filter(
      (element) => element.tabIndex > 0,
    );
    expect(positive).toEqual([]);
    const top = first("top");
    const pinned = first("pinned");
    const selection = first("selection");
    const folds = first("folds");
    expect(top).toBe(0);
    for (const index of [pinned, selection, folds]) expect(index).toBeGreaterThan(0);
    expect(pinned).toBeGreaterThan(top);
    expect(selection).toBeGreaterThan(pinned);
    expect(folds).toBeGreaterThan(selection);
    // Every pinned control comes before every control of the Association_Panel and the folds.
    const pinnedRegion = region(host, "pinned");
    const pinnedIndices = order.flatMap((element, index) =>
      pinnedRegion.contains(element) ? [index] : [],
    );
    expect(Math.max(...pinnedIndices)).toBeLessThan(selection);

    // The Focus_Switch_Key moves focus from the Hall_View to the first pinned control.
    elements.canvas.focus();
    act(() => {
      elements.canvas.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F6", code: "F6", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(order[0]);
  });

  it("speaks the Position_Readout on the r key (hall-polish Req 10.15)", async () => {
    const { elements } = await openHall();
    elements.canvas.focus();
    act(() => {
      elements.canvas.dispatchEvent(
        new KeyboardEvent("keydown", { key: "r", code: "KeyR", bubbles: true }),
      );
    });
    const live = elements.panelHost.querySelector('[role="status"]');
    expect(live?.textContent?.trim()).toMatch(/^Position: region-1/);
  });
});

// ---- hall-polish task 22.10: the Legend and the presentation aids -----------------------------

/** Timers on a fake clock: `advance` runs each due timeout in time order, inside `act`. */
function fakeClock(start: number) {
  let now = start;
  let next = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  const timers: BootstrapDeps["timers"] = {
    setTimeout: (run, ms) => {
      const handle = next++;
      pending.set(handle, { at: now + ms, run });
      return handle;
    },
    clearTimeout: (handle) => {
      pending.delete(handle as number);
    },
    setInterval: () => 0,
    clearInterval: () => {},
  };
  const advance = (ms: number): void => {
    const end = now + ms;
    for (;;) {
      const due = [...pending]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      pending.delete(due[0]);
      now = due[1].at;
      act(() => due[1].run());
    }
    now = end;
  };
  return { timers, now: () => now, advance };
}

/** A navigation clock whose animation frames run only when the test runs them. */
function frameClock() {
  let now = 0;
  let next = 1;
  const frames = new Map<number, () => void>();
  const clock: NavigationClock = {
    now: () => now,
    requestFrame: (callback) => {
      const handle = next++;
      frames.set(handle, callback);
      return handle;
    },
    cancelFrame: (handle) => {
      frames.delete(handle as number);
    },
  };
  /** Runs the frames that are waiting, at the time `at`. */
  const runFramesAt = (at: number): void => {
    now = at;
    const waiting = [...frames.values()];
    frames.clear();
    act(() => {
      for (const frame of waiting) frame();
    });
  };
  return { clock, now: () => now, runFramesAt };
}

function press(target: HTMLElement, key: string, code = `Key${key.toUpperCase()}`): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true }));
    target.dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true }));
  });
}

/** Whether no ancestor up to the document hides the element. */
function shown(element: Element): boolean {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    if (at instanceof HTMLElement && (at.hidden || at.style.display === "none")) return false;
  }
  return true;
}

function liveText(elements: BootstrapElements): string {
  return elements.panelHost.querySelector('[role="status"]')?.textContent?.trim() ?? "";
}

describe("Legend (hall-polish Req 12.1)", () => {
  it("opens from its folded control and from the l key, which moves focus to it", async () => {
    const { elements } = await openHall();
    const host = elements.overlayHost;
    const summary = query<HTMLElement>(host, `#${LEGEND_SUMMARY_ID}`);
    const details = summary.closest("details");
    if (details === null) throw new Error("The Legend is not a disclosure.");
    expect(details.open).toBe(false);
    expect(details.closest(`[${FOLD_OPEN_ATTRIBUTE}]`)).toBeNull();

    // Its control opens it and marks its fold open.
    act(() => summary.click());
    expect(details.open).toBe(true);
    expect(details.closest(`[${FOLD_OPEN_ATTRIBUTE}]`)).not.toBeNull();
    expect(details.querySelectorAll("[data-legend-sample]").length).toBeGreaterThan(0);
    act(() => summary.click());
    expect(details.open).toBe(false);

    // The l key opens it from the Hall_View and moves keyboard focus to its summary.
    elements.canvas.focus();
    press(elements.canvas, "l");
    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(summary);
  });
});

describe("Presentation aids (hall-polish Req 20.1, 20.2, 20.4)", () => {
  it("hides the panels on h with a 3-second hint and keeps the banners shown", async () => {
    const time = fakeClock(2_000);
    const { elements, socket } = await openHall({ timers: time.timers, now: time.now });
    const host = elements.overlayHost;
    elements.canvas.focus();
    press(elements.canvas, "h");

    const hint = panelsHiddenHint("F6");
    expect(host.textContent).toContain(hint);
    expect(liveText(elements)).toContain(hint);
    for (const name of ["side", "folds"]) expect(shown(region(host, name))).toBe(false);
    expect(shown(query(host, 'input[type="search"]'))).toBe(false);
    expect(shown(query(host, `#${POSITION_READOUT_ID}`))).toBe(false);
    expect(tabbables(host).filter(shown)).toEqual([]);

    // The Disconnected_Banner still shows while the panels are hidden.
    await act(async () => {
      socket.fireClose(1006);
      await flush();
    });
    const banner = [...host.querySelectorAll('[role="alert"] p')].find((p) =>
      p.textContent?.includes("connection to the Rackwalk backend is lost"),
    );
    expect(banner).toBeDefined();
    if (banner !== undefined) expect(shown(banner)).toBe(true);

    // The hint goes after 3 seconds; the panels stay hidden.
    time.advance(PANELS_HINT_MS - 1);
    expect(host.textContent).toContain(hint);
    time.advance(1);
    expect(host.textContent).not.toContain(hint);
    expect(shown(region(host, "side"))).toBe(false);

    // h again shows them; focus stays in the Hall_View.
    press(elements.canvas, "h");
    for (const name of ["side", "folds"]) expect(shown(region(host, name))).toBe(true);
    expect(document.activeElement).toBe(elements.canvas);
  });

  it("shows the hidden panels on the Focus_Switch_Key and moves focus to them", async () => {
    const { elements } = await openHall();
    const host = elements.overlayHost;
    elements.canvas.focus();
    press(elements.canvas, "h");
    expect(shown(region(host, "side"))).toBe(false);

    press(elements.canvas, "F6", "F6");
    for (const name of ["side", "folds"]) expect(shown(region(host, name))).toBe(true);
    expect(host.textContent).not.toContain(panelsHiddenHint("F6"));
    const first = tabbables(host)[0];
    expect(first).toBeDefined();
    expect(document.activeElement).toBe(first);
  });

  it("saves the frame on p as a PNG named after the Region and the time", async () => {
    const at = new Date(2026, 10, 25, 9, 5, 7).getTime();
    const blob = new Blob(["png"], { type: "image/png" });
    const saved: { blob: Blob; name: string }[] = [];
    const { elements } = await openHall({
      now: () => at,
      createRenderer: (context) => ({
        ...createNullRenderer(context),
        captureFrame: async () => blob,
      }),
      saveFile: (file, name) => saved.push({ blob: file, name }),
    });
    elements.canvas.focus();
    await act(async () => {
      press(elements.canvas, "p");
      await flush();
    });
    const name = "rackwalk-region-1-20261125-090507.png";
    expect(saved).toEqual([{ blob, name }]);
    expect(liveText(elements)).toContain(`Picture saved as ${name}.`);
  });
});

describe("Guided_Walk (hall-polish Req 20.6 to 20.8)", () => {
  /** The legs of the walk that the Navigation_Controller walks in the open Data_Hall. */
  function legsOf(client: RackwalkClient) {
    const geometry = client.navigation.geometry;
    const state = client.store.displayed.value;
    if (geometry === null || state === null) throw new Error("No hall is drawn.");
    const speed = client.settings.get().walkingSpeed;
    const legs = walkLegs(benchmarkWalk(geometry, state, { speed }), geometry);
    if (legs.length < 2) throw new Error("The fixture hall's walk has fewer than two legs.");
    // Each caption starts with the block part of the readout at its leg's start (task 45.2).
    for (const l of legs) {
      expect(l.block).not.toBe("");
      expect(l.caption.startsWith(`${l.block}. `)).toBe(true);
    }
    return legs;
  }

  function topLine(elements: BootstrapElements, caption: string): boolean {
    return region(elements.overlayHost, "top").textContent?.includes(caption) ?? false;
  }

  it("shows and announces each leg's caption while walking, and stops at a key where the camera is", async () => {
    const frames = frameClock();
    const { client, elements } = await openHall({ navigationClock: frames.clock });
    const legs = legsOf(client);
    const [first, second] = [legs[0], legs[1]];
    if (first === undefined || second === undefined) throw new Error("no legs");
    elements.canvas.focus();
    const start = frames.now();
    press(elements.canvas, "g");
    expect(client.navigation.guidedWalking).toBe(true);
    expect(topLine(elements, first.caption)).toBe(true);
    expect(liveText(elements)).toContain(first.caption);

    frames.runFramesAt(start + second.start + 1);
    expect(topLine(elements, second.caption)).toBe(true);
    expect(topLine(elements, first.caption)).toBe(false);
    expect(liveText(elements)).toContain(second.caption);

    // Any key stops it where the camera is, and does nothing else.
    const pose = structuredClone(client.navigation.pose);
    press(elements.canvas, "h");
    expect(client.navigation.guidedWalking).toBe(false);
    expect(client.navigation.pose).toEqual(pose);
    expect(topLine(elements, second.caption)).toBe(false);
    expect(shown(region(elements.overlayHost, "side"))).toBe(true);
    frames.runFramesAt(start + second.start + 5_000);
    expect(client.navigation.pose).toEqual(pose);
  });

  it("stops on a pointer move over the Hall_View and on a click", async () => {
    const frames = frameClock();
    const { client, elements } = await openHall({ navigationClock: frames.clock });
    elements.canvas.focus();
    press(elements.canvas, "g");
    expect(client.navigation.guidedWalking).toBe(true);
    act(() => {
      elements.canvas.dispatchEvent(
        new PointerEvent("pointermove", { movementX: 4, movementY: 0, bubbles: true }),
      );
    });
    expect(client.navigation.guidedWalking).toBe(false);

    press(elements.canvas, "g");
    expect(client.navigation.guidedWalking).toBe(true);
    const pose = structuredClone(client.navigation.pose);
    act(() => {
      elements.canvas.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
      elements.canvas.dispatchEvent(new PointerEvent("pointerup", { button: 0, bubbles: true }));
      elements.canvas.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true }));
    });
    expect(client.navigation.guidedWalking).toBe(false);
    expect(client.navigation.pose).toEqual(pose);
  });

  it("moves at once to the start of each leg every 6 seconds under reduced motion", async () => {
    const time = fakeClock(2_000);
    const frames = frameClock();
    const { client, elements } = await openHall({
      timers: time.timers,
      now: time.now,
      navigationClock: frames.clock,
      prefersReducedMotion: () => true,
    });
    const legs = legsOf(client);
    elements.canvas.focus();
    press(elements.canvas, "g");
    const leg = (index: number) => {
      const found = legs[index % legs.length];
      if (found === undefined) throw new Error(`no leg ${index}`);
      return found;
    };
    expect(client.navigation.pose).toEqual(leg(0).pose);
    expect(topLine(elements, leg(0).caption)).toBe(true);
    expect(liveText(elements)).toContain(leg(0).caption);

    for (let index = 1; index <= legs.length; index++) {
      time.advance(GUIDED_WALK_STEP_MS - 1);
      expect(client.navigation.pose).toEqual(leg(index - 1).pose);
      time.advance(1);
      // An instant move to the start of the next leg, with its caption; the loop repeats.
      expect(client.navigation.pose).toEqual(leg(index).pose);
      expect(topLine(elements, leg(index).caption)).toBe(true);
      expect(liveText(elements)).toContain(leg(index).caption);
    }

    press(elements.canvas, "x", "KeyX");
    expect(client.navigation.guidedWalking).toBe(false);
    const pose = structuredClone(client.navigation.pose);
    time.advance(GUIDED_WALK_STEP_MS * 2);
    expect(client.navigation.pose).toEqual(pose);
  });
});

// ---- hall-polish task 32.9: the wiring of the Settings_Panel, Color_By, sound, and Console_Link ---

function slide(input: HTMLInputElement, value: string): void {
  act(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Settings_Panel in the shell (hall-polish Req 17.1 to 17.10)", () => {
  it("opens on u with focus on its summary, and applies the look settings and field of view", async () => {
    const { client, elements } = await openHall();
    const host = elements.overlayHost;
    elements.canvas.focus();
    press(elements.canvas, "u");
    const summary = query<HTMLElement>(host, `#${SETTINGS_PANEL_SUMMARY_ID}`);
    expect(summary.closest("details")?.open).toBe(true);
    expect(summary.closest(`[${FOLD_OPEN_ATTRIBUTE}]`)).not.toBeNull();
    expect(document.activeElement).toBe(summary);

    /** The heading and pitch change of one Pointer_Look_Mode move. */
    const lookBy = (dx: number, dy: number) => {
      const before = client.navigation.pose;
      act(() => {
        client.navigation.beginLook();
        client.navigation.look(dx, dy);
        client.navigation.endLook();
      });
      const after = client.navigation.pose;
      return { heading: after.heading - before.heading, pitch: after.pitch - before.pitch };
    };
    const base = lookBy(10, -10);
    expect(Math.abs(base.heading)).toBeCloseTo(10 * LOOK_RADIANS_PER_PIXEL, 9);
    expect(Math.abs(base.pitch)).toBeCloseTo(10 * LOOK_RADIANS_PER_PIXEL, 9);

    slide(query(host, "#rw-settings-look-sensitivity"), "2");
    expect(client.settings.get().lookSensitivity).toBe(2);
    const sensitive = lookBy(10, -10);
    expect(sensitive.heading).toBeCloseTo(2 * base.heading, 9);
    expect(sensitive.pitch).toBeCloseTo(2 * base.pitch, 9);

    act(() => query<HTMLInputElement>(host, "#rw-settings-inverted-look").click());
    expect(client.settings.get().invertedLook).toBe(true);
    const inverted = lookBy(10, -10);
    // The upward move tilts the other way; the turn keeps its direction.
    expect(inverted.pitch).toBeCloseTo(-sensitive.pitch, 9);
    expect(inverted.heading).toBeCloseTo(sensitive.heading, 9);

    expect(client.navigation.fovY).toBeCloseTo(zoomedFovY(DEFAULT_SETTINGS.fieldOfView, 1), 12);
    slide(query(host, "#rw-settings-field-of-view"), "70");
    expect(client.settings.get().fieldOfView).toBe(70);
    expect(client.navigation.fovY).toBeCloseTo(zoomedFovY(70, 1), 12);
  });

  it("takes a new Focus_Switch_Key, which then moves focus, and resets every setting", async () => {
    const { client, elements } = await openHall();
    const host = elements.overlayHost;
    elements.canvas.focus();
    press(elements.canvas, "u");
    const change = query<HTMLButtonElement>(host, `#${FOCUS_SWITCH_CHANGE_ID}`);
    act(() => change.click());
    // The pressed key reaches the capture only: Shift is refused, F8 is taken.
    press(change, "Shift", "ShiftLeft");
    expect(host.textContent).toContain("Shift cannot be the focus switch key");
    press(change, "F8", "F8");
    expect(client.settings.get().focusSwitchKey).toBe("F8");
    // The Keyboard_Help names the new key.
    expect(host.textContent).toContain("F8");

    // F8 now moves focus from the Hall_View to the Overlay_Panels; F6 no longer does.
    elements.canvas.focus();
    press(elements.canvas, "F6", "F6");
    expect(document.activeElement).toBe(elements.canvas);
    press(elements.canvas, "F8", "F8");
    expect(host.contains(document.activeElement)).toBe(true);

    act(() => client.store.setViewLayer("Network", false));
    slide(query(host, "#rw-settings-walking-speed"), "3");
    const reset = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Reset all settings to their defaults",
    );
    act(() => reset?.click());
    const { viewLayersOn: _layers, ...rest } = client.settings.get();
    const { viewLayersOn: _defaults, ...defaults } = DEFAULT_SETTINGS;
    expect(rest).toEqual(defaults);
    expect(client.store.layersOn.value.has("Network")).toBe(true);
    expect(query<HTMLInputElement>(host, "#rw-settings-walking-speed").value).toBe("1.5");
  });
});

describe("Color_By_Mode in the shell (hall-polish Req 4.4, 4.5, 4.13)", () => {
  /** Opens the hall with the stored Color_By_Mode, capturing the renderer's frame settings. */
  async function openWithMode(colorByMode: string) {
    let frame: (() => RenderSettings) | undefined;
    const opened = await openHall({
      sessionInfo: sessionInfo({
        settings: {
          ...DEFAULT_SETTINGS,
          colorByMode: colorByMode as (typeof DEFAULT_SETTINGS)["colorByMode"],
        },
      }),
      createRenderer: (context) => {
        frame = context.renderSettings;
        return createNullRenderer(context);
      },
    });
    if (frame === undefined) throw new Error("No renderer was created.");
    return { ...opened, frame };
  }

  it("applies the stored mode in the opened Data_Hall and a new choice in the Settings_Panel", async () => {
    const { client, elements, frame } = await openWithMode("availability-zone");
    expect(client.store.colorBy.value.kind).toBe("availability-zone");
    expect(frame().colorBy?.kind).toBe("availability-zone");
    const menu = query<HTMLSelectElement>(elements.overlayHost, `#${SETTINGS_COLOR_BY_ID}`);
    expect(menu.value).toBe("availability-zone");

    act(() => {
      menu.value = "none";
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(client.settings.get().colorByMode).toBe("none");
    expect(client.store.colorBy.value.kind).toBe("none");
    expect(frame().colorBy?.kind).toBe("none");
  });

  it("applies None where the opened Data_Hall does not offer the stored mode, and keeps it stored", async () => {
    const { client, elements, frame } = await openWithMode("vm-cpu-activity");
    expect(client.store.colorByModes.value.map((mode) => mode.id)).not.toContain("vm-cpu-activity");
    expect(client.store.colorBy.value.kind).toBe("none");
    expect(frame().colorBy?.kind).toBe("none");
    expect(client.settings.get().colorByMode).toBe("vm-cpu-activity");
    expect(query<HTMLSelectElement>(elements.overlayHost, `#${SETTINGS_COLOR_BY_ID}`).value).toBe(
      "none",
    );
  });

  it("offers the Color_By menu in the View layers fold, with no fold of its own (user decision, task 33)", async () => {
    const { client, elements, frame } = await openWithMode("availability-zone");
    const folds = region(elements.overlayHost, "folds");
    // No fold toggle of its own: the toggles are the fold names, and none is "Color by".
    const toggles = [...folds.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
    expect(toggles.map((b) => b.textContent?.trim())).not.toContain("Color by");
    expect(elements.overlayHost.querySelector("#rw-fold-color-by")).toBeNull();

    const viewLayers = query<HTMLButtonElement>(folds, `#${foldToggleId(FOLD_IDS.viewLayers)}`);
    const panel = query(elements.overlayHost, `#${FOLD_IDS.viewLayers}`);
    const menu = query<HTMLSelectElement>(panel, `#${COLOR_BY_FOLD_SELECT_ID}`);
    // In the View_Layer_Control's own panel, below its rows, showing the mode that applies.
    expect(menu.closest("section")?.querySelector("h2")?.textContent).toBe("View layers");
    expect(query(panel, `label[for="${COLOR_BY_FOLD_SELECT_ID}"]`).textContent).toBe("Color by");
    expect(menu.value).toBe("availability-zone");
    expect([...menu.options].map((o) => o.value)).toEqual(
      client.store.colorByModes.value.map((mode) => mode.id),
    );

    act(() => viewLayers.click());
    expect(panel.hidden).toBe(false);
    act(() => {
      menu.value = "none";
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(client.settings.get().colorByMode).toBe("none");
    expect(frame().colorBy?.kind).toBe("none");
    // The Settings_Panel keeps its own Color_By menu, showing the same choice.
    expect(query<HTMLSelectElement>(elements.overlayHost, `#${SETTINGS_COLOR_BY_ID}`).value).toBe(
      "none",
    );
  });
});

// ---- The sound with a mock AudioContext ----------------------------------------------------------

class MockParam implements SoundParam {
  value = 0;
  /** The value of the last set or target call. */
  target: number | undefined;
  setValueAtTime(value: number) {
    this.target = value;
  }
  linearRampToValueAtTime() {}
  exponentialRampToValueAtTime() {}
  setTargetAtTime(target: number) {
    this.target = target;
  }
  cancelScheduledValues() {}
}

class MockNode {
  connect() {}
  disconnect() {}
}

class MockSource extends MockNode {
  type = "sine" as OscillatorType;
  buffer: { getChannelData(channel: number): Float32Array } | null = null;
  loop = false;
  readonly frequency = new MockParam();
  stopped = false;
  readonly kind: "oscillator" | "buffer";
  constructor(kind: "oscillator" | "buffer") {
    super();
    this.kind = kind;
  }
  start() {}
  stop() {
    this.stopped = true;
  }
}

/** Every MockAudioContext made, newest last. */
const audioContexts: MockAudioContext[] = [];

class MockAudioContext implements SoundContext {
  /** Whether the browser allows sound: then `resume` runs the context. */
  static allowed = false;
  state = "suspended";
  currentTime = 0;
  sampleRate = 100;
  readonly destination = new MockNode();
  readonly gains: (MockNode & { gain: MockParam })[] = [];
  readonly sources: MockSource[] = [];
  constructor() {
    audioContexts.push(this);
  }
  createGain() {
    const node = Object.assign(new MockNode(), { gain: new MockParam() });
    this.gains.push(node);
    return node;
  }
  createOscillator() {
    const node = new MockSource("oscillator");
    this.sources.push(node);
    return node;
  }
  createBufferSource() {
    const node = new MockSource("buffer");
    this.sources.push(node);
    return node;
  }
  createBiquadFilter() {
    return Object.assign(new MockNode(), {
      type: "lowpass" as BiquadFilterType,
      frequency: new MockParam(),
    });
  }
  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }
  resume() {
    if (MockAudioContext.allowed) this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  /** The master gain, the first gain made. */
  get master(): MockParam {
    const master = this.gains[0];
    if (master === undefined) throw new Error("no master gain");
    return master.gain;
  }
  playing(kind: "oscillator" | "buffer"): MockSource[] {
    return this.sources.filter((s) => s.kind === kind && !s.stopped);
  }
  count(kind: "oscillator" | "buffer"): number {
    return this.sources.filter((s) => s.kind === kind).length;
  }
}

/** A State_Sync update of the open Data_Hall's Cloud_Connection that adds one Critical notification. */
function criticalUpdate(name: string): string {
  const update: StateSyncUpdate = {
    connectionId: LAB,
    parts: [
      {
        kind: "critical-equipment",
        dataHall: LAB_HALL,
        equipmentKind: "Host_Server" as KindName,
        entityName: name,
        rack: "rack-1" as RackId,
        reason: { inputs: [] },
      },
    ],
  };
  return JSON.stringify(update);
}

describe("Sound in the shell (hall-polish Req 22.1 to 22.8)", () => {
  let hidden = false;
  afterEach(() => {
    audioContexts.length = 0;
    MockAudioContext.allowed = false;
    hidden = false;
    Reflect.deleteProperty(document, "hidden");
  });
  const setHidden = (next: boolean) => {
    hidden = next;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };

  it("is off by default, turns on with v, states the pending sound, and starts at the next click", async () => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    let clock = 2_000;
    const { client, elements, socket } = await openHall({
      AudioContext: MockAudioContext,
      now: () => clock,
    });
    const host = elements.overlayHost;
    const control = query<HTMLButtonElement>(host, `#${SOUND_CONTROL_ID}`);
    const pendingText = () => query(host, `#${SOUND_PENDING_ID}`).textContent ?? "";
    const panelPendingText = () => query(host, `#${SETTINGS_SOUND_PENDING_ID}`).textContent ?? "";

    // A bare button in the top bar, with no panel box around it (user decision, task 33), and the
    // statement's live region kept out of the top bar's flow while nothing is pending.
    const pendingShown = () => query(host, `#${SOUND_PENDING_ID}`).style.position !== "absolute";
    const wrapper = control.parentElement;
    expect(wrapper?.style.display).toBe("contents");
    expect(wrapper?.parentElement?.style.display).toBe("contents");
    expect(wrapper?.parentElement?.parentElement?.getAttribute(OVERLAY_REGION_ATTRIBUTE)).toBe(
      "top",
    );
    expect(pendingShown()).toBe(false);

    // Off by default: no AudioContext, nothing plays (Req 22.1).
    expect(client.settings.get().sound).toBe(false);
    expect(control.getAttribute("aria-pressed")).toBe("false");
    expect(control.getAttribute("aria-keyshortcuts")).toBe("V");
    expect(audioContexts).toHaveLength(0);
    await act(async () => {
      socket.fireMessage(criticalUpdate("host-x"));
      await flush();
    });
    expect(audioContexts).toHaveLength(0);

    // v turns it on and stores it; the browser holds it back, which both controls state (22.8).
    elements.canvas.focus();
    press(elements.canvas, "v");
    expect(client.settings.get().sound).toBe(true);
    expect(control.getAttribute("aria-pressed")).toBe("true");
    expect(query<HTMLInputElement>(host, "#rw-settings-sound").checked).toBe(true);
    const context = audioContexts[0];
    if (context === undefined) throw new Error("No AudioContext was made.");
    await act(async () => {
      await flush();
    });
    expect(context.state).toBe("suspended");
    expect(pendingText()).toBe(SOUND_PENDING_TEXT);
    expect(pendingShown()).toBe(true);
    expect(panelPendingText()).toBe(SOUND_PENDING_TEXT);
    expect(control.getAttribute("aria-describedby")).toBe(SOUND_PENDING_ID);
    expect(context.playing("buffer")).toHaveLength(0);

    // The next click lets the browser start it: the ambience loops at its level (22.4).
    MockAudioContext.allowed = true;
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await flush();
    });
    expect(context.state).toBe("running");
    expect(pendingText()).toBe("");
    expect(pendingShown()).toBe(false);
    expect(panelPendingText()).toBe("");
    const [noise] = context.playing("buffer");
    expect(noise?.loop).toBe(true);
    expect(context.gains.some((g) => g.gain.value === AMBIENT_GAIN)).toBe(true);
    expect(context.master.target).toBe(1);

    // One chime for an update that adds Critical notifications, at most once in 10 s (22.5).
    const chime = async (name: string) => {
      const before = context.count("oscillator");
      await act(async () => {
        socket.fireMessage(criticalUpdate(name));
        await flush();
      });
      return context.count("oscillator") > before;
    };
    expect(await chime("host-1")).toBe(true);
    clock += CHIME_MIN_INTERVAL_MS - 1;
    expect(await chime("host-2")).toBe(false);
    clock += 1;
    expect(await chime("host-3")).toBe(true);
    expect(client.store.notifications.value.length).toBeGreaterThanOrEqual(3);

    // Silent when the page hides, playing again when it shows (22.6, 22.7).
    setHidden(true);
    expect(context.master.target).toBe(0);
    expect(context.playing("buffer")).toHaveLength(0);
    clock += CHIME_MIN_INTERVAL_MS;
    expect(await chime("host-4")).toBe(false);
    setHidden(false);
    expect(context.master.target).toBe(1);
    expect(context.playing("buffer")).toHaveLength(1);

    // The control beside the Position_Readout turns it off; the Settings_Panel's checkbox on.
    act(() => control.click());
    expect(client.settings.get().sound).toBe(false);
    expect(control.getAttribute("aria-pressed")).toBe("false");
    expect(context.master.target).toBe(0);
    expect(context.playing("buffer")).toHaveLength(0);
    act(() => query<HTMLInputElement>(host, "#rw-settings-sound").click());
    expect(client.settings.get().sound).toBe(true);
    expect(context.master.target).toBe(1);
    expect(context.playing("buffer")).toHaveLength(1);
  });
});

describe("Console_Link in the shell (hall-polish Req 19.4, 19.11)", () => {
  it("requests a Component's Console_Link and opens it with noopener and noreferrer", async () => {
    const link: ConsoleLinkResponse = {
      consoleLink: {
        address: "https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Instances:",
        adapterType: "aws",
        region: "eu-west-1",
      },
    };
    const asked: string[] = [];
    const opened: unknown[][] = [];
    const { client, elements } = await openHall(
      {
        openWindow: (...args: unknown[]) => {
          opened.push(args);
          return null;
        },
      },
      (url) => {
        if (url.pathname !== HALL_DATA_ROUTES.consoleLink) return undefined;
        asked.push(url.searchParams.get(CONSOLE_LINK_KEY_PARAMETER) ?? "");
        return { status: 200, body: link };
      },
    );
    await act(async () => {
      client.store.enterInteractive(HOST_A, "rear");
      client.store.selectItem(PORT_A as ItemKey);
      await flush();
    });
    expect(asked).toEqual([PORT_A]);
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await flush();
    });
    const button = query<HTMLButtonElement>(
      elements.panelHost,
      'button[data-control="console-link"]',
    );
    expect(button.textContent).toBe(CONSOLE_LINK_TEXTS.aws);
    act(() => button.click());
    expect(opened).toEqual([[link.consoleLink?.address, "_blank", CONSOLE_LINK_WINDOW_FEATURES]]);
    expect(CONSOLE_LINK_WINDOW_FEATURES).toBe("noopener,noreferrer");
  });
});
