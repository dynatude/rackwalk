// Unit tests of the Search_Service (tasks.md, task 16.2; design.md, "HallDataService and
// Search_Service"; Req 8.15, 8.24, 9.22).
import {
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EntityKey,
  type Inventory,
  type ProviderOrder,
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
      panelFace: "rear",
      searchFields: { mac: "AA:BB:CC:00:11:22" },
    });
    expect(recordOf(service, ck("i1"))).toMatchObject({
      entityKey: ek("v1"),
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
    // The Compute_Extension names no search fields.
    expect(recordOf(service, ek("v1"))?.searchFields).toEqual({});
  });
});

describe("SearchService.search", () => {
  const service = loaded(first());
  const found = (term: string): string[] => keysOf(service.search(term));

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
    expect(keysOf(service.search("h4"))).toEqual([ek("h4")]);
    expect(recordOf(service, ck("p4"))).toMatchObject({ entityKey: ek("h4"), dataHall: HALL_1 });
    // Changed.
    expect(keysOf(service.search("sn-new"))).toEqual([ek("a1")]);
    expect(service.search("SN-ABC")).toEqual([]);
    expect(keysOf(service.search("renamed"))).toEqual([ek("v1")]);
    expect(keysOf(service.search("dd:ee"))).toEqual([ck("p1")]);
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
    expect(keysOf(service.search("edge"))).toEqual([ek("a1")]);

    const prev = sync.state(CONNECTION) as WorldState;
    const expected = changed(prev);
    time.advance(1_000);
    sync.applyFullRefresh(CONNECTION, { inventory: expected.inventory, order: ORDER_3 });
    expect(sorted(service.records())).toEqual(
      sorted(loaded(sync.state(CONNECTION) as WorldState).records()),
    );
    expect(keysOf(service.search("h4"))).toEqual([ek("h4")]);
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

    const results = service.search("h1");
    expect(results.map(({ dataHall }) => dataHall).sort()).toEqual([HALL_1, otherHall].sort());
    expect(results.find(({ dataHall }) => dataHall === otherHall)).toMatchObject({
      key: entityKey(OTHER, "h1"),
      name: "Other Host",
      ...placementOf(otherState(), entityKey(OTHER, "h1")),
    });

    service.removeConnection(OTHER);
    expect(keysOf(service.search("h1"))).toEqual([ek("h1")]);
    expect(service.records().every(({ dataHall }) => dataHall !== otherHall)).toBe(true);
  });

  it("reloading one Cloud_Connection leaves the other's records", () => {
    const service = loaded(first());
    service.load(otherState());
    const before = service.records().length;

    service.load(first());

    expect(service.records()).toHaveLength(before);
    expect(keysOf(service.search("other host"))).toEqual([entityKey(OTHER, "h1")]);
  });
});
