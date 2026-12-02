// Unit tests of the application store (hall-view tasks.md, tasks 14.1 and 21.1): the session's
// list, displayed state, and change sets held without copies, the reconciliation of the selection, the Health_Summary highlight, and the
// Interactive_Mode panel, the Critical notifications, the banners and their timer, the View_Layers
// through the Settings, the Next_Issue cursor, and the removed-Data_Hall message (design choice 18).
import type {
  ComponentKey,
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  DataHallListResponse,
  EntityKey,
  ExtensionDeclarationPublic,
  HallChange,
  ItemKey,
  KindName,
  LayoutAndState,
  LinkKey,
  ProviderId,
  RackId,
  RowId,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  fixedComponent,
  fixedHallResponse,
  fixedLink,
  perspectiveViewProjection,
} from "../../test/support/fixed-hall.js";
import { receiveHall, receiveList, receiveUpdate } from "../../test/support/store-feed.js";
import { type HallFocusTarget, tabInHall } from "../a11y/focus-order.js";
import { COMPUTE_CLIENT_PART } from "../extensions/compute/appearances.js";
import { placeHall } from "../geometry/place-hall.js";
import { add3, rayThrough, scale3 } from "../geometry/vec.js";
import { pickRay } from "../navigation/pick.js";
import { overviewCells } from "../overlays/overview-map-model.js";
import { buildAppearanceRegistry } from "../render-model/appearances.js";
import { routeSearchResult } from "../search/route-result.js";
import { emptyFilter, type Filter } from "../selection/filter.js";
import { LocalStorageSettings } from "../settings/settings.js";
import { applyHallPart } from "../state/apply-hall-part.js";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import { fromLayoutAndState } from "../state/displayed-state.js";
import { AppStore, BANNER_TIMER_MS, type HallEvent, removedDataHallText } from "./store.js";

const k = (name: string) => name as KindName;
const hall = "c1:region-1" as DataHallId;
const otherHall = "c1:region-2" as DataHallId;
const connection = "c1" as ConnectionId;
const hostA = "c1:host-a" as EntityKey;
const hostB = "c1:host-b" as EntityKey;
const portA = "c1:port-a" as ComponentKey;
const portB = "c1:port-b" as ComponentKey;
const cable = "c1:cable-1" as LinkKey;
const net = "c1:net-1" as EntityKey;

const NETWORK: ExtensionDeclarationPublic = {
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

function listResponse(): DataHallListResponse {
  return {
    dataHalls: [
      {
        id: hall,
        regionName: "region-1",
        connectionId: connection,
        connectionName: "Lab",
        health: "Healthy",
      },
      {
        id: otherHall,
        regionName: "region-2",
        connectionId: connection,
        connectionName: "Lab",
        health: "Healthy",
      },
    ],
    extensions: [NETWORK],
  };
}

function hallResponse(): LayoutAndState {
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
              [hostA, 1, 1],
              [hostB, 2, 1],
            ],
          },
        ],
      },
    ],
    {
      components: [
        { ...fixedComponent(portA, hostA, "rear"), groupEntities: [net] },
        { ...fixedComponent(portB, hostB, "rear"), groupEntities: [net] },
      ],
      links: [fixedLink(cable, portA, portB)],
    },
  );
  base.entities.push({
    key: net,
    providerId: net,
    kind: k("Net"),
    name: "net-1",
    region: "region-1",
    healthSignals: [],
    fields: {},
  });
  base.health.equipment[hostA] = { state: "Critical", reason: { inputs: [] } };
  base.health.equipment[hostB] = { state: "Degraded", reason: { inputs: [] } };
  return base;
}

function hallPart(changes: HallChange[]): StateSyncUpdate {
  return {
    connectionId: connection,
    parts: [{ kind: "hall", dataHall: hall, changes, associations: { added: [], removed: [] } }],
  };
}

function criticalPart(name: string): CriticalEquipmentPart {
  return {
    kind: "critical-equipment",
    dataHall: hall,
    equipmentKind: k("Server"),
    entityName: name,
    rack: "rack-1" as RackId,
    reason: { inputs: [] },
  };
}

interface Harness {
  store: AppStore;
  settings: LocalStorageSettings;
  tick: () => void;
  setNow: (now: number) => void;
  events: HallEvent[];
  cleared: () => boolean;
}

let stores: AppStore[] = [];
afterEach(() => {
  for (const store of stores) store.dispose();
  stores = [];
});

function harness(settings = new LocalStorageSettings(null)): Harness {
  let now = 2_000;
  let callback: (() => void) | undefined;
  let interval: number | undefined;
  let cleared = false;
  const store = new AppStore({
    settings,
    serverNow: () => now,
    timers: {
      setInterval: (fn, ms) => {
        callback = fn;
        interval = ms;
        return 7;
      },
      clearInterval: (handle) => {
        cleared = handle === 7;
      },
    },
  });
  stores.push(store);
  expect(interval).toBe(BANNER_TIMER_MS);
  const events: HallEvent[] = [];
  store.onHallEvent((event) => events.push(event));
  return {
    store,
    settings,
    tick: () => callback?.(),
    setNow: (value) => {
      now = value;
    },
    events,
    cleared: () => cleared,
  };
}

/** A harness with the list received and the Data_Hall open and loaded. */
function openHarness(settings?: LocalStorageSettings): Harness {
  const h = harness(settings);
  receiveList(h.store, listResponse());
  expect(h.store.openDataHall(hall)).toBe(true);
  expect(receiveHall(h.store, hallResponse())).toBe(true);
  return h;
}

describe("the session's list, displayed state, and change sets (Req 6.1)", () => {
  it("holds the session's list and displayed state, not copies", () => {
    const h = harness();
    const list = fromDataHallListResponse(listResponse());
    h.store.setDataHallList(list);
    expect(h.store.dataHallList.value).toBe(list);
    h.store.openDataHall(hall);
    const state = fromLayoutAndState(hallResponse());
    expect(h.store.setDisplayedState(state)).toBe(true);
    expect(h.store.displayed.value).toBe(state);
    expect(h.events).toEqual([{ kind: "loaded", state }]);
  });

  it("discards a displayed state whose Data_Hall is not current", () => {
    const h = harness();
    receiveList(h.store, listResponse());
    expect(receiveHall(h.store, hallResponse())).toBe(false);
    h.store.openDataHall(otherHall);
    expect(receiveHall(h.store, hallResponse())).toBe(false);
    expect(h.store.displayed.value).toBeNull();
    expect(h.events).toEqual([]);
  });

  it("takes a change set of the displayed state and hands it to the listeners", () => {
    const h = openHarness();
    const state = h.store.displayed.value;
    if (state === null) throw new Error("no state");
    const version = h.store.hallVersion.value;
    expect(h.events.map((e) => e.kind)).toEqual(["loaded"]);

    const update = hallPart([
      { change: "equipment-health", entityKey: hostB, health: { state: "Healthy" } },
    ]);
    const part = update.parts[0];
    if (part?.kind !== "hall") throw new Error("no hall part");
    const changes = applyHallPart(state, part);
    h.store.applyHallChange(state, changes);
    expect(h.store.displayed.value).toBe(state);
    expect(h.store.hallVersion.value).toBe(version + 1);
    expect(h.events.at(-1)).toEqual({ kind: "changed", state, changes });
    expect(h.store.healthSummary.value?.equipment[0]?.counts).toMatchObject({
      Critical: 1,
      Healthy: 1,
    });
  });

  it("ignores a change set of a state other than the displayed one", () => {
    const h = openHarness();
    const version = h.store.hallVersion.value;
    const other = fromLayoutAndState(hallResponse());
    const update = hallPart([{ change: "data-hall-health", health: { state: "Healthy" } }]);
    const part = update.parts[0];
    if (part?.kind !== "hall") throw new Error("no hall part");
    h.store.applyHallChange(other, applyHallPart(other, part));
    expect(h.store.hallVersion.value).toBe(version);
    expect(h.events.map((e) => e.kind)).toEqual(["loaded"]);
  });

  it("takes an update for its notifications without changing the displayed state", () => {
    const h = openHarness();
    const version = h.store.hallVersion.value;
    h.store.takeUpdate(
      hallPart([{ change: "equipment-health", entityKey: hostB, health: { state: "Healthy" } }]),
    );
    expect(h.store.hallVersion.value).toBe(version);
    expect(h.store.displayed.value?.health.equipment[hostB]?.state).toBe("Degraded");
  });
});

describe("reconciliation after a change set (Req 5.12, 5.14)", () => {
  it("clears the selection and the Interactive_Mode panel of a removed entity", () => {
    const h = openHarness();
    h.store.selectItem(hostA);
    h.store.enterInteractive(hostA, "front");
    expect(h.store.associations.value.highlighted.has(portB as ItemKey)).toBe(true);

    receiveUpdate(
      h.store,
      hallPart([
        { change: "link-removed", key: cable },
        { change: "component-removed", key: portA },
        { change: "placement-removed", entityKey: hostA },
        { change: "entity-removed", key: hostA },
      ]),
    );
    expect(h.store.selection.value).toEqual({ kind: "none" });
    expect(h.store.interactive.value).toBeNull();
    expect(h.store.associations.value.groups).toEqual([]);
  });

  it("keeps a selection whose item stays and updates its associations", () => {
    const h = openHarness();
    h.store.selectItem(portA);
    const linkGroups = () =>
      h.store.associations.value.groups.filter((group) => group.category === "link");
    expect(linkGroups()).toHaveLength(1);
    receiveUpdate(h.store, hallPart([{ change: "link-removed", key: cable }]));
    expect(h.store.selection.value).toEqual({ kind: "item", key: portA });
    expect(linkGroups()).toEqual([]);
  });
});

describe("Critical notifications (Req 3.12, 3.13)", () => {
  it("adds one notification per part with ids distinct across identical updates", () => {
    const h = openHarness();
    const update: StateSyncUpdate = { connectionId: connection, parts: [criticalPart("host-a")] };
    receiveUpdate(h.store, update);
    receiveUpdate(h.store, update);
    const ids = h.store.notifications.value.map((n) => n.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);

    h.store.dismissNotification(ids[0] ?? "");
    expect(h.store.notifications.value.map((n) => n.id)).toEqual([ids[1]]);
  });

  it("groups more than 10 Critical Equipment items into one notification", () => {
    const h = openHarness();
    const parts = Array.from({ length: 11 }, (_, i) => criticalPart(`vm-${i}`));
    receiveUpdate(h.store, { connectionId: connection, parts });
    expect(h.store.notifications.value).toHaveLength(1);
    expect(h.store.notifications.value[0]).toMatchObject({ kind: "critical-group", count: 11 });
  });
});

describe("banners (Req 6.4, 6.8, 7.2, 7.3)", () => {
  it("shows the Stale_Indicator on the timer and removes it on a fresh status", () => {
    const h = openHarness();
    expect(h.store.banners.value.stale).toEqual([]);
    h.setNow(100_000);
    h.tick();
    expect(h.store.banners.value.stale).toEqual([connection]);

    receiveUpdate(
      h.store,
      hallPart([
        {
          change: "connection-status",
          status: {
            lastSuccessfulRefresh: 99_000,
            refreshInterval: 30_000,
            readRequestsFailing: false,
            unavailable: true,
          },
        },
      ]),
    );
    expect(h.store.banners.value.stale).toEqual([]);
    expect(h.store.banners.value.unavailable).toEqual([connection]);
  });

  it("evaluates the banners against the server time that it is given", () => {
    const h = harness();
    h.setNow(100_000);
    receiveList(h.store, listResponse());
    h.store.openDataHall(hall);
    receiveHall(h.store, hallResponse());
    expect(h.store.serverNow()).toBe(100_000);
    expect(h.store.banners.value.stale).toEqual([connection]);
  });

  it("reports the Disconnected_Banner and stops the timer on dispose", () => {
    const h = harness();
    expect(h.store.banners.value.disconnected).toBe(true);
    h.store.setConnected(true);
    expect(h.store.banners.value.disconnected).toBe(false);
    h.store.dispose();
    expect(h.cleared()).toBe(true);
  });
});

describe("View_Layers through the Settings (Req 10.13, 10.14, 5.26, 5.31, 3.22)", () => {
  it("applies the stored View_Layers on receipt of the list", () => {
    const settings = new LocalStorageSettings(null);
    settings.update({ viewLayersOn: { Network: false } });
    const h = harness(settings);
    receiveList(h.store, listResponse());
    expect([...h.store.layersOn.value]).toEqual([]);
  });

  it("turning a View_Layer off stores it and clears a selected Link and a Link_Kind highlight", () => {
    const h = openHarness();
    expect(h.store.layersOn.value.has("Network")).toBe(true);
    h.store.selectItem(cable);
    h.store.pickSummaryCount({ kind: k("Cable"), category: "link", state: "Unknown" });

    h.store.setViewLayer("Network", false);
    expect(h.settings.get().viewLayersOn).toEqual({ Network: false });
    expect(h.store.layersOn.value.has("Network")).toBe(false);
    expect(h.store.selection.value).toEqual({ kind: "none" });
    expect(h.store.healthSummaryHighlight.value).toBeNull();
  });

  it("selecting a Group_Entity turns its View_Layer on", () => {
    const h = openHarness();
    h.store.setViewLayer("Network", false);
    h.store.selectGroupEntity(net);
    expect(h.store.selection.value).toEqual({ kind: "group", key: net });
    expect(h.store.layersOn.value.has("Network")).toBe(true);
    expect(h.settings.get().viewLayersOn).toEqual({ Network: true });
    expect(h.store.associations.value.highlighted.has(portA as ItemKey)).toBe(true);
  });
});

describe("selection controls (Req 3.14, 3.15, 4.7, 5.13)", () => {
  it("toggles a Health_Summary pick and clears it with the selection", () => {
    const h = openHarness();
    const pick = { kind: k("Server"), category: "equipment" as const, state: "Critical" as const };
    h.store.pickSummaryCount(pick);
    h.store.pickSummaryCount(pick);
    expect(h.store.healthSummaryHighlight.value).toBeNull();
    h.store.pickSummaryCount(pick);
    h.store.selectItem(hostA);
    h.store.clearSelection();
    expect(h.store.selection.value).toEqual({ kind: "none" });
    expect(h.store.healthSummaryHighlight.value).toBeNull();
  });

  it("Escape leaves Interactive_Mode first, then clears the selection", () => {
    const h = openHarness();
    h.store.selectItem(hostA);
    h.store.enterInteractive(hostA, "rear");
    h.store.escape();
    expect(h.store.interactive.value).toBeNull();
    expect(h.store.selection.value).toEqual({ kind: "item", key: hostA });
    h.store.escape();
    expect(h.store.selection.value).toEqual({ kind: "none" });
  });
});

describe("Next_Issue cursor (design choice 20)", () => {
  it("records each target as the cursor and wraps", () => {
    const h = openHarness();
    const state = h.store.displayed.value;
    if (state === null) throw new Error("no state");
    const geometry = placeHall(state.layout);
    expect(h.store.nextIssue(geometry)?.entityKey).toBe(hostA);
    expect(h.store.nextIssueCursor.value?.entityKey).toBe(hostA);
    expect(h.store.nextIssue(geometry)?.entityKey).toBe(hostB);
    expect(h.store.nextIssue(geometry)?.entityKey).toBe(hostA);
    h.store.recordFocusedEquipment(hostA);
    expect(h.store.nextIssue(geometry)?.entityKey).toBe(hostB);
  });
});

describe("removed Data_Hall (Req 6.11, design choice 18)", () => {
  it("closes the current Data_Hall when a list part removes it", () => {
    const h = openHarness();
    h.store.selectItem(hostA);
    receiveUpdate(h.store, {
      connectionId: connection,
      parts: [{ kind: "data-hall-list", added: [], removed: [hall], changed: [] }],
    });
    expect(h.store.currentDataHall.value).toBeNull();
    expect(h.store.displayed.value).toBeNull();
    expect(h.store.selection.value).toEqual({ kind: "none" });
    expect(h.store.hallSelectorOpen.value).toBe(true);
    expect(h.store.removedDataHallMessage.value?.text).toBe(
      "The data hall region-1 (Lab) is no longer available.",
    );
    expect(h.events.at(-1)).toEqual({ kind: "closed", dataHallId: hall });

    h.store.dismissRemovedDataHallMessage();
    expect(h.store.removedDataHallMessage.value).toBeNull();
  });

  it("closes on a reloaded list without the Data_Hall and on a 404", () => {
    const h = openHarness();
    const response = listResponse();
    receiveList(h.store, {
      ...response,
      dataHalls: response.dataHalls.filter((s) => s.id !== hall),
    });
    expect(h.store.currentDataHall.value).toBeNull();
    expect(h.store.removedDataHallMessage.value?.dataHallId).toBe(hall);

    h.store.openDataHall(otherHall);
    h.store.reportDataHallRemoved(otherHall);
    expect(h.store.currentDataHall.value).toBeNull();
    expect(h.store.removedDataHallMessage.value?.text).toBe(
      "The data hall region-2 (Lab) is no longer available.",
    );
  });

  it("names a Data_Hall without a known summary by its identifier", () => {
    expect(removedDataHallText(hall)).toBe("The data hall c1:region-1 is no longer available.");
  });
});

// ---- The Filter (hall-polish tasks.md, task 20.7; Requirement 14, criteria 3, 5, 7, 8, 9) ------

/** A Filter on the Health_State Critical only, which hostA matches and hostB does not. */
function criticalOnly(): Filter {
  const filter = emptyFilter();
  filter.health.add("Critical");
  return filter;
}

/** The Equipment items that Tab visits from no focus, in order. */
function tabOrder(state: NonNullable<AppStore["displayed"]["value"]>): HallFocusTarget[] {
  const order: HallFocusTarget[] = [];
  let current: HallFocusTarget | null = null;
  for (;;) {
    const result = tabInHall(state, current, null);
    if (result.kind === "leave") return order;
    order.push(result.target);
    current = result.target;
  }
}

describe("the Filter in the store (hall-polish Req 14.3, 14.5, 14.7, 14.8, 14.9)", () => {
  it("dims the non-matching items, counts the matches, and marks the Racks with a match", () => {
    const h = openHarness();
    h.store.setFilter(criticalOnly());
    const dimming = h.store.dimming.value;
    expect(dimming.active).toBe(true);
    expect([...dimming.dimmed]).toEqual([hostB]);
    expect(dimming.matching).toBe(1);
    expect([...dimming.matchingRacks]).toEqual(["rack-1"]);

    // The Overview_Map marks the Rack with a matching item (Req 14.7) and no other.
    const state = h.store.displayed.value;
    if (state === null) throw new Error("no state");
    const geometry = placeHall(state.layout);
    const registry = buildAppearanceRegistry([COMPUTE_CLIENT_PART]).registry;
    const none = new Set<RackId>();
    const cells = (racks: ReadonlySet<RackId>) =>
      overviewCells(state, geometry, [], registry, none, none, none, racks).map((c) => c.matched);
    expect(cells(dimming.matchingRacks)).toEqual([true]);

    // A Filter that nothing matches dims every item and marks no Rack (Req 14.3).
    const healthy = emptyFilter();
    healthy.health.add("Healthy");
    h.store.setFilter(healthy);
    expect(h.store.dimming.value.matching).toBe(0);
    expect(h.store.dimming.value.matchingRacks.size).toBe(0);
    expect(cells(h.store.dimming.value.matchingRacks)).toEqual([false]);

    h.store.clearFilter();
    expect(h.store.dimming.value.active).toBe(false);
    expect(h.store.dimming.value.dimmed.size).toBe(0);
  });

  it("keeps a Dimmed_Item selectable by pointer, keyboard, and search (Req 14.5)", () => {
    const h = openHarness();
    const state = h.store.displayed.value;
    if (state === null) throw new Error("no state");
    const geometry = placeHall(state.layout);
    const tabBefore = tabOrder(state);
    h.store.setFilter(criticalOnly());
    expect(h.store.dimming.value.dimmed.has(hostB)).toBe(true);

    // Pointer: a ray at hostB's Front_Panel picks the dimmed item.
    const front = geometry.equipment.get(hostB)?.frontFace;
    if (front === undefined) throw new Error("hostB is not placed");
    const camera = add3(front.center, scale3(front.normal, 0.6));
    const hit = pickRay(
      geometry,
      state,
      rayThrough(camera, front.center),
      camera,
      { components: new Set(), links: new Map() },
      {
        viewProjection: perspectiveViewProjection(camera, scale3(front.normal, -1)),
        width: 1920,
        height: 1080,
      },
    );
    expect(hit).toMatchObject({ kind: "equipment", entityKey: hostB });
    if (hit?.kind !== "equipment") throw new Error("no Equipment hit");
    h.store.selectItem(hit.entityKey);
    expect(h.store.selection.value).toEqual({ kind: "item", key: hostB });
    h.store.clearSelection();

    // Keyboard: Tab visits the dimmed item, in the same order as without the Filter.
    const tabAfter = tabOrder(state);
    expect(tabAfter).toEqual(tabBefore);
    const tabbed = tabAfter.find((t) => t.entityKey === hostB);
    expect(tabbed).toBeDefined();
    h.store.selectItem(tabbed?.entityKey ?? hostA);
    expect(h.store.selection.value).toEqual({ kind: "item", key: hostB });
    h.store.clearSelection();

    // Search: the result of the dimmed item routes to its panel and selects it.
    const route = routeSearchResult(
      {
        category: "entity",
        key: hostB,
        kind: k("Server"),
        name: "host-b",
        providerId: hostB as string as ProviderId,
        dataHall: hall,
        searchFields: {},
        row: "row-1" as RowId,
        rack: "rack-1" as RackId,
        slots: [2, 2],
      },
      h.store.declarations.value,
      hall,
    );
    expect(route).toMatchObject({ kind: "panel", equipment: hostB, select: hostB });
    if (route.kind !== "panel") throw new Error("not a panel route");
    h.store.selectItem(route.select);
    expect(h.store.selection.value).toEqual({ kind: "item", key: hostB });
    // Selecting changes no Dimmed_Item.
    expect([...h.store.dimming.value.dimmed]).toEqual([hostB]);

    // The Next_Issue_Control keeps its order: hostA (Critical), then the dimmed hostB (Degraded).
    expect(h.store.nextIssue(geometry)?.entityKey).toBe(hostA);
    expect(h.store.nextIssue(geometry)?.entityKey).toBe(hostB);
  });

  it("applies the Filter to the changed items at a change set (Req 14.8)", () => {
    const h = openHarness();
    h.store.setFilter(criticalOnly());
    expect(h.store.dimming.value.matching).toBe(1);
    receiveUpdate(
      h.store,
      hallPart([
        {
          change: "equipment-health",
          entityKey: hostB,
          health: { state: "Critical", reason: { inputs: [] } },
        },
      ]),
    );
    expect(h.store.dimming.value.dimmed.size).toBe(0);
    expect(h.store.dimming.value.matching).toBe(2);
    receiveUpdate(
      h.store,
      hallPart([{ change: "equipment-health", entityKey: hostA, health: { state: "Healthy" } }]),
    );
    expect([...h.store.dimming.value.dimmed]).toEqual([hostA]);
    expect(h.store.dimming.value.matching).toBe(1);
  });

  it("clears the Filter when another Data_Hall opens (Req 14.9)", () => {
    const h = openHarness();
    h.store.setFilter(criticalOnly());
    expect(h.store.dimming.value.active).toBe(true);
    h.store.openDataHall(otherHall);
    expect(h.store.filter.value.health.size).toBe(0);
    expect(h.store.dimming.value.active).toBe(false);
    expect(h.store.dimming.value.dimmed.size).toBe(0);
    expect(h.store.dimming.value.matching).toBe(0);
  });
});
