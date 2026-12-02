// The browser layout and accessibility checks of the Overlay_Panels (hall-polish tasks.md, task
// 22.11; Requirement 11, criterion 5; Requirement 23, criteria 4 and 6). It runs in headless
// Chromium through `vitest.browser.config.ts` (`npm run test:browser --workspace=@rackwalk/client`),
// because happy-dom computes no layout and evaluates neither `forced-colors` nor `prefers-contrast`.
//
// The page is the real one: the `<style>` and the body elements of `index.html`, and the client
// composed by `bootstrap` with the null renderer, a fake `fetch`, and a fake State_Sync socket, as
// in `src/app/Shell.test.ts` (the setup of `keyboard-focus.browser.ts` renders the overlays in a
// stand-in column, which has none of the shell's layout). The User is an Administrator, so every
// folded control shows. The Data_Hall holds the Equipment_Kinds of the Compute_Extension, the
// Network_Extension, and the Generic_Extension in 6 Rows of 12 Racks, with Equipment in every
// Health_State and the Network View_Layer on, so the Health_Summary shows its largest table; one
// Critical notification has arrived, so the newest notification shows. The checks measure the
// steady state with nothing folded open or selected: the camera has moved, so the Arrival_Card and
// the keyboard hint line are gone, and the toast of the notification has gone after its 8 seconds.
//
// The media features are set through `commands.emulateMedia` of `vitest.browser.config.ts`, which
// calls Playwright's `page.emulateMedia`; each check first confirms through `matchMedia` that the
// test's frame sees the emulated feature. The viewport is set with `page.viewport` of
// `vitest/browser`, which sizes the test's frame.
//
// The checks, at 1366×768 and at 1920×1080:
// - the controls of Requirement 11, criterion 1 lie entirely inside the viewport and inside every
//   clipping ancestor, so no scrolling is needed to see them, also with the Disconnected_Banner
//   shown; the page itself does not scroll;
// - the boxes of the Overlay_Panels cover at most 25 percent of a 1366×768 viewport and 20 percent
//   of a 1920×1080 viewport (their union, clipped to the viewport and to their scroll areas);
// - `axe-core`, with every rule of its default set including `color-contrast`, reports no violation
//   in the Overlay_Panels with `forced-colors: active`, with `prefers-contrast: more`, and with
//   neither, in the steady state and with every folded control open;
// - under `prefers-contrast: more`, every control that Tab focuses in the Overlay_Panels shows a
//   focus ring at least 3 CSS pixels wide.
import {
  COMPUTE_KINDS,
  type ComponentKey,
  type CriticalEquipmentPart,
  type DataHallListResponse,
  type EntityKey,
  type ExtensionDeclarationPublic,
  type FieldValues,
  HALL_DATA_ROUTES,
  type HealthRuleId,
  type HealthState,
  type KindName,
  type LayoutAndState,
  type LinkKey,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  type RackId,
  type WireComponent,
} from "@rackwalk/contract";
import axe from "axe-core";
import { act } from "preact/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import INDEX_HTML from "../../index.html?raw";
import {
  type BootstrapDeps,
  type BootstrapElements,
  bootstrap,
  createNullRenderer,
  type RackwalkClient,
} from "../../src/app/bootstrap.js";
import { TOASTS_ID } from "../../src/overlays/NotificationCenter.js";
import { POSITION_READOUT_ID } from "../../src/overlays/PositionReadout.js";
import { OVERLAY_REGION_ATTRIBUTE } from "../../src/overlays/styles.js";
import type { SettingsStorage } from "../../src/settings/settings.js";
import {
  type FakeWebSocket,
  fakeFetch,
  fakeWebSocketCtor,
  flush,
} from "../support/fake-transport.js";
import {
  type FixedRack,
  type FixedRow,
  fixedHallResponse,
  fixedLink,
} from "../support/fixed-hall.js";
import { LAB, LAB_HALL } from "../support/overlay-dom.js";
import { accessDeps, sessionInfo, sessionRouteResponse } from "../support/session-info.js";
import { receiveUpdate } from "../support/store-feed.js";

/** The media features that `commands.emulateMedia` sets; null resets a feature. */
interface EmulatedMedia {
  forcedColors: "active" | "none" | null;
  contrast: "more" | "no-preference" | null;
}

declare module "vitest/browser" {
  interface BrowserCommands {
    emulateMedia(media: EmulatedMedia): Promise<void>;
  }
}

// ---- The Data_Hall ------------------------------------------------------------------------------

const k = (name: string) => name as KindName;

const KINDS = {
  switchEntity: k("Switch"),
  switchEquipment: k("Switch_Equipment"),
  networkRack: k("Network_Rack"),
  network: k("Network"),
  port: k("Port"),
  cable: k("Cable"),
  generic: k("Generic_Resource"),
  genericEquipment: k("Generic_Equipment"),
  genericRack: k("Generic_Rack"),
} as const;

const COMPUTE_DECL: ExtensionDeclarationPublic = {
  name: "Compute",
  entityKinds: [
    { name: COMPUTE_KINDS.host, fields: [], features: [] },
    { name: COMPUTE_KINDS.vm, fields: [], features: [] },
  ],
  equipmentKinds: [
    { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
    { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
  ],
  rackKinds: [
    { name: COMPUTE_KINDS.hostRack, overviewAppearanceId: "compute-host-rack" },
    { name: COMPUTE_KINDS.vmRack, overviewAppearanceId: "compute-vm-rack" },
  ],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [{ name: COMPUTE_KINDS.hostingAssociation, features: [] }],
  operations: [],
};

const NETWORK_DECL: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [
    { name: KINDS.switchEntity, fields: [], features: [] },
    { name: KINDS.network, fields: [], features: [] },
  ],
  equipmentKinds: [{ name: KINDS.switchEquipment, height: 1, appearanceId: "network-switch" }],
  rackKinds: [{ name: KINDS.networkRack, overviewAppearanceId: "network-rack" }],
  componentKinds: [
    {
      name: KINDS.port,
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "network-port",
      fields: [],
      features: [],
    },
  ],
  linkKinds: [
    {
      name: KINDS.cable,
      route: "overhead-trays",
      appearanceId: "network-cable",
      fields: [],
      features: [],
    },
  ],
  associationKinds: [
    { name: k("Network_Membership"), membershipGroupEntityKind: KINDS.network, features: [] },
  ],
  viewLayer: "Network",
  operations: [],
};

const GENERIC_DECL: ExtensionDeclarationPublic = {
  name: "Generic",
  entityKinds: [{ name: KINDS.generic, fields: [], features: [] }],
  equipmentKinds: [{ name: KINDS.genericEquipment, height: 1, appearanceId: "generic-unit" }],
  rackKinds: [{ name: KINDS.genericRack, overviewAppearanceId: "generic-rack" }],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  operations: [],
};

const ROWS = 6;
const HEALTH_CYCLE: readonly HealthState[] = ["Healthy", "Healthy", "Degraded", "Unknown"];

const key = (name: string) => `c1:${name}` as EntityKey;

/** One Rack of `count` Equipment items of one Equipment_Kind, from the middle Rack_Slots. */
function rack(
  id: string,
  position: number,
  slotCount: number,
  count: number,
  kinds: { rackKind: KindName; equipmentKind: KindName; entityKind: KindName },
  fields?: FieldValues,
): FixedRack {
  const first = Math.floor((slotCount - count) / 2) + 1;
  const placements = Array.from(
    { length: count },
    (_, i) => [key(`${id}-${i}`), first + i, 1] as const,
  );
  return {
    id,
    position,
    slotCount,
    placements,
    ...kinds,
    ...(fields === undefined
      ? {}
      : { fields: Object.fromEntries(placements.map(([entity]) => [entity, fields])) }),
  };
}

function hallRows(): FixedRow[] {
  const host = {
    rackKind: COMPUTE_KINDS.hostRack,
    equipmentKind: COMPUTE_KINDS.hostServer,
    entityKind: COMPUTE_KINDS.host,
  };
  const vm = {
    rackKind: COMPUTE_KINDS.vmRack,
    equipmentKind: COMPUTE_KINDS.vmServer,
    entityKind: COMPUTE_KINDS.vm,
  };
  const network = {
    rackKind: KINDS.networkRack,
    equipmentKind: KINDS.switchEquipment,
    entityKind: KINDS.switchEntity,
  };
  const generic = {
    rackKind: KINDS.genericRack,
    equipmentKind: KINDS.genericEquipment,
    entityKind: KINDS.generic,
  };
  return Array.from({ length: ROWS }, (_, r) => {
    const racks: FixedRack[] = [];
    const add = (make: (id: string, position: number) => FixedRack): void => {
      const position = racks.length + 1;
      racks.push(make(`rack-${r + 1}-${position}`, position));
    };
    for (let i = 0; i < 3; i++) add((id, p) => rack(id, p, 20, 2, host));
    for (let i = 0; i < 6; i++) add((id, p) => rack(id, p, 40, 4, vm, { powerState: "Running" }));
    add((id, p) => rack(id, p, 40, 2, network));
    for (let i = 0; i < 2; i++) add((id, p) => rack(id, p, 40, 3, generic));
    return { id: `row-${r + 1}`, racks };
  });
}

/** The first Host of the hall, which turns Critical through the notification. */
const CRITICAL_HOST = key("rack-1-1-0");
const CRITICAL_RACK = "rack-1-1" as RackId;

function hallResponse(): LayoutAndState {
  const rows = hallRows();
  // A rear Port on each Switch and on the first Host of each Row, joined by a Cable.
  const components: WireComponent[] = [];
  const links = [];
  for (const row of rows) {
    const switchRack = row.racks.find((r) => r.rackKind === KINDS.networkRack);
    const hostRack = row.racks[0];
    const sw = switchRack?.placements[0]?.[0];
    const hostEntity = hostRack?.placements[0]?.[0];
    if (sw === undefined || hostEntity === undefined) continue;
    const swPort = `${sw}-p1` as ComponentKey;
    const hostPort = `${hostEntity}-p1` as ComponentKey;
    for (const [port, entity] of [
      [swPort, sw],
      [hostPort, hostEntity],
    ] as const) {
      components.push({
        key: port,
        providerId: port,
        kind: KINDS.port,
        name: `${entity.slice(3)} port 1`,
        entityKey: entity,
        panelFace: "rear",
        healthSignals: [],
        fields: {},
        groupEntities: [],
      });
    }
    links.push(fixedLink(`${sw}-cable` as LinkKey, swPort, hostPort));
  }
  const response = fixedHallResponse(rows, { components, links });
  let i = 0;
  for (const row of rows) {
    for (const r of row.racks) {
      for (const [entity] of r.placements) {
        const state = HEALTH_CYCLE[i % HEALTH_CYCLE.length] ?? "Healthy";
        i++;
        response.health.equipment[entity] =
          state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
      }
    }
  }
  response.health.dataHall = { state: "Critical", reason: { inputs: [] } };
  response.health.equipment[CRITICAL_HOST] = { state: "Critical", reason: { inputs: [] } };
  return response;
}

function listResponse(): DataHallListResponse {
  return {
    dataHalls: [
      {
        id: LAB_HALL,
        regionName: "region-1",
        connectionId: LAB,
        connectionName: "Lab",
        health: "Critical",
      },
    ],
    extensions: [COMPUTE_DECL, NETWORK_DECL, GENERIC_DECL],
  };
}

const CRITICAL: CriticalEquipmentPart = {
  kind: "critical-equipment",
  dataHall: LAB_HALL,
  equipmentKind: COMPUTE_KINDS.hostServer,
  entityName: CRITICAL_HOST,
  rack: CRITICAL_RACK,
  reason: {
    rule: "host-status-check" as HealthRuleId,
    inputs: [{ itemKey: CRITICAL_HOST, signal: "statusCheck", value: "failed" }],
  },
};

// ---- The page -----------------------------------------------------------------------------------

function memoryStorage(): SettingsStorage {
  const items = new Map<string, string>();
  return {
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => {
      items.set(name, value);
    },
    removeItem: (name) => {
      items.delete(name);
    },
  };
}

/** The `<style>` and the body elements of `index.html`, added to this page. */
function indexPage(): { elements: BootstrapElements; remove: () => void } {
  const source = new DOMParser().parseFromString(INDEX_HTML, "text/html");
  const style = document.createElement("style");
  style.textContent = [...source.head.querySelectorAll("style")]
    .map((s) => s.textContent)
    .join("\n");
  document.head.append(style);
  const nodes = [...source.body.children]
    .filter((node) => node.tagName !== "SCRIPT" && node.tagName !== "NOSCRIPT")
    .map((node) => document.importNode(node, true));
  document.body.append(...nodes);
  const byId = <E extends HTMLElement>(id: string, type: new () => E): E => {
    const found = document.getElementById(id);
    if (!(found instanceof type)) throw new Error(`index.html has no #${id}.`);
    return found;
  };
  return {
    elements: {
      hallRegion: byId("hall-view", HTMLElement),
      canvas: byId("hall-canvas", HTMLCanvasElement),
      panelHost: byId("hall-panel", HTMLElement),
      overlayHost: byId("overlay-root", HTMLElement),
    },
    remove: () => {
      for (const node of nodes) node.remove();
      style.remove();
    },
  };
}

const ack = (dataHalls: string[]) => JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls });

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Lets Preact render what changed and the browser lay it out. */
async function settle(): Promise<void> {
  await act(async () => {
    await flush();
  });
  await nextFrame();
  await nextFrame();
}

let client: RackwalkClient;
let elements: BootstrapElements;
let socket: FakeWebSocket;
let removePage: (() => void) | undefined;

/** Starts the client with `LAB_HALL` open in the steady state of the file header. */
async function startClient(): Promise<void> {
  const page = indexPage();
  removePage = page.remove;
  elements = page.elements;
  const info = sessionInfo({ role: "Administrator" });
  const sockets = fakeWebSocketCtor();
  const transport = fakeFetch((url) => {
    const answer = sessionRouteResponse(url, info);
    if (answer !== undefined) return answer;
    if (url.pathname === HALL_DATA_ROUTES.dataHallList)
      return { status: 200, body: listResponse() };
    if (url.pathname === layoutAndStatePath(LAB_HALL)) return { status: 200, body: hallResponse() };
    return { status: 404 };
  });
  const deps: BootstrapDeps = {
    document,
    elements,
    baseUrl: window.location.origin,
    fetch: transport.fetch,
    WebSocket: sockets.Ctor,
    storage: memoryStorage(),
    offerStorage: null,
    createRenderer: createNullRenderer,
    logger: { warn: () => {} },
    // The session's and the store's timers never fire, so no banner or reconnection appears.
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
    history: { replaceState: () => {} },
    clipboard: { writeText: () => Promise.resolve() },
    // As in `main.ts`, so the shell's viewport follows the canvas when the test resizes the page.
    observeResize: (target, onResize) => {
      const observer = new ResizeObserver(() => onResize());
      observer.observe(target);
      return () => observer.disconnect();
    },
    ...accessDeps(info),
  };
  let result: ReturnType<typeof bootstrap> | undefined;
  act(() => {
    result = bootstrap(deps);
  });
  if (result?.kind !== "started") throw new Error("The client did not start.");
  client = result.client;
  const opened = sockets.sockets[0];
  if (opened === undefined) throw new Error("No State_Sync socket was opened.");
  socket = opened;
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
  if (client.store.displayed.peek()?.dataHallId !== LAB_HALL) throw new Error("No hall loaded.");
  act(() => {
    // End the Arrival_Transition at the Hall_Entrance, then move the camera: the Arrival_Card and
    // the keyboard hint line go for the Session (hall-polish Req 10.9, 10.16).
    client.navigation.beginLook();
    client.navigation.endLook();
    client.navigation.turnBy(0.2);
    client.store.setViewLayer("Network", true);
    receiveUpdate(client.store, { connectionId: LAB, parts: [CRITICAL] });
  });
  await settle();
  // The toast of the notification goes after 8 seconds (Req 11.11); the steady state has none.
  const toasts = () => document.querySelectorAll(`#${TOASTS_ID} > :not(style)`).length;
  if (toasts() === 0) throw new Error("The Critical notification showed no toast.");
  const giveUpAt = performance.now() + 12_000;
  while (toasts() > 0) {
    if (performance.now() > giveUpAt) throw new Error("The toast did not go within 12 seconds.");
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
  }
  await document.fonts.ready;
  await settle();
}

// ---- Measuring ----------------------------------------------------------------------------------

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const TOLERANCE_PX = 0.5;

function boxOf(rect: DOMRect): Box {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

function intersect(a: Box, b: Box): Box {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function area(box: Box): number {
  return Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);
}

function viewportBox(): Box {
  return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
}

/** The part of the element that shows without scrolling: clipped by its scroll areas and the viewport. */
function visibleBox(element: Element): Box {
  let box = intersect(boxOf(element.getBoundingClientRect()), viewportBox());
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === "contents") continue;
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      box = intersect(box, boxOf(parent.getBoundingClientRect()));
    }
  }
  return box;
}

/** Why the element does not show whole without scrolling, or undefined when it does. */
function notInView(element: Element): string | undefined {
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return "has no size";
  const shown = visibleBox(element);
  const whole =
    shown.left <= rect.left + TOLERANCE_PX &&
    shown.top <= rect.top + TOLERANCE_PX &&
    shown.right >= rect.right - TOLERANCE_PX &&
    shown.bottom >= rect.bottom - TOLERANCE_PX;
  if (whole) return undefined;
  const r = (n: number) => Math.round(n);
  return `lies at ${r(rect.left)},${r(rect.top)} to ${r(rect.right)},${r(rect.bottom)}, of which only ${r(shown.left)},${r(shown.top)} to ${r(shown.right)},${r(shown.bottom)} shows`;
}

/**
 * The painted boxes of the Overlay_Panels: the outermost elements in the regions of
 * `#overlay-root` that are no region and no `display: contents` wrapper, clipped to what shows.
 */
function panelBoxes(): { element: Element; box: Box }[] {
  const boxes: { element: Element; box: Box }[] = [];
  const visit = (parent: Element): void => {
    for (const child of parent.children) {
      if (
        child.hasAttribute(OVERLAY_REGION_ATTRIBUTE) ||
        getComputedStyle(child).display === "contents"
      ) {
        visit(child);
        continue;
      }
      const box = visibleBox(child);
      if (area(box) > 0) boxes.push({ element: child, box });
    }
  };
  visit(elements.overlayHost);
  return boxes;
}

/** The area of the union of the boxes, by coordinate compression. */
function unionArea(boxes: readonly Box[]): number {
  const xs = [...new Set(boxes.flatMap((b) => [b.left, b.right]))].sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i] ?? 0;
    const x1 = xs[i + 1] ?? 0;
    const spans = boxes
      .filter((b) => b.left <= x0 && b.right >= x1)
      .map((b) => [b.top, b.bottom] as const)
      .sort((a, b) => a[0] - b[0]);
    let covered = 0;
    let run: [number, number] | null = null;
    for (const [top, bottom] of spans) {
      if (run === null || top > run[1]) {
        if (run !== null) covered += run[1] - run[0];
        run = [top, bottom];
      } else {
        run[1] = Math.max(run[1], bottom);
      }
    }
    if (run !== null) covered += run[1] - run[0];
    total += covered * (x1 - x0);
  }
  return total;
}

function describeElement(element: Element): string {
  const region = element
    .closest(`[${OVERLAY_REGION_ATTRIBUTE}]`)
    ?.getAttribute(OVERLAY_REGION_ATTRIBUTE);
  const name =
    element.getAttribute("aria-label") ??
    element.querySelector("h2")?.textContent ??
    element.textContent?.trim().slice(0, 40) ??
    "";
  return `${region ?? "overlays"}: <${element.tagName.toLowerCase()}> "${name}"`;
}

function region(name: string): HTMLElement {
  const found = elements.overlayHost.querySelector<HTMLElement>(
    `[${OVERLAY_REGION_ATTRIBUTE}="${name}"]`,
  );
  if (found === null) throw new Error(`There is no overlay region ${name}.`);
  return found;
}

function sectionOf(headingId: string): HTMLElement {
  const section = document.getElementById(headingId)?.closest("section");
  if (!(section instanceof HTMLElement)) throw new Error(`No panel is headed #${headingId}.`);
  return section;
}

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  );
  if (button === undefined) throw new Error(`There is no button "${name}".`);
  return button;
}

/** The controls of Requirement 11, criterion 1, by name; the banners where they show. */
function criterionOneControls(): [string, Element][] {
  const position = document.getElementById(POSITION_READOUT_ID);
  if (position === null) throw new Error("There is no Position_Readout.");
  const search = region("top").querySelector('input[type="search"]');
  if (search === null) throw new Error("There is no search field.");
  const summary = sectionOf("rw-health-summary-heading");
  const counts = [...summary.querySelectorAll("button[aria-pressed]")];
  if (counts.length === 0) throw new Error("The Health_Summary shows no counts.");
  const pinned = region("pinned");
  const map = sectionOf("rw-overview-map-heading");
  const notifications = sectionOf("rw-notification-center-heading");
  const newest = notifications.querySelector("li");
  if (newest === null) throw new Error("The Notification_Center shows no notification.");
  const banners = [...region("top").querySelectorAll('[role="alert"] > *, [role="status"] > *')];
  return [
    ["Position_Readout", position],
    ...banners.map((banner, i): [string, Element] => [`banner ${i + 1}`, banner]),
    ["search field", search],
    ["Health_Summary", summary],
    ...counts.map((count): [string, Element] => [
      `count "${count.getAttribute("aria-label") ?? ""}"`,
      count,
    ]),
    ["Next_Issue_Control", buttonNamed(pinned, "Next issue")],
    ["Clear_Selection_Control", buttonNamed(pinned, "Clear selection")],
    ["Overview_Map", map],
    ["newest notification", newest],
  ];
}

function controlsNotInView(): string[] {
  return criterionOneControls().flatMap(([name, element]) => {
    const problem = notInView(element);
    return problem === undefined ? [] : [`${name} ${problem}`];
  });
}

// ---- axe-core and the focus ring ----------------------------------------------------------------

const STATES: readonly { name: string; media: EmulatedMedia; query: string | null }[] = [
  { name: "neither", media: { forcedColors: "none", contrast: "no-preference" }, query: null },
  {
    name: "forced-colors: active",
    media: { forcedColors: "active", contrast: "no-preference" },
    query: "(forced-colors: active)",
  },
  {
    name: "prefers-contrast: more",
    media: { forcedColors: "none", contrast: "more" },
    query: "(prefers-contrast: more)",
  },
];

const PLAIN: EmulatedMedia = { forcedColors: null, contrast: null };

async function emulate(state: (typeof STATES)[number]): Promise<void> {
  await commands.emulateMedia(state.media);
  await settle();
  // The emulation reached the test's frame.
  expect(window.matchMedia("(forced-colors: active)").matches).toBe(
    state.media.forcedColors === "active",
  );
  expect(window.matchMedia("(prefers-contrast: more)").matches).toBe(
    state.media.contrast === "more",
  );
}

async function axeViolations(): Promise<string[]> {
  const results = await axe.run(elements.overlayHost, { resultTypes: ["violations"] });
  return results.violations.map(
    (v) =>
      `${v.id} (${v.impact ?? "no impact"}): ${v.nodes
        .map((n) => `${n.target.join(" ")} ${n.failureSummary ?? ""}`.trim())
        .join(" | ")}`,
  );
}

/** Clicks every shown control of the folds that matches, repeating while a click shows another. */
async function clickEvery(selector: string): Promise<void> {
  const folds = region("folds");
  const clicked = new Set<Element>();
  for (let round = 0; round < 5; round++) {
    const controls = [...folds.querySelectorAll<HTMLElement>(selector)].filter(
      (control) => control.getClientRects().length > 0 && !clicked.has(control),
    );
    if (controls.length === 0) return;
    for (const control of controls) {
      act(() => control.click());
      clicked.add(control);
    }
    await settle();
  }
}

/** Opens every folded control, also the administration Overlay_Panel. */
async function openEveryFold(): Promise<void> {
  await clickEvery('button[aria-expanded="false"], details:not([open]) > summary');
}

/** Folds every control again and returns the side panel and the folds to their top. */
async function foldEverything(): Promise<void> {
  await clickEvery('button[aria-expanded="true"], details[open] > summary');
  act(() => client.store.setHallSelectorOpen(false));
  await settle();
  resetScroll();
}

/** Scrolls every scroll area of the Overlay_Panels back to its start. */
function resetScroll(): void {
  for (const element of [elements.overlayHost, ...elements.overlayHost.querySelectorAll("*")]) {
    element.scrollTop = 0;
    element.scrollLeft = 0;
  }
}

const TABBABLE = "button, input, select, textarea, summary, a[href], [tabindex]";

function isTabbable(element: Element): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.tabIndex >= 0 &&
    !element.matches(":disabled") &&
    element.getClientRects().length > 0
  );
}

/** The controls that Tab focuses in the Overlay_Panels whose focus ring is under 3 px. */
async function thinFocusRings(): Promise<string[]> {
  const overlays = elements.overlayHost;
  const first = [...overlays.querySelectorAll(TABBABLE)].find(isTabbable);
  if (first === undefined) throw new Error("The Overlay_Panels hold no control.");
  // Reach the first control by keyboard, so it matches :focus-visible.
  first.focus();
  await userEvent.tab();
  await userEvent.tab({ shift: true });
  const problems: string[] = [];
  const seen = new Set<Element>();
  for (let press = 0; press < 200; press++) {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !overlays.contains(active) || seen.has(active)) break;
    seen.add(active);
    const style = getComputedStyle(active);
    const width = Number.parseFloat(style.outlineWidth);
    if (!active.matches(":focus-visible")) {
      problems.push(`${describeElement(active)} does not match :focus-visible`);
    } else if (style.outlineStyle === "none" || !(width >= 3)) {
      problems.push(
        `${describeElement(active)} has the outline "${style.outlineStyle} ${style.outlineWidth}"`,
      );
    }
    await userEvent.tab();
  }
  expect(seen.size).toBeGreaterThan(10);
  return problems;
}

// ---- The checks ---------------------------------------------------------------------------------

beforeAll(startClient, 30_000);

afterAll(async () => {
  await commands.emulateMedia(PLAIN);
  act(() => client?.dispose());
  removePage?.();
});

const VIEWPORTS = [
  { width: 1366, height: 768, limit: 0.25 },
  { width: 1920, height: 1080, limit: 0.2 },
] as const;

describe.each(VIEWPORTS)("at $width×$height", ({ width, height, limit }) => {
  beforeAll(async () => {
    await page.viewport(width, height);
    await commands.emulateMedia(PLAIN);
    await settle();
    resetScroll();
    expect([window.innerWidth, window.innerHeight]).toEqual([width, height]);
  });

  it("shows the controls of Req 11.1 inside the viewport without scrolling (Req 11.5)", async () => {
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(height);
    expect(controlsNotInView()).toEqual([]);

    // The banners of hall-view Requirements 6 and 7 are kept in view with the rest.
    act(() => client.store.setConnected(false));
    try {
      await settle();
      expect(criterionOneControls().some(([name]) => name.startsWith("banner"))).toBe(true);
      expect(controlsNotInView()).toEqual([]);
    } finally {
      // The later checks measure the steady state, without the banner.
      act(() => client.store.setConnected(true));
      await settle();
    }
  });

  it(`covers at most ${limit * 100} percent of the viewport with Overlay_Panels (Req 11.5)`, () => {
    const boxes = panelBoxes();
    const covered = unionArea(boxes.map((b) => b.box)) / (width * height);
    const detail = boxes.map(
      ({ element, box }) =>
        `${describeElement(element)}: ${Math.round(box.right - box.left)}×${Math.round(box.bottom - box.top)} at ${Math.round(box.left)},${Math.round(box.top)}`,
    );
    console.info(`Overlay_Panels cover ${(covered * 100).toFixed(1)}% of ${width}×${height}.`);
    expect(
      covered,
      `${(covered * 100).toFixed(1)}% covered by\n${detail.join("\n")}`,
    ).toBeLessThanOrEqual(limit);
  });

  it("keeps the panel in Interactive_Mode clear of the Overlay_Panels", async () => {
    // The Overlay_Panels lie over the canvas (hall-polish Req 11.1), so the panel docks beside
    // them (`panels/placement.ts`). The selection shows the Association_Panel in the side panel.
    act(() => {
      client.store.selectItem(CRITICAL_HOST);
      client.store.enterInteractive(CRITICAL_HOST, "front");
    });
    try {
      await settle();
      const panel = document.querySelector(".rw-interactive > div");
      if (panel === null) throw new Error("No panel is in Interactive_Mode.");
      const box = visibleBox(panel);
      expect(area(box)).toBeGreaterThan(0);
      const covered = panelBoxes()
        .filter((overlay) => area(intersect(overlay.box, box)) > 0)
        .map(({ element }) => describeElement(element));
      expect(covered).toEqual([]);
    } finally {
      act(() => {
        client.store.exitInteractive();
        client.store.clearSelection();
      });
      await settle();
      resetScroll();
    }
  });

  for (const state of STATES) {
    it(`reports no axe-core violation with ${state.name} (Req 23.6)`, async () => {
      await emulate(state);
      try {
        expect(await axeViolations(), "with nothing folded open").toEqual([]);
        await openEveryFold();
        try {
          expect(await axeViolations(), "with every folded control open").toEqual([]);
        } finally {
          await foldEverything();
        }
      } finally {
        await commands.emulateMedia(PLAIN);
        await settle();
      }
    });
  }

  it("draws a focus ring at least 3 CSS px wide under prefers-contrast: more (Req 23.4)", async () => {
    const contrast = STATES.find((s) => s.media.contrast === "more");
    if (contrast === undefined) throw new Error("No prefers-contrast state.");
    await emulate(contrast);
    try {
      expect(await thinFocusRings()).toEqual([]);
    } finally {
      await commands.emulateMedia(PLAIN);
      await settle();
      resetScroll();
    }
  });
});
