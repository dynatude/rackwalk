// End-to-end integration test of the Generic_Extension on the Simulated_Adapter (generic-resources
// tasks.md, task 7.9; Req 2.1, 2.2, 2.4, 2.5, 4.4, 5.4, 5.5, 6.2, 6.3).
//
// The whole backend runs in-process through `createBackend` with the compiled Extension modules
// (`EXTENSION_MODULES`: the Compute_Extension, the Generic_Extension, and the Network_Extension,
// which are enabled by default) and two seeded simulated Cloud_Connections:
// - Lab: one Region of two Availability_Zones with Hosts and VMs, 45 Generic_Resources per
//   Availability_Zone (more than one Generic_Rack of 40 Rack_Slots per Row), and 3 without a zone;
// - Resources: one Region of one Availability_Zone with no Host and no VM, so its Region holds
//   only Generic_Resources and the simulated Switches of the Network_Extension.
// After the first refresh, an Administrator signed in through the sign-in routes fetches over real
// HTTP the Data_Hall list, the Layout and state of every Data_Hall, and a search for the tag
// `simulated=true`.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ConnectionId,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  type LayoutAndState,
  layoutAndStatePath,
  SEARCH_QUERY_PARAMETER,
  type SearchResponse,
} from "@rackwalk/contract";
import {
  GENERIC_COUNTS,
  GENERIC_EXTENSION_NAME,
  GENERIC_FIELDS,
  GENERIC_KINDS,
  PROVIDER_TYPES,
} from "@rackwalk/extension-generic";
import { NETWORK_KINDS } from "@rackwalk/extension-network";
import { afterAll, describe, expect, it } from "vitest";
import type { BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import { createSignedInBackend } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);

const LAB = "lab" as ConnectionId;
const RESOURCES = "resources" as ConnectionId;

const LAB_PER_ZONE = 45;
const LAB_WITHOUT_ZONE = 3;
const LAB_ZONES = 2;
const ONLY_PER_ZONE = 4;
const ONLY_WITHOUT_ZONE = 2;

const CONFIG = {
  access: TEST_ACCESS_CONFIG,
  audit: TEST_AUDIT_CONFIG,
  storage: { sqlitePath: "var/rackwalk.sqlite" },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 790_901,
        regionCount: 1,
        availabilityZonesPerRegion: LAB_ZONES,
        hostsPerAvailabilityZone: 2,
        vmsPerAvailabilityZone: 4,
        extensionCounts: {
          [GENERIC_EXTENSION_NAME]: {
            [GENERIC_COUNTS.resourcesPerAvailabilityZone]: LAB_PER_ZONE,
            [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: LAB_WITHOUT_ZONE,
          },
        },
      },
    },
    {
      id: RESOURCES,
      name: "Resources only",
      adapterType: "simulated",
      simulated: {
        seed: 790_902,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 0,
        vmsPerAvailabilityZone: 0,
        extensionCounts: {
          [GENERIC_EXTENSION_NAME]: {
            [GENERIC_COUNTS.resourcesPerAvailabilityZone]: ONLY_PER_ZONE,
            [GENERIC_COUNTS.resourcesPerDataHallWithoutZone]: ONLY_WITHOUT_ZONE,
          },
        },
      },
    },
  ],
};

const EXPECTED_GENERIC =
  LAB_ZONES * LAB_PER_ZONE + LAB_WITHOUT_ZONE + ONLY_PER_ZONE + ONLY_WITHOUT_ZONE;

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

describe("the Generic_Extension end to end on the Simulated_Adapter", () => {
  it("places, describes, and finds Generic_Resources", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rackwalk-generic-e2e-"));
    directories.push(directory);
    const { time, ticker } = fakeAdapterRuntime(START);
    const problems: BackendProblem[] = [];
    const signedIn = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
      baseDirectory: directory,
      timers: time,
      ticker,
      env: {},
      listen: { host: "127.0.0.1", port: 0 },
      onProblem: (problem) => problems.push(problem),
    });
    const { backend } = signedIn;
    try {
      const { url } = await backend.start();
      await flush();
      const { cookie } = await signedIn.signIn("Administrator");

      const list = await getJson<DataHallListResponse>(
        `${url}${HALL_DATA_ROUTES.dataHallList}`,
        cookie,
      );

      // Req 5.4: the providerType field is marked for display, so the Front_Panel details show it.
      const generic = list.extensions.find(
        (extension) => extension.name === GENERIC_EXTENSION_NAME,
      );
      const resourceKind = generic?.entityKinds.find(
        (kind) => kind.name === GENERIC_KINDS.resource,
      );
      const providerTypeField = resourceKind?.fields.find(
        (field) => field.name === GENERIC_FIELDS.providerType,
      );
      expect(providerTypeField?.forDisplay).toBe(true);

      // Req 4.4 with hall-model Req 2.10: the Region that holds only Generic_Resources has a Data_Hall.
      const labHalls = list.dataHalls.filter((hall) => hall.connectionId === LAB);
      const onlyHalls = list.dataHalls.filter((hall) => hall.connectionId === RESOURCES);
      expect(labHalls).toHaveLength(1);
      expect(onlyHalls).toHaveLength(1);

      const halls = new Map<ConnectionId, LayoutAndState>();
      for (const summary of [...labHalls, ...onlyHalls]) {
        halls.set(
          summary.connectionId,
          await getJson<LayoutAndState>(`${url}${layoutAndStatePath(summary.id)}`, cookie),
        );
      }

      let genericCount = 0;
      for (const [connectionId, hall] of halls) {
        const entities = new Map(hall.entities.map((entity) => [entity.key, entity]));
        const genericEntities = hall.entities.filter((e) => e.kind === GENERIC_KINDS.resource);
        genericCount += genericEntities.length;

        // Req 6.2, 6.3, 5.4: each Generic_Resource carries its provider type, in turn by index.
        for (const entity of genericEntities) {
          const index = Number(entity.providerId.split(":").at(-1));
          expect(entity.fields[GENERIC_FIELDS.providerType]).toBe(
            PROVIDER_TYPES[index % PROVIDER_TYPES.length],
          );
          expect(entity.fields[GENERIC_FIELDS.tags]).toEqual(["simulated=true"]);
        }

        const placed = new Set<string>();
        for (const row of hall.dataHall.rows) {
          const kinds = [...row.racks]
            .sort((a, b) => a.position - b.position)
            .map((rack) => rack.rackKind);
          // Req 2.4: the Generic_Racks stand last in their Row. The Network_Racks also stand
          // last, and Rack_Kinds that stand last follow each other in the alphabetical order of
          // their names (hall-model Req 3.34), so only Network_Racks may follow a Generic_Rack.
          const firstGeneric = kinds.indexOf(GENERIC_KINDS.rack);
          if (firstGeneric >= 0) {
            const after = kinds.slice(firstGeneric);
            const firstNetwork = after.indexOf(NETWORK_KINDS.networkRack);
            const generics = firstNetwork < 0 ? after : after.slice(0, firstNetwork);
            const networks = firstNetwork < 0 ? [] : after.slice(firstNetwork);
            expect(generics.every((kind) => kind === GENERIC_KINDS.rack)).toBe(true);
            expect(networks.every((kind) => kind === NETWORK_KINDS.networkRack)).toBe(true);
          }
          for (const rack of row.racks) {
            for (const placement of rack.placements) {
              const entity = entities.get(placement.entityKey);
              expect(entity, placement.entityKey).toBeDefined();
              if (entity?.kind !== GENERIC_KINDS.resource) {
                expect(rack.rackKind).not.toBe(GENERIC_KINDS.rack);
                continue;
              }
              // Req 2.1, 2.2: Generic_Equipment of height 1 in a Generic_Rack.
              expect(placement.equipmentKind).toBe(GENERIC_KINDS.equipment);
              expect(placement.slotSpan).toBe(1);
              expect(rack.rackKind).toBe(GENERIC_KINDS.rack);
              // Req 2.5: a resource without a zone stands in a Row without an Availability_Zone.
              if (entity.availabilityZone === "none") {
                expect(row.availabilityZone).toBeNull();
              } else {
                expect(row.availabilityZone).toBe(entity.availabilityZone);
              }
              placed.add(entity.key);
            }
          }
        }
        expect(placed.size).toBe(genericEntities.length);

        if (connectionId === RESOURCES) {
          expect(genericEntities).toHaveLength(ONLY_PER_ZONE + ONLY_WITHOUT_ZONE);
          // No Host and no VM. The Network_Extension's default counts still give the Region's
          // configured zones their leaf and spine Switches; VLAN Networks without members are left
          // out, while the default subnets and virtual network stay, with their Virtual_Switches
          // (network-topology Req 11.2, 11.3, 11.23, 11.25 to 11.28).
          expect(
            hall.entities.every(
              (e) =>
                e.kind === GENERIC_KINDS.resource ||
                e.kind === NETWORK_KINDS.switch ||
                e.kind === NETWORK_KINDS.network,
            ),
          ).toBe(true);
          expect(hall.dataHall.rows.some((row) => row.availabilityZone === null)).toBe(true);
        } else {
          expect(genericEntities).toHaveLength(LAB_ZONES * LAB_PER_ZONE + LAB_WITHOUT_ZONE);
          // Each zone's Row holds the compute Racks and then two Generic_Racks (45 > 40 slots).
          const zoneRows = hall.dataHall.rows.filter((row) => row.availabilityZone !== null);
          for (const row of zoneRows) {
            const generics = row.racks.filter((rack) => rack.rackKind === GENERIC_KINDS.rack);
            expect(generics).toHaveLength(2);
            expect(row.racks.length).toBeGreaterThan(generics.length);
          }
        }
      }
      expect(genericCount).toBe(EXPECTED_GENERIC);

      // Req 5.5: the tags field is a search field, so `simulated=true` finds the Generic_Resources.
      const search = await getJson<SearchResponse>(
        `${url}${HALL_DATA_ROUTES.search}?${SEARCH_QUERY_PARAMETER}=${encodeURIComponent("simulated=true")}`,
        cookie,
      );
      expect(search.total).toBe(EXPECTED_GENERIC);
      expect(search.results.length).toBeGreaterThan(0);
      for (const record of search.results) {
        expect(record.category).toBe("entity");
        expect(record.kind).toBe(GENERIC_KINDS.resource);
        expect(record.searchFields[GENERIC_FIELDS.tags]).toEqual(["simulated=true"]);
      }

      expect(problems).toEqual([]);
    } finally {
      await backend.stop();
    }
  });
});
