// Unit tests of the HallDataService (tasks.md, task 16.1; Req 7.1, 8.1 to 8.7, 8.19 to 8.23, 9.21).
// The hall of `test/support/sync-hall.ts` runs through a real StateSync on fake time, whose sink
// hands each emission to the service through `fanOut`, as the entry point wires them.
import { gunzipSync } from "node:zlib";
import {
  type AssociationRel,
  type CloudConnection,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type HallPart,
  hostKeyIn,
  type LayoutAndState,
  type ProviderOrder,
  type SimSettings,
  STATUS_SIGNAL,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import {
  CONNECTION,
  ck,
  component,
  DEPENDENCY,
  ek,
  entity,
  HOSTING,
  hallComponents,
  hallEntities,
  hallInventory,
  hallLinks,
  host,
  inventoryOf,
  lk,
  NOW,
  vm,
  worldOf,
} from "../../test/support/sync-hall.js";
import { SecretResolver } from "../config/secrets.js";
import { dataHallId } from "../core/keys.js";
import { buildExtensionRegistry } from "../extensions/registry.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import type { FullRefresh } from "../sync/apply-refresh.js";
import { fanOut } from "../sync/fan-out.js";
import { StateSync, type StateSyncAdapter } from "../sync/state-sync.js";
import { createWorldState } from "../sync/world-state.js";
import {
  HallDataService,
  type LayoutAndStateLookup,
  layoutAndStateOf,
  type SerializedLayoutAndState,
} from "./hall-data-service.js";

const HALL_1 = dataHallId(CONNECTION, "region-1");
const HALL_2 = dataHallId(CONNECTION, "region-2");

const order = (value: number): ProviderOrder => ({ basis: "sequence", value });

/** An adapter that the State_Sync never asks in these tests. */
const IDLE_ADAPTER: StateSyncAdapter = {
  readOne: () => Promise.reject(new Error("not used")),
};

/** The service over a StateSync that holds the hall's Cloud_Connection, named "Lab". */
function harness() {
  const { time } = fakeAdapterRuntime(NOW);
  const updates: StateSyncUpdate[] = [];
  const holder: { service?: HallDataService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: fanOut(
      (emission) => holder.service?.sink(emission),
      (emission) => updates.push(emission.update),
    ),
  });
  const service = new HallDataService({ source: sync, registry: FIXTURE_REGISTRY });
  holder.service = service;
  sync.addConnection({ ...worldOf(), connectionName: "Lab" }, IDLE_ADAPTER);
  const refresh = (inventory: FullRefresh["inventory"], value: number) =>
    sync.applyFullRefresh(CONNECTION, { inventory, order: order(value) });
  return { sync, service, updates, refresh };
}

function found(lookup: LayoutAndStateLookup): SerializedLayoutAndState {
  if (!lookup.found) {
    throw new Error("expected the Data_Hall to be found");
  }
  return lookup.response;
}

async function responseOf(service: HallDataService, id: DataHallId): Promise<LayoutAndState> {
  return JSON.parse(found(await service.layoutAndState(id, "administrator")).json.toString("utf8"));
}

const rel = (associationKind: string, holder: string, otherEnd: string): AssociationRel => ({
  associationKind: associationKind as AssociationRel["associationKind"],
  keys: [ek(holder), ek(otherEnd)],
});

function withStatus(item: Entity, value: string): Entity {
  return { ...item, healthSignals: [{ name: STATUS_SIGNAL, value, reportedAt: NOW }] };
}

// ---------------------------------------------------------------------------------------------
// A client that loads the Layout and state and applies the `hall` parts (contract `HallChange`)
// ---------------------------------------------------------------------------------------------

interface ClientHall {
  readonly hall: Map<string, Map<string, unknown>>;
  dataHallHealth: unknown;
  connectionStatus: unknown;
  capabilitySet: unknown;
  racksPerRow: number;
  readonly associations: Set<string>;
}

const TABLES = [
  "rows",
  "racks",
  "placements",
  "entities",
  "components",
  "links",
  "rowHealth",
  "rackHealth",
  "equipmentHealth",
  "itemHealth",
] as const;

function load(response: LayoutAndState): ClientHall {
  const hall = new Map(TABLES.map((table) => [table, new Map<string, unknown>()]));
  const table = (name: (typeof TABLES)[number]) => hall.get(name) as Map<string, unknown>;
  for (const { racks, ...row } of response.dataHall.rows) {
    table("rows").set(row.id, row);
    for (const { placements, ...rack } of racks) {
      table("racks").set(rack.id, { ...rack, row: row.id });
      for (const placement of placements) {
        table("placements").set(placement.entityKey, { ...placement, rack: rack.id });
      }
    }
  }
  const fill = (name: (typeof TABLES)[number], entries: Iterable<[string, unknown]>) => {
    for (const [key, value] of entries) {
      table(name).set(key, value);
    }
  };
  fill(
    "entities",
    response.entities.map((item) => [item.key, item]),
  );
  fill(
    "components",
    response.components.map((item) => [item.key, item]),
  );
  fill(
    "links",
    response.links.map((item) => [item.key, item]),
  );
  fill("rowHealth", Object.entries(response.health.rows));
  fill("rackHealth", Object.entries(response.health.racks));
  fill("equipmentHealth", Object.entries(response.health.equipment));
  fill("itemHealth", Object.entries(response.health.items));
  return {
    hall,
    dataHallHealth: response.health.dataHall,
    connectionStatus: response.connectionStatus,
    capabilitySet: response.capabilitySet,
    racksPerRow: response.racksPerRow,
    associations: new Set(response.associations.map((entry) => JSON.stringify(entry))),
  };
}

function apply(client: ClientHall, part: HallPart): void {
  const table = (name: (typeof TABLES)[number]) => client.hall.get(name) as Map<string, unknown>;
  for (const change of part.changes) {
    switch (change.change) {
      case "row":
        table("rows").set(change.row.id, change.row);
        break;
      case "row-removed":
        table("rows").delete(change.id);
        table("rowHealth").delete(change.id);
        break;
      case "rack":
        table("racks").set(change.rack.id, change.rack);
        break;
      case "rack-removed":
        table("racks").delete(change.id);
        table("rackHealth").delete(change.id);
        break;
      case "entity":
        table("entities").set(change.entity.key, change.entity);
        break;
      case "entity-removed":
        table("entities").delete(change.key);
        table("itemHealth").delete(change.key);
        break;
      case "placement":
        table("placements").set(change.placement.entityKey, change.placement);
        break;
      case "placement-removed":
        table("placements").delete(change.entityKey);
        table("equipmentHealth").delete(change.entityKey);
        break;
      case "component":
        table("components").set(change.component.key, change.component);
        break;
      case "component-removed":
        table("components").delete(change.key);
        table("itemHealth").delete(change.key);
        break;
      case "link":
        table("links").set(change.link.key, change.link);
        break;
      case "link-removed":
        table("links").delete(change.key);
        table("itemHealth").delete(change.key);
        break;
      case "data-hall-health":
        client.dataHallHealth = change.health;
        break;
      case "row-health":
        table("rowHealth").set(change.id, change.health);
        break;
      case "rack-health":
        table("rackHealth").set(change.id, change.health);
        break;
      case "equipment-health":
        table("equipmentHealth").set(change.entityKey, change.health);
        break;
      case "item-health":
        table("itemHealth").set(change.key, change.health);
        break;
      case "connection-status":
        client.connectionStatus = change.status;
        break;
      case "capability-set":
        client.capabilitySet = change.capabilitySet;
        break;
      case "racks-per-row":
        client.racksPerRow = change.racksPerRow;
        break;
    }
  }
  for (const entry of part.associations.removed) {
    client.associations.delete(JSON.stringify(entry));
  }
  for (const entry of part.associations.added) {
    client.associations.add(JSON.stringify(entry));
  }
}

/** The client's state as comparable data, each table in key order. */
function snapshot(client: ClientHall): unknown {
  return {
    tables: Object.fromEntries(
      [...client.hall].map(([name, rows]) => [
        name,
        [...rows].sort(([a], [b]) => (a < b ? -1 : 1)),
      ]),
    ),
    dataHallHealth: client.dataHallHealth,
    connectionStatus: client.connectionStatus,
    capabilitySet: client.capabilitySet,
    racksPerRow: client.racksPerRow,
    associations: [...client.associations].sort(),
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("HallDataService.dataHallList", () => {
  it("lists every Data_Hall with its fields and the public Extension parts (Req 8.1, 8.23)", () => {
    const h = harness();
    expect(h.service.dataHallList()).toEqual({
      dataHalls: [],
      extensions: [...FIXTURE_REGISTRY.publicParts()],
    });

    h.refresh(hallInventory(), 1);
    const state = h.sync.state(CONNECTION);
    const list = h.service.dataHallList();
    expect(list.dataHalls).toEqual([
      {
        id: HALL_1,
        regionName: "region-1",
        connectionId: CONNECTION,
        connectionName: "Lab",
        health: state?.health.dataHalls.get(HALL_1)?.state,
      },
      {
        id: HALL_2,
        regionName: "region-2",
        connectionId: CONNECTION,
        connectionName: "Lab",
        health: state?.health.dataHalls.get(HALL_2)?.state,
      },
    ]);
    expect(list.extensions).toEqual([...FIXTURE_REGISTRY.publicParts()]);
    expect(list.extensions.map(({ name }) => name)).toEqual(
      FIXTURE_REGISTRY.declarations.map(({ name }) => name),
    );
  });

  it("follows the Health_State of each Data_Hall", () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const entities = hallEntities().map((item) =>
      item.key === ek("h3") ? withStatus(item, "fault") : item,
    );
    h.refresh(inventoryOf(entities, hallComponents(), hallLinks()), 2);
    const health = h.service.dataHallList().dataHalls.map(({ id, health }) => [id, health]);
    expect(health).toEqual([
      [HALL_1, h.sync.state(CONNECTION)?.health.dataHalls.get(HALL_1)?.state],
      [HALL_2, "Critical"],
    ]);
  });
});

describe("HallDataService.layoutAndState", () => {
  it("returns the Layout, the records, and the health of the Data_Hall (Req 8.2 to 8.6, 8.19, 8.20, 8.22)", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const state = h.sync.state(CONNECTION);
    if (state === undefined) {
      throw new Error("expected the state");
    }
    const response = await responseOf(h.service, HALL_1);

    expect(response.dataHall).toEqual(state.layout.dataHalls.find(({ id }) => id === HALL_1));
    // Entities of every kind, the Group_Entity without Equipment among them, in key order.
    expect(response.entities.map(({ key }) => key)).toEqual(
      ["a1", "h1", "h2", "s1", "v1", "v2", "v3"].map(ek),
    );
    for (const record of [...response.entities, ...response.components]) {
      expect(record).not.toHaveProperty("pairAssociations");
    }
    const v1 = response.entities.find(({ key }) => key === ek("v1"));
    expect(v1?.kind).toBe(COMPUTE_KINDS.vm);
    expect(v1?.fields).toMatchObject({ powerState: "Running", vcpuCount: 2, memoryBytes: 1024 });
    // Components and Links with their values and memberships (Req 8.19, 8.20, 9.21).
    expect(response.components.map(({ key }) => key)).toEqual(["i1", "p1", "p2", "p3"].map(ck));
    expect(response.components.find(({ key }) => key === ck("p1"))).toMatchObject({
      entityKey: ek("h1"),
      panelFace: "rear",
      kind: FIXTURE_KINDS.port,
      groupEntities: [ek("s1")],
    });
    expect(response.links).toEqual([
      {
        key: lk("c1"),
        providerId: "c1",
        kind: FIXTURE_KINDS.cable,
        endpoints: [ck("p1"), ck("p2")],
        healthSignals: [],
        fields: {},
        groupEntities: [ek("s1")],
      },
    ]);

    // Every Equipment item is named by its entity's key, and everything has a Health_State.
    const placements = response.dataHall.rows.flatMap((row) =>
      row.racks.flatMap((rack) => rack.placements),
    );
    expect(placements.map(({ entityKey }) => entityKey).sort()).toEqual(
      ["a1", "h1", "h2", "v1", "v2", "v3"].map(ek),
    );
    expect(Object.keys(response.health.equipment).sort()).toEqual(
      placements.map(({ entityKey }) => entityKey).sort(),
    );
    expect(Object.keys(response.health.items).sort()).toEqual(
      [
        ...response.entities.map(({ key }) => key),
        ...response.components.map(({ key }) => key),
        ...response.links.map(({ key }) => key),
      ].sort(),
    );
    expect(Object.keys(response.health.rows)).toEqual(response.dataHall.rows.map(({ id }) => id));
    expect(Object.keys(response.health.racks)).toEqual(
      response.dataHall.rows.flatMap((row) => row.racks.map(({ id }) => id)),
    );
    expect(response.health.dataHall).toEqual(state.health.dataHalls.get(HALL_1));
    expect(response.capabilitySet).toEqual(state.capabilitySet);
    expect(response.connectionStatus).toEqual(state.connectionStatus);
  });

  it("returns the pair relationships with an end in the Data_Hall, across Data_Halls (Req 8.3, 8.21, 9.21)", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const hall1 = await responseOf(h.service, HALL_1);
    const hall2 = await responseOf(h.service, HALL_2);

    // v4 lies in region-2 and holds a Fixture_Dependency on a1 in region-1: both halls carry it.
    expect(hall1.associations).toEqual([
      rel(DEPENDENCY, "v1", "a1"),
      rel(DEPENDENCY, "v4", "a1"),
      rel(HOSTING, "v1", "h1"),
      rel(HOSTING, "v2", "h1"),
      rel(HOSTING, "v3", "h2"),
    ]);
    expect(hall2.associations).toEqual([
      rel(DEPENDENCY, "v4", "a1"),
      rel(DEPENDENCY, "v4", "h3"),
      rel(HOSTING, "v4", "h3"),
    ]);
    expect(hostKeyIn(hall1.associations, ek("v2"))).toBe(ek("h1"));
    expect(hostKeyIn(hall2.associations, ek("v4"))).toBe(ek("h3"));
    // Memberships travel per member, never as pairs.
    const ends = hall1.associations.flatMap(({ keys }) => keys);
    expect(ends).not.toContain(ek("s1"));
  });

  it("returns a VM without a Host where none is reported (Req 8.3)", async () => {
    const h = harness();
    h.refresh(inventoryOf([host("h1"), vm("v1", undefined)]), 1);
    const response = await responseOf(h.service, HALL_1);
    expect(response.associations).toEqual([]);
    expect(hostKeyIn(response.associations, ek("v1"))).toBeUndefined();
  });

  it("returns a not-found result for an identifier of no Data_Hall", async () => {
    const h = harness();
    expect(await h.service.layoutAndState(HALL_1, "administrator")).toEqual({ found: false });
    h.refresh(hallInventory(), 1);
    expect(
      await h.service.layoutAndState(dataHallId(CONNECTION, "region-9"), "administrator"),
    ).toEqual({
      found: false,
    });
    expect(
      await h.service.layoutAndState(
        dataHallId("conn-2" as ConnectionId, "region-1"),
        "administrator",
      ),
    ).toEqual({ found: false });
    expect(await h.service.layoutAndState("nowhere" as DataHallId, "administrator")).toEqual({
      found: false,
    });
  });

  it("serves a gzip copy that decompresses to the same JSON (Req 7.1)", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const { json, gzip } = found(await h.service.layoutAndState(HALL_1, "administrator"));
    expect(gzip.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    expect(gunzipSync(gzip).equals(json)).toBe(true);
    const state = h.sync.state(CONNECTION);
    if (state === undefined) {
      throw new Error("expected the state");
    }
    expect(json.toString("utf8")).toBe(JSON.stringify(layoutAndStateOf(state, HALL_1)));
  });
});

describe("HallDataService memoization (Req 7.1)", () => {
  it("serves the same Buffers until the Data_Hall changes, and rebuilds only that Data_Hall", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const first1 = found(await h.service.layoutAndState(HALL_1, "administrator"));
    const first2 = found(await h.service.layoutAndState(HALL_2, "administrator"));
    // Concurrent and later requests share the one build.
    const [again1, concurrent1] = await Promise.all([
      h.service.layoutAndState(HALL_1, "administrator"),
      h.service.layoutAndState(HALL_1, "administrator"),
    ]);
    expect(found(again1).json).toBe(first1.json);
    expect(found(again1).gzip).toBe(first1.gzip);
    expect(found(concurrent1).json).toBe(first1.json);

    // A refresh that reports the same values changes nothing that the clients receive.
    const updateCount = h.updates.length;
    h.refresh(hallInventory(), 2);
    expect(h.updates.length).toBe(updateCount);
    expect(found(await h.service.layoutAndState(HALL_1, "administrator")).json).toBe(first1.json);

    // h3 in region-2 turns faulty: only HALL_2 is rebuilt.
    const entities = hallEntities().map((item) =>
      item.key === ek("h3") ? withStatus(item, "fault") : item,
    );
    h.refresh(inventoryOf(entities, hallComponents(), hallLinks()), 3);
    const parts = h.updates.at(-1)?.parts ?? [];
    expect(parts.filter((part) => part.kind === "hall").map((part) => part.dataHall)).toEqual([
      HALL_2,
    ]);
    expect(found(await h.service.layoutAndState(HALL_1, "administrator")).json).toBe(first1.json);
    const second2 = found(await h.service.layoutAndState(HALL_2, "administrator"));
    expect(second2.json).not.toBe(first2.json);
    expect(found(await h.service.layoutAndState(HALL_2, "administrator")).json).toBe(second2.json);
    const state = h.sync.state(CONNECTION);
    if (state === undefined) {
      throw new Error("expected the state");
    }
    expect(second2.json.toString("utf8")).toBe(JSON.stringify(layoutAndStateOf(state, HALL_2)));
  });

  it("drops the memo of a Cloud_Connection that the State_Sync no longer holds or that is invalidated", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const first = found(await h.service.layoutAndState(HALL_1, "administrator"));

    h.service.invalidateConnection("conn-2" as ConnectionId);
    expect(found(await h.service.layoutAndState(HALL_1, "administrator")).json).toBe(first.json);
    h.service.invalidateConnection(CONNECTION);
    const rebuilt = found(await h.service.layoutAndState(HALL_1, "administrator"));
    expect(rebuilt.json).not.toBe(first.json);
    expect(rebuilt.json.equals(first.json)).toBe(true);

    h.sync.removeConnection(CONNECTION);
    expect(await h.service.layoutAndState(HALL_1, "administrator")).toEqual({ found: false });
    expect(h.service.dataHallList().dataHalls).toEqual([]);
  });
});

describe("HallDataService views (access-and-audit design choice 9, Req 2.6)", () => {
  const UNAVAILABLE_ERROR = "The secret RACKWALK_LAB_KEY could not be read.";
  const status = (unavailableError?: string) => ({
    lastSuccessfulRefresh: NOW,
    refreshInterval: 30_000,
    readRequestsFailing: unavailableError !== undefined,
    unavailable: unavailableError !== undefined,
    ...(unavailableError === undefined ? {} : { unavailableError }),
  });

  async function parsed(service: HallDataService, view: "member" | "administrator") {
    const response = found(await service.layoutAndState(HALL_1, view));
    return {
      response,
      json: JSON.parse(response.json.toString("utf8")) as LayoutAndState,
      gunzipped: gunzipSync(response.gzip).toString("utf8"),
    };
  }

  it("omits unavailableError for a Member and carries it for an Administrator", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    h.sync.updateStatus(CONNECTION, { status: status(UNAVAILABLE_ERROR) });

    const member = await parsed(h.service, "member");
    const administrator = await parsed(h.service, "administrator");
    expect(administrator.json.connectionStatus).toEqual(status(UNAVAILABLE_ERROR));
    // The Member keeps the Unavailable mark without the error (Req 2.6).
    const { unavailableError: _error, ...withoutError } = status(UNAVAILABLE_ERROR);
    expect(member.json.connectionStatus).toEqual(withoutError);
    expect(member.json.connectionStatus.unavailable).toBe(true);
    expect(member.json.connectionStatus).not.toHaveProperty("unavailableError");
    expect(member.response.json.toString("utf8")).not.toContain(UNAVAILABLE_ERROR);
    expect(member.gunzipped).not.toContain(UNAVAILABLE_ERROR);
    expect(administrator.gunzipped).toContain(UNAVAILABLE_ERROR);
    // Apart from the status, the two views carry the same hall data.
    expect({ ...member.json, connectionStatus: null }).toEqual({
      ...administrator.json,
      connectionStatus: null,
    });
    // Each view keeps its own build until the next change.
    expect(found(await h.service.layoutAndState(HALL_1, "member")).json).toBe(member.response.json);
    expect(found(await h.service.layoutAndState(HALL_1, "administrator")).json).toBe(
      administrator.response.json,
    );
  });

  it("shares the Buffers of both views while no error is recorded, also after one clears", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const member = found(await h.service.layoutAndState(HALL_1, "member"));
    const administrator = found(await h.service.layoutAndState(HALL_1, "administrator"));
    expect(member.json).toBe(administrator.json);
    expect(member.gzip).toBe(administrator.gzip);

    h.sync.updateStatus(CONNECTION, { status: status(UNAVAILABLE_ERROR) });
    const splitMember = found(await h.service.layoutAndState(HALL_1, "member"));
    const splitAdministrator = found(await h.service.layoutAndState(HALL_1, "administrator"));
    expect(splitMember.json).not.toBe(splitAdministrator.json);

    h.sync.updateStatus(CONNECTION, { status: status() });
    const clearedAdministrator = found(await h.service.layoutAndState(HALL_1, "administrator"));
    const clearedMember = found(await h.service.layoutAndState(HALL_1, "member"));
    expect(clearedMember.json).toBe(clearedAdministrator.json);
    expect(clearedMember.gzip).toBe(clearedAdministrator.gzip);
    expect(clearedMember.json.toString("utf8")).not.toContain(UNAVAILABLE_ERROR);
  });
});

describe("HallDataService and the State_Sync updates", () => {
  it("a loaded response plus the later updates equals a fresh response (Req 8.8, 8.21)", async () => {
    const h = harness();
    h.refresh(hallInventory(), 1);
    const clients = new Map<DataHallId, ClientHall>([
      [HALL_1, load(await responseOf(h.service, HALL_1))],
      [HALL_2, load(await responseOf(h.service, HALL_2))],
    ]);
    const seen = h.updates.length;

    // v2 moves to h2, h1 turns faulty, and a1 goes with its port p2 and its cable c1, which
    // also ends v4's cross-hall dependency on it.
    h.refresh(
      inventoryOf(
        [
          withStatus(host("h1"), "fault"),
          host("h2"),
          vm("v1", "h1"),
          vm("v2", "h2"),
          vm("v3", "h2"),
          entity(FIXTURE_KINDS.segment, "s1"),
          host("h3", "region-2"),
          vm("v4", "h3", { region: "region-2", dependsOn: ["h3"] }),
        ],
        [
          component(FIXTURE_KINDS.port, "p1", "h1", ["s1"]),
          component(FIXTURE_KINDS.port, "p3", "h2", ["s1"]),
          component(FIXTURE_KINDS.interface, "i1", "v1", ["s1"]),
        ],
      ),
      2,
    );
    // v5 arrives on h2, i1 leaves s1, v3 stops, and v4 depends on v5 across the halls.
    const stopped = vm("v3", "h2");
    h.refresh(
      inventoryOf(
        [
          withStatus(host("h1"), "fault"),
          host("h2"),
          vm("v1", "h1"),
          vm("v2", "h2"),
          { ...stopped, fields: { ...stopped.fields, powerState: "Stopped" } },
          vm("v5", "h2"),
          entity(FIXTURE_KINDS.segment, "s1"),
          host("h3", "region-2"),
          vm("v4", "h3", { region: "region-2", dependsOn: ["h3", "v5"] }),
        ],
        [
          component(FIXTURE_KINDS.port, "p1", "h1", ["s1"]),
          component(FIXTURE_KINDS.port, "p3", "h2", ["s1"]),
          component(FIXTURE_KINDS.interface, "i1", "v1"),
        ],
      ),
      3,
    );

    const updates = h.updates.slice(seen);
    expect(updates).toHaveLength(2);
    for (const update of updates) {
      for (const part of update.parts) {
        if (part.kind === "hall") {
          const client = clients.get(part.dataHall);
          if (client === undefined) {
            throw new Error(`unexpected Data_Hall ${part.dataHall}`);
          }
          apply(client, part);
        }
      }
    }
    for (const [id, client] of clients) {
      const fresh = await responseOf(h.service, id);
      expect(snapshot(client)).toEqual(snapshot(load(fresh)));
    }
    // The cross-hall relationship of v4 on v5 is in both halls' responses.
    const hall1 = await responseOf(h.service, HALL_1);
    expect(hall1.associations).toContainEqual(rel(DEPENDENCY, "v4", "v5"));
    expect(hall1.associations).not.toContainEqual(rel(DEPENDENCY, "v4", "a1"));
    expect(hostKeyIn(hall1.associations, ek("v2"))).toBe(ek("h2"));
  });
});

describe("HallDataService and secrets", () => {
  it("serves no resolved credential value in any response", async () => {
    const SECRET = "s3cr3t-hall-data-value";
    const { runtime, time } = fakeAdapterRuntime(NOW);
    const built = buildExtensionRegistry({});
    if (!built.ok) {
      throw new Error("expected the registry");
    }
    const registry = built.registry;
    const settings: SimSettings = {
      seed: 7,
      regionCount: 2,
      availabilityZonesPerRegion: 1,
      hostsPerAvailabilityZone: 2,
      vmsPerAvailabilityZone: 3,
      extensionCounts: {},
    };
    const connection: CloudConnection = {
      id: "lab" as ConnectionId,
      name: "Lab",
      adapterType: "simulated",
      credentials: { token: { env: "LAB_TOKEN" } },
      simSettings: settings,
      capabilityRemovals: [],
      excludedResourceTypes: [],
    };
    const inventory = new InventoryService({
      registry,
      runtime,
      secrets: new SecretResolver({ env: { LAB_TOKEN: SECRET } }),
    });
    const loaded = await inventory.load([connection]);
    if (!loaded.ok) {
      throw new Error("expected the Cloud_Connection to load");
    }

    const holder: { service?: HallDataService } = {};
    const sync = new StateSync({
      clock: time,
      timers: time,
      storage: { saveLayout: () => {} },
      sink: (emission) => holder.service?.sink(emission),
    });
    const service = new HallDataService({ source: sync, registry });
    holder.service = service;
    for (const { connection: registered, capabilitySet, adapter } of loaded.connections) {
      sync.addConnection(
        createWorldState({
          connectionId: registered.id,
          connectionName: registered.name,
          settings: {
            registry,
            layoutOptions: resolveLayoutOptions({ registry, config: {}, layoutDefinition: null }),
            layoutDefinitions: [],
            configuredRules: [],
          },
          capabilitySet,
          refreshInterval: 30_000,
        }),
        adapter,
      );
    }
    const tick = await inventory.tick(connection.id);
    if (tick.outcome !== "refreshed") {
      throw new Error(`expected a refresh, got ${tick.outcome}`);
    }
    sync.applyFullRefresh(connection.id, tick.refresh, {
      status: {
        lastSuccessfulRefresh: time.now(),
        refreshInterval: 30_000,
        readRequestsFailing: false,
        unavailable: false,
      },
    });

    const list = service.dataHallList();
    expect(list.dataHalls).toHaveLength(2);
    const texts = [JSON.stringify(list)];
    for (const { id } of list.dataHalls) {
      const { json, gzip } = found(await service.layoutAndState(id, "administrator"));
      texts.push(json.toString("utf8"), gunzipSync(gzip).toString("utf8"));
    }
    for (const text of texts) {
      expect(text).not.toContain(SECRET);
    }
    // The responses do hold the hall data.
    expect(texts[1]).toContain('"entities"');
  });
});
