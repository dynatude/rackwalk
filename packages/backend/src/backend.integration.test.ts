// End-to-end integration test with the Simulated_Adapter (tasks.md, task 16.8; Req 1.6, 2.1, 3.11,
// 8.2). The whole backend runs in-process through `createBackend`, with the Compute_Extension and
// the fixture Extension enabled and two seeded simulated Cloud_Connections: Lab, with Hosts, two
// Regions of two Availability_Zones each, and nonzero Fault_Rate and Migration_Rate; and Edge, with
// the hide-Hosts setting, one Region, and a nonzero Fault_Rate.
//
// The same script runs twice, each run with its own SQLite file in a fresh temporary directory, so
// nothing is stored before the first refresh, and its own fake clock starting at the same epoch.
// The script starts the backend, which runs the first refresh of every Cloud_Connection at once
// (Req 2.1), and then moves the fake clock in one-second steps through several Refresh_Intervals,
// ticking the Simulated_Adapters after each step, so Change_Events arrive and their one-second
// grouping windows close between the full refreshes. At fixed sample times, with the fake clock
// standing still, it fetches over real HTTP the Data_Hall list and, for every Data_Hall, the
// Layout and state as JSON and as the gzip copy, with the Session cookie of an Administrator who
// signed in after start through the sign-in routes and the fake Identity_Provider
// (`test/support/signed-in-backend.ts`).
//
// At each sample, in each run, every served Layout-and-state response:
// - is the response that `layoutAndStateOf` assembles from the Cloud_Connection's current
//   WorldState, byte for byte, so the memoized copy is never stale, and its gzip copy decompresses
//   to the same bytes;
// - passes the checks of Property 34 (`test/support/hall-data-checks.ts`) against that WorldState,
//   which include the Rows, Racks, and placements that Req 8.2 lists, with every placement's
//   entity present.
// Across the runs, every served body is byte-identical at every sample time: the same seed, the
// same settings, the same Extension_Declarations, and the same sequence of requests give the same
// Inventory and the same faults, recoveries, and migrations (Req 1.6), and the same Inventory with
// the same Previous_Layout maps to the same Layout (Req 3.11). The Layouts stored at the end are
// identical too.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallId,
  type DataHallListResponse,
  HALL_DATA_ROUTES,
  type LayoutAndState,
  layoutAndStatePath,
} from "@rackwalk/contract";
import { afterAll, describe, expect, it } from "vitest";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "../test/support/access-config.js";
import { fakeAdapterRuntime } from "../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../test/support/fixture-extension.js";
import { checkHallResponse, checkState, indexState } from "../test/support/hall-data-checks.js";
import { createSignedInBackend } from "../test/support/signed-in-backend.js";
import type { BackendProblem } from "./backend.js";
import { dataHallId } from "./core/keys.js";
import { computeExtension } from "./extensions/compute.js";
import { layoutAndStateOf } from "./hall-data/hall-data-service.js";
import { SqliteStorage } from "./storage/sqlite-storage.js";

/** The fake clock's time at startup, in both runs: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);
const REFRESH_INTERVAL_SECONDS = 10;
const INTERVAL = REFRESH_INTERVAL_SECONDS * 1_000;
/** The SQLite file, relative to the run's temporary directory. */
const SQLITE_PATH = "var/rackwalk.sqlite";

const LAB = "lab" as ConnectionId;
const EDGE = "edge" as ConnectionId;
const MODULES = [computeExtension, fixtureExtension];

/**
 * The sample times, relative to START: right after the first refresh, between refreshes after
 * some Change_Event windows have closed, at a full refresh, and again between and at refreshes.
 */
const SAMPLE_TIMES = [0, 4_000, INTERVAL, INTERVAL + 7_000, 3 * INTERVAL, 3 * INTERVAL + 5_000];

/** Lab: 2 Regions × 2 Availability_Zones; Edge: 1 Region without Hosts. 3 Data_Halls in all. */
const EXPECTED_DATA_HALLS = 3;

/** The configured audit output is replaced by the helper's MemoryAuditOutput. */
const CONFIG = {
  access: TEST_ACCESS_CONFIG,
  audit: TEST_AUDIT_CONFIG,
  refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
  storage: { sqlitePath: SQLITE_PATH },
  extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 160_801,
        regionCount: 2,
        availabilityZonesPerRegion: 2,
        hostsPerAvailabilityZone: 3,
        vmsPerAvailabilityZone: 8,
        // About one migration and two faults per second, each fault lasting 6 seconds.
        migrationRate: 60,
        faultRate: 120,
        faultDurationSeconds: 6,
      },
    },
    {
      id: EDGE,
      name: "Edge",
      adapterType: "simulated",
      simulated: {
        seed: 160_802,
        hideHosts: true,
        regionCount: 1,
        availabilityZonesPerRegion: 3,
        hostsPerAvailabilityZone: 2,
        vmsPerAvailabilityZone: 5,
        faultRate: 60,
        faultDurationSeconds: 4,
      },
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

interface RawResponse {
  readonly status: number;
  readonly contentEncoding: string | undefined;
  readonly body: Buffer;
}

/**
 * A GET over real HTTP that keeps the body as sent, without decoding a content coding. It sends
 * the Session cookie, which the access gate requires.
 */
function getRaw(url: string, acceptEncoding: string, cookie: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = httpGet(
      url,
      { headers: { "accept-encoding": acceptEncoding, cookie }, agent: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          const encoding = response.headers["content-encoding"];
          resolve({
            status: response.statusCode ?? 0,
            contentEncoding: typeof encoding === "string" ? encoding : undefined,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on("error", reject);
  });
}

function sha256(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

/** Where two bodies first differ, with some text around it, for a readable failure message. */
function firstDifference(a: Buffer, b: Buffer): string {
  const length = Math.min(a.length, b.length);
  let at = 0;
  while (at < length && a[at] === b[at]) {
    at += 1;
  }
  const around = (body: Buffer) => body.subarray(Math.max(0, at - 120), at + 120).toString("utf8");
  return `first difference at byte ${at} of ${a.length} and ${b.length}:\n${around(a)}\n---\n${around(b)}`;
}

// ---------------------------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------------------------

interface HallSample {
  readonly id: DataHallId;
  readonly json: Buffer;
  readonly gzip: Buffer;
  readonly parsed: LayoutAndState;
}

interface Sample {
  /** Relative to START. */
  readonly at: number;
  readonly list: Buffer;
  readonly halls: readonly HallSample[];
}

interface RunResult {
  readonly samples: readonly Sample[];
  /** Each Cloud_Connection's last successful refresh right after `start`, before any timer fired. */
  readonly startup: {
    readonly lastSuccessfulRefresh: Readonly<Record<string, number | null | undefined>>;
    readonly dataHallCount: number;
  };
  /** The stored Layouts after `stop`, as JSON in the storage's order. */
  readonly stored: string;
  readonly problems: readonly BackendProblem[];
  /** The number of served Layout-and-state responses that passed the checks of Property 34. */
  readonly checked: number;
}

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

async function runOnce(): Promise<RunResult> {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-e2e-"));
  directories.push(directory);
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
  const { backend } = signedIn;
  const samples: Sample[] = [];
  let checked = 0;
  try {
    expect(backend.storedLayoutProblems).toEqual([]);
    const { url } = await backend.start();
    await flush();
    // The hall data routes sit behind the access gate. An Administrator sees the
    // Cloud_Connection_Status unredacted (design choice 9), so every served body is the one that
    // `layoutAndStateOf` assembles. Signing in moves no fake time and touches no simulation.
    const { cookie } = await signedIn.signIn("Administrator");
    // Req 2.1: the first retrieval ran at start, before the fake clock moved or any timer fired.
    const startup = {
      lastSuccessfulRefresh: Object.fromEntries(
        backend.sync.connectionIds.map((id) => [
          id,
          backend.sync.state(id)?.connectionStatus.lastSuccessfulRefresh,
        ]),
      ),
      dataHallCount: backend.hallData.dataHallList().dataHalls.length,
    };

    const sample = async (at: number): Promise<void> => {
      expect(time.now()).toBe(START + at);
      const listResponse = await getRaw(
        `${url}${HALL_DATA_ROUTES.dataHallList}`,
        "identity",
        cookie,
      );
      expect(listResponse.status).toBe(200);
      const list = JSON.parse(listResponse.body.toString("utf8")) as DataHallListResponse;
      expect(list).toEqual(JSON.parse(JSON.stringify(backend.hallData.dataHallList())));

      const halls: HallSample[] = [];
      const listed: DataHallId[] = [];
      for (const connectionId of backend.sync.connectionIds) {
        const state = backend.sync.state(connectionId);
        if (state === undefined) {
          throw new Error(`expected the WorldState of ${connectionId}`);
        }
        // The assembled responses of the WorldState pass the checks of Property 34.
        checkState(state);
        const index = indexState(state);
        for (const hall of state.layout.dataHalls) {
          listed.push(hall.id);
          const path = `${url}${layoutAndStatePath(hall.id)}`;
          const plain = await getRaw(path, "identity", cookie);
          const zipped = await getRaw(path, "gzip", cookie);
          expect(plain.status, hall.id).toBe(200);
          expect(plain.contentEncoding, hall.id).toBeUndefined();
          expect(zipped.status, hall.id).toBe(200);
          expect(zipped.contentEncoding, hall.id).toBe("gzip");
          // The fake clock stood still during the requests, so nothing changed meanwhile: the
          // served body is the response of the current WorldState, and the gzip copy holds it.
          expect(backend.sync.state(connectionId)).toBe(state);
          expect(plain.body.toString("utf8"), hall.id).toBe(
            JSON.stringify(layoutAndStateOf(state, hall.id)),
          );
          expect(gunzipSync(zipped.body).equals(plain.body), hall.id).toBe(true);
          // The served response, as the client parses it, passes the checks of Property 34
          // (Req 8.2 among them).
          const parsed = JSON.parse(plain.body.toString("utf8")) as LayoutAndState;
          checkHallResponse(state, index, hall, parsed);
          checked += 1;
          halls.push({ id: hall.id, json: plain.body, gzip: zipped.body, parsed });
        }
      }
      // The Data_Hall list holds every Data_Hall of every Cloud_Connection once, in code-unit order.
      expect(list.dataHalls.map(({ id }) => id)).toEqual(
        [...listed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      );
      samples.push({ at, list: listResponse.body, halls });
    };

    for (const at of SAMPLE_TIMES) {
      while (time.now() < START + at) {
        time.advance(Math.min(1_000, START + at - time.now()));
        ticker.tick();
        await flush();
      }
      await sample(at);
    }

    await backend.stop();
    const storage = SqliteStorage.open(join(directory, SQLITE_PATH));
    let stored: string;
    try {
      const loaded = storage.loadLayouts();
      expect(loaded.problems).toEqual([]);
      stored = JSON.stringify(loaded.dataHalls);
    } finally {
      storage.close();
    }
    return { samples, startup, stored, problems, checked };
  } finally {
    await backend.stop();
  }
}

let runs: Promise<readonly [RunResult, RunResult]> | undefined;

/** The two runs, one after the other, computed once for every test. */
function bothRuns(): Promise<readonly [RunResult, RunResult]> {
  runs ??= (async () => {
    const first = await runOnce();
    const second = await runOnce();
    return [first, second] as const;
  })();
  return runs;
}

/** The Host of each VM in a response, by the Hosting_Association entries. */
function hostsOf(response: LayoutAndState): Map<string, string> {
  return new Map(
    response.associations
      .filter(({ associationKind }) => associationKind === COMPUTE_KINDS.hostingAssociation)
      .map(({ keys }) => [keys[0], keys[1]] as const),
  );
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** Each run builds and serves the Data_Halls at six sample times. */
const TEST_TIMEOUT_MS = 120_000;

describe("end-to-end with the Simulated_Adapter and the fixture Extension", () => {
  it(
    "Req 2.1: WHEN the Rackwalk_Backend starts, THE Inventory_Service SHALL retrieve the Inventory from every Cloud_Connection's Cloud_Adapter",
    async () => {
      const [first, second] = await bothRuns();
      for (const run of [first, second]) {
        expect(run.startup).toEqual({
          lastSuccessfulRefresh: { [LAB]: START, [EDGE]: START },
          dataHallCount: EXPECTED_DATA_HALLS,
        });
        expect(run.problems).toEqual([]);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 8.2 (Property 34): every served Layout-and-state response, at every sample time, is the current one and passes the hall-data consistency checks",
    async () => {
      const [first, second] = await bothRuns();
      for (const run of [first, second]) {
        expect(run.samples.map(({ at }) => at)).toEqual(SAMPLE_TIMES);
        expect(run.checked).toBe(SAMPLE_TIMES.length * EXPECTED_DATA_HALLS);
      }

      // The run exercises what the checks are about: Extension entities, Components, Links, and
      // pair relationships of the fixture Extension, Hosting_Associations in Lab and none in Edge,
      // and Change_Events between the full refreshes that move VMs and raise faults.
      const responses = first.samples.flatMap(({ halls }) => halls.map(({ parsed }) => parsed));
      const kinds = new Set(responses.flatMap(({ entities }) => entities.map(({ kind }) => kind)));
      for (const kind of [
        COMPUTE_KINDS.host,
        COMPUTE_KINDS.vm,
        FIXTURE_KINDS.appliance,
        FIXTURE_KINDS.resource,
        FIXTURE_KINDS.segment,
      ]) {
        expect(kinds, kind).toContain(kind);
      }
      expect(responses.some(({ components }) => components.length > 0)).toBe(true);
      expect(responses.some(({ links }) => links.length > 0)).toBe(true);
      expect(
        responses.some(({ associations }) =>
          associations.some(({ associationKind }) => associationKind === FIXTURE_KINDS.dependency),
        ),
      ).toBe(true);
      for (const response of responses) {
        const hosting = hostsOf(response);
        if (response.dataHall.id.startsWith(dataHallId(EDGE, ""))) {
          expect(hosting.size).toBe(0);
        } else {
          expect(hosting.size).toBeGreaterThan(0);
        }
      }
      expect(
        responses.some(({ health }) =>
          Object.values(health.items).some(
            ({ state }) => state === "Critical" || state === "Degraded",
          ),
        ),
      ).toBe(true);

      // Between the first refresh and the sample at 4 s no full refresh ran, so what changed came
      // through Change_Events: some VM of Lab moved to another Host.
      const [atStart, atFour] = first.samples;
      let migrated = false;
      for (const hall of atStart?.halls ?? []) {
        const later = atFour?.halls.find(({ id }) => id === hall.id);
        expect(later, hall.id).toBeDefined();
        const before = hostsOf(hall.parsed);
        for (const [vm, host] of hostsOf(later?.parsed ?? hall.parsed)) {
          if (before.has(vm) && before.get(vm) !== host) {
            migrated = true;
          }
        }
      }
      expect(migrated).toBe(true);
      expect(
        atFour?.halls.some((hall, i) => !hall.json.equals(atStart?.halls[i]?.json ?? hall.json)),
      ).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 1.6, 3.11: two runs with the same seeds, settings, Extensions, and requests serve byte-identical Data_Hall lists, Layouts and states, and gzip copies, and store identical Layouts",
    async () => {
      const [first, second] = await bothRuns();
      expect(second.samples.length).toBe(first.samples.length);
      first.samples.forEach((a, i) => {
        const b = second.samples[i];
        if (b === undefined) {
          throw new Error(`expected sample ${i} of the second run`);
        }
        expect(b.at).toBe(a.at);
        expect(
          b.list.equals(a.list),
          `Data_Hall list at ${a.at} ms: ${firstDifference(a.list, b.list)}`,
        ).toBe(true);
        expect(b.halls.map(({ id }) => id)).toEqual(a.halls.map(({ id }) => id));
        a.halls.forEach((hall, j) => {
          const other = b.halls[j];
          if (other === undefined) {
            throw new Error(`expected ${hall.id} in the second run`);
          }
          const where = `${hall.id} at ${a.at} ms`;
          expect(sha256(other.json), `${where}: ${firstDifference(hall.json, other.json)}`).toBe(
            sha256(hall.json),
          );
          expect(sha256(other.gzip), `${where}, gzip copy`).toBe(sha256(hall.gzip));
        });
      });
      expect(second.stored).toBe(first.stored);
      expect(first.stored).not.toBe("[]");
    },
    TEST_TIMEOUT_MS,
  );
});
