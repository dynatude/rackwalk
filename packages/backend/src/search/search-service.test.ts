// Unit tests of the Search_Service (tasks.md, task 16.2; design.md, "HallDataService and
// Search_Service"; Req 8.15, 8.24, 9.22), with the order and the paging that hall-view adds
// (hall-view tasks.md, task 1.2; hall-view Req 2.6, 2.10, 2.11).
import {
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EntityKey,
  type Inventory,
  type ProviderOrder,
  SEARCH_PAGE_SIZE,
  type SearchCursor,
  type SearchRecord,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import {
  CONNECTION,
  ck,
  component,
  ek,
  entity,
  hallComponents,
  hallEntities,
  hallLinks,
  host,
  inventoryOf,
  NOW,
  REFRESH_INTERVAL,
  vm,
  worldOf,
} from "../../test/support/sync-hall.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { diff } from "../sync/diff.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { foldForSearch, SearchService } from "./search-service.js";

const ORDER_1: ProviderOrder = { basis: "sequence", value: 10 };
const ORDER_2: ProviderOrder = { basis: "sequence", value: 20 };
const ORDER_3: ProviderOrder = { basis: "sequence", value: 30 };

const HALL_1 = dataHallId(CONNECTION, "region-1");
const HALL_2 = dataHallId(CONNECTION, "region-2");

/** The hall of `sync-hall.ts` with search-field values on a1, s1, p1, and i1. */
function searchEntities(): Entity[] {
  return hallEntities().map((item) => {
    if (item.key === ek("a1")) {
      return {
        ...item,
        name: "Edge Appliance",
        fields: { model: "X1-Model", serial: "SN-ABC-123", managementAddress: "10.0.0.5" },
      };
    }
    if (item.key === ek("s1")) {
      return { ...item, name: "Segment One", fields: { segmentNumber: 1200 } };
    }
    if (item.key === ek("h1")) {
      return { ...item, name: "Straße-Host" };
    }
    return item;
  });
}

function searchComponents(): Component[] {
  return hallComponents().map((item) => {
    if (item.key === ck("p1")) {
      return { ...item, fields: { mac: "AA:BB:CC:00:11:22", portState: "up" } };
    }
    if (item.key === ck("i1")) {
      return { ...item, fields: { address: "192.168.7.9", connection: "connected" } };
    }
    return item;
  });
}

function searchInventory(): Inventory {
  return inventoryOf(searchEntities(), searchComponents(), hallLinks());
}

function first(): WorldState {
  return applyRefresh(worldOf(), { inventory: searchInventory(), order: ORDER_1 }, NOW);
}

function loaded(state: WorldState): SearchService {
  const service = new SearchService(state.settings.registry);
  service.load(state);
  return service;
}

function sorted(records: readonly SearchRecord[]): SearchRecord[] {
  const id = (record: SearchRecord): string => `${record.category}|${record.key}`;
  return [...records].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
}

function keysOf(records: readonly SearchRecord[]): string[] {
  return records.map(({ key }) => key).sort();
}

/** The Row, Rack, and Rack_Slots of the entity's Equipment in the state's Layout. */
function placementOf(
  state: WorldState,
  key: EntityKey,
): { row: string; rack: string; slots: [number, number] } | undefined {
  for (const hall of state.layout.dataHalls) {
    for (const row of hall.rows) {
      for (const rack of row.racks) {
        const placement = rack.placements.find(({ entityKey }) => entityKey === key);
        if (placement !== undefined) {
          return {
            row: row.id,
            rack: rack.id,
            slots: [placement.firstSlot, placement.firstSlot + placement.slotSpan - 1],
          };
        }
      }
    }
  }
  return undefined;
}

/** Every match of the term, in order, gathered page by page through the cursors. */
function allMatches(
  service: SearchService,
  term: string,
  currentDataHall?: DataHallId,
): SearchRecord[] {
  const results: SearchRecord[] = [];
  let after: SearchCursor | undefined;
  for (;;) {
    const page = service.searchPage({ term, currentDataHall, after });
    expect(page.results.length).toBeLessThanOrEqual(SEARCH_PAGE_SIZE);
    results.push(...page.results);
    if (page.nextCursor === undefined) {
      expect(results).toHaveLength(page.total);
      return results;
    }
    after = page.nextCursor;
  }
}

function recordOf(service: SearchService, key: string): SearchRecord | undefined {
  return service.records().find((record) => record.key === key);
}

describe("SearchService index", () => {
  it("holds one record per entity and Component with kind, name, identifier, and Data_Hall (Req 8.15, 8.24)", () => {
    const state = first();
    const service = loaded(state);

    const records = service.records();
    expect(keysOf(records.filter((r) => r.category === "entity"))).toEqual(
      searchEntities()
        .map(({ key }) => key)
        .sort(),
    );
    expect(keysOf(records.filter((r) => r.category === "component"))).toEqual(
      searchComponents()
        .map(({ key }) => key)
        .sort(),
    );
    // Links are not indexed.
    expect(records.some((record) => record.key === (ek("c1") as string))).toBe(false);

    expect(recordOf(service, ek("v4"))).toMatchObject({
      category: "entity",
      kind: COMPUTE_KINDS.vm,
      name: "v4",
      providerId: "v4",
      dataHall: HALL_2,
    });
  });

  it("gives an entity with Equipment its Row, Rack, and Rack_Slots, and one without Equipment none", () => {
    const state = first();
    const service = loaded(state);

    for (const key of [ek("h1"), ek("v1"), ek("a1"), ek("v4")]) {
      const expected = placementOf(state, key);
      expect(expected).toBeDefined();
      expect(recordOf(service, key)).toMatchObject({ ...expected });
    }
    const segment = recordOf(service, ek("s1"));
    expect(segment).toMatchObject({ kind: FIXTURE_KINDS.segment, dataHall: HALL_1 });
    expect(segment).not.toHaveProperty("row");
    expect(segment).not.toHaveProperty("rack");
    expect(segment).not.toHaveProperty("slots");
  });

  it("gives a Component its entity key, Panel_Face, and Data_Hall (Req 8.24)", () => {
    const service = loaded(first());

    expect(recordOf(service, ck("p1"))).toEqual({
      category: "component",
      key: ck("p1"),
      kind: FIXTURE_KINDS.port,
      name: "p1",
      providerId: "p1",
      dataHall: HALL_1,
      entityKey: ek("h1"),
      entityName: "Straße-Host",
      panelFace: "rear",
      searchFields: { mac: "AA:BB:CC:00:11:22" },
    });
    expect(recordOf(service, ck("i1"))).toMatchObject({
      entityKey: ek("v1"),
      entityName: "v1",
      panelFace: "front",
      searchFields: { address: "192.168.7.9" },
    });
  });

  it("carries only the values of the declared search fields (Req 9.22)", () => {
    const service = loaded(first());

    expect(recordOf(service, ek("a1"))?.searchFields).toEqual({
      serial: "SN-ABC-123",
      managementAddress: "10.0.0.5",
    });
    expect(recordOf(service, ek("s1"))?.searchFields).toEqual({ segmentNumber: 1200 });
    // The Compute_Extension's one search field is `tags`, which v1 does not report.
    expect(recordOf(service, ek("v1"))?.searchFields).toEqual({});
  });
});

describe("SearchService.searchPage matching", () => {
  const service = loaded(first());
  const found = (term: string): string[] => keysOf(allMatches(service, term));

  it("matches the name, the identifier, and the search-field values by containment", () => {
    expect(found("Edge Appl")).toEqual([ek("a1")]);
    expect(found("v4")).toEqual([ek("v4")]);
    expect(found("abc-12")).toEqual([ek("a1")]);
    expect(found("10.0.0")).toEqual([ek("a1")]);
    expect(found("cc:00")).toEqual([ck("p1")]);
    expect(found("168.7")).toEqual([ck("i1")]);
    // A number matches through its text.
    expect(found("120")).toEqual([ek("s1")]);
    // The identifier, not the key, which holds the Cloud_Connection's identifier.
    expect(found(CONNECTION)).toEqual([]);
  });

  it("does not match fields that are not search fields", () => {
    expect(found("X1-Model")).toEqual([]);
    expect(found("connected")).toEqual([]);
    expect(found("up")).toEqual([]);
  });

  it("compares case-insensitively, with full case mappings", () => {
    expect(found("EDGE APPLIANCE")).toEqual([ek("a1")]);
    expect(found("sn-abc-123")).toEqual([ek("a1")]);
    expect(found("aa:bb")).toEqual([ck("p1")]);
    expect(found("STRASSE")).toEqual([ek("h1")]);
    expect(found("straße-host")).toEqual([ek("h1")]);
  });

  it("trims the term and matches nothing for an empty or white-space term", () => {
    expect(found("  Edge  ")).toEqual([ek("a1")]);
    expect(found("")).toEqual([]);
    expect(found(" \t ")).toEqual([]);
  });

  it("finds a term in several Data_Halls", () => {
    expect(found("h")).toEqual([ek("h1"), ek("h2"), ek("h3")].sort());
  });
});

describe("SearchService.searchPage order and paging (hall-view Req 2.6, 2.10, 2.11)", () => {
  function serviceOf(entities: readonly Entity[], components: readonly Component[] = []) {
    const state = applyRefresh(
      worldOf(),
      { inventory: inventoryOf(entities, components), order: ORDER_1 },
      NOW,
    );
    return loaded(state);
  }

  const named = (item: Entity, name: string): Entity => ({ ...item, name });

  /**
   * "web" in both Data_Halls, by name and through the appliance's search field `serial`, a Host
   * and a Component that tie on folded name and identifier, and two names that only contain it.
   */
  function orderService(): SearchService {
    return serviceOf(
      [
        named(host("x1"), "web"),
        named(host("x2"), "web-02"),
        named(host("x3", "region-2"), "WEB"),
        named(host("x4", "region-2"), "a-web"),
        named(host("x5", "region-2"), "web"),
        { ...entity(FIXTURE_KINDS.appliance, "y1"), name: "zzz", fields: { serial: "Web" } },
      ],
      [{ ...component(FIXTURE_KINDS.port, "x1", "x1"), name: "Web" }],
    );
  }

  const tiedX1 = [ek("x1") as string, ck("x1") as string].sort();

  it("puts equal texts first, then the current Data_Hall, then name, identifier, and key", () => {
    const service = orderService();

    expect(allMatches(service, " Web\t", HALL_2).map(({ key }) => key as string)).toEqual([
      ek("x3"),
      ek("x5"),
      ...tiedX1,
      ek("y1"),
      ek("x4"),
      ek("x2"),
    ]);
    expect(allMatches(service, "WEB").map(({ key }) => key as string)).toEqual([
      ...tiedX1,
      ek("x3"),
      ek("x5"),
      ek("y1"),
      ek("x4"),
      ek("x2"),
    ]);
  });

  it("counts every match and gives no cursor when the page holds them all", () => {
    const page = orderService().searchPage({ term: "web", currentDataHall: HALL_1 });

    expect(page.total).toBe(7);
    expect(page.results).toHaveLength(7);
    expect(page).not.toHaveProperty("nextCursor");
    expect(orderService().searchPage({ term: "  " })).toEqual({ results: [], total: 0 });
  });

  const nodes = Array.from({ length: 250 }, (_, i) => host(`node-${String(i).padStart(3, "0")}`));

  it("pages 100 results at a time after the cursor of the previous page", () => {
    const service = serviceOf(nodes);

    const first = service.searchPage({ term: "NODE" });
    expect(first.total).toBe(250);
    expect(first.results.map(({ name }) => name)).toEqual(
      nodes.slice(0, SEARCH_PAGE_SIZE).map(({ name }) => name),
    );
    expect(first.nextCursor).toEqual({
      equalsTerm: false,
      inCurrentDataHall: false,
      name: "node-099",
      providerId: "node-099",
      key: ek("node-099"),
    });

    const second = service.searchPage({ term: "NODE", after: first.nextCursor });
    expect(second.total).toBe(250);
    expect(second.results.map(({ name }) => name)).toEqual(
      nodes.slice(100, 200).map(({ name }) => name),
    );
    const third = service.searchPage({ term: "NODE", after: second.nextCursor });
    expect(third.results.map(({ name }) => name)).toEqual(nodes.slice(200).map(({ name }) => name));
    expect(third).not.toHaveProperty("nextCursor");
    expect(third.total).toBe(250);
  });

  it("gives no cursor when exactly one page of matches remains", () => {
    const page = serviceOf(nodes).searchPage({ term: "node-0" });

    expect(page.total).toBe(SEARCH_PAGE_SIZE);
    expect(page.results).toHaveLength(SEARCH_PAGE_SIZE);
    expect(page).not.toHaveProperty("nextCursor");
  });
});

describe("SearchService tags of Hosts and VMs (hall-polish Req 25.7; decisions item 13)", () => {
  const tagged = (item: Entity, tags: string[]): Entity => ({
    ...item,
    fields: { ...item.fields, tags },
  });

  function tagService(): SearchService {
    const state = applyRefresh(
      worldOf(),
      {
        inventory: inventoryOf([
          tagged(host("t-host"), ["env=dev", "team=infra"]),
          tagged(vm("t-web", "t-host"), ["env=prod", "team=web"]),
          tagged(vm("t-db", "t-host"), []),
        ]),
        order: ORDER_1,
      },
      NOW,
    );
    return loaded(state);
  }

  it("finds a VM by one of its tags", () => {
    const service = tagService();
    expect(keysOf(allMatches(service, "env=prod"))).toEqual([ek("t-web")]);
    expect(keysOf(allMatches(service, "ENV=PROD"))).toEqual([ek("t-web")]);
    expect(recordOf(service, ek("t-web"))?.searchFields).toEqual({
      tags: ["env=prod", "team=web"],
    });
  });

  it("finds Hosts and VMs by a tag name, and none by a tag that nothing carries", () => {
    const service = tagService();
    expect(keysOf(allMatches(service, "team="))).toEqual([ek("t-host"), ek("t-web")].sort());
    expect(keysOf(allMatches(service, "env=dev"))).toEqual([ek("t-host")]);
    expect(allMatches(service, "env=test")).toEqual([]);
  });
});

describe("foldForSearch", () => {
  it("is locale-independent and folds the final sigma", () => {
    expect(foldForSearch("İ")).toBe("i\u0307");
    expect(foldForSearch("I")).toBe("i");
    expect(foldForSearch("ΟΔΟΣ")).toBe(foldForSearch("οδοσ"));
    expect(foldForSearch("ΟΔΟΣ").includes(foldForSearch("Σ"))).toBe(true);
    expect(foldForSearch("e\u0301")).toBe("é");
  });
});

describe("SearchService.apply", () => {
  /** The state after a step that adds, changes, removes, and moves items. */
  function changed(prev: WorldState): WorldState {
    const entities = searchEntities()
      .filter(({ key }) => key !== ek("v3"))
      .map((item) => {
        if (item.key === ek("a1")) {
          return { ...item, fields: { ...item.fields, serial: "SN-NEW-999" } };
        }
        if (item.key === ek("v1")) {
          return { ...item, name: "Renamed VM" };
        }
        if (item.key === ek("h2")) {
          // A new Availability_Zone moves h2's Host_Server to another Row.
          return entity(COMPUTE_KINDS.host, "h2", { zone: "zone-c" });
        }
        if (item.key === ek("v2")) {
          // v2 moves to the Data_Hall of region-2.
          return vm("v2", "h3", { region: "region-2" });
        }
        return item;
      });
    entities.push(host("h4"));
    const components = searchComponents()
      .filter(({ key }) => key !== ck("i1"))
      .map((item) =>
        item.key === ck("p1") ? { ...item, fields: { mac: "DD:EE:FF:00:00:01" } } : item,
      );
    components.push(component(FIXTURE_KINDS.port, "p4", "h4"));
    return applyRefresh(
      prev,
      { inventory: inventoryOf(entities, components, hallLinks()), order: ORDER_2 },
      NOW + 1_000,
    );
  }

  it("follows a step's update as a fresh index of the new state would", () => {
    const prev = first();
    const next = changed(prev);
    const service = loaded(prev);

    service.apply({ update: diff(prev, next), state: next });

    expect(sorted(service.records())).toEqual(sorted(loaded(next).records()));
    // Added.
    expect(keysOf(allMatches(service, "h4"))).toEqual([ek("h4")]);
    expect(recordOf(service, ck("p4"))).toMatchObject({ entityKey: ek("h4"), dataHall: HALL_1 });
    // Changed.
    expect(keysOf(allMatches(service, "sn-new"))).toEqual([ek("a1")]);
    expect(allMatches(service, "SN-ABC")).toEqual([]);
    expect(keysOf(allMatches(service, "renamed"))).toEqual([ek("v1")]);
    expect(keysOf(allMatches(service, "dd:ee"))).toEqual([ck("p1")]);
    // Removed.
    expect(recordOf(service, ek("v3"))).toBeUndefined();
    expect(recordOf(service, ck("i1"))).toBeUndefined();
    // Moved: h2 to another Row, v2 to another Data_Hall.
    const h2 = placementOf(next, ek("h2"));
    expect(h2?.row).not.toBe(placementOf(prev, ek("h2"))?.row);
    expect(recordOf(service, ek("h2"))).toMatchObject({ ...h2 });
    expect(recordOf(service, ek("v2"))).toMatchObject({
      dataHall: HALL_2,
      ...placementOf(next, ek("v2")),
    });
    expect(service.records().filter(({ key }) => key === (ek("v2") as string))).toHaveLength(1);
  });

  it("gives the Components of an entity renamed between two pages the new name (hall-view Req 2.6)", () => {
    const ports = Array.from({ length: 150 }, (_, i) =>
      component(FIXTURE_KINDS.port, `port-${String(i).padStart(3, "0")}`, "x1"),
    );
    const prev = applyRefresh(
      worldOf(),
      { inventory: inventoryOf([host("x1")], ports), order: ORDER_1 },
      NOW,
    );
    const service = loaded(prev);
    const entityNames = (records: readonly SearchRecord[]): string[] => [
      ...new Set(records.map((r) => (r.category === "component" ? r.entityName : "-"))),
    ];

    const firstPage = service.searchPage({ term: "port-" });
    expect(firstPage.results).toHaveLength(SEARCH_PAGE_SIZE);
    expect(entityNames(firstPage.results)).toEqual(["x1"]);

    const next = applyRefresh(
      prev,
      { inventory: inventoryOf([{ ...host("x1"), name: "Renamed Host" }], ports), order: ORDER_2 },
      NOW + 1_000,
    );
    service.apply({ update: diff(prev, next), state: next });

    const second = service.searchPage({ term: "port-", after: firstPage.nextCursor });
    expect(second.results.map(({ key }) => key)).toEqual(ports.slice(100).map(({ key }) => key));
    expect(entityNames(second.results)).toEqual(["Renamed Host"]);
    expect(sorted(service.records())).toEqual(sorted(loaded(next).records()));
    // The entity's name labels the Component's result and is not matched.
    expect(keysOf(allMatches(service, "renamed host"))).toEqual([ek("x1")]);
  });

  it("drops the records of a Data_Hall that the step removes", () => {
    const prev = first();
    const regionOne = searchEntities().filter(({ region }) => region === "region-1");
    const next = applyRefresh(
      prev,
      { inventory: inventoryOf(regionOne, searchComponents(), hallLinks()), order: ORDER_2 },
      NOW + 1_000,
    );
    const service = loaded(prev);

    service.apply({ update: diff(prev, next), state: next });

    expect(service.records().some(({ dataHall }) => dataHall === HALL_2)).toBe(false);
    expect(sorted(service.records())).toEqual(sorted(loaded(next).records()));
  });

  it("indexes the whole state at the first emission of a Cloud_Connection", () => {
    const initial = worldOf();
    const state = first();
    const service = new SearchService(state.settings.registry);

    service.apply({ update: diff(initial, state), state });

    expect(sorted(service.records())).toEqual(sorted(loaded(state).records()));
  });

  it("rejects an update of another Cloud_Connection than its state", () => {
    const state = first();
    const service = loaded(state);
    expect(() =>
      service.apply({ update: { connectionId: "other" as ConnectionId, parts: [] }, state }),
    ).toThrow(RangeError);
  });

  it("stays current through the State_Sync's sink", () => {
    const time = new FakeTime(NOW);
    const service = new SearchService(worldOf().settings.registry);
    const sync = new StateSync({
      clock: time,
      timers: time,
      storage: { saveLayout: () => {} },
      sink: (emission) => service.apply(emission),
    });
    sync.addConnection(worldOf(), {
      readOne: async () => ({ outcome: "provider-error", problem: "not used" }),
    });

    sync.applyFullRefresh(CONNECTION, { inventory: searchInventory(), order: ORDER_1 });
    expect(keysOf(allMatches(service, "edge"))).toEqual([ek("a1")]);

    const prev = sync.state(CONNECTION) as WorldState;
    const expected = changed(prev);
    time.advance(1_000);
    sync.applyFullRefresh(CONNECTION, { inventory: expected.inventory, order: ORDER_3 });
    expect(sorted(service.records())).toEqual(
      sorted(loaded(sync.state(CONNECTION) as WorldState).records()),
    );
    expect(keysOf(allMatches(service, "h4"))).toEqual([ek("h4")]);
  });
});

describe("SearchService across Cloud_Connections", () => {
  const OTHER = "conn-2" as ConnectionId;

  function otherState(): WorldState {
    const key = entityKey(OTHER, "h1");
    const inventory: Inventory = {
      connectionId: OTHER,
      regions: [{ name: "region-1" }],
      availabilityZones: [{ name: "zone-a", region: "region-1" }],
      entities: [
        {
          key,
          providerId: "h1",
          kind: COMPUTE_KINDS.host,
          name: "Other Host",
          region: "region-1",
          availabilityZone: "zone-a",
          healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: NOW }],
          fields: {},
        },
      ],
      components: [],
      links: [],
    };
    const initial = createWorldState({
      connectionId: OTHER,
      settings: worldOf().settings,
      capabilitySet: [],
      refreshInterval: REFRESH_INTERVAL,
    });
    return applyRefresh(initial, { inventory, order: ORDER_1 }, NOW);
  }

  it("keeps the Data_Halls of each Cloud_Connection apart", () => {
    const service = loaded(first());
    service.load(otherState());
    const otherHall: DataHallId = dataHallId(OTHER, "region-1");

    const results = allMatches(service, "h1");
    expect(results.map(({ dataHall }) => dataHall).sort()).toEqual([HALL_1, otherHall].sort());
    expect(results.find(({ dataHall }) => dataHall === otherHall)).toMatchObject({
      key: entityKey(OTHER, "h1"),
      name: "Other Host",
      ...placementOf(otherState(), entityKey(OTHER, "h1")),
    });

    service.removeConnection(OTHER);
    expect(keysOf(allMatches(service, "h1"))).toEqual([ek("h1")]);
    expect(service.records().every(({ dataHall }) => dataHall !== otherHall)).toBe(true);
  });

  it("reloading one Cloud_Connection leaves the other's records", () => {
    const service = loaded(first());
    service.load(otherState());
    const before = service.records().length;

    service.load(first());

    expect(service.records()).toHaveLength(before);
    expect(keysOf(allMatches(service, "other host"))).toEqual([entityKey(OTHER, "h1")]);
  });
});
