// Smoke test of the example Backend_Configuration (tasks.md, task 17.2; Req 1.1, 2.1, 8.1, 8.2,
// 8.12). It reads `config/example.simulated.json` the way `main.ts` does and starts the backend
// in-process through `createBackend` with the compiled Extension modules (`EXTENSION_MODULES`).
// Two things differ from `npm run start:example`: the server listens on an ephemeral port, and
// the SQLite file lies in a fresh temporary directory, so the test never writes into
// `packages/backend/var/`. The adapters, the State_Sync, and the scheduler run on a fake clock
// with fake timers and a fake simulation ticker, so the run is fast and the example's seeds give
// the same Inventory every time; only HTTP and the socket run on real time, and the test waits on
// real events only (a served list, a registered socket, a received update), never a fixed sleep.
//
// The script: start the backend, which runs the first refresh of every Cloud_Connection at once;
// request the Data_Hall list, `/` (the client build where it exists, else 404, task 17.3), and
// the Layout and state of every Data_Hall over HTTP; open the
// State_Sync socket and report one open Data_Hall; move the fake clock until an update of that
// Data_Hall arrives; stop the backend and check that nothing is left running.
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPUTE_KINDS,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  type HallPart,
  isOpenDataHallsAck,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type OpenDataHallsMessage,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { fakeAdapterRuntime } from "../test/support/fake-runtime.js";
import { type Backend, type BackendProblem, createBackend } from "./backend.js";
import { readConfigFile } from "./config/load-config.js";
import { startupFaultReport } from "./config/validate-config.js";
import { EXTENSION_MODULES } from "./extensions/modules.js";
import { SqliteStorage } from "./storage/sqlite-storage.js";

const PACKAGE_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The `--config` argument of the root `start:example` script, relative to the package. */
const EXAMPLE_ARGUMENT = "config/example.simulated.json";

/** The fake clock's time at startup: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);
/** The example's Refresh_Interval, 30 seconds. */
const REFRESH_INTERVAL_MS = 30_000;
/** The example's Cloud_Connections and the Data_Halls each one has: one Region and two Regions. */
const PRIVATE = "sim-private";
const PUBLIC = "sim-public";
const EXPECTED_HALLS: Readonly<Record<string, number>> = { [PRIVATE]: 1, [PUBLIC]: 2 };

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now();
  while (!(await condition())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting until ${what}.`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** Lets every settled refresh attempt and Change_Event be handled while the fake clock stands still. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

async function getJson<T>(url: string): Promise<{ status: number; body: T }> {
  const response = await fetch(url);
  return { status: response.status, body: (await response.json()) as T };
}

function textOf(data: WebSocket.RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

const hallParts = (updates: readonly StateSyncUpdate[]): HallPart[] =>
  updates.flatMap(({ parts }) => parts.filter((part): part is HallPart => part.kind === "hall"));

/** A hall part that only a client with the Data_Hall open receives whole (Req 8.12, 8.13). */
const beyondHallHealth = (part: HallPart): boolean =>
  part.changes.some(({ change }) => change !== "data-hall-health") ||
  part.associations.added.length > 0 ||
  part.associations.removed.length > 0;

describe("smoke test of the example Backend_Configuration", () => {
  it("serves the Data_Halls of both simulated Cloud_Connections, sends the updates of an open Data_Hall, and stops cleanly", async () => {
    // Read the file as `main.ts` does for `npm run start:example`, which runs in the package directory.
    const file = await readConfigFile({
      argv: ["--config", EXAMPLE_ARGUMENT],
      cwd: PACKAGE_DIRECTORY,
    });
    if (!file.ok) {
      expect.fail(startupFaultReport(file.faults));
    }

    const directory = mkdtempSync(join(tmpdir(), "rackwalk-smoke-"));
    directories.push(directory);
    const sqlitePath = join(directory, "rackwalk.sqlite");
    const { time, ticker } = fakeAdapterRuntime(START);
    const problems: BackendProblem[] = [];
    const created = await createBackend(file.value, EXTENSION_MODULES, time, {
      baseDirectory: dirname(file.path),
      sqlitePath,
      listen: { port: 0 },
      timers: time,
      ticker,
      env: {},
      onProblem: (problem) => problems.push(problem),
    });
    if (!created.ok) {
      expect.fail(startupFaultReport(created.faults));
    }
    const backend: Backend = created.backend;
    let socket: WebSocket | undefined;
    try {
      // Req 1.1: the Inventory_Service loaded both Cloud_Connections with their simulated settings.
      expect(backend.sqlitePath).toBe(sqlitePath);
      // The temporary file, not the example's `packages/backend/var/rackwalk.sqlite`.
      const fromVar = relative(join(PACKAGE_DIRECTORY, "var"), backend.sqlitePath);
      expect(fromVar === "" || (!isAbsolute(fromVar) && !fromVar.startsWith(".."))).toBe(false);
      expect(
        backend.config.cloudConnections.map(({ id, simSettings }) => [id, simSettings?.seed]),
      ).toEqual([
        [PRIVATE, 1001],
        [PUBLIC, 2002],
      ]);
      const { url, port } = await backend.start();
      expect(url).toBe(`http://127.0.0.1:${port}`);
      expect(port).toBeGreaterThan(0);
      expect([...backend.sync.connectionIds].sort()).toEqual([PRIVATE, PUBLIC]);

      // Req 2.1: the first retrieval ran at start, before the fake clock moved.
      const listUrl = `${url}${HALL_DATA_ROUTES.dataHallList}`;
      let list: DataHallListResponse | undefined;
      await until(async () => {
        const { status, body } = await getJson<DataHallListResponse>(listUrl);
        expect(status).toBe(200);
        list = body;
        return body.dataHalls.length >= 3;
      }, "the Data_Hall list holds the Data_Halls of the first refresh");
      expect(time.now()).toBe(START);
      for (const id of backend.sync.connectionIds) {
        expect(backend.sync.state(id)?.connectionStatus.lastSuccessfulRefresh, id).toBe(START);
      }

      // Req 8.1: one entry per Region of each Cloud_Connection, with its identifier, Region name,
      // Cloud_Connection identifier and name, and Health_State.
      const summaries = list?.dataHalls ?? [];
      expect(summaries).toHaveLength(3);
      expect(new Set(summaries.map(({ id }) => id)).size).toBe(3);
      const names: Record<string, string> = {
        [PRIVATE]: "Simulated private cloud",
        [PUBLIC]: "Simulated public cloud",
      };
      for (const [connectionId, count] of Object.entries(EXPECTED_HALLS)) {
        const ofConnection = summaries.filter((summary) => summary.connectionId === connectionId);
        expect(ofConnection, connectionId).toHaveLength(count);
        for (const summary of ofConnection) {
          expect(summary.connectionName).toBe(names[connectionId]);
          expect(summary.regionName).not.toBe("");
          expect(["Healthy", "Degraded", "Critical", "Unknown"]).toContain(summary.health);
        }
      }
      expect(list?.extensions.map(({ name }) => name)).toEqual(
        backend.registry.declarations.map(({ name }) => name),
      );

      // The example serves the client build at `/` where it exists (task 17.3). Before the
      // client is built, the directory is missing, which is no fault: `/` answers 404 and the
      // hall data routes above work all the same.
      const clientAssetsDir = backend.config.parsed.server.clientAssetsDir;
      expect(clientAssetsDir).toBeDefined();
      const clientIndex = join(resolve(dirname(file.path), clientAssetsDir ?? ""), "index.html");
      const root = await fetch(`${url}/`);
      await root.arrayBuffer();
      if (existsSync(clientIndex)) {
        expect(root.status).toBe(200);
        expect(root.headers.get("content-type")).toMatch(/^text\/html/);
      } else {
        expect(root.status).toBe(404);
      }

      // Req 8.2: the Layout and state of every Data_Hall, with Rows, Racks, and placements.
      for (const summary of summaries) {
        const { status, body } = await getJson<LayoutAndState>(
          `${url}${layoutAndStatePath(summary.id)}`,
        );
        expect(status, summary.id).toBe(200);
        expect(body.dataHall.id).toBe(summary.id);
        expect(body.dataHall.connectionId).toBe(summary.connectionId);
        expect(body.dataHall.regionName).toBe(summary.regionName);
        expect(body.health.dataHall.state).toBe(summary.health);

        const rows = body.dataHall.rows;
        // Two Availability_Zones per Region, each in a Row of its own.
        expect(new Set(rows.map(({ availabilityZone }) => availabilityZone)).size).toBe(2);
        const racks = rows.flatMap((row) => row.racks);
        const placements = racks.flatMap((rack) => rack.placements);
        expect(placements.length, summary.id).toBeGreaterThan(0);
        const entityKeys = new Set(body.entities.map(({ key }) => key));
        for (const placement of placements) {
          expect(entityKeys.has(placement.entityKey)).toBe(true);
        }
        const rackKinds = new Set(racks.map(({ rackKind }) => rackKind));
        const kinds = new Set(body.entities.map(({ kind }) => kind));
        const hosting = body.associations.filter(
          ({ associationKind }) => associationKind === COMPUTE_KINDS.hostingAssociation,
        );
        expect(kinds.has(COMPUTE_KINDS.vm)).toBe(true);
        if (summary.connectionId === PRIVATE) {
          expect(rackKinds).toEqual(new Set([COMPUTE_KINDS.hostRack, COMPUTE_KINDS.vmRack]));
          expect(kinds.has(COMPUTE_KINDS.host)).toBe(true);
          expect(hosting.length).toBeGreaterThan(0);
        } else {
          // The hide-Hosts setting: VM_Racks only, and no Hosting_Association (Req 1.14).
          expect(rackKinds).toEqual(new Set([COMPUTE_KINDS.vmRack]));
          expect(kinds.has(COMPUTE_KINDS.host)).toBe(false);
          expect(hosting).toEqual([]);
        }
      }

      // Req 8.12: open the State_Sync socket and report the Data_Hall of sim-private as open.
      const opened = summaries.find(({ connectionId }) => connectionId === PRIVATE)?.id;
      if (opened === undefined) {
        throw new Error(`expected a Data_Hall of ${PRIVATE}`);
      }
      const ws = new WebSocket(`${url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`);
      socket = ws;
      const received: StateSyncUpdate[] = [];
      ws.on("message", (data) => {
        // The acknowledgement of the open message is not an update.
        const message = JSON.parse(textOf(data)) as StateSyncServerMessage;
        if (!isOpenDataHallsAck(message)) {
          received.push(message);
        }
      });
      await once(ws, "open");
      await until(() => backend.hub.clientCount === 1, "the hub registered the socket");
      const message: OpenDataHallsMessage = {
        type: OPEN_DATA_HALLS_MESSAGE_TYPE,
        dataHalls: [opened],
      };
      ws.send(JSON.stringify(message));

      // Within two Refresh_Intervals a full refresh changes the Cloud_Connection_Status of the
      // open Data_Hall, so its whole hall part reaches the client, which shows that the hub
      // registered the open Data_Hall. The other Data_Halls stay closed for the client.
      const openUpdateArrived = (): boolean =>
        hallParts(received).some((part) => part.dataHall === opened && beyondHallHealth(part));
      for (let step = 0; step < (2 * REFRESH_INTERVAL_MS) / 1_000 && !openUpdateArrived(); step++) {
        // Give the socket time to deliver what the previous step sent before moving on.
        await new Promise((done) => setTimeout(done, 5));
        time.advance(1_000);
        ticker.tick();
        await flush();
      }
      await until(openUpdateArrived, `an update of the open Data_Hall ${opened} arrived`);
      const closedParts = hallParts(received).filter(({ dataHall }) => dataHall !== opened);
      expect(closedParts.every((part) => !beyondHallHealth(part))).toBe(true);
      expect(problems).toEqual([]);

      // Stop: the socket is closed with 1001, the hub has no client, no fake timer or simulation
      // ticker is left, the server no longer listens, and the SQLite file is closed.
      const closed = once(ws, "close");
      await backend.stop();
      const [code] = (await closed) as [number, Buffer];
      expect(code).toBe(1001);
      expect(backend.hub.clientCount).toBe(0);
      expect(time.pendingTimers()).toBe(0);
      expect(ticker.running()).toBe(0);
      expect(backend.server.server.listening).toBe(false);
      expect(problems).toEqual([]);

      // The temporary SQLite file holds the stored Layout of every Data_Hall.
      const storage = SqliteStorage.open(sqlitePath);
      try {
        const stored = storage.loadLayouts();
        expect(stored.problems).toEqual([]);
        expect(stored.dataHalls.map(({ id }) => id).sort()).toEqual(
          summaries.map(({ id }) => id).sort(),
        );
      } finally {
        storage.close();
      }
    } finally {
      socket?.terminate();
      await backend.stop();
    }
  }, 60_000);
});
