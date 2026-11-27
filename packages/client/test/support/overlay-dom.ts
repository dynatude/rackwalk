// Shared helpers of the overlay DOM tests (hall-view tasks.md, task 14.8): an application store
// with a manual banner timer and clock, a small Data_Hall list and Layout and state for it, mounting
// Preact overlays under happy-dom with `act`, and an `axe-core` check of a rendered overlay.
//
// The test files that use these helpers start with `// @vitest-environment happy-dom`, so `document`
// exists when they call `mount` and `axeViolations`.
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  DataHallListResponse,
  EntityKey,
  ExtensionDeclarationPublic,
  HallChange,
  KindName,
  LayoutAndState,
  LinkKey,
  StateSyncUpdate,
} from "@rackwalk/contract";
import axe from "axe-core";
import { type ComponentChild, render } from "preact";
import { act } from "preact/test-utils";
import { AppStore } from "../../src/app/store.js";
import { LocalStorageSettings } from "../../src/settings/settings.js";
import type { Fetched } from "../../src/transport/backend-client.js";
import { fixedComponent, fixedHallResponse, fixedLink } from "./fixed-hall.js";
import { receiveHall, receiveList } from "./store-feed.js";

// ---------------------------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------------------------

const k = (name: string) => name as KindName;

/** The Cloud_Connections and Data_Halls of the fixture list. */
export const LAB = "c1" as ConnectionId;
export const PROD = "c2" as ConnectionId;
export const LAB_HALL = "c1:region-1" as DataHallId;
export const LAB_HALL_2 = "c1:region-2" as DataHallId;
export const PROD_HALL = "c2:region-a" as DataHallId;

/** The entities, Components, and Link of the fixture Data_Hall `LAB_HALL`. */
export const HOST_A = "c1:host-a" as EntityKey;
export const HOST_B = "c1:host-b" as EntityKey;
/** A rear Component of `HOST_A`. */
export const PORT_A = "c1:port-a" as ComponentKey;
/** A front Component of `HOST_B`. */
export const PORT_B = "c1:port-b" as ComponentKey;
export const CABLE = "c1:cable-1" as LinkKey;
/** The Group_Entity that both Components belong to. */
export const NET = "c1:net-1" as EntityKey;

/** An Extension with a View_Layer, a Component_Kind, a Link_Kind, and a membership kind. */
export const NETWORK_DECL: ExtensionDeclarationPublic = {
  name: "Network",
  entityKinds: [{ name: k("Net"), fields: [], features: [] }],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [
    {
      name: k("Port"),
      panelFace: "rear",
      countsTowardEquipment: true,
      appearanceId: "port",
      fields: [],
      features: [],
    },
  ],
  linkKinds: [
    { name: k("Cable"), route: "overhead-trays", appearanceId: "cable", fields: [], features: [] },
  ],
  associationKinds: [
    { name: k("Net_Membership"), membershipGroupEntityKind: k("Net"), features: [] },
  ],
  viewLayer: "Network",
  operations: [],
};

/** A second Extension with a View_Layer and nothing else. */
export const POWER_DECL: ExtensionDeclarationPublic = {
  name: "Power",
  entityKinds: [],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  viewLayer: "Power cabling",
  operations: [],
};

/** An Extension without a View_Layer, which the View_Layer_Control does not list. */
export const PLAIN_DECL: ExtensionDeclarationPublic = {
  name: "Plain",
  entityKinds: [],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  operations: [],
};

/** Three Data_Halls in two Cloud_Connections, listed out of the Hall_Selector order. */
export function overlayListResponse(): DataHallListResponse {
  return {
    dataHalls: [
      {
        id: PROD_HALL,
        regionName: "region-a",
        connectionId: PROD,
        connectionName: "Prod",
        health: "Critical",
      },
      {
        id: LAB_HALL_2,
        regionName: "region-2",
        connectionId: LAB,
        connectionName: "Lab",
        health: "Degraded",
      },
      {
        id: LAB_HALL,
        regionName: "region-1",
        connectionId: LAB,
        connectionName: "Lab",
        health: "Healthy",
      },
    ],
    extensions: [NETWORK_DECL, POWER_DECL, PLAIN_DECL],
  };
}

/**
 * The Layout and state of `LAB_HALL`: two Hosts in one Rack, a rear Port on `HOST_A` and a front
 * Port on `HOST_B` joined by a Cable, both members of the Group_Entity `NET`. The connection
 * status has its last successful refresh at 1,000 ms with a 30 s Refresh_Interval.
 */
export function overlayHallResponse(): LayoutAndState {
  const base = fixedHallResponse(
    [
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
    {
      components: [
        { ...fixedComponent(PORT_A, HOST_A, "rear"), groupEntities: [NET] },
        { ...fixedComponent(PORT_B, HOST_B, "front"), groupEntities: [NET] },
      ],
      links: [fixedLink(CABLE, PORT_A, PORT_B)],
    },
  );
  base.entities.push({
    key: NET,
    providerId: NET,
    kind: k("Net"),
    name: "net-1",
    region: "region-1",
    healthSignals: [],
    fields: {},
  });
  base.health.equipment[HOST_A] = { state: "Critical", reason: { inputs: [] } };
  base.health.equipment[HOST_B] = { state: "Degraded", reason: { inputs: [] } };
  return base;
}

/** A fetched body without a Date header. */
export function fetched<T>(body: T, dateHeader: string | null = null, receivedAt = 0): Fetched<T> {
  return { body, dateHeader, receivedAt };
}

/** A State_Sync update with one `hall` part of `LAB_HALL`. */
export function labHallUpdate(changes: HallChange[]): StateSyncUpdate {
  return {
    connectionId: LAB,
    parts: [
      { kind: "hall", dataHall: LAB_HALL, changes, associations: { added: [], removed: [] } },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------

export interface StoreHarness {
  store: AppStore;
  settings: LocalStorageSettings;
  /** Runs the banner timer once. */
  tick: () => void;
  /** Sets the estimated server time, in epoch milliseconds. */
  setNow: (now: number) => void;
}

const stores: AppStore[] = [];

/** A store with a manual banner timer and a server time at 2,000 ms; nothing received yet. */
export function storeHarness(settings = new LocalStorageSettings(null)): StoreHarness {
  let now = 2_000;
  let callback: (() => void) | undefined;
  const store = new AppStore({
    settings,
    serverNow: () => now,
    timers: {
      setInterval: (fn) => {
        callback = fn;
        return 1;
      },
      clearInterval: () => {},
    },
  });
  stores.push(store);
  return {
    store,
    settings,
    tick: () => callback?.(),
    setNow: (value) => {
      now = value;
    },
  };
}

/** A store with the fixture list received; `LAB_HALL` is open and loaded unless `open` is false. */
export function overlayStore(open = true): StoreHarness {
  const harness = storeHarness();
  receiveList(harness.store, overlayListResponse());
  if (open) {
    harness.store.openDataHall(LAB_HALL);
    receiveHall(harness.store, overlayHallResponse());
  }
  return harness;
}

// ---------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------

const containers: HTMLElement[] = [];

/** Renders the overlay into a new container in the document body and flushes the render. */
export function mount(vnode: ComponentChild): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  act(() => {
    render(vnode, container);
  });
  return container;
}

/** Runs a store action or DOM event and flushes the renders that it schedules. */
export function update(action: () => void): void {
  act(action);
}

/** Runs an async action, such as a search answered by a promise, and flushes its renders. */
export async function updateAsync(action: () => Promise<void> | void): Promise<void> {
  await act(async () => {
    await action();
  });
}

/** Unmounts every mounted overlay, empties the body, and disposes every store. */
export function cleanUpOverlays(): void {
  for (const container of containers.splice(0)) {
    act(() => {
      render(null, container);
    });
  }
  document.body.replaceChildren();
  for (const store of stores.splice(0)) store.dispose();
}

/** The element that matches the selector, or a failed test. */
export function query<E extends Element = HTMLElement>(root: ParentNode, selector: string): E {
  const element = root.querySelector<E>(selector);
  if (element === null) throw new Error(`nothing matches ${selector}`);
  return element;
}

/** The button whose trimmed text content is `text`, or a failed test. */
export function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === text,
  );
  if (button === undefined) throw new Error(`no button "${text}"`);
  return button;
}

/** The visible text of an element with runs of white space joined. */
export function textOf(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------------------------
// axe-core
// ---------------------------------------------------------------------------------------------

/**
 * The axe rules that cannot run under happy-dom, which computes no layout:
 * - `color-contrast` needs the rendered boxes and the painted backgrounds behind each text. The
 *   palette's contrast is checked by Property 23 instead (`src/a11y/contrast.ts`).
 * - `target-size` needs the rendered size and spacing of each control.
 */
export const RULES_NEEDING_LAYOUT = ["color-contrast"] as const;

/** The axe violations of the rendered overlay, with every other rule of axe's default set. */
export async function axeViolations(root: Element): Promise<axe.Result[]> {
  const rules = Object.fromEntries(RULES_NEEDING_LAYOUT.map((id) => [id, { enabled: false }]));
  const results = await axe.run(root, { rules, resultTypes: ["violations"] });
  return results.violations;
}

/** A readable list of violations for a failed expectation: rule, impact, and target nodes. */
export function describeViolations(violations: readonly axe.Result[]): string[] {
  return violations.map(
    (v) =>
      `${v.id} (${v.impact ?? "no impact"}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}
