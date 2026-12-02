// Integration test of storage in an existing Data_Hall (generic-resources tasks.md, task 16.12;
// Req 10.8, 11.6, 11.7, 11.11).
//
// The whole backend runs in-process through `createBackend` twice over the same SQLite file, with
// one seeded simulated Cloud_Connection of one Region with two Availability_Zones:
// - The first run has the Compute_Extension and the Generic_Extension as it was before the storage
//   amendment (`genericExtensionWithoutStorage`), so its disks and storage buckets are
//   Generic_Resources and stand as Generic_Equipment in Generic_Racks. Its first full refresh stores
//   the Layout, which becomes the Previous_Layout of the second run.
// - The second run has the compiled Generic_Extension. After its first full refresh, each disk and
//   storage bucket is a Storage_Resource with its old key and stands in a Storage_Rack after the
//   last Rack of its Row; every other Equipment item and every Rack keeps its place, Generic_Racks
//   left without Equipment stay, and the emptied Rack_Slots are free. A search by the resource's
//   identifier finds it at its new place, and the Layout and state hold its old key with a
//   placement, which is where a selection and a View_Link look the key up (hall-polish Req 18.11).
//
// The Generic_Slots_Per_Rack is 1, so that each resource has a Generic_Rack of its own in the first
// run and each disk and storage bucket leaves a Generic_Rack without Equipment in the second.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ConnectionId,
  type DataHallListResponse,
  type EntityKey,
  type ExtensionModule,
  HALL_DATA_ROUTES,
  isStorageType,
  type LayoutAndState,
  layoutAndStatePath,
  type RackId,
  type RowId,
  SEARCH_QUERY_PARAMETER,
  type SearchResponse,
} from "@rackwalk/contract";
import {
  GENERIC_COUNTS,
  GENERIC_EXTENSION_NAME,
  GENERIC_FIELDS,
  GENERIC_KINDS,
  genericExtension,
} from "@rackwalk/extension-generic";
import { afterAll, describe, expect, it } from "vitest";
import type { BackendProblem } from "../src/backend.js";
import { computeExtension } from "../src/extensions/compute.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { genericExtensionWithoutStorage } from "./support/generic-without-storage.js";
import { createSignedInBackend } from "./support/signed-in-backend.js";

/** The fake clock's time at the first startup: 2026-12-02T09:00:00Z. */
const START = Date.UTC(2026, 11, 2, 9, 0, 0);
/** The fake clock's time at the second startup, one hour later. */
const RESTART = START + 3_600_000;

const LAB = "lab" as ConnectionId;
const GENERIC_SLOTS = 1;

const CONFIG = {
  access: TEST_ACCESS_CONFIG,
  audit: TEST_AUDIT_CONFIG,
  storage: { sqlitePath: "var/rackwalk.sqlite" },
  rackKindSlots: { [GENERIC_KINDS.rack]: GENERIC_SLOTS },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 1_612_001,
        regionCount: 1,
        availabilityZonesPerRegion: 2,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
        extensionCounts: {
          [GENERIC_EXTENSION_NAME]: {
            [GENERIC_COUNTS.resourcesPerAvailabilityZone]: 10,
            [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: 5,
          },
        },
      },
    },
  ],
};

const BEFORE_MODULES: readonly ExtensionModule[] = [
  computeExtension,
  genericExtensionWithoutStorage,
];
const AFTER_MODULES: readonly ExtensionModule[] = [computeExtension, genericExtension];

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Lets every settled refresh attempt be handled while the fake clock stands still. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function getJson<T>(url: string, cookie: string): Promise<T> {
  const response = await fetch(url, { headers: { cookie } });
  expect(response.status, url).toBe(200);
  return (await response.json()) as T;
}

/** Where one Equipment item stands. */
interface Place {
  readonly row: RowId;
  readonly rack: RackId;
  readonly rackKind: string;
  readonly equipmentKind: string;
  readonly firstSlot: number;
  readonly slotSpan: number;
}

/** Where one Rack stands. */
interface RackPlace {
  readonly row: RowId;
  readonly position: number;
  readonly rackKind: string;
  readonly slotCount: number;
}

function placesOf(hall: LayoutAndState): Map<EntityKey, Place> {
  const places = new Map<EntityKey, Place>();
  for (const row of hall.dataHall.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        places.set(placement.entityKey, {
          row: row.id,
          rack: rack.id,
          rackKind: rack.rackKind,
          equipmentKind: placement.equipmentKind,
          firstSlot: placement.firstSlot,
          slotSpan: placement.slotSpan,
        });
      }
    }
  }
  return places;
}

function racksOf(hall: LayoutAndState): Map<RackId, RackPlace> {
  const racks = new Map<RackId, RackPlace>();
  for (const row of hall.dataHall.rows) {
    for (const rack of row.racks) {
      racks.set(rack.id, {
        row: row.id,
        position: rack.position,
        rackKind: rack.rackKind,
        slotCount: rack.slotCount,
      });
    }
  }
  return racks;
}

/** Starts a backend over `directory`, waits for its first refresh, and fetches the Lab Data_Hall. */
async function runOnce(
  directory: string,
  modules: readonly ExtensionModule[],
  at: number,
  check: (hall: LayoutAndState, url: string, cookie: string) => Promise<void> = async () => {},
): Promise<LayoutAndState> {
  const { time, ticker } = fakeAdapterRuntime(at);
  const problems: BackendProblem[] = [];
  const signedIn = await createSignedInBackend(CONFIG, modules, time, {
    baseDirectory: directory,
    timers: time,
    ticker,
    env: {},
    listen: { host: "127.0.0.1", port: 0 },
    onProblem: (problem) => problems.push(problem),
  });
  const { backend } = signedIn;
  try {
    expect(backend.storedLayoutProblems).toEqual([]);
    const { url } = await backend.start();
    await flush();
    const { cookie } = await signedIn.signIn("Administrator");
    const list = await getJson<DataHallListResponse>(
      `${url}${HALL_DATA_ROUTES.dataHallList}`,
      cookie,
    );
    const halls = list.dataHalls.filter((hall) => hall.connectionId === LAB);
    expect(halls).toHaveLength(1);
    const summary = halls[0];
    if (summary === undefined) throw new Error("expected the Lab Data_Hall");
    const hall = await getJson<LayoutAndState>(`${url}${layoutAndStatePath(summary.id)}`, cookie);
    await check(hall, url, cookie);
    expect(problems).toEqual([]);
    return hall;
  } finally {
    await backend.stop();
  }
}

describe("storage in an existing Data_Hall", () => {
  it("re-places former Generic_Equipment in Storage_Racks and moves nothing else", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rackwalk-storage-existing-"));
    directories.push(directory);

    // The first run: the Layout from before the amendment, stored as the Previous_Layout.
    const before = await runOnce(directory, BEFORE_MODULES, START);
    const beforePlaces = placesOf(before);
    const beforeRacks = racksOf(before);
    const storageKeys = new Set(
      before.entities
        .filter((entity) => isStorageType(String(entity.fields[GENERIC_FIELDS.providerType] ?? "")))
        .map((entity) => entity.key),
    );
    // 4 of each zone's 10 resources and 2 of the 5 without a zone are disks or storage buckets.
    expect(storageKeys.size).toBe(10);
    for (const key of storageKeys) {
      const entity = before.entities.find((candidate) => candidate.key === key);
      expect(entity?.kind).toBe(GENERIC_KINDS.resource);
      expect(beforePlaces.get(key)?.equipmentKind).toBe(GENERIC_KINDS.equipment);
      expect(beforePlaces.get(key)?.rackKind).toBe(GENERIC_KINDS.rack);
    }
    expect(beforeRacks.size).toBeGreaterThan(0);
    expect([...beforeRacks.values()].some((r) => r.rackKind === GENERIC_KINDS.storageRack)).toBe(
      false,
    );
    // The Generic_Racks that hold only disks and storage buckets before the amendment.
    const storageOnlyRacks = [...beforeRacks.entries()]
      .filter(([, rack]) => rack.rackKind === GENERIC_KINDS.rack)
      .map(([id]) => id)
      .filter((id) => {
        const held = [...beforePlaces.entries()].filter(([, place]) => place.rack === id);
        return held.length > 0 && held.every(([key]) => storageKeys.has(key));
      });

    // The second run: the compiled Generic_Extension, with the stored Layout as Previous_Layout.
    const after = await runOnce(directory, AFTER_MODULES, RESTART, async (hall, url, cookie) => {
      // Req 10.8: a search by the identifier finds each resource with its old key, in its
      // Storage_Rack.
      const places = placesOf(hall);
      for (const key of storageKeys) {
        const entity = hall.entities.find((candidate) => candidate.key === key);
        if (entity === undefined) throw new Error(`expected the entity ${key}`);
        const search = await getJson<SearchResponse>(
          `${url}${HALL_DATA_ROUTES.search}?${SEARCH_QUERY_PARAMETER}=${encodeURIComponent(entity.providerId)}`,
          cookie,
        );
        const record = search.results.find((candidate) => candidate.key === key);
        expect(record, `search for ${entity.providerId}`).toBeDefined();
        expect(record?.kind).toBe(GENERIC_KINDS.storageResource);
        if (record?.category === "entity") {
          expect(record.rack).toBe(places.get(key)?.rack);
          expect(record.row).toBe(places.get(key)?.row);
        }
      }
    });
    const afterPlaces = placesOf(after);
    const afterRacks = racksOf(after);
    const afterEntities = new Map(after.entities.map((entity) => [entity.key, entity]));

    // Req 10.8, 11.6: each former Generic_Resource of a Storage_Type keeps its key, is a
    // Storage_Resource, and stands as Storage_Equipment in a Storage_Rack of its Row. The hall
    // data holds the key with a placement, where a selection and a View_Link find it.
    for (const key of storageKeys) {
      expect(afterEntities.get(key)?.kind).toBe(GENERIC_KINDS.storageResource);
      const place = afterPlaces.get(key);
      expect(place, key).toBeDefined();
      expect(place?.equipmentKind).toBe(GENERIC_KINDS.storageEquipment);
      expect(place?.rackKind).toBe(GENERIC_KINDS.storageRack);
      expect(place?.row).toBe(beforePlaces.get(key)?.row);
    }

    // Req 11.7: every other Equipment item keeps its Rack_Slots.
    for (const [key, place] of beforePlaces) {
      if (storageKeys.has(key)) continue;
      expect(afterPlaces.get(key), key).toEqual(place);
    }
    expect(afterPlaces.size).toBe(beforePlaces.size);

    // Req 11.7, 11.11: every Rack keeps its Row and position, a Generic_Rack left without
    // Equipment included.
    for (const [id, rack] of beforeRacks) {
      expect(afterRacks.get(id), id).toEqual(rack);
    }
    expect(storageOnlyRacks).toHaveLength(storageKeys.size);
    for (const id of storageOnlyRacks) {
      expect(
        [...afterPlaces.values()].some((place) => place.rack === id),
        id,
      ).toBe(false);
    }

    // Each new Rack is a Storage_Rack after the last Rack of its Row.
    for (const row of after.dataHall.rows) {
      const lastBefore = Math.max(
        0,
        ...row.racks.filter((rack) => beforeRacks.has(rack.id)).map((rack) => rack.position),
      );
      for (const rack of row.racks) {
        if (beforeRacks.has(rack.id)) continue;
        expect(rack.rackKind).toBe(GENERIC_KINDS.storageRack);
        expect(rack.position).toBeGreaterThan(lastBefore);
      }
    }

    // The emptied Rack_Slots of the Generic_Racks are free.
    for (const key of storageKeys) {
      const old = beforePlaces.get(key);
      if (old === undefined) continue;
      const occupied = [...afterPlaces.values()].some(
        (place) =>
          place.rack === old.rack &&
          place.firstSlot < old.firstSlot + old.slotSpan &&
          old.firstSlot < place.firstSlot + place.slotSpan,
      );
      expect(occupied, `${old.rack} slot ${old.firstSlot}`).toBe(false);
    }
  }, 60_000);
});
