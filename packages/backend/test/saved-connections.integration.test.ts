// Saved Cloud_Connection integration test (administration tasks.md, task 12.3; Req 1.3, 1.6, 1.7,
// 1.17). The whole backend runs in-process through `createSignedInBackend`, on a fake clock with
// fake timers, over a SQLite file in a temporary directory, with one configured simulated
// Cloud_Connection and the credential key of `storage.credentialKey` in the test environment. An
// Administrator signs in through the real sign-in routes and uses the admin routes over real HTTP;
// the State_Sync socket shows what every Rackwalk_Client receives.
// - A create through the routes makes its Data_Halls appear in the `data-hall-list` while the fake
//   clock stands still, so without waiting for the Refresh_Interval (Req 1.3).
// - A change re-retrieves the Inventory at once, and the scheduler's entry of the Cloud_Connection
//   is replaced: its next refresh falls one Refresh_Interval after the change, not on the timer of
//   the create (design choice 17). The Refresh_Interval is one setting for every Cloud_Connection,
//   so the replaced entry has the same interval.
// - A delete removes its Data_Halls from every client's list, its stored Layouts, its applied
//   Layout_Definitions, and its saved row and ciphertexts (Req 1.6).
// - A restart over the same file loads the saved and the configured Cloud_Connection and
//   refreshes both at startup, and the saved one keeps its identifier and its credentials (Req 1.7).
// - A configured identifier equal to a saved one stops startup with the `id-collision` fault that
//   names both (Req 1.17).
// HTTP and the socket run on real time, and the test waits on real events only; the fake clock
// moves in one-second steps.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AdminTestResult,
  type AdminUploadResult,
  COMPUTE_KINDS,
  type ConnectionId,
  type ConnectionView,
  type DataHallListPart,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ADMIN_ROUTES } from "../src/administration/routes.js";
import { createBackend } from "../src/backend.js";
import { startupFaultReport } from "../src/config/validate-config.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import { withAccessAndAudit } from "./support/access-config.js";
import { FakeIdentityProvider } from "./support/fake-identity-provider.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import { MemoryAuditOutput } from "./support/memory-audit-output.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);
/** The fake clock's time at the restart, one hour later. */
const RESTART = START + 3_600_000;
/** The longest Refresh_Interval, so a test sees the refreshes it waits for and few others. */
const REFRESH_INTERVAL_MS = 300_000;
const CONFIGURED = "configured" as ConnectionId;
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
const ENV = { [KEY_ENV]: randomBytes(32).toString("base64") };
const SECRET = "saved-connection-secret-value-12";

/** Simulated_Adapter settings of 2 Data_Halls, each with 1 Host and `vms` VMs. */
function simulated(seed: number, vms = 2) {
  return {
    seed,
    regionCount: 2,
    availabilityZonesPerRegion: 1,
    hostsPerAvailabilityZone: 1,
    vmsPerAvailabilityZone: vms,
  };
}

function configWith(cloudConnections: readonly object[]) {
  return {
    refreshIntervalSeconds: REFRESH_INTERVAL_MS / 1_000,
    storage: { credentialKey: { secretRef: { env: KEY_ENV } } },
    cloudConnections,
  };
}

const CONFIG = configWith([
  { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: simulated(9701) },
]);

/** The create request of the saved Cloud_Connection. */
const CREATE = {
  adapterType: "simulated",
  name: "Saved lab",
  simulated: simulated(9702),
  credentials: { token: SECRET },
};

interface ConnectionSaved {
  readonly connection: ConnectionView;
  readonly authentication: AdminTestResult;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly time: FakeTime;
  readonly admin: SignedInUser;
}

const runs: SignedInBackend[] = [];
const sockets: WebSocket[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const run of runs.splice(0)) await run.backend.stop();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A SQLite file path in a new temporary directory that `afterEach` removes. */
function sqliteFile(): string {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-saved-connections-"));
  directories.push(directory);
  return join(directory, "rackwalk.sqlite");
}

/** Starts the backend over the SQLite file and signs an Administrator in. */
async function started(sqlitePath: string, at = START): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(at);
  const signed = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    sqlitePath,
    timers: time,
    ticker,
    env: ENV,
  });
  runs.push(signed);
  const { url } = await signed.start();
  const admin = await signed.signIn("Administrator");
  return { signed, url, time, admin };
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const begin = Date.now();
  while (!(await condition())) {
    if (Date.now() - begin > timeoutMs) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** Lets settled promises be handled. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

/** Moves the fake clock in one-second steps, letting the async work of each step run. */
async function advance(time: FakeTime, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    time.advance(Math.min(1_000, ms - elapsed));
    await flush();
  }
}

/** Sends an admin request as the Administrator, with a JSON body where one is given. */
async function adminRequest(
  run: Run,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  rawBody?: string,
): Promise<Response> {
  const headers: Record<string, string> = { ...run.admin.headers };
  let text: string | undefined = rawBody;
  if (body !== undefined) text = JSON.stringify(body);
  if (text !== undefined) headers["content-type"] = "application/json";
  return fetch(`${run.url}${path}`, {
    method,
    headers,
    ...(text !== undefined ? { body: text } : {}),
  });
}

function connectionPath(id: ConnectionId): string {
  return ADMIN_ROUTES.connection.replace(":connectionId", encodeURIComponent(id));
}

function layoutExportPath(id: ConnectionId, regionName: string): string {
  return ADMIN_ROUTES.layoutExport
    .replace(":connectionId", encodeURIComponent(id))
    .replace(":regionName", encodeURIComponent(regionName));
}

/** Creates the saved Cloud_Connection through the routes and gives its identifier. */
async function create(run: Run): Promise<ConnectionId> {
  const response = await adminRequest(run, "POST", ADMIN_ROUTES.connections, CREATE);
  const text = await response.text();
  expect(response.status, text).toBe(201);
  expect(text).not.toContain(SECRET);
  const saved = JSON.parse(text) as ConnectionSaved;
  expect(saved.authentication).toEqual({ ok: true });
  expect(saved.connection).toMatchObject({ name: "Saved lab", definedInConfiguration: false });
  return saved.connection.id;
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

/** Opens the Administrator's State_Sync socket and gives the updates that it receives. */
async function openSocket(run: Run): Promise<StateSyncUpdate[]> {
  const before = run.signed.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: run.admin.headers,
  });
  sockets.push(socket);
  const updates: StateSyncUpdate[] = [];
  socket.on("message", (data) => {
    const message = JSON.parse(textOf(data)) as StateSyncServerMessage;
    if (!("type" in message)) updates.push(message);
  });
  await until(
    () => run.signed.backend.hub.clientCount === before + 1,
    "the hub registered the socket",
  );
  return updates;
}

/** The `data-hall-list` parts of one Cloud_Connection among the received updates. */
function listParts(updates: readonly StateSyncUpdate[], id: ConnectionId): DataHallListPart[] {
  return updates
    .filter((update) => update.connectionId === id)
    .flatMap((update) => update.parts)
    .filter((part): part is DataHallListPart => part.kind === "data-hall-list");
}

/** The Data_Halls of one Cloud_Connection in the Data_Hall list route, sorted by identifier. */
async function listedHalls(run: Run, id: ConnectionId): Promise<{ id: string; region: string }[]> {
  const response = await fetch(`${run.url}${HALL_DATA_ROUTES.dataHallList}`, {
    headers: { cookie: run.admin.cookie },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as DataHallListResponse;
  return body.dataHalls
    .filter((hall) => hall.connectionId === id)
    .map((hall) => ({ id: hall.id, region: hall.regionName }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function lastRefresh(run: Run, id: ConnectionId): number | null | undefined {
  return run.signed.backend.sync.state(id)?.connectionStatus.lastSuccessfulRefresh;
}

function vmCount(run: Run, id: ConnectionId): number {
  const entities = run.signed.backend.sync.state(id)?.inventory.entities ?? [];
  return entities.filter((entity) => entity.kind === COMPUTE_KINDS.vm).length;
}

/** What the SQLite file holds for one Cloud_Connection, read through a second connection. */
function storedOf(sqlitePath: string, id: ConnectionId) {
  const storage = SqliteStorage.open(sqlitePath);
  try {
    return {
      saved: storage.loadSavedConnections((json) => json).connections.some((row) => row.id === id),
      credentials: storage.loadCredentials(id).length,
      layouts: storage
        .loadLayouts()
        .dataHalls.filter((hall) => hall.connectionId === id)
        .map((hall) => hall.id)
        .sort(),
      layoutDefinitions: storage
        .loadAppliedDefinitions("layout", (json) => json)
        .definitions.filter((row) => row.connectionId === id)
        .map((row) => row.dataHall),
      idUsed: storage.isConnectionIdUsed(id),
    };
  } finally {
    storage.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("saved Cloud_Connections on a started backend", () => {
  it("shows the Data_Halls of a created Cloud_Connection without waiting for the Refresh_Interval (Req 1.3)", async () => {
    const run = await started(sqliteFile());
    await until(() => lastRefresh(run, CONFIGURED) === START, "the configured one refreshed");
    const updates = await openSocket(run);

    const id = await create(run);
    await until(
      () => listParts(updates, id).some((part) => part.added.length === 2),
      "the Data_Hall list received the new Data_Halls",
    );
    // The fake clock never moved: no interval tick brought them.
    expect(run.time.now()).toBe(START);
    expect(lastRefresh(run, id)).toBe(START);
    const added = listParts(updates, id).flatMap((part) => part.added);
    expect(added.map((hall) => hall.connectionName)).toEqual(["Saved lab", "Saved lab"]);
    expect((await listedHalls(run, id)).map((hall) => hall.id).sort()).toEqual(
      added.map((hall) => hall.id).sort(),
    );
  });

  it("re-retrieves on a change and replaces the scheduler entry (Req 1.3)", async () => {
    const run = await started(sqliteFile());
    const id = await create(run);
    await run.signed.backend.administration.idle();
    expect(lastRefresh(run, id)).toBe(START);
    expect(vmCount(run, id)).toBe(4);

    await advance(run.time, 100_000);
    const changed = await adminRequest(run, "PUT", connectionPath(id), {
      adapterType: "simulated",
      simulated: simulated(9702, 3),
    });
    expect(changed.status, await changed.text()).toBe(200);
    await run.signed.backend.administration.idle();
    // The change re-retrieved at once, with the new settings.
    expect(lastRefresh(run, id)).toBe(START + 100_000);
    expect(vmCount(run, id)).toBe(6);

    // The timer of the create would fire one Refresh_Interval after the create; it was replaced.
    await advance(run.time, REFRESH_INTERVAL_MS - 100_000);
    await until(
      () => lastRefresh(run, CONFIGURED) === START + REFRESH_INTERVAL_MS,
      "the configured one refreshed on its interval",
    );
    expect(lastRefresh(run, id)).toBe(START + 100_000);

    // The replaced entry ticks one Refresh_Interval after the change.
    await advance(run.time, 100_000);
    await until(
      () => lastRefresh(run, id) === START + 100_000 + REFRESH_INTERVAL_MS,
      "the changed one refreshed one Refresh_Interval after the change",
    );
  });

  it("removes the Data_Halls, the stored Layouts, and the definitions on a delete (Req 1.6)", async () => {
    const sqlitePath = sqliteFile();
    const run = await started(sqlitePath);
    const updates = await openSocket(run);
    const id = await create(run);
    await run.signed.backend.administration.idle();
    const halls = await listedHalls(run, id);
    expect(halls).toHaveLength(2);
    const [first] = halls as [{ id: string; region: string }];

    // Apply a Layout_Definition to one of its Data_Halls: the exported file, uploaded and applied.
    const exported = await adminRequest(run, "GET", layoutExportPath(id, first.region));
    expect(exported.status).toBe(200);
    const uploaded = await adminRequest(
      run,
      "POST",
      ADMIN_ROUTES.layoutUpload,
      undefined,
      await exported.text(),
    );
    expect(uploaded.status).toBe(200);
    const upload = (await uploaded.json()) as AdminUploadResult;
    if (!upload.valid) throw new Error(`the upload failed: ${JSON.stringify(upload.errors)}`);
    const applied = await adminRequest(
      run,
      "POST",
      ADMIN_ROUTES.layoutApply.replace(":token", encodeURIComponent(upload.token)),
    );
    expect(applied.status, await applied.text()).toBe(204);

    const before = storedOf(sqlitePath, id);
    expect(before).toMatchObject({ saved: true, credentials: 1, layoutDefinitions: [first.id] });
    expect(before.layouts).toEqual(halls.map((hall) => hall.id));

    const deleted = await adminRequest(run, "DELETE", connectionPath(id));
    expect(deleted.status, await deleted.text()).toBe(204);

    await until(
      () => listParts(updates, id).some((part) => part.removed.length === 2),
      "the Data_Hall list received the removal",
    );
    const removed = listParts(updates, id).flatMap((part) => part.removed);
    expect([...removed].sort()).toEqual(halls.map((hall) => hall.id));
    expect(await listedHalls(run, id)).toEqual([]);
    expect(run.signed.backend.inventory.connection(id)).toBeUndefined();
    expect(run.signed.backend.sync.state(id)).toBeUndefined();
    expect((await adminRequest(run, "GET", layoutExportPath(id, first.region))).status).toBe(404);
    expect(storedOf(sqlitePath, id)).toEqual({
      saved: false,
      credentials: 0,
      layouts: [],
      layoutDefinitions: [],
      idUsed: true,
    });
  });

  it("keeps the saved Cloud_Connection and its identifier over a restart, and loads and refreshes both at startup (Req 1.7)", async () => {
    const sqlitePath = sqliteFile();
    const first = await started(sqlitePath);
    const id = await create(first);
    await first.signed.backend.administration.idle();
    const halls = await listedHalls(first, id);
    await first.signed.backend.stop();

    const second = await started(sqlitePath, RESTART);
    expect([...second.signed.backend.inventory.connections.keys()]).toEqual([CONFIGURED, id]);
    await until(
      () => lastRefresh(second, CONFIGURED) === RESTART && lastRefresh(second, id) === RESTART,
      "both Cloud_Connections refreshed at startup",
    );
    // The credential was decrypted under the key: the saved one is not Unavailable.
    expect(second.signed.backend.inventory.connection(id)?.availability.unavailable).toBe(false);
    expect(await listedHalls(second, id)).toEqual(halls);

    const listed = await adminRequest(second, "GET", ADMIN_ROUTES.connections);
    const text = await listed.text();
    expect(listed.status).toBe(200);
    expect(text).not.toContain(SECRET);
    const views = JSON.parse(text) as ConnectionView[];
    expect(views.map((view) => [view.id, view.name, view.definedInConfiguration])).toEqual([
      [CONFIGURED, "Configured", true],
      [id, "Saved lab", false],
    ]);
  });

  it("stops startup with the id-collision fault where a configured identifier is a saved one (Req 1.17)", async () => {
    const sqlitePath = sqliteFile();
    const run = await started(sqlitePath);
    const id = await create(run);
    await run.signed.backend.administration.idle();
    await run.signed.backend.stop();

    const { time, ticker } = fakeAdapterRuntime(RESTART);
    const config = configWith([
      { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: simulated(9701) },
      { id, name: "Clash", adapterType: "simulated", simulated: simulated(9703) },
    ]);
    const result = await createBackend(withAccessAndAudit(config), EXTENSION_MODULES, time, {
      plainHttpForTests: true,
      identityProvider: new FakeIdentityProvider(),
      auditOutput: new MemoryAuditOutput(),
      listen: { host: "127.0.0.1", port: 0 },
      sqlitePath,
      timers: time,
      ticker,
      env: ENV,
    });
    if (result.ok) {
      await result.backend.stop();
      throw new Error("expected startup to stop with the id-collision fault");
    }
    expect(result.faults).toEqual([
      expect.objectContaining({
        type: "id-collision",
        id,
        connections: [{ position: 2, name: "Clash", id }],
        savedConnections: [{ id, name: "Saved lab" }],
      }),
    ]);
    const report = startupFaultReport(result.faults);
    expect(report).toContain("Clash");
    expect(report).toContain('"Saved lab"');
    expect(report).toContain(id);
  });
});
