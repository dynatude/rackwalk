// Integration test of applying Layout_Definitions and Topology_Definitions on a started backend
// (administration tasks.md, task 12.4; Req 3.13, 3.14, 5.12, 5.13, 5.14, 5.15). The whole backend
// runs in-process through `createBackend` behind the access gate (`test/support/signed-in-backend.ts`)
// with the Compute_Extension and the fixture Extension enabled, one small seeded simulated
// Cloud_Connection without faults or migrations, and a SQLite file in a fresh temporary directory.
// The adapters and the State_Sync run on a fake clock that never moves, so no timer fires and every
// State_Sync update that a client receives comes from an apply. HTTP and the State_Sync socket run
// on real time.
//
// An Administrator signs in, opens a State_Sync socket, and opens the one Data_Hall on it. Each step
// is followed by a barrier: an `open-data-halls` message whose acknowledgement the server sends
// after every update that it sent before, so the updates between two acknowledgements are exactly
// those that the step caused.
// - Layout_Definition (Req 3.13): the exported file of the Data_Hall with one VM_Server moved to the
//   last Rack_Slot of its VM_Rack is uploaded and applied through the admin routes. The client
//   receives one update, whose `hall` part moves the placement, and the Layout and state served
//   afterwards holds the moved placement.
// - Topology_Definition (Req 5.12, 5.13, 5.15): a file with a new Fixture_Appliance and a
//   Fixture_Port on it, and with an entry that has the key of a Fixture_Appliance that the
//   Simulated_Adapter reports, is uploaded and applied. The client receives one update that adds
//   the new entity, its placement, and its Component; the reported Fixture_Appliance stays as
//   reported, and the records route shows the superseded entry.
// - Restart (Req 3.14, 5.14): a new backend over the same SQLite file serves the same Data_Hall,
//   with the moved placement and the Topology_Definition items, and records the superseded entry
//   again.
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AdminRecordsResponse,
  type AdminUploadResult,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallId,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  type HallPart,
  type LayoutAndState,
  type LayoutDefinition,
  layoutAndStatePath,
  OPEN_DATA_HALLS_ACK_TYPE,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type ProviderId,
  STATE_SYNC_PATH,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import type { Backend, BackendProblem } from "../src/backend.js";
import { componentKey, entityKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureExtension,
} from "./support/fixture-extension.js";
import { createSignedInBackend, type SignedInUser } from "./support/signed-in-backend.js";

/** The fake clock's time at each startup: 2026-12-01T09:00:00Z. */
const START = Date.UTC(2026, 11, 1, 9, 0, 0);
const SQLITE_PATH = "var/rackwalk.sqlite";
const LAB = "lab" as ConnectionId;
const MODULES = [computeExtension, fixtureExtension];
/** The default VM_Slots_Per_Rack, which the configuration leaves in effect. */
const VM_SLOTS_PER_RACK = 40;

const CONFIG = {
  access: TEST_ACCESS_CONFIG,
  audit: TEST_AUDIT_CONFIG,
  // The longest Refresh_Interval; the fake clock never moves, so no refresh timer fires anyway.
  refreshIntervalSeconds: 300,
  storage: { sqlitePath: SQLITE_PATH },
  extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 12_004,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 2,
        vmsPerAvailabilityZone: 3,
      },
    },
  ],
};

/** The new Fixture_Appliance and Fixture_Port of the Topology_Definition. */
const TOPOLOGY_APPLIANCE = "topology-appliance-1" as ProviderId;
const TOPOLOGY_PORT = "topology-appliance-1-port-1" as ProviderId;

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly backend: Backend;
  readonly url: string;
  readonly admin: SignedInUser;
  readonly problems: BackendProblem[];
}

let directory: string;
const backends: Backend[] = [];
const sockets: WebSocket[] = [];

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "rackwalk-definition-apply-"));
});

afterAll(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const backend of backends.splice(0)) await backend.stop();
  rmSync(directory, { recursive: true, force: true });
});

/** Lets every settled refresh attempt be handled while the fake clock stands still. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(condition: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** Starts a backend over the run's SQLite file and signs an Administrator in. */
async function started(): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const signedIn = await createSignedInBackend(CONFIG, MODULES, time, {
    baseDirectory: directory,
    timers: time,
    ticker,
    env: {},
    listen: { host: "127.0.0.1", port: 0 },
    onProblem: (problem) => problems.push(problem),
  });
  backends.push(signedIn.backend);
  const { url } = await signedIn.start();
  await flush();
  const admin = await signedIn.signIn("Administrator");
  return { backend: signedIn.backend, url, admin, problems };
}

// ---------------------------------------------------------------------------------------------
// Requests of the Administrator
// ---------------------------------------------------------------------------------------------

async function getJson<T>(run: Run, path: string): Promise<T> {
  const response = await fetch(`${run.url}${path}`, { headers: { cookie: run.admin.cookie } });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

/** The one Data_Hall of Lab. */
async function labHall(run: Run): Promise<{ id: DataHallId; regionName: string }> {
  const list = await getJson<DataHallListResponse>(run, HALL_DATA_ROUTES.dataHallList);
  const halls = list.dataHalls.filter(({ connectionId }) => connectionId === LAB);
  expect(halls).toHaveLength(1);
  const [hall] = halls;
  if (hall === undefined) throw new Error("expected the Data_Hall of Lab");
  return { id: hall.id, regionName: hall.regionName };
}

function layoutAndState(run: Run, hall: DataHallId): Promise<LayoutAndState> {
  return getJson<LayoutAndState>(run, layoutAndStatePath(hall));
}

function withParams(path: string, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (result, [name, value]) => result.replace(`:${name}`, encodeURIComponent(value)),
    path,
  );
}

/** Uploads a definition file and applies it through the admin routes; expects both to succeed. */
async function uploadAndApply(run: Run, kind: "layout" | "topology", file: string): Promise<void> {
  const upload = await fetch(
    `${run.url}${kind === "layout" ? ADMIN_ROUTES.layoutUpload : ADMIN_ROUTES.topologyUpload}`,
    {
      method: "POST",
      headers: { ...run.admin.headers, "content-type": "application/json" },
      body: file,
    },
  );
  expect(upload.status).toBe(200);
  const result = (await upload.json()) as AdminUploadResult;
  if (!result.valid) {
    throw new Error(`the ${kind} upload was invalid: ${JSON.stringify(result.errors)}`);
  }
  const applyPath = kind === "layout" ? ADMIN_ROUTES.layoutApply : ADMIN_ROUTES.topologyApply;
  const apply = await fetch(`${run.url}${withParams(applyPath, { token: result.token })}`, {
    method: "POST",
    headers: run.admin.headers,
  });
  expect(apply.status, await apply.text()).toBe(204);
}

// ---------------------------------------------------------------------------------------------
// The State_Sync socket
// ---------------------------------------------------------------------------------------------

interface Client {
  /** Every State_Sync update of Lab received so far. */
  readonly updates: StateSyncUpdate[];
  /**
   * Reports the Data_Hall open again and waits for the acknowledgement, which the server sends
   * after every update that it sent before; returns the updates received since the last barrier.
   */
  barrier(): Promise<StateSyncUpdate[]>;
}

async function openClient(run: Run, hall: DataHallId): Promise<Client> {
  const before = run.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: run.admin.headers,
  });
  sockets.push(socket);
  const updates: StateSyncUpdate[] = [];
  let acks = 0;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data)) as Record<string, unknown>;
    if (message.type === OPEN_DATA_HALLS_ACK_TYPE) {
      acks += 1;
    } else if (!("type" in message) && message.connectionId === LAB) {
      updates.push(message as unknown as StateSyncUpdate);
    }
  });
  await once(socket, "open");
  await until(() => run.backend.hub.clientCount === before + 1, "the hub registered the socket");
  let seen = 0;
  const barrier = async (): Promise<StateSyncUpdate[]> => {
    const expected = acks + 1;
    socket.send(JSON.stringify({ type: OPEN_DATA_HALLS_MESSAGE_TYPE, dataHalls: [hall] }));
    await until(() => acks >= expected, "the open-data-halls acknowledgement arrived");
    const since = updates.slice(seen);
    seen = updates.length;
    return since;
  };
  await barrier();
  return { updates, barrier };
}

/** The `hall` part of the Data_Hall in the update. */
function hallPartOf(update: StateSyncUpdate | undefined, hall: DataHallId): HallPart {
  const part = update?.parts.find(
    (candidate): candidate is HallPart => candidate.kind === "hall" && candidate.dataHall === hall,
  );
  if (part === undefined) throw new Error(`expected a hall part of ${hall}`);
  return part;
}

function placementOf(state: LayoutAndState, key: string) {
  for (const row of state.dataHall.rows) {
    for (const rack of row.racks) {
      const placement = rack.placements.find(({ entityKey: at }) => at === key);
      if (placement !== undefined) return { rack: rack.id, firstSlot: placement.firstSlot };
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

const TEST_TIMEOUT_MS = 60_000;

describe("applying definitions on a started backend", () => {
  let run: Run;
  let hall: { id: DataHallId; regionName: string };
  let client: Client;
  /** The VM whose VM_Server the Layout_Definition moves. */
  let movedVm: ProviderId;
  /** The reported Fixture_Appliance whose key a Topology_Definition entry has. */
  let reportedAppliance: ProviderId;
  let beforeRestart: LayoutAndState;

  beforeAll(async () => {
    run = await started();
    hall = await labHall(run);
    client = await openClient(run, hall.id);
  }, TEST_TIMEOUT_MS);

  it(
    "Req 3.13: applying a Layout_Definition delivers one State_Sync update with the new Layout",
    async () => {
      const exported = await fetch(
        `${run.url}${withParams(ADMIN_ROUTES.layoutExport, {
          connectionId: LAB,
          regionName: hall.regionName,
        })}`,
        { headers: { cookie: run.admin.cookie } },
      );
      expect(exported.status).toBe(200);
      const definition = (await exported.json()) as LayoutDefinition;
      const vmEntries = definition.entries.filter(
        ({ equipmentKind }) => equipmentKind === COMPUTE_KINDS.vmServer,
      );
      expect(vmEntries.length).toBeGreaterThan(0);
      const [entry] = vmEntries;
      if (entry === undefined) throw new Error("expected a VM_Server entry");
      // The VM_Servers fill a VM_Rack from its first Rack_Slot, so the last one is free.
      const sameRack = definition.entries.filter(
        (other) =>
          other.rowPosition === entry.rowPosition && other.rackPosition === entry.rackPosition,
      );
      expect(sameRack.some(({ firstSlot }) => firstSlot === VM_SLOTS_PER_RACK)).toBe(false);
      expect(entry.firstSlot).not.toBe(VM_SLOTS_PER_RACK);
      movedVm = entry.providerId;
      entry.firstSlot = VM_SLOTS_PER_RACK;
      const vmKey = entityKey(LAB, movedVm);
      const before = await layoutAndState(run, hall.id);
      expect(placementOf(before, vmKey)?.firstSlot).not.toBe(VM_SLOTS_PER_RACK);

      await uploadAndApply(run, "layout", JSON.stringify(definition));
      const updates = await client.barrier();

      expect(updates).toHaveLength(1);
      const part = hallPartOf(updates[0], hall.id);
      expect(part.changes).toContainEqual({
        change: "placement",
        placement: expect.objectContaining({ entityKey: vmKey, firstSlot: VM_SLOTS_PER_RACK }),
      });
      // The Layout that the update delivers is the one served from now on.
      const after = await layoutAndState(run, hall.id);
      expect(placementOf(after, vmKey)?.firstSlot).toBe(VM_SLOTS_PER_RACK);
      for (const change of part.changes) {
        if (change.change === "placement") {
          expect(placementOf(after, change.placement.entityKey)).toEqual({
            rack: change.placement.rack,
            firstSlot: change.placement.firstSlot,
          });
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 5.12, 5.13, 5.15: applying a Topology_Definition delivers one update with the added items, and a reported item with an entry's key supersedes the entry and shows in the records",
    async () => {
      const before = await layoutAndState(run, hall.id);
      const reported = before.entities.find(({ kind }) => kind === FIXTURE_KINDS.appliance);
      if (reported === undefined) throw new Error("expected a reported Fixture_Appliance");
      reportedAppliance = reported.providerId;
      const appliance = (id: ProviderId, name: string) => ({
        kind: FIXTURE_KINDS.appliance,
        id,
        name,
        region: hall.regionName,
        availabilityZone: "none",
        fields: { serial: `SN-${id}` },
      });
      const file = {
        connectionId: LAB,
        regionName: hall.regionName,
        entities: [
          appliance(TOPOLOGY_APPLIANCE, "Topology appliance"),
          appliance(reportedAppliance, "Topology copy of a reported appliance"),
        ],
        components: [
          {
            kind: FIXTURE_KINDS.port,
            id: TOPOLOGY_PORT,
            name: "port1",
            entityId: TOPOLOGY_APPLIANCE,
            fields: { mac: "00:00:5e:00:53:41" },
          },
        ],
        links: [],
        memberships: [],
      };

      await uploadAndApply(run, "topology", JSON.stringify(file));
      await run.backend.administration.idle();
      const updates = await client.barrier();

      expect(updates).toHaveLength(1);
      const part = hallPartOf(updates[0], hall.id);
      const newKey = entityKey(LAB, TOPOLOGY_APPLIANCE);
      const reportedKey = entityKey(LAB, reportedAppliance);
      expect(part.changes).toContainEqual({
        change: "entity",
        entity: expect.objectContaining({ key: newKey, name: "Topology appliance" }),
      });
      expect(part.changes).toContainEqual({
        change: "placement",
        placement: expect.objectContaining({ entityKey: newKey }),
      });
      expect(part.changes).toContainEqual({
        change: "component",
        component: expect.objectContaining({
          key: componentKey(LAB, TOPOLOGY_PORT),
          entityKey: newKey,
        }),
      });
      // The superseded entry changes nothing: the reported Fixture_Appliance stays as reported.
      expect(
        part.changes.some(
          (change) => change.change === "entity" && change.entity.key === reportedKey,
        ),
      ).toBe(false);
      const after = await layoutAndState(run, hall.id);
      expect(after.entities.find(({ key }) => key === reportedKey)?.name).toBe(reported.name);
      expect(after.entities.some(({ key }) => key === newKey)).toBe(true);
      expect(placementOf(after, newKey)).toBeDefined();
      expect(after.components.some(({ key }) => key === componentKey(LAB, TOPOLOGY_PORT))).toBe(
        true,
      );

      const records = await getJson<AdminRecordsResponse>(run, ADMIN_ROUTES.records);
      expect(supersededKeys(records)).toEqual([reportedKey]);
      expect(run.problems).toEqual([]);
      beforeRestart = after;
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 3.14, 5.14: after a restart the Layout_Definition and the Topology_Definition stay in effect",
    async () => {
      for (const socket of sockets.splice(0)) socket.terminate();
      await run.backend.stop();
      const restarted = await started();
      expect(restarted.backend.storedLayoutProblems).toEqual([]);
      const restartedHall = await labHall(restarted);
      expect(restartedHall).toEqual(hall);

      const state = await layoutAndState(restarted, hall.id);
      expect(placementOf(state, entityKey(LAB, movedVm))?.firstSlot).toBe(VM_SLOTS_PER_RACK);
      expect(state.entities.some(({ key }) => key === entityKey(LAB, TOPOLOGY_APPLIANCE))).toBe(
        true,
      );
      expect(state.components.some(({ key }) => key === componentKey(LAB, TOPOLOGY_PORT))).toBe(
        true,
      );
      expect(state.dataHall).toEqual(beforeRestart.dataHall);

      const records = await getJson<AdminRecordsResponse>(restarted, ADMIN_ROUTES.records);
      expect(supersededKeys(records)).toEqual([entityKey(LAB, reportedAppliance)]);
      expect(restarted.problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});

/** The keys of the `topology-entry-superseded` records of Lab. */
function supersededKeys(records: AdminRecordsResponse): string[] {
  const lab = records.byConnection.find(({ connectionId }) => connectionId === LAB);
  return (lab?.records ?? []).flatMap((record) =>
    record.source === "inventory" && record.problem.kind === "topology-entry-superseded"
      ? [record.problem.key]
      : [],
  );
}
