// Unit tests of the Inventory_Service (tasks.md, task 13.6; Req 1.1 to 1.4, 1.15, 1.16, 1.20,
// 1.23, 1.24, 1.29, 2.1, 2.8) with the Simulated_Adapter, scripted adapters registered under the
// `aws` adapter type, a SecretResolver over an injected environment, and the fake runtime.
// access-and-audit task 2.3 adds the Cloud_Sign_In secrets (access-and-audit Req 3.12).
import {
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  type CloudAdapter,
  type CloudConnection,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type ItemKey,
  type ProviderId,
  type RawEntity,
  type RawInventory,
  type ReadResult,
  type SimSettings,
  type TopologyItem,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  type AdapterConstructors,
  type AdapterContext,
  DEFAULT_ADAPTER_CONSTRUCTORS,
} from "../adapters/factory.js";
import { simulatedCapabilitySet } from "../adapters/simulated/capabilities.js";
import { SIMULATED_CLOUD_SIGN_IN } from "../adapters/simulated/simulated-adapter.js";
import { SecretResolver } from "../config/secrets.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { InventoryService, type TickResult } from "./inventory-service.js";

const SECRET = "s3cr3t-value-never-shown";

function computeRegistry(): ExtensionRegistry {
  const result = buildExtensionRegistry({});
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("\n"));
  }
  return result.registry;
}

const SETTINGS: SimSettings = {
  seed: 11,
  regionCount: 1,
  availabilityZonesPerRegion: 2,
  hostsPerAvailabilityZone: 2,
  vmsPerAvailabilityZone: 3,
  extensionCounts: {},
};

function simulated(id: string, name: string, settings: SimSettings = SETTINGS): CloudConnection {
  return {
    id: id as ConnectionId,
    name,
    adapterType: "simulated",
    credentials: {},
    simSettings: settings,
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

/** A Cloud_Connection of a scripted adapter, with one credential from an environment variable. */
function scripted(
  id: string,
  name: string,
  variable = `${id.toUpperCase()}_TOKEN`,
): CloudConnection {
  return {
    id: id as ConnectionId,
    name,
    adapterType: "aws",
    credentials: { token: { env: variable } },
    capabilityRemovals: [],
    excludedResourceTypes: [],
  };
}

type Answer<T> = T | "hang" | "reject";

/**
 * An adapter whose answers a test scripts. Each request takes the next scripted answer, the last
 * one again once the script runs out. It records the credential value it sees at each request.
 */
class ScriptedAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet = [COMPUTE_FEATURES.virtualMachines];
  readonly cloudSignIn = SIMULATED_CLOUD_SIGN_IN;
  authAnswers: Answer<AuthResult>[] = [{ outcome: "ok" }];
  readAnswers: Answer<AdapterResult<RawInventory>>[] = [{ outcome: "ok", value: rawInventory() }];
  authCalls = 0;
  readCalls = 0;
  readonly tokensSeen: (string | undefined)[] = [];

  readonly context: AdapterContext;

  constructor(context: AdapterContext) {
    this.context = context;
  }

  authenticate(): Promise<AuthResult> {
    this.authCalls += 1;
    this.#see();
    return answer(this.authAnswers, this.authCalls);
  }

  retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    this.readCalls += 1;
    this.#see();
    return answer(this.readAnswers, this.readCalls);
  }

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    return Promise.resolve({
      outcome: "ok",
      value: { result: "not-found", key, order: { basis: "sequence", value: 0 } },
    });
  }

  #see(): void {
    this.tokensSeen.push(this.context.credentials?.current()?.token?.reveal());
  }
}

function answer<T>(answers: readonly Answer<T>[], call: number): Promise<T> {
  const next = answers[Math.min(call, answers.length) - 1];
  if (next === undefined || next === "hang") {
    return new Promise<T>(() => {});
  }
  if (next === "reject") {
    return Promise.reject(new Error(`provider exploded with ${SECRET}`));
  }
  return Promise.resolve(next);
}

function vm(providerId: string, name: string): RawEntity {
  return {
    providerId: providerId as ProviderId,
    kind: COMPUTE_KINDS.vm,
    name,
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
  };
}

function rawInventory(overrides: Partial<RawInventory> = {}): RawInventory {
  return {
    order: { basis: "sequence", value: 1 },
    regions: [{ name: "eu-west-1" }],
    availabilityZones: [],
    entities: [vm("i-1", "web-1")],
    components: [],
    links: [],
    fallbackResources: [],
    incompleteReads: [],
    ...overrides,
  };
}

interface Harness {
  readonly service: InventoryService;
  readonly env: Record<string, string | undefined>;
  readonly adapters: Map<string, ScriptedAdapter>;
  readonly registry: ExtensionRegistry;
  readonly time: ReturnType<typeof fakeAdapterRuntime>["time"];
}

/**
 * A service whose `aws` adapters are scripted adapters, set up by `script` before first use, with
 * the given Topology_Definition items in effect for every Cloud_Connection.
 */
function harness(
  env: Record<string, string | undefined> = {},
  script: (id: string, adapter: ScriptedAdapter) => void = () => {},
  topology: readonly TopologyItem[] = [],
): Harness {
  const registry = computeRegistry();
  const { runtime, time } = fakeAdapterRuntime(1_000);
  const adapters = new Map<string, ScriptedAdapter>();
  const constructors: AdapterConstructors = {
    ...DEFAULT_ADAPTER_CONSTRUCTORS,
    aws: (connection, context) => {
      const adapter = new ScriptedAdapter(context);
      script(connection.id, adapter);
      adapters.set(connection.id, adapter);
      return adapter;
    },
  };
  const service = new InventoryService({
    registry,
    runtime,
    secrets: new SecretResolver({ env }),
    constructors,
    chooseSeed: () => 4_242,
    topology: () => topology,
  });
  return { service, env, adapters, registry, time };
}

function adapterOf(h: Harness, id: string): ScriptedAdapter {
  const adapter = h.adapters.get(id);
  if (adapter === undefined) {
    throw new Error(`no adapter for ${id}`);
  }
  return adapter;
}

function expectOutcome<O extends TickResult["outcome"]>(
  result: TickResult,
  outcome: O,
): Extract<TickResult, { outcome: O }> {
  expect(result.outcome).toBe(outcome);
  return result as Extract<TickResult, { outcome: O }>;
}

const id = (value: string) => value as ConnectionId;

describe("InventoryService.load (Req 1.1, 1.2, 1.20, 1.29)", () => {
  it("registers each Cloud_Connection with its identifier, name, settings, and Capability_Set", async () => {
    const h = harness({ PROD_TOKEN: SECRET });
    const unseeded: SimSettings = { ...SETTINGS };
    delete unseeded.seed;
    const result = await h.service.load([
      simulated("lab", "Lab"),
      simulated("demo", "Demo", unseeded),
      scripted("prod", "Production"),
    ]);
    if (!result.ok) {
      throw new Error("expected the Cloud_Connections to load");
    }
    expect(result.connections.map(({ connection }) => [connection.id, connection.name])).toEqual([
      ["lab", "Lab"],
      ["demo", "Demo"],
      ["prod", "Production"],
    ]);
    expect([...h.service.connections.keys()]).toEqual(["lab", "demo", "prod"]);

    const lab = h.service.connection(id("lab"));
    expect(lab?.connection.simSettings).toEqual(SETTINGS);
    expect(lab?.capabilitySet).toEqual(simulatedCapabilitySet(h.registry, simulated("lab", "Lab")));
    // A seed is chosen when a Cloud_Connection without one is loaded (Req 1.6).
    expect(h.service.connection(id("demo"))?.connection.simSettings?.seed).toBe(4_242);
    expect(h.service.connection(id("prod"))?.capabilitySet).toEqual([
      COMPUTE_FEATURES.virtualMachines,
    ]);
    for (const { availability } of result.connections) {
      expect(availability).toEqual({ unavailable: false, connectionErrors: [] });
    }
  });

  it("makes no provider request while it loads", async () => {
    const h = harness({ PROD_TOKEN: SECRET });
    await h.service.load([scripted("prod", "Production")]);
    expect(adapterOf(h, "prod").authCalls).toBe(0);
    expect(adapterOf(h, "prod").readCalls).toBe(0);
  });

  it("registers nothing where an adapter type is not registered, and returns the fault", async () => {
    const registry = computeRegistry();
    const { runtime } = fakeAdapterRuntime();
    const service = new InventoryService({
      registry,
      runtime,
      secrets: new SecretResolver({ env: {} }),
    });
    const result = await service.load([simulated("lab", "Lab"), scripted("prod", "Production")]);
    if (result.ok) {
      throw new Error("expected a startup fault");
    }
    expect(result.faults).toMatchObject([
      { type: "unregistered-adapter-type", connection: { id: "prod", name: "Production" } },
    ]);
    expect(service.connections.size).toBe(0);
  });

  it("hands each adapter the resolved credentials of its own Cloud_Connection only", async () => {
    const h = harness({ A_TOKEN: "alpha", B_TOKEN: "beta" });
    await h.service.load([scripted("a", "A"), scripted("b", "B")]);
    await h.service.tick(id("a"));
    await h.service.tick(id("b"));
    expect(adapterOf(h, "a").tokensSeen).toEqual(["alpha", "alpha"]);
    expect(adapterOf(h, "b").tokensSeen).toEqual(["beta", "beta"]);
  });
});

describe("InventoryService.register (Req 1.3)", () => {
  it("registers a saved Cloud_Connection by the same path, in place of one with its identifier", async () => {
    const h = harness();
    await h.service.load([simulated("lab", "Lab")]);
    const renamed = simulated("lab", "Lab West", { ...SETTINGS, hideHosts: true });
    const result = await h.service.register(renamed);
    if (!result.ok) {
      throw new Error("expected the Cloud_Connection to register");
    }
    expect(result.connection.connection.name).toBe("Lab West");
    expect(result.connection.capabilitySet).toEqual(simulatedCapabilitySet(h.registry, renamed));
    expect(result.connection.capabilitySet).not.toContain(COMPUTE_FEATURES.hosts);
    expect(h.service.connections.size).toBe(1);
  });
});

describe("InventoryService.remove (administration Req 1.6; administration design choice 17)", () => {
  it("stops serving the removed Cloud_Connection's ticks and recorded problems, and leaves the others", async () => {
    const h = harness();
    await h.service.load([scripted("bad", "Bad", "MISSING_TOKEN"), simulated("lab", "Lab")]);
    expect(h.service.recordedProblems(id("bad"))).not.toEqual([]);

    expect(h.service.remove(id("bad"))).toBe(true);
    await expect(h.service.tick(id("bad"))).rejects.toThrow(RangeError);
    expect(h.service.recordedProblems(id("bad"))).toEqual([]);
    expect(h.service.connection(id("bad"))).toBeUndefined();
    expect([...h.service.connections.keys()]).toEqual(["lab"]);
    expectOutcome(await h.service.tick(id("lab")), "refreshed");
    // Removing an identifier that is not registered does nothing.
    expect(h.service.remove(id("bad"))).toBe(false);
  });
});

describe("Superseded Topology_Definition entries (administration Req 5.13; administration design choice 15)", () => {
  it("records one topology-entry-superseded record for a reported item with a Topology_Definition entry's key", async () => {
    const entry: TopologyItem = { ...vm("i-1", "web-1-from-topology"), category: "entity" };
    const h = harness({ PROD_TOKEN: SECRET }, () => {}, [entry]);
    await h.service.load([scripted("prod", "Production")]);

    const result = expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(result.superseded).toEqual([entry]);
    // The reported item is the one in the Inventory.
    expect(result.refresh.inventory.entities.map(({ name }) => name)).toEqual(["web-1"]);
    expect(h.service.recordedProblems(id("prod"))).toEqual([
      {
        kind: "topology-entry-superseded",
        connectionId: "prod",
        dataHall: dataHallId(id("prod"), "eu-west-1"),
        entryCategory: "entity",
        key: entityKey(id("prod"), "i-1"),
        problem: expect.stringContaining('"i-1"'),
      },
    ]);
  });
});

describe("Unreadable Secret_References (Req 1.23, 1.24)", () => {
  it("marks only that Cloud_Connection Unavailable, naming the reference and no value", async () => {
    const h = harness({ GOOD_TOKEN: SECRET });
    const result = await h.service.load([
      scripted("bad", "Bad", "MISSING_TOKEN"),
      scripted("good", "Good", "GOOD_TOKEN"),
      simulated("lab", "Lab"),
    ]);
    if (!result.ok) {
      throw new Error("expected the Cloud_Connections to load");
    }
    const bad = h.service.connection(id("bad"));
    expect(bad?.availability.unavailable).toBe(true);
    expect(bad?.availability.connectionErrors).toEqual([
      {
        kind: "connection-error",
        connectionId: "bad",
        cause: "secret-reference",
        secretReference: { env: "MISSING_TOKEN" },
        problem: expect.stringContaining('"MISSING_TOKEN"'),
      },
    ]);
    expect(bad?.availability.unavailableError).toContain("MISSING_TOKEN");
    expect(h.service.recordedProblems(id("bad"))).toEqual(bad?.availability.connectionErrors);
    expect(h.service.connection(id("good"))?.availability.unavailable).toBe(false);
    expect(h.service.connection(id("lab"))?.availability.unavailable).toBe(false);

    expectOutcome(await h.service.tick(id("good")), "refreshed");
    expectOutcome(await h.service.tick(id("lab")), "refreshed");
    // The Unavailable Cloud_Connection tries nothing while its reference stays unreadable.
    expectOutcome(await h.service.tick(id("bad")), "unavailable");
    expect(adapterOf(h, "bad").authCalls).toBe(0);
    // The views that the service exposes hold no credential value. (The scripted adapter's own
    // `tokensSeen` record holds them, so the adapter is left out here.)
    const exposed = [...h.service.connections.values()].map(
      ({ connection, capabilitySet, availability }) => ({
        connection,
        capabilitySet,
        availability,
        problems: h.service.recordedProblems(connection.id),
      }),
    );
    expect(JSON.stringify(exposed)).not.toContain(SECRET);
  });

  it("reads the references again at each tick, and authenticates and retrieves once they read", async () => {
    const h = harness({});
    await h.service.load([scripted("prod", "Production")]);
    expectOutcome(await h.service.tick(id("prod")), "unavailable");

    h.env.PROD_TOKEN = "rotated";
    const result = expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(result.availability).toEqual({ unavailable: false, connectionErrors: [] });
    expect(adapterOf(h, "prod").tokensSeen).toEqual(["rotated", "rotated"]);
    expect(h.service.recordedProblems(id("prod"))).toEqual([]);
  });
});

/** A scripted Cloud_Connection with one Cloud_Sign_In secret from the given variable. */
function withSignIn(connection: CloudConnection, variable: string): CloudConnection {
  return {
    ...connection,
    cloudSignIn: { options: { tenant: "ops" }, credentials: { clientKey: { env: variable } } },
  };
}

describe("Cloud_Sign_In secrets (access-and-audit Req 3.12)", () => {
  it("marks the Cloud_Connection Unavailable for an unreadable Cloud_Sign_In secret, naming the Secret_Reference only", async () => {
    const h = harness({ PROD_TOKEN: SECRET });
    await h.service.load([withSignIn(scripted("prod", "Production"), "MISSING_SIGN_IN_KEY")]);
    const prod = h.service.connection(id("prod"));
    expect(prod?.availability.unavailable).toBe(true);
    expect(prod?.availability.connectionErrors).toEqual([
      {
        kind: "connection-error",
        connectionId: "prod",
        cause: "secret-reference",
        secretReference: { env: "MISSING_SIGN_IN_KEY" },
        problem:
          'Cloud_Sign_In credential "clientKey": The Secret_Reference to the environment variable "MISSING_SIGN_IN_KEY" is not set.',
      },
    ]);
    expect(prod?.availability.unavailableError).toContain("MISSING_SIGN_IN_KEY");
    expect(h.service.cloudSignInSettings(id("prod"))).toBeUndefined();

    // The Cloud_Connection tries nothing while the Cloud_Sign_In secret stays unreadable, and
    // nothing it exposes holds the value of its own readable credential.
    expectOutcome(await h.service.tick(id("prod")), "unavailable");
    expect(adapterOf(h, "prod").authCalls).toBe(0);
    expect(JSON.stringify(prod?.availability)).not.toContain(SECRET);
    expect(JSON.stringify(h.service.recordedProblems(id("prod")))).not.toContain(SECRET);
  });

  it("gives the resolved Cloud_Sign_In settings to their reader only, never to the adapter", async () => {
    const signInSecret = "sign-in-secret-value";
    const h = harness({ PROD_TOKEN: SECRET, PROD_SIGN_IN_KEY: signInSecret });
    await h.service.load([withSignIn(scripted("prod", "Production"), "PROD_SIGN_IN_KEY")]);
    expectOutcome(await h.service.tick(id("prod")), "refreshed");

    const settings = h.service.cloudSignInSettings(id("prod"));
    expect(settings?.options).toEqual({ tenant: "ops" });
    expect(settings?.credentials.clientKey?.reveal()).toBe(signInSecret);
    expect(JSON.stringify(settings)).not.toContain(signInSecret);
    const adapterCredentials = adapterOf(h, "prod").context.credentials?.current();
    expect(Object.keys(adapterCredentials ?? {})).toEqual(["token"]);
  });
});

describe("Authentication failures (Req 1.4, 1.15, 1.16)", () => {
  it("marks the Cloud_Connection Unavailable when the first authentication fails, without reading", async () => {
    const h = harness({ PROD_TOKEN: SECRET }, (_, adapter) => {
      adapter.authAnswers = [{ outcome: "authentication-error", problem: "Invalid token." }];
    });
    await h.service.load([scripted("prod", "Production")]);
    const result = expectOutcome(await h.service.tick(id("prod")), "unavailable");
    expect(result.availability.connectionErrors).toEqual([
      {
        kind: "connection-error",
        connectionId: "prod",
        cause: "authentication",
        problem: expect.stringContaining("Invalid token."),
      },
    ]);
    expect(result.availability.unavailableError).toContain("Invalid token.");
    expect(adapterOf(h, "prod").readCalls).toBe(0);
    expect(JSON.stringify(h.service.recordedProblems(id("prod")))).not.toContain(SECRET);
  });

  it("retries with the references read again, then clears the mark and retrieves", async () => {
    const h = harness({ PROD_TOKEN: "old" }, (_, adapter) => {
      adapter.authAnswers = [
        { outcome: "authentication-error", problem: "Expired." },
        { outcome: "authentication-error", problem: "Expired." },
        { outcome: "ok" },
      ];
    });
    await h.service.load([scripted("prod", "Production")]);
    expectOutcome(await h.service.tick(id("prod")), "unavailable");
    expectOutcome(await h.service.tick(id("prod")), "unavailable");
    h.env.PROD_TOKEN = "new";
    const result = expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(result.availability.unavailable).toBe(false);
    const adapter = adapterOf(h, "prod");
    expect(adapter.authCalls).toBe(3);
    expect(adapter.readCalls).toBe(1);
    // Each attempt of an Unavailable Cloud_Connection uses the values read just before it.
    expect(adapter.tokensSeen).toEqual(["old", "old", "new", "new"]);
    // An available, authenticated Cloud_Connection retrieves without authenticating again.
    expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(adapter.authCalls).toBe(3);
  });

  it("marks the Cloud_Connection Unavailable when a read is answered with an authentication error", async () => {
    const h = harness({ PROD_TOKEN: SECRET }, (_, adapter) => {
      adapter.readAnswers = [
        { outcome: "ok", value: rawInventory() },
        { outcome: "authentication-error", problem: "Token revoked." },
        { outcome: "ok", value: rawInventory() },
      ];
    });
    await h.service.load([scripted("prod", "Production")]);
    expectOutcome(await h.service.tick(id("prod")), "refreshed");
    const marked = expectOutcome(await h.service.tick(id("prod")), "unavailable");
    expect(marked.availability.connectionErrors).toMatchObject([
      { cause: "authentication", problem: expect.stringContaining("Token revoked.") },
    ]);
    // The next tick authenticates again before it reads.
    expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(adapterOf(h, "prod").authCalls).toBe(2);
  });

  it("clears the mark of the Simulated_Adapter when its Authentication_Failure_Period ends", async () => {
    const h = harness();
    await h.service.load([
      simulated("lab", "Lab", {
        ...SETTINGS,
        authenticationFailurePeriod: { start: 0, length: 60_000 },
      }),
    ]);
    expectOutcome(await h.service.tick(id("lab")), "unavailable");
    h.time.advance(61_000);
    const result = expectOutcome(await h.service.tick(id("lab")), "refreshed");
    expect(result.availability.unavailable).toBe(false);
  });
});

describe("InventoryService.tick retrieval (Req 2.1)", () => {
  it("retrieves and normalizes the Inventory of the Simulated_Adapter into a full refresh", async () => {
    const h = harness();
    await h.service.load([simulated("lab", "Lab")]);
    h.time.advance(5_000);
    const { refresh } = expectOutcome(await h.service.tick(id("lab")), "refreshed");
    const kinds = refresh.inventory.entities.map(({ kind }) => kind);
    expect(kinds.filter((kind) => kind === COMPUTE_KINDS.host)).toHaveLength(4);
    expect(kinds.filter((kind) => kind === COMPUTE_KINDS.vm)).toHaveLength(6);
    expect(refresh.inventory.connectionId).toBe("lab");
    expect(refresh.inventory.entities.every(({ key }) => key.startsWith("lab:"))).toBe(true);
    // Every Health_Signal carries the receipt time of the read.
    const stamps = refresh.inventory.entities.flatMap(({ healthSignals }) =>
      healthSignals.map(({ reportedAt }) => reportedAt),
    );
    expect(new Set(stamps)).toEqual(new Set([6_000]));
    expect(refresh.problems).toEqual([]);
    expect(refresh.incompleteData).toEqual([]);
  });

  it("records the problems of the last successful read and keeps them across a failed read", async () => {
    const h = harness({ PROD_TOKEN: SECRET }, (_, adapter) => {
      adapter.readAnswers = [
        {
          outcome: "ok",
          value: rawInventory({
            entities: [vm("i-1", "web-1"), vm("i-1", "web-1-copy")],
            incompleteReads: [{ kind: COMPUTE_KINDS.vm, problem: "Listing VMs was refused." }],
          }),
        },
        { outcome: "provider-error", problem: "Service unavailable." },
        { outcome: "ok", value: rawInventory() },
      ];
    });
    await h.service.load([scripted("prod", "Production")]);

    const first = expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(first.refresh.inventory.entities).toHaveLength(1);
    expect(first.refresh.problems).toMatchObject([
      { kind: "duplicate-provider-id-skipped", providerId: "i-1" },
    ]);
    expect(first.refresh.incompleteData).toMatchObject([
      { kind: "incomplete-data", itemKind: COMPUTE_KINDS.vm, problem: expect.any(String) },
    ]);
    const recorded = h.service.recordedProblems(id("prod")).map(({ kind }) => kind);
    expect(recorded).toEqual(["incomplete-data", "duplicate-provider-id-skipped"]);

    const failed = expectOutcome(await h.service.tick(id("prod")), "read-failed");
    expect(failed.failure).toEqual({ outcome: "provider-error", problem: "Service unavailable." });
    expect(failed.availability.unavailable).toBe(false);
    expect(h.service.recordedProblems(id("prod")).map(({ kind }) => kind)).toEqual(recorded);

    expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(h.service.recordedProblems(id("prod"))).toEqual([]);
  });

  it("returns a rate-limit response as a failed read for the scheduler", async () => {
    const h = harness({ PROD_TOKEN: SECRET }, (_, adapter) => {
      adapter.readAnswers = [
        { outcome: "rate-limited", problem: "Slow down.", retryPeriod: 5_000 },
      ];
    });
    await h.service.load([scripted("prod", "Production")]);
    const result = expectOutcome(await h.service.tick(id("prod")), "read-failed");
    expect(result.failure.outcome).toBe("rate-limited");
    expect(h.service.connection(id("prod"))?.readGate.pausedUntil()).toBe(6_000);
  });

  it("throws for an identifier that no Cloud_Connection has", async () => {
    const h = harness();
    await expect(h.service.tick(id("nowhere"))).rejects.toThrow(RangeError);
  });
});

describe("Isolation of Cloud_Connections (Req 2.8)", () => {
  it("keeps retrieving from the others while one hangs, fails, or rejects", async () => {
    const h = harness(
      { HANG_TOKEN: "h", FAIL_TOKEN: "f", BOOM_TOKEN: "b" },
      (connection, adapter) => {
        if (connection === "hang") {
          adapter.authAnswers = ["hang"];
        } else if (connection === "fail") {
          adapter.readAnswers = [{ outcome: "provider-error", problem: "Down." }];
        } else if (connection === "boom") {
          adapter.readAnswers = ["reject"];
        }
      },
    );
    await h.service.load([
      scripted("hang", "Hang"),
      scripted("fail", "Fail"),
      scripted("boom", "Boom"),
      simulated("lab", "Lab"),
    ]);

    let hangSettled = false;
    void h.service.tick(id("hang")).then(() => {
      hangSettled = true;
    });
    expectOutcome(await h.service.tick(id("fail")), "read-failed");
    const boom = expectOutcome(await h.service.tick(id("boom")), "read-failed");
    // A rejection counts as a provider error of its own Cloud_Connection, without its message.
    expect(boom.failure.outcome).toBe("provider-error");
    expect(boom.failure.problem).not.toContain(SECRET);
    expectOutcome(await h.service.tick(id("lab")), "refreshed");
    expect(hangSettled).toBe(false);
  });
});

describe("InventoryService and the No_Reader state (keyless-connections design choices 7, 8)", () => {
  function quickConnect(): CloudConnection {
    return {
      ...scripted("quick", "Quick"),
      // Quick_Connect saves no read credentials; one named here must not be read.
      credentials: { token: { env: "QUICK_TOKEN_UNSET" } },
      connectionKind: "quick-connect",
    };
  }

  function readerHarness() {
    const registry = computeRegistry();
    const { runtime } = fakeAdapterRuntime(1_000);
    const adapters = new Map<string, ScriptedAdapter>();
    const refreshes: ConnectionId[] = [];
    let reader = false;
    const service = new InventoryService({
      registry,
      runtime,
      secrets: new SecretResolver({ env: { PROD_TOKEN: SECRET } }),
      constructors: {
        ...DEFAULT_ADAPTER_CONSTRUCTORS,
        aws: (connection, context) => {
          const adapter = new ScriptedAdapter(context);
          adapters.set(connection.id, adapter);
          return adapter;
        },
      },
      hasReader: () => reader,
      requestRefresh: (connectionId) => refreshes.push(connectionId),
    });
    return {
      service,
      adapters,
      refreshes,
      setReader: (value: boolean) => {
        reader = value;
      },
    };
  }

  it("answers no-reader without a provider request and resumes after readerChanged", async () => {
    const h = readerHarness();
    const loaded = await h.service.load([quickConnect(), scripted("prod", "Production")]);
    if (!loaded.ok) throw new Error("expected the Cloud_Connections to load");
    // No read credentials are resolved, so no secret-reference error marks it.
    expect(h.service.connection(id("quick"))?.availability).toEqual({
      unavailable: false,
      noReader: true,
      connectionErrors: [],
    });
    const adapter = h.adapters.get("quick");
    if (adapter === undefined) throw new Error("no adapter");

    const first = expectOutcome(await h.service.tick(id("quick")), "no-reader");
    expect(first.availability).toEqual({
      unavailable: false,
      noReader: true,
      connectionErrors: [],
    });
    expect([adapter.authCalls, adapter.readCalls]).toEqual([0, 0]);

    h.setReader(true);
    h.service.readerChanged(id("quick"));
    expect(h.refreshes).toEqual(["quick"]);
    const second = expectOutcome(await h.service.tick(id("quick")), "refreshed");
    expect(second.availability).toEqual({ unavailable: false, connectionErrors: [] });
    expect([adapter.authCalls, adapter.readCalls]).toEqual([1, 1]);

    // A change of reader makes the next step authenticate again.
    h.service.readerChanged(id("quick"));
    expectOutcome(await h.service.tick(id("quick")), "refreshed");
    expect([adapter.authCalls, adapter.readCalls]).toEqual([2, 2]);

    h.setReader(false);
    h.service.readerChanged(id("quick"));
    expectOutcome(await h.service.tick(id("quick")), "no-reader");
    expect([adapter.authCalls, adapter.readCalls]).toEqual([2, 2]);
  });

  it("never sets noReader for a Cloud_Connection that is not Quick_Connect", async () => {
    const h = readerHarness();
    await h.service.load([scripted("prod", "Production")]);
    const result = expectOutcome(await h.service.tick(id("prod")), "refreshed");
    expect(Object.hasOwn(result.availability, "noReader")).toBe(false);
    h.service.readerChanged(id("unknown"));
    expect(h.refreshes).toEqual([]);
  });
});
