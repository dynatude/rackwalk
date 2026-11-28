// Requirement-level unit tests of the Unavailable mark (task 13.7; Req 1.4, 1.15, 1.16, 1.23,
// 1.24). Each test loads a real Backend_Configuration through `validateConfig`, so the
// Refresh_Interval and the Simulated_Adapter's Authentication_Failure_Period come from it, and
// runs the Inventory_Service on the fake clock. The focused tests of the service are in
// `inventory-service.test.ts`; these tests check the requirement texts over time and do not
// repeat them.
//
// The refresh scheduler (task 14.2) calls `tick` once per Refresh_Interval, at startup first.
// Until it exists, the tests call `tick` themselves at Refresh_Interval steps of the fake clock and
// check that each tick makes one authentication attempt at most, that each tick of an Unavailable
// Cloud_Connection reads every Secret_Reference again just before it, and that nothing is read or
// requested between ticks. Every Secret_Reference read and every adapter request goes into one
// event list: a spying environment records each variable read, a spying `readFile` records each
// secret store entry read, and a recording wrapper around each Cloud_Adapter records each
// authentication attempt and each read request.
import { tmpdir } from "node:os";
import { relative, resolve, sep } from "node:path";
import {
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  type CloudAdapter,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type ItemKey,
  type ProviderId,
  type RawInventory,
  type ReadResult,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import {
  type FakeTicker,
  type FakeTime,
  fakeAdapterRuntime,
} from "../../test/support/fake-runtime.js";
import {
  type AdapterConstructors,
  type AdapterContext,
  simulatedAdapterConstructor,
} from "../adapters/factory.js";
import { SIMULATED_CLOUD_SIGN_IN } from "../adapters/simulated/simulated-adapter.js";
import { SecretResolver } from "../config/secrets.js";
import {
  type LoadedConfig,
  startupFaultReport,
  validateConfig,
} from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { InventoryService, type TickResult } from "./inventory-service.js";

/** The fake clock's time when the Backend_Configuration is loaded: 2026-01-01T00:00:00Z. */
const START = 1_767_225_600_000;
/** The secret store directory; never touched, because `readFile` is injected. */
const STORE_DIRECTORY = resolve(tmpdir(), "rackwalk-unavailable-requirements-store");

/** Credential values that no exposed view, problem, or result may hold. */
const LAB_TOKEN = "lab-token-value-5521";
const LAB_KEY = "lab-store-key-value-8830";
const PROD_TOKEN = "prod-token-value-1187";
const LATE_TOKEN = "late-token-value-6604";
const SECRET_VALUES = [LAB_TOKEN, LAB_KEY, PROD_TOKEN, LATE_TOKEN];

const SIM_COUNTS = {
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 2,
  vmsPerAvailabilityZone: 3,
};

const id = (value: string) => value as ConnectionId;
const LAB = id("lab");

// ---------------------------------------------------------------------------------------------
// Spies
// ---------------------------------------------------------------------------------------------

/** An environment that records the name of every variable read in `events`. */
function spyingEnv(
  values: Record<string, string | undefined>,
  events: string[],
): Record<string, string | undefined> {
  return new Proxy(values, {
    get(target, property, receiver) {
      if (typeof property === "string") {
        events.push(`env ${property}`);
      }
      return Reflect.get(target, property, receiver);
    },
  });
}

/** A `readFile` over the store files by entry, which records every entry read in `events`. */
function spyingReadFile(
  files: Readonly<Record<string, string>>,
  events: string[],
): (path: string) => Promise<string> {
  return async (path) => {
    const entry = relative(STORE_DIRECTORY, path).split(sep).join("/");
    events.push(`store ${entry}`);
    const text = Object.hasOwn(files, entry) ? files[entry] : undefined;
    if (text === undefined) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
        code: "ENOENT",
      });
    }
    return text;
  };
}

/** The adapter, recording each authentication attempt and each read request in `events`. */
function recording(adapter: CloudAdapter, connectionId: string, events: string[]): CloudAdapter {
  return new Proxy(adapter, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") {
        return value;
      }
      if (property === "authenticate" || property === "retrieveInventory") {
        return (...args: unknown[]) => {
          events.push(`${connectionId} ${property}`);
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// A scripted `aws` adapter
// ---------------------------------------------------------------------------------------------

function rawInventory(): RawInventory {
  return {
    order: { basis: "sequence", value: 1 },
    regions: [{ name: "eu-west-1" }],
    availabilityZones: [],
    entities: [
      {
        providerId: "i-1" as ProviderId,
        kind: COMPUTE_KINDS.vm,
        name: "web-1",
        region: "eu-west-1",
        availabilityZone: "eu-west-1a",
        healthSignals: [{ name: "status", value: "ok" }],
        fields: {
          powerState: "Running",
          vcpuCount: 2,
          memoryBytes: 4_294_967_296,
          ipAddresses: [],
          lastPowerChange: 0,
        },
      },
    ],
    components: [],
    links: [],
    fallbackResources: [],
    incompleteReads: [],
  };
}

/**
 * An adapter registered under the `aws` adapter type that authenticates exactly while its
 * credential source holds values, and records the token it authenticates with.
 */
class ScriptedAwsAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet = [COMPUTE_FEATURES.virtualMachines];
  readonly cloudSignIn = SIMULATED_CLOUD_SIGN_IN;
  readonly tokensAtAuthentication: (string | undefined)[] = [];
  readonly #context: AdapterContext;

  constructor(context: AdapterContext) {
    this.#context = context;
  }

  authenticate(): Promise<AuthResult> {
    const values = this.#context.credentials?.current();
    this.tokensAtAuthentication.push(values?.token?.reveal());
    return Promise.resolve(
      values === undefined
        ? { outcome: "authentication-error", problem: "No credentials were given." }
        : { outcome: "ok" },
    );
  }

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    return Promise.resolve({ outcome: "ok", value: rawInventory() });
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    return Promise.resolve({
      outcome: "ok",
      value: { result: "not-found", key, order: { basis: "sequence", value: 0 } },
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface Harness {
  readonly config: LoadedConfig;
  readonly service: InventoryService;
  readonly time: FakeTime;
  readonly ticker: FakeTicker;
  /** The environment's values; a test sets a variable here. */
  readonly env: Record<string, string | undefined>;
  /** The scripted `aws` adapters by Cloud_Connection identifier. */
  readonly aws: Map<string, ScriptedAwsAdapter>;
  /** Removes and returns the events recorded since the last call. */
  drain(): string[];
}

function loadedConfig(input: unknown): LoadedConfig {
  const result = validateConfig(withAccessAndAudit(input), [computeExtension], {
    plainHttpForTests: true,
  });
  if (!result.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(result.faults)}`);
  }
  return result.config;
}

/** A service over the Backend_Configuration, with the spies, and the clock at `START`. */
function start(
  input: unknown,
  env: Record<string, string | undefined>,
  files: Readonly<Record<string, string>> = {},
): Harness {
  const config = loadedConfig(input);
  const { runtime, time, ticker } = fakeAdapterRuntime(START);
  const events: string[] = [];
  const aws = new Map<string, ScriptedAwsAdapter>();
  const constructors: AdapterConstructors = {
    simulated: (connection, context) =>
      recording(simulatedAdapterConstructor(connection, context), connection.id, events),
    aws: (connection, context) => {
      const adapter = new ScriptedAwsAdapter(context);
      aws.set(connection.id, adapter);
      return recording(adapter, connection.id, events);
    },
  };
  const service = new InventoryService({
    registry: config.registry,
    runtime,
    secrets: new SecretResolver({
      env: spyingEnv(env, events),
      storeDirectory: config.parsed.secretStore?.directory,
      readFile: spyingReadFile(files, events),
    }),
    constructors,
  });
  return { config, service, time, ticker, env, aws, drain: () => events.splice(0) };
}

async function loadAll(h: Harness): Promise<void> {
  const result = await h.service.load(h.config.cloudConnections);
  if (!result.ok) {
    throw new Error(
      `expected the Cloud_Connections to load:\n${startupFaultReport(result.faults)}`,
    );
  }
}

/** Moves the clock to `START + offset` and runs one refresh step of the Cloud_Connection. */
async function tickAt(h: Harness, offset: number, connectionId: ConnectionId): Promise<TickResult> {
  h.time.advanceTo(START + offset);
  return h.service.tick(connectionId);
}

/**
 * Lets time pass between two ticks, with the simulation ticking, and checks that no
 * Secret_Reference is read and no request is made meanwhile.
 */
async function idle(h: Harness, from: number, to: number): Promise<void> {
  for (const fraction of [0.25, 0.5, 0.75]) {
    h.time.advanceTo(START + from + Math.round((to - from) * fraction));
    h.ticker.tick();
    await Promise.resolve();
  }
  expect(h.drain()).toEqual([]);
}

function expectOutcome<O extends TickResult["outcome"]>(
  result: TickResult,
  outcome: O,
): Extract<TickResult, { outcome: O }> {
  expect(result.outcome).toBe(outcome);
  return result as Extract<TickResult, { outcome: O }>;
}

/** What the service exposes, with the given results, as JSON; the adapters are left out. */
function exposedText(h: Harness, results: readonly TickResult[]): string {
  const views = [...h.service.connections.values()].map(
    ({ connection, capabilitySet, availability }) => ({
      connection,
      capabilitySet,
      availability,
      problems: h.service.recordedProblems(connection.id),
    }),
  );
  return JSON.stringify({ views, results });
}

function expectNoSecret(text: string): void {
  for (const value of SECRET_VALUES) {
    expect(text).not.toContain(value);
  }
}

// ---------------------------------------------------------------------------------------------
// Configurations
// ---------------------------------------------------------------------------------------------

const REFRESH_INTERVAL_SECONDS = 30;

/**
 * One simulated Cloud_Connection whose Authentication_Failure_Period starts at load and lasts
 * `lengthSeconds`, with one environment and one secret store credential, which the
 * Simulated_Adapter ignores and the Inventory_Service reads all the same.
 */
function labConfig(lengthSeconds: number): unknown {
  return {
    refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    secretStore: { directory: STORE_DIRECTORY },
    cloudConnections: [
      {
        id: "lab",
        name: "Lab",
        adapterType: "simulated",
        credentials: {
          token: { secretRef: { env: "LAB_TOKEN" } },
          key: { secretRef: { store: "lab/key" } },
        },
        simulated: {
          seed: 7,
          ...SIM_COUNTS,
          authenticationFailurePeriod: { startSeconds: 0, lengthSeconds },
        },
      },
    ],
  };
}

const LAB_ENV = () => ({ LAB_TOKEN });
const LAB_FILES = { "lab/key": `${LAB_KEY}\n` };
/** The events of a tick of the Unavailable lab: both references read again, then the attempt. */
const LAB_RETRY = ["env LAB_TOKEN", "store lab/key", "lab authenticate"];

/** The authentication error that the Simulated_Adapter answers during the period. */
const LAB_AUTHENTICATION_ERROR = {
  kind: "connection-error",
  connectionId: "lab",
  cause: "authentication",
  problem: expect.stringContaining(
    "Simulated authentication error during the Authentication_Failure_Period",
  ),
};

/**
 * Four Cloud_Connections: `east` names an environment variable that is not set, `vault` names a
 * secret store entry that does not exist, and `prod` and `lab` can be read.
 */
function mixedConfig(): unknown {
  return {
    refreshIntervalSeconds: 60,
    secretStore: { directory: STORE_DIRECTORY },
    cloudConnections: [
      {
        id: "east",
        name: "East",
        adapterType: "aws",
        credentials: { token: { secretRef: { env: "EAST_TOKEN" } } },
      },
      {
        id: "vault",
        name: "Vault",
        adapterType: "aws",
        credentials: { token: { secretRef: { store: "vault/token" } } },
      },
      {
        id: "prod",
        name: "Production",
        adapterType: "aws",
        credentials: { token: { secretRef: { env: "PROD_TOKEN" } } },
      },
      { id: "lab", name: "Lab", adapterType: "simulated", simulated: { seed: 3, ...SIM_COUNTS } },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Req 1.4: IF a Cloud_Adapter fails to authenticate with the cloud provider after a Cloud_Connection was saved or loaded from the Backend_Configuration, THEN THE Inventory_Service SHALL mark the Cloud_Connection as Unavailable and record the authentication error for Administrators", () => {
  it("marks the Cloud_Connection Unavailable at the first failed attempt, records the error, which names the failure and holds no credential value, and reads nothing", async () => {
    const h = start(labConfig(90), LAB_ENV(), LAB_FILES);
    await loadAll(h);
    // Loading reads the credentials (Req 1.17) and makes no provider request, so nothing failed yet.
    expect(h.drain()).toEqual(["env LAB_TOKEN", "store lab/key"]);
    expect(h.service.connection(LAB)?.availability).toEqual({
      unavailable: false,
      connectionErrors: [],
    });

    const result = expectOutcome(await tickAt(h, 0, LAB), "unavailable");
    expect(result.availability).toEqual({
      unavailable: true,
      unavailableError: expect.stringContaining("Authentication_Failure_Period"),
      connectionErrors: [LAB_AUTHENTICATION_ERROR],
    });
    expect(h.service.connection(LAB)?.availability).toEqual(result.availability);
    expect(h.service.recordedProblems(LAB)).toEqual([LAB_AUTHENTICATION_ERROR]);
    // One attempt and no read request.
    expect(h.drain()).toEqual(["lab authenticate"]);
    expectNoSecret(exposedText(h, [result]));
  });
});

describe("Req 1.15: WHILE a Cloud_Connection is marked Unavailable, THE Inventory_Service SHALL attempt once per Refresh_Interval to authenticate the Cloud_Connection's Cloud_Adapter with the cloud provider, using the Cloud_Connection's credentials; Req 1.24: WHILE a Cloud_Connection loaded from the Backend_Configuration is marked Unavailable, THE Inventory_Service SHALL read each credential of the Cloud_Connection through the credential's Secret_Reference again before each authentication attempt of criterion 15", () => {
  it("makes one attempt per Refresh_Interval of the Backend_Configuration, each just after reading every Secret_Reference again, and nothing between ticks", async () => {
    const h = start(labConfig(90), LAB_ENV(), LAB_FILES);
    const interval = h.config.refreshInterval;
    expect(interval).toBe(REFRESH_INTERVAL_SECONDS * 1_000);
    await loadAll(h);
    h.drain();

    expectOutcome(await tickAt(h, 0, LAB), "unavailable");
    expect(h.drain()).toEqual(["lab authenticate"]);
    for (const step of [1, 2]) {
      await idle(h, (step - 1) * interval, step * interval);
      const result = expectOutcome(await tickAt(h, step * interval, LAB), "unavailable");
      expect(h.drain()).toEqual(LAB_RETRY);
      expect(result.availability.connectionErrors).toEqual([LAB_AUTHENTICATION_ERROR]);
    }
  });
});

describe("Req 1.16: WHEN the Cloud_Adapter of a Cloud_Connection that is marked Unavailable authenticates successfully with the Cloud_Connection's credentials, THE Inventory_Service SHALL clear the Unavailable mark and retrieve the Inventory from the Cloud_Adapter", () => {
  it.each([
    { lengthSeconds: 90, ends: "on a tick" },
    { lengthSeconds: 75, ends: "between two ticks" },
  ])(
    "clears the mark and retrieves at the first tick at or after the period's end, when it ends $ends",
    async ({ lengthSeconds }) => {
      const h = start(labConfig(lengthSeconds), LAB_ENV(), LAB_FILES);
      const interval = h.config.refreshInterval;
      await loadAll(h);
      for (const step of [0, 1, 2]) {
        // The tick at 60 seconds still lies in the period of either length.
        expectOutcome(await tickAt(h, step * interval, LAB), "unavailable");
      }
      h.drain();

      // The first tick at or after the end: 90 seconds after the load.
      const result = expectOutcome(await tickAt(h, 3 * interval, LAB), "refreshed");
      expect(h.drain()).toEqual([...LAB_RETRY, "lab retrieveInventory"]);
      expect(result.availability).toEqual({ unavailable: false, connectionErrors: [] });
      expect(h.service.connection(LAB)?.availability.unavailable).toBe(false);
      expect(h.service.recordedProblems(LAB)).toEqual([]);

      // The same tick returns the normalized Inventory of the Simulated_Adapter.
      const { inventory } = result.refresh;
      expect(inventory.connectionId).toBe("lab");
      const kinds = inventory.entities.map(({ kind }) => kind);
      expect(kinds.filter((kind) => kind === COMPUTE_KINDS.host)).toHaveLength(2);
      expect(kinds.filter((kind) => kind === COMPUTE_KINDS.vm)).toHaveLength(3);
      expect(inventory.entities.every(({ key }) => key.startsWith("lab:"))).toBe(true);
      expect(result.refresh.problems).toEqual([]);

      // Once available, a tick retrieves without reading the credentials or authenticating.
      await idle(h, 3 * interval, 4 * interval);
      expectOutcome(await tickAt(h, 4 * interval, LAB), "refreshed");
      expect(h.drain()).toEqual(["lab retrieveInventory"]);
      expectNoSecret(exposedText(h, [result]));
    },
  );
});

describe("Req 1.23: IF the Inventory_Service cannot read a credential of a Cloud_Connection from the environment variable or secret store entry that the credential's Secret_Reference names, THEN THE Inventory_Service SHALL mark the Cloud_Connection as Unavailable, record for Administrators an error that names the Secret_Reference and excludes every credential value, and continue loading the other Cloud_Connections", () => {
  it("marks only the Cloud_Connections with an unreadable reference, while the others load and refresh", async () => {
    const h = start(mixedConfig(), { PROD_TOKEN });
    await loadAll(h);
    expect([...h.service.connections.keys()]).toEqual(["east", "vault", "prod", "lab"]);

    const east = h.service.connection(id("east"))?.availability;
    expect(east).toEqual({
      unavailable: true,
      unavailableError: expect.stringContaining('environment variable "EAST_TOKEN"'),
      connectionErrors: [
        {
          kind: "connection-error",
          connectionId: "east",
          cause: "secret-reference",
          secretReference: { env: "EAST_TOKEN" },
          problem: expect.stringContaining('environment variable "EAST_TOKEN" is not set'),
        },
      ],
    });
    const vault = h.service.connection(id("vault"))?.availability;
    expect(vault?.connectionErrors).toEqual([
      {
        kind: "connection-error",
        connectionId: "vault",
        cause: "secret-reference",
        secretReference: { store: "vault/token" },
        problem: expect.stringContaining(
          'secret store entry "vault/token" cannot be read (ENOENT)',
        ),
      },
    ]);
    // The error names the store entry, not the path of the file.
    expect(vault?.unavailableError).not.toContain(STORE_DIRECTORY);
    expect(h.service.recordedProblems(id("east"))).toEqual(east?.connectionErrors);
    expect(h.service.connection(id("prod"))?.availability.unavailable).toBe(false);
    expect(h.service.connection(id("lab"))?.availability.unavailable).toBe(false);
    h.drain();

    const eastResult = expectOutcome(await tickAt(h, 0, id("east")), "unavailable");
    const vaultResult = expectOutcome(await tickAt(h, 0, id("vault")), "unavailable");
    const prodResult = expectOutcome(await tickAt(h, 0, id("prod")), "refreshed");
    const labResult = expectOutcome(await tickAt(h, 0, id("lab")), "refreshed");
    // The marked Cloud_Connections read their references again and attempt nothing.
    expect(h.drain()).toEqual([
      "env EAST_TOKEN",
      "store vault/token",
      "prod authenticate",
      "prod retrieveInventory",
      "lab authenticate",
      "lab retrieveInventory",
    ]);
    expect(h.aws.get("east")?.tokensAtAuthentication).toEqual([]);
    expect(eastResult.availability).toEqual(east);
    expect(vaultResult.availability).toEqual(vault);
    expect(prodResult.refresh.inventory.entities).toHaveLength(1);
    expect(labResult.refresh.inventory.entities).toHaveLength(5);
    expectNoSecret(exposedText(h, [eastResult, vaultResult, prodResult, labResult]));
  });

  it("clears the mark at the next tick after the environment variable is set, and the others stay as they are", async () => {
    const h = start(mixedConfig(), { PROD_TOKEN });
    const interval = h.config.refreshInterval;
    await loadAll(h);
    const east = id("east");
    expectOutcome(await tickAt(h, 0, east), "unavailable");
    expectOutcome(await tickAt(h, interval, east), "unavailable");
    h.drain();

    h.env.EAST_TOKEN = LATE_TOKEN;
    await idle(h, interval, 2 * interval);
    const result = expectOutcome(await tickAt(h, 2 * interval, east), "refreshed");
    expect(h.drain()).toEqual(["env EAST_TOKEN", "east authenticate", "east retrieveInventory"]);
    expect(result.availability).toEqual({ unavailable: false, connectionErrors: [] });
    expect(h.service.recordedProblems(east)).toEqual([]);
    expect(h.aws.get("east")?.tokensAtAuthentication).toEqual([LATE_TOKEN]);

    expectOutcome(await tickAt(h, 2 * interval, id("vault")), "unavailable");
    expectOutcome(await tickAt(h, 2 * interval, id("prod")), "refreshed");
    expectNoSecret(exposedText(h, [result]));
  });
});
