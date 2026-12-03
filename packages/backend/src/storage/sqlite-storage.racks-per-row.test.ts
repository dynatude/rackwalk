// Example test of a stored Layout written before the served Racks_Per_Row (tasks.md, task 20.8;
// Req 8.2; design choice 18). The Racks_Per_Row is served with the hall data and never stored, so a
// `stored_layout` row of the current schema version, whose Layout has no Racks_Per_Row, loads
// unchanged as the Previous_Layout, and the Layout and state served after it carries the value in
// effect.
import type { DataHall, LayoutAndState, LayoutDefinition } from "@rackwalk/contract";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { CONNECTION, hallInventory, NOW, REFRESH_INTERVAL } from "../../test/support/sync-hall.js";
import { dataHallId } from "../core/keys.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { StateSync, type StateSyncAdapter } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { SqliteStorage, STORED_LAYOUT_SCHEMA_VERSION } from "./sqlite-storage.js";
import { storedLayoutOf, storedMiddleOutOf } from "./storage.js";

const HALL_1 = dataHallId(CONNECTION, "region-1");
const HALL_2 = dataHallId(CONNECTION, "region-2");
const CONFIGURED = 5;

const IDLE_ADAPTER: StateSyncAdapter = {
  readOne: () => Promise.reject(new Error("not used")),
};

const DEFINITION: LayoutDefinition = {
  connectionId: CONNECTION,
  regionName: "region-1",
  options: { racksPerRow: 3 },
  rows: [],
  racks: [],
  entries: [],
};

/** A StateSync and HallDataService over one WorldState, after one full refresh of the hall. */
function run(
  init: Partial<Pick<WorldState, "storedLayout" | "storedMiddleOut">>,
  definitions: LayoutDefinition[],
) {
  const { time } = fakeAdapterRuntime(NOW);
  const holder: { service?: HallDataService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: (emission) => holder.service?.sink(emission),
  });
  const service = new HallDataService({ source: sync, registry: FIXTURE_REGISTRY });
  holder.service = service;
  const registry = FIXTURE_REGISTRY;
  const state = createWorldState({
    connectionId: CONNECTION,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({
        registry,
        config: { racksPerRow: CONFIGURED },
        layoutDefinition: null,
      }),
      layoutDefinitions: definitions,
      configuredRules: [],
    },
    capabilitySet: [],
    refreshInterval: REFRESH_INTERVAL,
    ...(init.storedLayout ? { storedLayout: init.storedLayout } : {}),
    ...(init.storedMiddleOut ? { storedMiddleOut: init.storedMiddleOut } : {}),
  });
  sync.addConnection({ ...state, connectionName: "Lab" }, IDLE_ADAPTER);
  sync.applyFullRefresh(CONNECTION, {
    inventory: hallInventory(),
    order: { basis: "sequence", value: 1 },
  });
  return { sync, service };
}

async function servedOf(service: HallDataService, id: DataHall["id"]): Promise<LayoutAndState> {
  const lookup = await service.layoutAndState(id, "administrator");
  if (!lookup.found) {
    throw new Error("expected the Data_Hall to be found");
  }
  return JSON.parse(lookup.response.json.toString("utf8")) as LayoutAndState;
}

describe("a stored Layout written before the served Racks_Per_Row", () => {
  it("loads unchanged as the Previous_Layout, and the served value is the one in effect", async () => {
    // The Layouts to store, as the Layout_Mapper places them with the same settings.
    const first = run({}, [DEFINITION]);
    const halls = first.sync.state(CONNECTION)?.layout.dataHalls ?? [];
    expect(halls.map((hall) => hall.id).sort()).toEqual([HALL_1, HALL_2].sort());

    // Rows in the form written before this change: the serialized DataHall has no Racks_Per_Row.
    const db = new Database(":memory:");
    const storage = new SqliteStorage(db);
    const insert = db.prepare(
      "INSERT INTO stored_layout (data_hall_id, connection_id, layout_json, schema_version, middle_out) VALUES (?, ?, ?, ?, 1)",
    );
    for (const hall of halls) {
      const json = JSON.stringify(hall);
      expect(json).not.toContain("racksPerRow");
      insert.run(hall.id, CONNECTION, json, STORED_LAYOUT_SCHEMA_VERSION);
    }

    const loaded = storage.loadLayouts();
    expect(loaded.problems).toEqual([]);
    expect([...loaded.dataHalls].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(
      [...halls].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
    storage.close();

    const second = run(
      {
        storedLayout: storedLayoutOf(loaded, CONNECTION),
        storedMiddleOut: storedMiddleOutOf(loaded, CONNECTION),
      },
      [DEFINITION],
    );
    const hall1 = await servedOf(second.service, HALL_1);
    const hall2 = await servedOf(second.service, HALL_2);
    // The Layout_Definition's value in HALL_1, the configured value in HALL_2.
    expect(hall1.racksPerRow).toBe(3);
    expect(hall2.racksPerRow).toBe(CONFIGURED);
    // The stored positions are kept.
    expect(hall1.dataHall).toEqual(halls.find((hall) => hall.id === HALL_1));
    expect(hall2.dataHall).toEqual(halls.find((hall) => hall.id === HALL_2));
  });
});
