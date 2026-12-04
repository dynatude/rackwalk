// Tests of the composition root (tasks.md, task 16.4; Req 1.1, 1.19, 2.1, 3.19, 9.1). Each test runs
// `createBackend` in-process with a seeded simulated Cloud_Connection, a SQLite file in a temporary
// directory, and the server on an ephemeral port. The adapters, the State_Sync, and the scheduler
// run on fake time, which the tests never move: the first refresh must happen at `start` without
// any timer firing (Req 2.1). Only the HTTP requests and the waits for them use real time. Every
// hall data route sits behind the access gate since access-and-audit, so a test that requests one
// signs a User in through the sign-in routes and the fake Identity_Provider first
// (`test/support/signed-in-backend.ts`).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  type LayoutAndState,
  layoutAndStatePath,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { TEST_ACCESS_ENV, withAccessAndAudit } from "../test/support/access-config.js";
import { fakeAdapterRuntime } from "../test/support/fake-runtime.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInBackendOptions,
  type SignedInUser,
} from "../test/support/signed-in-backend.js";
import { type Backend, type BackendProblem, createBackend } from "./backend.js";
import { startupFaultReport } from "./config/validate-config.js";
import { EXTENSION_MODULES } from "./extensions/modules.js";
import { SqliteStorage } from "./storage/sqlite-storage.js";

/** The fake clock's time at startup: 2026-01-01T00:00:00Z. */
const START = 1_767_225_600_000;
const LAB = "lab" as ConnectionId;
/** The SQLite file, relative to the configuration's directory, as `main.ts` resolves it. */
const SQLITE_PATH = "var/rackwalk.sqlite";

/** One seeded simulated Cloud_Connection of two Regions, without faults or migrations. */
function simulatedConfig(connection: Record<string, unknown> = {}): Record<string, unknown> {
  return withAccessAndAudit({
    storage: { sqlitePath: SQLITE_PATH },
    cloudConnections: [
      {
        id: LAB,
        name: "Lab",
        adapterType: "simulated",
        simulated: {
          seed: 4242,
          regionCount: 2,
          availabilityZonesPerRegion: 2,
          hostsPerAvailabilityZone: 2,
          vmsPerAvailabilityZone: 6,
        },
        ...connection,
      },
    ],
  });
}

const directories: string[] = [];
const backends: Backend[] = [];

afterEach(async () => {
  for (const backend of backends.splice(0)) {
    await backend.stop();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-backend-"));
  directories.push(directory);
  return directory;
}

interface Run {
  readonly backend: Backend;
  /** Signs a User in through the sign-in routes of the started backend (task 9.2). */
  readonly signIn: SignedInBackend["signIn"];
  readonly time: ReturnType<typeof fakeAdapterRuntime>["time"];
  readonly ticker: ReturnType<typeof fakeAdapterRuntime>["ticker"];
  readonly problems: BackendProblem[];
}

/**
 * Creates the backend on fake time with the fake Identity_Provider and an in-memory audit output;
 * fails the test on a startup fault.
 */
async function created(
  config: unknown,
  directory: string,
  options: SignedInBackendOptions = {},
): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const signedIn = await createSignedInBackend(config, EXTENSION_MODULES, time, {
    baseDirectory: directory,
    timers: time,
    ticker,
    env: {},
    listen: { port: 0 },
    onProblem: (problem) => problems.push(problem),
    ...options,
  });
  backends.push(signedIn.backend);
  return { backend: signedIn.backend, signIn: signedIn.signIn, time, ticker, problems };
}

/** Polls on real time until `probe` gives a value; fails after `timeoutMs`. */
async function until<T>(probe: () => Promise<T | undefined>, what: string, timeoutMs = 5_000) {
  const start = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting until ${what}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A GET with the signed-in User's Session cookie, which the access gate requires. */
async function getJson<T>(url: string, user: SignedInUser): Promise<T> {
  const response = await fetch(url, { headers: { cookie: user.cookie } });
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

/** The Data_Hall list, once the first refresh has put `count` Data_Halls in it. */
function dataHallsAfterFirstRefresh(baseUrl: string, count: number, user: SignedInUser) {
  return until(async () => {
    const list = await getJson<DataHallListResponse>(
      `${baseUrl}${HALL_DATA_ROUTES.dataHallList}`,
      user,
    );
    return list.dataHalls.length === count ? list : undefined;
  }, `the Data_Hall list holds ${count} Data_Halls`);
}

/** Each Rack's placements by entity key and first Rack_Slot, in Rack order. */
function placementsOf(hall: DataHall) {
  return hall.rows.flatMap((row) =>
    row.racks.map((rack) => ({
      rack: rack.id,
      placements: rack.placements
        .map(({ entityKey, firstSlot }) => ({ entityKey, firstSlot }))
        .sort((a, b) => a.firstSlot - b.firstSlot),
    })),
  );
}

describe("createBackend", () => {
  it("serves the Data_Halls after the first refresh, which runs at start, and stops cleanly", async () => {
    const directory = temporaryDirectory();
    const { backend, signIn, time, ticker, problems } = await created(simulatedConfig(), directory);
    // Nothing listens and nothing is subscribed before `start` (Req 1.19).
    expect(backend.server.server.listening).toBe(false);
    expect(ticker.running()).toBe(0);
    expect(backend.sqlitePath).toBe(join(directory, SQLITE_PATH));

    const address = await backend.start();
    expect(address.host).toBe("127.0.0.1");
    expect(address.port).toBeGreaterThan(0);
    // Every Cloud_Connection is loaded (Req 1.1) and subscribed to its Change_Events.
    expect(backend.sync.connectionIds).toEqual([LAB]);
    expect(ticker.running()).toBe(1);

    // The fake time never moves, so the first refresh ran at start (Req 2.1). The hall data
    // routes sit behind the access gate, so a Member signs in first.
    const member = await signIn("Member");
    const list = await dataHallsAfterFirstRefresh(address.url, 2, member);
    expect(list.dataHalls.map(({ connectionId }) => connectionId)).toEqual([LAB, LAB]);
    expect(list.dataHalls.every(({ connectionName }) => connectionName === "Lab")).toBe(true);
    // The Extension_Declaration of every enabled Extension is loaded (Req 9.1).
    expect(list.extensions.map(({ name }) => name)).toEqual(
      backend.registry.declarations.map(({ name }) => name),
    );
    expect(list.extensions.length).toBeGreaterThan(0);

    await backend.stop();
    // Every timer is cancelled, every subscription ended, the server closed, the storage closed.
    expect(ticker.running()).toBe(0);
    expect(time.pendingTimers()).toBe(0);
    expect(backend.server.server.listening).toBe(false);
    await expect(fetch(`${address.url}${HALL_DATA_ROUTES.dataHallList}`)).rejects.toThrow();
    expect(existsSync(join(directory, SQLITE_PATH))).toBe(true);
    // stop is idempotent; a stopped backend does not start again.
    await backend.stop();
    await expect(backend.start()).rejects.toThrow(/stopped/);
    expect(problems).toEqual([]);
  });

  it("uses the stored Layouts as Previous_Layouts after a restart (Req 3.19)", async () => {
    const directory = temporaryDirectory();
    const first = await created(simulatedConfig(), directory);
    const firstAddress = await first.backend.start();
    const firstUser = await first.signIn("Member");
    const [summary] = (await dataHallsAfterFirstRefresh(firstAddress.url, 2, firstUser)).dataHalls;
    if (summary === undefined) {
      throw new Error("expected a Data_Hall");
    }
    const hallId: DataHallId = summary.id;
    await first.backend.stop();

    // Swap the Rack_Slots of two Equipment items in one Rack of the stored Layout, an arrangement
    // that a mapping without the stored Layout would not produce.
    const storage = SqliteStorage.open(join(directory, SQLITE_PATH));
    const stored = storage.loadLayouts();
    expect(stored.problems).toEqual([]);
    expect(stored.dataHalls).toHaveLength(2);
    const hall = stored.dataHalls.find(({ id }) => id === hallId);
    const rack = hall?.rows
      .flatMap(({ racks }) => racks)
      .find(({ placements }) => placements.filter(({ slotSpan }) => slotSpan === 1).length >= 2);
    if (hall === undefined || rack === undefined) {
      storage.close();
      throw new Error("expected a stored Rack with two one-slot Equipment items");
    }
    const [a, b] = rack.placements.filter(({ slotSpan }) => slotSpan === 1);
    if (a === undefined || b === undefined) {
      storage.close();
      throw new Error("expected two one-slot placements");
    }
    const swapped: DataHall = {
      ...hall,
      rows: hall.rows.map((row) => ({
        ...row,
        racks: row.racks.map((other) =>
          other.id !== rack.id
            ? other
            : {
                ...other,
                placements: other.placements.map((placement) =>
                  placement.entityKey === a.entityKey
                    ? { ...placement, firstSlot: b.firstSlot }
                    : placement.entityKey === b.entityKey
                      ? { ...placement, firstSlot: a.firstSlot }
                      : placement,
                ),
              },
        ),
      })),
    };
    storage.saveLayout(swapped);
    storage.close();

    const second = await created(simulatedConfig(), directory);
    expect(second.backend.storedLayoutProblems).toEqual([]);
    const secondAddress = await second.backend.start();
    // The Sessions ended with the first backend, so the User signs in again.
    const secondUser = await second.signIn("Member");
    await dataHallsAfterFirstRefresh(secondAddress.url, 2, secondUser);
    const served = await getJson<LayoutAndState>(
      `${secondAddress.url}${layoutAndStatePath(hallId)}`,
      secondUser,
    );
    expect(placementsOf(served.dataHall)).toEqual(placementsOf(swapped));
    await second.backend.stop();
    expect(second.problems).toEqual([]);
  });

  it("resolves a relative secret store directory against the base directory", async () => {
    const directory = temporaryDirectory();
    mkdirSync(join(directory, "secrets"));
    writeFileSync(join(directory, "secrets", "lab-token"), "token-value\n");
    const config = {
      ...simulatedConfig({ credentials: { token: { secretRef: { store: "lab-token" } } } }),
      secretStore: { directory: "secrets" },
    };
    const { backend } = await created(config, directory);
    expect(backend.inventory.connection(LAB)?.availability.unavailable).toBe(false);
    await backend.stop();
  });

  describe("keyless-connections wiring (task 15)", () => {
    const ENTRA_APP = {
      azure: {
        entraApp: {
          clientId: "11111111-2222-3333-4444-555555555555",
          clientSecret: { secretRef: { env: "RACKWALK_ENTRA_SECRET" } },
        },
      },
    };

    it("resolves the Rackwalk_Entra_App's credential at startup and hands it to entraAppAdapters", async () => {
      const directory = temporaryDirectory();
      const given: string[] = [];
      const { backend } = await created(
        { ...simulatedConfig(), connectionKinds: ENTRA_APP },
        directory,
        {
          env: { ...TEST_ACCESS_ENV, RACKWALK_ENTRA_SECRET: "entra-secret-4711" },
          entraAppAdapters: (app) => {
            given.push(
              `${app.clientId} ${app.credential.kind} ${
                app.credential.kind === "client-secret" ? app.credential.secret.reveal() : ""
              }`,
            );
            return { constructors: {}, cloudSignInFlows: {} };
          },
        },
      );
      expect(given).toEqual([
        "11111111-2222-3333-4444-555555555555 client-secret entra-secret-4711",
      ]);
      await backend.stop();
    });

    it("aborts startup where the Rackwalk_Entra_App's credential cannot be read, naming the reference only", async () => {
      const directory = temporaryDirectory();
      const result = await createBackend(
        { ...simulatedConfig(), connectionKinds: ENTRA_APP },
        EXTENSION_MODULES,
        fakeAdapterRuntime(START).time,
        { baseDirectory: directory, env: {}, plainHttpForTests: true },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.faults.map(({ type }) => type)).toEqual(["entra-app-credential-unreadable"]);
      expect(startupFaultReport(result.faults)).toContain("RACKWALK_ENTRA_SECRET");
    });

    it("drops a Session's ConnectionDrafts when the Session ends", async () => {
      const directory = temporaryDirectory();
      const { backend, signIn, time } = await created(simulatedConfig(), directory);
      await backend.start();
      const admin = await signIn("Administrator");
      const session = backend.sessions.lookup(admin.cookieValue, time.now());
      if (session === undefined) throw new Error("expected the Administrator's Session");
      const draft = backend.drafts.open(session.key, {
        adapterType: "aws",
        name: "Draft",
        connectionId: "draft-connection" as ConnectionId,
        connectionKind: "quick-connect",
      });
      expect(backend.drafts.find(session.key, draft.draftId)).toBeDefined();
      await backend.sessions.end(session.key, "sign-out", time.now());
      expect(backend.drafts.find(session.key, draft.draftId)).toBeUndefined();
      expect(backend.drafts.size).toBe(0);
      await backend.stop();
    });
  });

  describe("startup faults (Req 1.19)", () => {
    it("reports an adapter type that the build does not provide, and opens nothing", async () => {
      const directory = temporaryDirectory();
      const result = await createBackend(
        withAccessAndAudit({
          storage: { sqlitePath: SQLITE_PATH },
          cloudConnections: [{ id: "prod", name: "Production", adapterType: "aws" }],
        }),
        EXTENSION_MODULES,
        fakeAdapterRuntime(START).time,
        { baseDirectory: directory, env: {}, plainHttpForTests: true },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.faults.map(({ type }) => type)).toEqual(["unregistered-adapter-type"]);
      expect(startupFaultReport(result.faults)).toContain('"Production"');
      expect(existsSync(join(directory, "var"))).toBe(false);
    });

    it("reports a plain-text credential without its value", async () => {
      const directory = temporaryDirectory();
      const result = await createBackend(
        simulatedConfig({ credentials: { token: "plain-secret-4711" } }),
        EXTENSION_MODULES,
        fakeAdapterRuntime(START).time,
        { baseDirectory: directory, env: {}, plainHttpForTests: true },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.faults.map(({ type }) => type)).toEqual(["plain-text-credential"]);
      const report = startupFaultReport(result.faults);
      expect(report).toContain('"token"');
      expect(report).not.toContain("plain-secret-4711");
      expect(existsSync(join(directory, "var"))).toBe(false);
    });

    it("reports a SQLite file that cannot be opened, naming the file and the code only", async () => {
      const directory = temporaryDirectory();
      mkdirSync(join(directory, "var"));
      writeFileSync(join(directory, SQLITE_PATH), "this is not a SQLite database\n".repeat(64));
      const result = await createBackend(
        simulatedConfig(),
        EXTENSION_MODULES,
        fakeAdapterRuntime(START).time,
        { baseDirectory: directory, env: TEST_ACCESS_ENV, plainHttpForTests: true },
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.faults.map(({ type }) => type)).toEqual(["storage-unopenable"]);
      const report = startupFaultReport(result.faults);
      expect(report).toContain("rackwalk.sqlite");
      expect(report).not.toContain("not a SQLite database");
      // The file is not held open: it can be removed at once.
      rmSync(join(directory, SQLITE_PATH));
    });
  });
});
