// @vitest-environment happy-dom
// An integration test of the whole Rackwalk_Client (hall-view tasks.md, task 17.2): `bootstrap`
// with the null renderer, a fake `fetch`, and a fake State_Sync socket that serve a generated
// Layout and state. The client starts up, opens the Data_Hall from the Hall_Selector (Req 1.7,
// 1.8, 6.12), and receives one State_Sync update that turns one Equipment item Critical and
// removes the entity of the Selected_Item. The test then checks the store's displayed state
// (Req 6.1), the Critical notification (Req 3.12), the cleared selection (Req 5.14), and the
// Overlay_Panels that show them.
//
// The update's `hall` part is the test-only diff between the Layout and state before and after
// the change (`state-diff.ts`), and its `critical-equipment` part is the one that the backend
// sends for the Equipment item that turned Critical.
import {
  COMPUTE_KINDS,
  type CriticalEquipmentPart,
  type DataHallListResponse,
  type EntityKey,
  HALL_DATA_ROUTES,
  type KindName,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  type RackId,
  type RowId,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import fc from "fast-check";
import { act } from "preact/test-utils";
import { describe, expect, it } from "vitest";
import {
  type BootstrapDeps,
  type BootstrapElements,
  bootstrap,
  createNullRenderer,
  type RackwalkClient,
} from "../src/app/bootstrap.js";
import {
  CHARACTER_MEASURE,
  cutToOneLine,
  kindLabel,
  NAME_LINE_BUDGET,
  summaryCountLabel,
} from "../src/overlays/overlay-text.js";
import { shortRackName, shortRowName } from "../src/render-model/short-names.js";
import { zoneLabel } from "../src/render-model/zone-label.js";
import { NO_SELECTION } from "../src/selection/selection.js";
import { fromLayoutAndState } from "../src/state/displayed-state.js";
import { arbPublicDeclarations, type PublicDeclarationSet } from "./support/arb/declarations.js";
import {
  addEntity,
  buildLayoutAndState,
  CONNECTION_ID,
  type Gen,
  genHallModel,
  pick,
  REGION_NAME,
} from "./support/arb/hall-state.js";
import { removeItems } from "./support/arb/state-sequence.js";
import { at, fakeFetch, fakeWebSocketCtor, flush } from "./support/fake-transport.js";
import { accessDeps, sessionInfo, sessionRouteResponse } from "./support/session-info.js";
import { comparable } from "./support/state-compare.js";
import { diffLayoutAndState } from "./support/state-diff.js";

const BASE_URL = "http://rackwalk.test";
const CONNECTION_NAME = "Lab";

// ---- The scenario -------------------------------------------------------------------------------

interface Scenario {
  set: PublicDeclarationSet;
  /** The Layout and state that the fake backend serves. */
  before: LayoutAndState;
  /** The Layout and state after the update. */
  after: LayoutAndState;
  /** The entity whose Equipment item is the Selected_Item, removed by the update. */
  selected: EntityKey;
  /** The entity whose Equipment item the update turns Critical. */
  critical: EntityKey;
}

/**
 * A generated Data_Hall with at least two Equipment items, one of which is not Critical; the
 * update removes the other and turns that one Critical.
 */
function genScenario(g: Gen, set: PublicDeclarationSet): Scenario {
  const model = genHallModel(g, set, { maxPerKind: 3 });
  const hostKind = set.structure.entityKinds.find((kind) => kind.name === COMPUTE_KINDS.host);
  if (hostKind === undefined) throw new Error("The declaration set has no Host kind.");
  const placed = () => model.entities.filter((entity) => entity.zone !== undefined);
  while (placed().length < 2) addEntity(g, set, model, hostKind);

  const selected = pick(g, placed());
  const critical = pick(
    g,
    placed().filter((entity) => entity !== selected),
  );
  // Neither the entity nor a Component of it is faulty yet, so its Equipment item is not Critical.
  critical.status = "ok";
  for (const component of model.components) {
    if (component.entity === critical.providerId) component.status = "ok";
  }
  const before = buildLayoutAndState(set, model);

  const next = structuredClone(model);
  removeItems(next, new Set([selected.providerId]));
  const turned = next.entities.find((entity) => entity.providerId === critical.providerId);
  if (turned === undefined) throw new Error("The Critical entity was removed.");
  turned.status = "fault";
  const after = buildLayoutAndState(set, next);

  const keyOf = (providerId: string) => `${model.connectionId}:${providerId}` as EntityKey;
  return {
    set,
    before,
    after,
    selected: keyOf(selected.providerId),
    critical: keyOf(critical.providerId),
  };
}

const arbScenario: fc.Arbitrary<Scenario> = arbPublicDeclarations({ maxExtensions: 2 }).chain(
  (set) => fc.gen().map((g) => genScenario(g, set)),
);

/** The Rack and the Equipment_Kind of the entity's Equipment item in the state. */
function placementOf(
  state: LayoutAndState,
  entity: EntityKey,
): { row: RowId; rack: RackId; equipmentKind: KindName; firstSlot: number; slotSpan: number } {
  for (const row of state.dataHall.rows) {
    for (const rack of row.racks) {
      const placement = rack.placements.find((p) => p.entityKey === entity);
      if (placement !== undefined) {
        return {
          row: row.id,
          rack: rack.id,
          equipmentKind: placement.equipmentKind,
          firstSlot: placement.firstSlot,
          slotSpan: placement.slotSpan,
        };
      }
    }
  }
  throw new Error(`${entity} has no Equipment item.`);
}

/** The `critical-equipment` part that the backend sends for the Equipment item of `critical`. */
function criticalPart(s: Scenario): CriticalEquipmentPart {
  const { rack, equipmentKind } = placementOf(s.after, s.critical);
  const entity = s.after.entities.find((e) => e.key === s.critical);
  const reason = s.after.health.equipment[s.critical]?.reason;
  if (entity === undefined || reason === undefined) throw new Error("No Critical reason.");
  return {
    kind: "critical-equipment",
    dataHall: s.after.dataHall.id,
    equipmentKind,
    entityName: entity.name,
    rack,
    reason,
  };
}

function listResponse(s: Scenario): DataHallListResponse {
  return {
    dataHalls: [
      {
        id: s.before.dataHall.id,
        regionName: REGION_NAME,
        connectionId: CONNECTION_ID,
        connectionName: CONNECTION_NAME,
        health: s.before.health.dataHall.state,
      },
    ],
    extensions: [...s.set.declarations],
  };
}

// ---- The page and the client --------------------------------------------------------------------

function pageElements(): BootstrapElements {
  const hallRegion = document.createElement("main");
  const canvas = document.createElement("canvas");
  const panelHost = document.createElement("div");
  const overlayHost = document.createElement("div");
  hallRegion.append(canvas, panelHost);
  document.body.append(hallRegion, overlayHost);
  return { hallRegion, canvas, panelHost, overlayHost };
}

function ack(dataHalls: readonly string[]): string {
  return JSON.stringify({ type: OPEN_DATA_HALLS_ACK_TYPE, dataHalls });
}

/** The overlay section labelled by the heading with the id. */
function section(root: ParentNode, headingId: string): Element | null {
  return root.querySelector(`section[aria-labelledby="${headingId}"]`);
}

async function runScenario(s: Scenario): Promise<void> {
  const hallId = s.before.dataHall.id;
  const info = sessionInfo();
  const sockets = fakeWebSocketCtor();
  const transport = fakeFetch((url) => {
    const session = sessionRouteResponse(url, info);
    if (session !== undefined) return session;
    if (url.pathname === HALL_DATA_ROUTES.dataHallList) {
      return { status: 200, body: listResponse(s) };
    }
    if (url.pathname === layoutAndStatePath(hallId)) return { status: 200, body: s.before };
    return { status: 404 };
  });
  const elements = pageElements();
  const deps: BootstrapDeps = {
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
    navigationClock: { now: () => 0, requestFrame: () => 0, cancelFrame: () => {} },
    prefersReducedMotion: () => false,
    ...accessDeps(info),
  };

  let client: RackwalkClient | undefined;
  act(() => {
    const result = bootstrap(deps);
    if (result.kind === "started") client = result.client;
  });
  if (client === undefined) throw new Error("The client did not start.");
  const { store } = client;
  const overlays = elements.overlayHost;

  try {
    // Startup: the socket opens with no Data_Hall open, and the list arrives (Req 1.7).
    const socket = at(sockets.sockets, 0, "socket");
    socket.fireOpen();
    await act(async () => {
      socket.fireMessage(ack([]));
      await flush();
    });
    expect(store.dataHallList.value?.dataHalls.has(hallId)).toBe(true);
    expect(store.connected.value).toBe(true);

    // Open the Data_Hall from the Hall_Selector (Req 1.8, 6.12).
    const open = [...overlays.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(REGION_NAME),
    );
    if (open === undefined) throw new Error("The Hall_Selector lists no button for the hall.");
    act(() => open.click());
    expect(store.currentDataHall.value).toBe(hallId);
    expect(socket.sentOpenSets()).toEqual([[], [hallId]]);
    await act(async () => {
      socket.fireMessage(ack([hallId]));
      await flush();
    });
    expect(transport.requests).toContain(`${BASE_URL}${layoutAndStatePath(hallId)}`);
    const loaded = store.displayed.value;
    if (loaded === null) throw new Error("The Layout and state did not load.");
    expect(comparable(loaded)).toEqual(comparable(fromLayoutAndState(s.before)));
    expect(store.displayed.value?.health.equipment[s.critical]?.state).not.toBe("Critical");
    expect(client.navigation.geometry?.dataHallId).toBe(hallId);
    // The Hall_Selector opens it with the Arrival_Transition (hall-polish Req 10.6), whose frames
    // this clock never runs; Pointer_Look_Mode ends it at the Hall_Entrance (Req 10.7).
    const { navigation } = client;
    expect(navigation.arriving).toBe(true);
    act(() => {
      navigation.beginLook();
      navigation.endLook();
    });
    expect(navigation.arriving).toBe(false);
    expect(navigation.pose).toEqual(navigation.geometry?.entrance);

    // Select the Equipment item that the update removes.
    act(() => store.selectItem(s.selected));
    expect(store.selection.value).toEqual({ kind: "item", key: s.selected });
    expect(section(overlays, "rw-association-panel-heading")).not.toBeNull();

    // The update: the `hall` part and the Critical notification.
    const update: StateSyncUpdate = {
      connectionId: CONNECTION_ID,
      parts: [diffLayoutAndState(s.before, s.after), criticalPart(s)],
    };
    await act(async () => {
      socket.fireMessage(JSON.stringify(update));
      await flush();
    });

    // The store holds the session's one displayed state, advanced by the update (Req 6.1).
    const shown = store.displayed.value;
    if (shown === null) throw new Error("The displayed state was dropped.");
    expect(comparable(shown)).toEqual(comparable(fromLayoutAndState(s.after)));
    expect(shown).toBe(client.session.displayedState());
    expect(shown).toBe(loaded);
    expect(shown.health.equipment[s.critical]?.state).toBe("Critical");
    expect(shown.health.equipment[s.selected]).toBeUndefined();
    expect(store.currentDataHall.value).toBe(hallId);

    // The removed Selected_Item is cleared with every Association_Highlight (Req 5.14).
    expect(store.selection.value).toEqual(NO_SELECTION);
    expect(store.associations.value.groups).toEqual([]);
    expect(store.associations.value.highlighted.size).toBe(0);
    expect(section(overlays, "rw-association-panel-heading")).toBeNull();

    // One notification names the Equipment_Kind, the entity, the Data_Hall, and the Rack (Req 3.12).
    const part = criticalPart(s);
    expect(store.notifications.value).toEqual([
      {
        kind: "critical-equipment",
        id: expect.any(String),
        connectionId: CONNECTION_ID,
        equipmentKind: part.equipmentKind,
        entityName: part.entityName,
        dataHall: {
          id: hallId,
          listed: true,
          regionName: REGION_NAME,
          connectionName: CONNECTION_NAME,
        },
        rack: part.rack,
        reason: part.reason,
      },
    ]);
    const center = section(overlays, "rw-notification-center-heading");
    expect(center?.querySelectorAll("li")).toHaveLength(1);
    // The body (hall-polish Req 11.8): the kind and the name, cut to one line, and the
    // Short_Row_Name, Short_Rack_Name, and Rack_Slot of the open Data_Hall's Equipment item.
    const kind = kindLabel(part.equipmentKind);
    const name = cutToOneLine(
      part.entityName,
      NAME_LINE_BUDGET - CHARACTER_MEASURE(`${kind} `),
      CHARACTER_MEASURE,
    );
    const where = placementOf(s.after, s.critical);
    const last = where.firstSlot + where.slotSpan - 1;
    const slots =
      where.slotSpan <= 1 ? `slot ${where.firstSlot}` : `slots ${where.firstSlot}–${last}`;
    expect(center?.textContent).toContain(`Critical${kind} ${name}`);
    // The Zone_Label of the Row beside the Short_Row_Name (hall-polish Req 41.6).
    const zone = zoneLabel(
      s.after.dataHall.regionName,
      s.after.dataHall.rows.find((r) => r.id === where.row)?.availabilityZone ?? null,
    );
    expect(center?.textContent).toContain(
      `Row ${shortRowName(where.row, hallId)} (${zone}), Rack ${shortRackName(part.rack, hallId)}, ` +
        `${slots}, ${REGION_NAME} (${CONNECTION_NAME})`,
    );

    // The Health_Summary counts the Critical Equipment items of the kind after the update (Req 6.1).
    const criticalOf = (ls: LayoutAndState): number =>
      ls.dataHall.rows
        .flatMap((row) => row.racks.flatMap((rack) => rack.placements))
        .filter(
          (p) =>
            p.equipmentKind === part.equipmentKind &&
            ls.health.equipment[p.entityKey]?.state === "Critical",
        ).length;
    const criticalOfKind = criticalOf(s.after);
    const summary = section(overlays, "rw-health-summary-heading");
    const label = summaryCountLabel(part.equipmentKind, "Critical", criticalOfKind);
    // Right after the update, a count that the update changed is marked for 3 seconds and its
    // accessible name ends in ", changed" (hall-polish Req 16.6); an unchanged count is not marked.
    const changed = criticalOfKind !== criticalOf(s.before);
    const countLabel = changed ? `${label}, changed` : label;
    expect(summary?.querySelector(`button[aria-label="${countLabel}"]`)).not.toBeNull();
  } finally {
    act(() => client?.dispose());
    document.body.replaceChildren();
    document.head.replaceChildren();
  }
}

// 25 scenarios each mount and dispose the whole client in jsdom; under the parallel load of
// `npm test` that takes longer than Vitest's default 5-second test timeout.
const TEST_TIMEOUT_MS = 120_000;

describe("the Rackwalk_Client", () => {
  it(
    "opens a generated Data_Hall and shows an update that turns Equipment Critical and removes the selected item (Req 1.7, 1.8, 3.12, 5.14, 6.1, 6.12)",
    async () => {
      await fc.assert(fc.asyncProperty(arbScenario, runScenario), { numRuns: 25 });
    },
    TEST_TIMEOUT_MS,
  );
});
