// Integration test of SQLite durability (tasks.md, task 12.3; design.md, "Integration tests",
// "SQLite durability"; Req 3.18, 3.19). A seeded Simulated_Adapter world with the Compute_Extension
// and the fixture Extension is normalized and mapped; its Data_Halls are saved to a SQLite file in a
// temporary directory; the storage is closed and opened again, as across a restart of the
// Rackwalk_Backend; and a mapping of a slightly changed Inventory, with the reloaded Layout as the
// Previous_Layout, keeps every placement that survives the change.
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AdapterResult,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type Inventory,
  type Layout,
  type RackId,
  type RowId,
  type SimSettings,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { SimulatedAdapter } from "../adapters/simulated/simulated-adapter.js";
import { entityKey } from "../core/keys.js";
import { normalize } from "../inventory/normalize.js";
import { mapLayout } from "../layout/map-layout.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SqliteStorage } from "./sqlite-storage.js";
import { storedLayoutOf } from "./storage.js";

const CONNECTION = "sim-durable" as ConnectionId;
const START = Date.UTC(2026, 10, 25, 12, 0, 0);
const REGISTRY = FIXTURE_REGISTRY;
const OPTIONS = resolveLayoutOptions({ registry: REGISTRY, config: {}, layoutDefinition: null });

// Two Regions, so two Data_Halls; 50 VMs per Availability_Zone, so each zone needs two VM_Racks at
// the default VM_Slots_Per_Rack of 40.
const SETTINGS: SimSettings = {
  seed: 20_261_125,
  regionCount: 2,
  availabilityZonesPerRegion: 2,
  hostsPerAvailabilityZone: 4,
  vmsPerAvailabilityZone: 50,
  extensionCounts: {},
};

function ok<T>(result: AdapterResult<T>): T {
  if (result.outcome !== "ok") {
    throw new Error(`Expected a successful read, got ${result.outcome}`);
  }
  return result.value;
}

/** The normalized Inventory of the seeded Simulated_Adapter world. */
async function simulatedInventory(): Promise<Inventory> {
  const adapter = new SimulatedAdapter({
    connection: {
      id: CONNECTION,
      simSettings: SETTINGS,
      capabilityRemovals: [],
      excludedResourceTypes: [],
    },
    registry: REGISTRY,
    clock: { now: () => START },
  });
  const raw = ok(await adapter.retrieveInventory());
  const { inventory, problems } = normalize({
    raw,
    topology: [],
    registry: REGISTRY,
    capabilitySet: adapter.capabilitySet,
    connectionId: CONNECTION,
    receivedAt: START,
  });
  expect(problems).toEqual([]);
  return inventory;
}

function mapWith(inventory: Inventory, previousLayout: Layout): Layout {
  return mapLayout({
    inventory,
    layoutDefinitions: [],
    previousLayout,
    options: OPTIONS,
    declarations: REGISTRY.declarations,
    hostsAbsent: false,
  }).layout;
}

interface Placement {
  readonly row: RowId;
  readonly rack: RackId;
  readonly rackPosition: number;
  readonly firstSlot: number;
  readonly slotSpan: number;
}

/** Where the Equipment of each entity stands in the Layout. */
function placementsOf(layout: Layout): Map<EntityKey, Placement> {
  const placements = new Map<EntityKey, Placement>();
  for (const hall of layout.dataHalls) {
    for (const row of hall.rows) {
      for (const rack of row.racks) {
        for (const p of rack.placements) {
          placements.set(p.entityKey, {
            row: row.id,
            rack: rack.id,
            rackPosition: rack.position,
            firstSlot: p.firstSlot,
            slotSpan: p.slotSpan,
          });
        }
      }
    }
  }
  return placements;
}

/**
 * The Inventory with one VM removed, together with its Components and the Links that end at them,
 * and one VM added in the removed VM's Region and Availability_Zone.
 */
function changedInventory(
  inventory: Inventory,
  removed: Entity,
): { inventory: Inventory; added: EntityKey } {
  const goneComponents = new Set(
    inventory.components.filter((c) => c.entityKey === removed.key).map((c) => c.key),
  );
  const providerId = "vm-added-after-restart";
  const added: Entity = { ...removed, key: entityKey(CONNECTION, providerId), providerId };
  return {
    inventory: {
      ...inventory,
      entities: [...inventory.entities.filter((e) => e.key !== removed.key), added],
      components: inventory.components.filter((c) => !goneComponents.has(c.key)),
      links: inventory.links.filter((l) => !l.endpoints.some((key) => goneComponents.has(key))),
    },
    added: added.key,
  };
}

describe("SqliteStorage durability across a restart (Req 3.18, 3.19)", () => {
  let dir: string;
  let file: string;
  const opened: { close(): void }[] = [];

  /** Opens a storage over the file and closes it after the test, before the directory goes. */
  function openStorage(): SqliteStorage {
    const storage = SqliteStorage.open(file);
    opened.push(storage);
    return storage;
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "rackwalk-storage-"));
    file = join(dir, "rackwalk.sqlite");
  });

  afterEach(async () => {
    // Windows keeps an open database file locked, so every handle closes before the delete.
    for (const handle of opened.splice(0)) handle.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps every surviving placement when a changed Inventory is mapped after reopening", async () => {
    const inventory = await simulatedInventory();
    const first = mapWith(inventory, { dataHalls: [] });
    expect(first.dataHalls).toHaveLength(2);
    const vmRacks = first.dataHalls
      .flatMap((hall) => hall.rows.flatMap((row) => row.racks))
      .filter((rack) => rack.rackKind === COMPUTE_KINDS.vmRack);
    expect(vmRacks.length).toBeGreaterThanOrEqual(8);

    const before = openStorage();
    for (const hall of first.dataHalls) before.saveLayout(hall);
    before.close();
    expect(existsSync(file)).toBe(true);

    const after = openStorage();
    const stored = after.loadLayouts();
    expect(stored.problems).toEqual([]);
    const previousLayout = storedLayoutOf(stored, CONNECTION);
    expect(previousLayout).toEqual(first);

    const vms = inventory.entities.filter((e) => e.kind === COMPUTE_KINDS.vm);
    const removed = vms[3];
    if (removed === undefined) throw new Error("The simulated world holds too few VMs");
    const changed = changedInventory(inventory, removed);
    const remapped = mapWith(changed.inventory, previousLayout);

    const was = placementsOf(first);
    const now = placementsOf(remapped);
    expect(now.has(removed.key)).toBe(false);
    expect(now.has(changed.added)).toBe(true);
    let kept = 0;
    for (const [key, placement] of was) {
      if (key === removed.key) continue;
      expect(now.get(key), key).toEqual(placement);
      kept += 1;
    }
    expect(kept).toBe(was.size - 1);
    expect(now.size).toBe(was.size);
    // The reloaded Layout leads to the same mapping as the Layout held in memory before the restart.
    expect(remapped).toEqual(mapWith(changed.inventory, first));
  });

  it("gives the same Layouts after reopening the same file twice", async () => {
    const first = mapWith(await simulatedInventory(), { dataHalls: [] });
    const writer = openStorage();
    for (const hall of first.dataHalls) writer.saveLayout(hall);
    writer.close();

    const once = openStorage();
    const loadedOnce = once.loadLayouts();
    once.close();
    const twice = openStorage();
    const loadedTwice = twice.loadLayouts();
    twice.close();

    expect(loadedOnce).toEqual({
      dataHalls: first.dataHalls,
      middleOut: new Set(first.dataHalls.map(({ id }) => id)),
      problems: [],
    });
    expect(loadedTwice).toEqual(loadedOnce);
  });

  it("writes the Layouts to the file on disk, where a separate connection reads them", async () => {
    const first = mapWith(await simulatedInventory(), { dataHalls: [] });
    const storage = openStorage();
    for (const hall of first.dataHalls) storage.saveLayout(hall);
    storage.close();

    // A SQLite database file starts with this 16-byte header.
    expect(readFileSync(file).subarray(0, 16).toString("latin1")).toBe("SQLite format 3\u0000");

    const db = new Database(file, { readonly: true, fileMustExist: true });
    opened.push({ close: () => (db.open ? db.close() : undefined) });
    const rows = db
      .prepare("SELECT data_hall_id, connection_id FROM stored_layout ORDER BY data_hall_id")
      .all();
    db.close();
    expect(rows).toEqual(
      first.dataHalls
        .map((hall) => ({ data_hall_id: hall.id, connection_id: CONNECTION }))
        .sort((a, b) => (a.data_hall_id < b.data_hall_id ? -1 : 1)),
    );
  });
});
