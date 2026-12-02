// The browser-mode accessibility suite (hall-view tasks.md, task 14.10; design.md, design choice
// 10 and "Testing Strategy"; Requirement 9, criteria 7, 8, and 10). It runs in headless Chromium
// through `vitest.browser.config.ts` (`npm run test:browser --workspace=@rackwalk/client`), so Tab
// and the Focus_Switch_Key are real key presses in a real tab ring, and focus styles come from real
// CSS layout.
//
// The page holds every Overlay_Panel and the Interactive_Mode panel, rendered from one store with
// an open Data_Hall, between two page buttons ("before" and "after" the client). The shell around
// them is a test stand-in for the one that later tasks build in `main.ts`: it owns the canvas, walks
// the Equipment items on Tab with `tabInHall` and lets the browser's default Tab move on at `leave`,
// and handles the Focus_Switch_Key with `FocusModel` on a document `keydown` listener in the bubble
// phase, so an overlay that swallowed the key would fail the Focus_Switch_Key checks.
//
// The checks:
// - Tab from "before" reaches "after", visiting every tabbable control of the page on the way, and
//   Shift+Tab from "after" reaches "before" the same way: no Overlay_Panel, no Interactive_Mode
//   panel, and not the canvas traps focus (Req 9.10).
// - Every control that Tab focuses shows a focus ring of at least 2 px, lies in the viewport, and is
//   not covered by another element.
// - The Focus_Switch_Key moves focus from each control of each Overlay_Panel to the Hall_View
//   (Req 9.7), from the canvas and from each entry of the Interactive_Mode panel to the
//   Overlay_Panels (Req 9.7), and back to the Hall_View target that had focus (Req 9.8).
import { signal } from "@preact/signals";
import type {
  ComponentKey,
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  DataHallListResponse,
  EntityKey,
  ExtensionDeclarationPublic,
  FeatureId,
  KindName,
  LayoutAndState,
  LinkKey,
  RackId,
  RowId,
  WireComponent,
  WireEntity,
} from "@rackwalk/contract";
import { type ComponentChild, h, render } from "preact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import {
  FocusModel,
  type InteractivePanel as FocusPanel,
  type HallFocusTarget,
  isHallTargetShown,
  nextEquipmentFocus,
  type PanelEntryFocus,
  tabInHall,
} from "../../src/a11y/focus-order.js";
import { AppStore } from "../../src/app/store.js";
import { COMPUTE_CLIENT_PART } from "../../src/extensions/compute/appearances.js";
import { placeHall } from "../../src/geometry/place-hall.js";
import { isFocusSwitchKey, matchKey } from "../../src/input/key-map.js";
import { AssociationPanel } from "../../src/overlays/AssociationPanel.js";
import { Banners } from "../../src/overlays/Banners.js";
import { EntityDetailsPanel } from "../../src/overlays/EntityDetailsPanel.js";
import { HallSelector } from "../../src/overlays/HallSelector.js";
import { HealthSummary } from "../../src/overlays/HealthSummary.js";
import { KeyboardHelp } from "../../src/overlays/KeyboardHelp.js";
import { NotificationCenter } from "../../src/overlays/NotificationCenter.js";
import { OverviewMap } from "../../src/overlays/OverviewMap.js";
import {
  ReducedDetailIndicator,
  ReducedDetailOfferPanel,
} from "../../src/overlays/ReducedDetail.js";
import { RemovedDataHallMessage } from "../../src/overlays/RemovedDataHallMessage.js";
import { SearchPanel } from "../../src/overlays/SearchPanel.js";
import { SelectionControls } from "../../src/overlays/SelectionControls.js";
import { OVERLAY_STYLESHEET } from "../../src/overlays/styles.js";
import { ViewLayerControl } from "../../src/overlays/ViewLayerControl.js";
import { InteractivePanel } from "../../src/panels/InteractivePanel.js";
import { focusEntryId } from "../../src/panels/panel-model.js";
import type { Pixel, ViewportSize } from "../../src/panels/placement.js";
import { buildAppearanceRegistry } from "../../src/render-model/appearances.js";
import { DEFAULT_SETTINGS, LocalStorageSettings } from "../../src/settings/settings.js";
import { receiveHall, receiveList, receiveUpdate } from "../support/store-feed.js";

// ---- The Data_Hall ------------------------------------------------------------------------------

const kind = (name: string) => name as KindName;
const feature = "network-interfaces" as FeatureId;
const HALL = "c1:region-1" as DataHallId;
const CONNECTION = "c1" as ConnectionId;
const SWITCH_A = "c1:switch-a" as EntityKey;
const SWITCH_B = "c1:switch-b" as EntityKey;
const NET = "c1:net-1" as EntityKey;
const P1 = "c1:p1" as ComponentKey;
const P2 = "c1:p2" as ComponentKey;
const CABLE = "c1:cable-1" as LinkKey;

/** An Extension with Equipment, rear Components, a Link_Kind, a membership, and a View_Layer. */
const NETWORK = {
  name: "Network",
  entityKinds: [
    { name: kind("Switch"), fields: [], features: [feature] },
    { name: kind("Network"), fields: [], features: [feature] },
  ],
  equipmentKinds: [{ name: kind("Switch_Equipment"), height: 1, appearanceId: "switch" }],
  rackKinds: [{ name: kind("Network_Rack"), overviewAppearanceId: "net-rack" }],
  componentKinds: [
    {
      name: kind("Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [],
      features: [feature],
    },
  ],
  linkKinds: [
    {
      name: kind("Cable"),
      route: "overhead-trays",
      appearanceId: "cable",
      fields: [],
      features: [feature],
    },
  ],
  associationKinds: [
    { name: kind("Net_Membership"), membershipGroupEntityKind: kind("Network"), features: [] },
  ],
  viewLayer: "Network",
  operations: [],
} as unknown as ExtensionDeclarationPublic;

function entity(key: EntityKey, entityKind: string): WireEntity {
  return {
    key,
    providerId: key.slice(3) as WireEntity["providerId"],
    kind: kind(entityKind),
    name: key.slice(3),
    region: "region-1",
    healthSignals: [],
    fields: {},
  };
}

function port(key: ComponentKey, groupEntities: EntityKey[]): WireComponent {
  return {
    key,
    providerId: key.slice(3) as WireComponent["providerId"],
    kind: kind("Port"),
    name: key.slice(3),
    entityKey: SWITCH_A,
    panelFace: "rear",
    healthSignals: [],
    fields: {},
    groupEntities,
  };
}

function hallResponse(): LayoutAndState {
  return {
    dataHall: {
      id: HALL,
      connectionId: CONNECTION,
      regionName: "region-1",
      rows: [
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: null,
          racks: [
            {
              id: "rack-n1" as RackId,
              position: 1,
              rackKind: kind("Network_Rack"),
              slotCount: 40,
              placements: [SWITCH_A, SWITCH_B].map((entityKey, i) => ({
                entityKey,
                equipmentKind: kind("Switch_Equipment"),
                firstSlot: i + 1,
                slotSpan: 1,
              })),
            },
          ],
        },
      ],
    },
    entities: [entity(SWITCH_A, "Switch"), entity(SWITCH_B, "Switch"), entity(NET, "Network")],
    components: [port(P1, [NET]), port(P2, [])],
    links: [
      {
        key: CABLE,
        providerId: "cable-1" as WireEntity["providerId"],
        kind: kind("Cable"),
        endpoints: [P1, P2],
        healthSignals: [],
        fields: {},
      },
    ],
    associations: [],
    health: {
      dataHall: { state: "Critical" },
      rows: {},
      racks: {},
      equipment: { [SWITCH_A]: { state: "Critical", reason: { inputs: [] } } },
      items: {},
    },
    capabilitySet: [],
    connectionStatus: {
      lastSuccessfulRefresh: Date.now(),
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
    operations: [],
  } as unknown as LayoutAndState;
}

function listResponse(): DataHallListResponse {
  return {
    dataHalls: [
      {
        id: HALL,
        regionName: "region-1",
        connectionId: CONNECTION,
        connectionName: "Lab",
        health: "Critical",
      },
    ],
    extensions: [NETWORK],
  };
}

const CRITICAL: CriticalEquipmentPart = {
  kind: "critical-equipment",
  dataHall: HALL,
  equipmentKind: kind("Switch_Equipment"),
  entityName: "switch-a",
  rack: "rack-n1" as RackId,
  reason: { inputs: [] },
};

function createStore(): AppStore {
  return new AppStore({
    settings: new LocalStorageSettings(null),
    serverNow: () => Date.now(),
    timers: {
      setInterval: (callback, ms) => window.setInterval(callback, ms),
      clearInterval: (handle) => window.clearInterval(handle as number),
    },
  });
}

/** A store with the Data_Hall open, P1 selected, and the switch's Rear_Panel in Interactive_Mode. */
function hallStore(): AppStore {
  const store = createStore();
  receiveList(store, listResponse());
  store.openDataHall(HALL);
  receiveHall(store, hallResponse());
  store.setConnected(true);
  store.setViewLayer("Network", true);
  store.setHallSelectorOpen(true);
  store.selectItem(P1);
  store.enterInteractive(SWITCH_A, "rear");
  receiveUpdate(store, { connectionId: CONNECTION, parts: [CRITICAL] });
  store.markReducedDetailOffered();
  return store;
}

/** A store whose current Data_Hall was removed, for the removed-Data_Hall message. */
function removedStore(): AppStore {
  const store = createStore();
  receiveList(store, listResponse());
  store.openDataHall(HALL);
  store.reportDataHallRemoved(HALL);
  return store;
}

// ---- The page and the shell stand-in -----------------------------------------------------------

const REGION_ATTRIBUTE = "data-focus-region";
const OVERLAY_ATTRIBUTE = "data-overlay";
const TABBABLE = "button, input, select, textarea, summary, a[href], [tabindex]";
const ignore = (): void => undefined;

type Region = "hall" | "overlays";

function regionOf(element: Element | null): Region | undefined {
  const value = element?.closest(`[${REGION_ATTRIBUTE}]`)?.getAttribute(REGION_ATTRIBUTE);
  return value === "hall" || value === "overlays" ? value : undefined;
}

function isTabbable(element: Element): element is HTMLElement {
  if (!(element instanceof HTMLElement) || element.tabIndex < 0) return false;
  if (element.matches(":disabled")) return false;
  if (element.closest("[inert]") !== null) return false;
  // A `summary` other than the first of its `details`, or a control inside closed `details`.
  const details = element.parentElement?.closest("details");
  if (details !== null && details !== undefined && !details.open) {
    if (!(element.tagName === "SUMMARY" && element.parentElement === details)) return false;
  }
  return element.getClientRects().length > 0;
}

function tabbables(within: Element): HTMLElement[] {
  return [...within.querySelectorAll(TABBABLE)].filter(isTabbable);
}

function describeElement(element: Element | null): string {
  if (element === null) return "nothing";
  const overlay = element.closest(`[${OVERLAY_ATTRIBUTE}]`)?.getAttribute(OVERLAY_ATTRIBUTE);
  const where = overlay ?? regionOf(element) ?? "page";
  const name =
    element.getAttribute("aria-label") ??
    element.getAttribute("data-focus-id") ??
    element.textContent?.trim().slice(0, 40) ??
    "";
  return `${where}: <${element.tagName.toLowerCase()}> "${name}"`;
}

/** The test stand-in for the shell's focus handling; see the file header. */
class TestShell {
  readonly focus = new FocusModel();
  readonly focusRequest = signal<HallFocusTarget | null>(null);
  readonly #store: AppStore;
  #tabOrder: FocusPanel | null = null;
  /** The Equipment panel that the canvas stands for, or null between walks. */
  #canvasTarget: HallFocusTarget | null = null;

  constructor(store: AppStore) {
    this.#store = store;
  }

  get tabOrder(): FocusPanel | null {
    return this.#tabOrder;
  }

  readonly onTabOrder = (panel: FocusPanel | null): void => {
    this.#tabOrder = panel;
  };

  readonly onFocusTarget = (target: PanelEntryFocus): void => {
    this.focus.focusHall(target);
  };

  /** Adds the listeners to the page; returns their removal. */
  attach(dom: Page): () => void {
    const onCanvasKey = (event: KeyboardEvent): void => {
      const command = matchKey(event, this.#focusSwitchKey());
      if (command !== "nextFocus" && command !== "previousFocus") return;
      const state = this.#store.displayed.peek();
      if (state === null) return;
      const result = tabInHall(state, this.#canvasTarget, null, command === "previousFocus");
      if (result.kind === "leave") {
        // The browser's default Tab moves focus out of the canvas (Req 9.10).
        this.#canvasTarget = null;
        return;
      }
      event.preventDefault();
      this.#canvasTarget = result.target;
      this.focus.focusHall(result.target);
    };
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const region = regionOf(target);
      if (region === "overlays") {
        this.focus.focusOverlays();
      } else if (region === "hall") {
        // An entry of the panel has reported itself through `onFocusTarget` already.
        this.focus.focusHall(target === dom.canvas ? this.#canvasPanel() : null);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (!isFocusSwitchKey(event, this.#focusSwitchKey())) return;
      event.preventDefault();
      const result = this.focus.switchFocus((target) => this.#isShown(target));
      if (result.region === "overlays") {
        tabbables(dom.overlays)[0]?.focus();
      } else if (result.target === null || result.target.kind === "panel") {
        dom.canvas.focus();
      } else {
        this.focusRequest.value = null;
        this.focusRequest.value = result.target;
      }
    };
    dom.canvas.addEventListener("keydown", onCanvasKey);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKey);
    return () => {
      dom.canvas.removeEventListener("keydown", onCanvasKey);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKey);
    };
  }

  #focusSwitchKey(): string {
    return DEFAULT_SETTINGS.focusSwitchKey;
  }

  #canvasPanel(): HallFocusTarget | null {
    const state = this.#store.displayed.peek();
    if (this.#canvasTarget !== null || state === null) return this.#canvasTarget;
    return nextEquipmentFocus(state, null) ?? null;
  }

  #isShown(target: HallFocusTarget): boolean {
    const state = this.#store.displayed.peek();
    return state !== null && isHallTargetShown(state, target, this.#tabOrder);
  }
}

interface Page {
  root: HTMLElement;
  before: HTMLElement;
  after: HTMLElement;
  canvas: HTMLElement;
  hall: HTMLElement;
  overlays: HTMLElement;
}

const HALL_SIZE: ViewportSize = { width: 700, height: 700 };

function overlay(name: string, child: ComponentChild): ComponentChild {
  return h("div", { [OVERLAY_ATTRIBUTE]: name }, child);
}

function pageTree(store: AppStore, removed: AppStore, shell: TestShell): ComponentChild {
  const state = store.displayed.peek();
  if (state === null) throw new Error("The Data_Hall did not load.");
  const geometry = placeHall(state.layout);
  const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
  return h(
    "div",
    null,
    h("style", null, OVERLAY_STYLESHEET),
    h("button", { type: "button", id: "before" }, "Before the client"),
    h(
      "div",
      { style: { display: "flex", gap: "12px", alignItems: "flex-start" } },
      h(
        "div",
        {
          [REGION_ATTRIBUTE]: "hall",
          style: {
            position: "relative",
            flex: "none",
            width: `${HALL_SIZE.width}px`,
            height: `${HALL_SIZE.height}px`,
          },
        },
        h("canvas", {
          id: "hall-canvas",
          tabIndex: 0,
          "aria-label": "Hall view",
          width: HALL_SIZE.width,
          height: HALL_SIZE.height,
          style: { display: "block" },
        }),
        h(InteractivePanel, {
          store,
          anchor: signal<Pixel | null>({ x: 200, y: 350 }),
          viewport: signal(HALL_SIZE),
          drawnLinks: signal<ReadonlySet<LinkKey>>(new Set([CABLE])),
          focusRequest: shell.focusRequest,
          onFocusTarget: shell.onFocusTarget,
          onTabOrder: shell.onTabOrder,
          onGoToRearPanel: ignore,
        }),
      ),
      h(
        "div",
        {
          [REGION_ATTRIBUTE]: "overlays",
          style: { display: "flex", flexDirection: "column", gap: "8px", width: "540px" },
        },
        overlay("Banners", h(Banners, { store })),
        overlay("HallSelector", h(HallSelector, { store })),
        overlay(
          "SearchPanel",
          h(SearchPanel, {
            store,
            backend: { search: () => Promise.reject(new Error("Search is not used here.")) },
            onRoute: ignore,
          }),
        ),
        overlay(
          "EntityDetailsPanel",
          h(EntityDetailsPanel, { store, entity: NET, dataHall: HALL, onClose: ignore }),
        ),
        overlay("ViewLayerControl", h(ViewLayerControl, { store })),
        overlay(
          "KeyboardHelp",
          h(KeyboardHelp, { focusSwitchKey: DEFAULT_SETTINGS.focusSwitchKey, open: true }),
        ),
        overlay(
          "ReducedDetailOffer",
          h(ReducedDetailOfferPanel, { store, active: false, onAccept: ignore }),
        ),
        overlay("ReducedDetailIndicator", h(ReducedDetailIndicator, { active: true })),
        overlay("RemovedDataHallMessage", h(RemovedDataHallMessage, { store: removed })),
        overlay(
          "SelectionControls",
          h(SelectionControls, {
            store,
            geometry,
            onNextIssue: ignore,
            canGoBack: true,
            onBack: ignore,
            overheadView: false,
            onToggleOverhead: ignore,
          }),
        ),
        overlay("HealthSummary", h(HealthSummary, { store })),
        overlay(
          "OverviewMap",
          h(OverviewMap, { store, geometry, pose: null, registry, onMove: ignore }),
        ),
        overlay("AssociationPanel", h(AssociationPanel, { store, onGoTo: ignore })),
        overlay("NotificationCenter", h(NotificationCenter, { store })),
      ),
    ),
    h("button", { type: "button", id: "after" }, "After the client"),
  );
}

/** The Overlay_Panels that hold controls on this page. */
const OVERLAYS_WITH_CONTROLS = [
  "HallSelector",
  "SearchPanel",
  "EntityDetailsPanel",
  "ViewLayerControl",
  "KeyboardHelp",
  "ReducedDetailOffer",
  "RemovedDataHallMessage",
  "SelectionControls",
  "HealthSummary",
  "OverviewMap",
  "AssociationPanel",
  "NotificationCenter",
];

function required(root: HTMLElement, selector: string): HTMLElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`The page has no ${selector}.`);
  return element;
}

let cleanup: (() => void) | undefined;
let page: Page;
let shell: TestShell;

beforeEach(async () => {
  const store = hallStore();
  const removed = removedStore();
  shell = new TestShell(store);
  const root = document.createElement("div");
  document.body.append(root);
  render(pageTree(store, removed, shell), root);
  page = {
    root,
    before: required(root, "#before"),
    after: required(root, "#after"),
    canvas: required(root, "#hall-canvas"),
    hall: required(root, `[${REGION_ATTRIBUTE}="hall"]`),
    overlays: required(root, `[${REGION_ATTRIBUTE}="overlays"]`),
  };
  const detach = shell.attach(page);
  cleanup = () => {
    detach();
    render(null, root);
    root.remove();
    store.dispose();
    removed.dispose();
  };
  // The panel reports its tab order from an effect, after the first paint.
  await expect.poll(() => shell.tabOrder?.order.length ?? 0).toBeGreaterThan(0);
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

// ---- Checks ------------------------------------------------------------------------------------

/** The most key presses that a walk across the page may take before it counts as trapped. */
const MAX_PRESSES = 200;

/**
 * Why the focused control's focus is not visible, or undefined when it is: a focus ring of at least
 * 2 px from `:focus-visible`, inside the viewport, and not covered at its centre.
 */
function focusVisibilityProblem(element: HTMLElement): string | undefined {
  if (!element.matches(":focus-visible")) return "does not match :focus-visible";
  const style = getComputedStyle(element);
  const width = Number.parseFloat(style.outlineWidth);
  if (style.outlineStyle === "none" || !(width >= 2)) {
    return `has the outline "${style.outlineStyle} ${style.outlineWidth}"`;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return "has no size";
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
    return "lies outside the viewport";
  }
  const top = document.elementFromPoint(x, y);
  if (top === null || !(top === element || element.contains(top))) {
    return `is covered by ${describeElement(top)}`;
  }
  return undefined;
}

interface Walk {
  visited: HTMLElement[];
  focusProblems: string[];
}

/** Presses Tab (or Shift+Tab) from one page button until focus reaches the other one. */
async function walk(backwards: boolean): Promise<Walk> {
  const start = backwards ? page.after : page.before;
  const end = backwards ? page.before : page.after;
  start.focus();
  const visited: HTMLElement[] = [];
  const focusProblems: string[] = [];
  for (let press = 0; press < MAX_PRESSES; press++) {
    await userEvent.tab({ shift: backwards });
    const active = document.activeElement;
    if (active === end) return { visited, focusProblems };
    if (!(active instanceof HTMLElement) || !page.root.contains(active)) {
      throw new Error(`Tab moved focus off the page, to ${describeElement(active)}.`);
    }
    visited.push(active);
    if (active !== page.canvas) {
      const problem = focusVisibilityProblem(active);
      if (problem !== undefined) focusProblems.push(`${describeElement(active)} ${problem}`);
    }
  }
  throw new Error(
    `Focus did not leave within ${MAX_PRESSES} presses; it is on ${describeElement(document.activeElement)}.`,
  );
}

async function pressFocusSwitchKey(): Promise<void> {
  await userEvent.keyboard(`{${DEFAULT_SETTINGS.focusSwitchKey}}`);
}

describe("the tab ring has no keyboard trap (Req 9.10)", () => {
  it("covers every Overlay_Panel that holds controls and the Interactive_Mode panel", () => {
    const all = tabbables(page.root);
    const overlays = new Set(
      all.map((element) =>
        element.closest(`[${OVERLAY_ATTRIBUTE}]`)?.getAttribute(OVERLAY_ATTRIBUTE),
      ),
    );
    for (const name of OVERLAYS_WITH_CONTROLS) expect(overlays, name).toContain(name);
    expect(tabbables(page.hall).filter((element) => element !== page.canvas).length).toBe(
      shell.tabOrder?.order.length,
    );
  });

  it("Tab visits every control and leaves past the last one", async () => {
    const all = tabbables(page.root).filter((e) => e !== page.before && e !== page.after);
    const { visited } = await walk(false);
    const missed = all.filter((element) => !visited.includes(element)).map(describeElement);
    expect(missed).toEqual([]);
    // The canvas walks both Equipment items before the browser's Tab leaves it.
    expect(visited.filter((element) => element === page.canvas).length).toBe(3);
  });

  it("Shift+Tab visits every control and leaves before the first one", async () => {
    const all = tabbables(page.root).filter((e) => e !== page.before && e !== page.after);
    const { visited } = await walk(true);
    const missed = all.filter((element) => !visited.includes(element)).map(describeElement);
    expect(missed).toEqual([]);
  });
});

describe("focused controls are visible", () => {
  it("shows a focus ring on every control that Tab focuses, in view and uncovered", async () => {
    const forward = await walk(false);
    const backward = await walk(true);
    expect([...forward.focusProblems, ...backward.focusProblems]).toEqual([]);
  });
});

describe("the Focus_Switch_Key (Req 9.7, 9.8)", () => {
  it("moves focus from every control of every Overlay_Panel to the Hall_View", async () => {
    const stuck: string[] = [];
    for (const control of tabbables(page.overlays)) {
      control.focus();
      expect(document.activeElement).toBe(control);
      await pressFocusSwitchKey();
      if (regionOf(document.activeElement) !== "hall") stuck.push(describeElement(control));
    }
    expect(stuck).toEqual([]);
  });

  it("moves focus from the canvas to the Overlay_Panels and back to the canvas", async () => {
    page.canvas.focus();
    await pressFocusSwitchKey();
    expect(regionOf(document.activeElement)).toBe("overlays");
    await pressFocusSwitchKey();
    expect(document.activeElement).toBe(page.canvas);
  });

  it("moves focus from every entry of the Interactive_Mode panel and back to that entry", async () => {
    const order = shell.tabOrder?.order ?? [];
    expect(order.length).toBeGreaterThan(0);
    for (const entry of order) {
      const id = focusEntryId(entry);
      const element = required(page.hall, `[data-focus-id="${id}"]`);
      element.focus();
      expect(document.activeElement).toBe(element);
      await pressFocusSwitchKey();
      expect(regionOf(document.activeElement), id).toBe("overlays");
      await pressFocusSwitchKey();
      await expect
        .poll(() => document.activeElement?.getAttribute("data-focus-id"), { message: id })
        .toBe(id);
    }
  });
});
