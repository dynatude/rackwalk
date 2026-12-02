// Smoke test of the example Backend_Configuration (hall-model task 17.2; Req 1.1, 2.1, 8.1, 8.2,
// 8.12; access-and-audit task 9.3). It reads `config/example.simulated.json` the way `main.ts`
// does and starts the backend in-process through `createBackend` with the compiled Extension
// modules (`EXTENSION_MODULES`). These things differ from `npm run start:example`: the server
// listens on an ephemeral port; the SQLite file lies in a fresh temporary directory, so the test
// never writes into `packages/backend/var/`; and the material that a developer supplies for the
// example (the TLS certificate and key, the Identity_Provider, and its client secret; see the
// file's header) is replaced by test doubles. The first test runs with the test options
// `plainHttpForTests`, a FakeIdentityProvider, and a MemoryAuditOutput, and signs in a Member
// through the example's own `/auth/sign-in` and `/auth/callback` routes. The second starts the
// example over HTTPS, with a self-signed certificate and key made at test time in a temporary
// copy of the `var/tls/` directory that the example names and a placeholder client secret in its
// environment variable, so it checks that the developer steps of the header are enough to start.
// The adapters, the State_Sync, and the scheduler run on a fake clock with fake timers and a fake
// simulation ticker, so the run is fast and the example's seeds give the same Inventory every
// time; only HTTP and the socket run on real time, and the test waits on real events only (a
// served list, a registered socket, a received update), never a fixed sleep.
//
// The script of the first test: start the backend, which runs the first refresh of every
// Cloud_Connection at once; sign in; request the Data_Hall list, `/` (the client build where it
// exists, else 404, task 17.3), and the Layout and state of every Data_Hall over HTTP with the
// Session cookie; open the State_Sync socket from the example's publicUrl origin and report one
// open Data_Hall; move the fake clock until an update of that Data_Hall arrives; stop the backend,
// which ends the Session, and check the Audit_Entries and that nothing is left running.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUTH_PATHS,
  COMPUTE_KINDS,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  type HallPart,
  type LayoutAndState,
  layoutAndStatePath,
  OPEN_DATA_HALLS_MESSAGE_TYPE,
  type OpenDataHallsMessage,
  SESSION_ENDED_CLOSE_CODE,
  STATE_SYNC_PATH,
  type StateSyncServerMessage,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { GENERIC_KINDS } from "@rackwalk/extension-generic";
import { NETWORK_FIELDS, NETWORK_KINDS } from "@rackwalk/extension-network";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { callbackQuery, FakeIdentityProvider } from "../test/support/fake-identity-provider.js";
import { fakeAdapterRuntime } from "../test/support/fake-runtime.js";
import { MemoryAuditOutput } from "../test/support/memory-audit-output.js";
import { selfSignedCertificate } from "../test/support/self-signed-certificate.js";
import { SESSION_COOKIE_NAME } from "./auth/gate.js";
import { SIGN_IN_COOKIE_NAME } from "./auth/sign-in-routes.js";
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

async function getJson<T>(url: string, cookie: string): Promise<{ status: number; body: T }> {
  const response = await fetch(url, { headers: { cookie } });
  return { status: response.status, body: (await response.json()) as T };
}

/** The `name=value` pair of the cookie `name` that a response sets. */
function setCookie(response: Response, name: string): string {
  const pair = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0] ?? "")
    .find((candidate) => candidate.startsWith(`${name}=`));
  if (pair === undefined || pair === `${name}=`) {
    throw new Error(`The response sets no cookie ${name}.`);
  }
  return pair;
}

/**
 * Signs in through the example's sign-in routes as a browser would, against the
 * FakeIdentityProvider, and returns the Session cookie as a `cookie` header value.
 */
async function signIn(url: string): Promise<string> {
  const start = await fetch(`${url}${AUTH_PATHS.signIn}?returnTo=%2F`, { redirect: "manual" });
  await start.arrayBuffer();
  expect(start.status).toBe(302);
  const authorizationUrl = start.headers.get("location") ?? "";
  const callback = await fetch(`${url}${AUTH_PATHS.callback}?${callbackQuery(authorizationUrl)}`, {
    headers: { cookie: setCookie(start, SIGN_IN_COOKIE_NAME) },
    redirect: "manual",
  });
  await callback.arrayBuffer();
  expect(callback.status).toBe(303);
  expect(callback.headers.get("location")).toBe("/");
  return setCookie(callback, SESSION_COOKIE_NAME);
}

/** One GET over HTTPS that trusts `ca` only; the status and the headers of the answer. */
function httpsGet(
  url: string,
  ca: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((done, fail) => {
    const request = httpsRequest(url, { method: "GET", ca }, (response) => {
      response.resume();
      response.on("end", () =>
        done({ status: response.statusCode ?? 0, headers: response.headers }),
      );
    });
    request.on("error", fail);
    request.end();
  });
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
    const audit = new MemoryAuditOutput();
    expect(file.value).toMatchObject({
      storage: { credentialKey: { secretRef: { env: "RACKWALK_CREDENTIAL_KEY" } } },
    });
    const created = await createBackend(file.value, EXTENSION_MODULES, time, {
      baseDirectory: dirname(file.path),
      sqlitePath,
      listen: { port: 0 },
      timers: time,
      ticker,
      // No RACKWALK_CREDENTIAL_KEY either: the example names `storage.credentialKey`, which only
      // saved Cloud_Connections with credentials need, so the backend starts without it.
      env: {},
      onProblem: (problem) => problems.push(problem),
      // In place of the certificate, the Identity_Provider, and the client secret that a
      // developer supplies (the example's header); the second test starts with TLS.
      plainHttpForTests: true,
      // Signs in the Member "member-1" of the group rackwalk-users, which the example maps to
      // the Role Member.
      identityProvider: new FakeIdentityProvider(),
      auditOutput: audit,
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

      // access-and-audit: the hall data is behind the sign-in, and the example's role groups
      // give the fake Identity_Provider's User a Session.
      const listUrl = `${url}${HALL_DATA_ROUTES.dataHallList}`;
      const anonymous = await fetch(listUrl);
      await anonymous.arrayBuffer();
      expect(anonymous.status).toBe(401);
      const cookie = await signIn(url);

      // Req 2.1: the first retrieval ran at start, before the fake clock moved.
      let list: DataHallListResponse | undefined;
      await until(async () => {
        const { status, body } = await getJson<DataHallListResponse>(listUrl, cookie);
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
      const root = await fetch(`${url}/`, { headers: { cookie }, redirect: "manual" });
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
          cookie,
        );
        expect(status, summary.id).toBe(200);
        expect(body.dataHall.id).toBe(summary.id);
        expect(body.dataHall.connectionId).toBe(summary.connectionId);
        expect(body.dataHall.regionName).toBe(summary.regionName);
        expect(body.health.dataHall.state).toBe(summary.health);

        const rows = body.dataHall.rows;
        // Two Availability_Zones per Region, each in a Row of its own, and the Row without an
        // Availability_Zone that holds the Generic_Resources of no single zone (generic-resources
        // Req 2.2) and, where Hosts are shown, the spine Switches (network-topology Req 3.2).
        const zones = new Set(rows.map(({ availabilityZone }) => availabilityZone));
        expect(zones.size).toBe(3);
        expect(zones.has(null)).toBe(true);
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
          // The Network_Extension's default counts add leaf and spine Switches in Network_Racks
          // (network-topology Req 3.1, 11.2).
          expect(rackKinds).toEqual(
            new Set([
              COMPUTE_KINDS.hostRack,
              COMPUTE_KINDS.vmRack,
              GENERIC_KINDS.rack,
              GENERIC_KINDS.storageRack,
              NETWORK_KINDS.networkRack,
            ]),
          );
          expect(kinds.has(COMPUTE_KINDS.host)).toBe(true);
          expect(kinds.has(NETWORK_KINDS.switch)).toBe(true);
          expect(hosting.length).toBeGreaterThan(0);
        } else {
          // The hide-Hosts setting: VM_Racks only, and no Hosting_Association (Req 1.14). The
          // Simulated_Adapter then reports no leaf or spine Switch (network-topology decisions
          // item 31), but the default subnets and virtual network still give Virtual_Switches in
          // Network_Racks (network-topology Req 11.25 to 11.28).
          expect(rackKinds).toEqual(
            new Set([
              COMPUTE_KINDS.vmRack,
              GENERIC_KINDS.rack,
              GENERIC_KINDS.storageRack,
              NETWORK_KINDS.networkRack,
            ]),
          );
          expect(kinds.has(COMPUTE_KINDS.host)).toBe(false);
          const switches = body.entities.filter(({ kind }) => kind === NETWORK_KINDS.switch);
          expect(switches.length).toBeGreaterThan(0);
          for (const { fields } of switches) {
            expect(fields[NETWORK_FIELDS.represents]).toBeDefined();
          }
          expect(hosting).toEqual([]);
        }
      }

      // Req 8.12: open the State_Sync socket and report the Data_Hall of sim-private as open.
      const opened = summaries.find(({ connectionId }) => connectionId === PRIVATE)?.id;
      if (opened === undefined) {
        throw new Error(`expected a Data_Hall of ${PRIVATE}`);
      }
      // The socket carries the Session cookie and the origin of the example's publicUrl, which
      // the access gate's same-origin check expects (access-and-audit design choice 4).
      const publicUrl = backend.config.parsed.server.publicUrl;
      expect(publicUrl).toBeDefined();
      const ws = new WebSocket(`${url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
        headers: { cookie, origin: new URL(publicUrl ?? "").origin },
      });
      socket = ws;
      const received: StateSyncUpdate[] = [];
      ws.on("message", (data) => {
        // The acknowledgement of the open message and the session messages are not updates: only
        // a StateSyncUpdate has no `type`.
        const message = JSON.parse(textOf(data)) as StateSyncServerMessage;
        if (!("type" in message)) {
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

      // Stop: the Session ends first, so its socket is closed with 4401 (access-and-audit design
      // choice 20); the hub has no client, no fake timer or simulation ticker is left, the server
      // no longer listens, and the SQLite file is closed.
      const closed = once(ws, "close");
      await backend.stop();
      const [code] = (await closed) as [number, Buffer];
      expect(code).toBe(SESSION_ENDED_CLOSE_CODE);
      expect(backend.hub.clientCount).toBe(0);
      expect(time.pendingTimers()).toBe(0);
      expect(ticker.running()).toBe(0);
      expect(backend.server.server.listening).toBe(false);
      expect(problems).toEqual([]);
      // The Audit_Log: the sign-in and the end of the Session at the stop, in that order.
      expect(
        audit.entries.map((entry) => {
          const { eventType, role, outcome } = entry as Record<string, unknown>;
          return [eventType, role, outcome];
        }),
      ).toEqual([
        ["sign-in", "Member", "Succeeded"],
        ["session-end", "Member", "Succeeded"],
      ]);
      expect(audit.state).toBe("closed");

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

  it("starts over HTTPS once the certificate, the key, and the client secret of the header's developer steps are supplied", async () => {
    const file = await readConfigFile({
      argv: ["--config", EXAMPLE_ARGUMENT],
      cwd: PACKAGE_DIRECTORY,
    });
    if (!file.ok) {
      expect.fail(startupFaultReport(file.faults));
    }
    // A temporary copy of the package layout: the example's relative paths resolve against
    // `<directory>/config`, so its `../var/tls/` is `<directory>/var/tls/`, where the developer
    // step 1 puts the PEM files. The certificate and the key are made here, never committed.
    const directory = mkdtempSync(join(tmpdir(), "rackwalk-smoke-tls-"));
    directories.push(directory);
    const tlsDirectory = join(directory, "var", "tls");
    mkdirSync(tlsDirectory, { recursive: true });
    const { certificatePem, privateKeyPem } = selfSignedCertificate();
    writeFileSync(join(tlsDirectory, "localhost.crt"), certificatePem);
    writeFileSync(join(tlsDirectory, "localhost.key"), privateKeyPem);

    const { time, ticker } = fakeAdapterRuntime(START);
    const problems: BackendProblem[] = [];
    const created = await createBackend(file.value, EXTENSION_MODULES, time, {
      baseDirectory: join(directory, "config"),
      sqlitePath: join(directory, "rackwalk.sqlite"),
      listen: { port: 0 },
      timers: time,
      ticker,
      // Developer step 3: a placeholder that nothing contacts, since the OpenIdClient discovers
      // the Identity_Provider at the first sign-in only (design choice 1).
      env: { RACKWALK_OIDC_CLIENT_SECRET: "example-smoke-client-secret-placeholder" },
      onProblem: (problem) => problems.push(problem),
      // The example writes the Audit_Log to the standard output; the test keeps it in memory.
      auditOutput: new MemoryAuditOutput(),
    });
    if (!created.ok) {
      expect.fail(startupFaultReport(created.faults));
    }
    const backend = created.backend;
    try {
      const { url, port } = await backend.start();
      expect(url).toBe(`https://127.0.0.1:${port}`);
      // A page without a Session goes to the sign-in, and the hall data answers 401; both over
      // TLS with the generated certificate and with HSTS (Req 1.1, 1.2, 1.9).
      const page = await httpsGet(`${url}/`, certificatePem);
      expect(page.status).toBe(302);
      expect(page.headers.location).toBe(`${AUTH_PATHS.signIn}?returnTo=%2F`);
      expect(page.headers["strict-transport-security"]).toBe("max-age=31536000");
      const list = await httpsGet(`${url}${HALL_DATA_ROUTES.dataHallList}`, certificatePem);
      expect(list.status).toBe(401);
      expect(list.headers["strict-transport-security"]).toBe("max-age=31536000");
    } finally {
      await backend.stop();
    }
    expect(time.pendingTimers()).toBe(0);
    expect(problems).toEqual([]);
  }, 60_000);
});
