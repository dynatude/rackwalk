// Requirement-level tests of the hall data endpoints (tasks.md, task 16.7; Req 7.1, 8.1, 8.7, 8.23).
// `src/server/hall-routes.test.ts` covers the routes one by one over a hand-built hall; these tests
// run the whole backend through `createBackend` with the Compute_Extension and the fixture
// Extension, three seeded simulated Cloud_Connections, and real HTTP requests to the bound port.
//
// The three Cloud_Connections give the three Cloud_Connection_Status cases of Req 8.7:
// - Healthy: every full refresh succeeds.
// - Failing: its Simulated_Adapter sits behind a scripted adapter whose first full read succeeds
//   and whose later full reads are answered with a provider error, so the refresh at 30 s fails
//   after the retries of Req 6.1 (attempts at 30, 31, 33, 37, and 45 s).
// - Unavailable: its Authentication_Failure_Period starts 45 s after the load, after its first two
//   refreshes gave it Data_Halls, so the refresh at 60 s marks it Unavailable (Req 1.4, 1.25). A
//   Cloud_Connection that is Unavailable from startup has no Data_Halls and so no Layout and state
//   that could carry the mark (`sync/connection-isolation.integration.test.ts`).
//
// Each Cloud_Connection has a credential read through an `env` Secret_Reference whose resolved
// value is distinctive, and no response body or header may hold it.
//
// Time. The adapters, the State_Sync, and the scheduler run on the fake clock, which the tests move
// in steps of one second; only the HTTP requests use real time.
import { get as httpGet, type IncomingHttpHeaders } from "node:http";
import { gunzipSync } from "node:zlib";
import {
  type AdapterResult,
  type CloudAdapter,
  type CloudConnectionStatus,
  type ConnectionId,
  type DataHallId,
  type DataHallListResponse,
  type DataHallSummary,
  type ExtensionDeclaration,
  type ExtensionDeclarationPublic,
  HALL_DATA_ROUTES,
  type HealthState,
  type LayoutAndState,
  layoutAndStatePath,
  type RawInventory,
  SEARCH_CURSOR_PARAMETER,
  SEARCH_HALL_PARAMETER,
  SEARCH_QUERY_PARAMETER,
  type SearchResponse,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  TEST_ACCESS_CONFIG,
  TEST_ACCESS_ENV,
  TEST_AUDIT_CONFIG,
} from "../../test/support/access-config.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  fixtureDeclaration,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { startTestSession } from "../../test/support/test-session.js";
import { type CredentialSource, simulatedAdapterConstructor } from "../adapters/factory.js";
import { simulatedRegionName } from "../adapters/simulated/generate.js";
import { type Backend, type BackendProblem, createBackend } from "../backend.js";
import { startupFaultReport } from "../config/validate-config.js";
import { dataHallId } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { JSON_CONTENT_TYPE } from "./hall-routes.js";

/** The fake clock's time when the backend loads the Cloud_Connections: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);
const REFRESH_INTERVAL_SECONDS = 30;
const INTERVAL = REFRESH_INTERVAL_SECONDS * 1_000;

const HEALTHY = "healthy-lab" as ConnectionId;
const FAILING = "failing-lab" as ConnectionId;
const UNAVAILABLE = "unavailable-lab" as ConnectionId;

/**
 * The Cloud_Connections, each with the environment variable that its credential's Secret_Reference
 * names and the value that the variable holds: distinctive, so that a leak is found.
 */
const CONNECTIONS = [
  {
    id: HEALTHY,
    name: "Healthy Lab",
    seed: 101,
    env: "RACKWALK_TEST_HEALTHY_TOKEN",
    secret: "rw-secret-9f2c4e7a1b3d-healthy",
  },
  {
    id: FAILING,
    name: "Failing Lab",
    seed: 202,
    env: "RACKWALK_TEST_FAILING_TOKEN",
    secret: "rw-secret-5a8d0c6e2f4b-failing",
  },
  {
    id: UNAVAILABLE,
    name: "Unavailable Lab",
    seed: 303,
    env: "RACKWALK_TEST_UNAVAILABLE_TOKEN",
    secret: "rw-secret-3e1b7d9f5c0a-unavailable",
  },
] as const;

/** The resolved credential values of the Cloud_Connections. */
const SECRET_VALUES: readonly string[] = CONNECTIONS.map(({ secret }) => secret);

const REGION_COUNT = 2;
const REGIONS = Array.from({ length: REGION_COUNT }, (_, index) => simulatedRegionName(index));

/** The Unavailable Cloud_Connection's period: from 45 s after the load, for an hour. */
const AUTHENTICATION_FAILURE_PERIOD = { startSeconds: 45, lengthSeconds: 3_600 };

/** The Backend_Configuration: the fixture Extension enabled and the three Cloud_Connections. */
function backendConfiguration(): Record<string, unknown> {
  return {
    access: TEST_ACCESS_CONFIG,
    audit: TEST_AUDIT_CONFIG,
    refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    cloudConnections: CONNECTIONS.map(({ id, name, seed, env }) => ({
      id,
      name,
      adapterType: "simulated",
      credentials: { token: { secretRef: { env } } },
      simulated: {
        seed,
        regionCount: REGION_COUNT,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 2,
        vmsPerAvailabilityZone: 3,
        ...(id === UNAVAILABLE
          ? { authenticationFailurePeriod: AUTHENTICATION_FAILURE_PERIOD }
          : {}),
      },
    })),
  };
}

/** The environment that the `env` Secret_References read. */
const ENVIRONMENT: Readonly<Record<string, string>> = {
  ...TEST_ACCESS_ENV,
  ...Object.fromEntries(CONNECTIONS.map(({ env, secret }) => [env, secret])),
};

/**
 * The adapter with every full read after the first answered with a provider error (Req 6.1).
 * Every other member is the adapter's own.
 */
function failingAfterFirstRead(adapter: CloudAdapter): CloudAdapter {
  let reads = 0;
  const subscribe = adapter.subscribeChangeEvents?.bind(adapter);
  return {
    capabilitySet: adapter.capabilitySet,
    cloudSignIn: adapter.cloudSignIn,
    authenticate: () => adapter.authenticate(),
    retrieveInventory: () => {
      reads += 1;
      return reads === 1
        ? adapter.retrieveInventory()
        : Promise.resolve<AdapterResult<RawInventory>>({
            outcome: "provider-error",
            problem: "The scripted provider answered the read request with an error.",
          });
    },
    readOne: (key) => adapter.readOne(key),
    ...(subscribe !== undefined ? { subscribeChangeEvents: subscribe } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

/** One HTTP response as it came over the wire, the body undecoded. */
interface RawResponse {
  readonly url: string;
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

const backends: Backend[] = [];

afterEach(async () => {
  for (const backend of backends.splice(0)) {
    await backend.stop();
  }
});

/** Lets every settled refresh attempt be handled while the fake clock stands still. */
async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Starts the backend on fake time and runs the first refresh of every Cloud_Connection. */
async function started() {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const credentials = new Map<ConnectionId, CredentialSource | undefined>();
  const result = await createBackend(
    backendConfiguration(),
    [computeExtension, fixtureExtension],
    time,
    {
      timers: time,
      ticker,
      env: ENVIRONMENT,
      sqlitePath: ":memory:",
      listen: { host: "127.0.0.1", port: 0 },
      onProblem: (problem) => problems.push(problem),
      plainHttpForTests: true,
      // The Audit_Entries of the test Sessions stay in memory, off the test run's standard output.
      auditOutput: new MemoryAuditOutput(),
      adapterConstructors: {
        simulated: (connection, context) => {
          credentials.set(connection.id, context.credentials);
          const adapter = simulatedAdapterConstructor(connection, context);
          return connection.id === FAILING ? failingAfterFirstRead(adapter) : adapter;
        },
      },
    },
  );
  if (!result.ok) {
    throw new Error(`expected the backend to start:\n${startupFaultReport(result.faults)}`);
  }
  const { backend } = result;
  backends.push(backend);
  const address = await backend.start();
  await settle();
  const responses: RawResponse[] = [];
  // Every request carries an Administrator's Session cookie, so it passes the access gate and
  // receives the administrator view with the Unavailable error of Req 8.7 (access-and-audit
  // Req 2.6). The Session runs on the fake clock, whose steps stay within its idle timeout.
  const { cookie } = startTestSession(backend.sessions, "Administrator", time);

  const h = {
    backend,
    problems,
    credentials,
    /** Every response that `get` received, for the secret checks. */
    responses,
    /** Moves the fake clock to START + offset in steps of one second. */
    async runTo(offset: number): Promise<void> {
      await settle();
      while (time.now() < START + offset) {
        time.advance(Math.min(1_000, START + offset - time.now()));
        await settle();
      }
    },
    /** A GET request over HTTP to the path, on a connection of its own. */
    get(path: string, headers: Readonly<Record<string, string>> = {}): Promise<RawResponse> {
      const url = `${address.url}${path}`;
      return new Promise((resolve, reject) => {
        const request = httpGet(
          url,
          { headers: { ...headers, cookie }, agent: false },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => {
              const raw: RawResponse = {
                url,
                status: response.statusCode ?? 0,
                headers: response.headers,
                body: Buffer.concat(chunks),
              };
              responses.push(raw);
              resolve(raw);
            });
          },
        );
        request.on("error", reject);
      });
    },
    async json<T>(path: string): Promise<T> {
      const response = await h.get(path);
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
      return JSON.parse(response.body.toString("utf8")) as T;
    },
    dataHallList(): Promise<DataHallListResponse> {
      return h.json<DataHallListResponse>(HALL_DATA_ROUTES.dataHallList);
    },
    layoutAndState(id: DataHallId): Promise<LayoutAndState> {
      return h.json<LayoutAndState>(layoutAndStatePath(id));
    },
    /** The Cloud_Connection_Status in the Layout and state of each Data_Hall of the connection. */
    async statusesOf(connectionId: ConnectionId): Promise<CloudConnectionStatus[]> {
      const statuses: CloudConnectionStatus[] = [];
      for (const region of REGIONS) {
        statuses.push((await h.layoutAndState(dataHallId(connectionId, region))).connectionStatus);
      }
      return statuses;
    },
  };
  return h;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether the value holds a function at any depth. */
function holdsFunction(value: unknown): boolean {
  if (typeof value === "function") {
    return true;
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return Object.values(value).some(holdsFunction);
}

/** The keys that `ExtensionDeclarationPublic` allows at its top level. */
const PUBLIC_KEYS: readonly (keyof ExtensionDeclarationPublic)[] = [
  "name",
  "entityKinds",
  "equipmentKinds",
  "rackKinds",
  "componentKinds",
  "linkKinds",
  "associationKinds",
  "viewLayer",
  "operations",
  "healthRuleSummaries",
];

/**
 * The Health_Rule summaries that the public parts of a declaration carry where the configuration
 * holds no Health_Rules: those of its default rules, by identifier, or none (hall-polish Req 11.15).
 */
function defaultRuleSummaries(
  declaration: ExtensionDeclaration,
): Record<string, string> | undefined {
  const entries = declaration.healthRules.flatMap(({ id, summary }) =>
    summary !== undefined ? [[id, summary] as const] : [],
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const HEALTH_STATES: readonly HealthState[] = ["Healthy", "Degraded", "Critical", "Unknown"];

/** The Cloud_Connection_Status after a successful refresh at the given offset from START. */
function refreshedAt(offset: number): CloudConnectionStatus {
  return {
    lastSuccessfulRefresh: START + offset,
    refreshInterval: INTERVAL,
    readRequestsFailing: false,
    unavailable: false,
    lastActivityRead: null,
    activityIntervalSeconds: 60,
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Req 8.1: WHEN a Rackwalk_Client requests the Data_Hall list, THE Rackwalk_Backend SHALL return, for each Data_Hall, the Data_Hall's identifier, the Region name, the identifier and name of the Data_Hall's Cloud_Connection, and the Data_Hall's Health_State", () => {
  it("lists every Data_Hall of every Cloud_Connection with exactly these fields, its Health_State that of its Layout and state", async () => {
    const h = await started();
    const list = await h.dataHallList();

    const expected: DataHallSummary[] = [];
    for (const { id, name } of CONNECTIONS) {
      for (const region of REGIONS) {
        const hallId = dataHallId(id, region);
        const { health } = await h.layoutAndState(hallId);
        expect(HEALTH_STATES).toContain(health.dataHall.state);
        expected.push({
          id: hallId,
          regionName: region,
          connectionId: id,
          connectionName: name,
          health: health.dataHall.state,
        });
      }
    }
    expected.sort((a, b) => compareCodeUnits(a.id, b.id));
    expect(list.dataHalls).toEqual(expected);
    expect(h.problems).toEqual([]);
  });
});

describe("Req 8.23: WHEN a Rackwalk_Client requests the Data_Hall list, THE Rackwalk_Backend SHALL return, for each enabled Extension, the Extension's name and the public parts of its Extension_Declaration", () => {
  it("carries the registry's public parts of the Compute_Extension and the fixture Extension, without code", async () => {
    const h = await started();
    const list = await h.dataHallList();
    const parts = h.backend.registry.publicParts();

    expect(list.extensions).toEqual(JSON.parse(JSON.stringify(parts)));
    expect(list.extensions.map(({ name }) => name)).toEqual([
      computeExtension.declaration.name,
      FIXTURE_EXTENSION_NAME,
    ]);

    // The fixture's kinds, Panel_Faces, counting, View_Layer, and Operations as it declares them.
    const fixture = list.extensions.find(({ name }) => name === FIXTURE_EXTENSION_NAME);
    expect(fixture?.entityKinds.map(({ name }) => name)).toEqual(
      fixtureDeclaration.entityKinds.map(({ name }) => name),
    );
    expect(fixture?.equipmentKinds).toEqual(
      fixtureDeclaration.equipmentKinds.map(({ name, height, appearanceId }) => ({
        name,
        height,
        appearanceId,
      })),
    );
    expect(
      fixture?.componentKinds.map(({ name, panelFace, countsTowardEquipment }) => ({
        name,
        panelFace,
        countsTowardEquipment,
      })),
    ).toEqual(
      fixtureDeclaration.componentKinds.map(({ name, panelFace, countsTowardEquipment }) => ({
        name,
        panelFace,
        countsTowardEquipment,
      })),
    );
    expect(fixture?.viewLayer).toBe(fixtureDeclaration.viewLayer);
    expect(fixture?.operations.map(({ name, disruptive }) => ({ name, disruptive }))).toEqual(
      fixtureDeclaration.operations.map(({ name, disruptive }) => ({ name, disruptive })),
    );

    // The Health_Rule summaries: the configuration holds no Health_Rules, so each Extension's part
    // carries exactly the summaries of its own default rules, and none where they have none.
    const compute = list.extensions.find(({ name }) => name === computeExtension.declaration.name);
    expect(compute?.healthRuleSummaries).toEqual(
      defaultRuleSummaries(computeExtension.declaration),
    );
    expect(fixture?.healthRuleSummaries).toEqual(defaultRuleSummaries(fixtureDeclaration));

    // No code: the parts hold no function, and the served parts hold none of the module's code,
    // the default Health_Rules that name it, the settings, or the simulation definition.
    expect(holdsFunction(parts)).toBe(false);
    for (const extension of list.extensions) {
      expect(PUBLIC_KEYS).toEqual(expect.arrayContaining(Object.keys(extension)));
    }
    const served = JSON.stringify(list.extensions);
    for (const name of [
      ...Object.keys(fixtureExtension.conditions),
      ...Object.keys(computeExtension.conditions),
    ]) {
      expect(served).not.toContain(`"${name}"`);
    }
    for (const key of ["healthRules", "settings", "simulation", "providerSupports", "conditions"]) {
      expect(served).not.toContain(`"${key}"`);
    }
    expect(h.problems).toEqual([]);
  });
});

describe("Req 8.7: THE Rackwalk_Backend SHALL include in the Cloud_Connection_Status of each Cloud_Connection the time of the last successful full refresh, the Refresh_Interval that applies to the Cloud_Connection, whether read requests to the Cloud_Connection are failing (the most recent full refresh failed after the retries of Requirement 6, criterion 1), and whether the Cloud_Connection is marked Unavailable, with the error that the Inventory_Service recorded with the Unavailable mark", () => {
  it("gives the status of a healthy, a failing, and an Unavailable Cloud_Connection in the Layout and state of each of their Data_Halls", async () => {
    const h = await started();

    // The first refresh of every Cloud_Connection succeeded at start.
    for (const { id } of CONNECTIONS) {
      expect(await h.statusesOf(id)).toEqual([refreshedAt(0), refreshedAt(0)]);
    }

    // The failing Cloud_Connection's refresh at 30 s fails and is retried at 31, 33, and 37 s;
    // until its fifth attempt at 45 s has failed, read requests do not count as failing.
    await h.runTo(44_000);
    expect(await h.statusesOf(FAILING)).toEqual([refreshedAt(0), refreshedAt(0)]);
    await h.runTo(45_000);
    const failing: CloudConnectionStatus = { ...refreshedAt(0), readRequestsFailing: true };
    expect(await h.statusesOf(FAILING)).toEqual([failing, failing]);

    // At 60 s, the healthy Cloud_Connection refreshes again, the failing one fails again, and the
    // Unavailable one is answered with an authentication error inside its period.
    // The healthy one also made its first activity read at 60 s, one Activity_Interval after
    // start (hall-polish Req 26.14); the failing one's reads fail, and the Unavailable one reads
    // none, so theirs stay null.
    await h.runTo(2 * INTERVAL);
    const activityRead = { ...refreshedAt(2 * INTERVAL), lastActivityRead: START + 2 * INTERVAL };
    expect(await h.statusesOf(HEALTHY)).toEqual([activityRead, activityRead]);
    expect(await h.statusesOf(FAILING)).toEqual([failing, failing]);
    const unavailable = await h.statusesOf(UNAVAILABLE);
    for (const status of unavailable) {
      expect(status).toEqual({
        lastSuccessfulRefresh: START + INTERVAL,
        refreshInterval: INTERVAL,
        readRequestsFailing: false,
        unavailable: true,
        unavailableError: expect.stringContaining("Authentication_Failure_Period"),
        lastActivityRead: null,
        activityIntervalSeconds: 60,
      });
    }
    // The error is the one that the Inventory_Service recorded with the mark (Req 1.4).
    const recorded = h.backend.inventory
      .recordedProblems(UNAVAILABLE)
      .filter((problem) => problem.kind === "connection-error")
      .map(({ problem }) => problem);
    expect(recorded.length).toBeGreaterThan(0);
    expect(unavailable[0]?.unavailableError).toBe(recorded.join(" "));

    // The Unavailable Cloud_Connection keeps its Data_Halls in the list.
    const list = await h.dataHallList();
    expect(
      list.dataHalls.filter(({ connectionId }) => connectionId === UNAVAILABLE).map(({ id }) => id),
    ).toEqual(REGIONS.map((region) => dataHallId(UNAVAILABLE, region)));
    expect(h.problems).toEqual([]);
  });
});

describe("The Layout-and-state endpoint (Req 7.1, 8.2)", () => {
  it("answers 404 for an identifier of no Data_Hall", async () => {
    const h = await started();
    for (const id of [
      dataHallId(HEALTHY, "sim-region-9"),
      dataHallId("unknown-lab" as ConnectionId, REGIONS[0] ?? ""),
      "no-such-hall" as DataHallId,
    ]) {
      const response = await h.get(layoutAndStatePath(id));
      expect(response.status).toBe(404);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(JSON.parse(response.body.toString("utf8"))).toEqual({
        statusCode: 404,
        error: "Not Found",
        message: "No Data_Hall has this identifier.",
      });
    }
  });

  it("sends the memoized gzip copy of the JSON to a request that accepts gzip (Req 7.1)", async () => {
    const h = await started();
    const path = layoutAndStatePath(dataHallId(HEALTHY, REGIONS[0] ?? ""));

    const plain = await h.get(path);
    expect(plain.status).toBe(200);
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["content-length"]).toBe(String(plain.body.length));

    const zipped = await h.get(path, { "accept-encoding": "gzip, deflate, br" });
    expect(zipped.status).toBe(200);
    expect(zipped.headers["content-type"]).toBe(JSON_CONTENT_TYPE);
    expect(zipped.headers["content-encoding"]).toBe("gzip");
    expect(zipped.headers.vary).toBe("accept-encoding");
    expect(zipped.headers["content-length"]).toBe(String(zipped.body.length));
    expect(zipped.body.length).toBeLessThan(plain.body.length);
    expect(gunzipSync(zipped.body).equals(plain.body)).toBe(true);

    // Until the Data_Hall changes, every request receives the same bytes.
    const again = await h.get(path, { "accept-encoding": "gzip" });
    expect(again.body.equals(zipped.body)).toBe(true);
    const hall = JSON.parse(plain.body.toString("utf8")) as LayoutAndState;
    expect(hall.dataHall.id).toBe(dataHallId(HEALTHY, REGIONS[0] ?? ""));
  });
});

describe("Secret handling (Req 1.17, 1.18, 1.23): no resolved credential value in any hall data response", () => {
  it("serves no credential value in a body, a decompressed body, or a header of any response", async () => {
    const h = await started();
    // The credentials were resolved through their Secret_References and are held in memory.
    for (const { id, secret } of CONNECTIONS) {
      expect(h.credentials.get(id)?.current()?.token?.reveal()).toBe(secret);
    }
    // Run until the failing and the Unavailable Cloud_Connection carry their statuses.
    await h.runTo(2 * INTERVAL);

    await h.dataHallList();
    for (const { id } of CONNECTIONS) {
      for (const region of REGIONS) {
        const path = layoutAndStatePath(dataHallId(id, region));
        await h.get(path);
        await h.get(path, { "accept-encoding": "gzip" });
      }
    }
    const search = (query: string) => h.get(`${HALL_DATA_ROUTES.search}?${query}`);
    const currentHall = dataHallId(HEALTHY, REGIONS[0] ?? "");
    const found = await search(
      `${SEARCH_QUERY_PARAMETER}=-vm-1&${SEARCH_HALL_PARAMETER}=${encodeURIComponent(currentHall)}`,
    );
    const foundBody = JSON.parse(found.body.toString("utf8")) as SearchResponse;
    expect(foundBody.results.length).toBeGreaterThan(0);
    expect(foundBody.total).toBeGreaterThanOrEqual(foundBody.results.length);
    expect(foundBody.results[0]?.dataHall).toBe(currentHall);
    expect((await search(`${SEARCH_QUERY_PARAMETER}=vm&${SEARCH_CURSOR_PARAMETER}=x`)).status).toBe(
      400,
    );
    for (const value of SECRET_VALUES) {
      await search(`${SEARCH_QUERY_PARAMETER}=${encodeURIComponent(value)}`);
    }
    expect((await search("")).status).toBe(400);
    expect((await h.get(layoutAndStatePath("no-such-hall" as DataHallId))).status).toBe(404);
    expect((await h.get(`${HALL_DATA_ROUTES.dataHallList}/conn%3Aregion%E0%A4`)).status).toBe(400);

    // The Unavailable status is among the responses, so its error text was checked too.
    expect(
      h.responses.some((response) => response.body.toString("utf8").includes('"unavailable":true')),
    ).toBe(true);
    for (const response of h.responses) {
      const bodies = [response.body.toString("utf8")];
      if (response.headers["content-encoding"] === "gzip") {
        bodies.push(gunzipSync(response.body).toString("utf8"));
      }
      const headers = JSON.stringify(response.headers);
      for (const value of SECRET_VALUES) {
        for (const body of bodies) {
          expect(body, response.url).not.toContain(value);
        }
        expect(headers, response.url).not.toContain(value);
      }
    }
    expect(h.problems).toEqual([]);
  });
});
