// Example tests of the served Racks_Per_Row (tasks.md, task 20.8; Req 8.2, 8.8; design choice 18).
// The hall of `test/support/sync-hall.ts` runs through a real StateSync on fake time, whose sink
// hands each emission to the HallDataService, as in `hall-data-service.test.ts`.
import { gunzipSync } from "node:zlib";
import type {
  DataHallId,
  HallPart,
  LayoutAndState,
  LayoutDefinition,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { CONNECTION, hallInventory, NOW, REFRESH_INTERVAL } from "../../test/support/sync-hall.js";
import { dataHallId } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { fanOut } from "../sync/fan-out.js";
import { StateSync, type StateSyncAdapter } from "../sync/state-sync.js";
import { createWorldState } from "../sync/world-state.js";
import { HallDataService, type SerializedLayoutAndState } from "./hall-data-service.js";

const HALL_1 = dataHallId(CONNECTION, "region-1");
const HALL_2 = dataHallId(CONNECTION, "region-2");

const IDLE_ADAPTER: StateSyncAdapter = {
  readOne: () => Promise.reject(new Error("not used")),
};

/** A Layout_Definition of HALL_1 that sets only the Racks_Per_Row. */
function definitionWith(racksPerRow: number): LayoutDefinition {
  return {
    connectionId: CONNECTION,
    regionName: "region-1",
    options: { racksPerRow },
    rows: [],
    racks: [],
    entries: [],
  };
}

/**
 * The service over a StateSync holding the hall's Cloud_Connection after one full refresh, with
 * the configured Racks_Per_Row (absent: not set) and the Layout_Definitions that the `definitions`
 * step reads from `applied`.
 */
function harness(configured: number | undefined, applied: LayoutDefinition[] = []) {
  const { time } = fakeAdapterRuntime(NOW);
  const updates: StateSyncUpdate[] = [];
  const holder: { service?: HallDataService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    layoutDefinitions: () => applied,
    sink: fanOut(
      (emission) => holder.service?.sink(emission),
      (emission) => updates.push(emission.update),
    ),
  });
  const service = new HallDataService({ source: sync, registry: FIXTURE_REGISTRY });
  holder.service = service;
  const config = configured === undefined ? {} : { racksPerRow: configured };
  const registry = FIXTURE_REGISTRY;
  const state = createWorldState({
    connectionId: CONNECTION,
    settings: {
      registry,
      layoutOptions: resolveLayoutOptions({ registry, config, layoutDefinition: null }),
      layoutDefinitions: [...applied],
      configuredRules: [],
    },
    capabilitySet: [],
    refreshInterval: REFRESH_INTERVAL,
  });
  sync.addConnection({ ...state, connectionName: "Lab" }, IDLE_ADAPTER);
  sync.applyFullRefresh(CONNECTION, {
    inventory: hallInventory(),
    order: { basis: "sequence", value: 1 },
  });
  return { sync, service, updates, applied };
}

async function served(service: HallDataService, id: DataHallId): Promise<SerializedLayoutAndState> {
  const lookup = await service.layoutAndState(id, "administrator");
  if (!lookup.found) {
    throw new Error("expected the Data_Hall to be found");
  }
  return lookup.response;
}

async function racksPerRowServed(service: HallDataService, id: DataHallId): Promise<number> {
  const response = JSON.parse((await served(service, id)).json.toString("utf8")) as LayoutAndState;
  return response.racksPerRow;
}

function hallPartOf(update: StateSyncUpdate | undefined, id: DataHallId): HallPart | undefined {
  return update?.parts.find(
    (part): part is HallPart => part.kind === "hall" && part.dataHall === id,
  );
}

describe("the served Racks_Per_Row", () => {
  it("begins the serialized Layout and state, plain and gunzipped", async () => {
    const { service } = harness(undefined);
    const response = await served(service, HALL_1);
    expect(response.json.toString("utf8").startsWith('{"racksPerRow":')).toBe(true);
    expect(gunzipSync(response.gzip).toString("utf8").startsWith('{"racksPerRow":')).toBe(true);
  });

  it("is 20 without a Backend_Configuration value", async () => {
    const { service } = harness(undefined);
    expect(await racksPerRowServed(service, HALL_1)).toBe(20);
    expect(await racksPerRowServed(service, HALL_2)).toBe(20);
  });

  it("is the configured value without a Layout_Definition", async () => {
    const { service } = harness(7);
    expect(await racksPerRowServed(service, HALL_1)).toBe(7);
    expect(await racksPerRowServed(service, HALL_2)).toBe(7);
  });

  it("is the Layout_Definition's value over the configured value and the default", async () => {
    const { service } = harness(7, [definitionWith(3)]);
    expect(await racksPerRowServed(service, HALL_1)).toBe(3);
    // The Layout_Definition names HALL_1 only.
    expect(await racksPerRowServed(service, HALL_2)).toBe(7);
  });

  it("follows a definitions step, which carries one racks-per-row change in the hall part", async () => {
    const h = harness(7, [definitionWith(3)]);
    expect(await racksPerRowServed(h.service, HALL_1)).toBe(3);

    h.applied.splice(0, h.applied.length, definitionWith(4));
    const update = h.sync.applyDefinitions(CONNECTION);

    expect(await racksPerRowServed(h.service, HALL_1)).toBe(4);
    const changes = hallPartOf(update, HALL_1)?.changes ?? [];
    expect(changes.filter((change) => change.change === "racks-per-row")).toEqual([
      { change: "racks-per-row", racksPerRow: 4 },
    ]);
    // HALL_2 keeps its value, so its hall part, if any, carries no racks-per-row change.
    const other = hallPartOf(update, HALL_2)?.changes ?? [];
    expect(other.some((change) => change.change === "racks-per-row")).toBe(false);
  });
});
