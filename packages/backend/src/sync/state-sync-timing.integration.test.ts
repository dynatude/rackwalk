// Integration tests of the State_Sync timing (tasks.md, task 14.6; design.md, Testing Strategy,
// "Integration tests"; Req 5.1, 5.2, 5.8, 6.1, 6.2, 8.10, 8.11). The unit tests of each piece are
// in `scheduler.test.ts`, `state-sync.test.ts`, `read-gate.test.ts`, and
// `adapters.requirements.test.ts`; these tests run the pieces together, end to end, on one fake
// clock:
//
//   scripted provider (`aws` adapter type) → adapter factory and read gate → Inventory_Service →
//   refresh scheduler → State_Sync pipeline (SQLite storage in memory) → recording update sink
//
// The Backend_Configuration goes through `validateConfig`, so the Refresh_Interval of every test
// comes from a real configuration. The scripted provider records the fake-clock time at which each
// `retrieveInventory` call reaches it, which is after the read gate, and answers as each test
// scripts it. It also sends Change_Events at the times a test chooses.
//
// Retries and the Refresh_Interval (Req 6.1). The scheduler waits 1, 2, 4, and 8 seconds after
// the failed attempts, counted from when each returned, and starts no attempt at or after the next
// interval tick. With instant answers the attempts of one refresh fall at 0, 1, 3, 7, and 15
// seconds, so all 5 attempts fit only where the Refresh_Interval is longer than 15 seconds, that
// is 16 seconds or more. A shorter Refresh_Interval, down to the 5 seconds that the glossary
// allows, makes fewer attempts per Refresh_Interval, which "at most 5 attempts" permits; the tests
// below show both.
import {
  type AdapterFailure,
  type AdapterResult,
  type AuthResult,
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  type ChangeEventSink,
  type CloudAdapter,
  type CloudSignInDescriptor,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallId,
  type ItemKey,
  type ProviderId,
  type RawInventory,
  type RawVm,
  type ReadResult,
  STATUS_SIGNAL,
  type StateSyncPart,
  type StateSyncUpdate,
  type Unsubscribe,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { type FakeTime, fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import type { AdapterConstructors } from "../adapters/factory.js";
import { DEFAULT_RATE_LIMIT_PAUSE_MS, type ReadGate } from "../adapters/read-gate.js";
import { SecretResolver } from "../config/secrets.js";
import {
  type LoadedConfig,
  startupFaultReport,
  validateConfig,
} from "../config/validate-config.js";
import { entityKey } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { RefreshScheduler } from "./scheduler.js";
import { CHANGE_EVENT_WINDOW_MS, StateSync, type StateSyncEmission } from "./state-sync.js";
import { createWorldState } from "./world-state.js";

/** The fake clock's time when the backend starts: 2026-01-01T00:00:00Z. */
const START = 1_767_225_600_000;
/** The step in which the tests move the fake clock; every scripted time is a multiple of it. */
const STEP_MS = 100;
const SECOND = 1_000;
const CONNECTION = "scripted" as ConnectionId;

type Status = "ok" | "warning" | "fault";

interface VmSpec {
  readonly id: string;
  readonly region: string;
  status: Status;
}

/** How the scripted provider answers one `retrieveInventory` call. */
interface ScriptedAnswer {
  /** The failure to answer with; absent: the current Inventory. */
  readonly failure?: AdapterFailure;
  /** The fake-clock milliseconds that the provider takes to answer. */
  readonly delay?: number;
  /** A promise that the provider waits for before it answers. */
  readonly hold?: Promise<void>;
}

const SIGN_IN: CloudSignInDescriptor = { method: "provider", displayName: "Scripted provider" };

/**
 * A provider registered under the `aws` adapter type. It reports VMs only, offers Change_Events,
 * and records when each read request reaches it.
 */
class ScriptedProvider implements CloudAdapter {
  readonly capabilitySet: CapabilitySet = [COMPUTE_FEATURES.virtualMachines, CHANGE_EVENTS_FEATURE];
  readonly cloudSignIn = SIGN_IN;
  /** The fake-clock time, relative to START, of each `retrieveInventory` call that reached it. */
  readonly reads: number[] = [];
  /** The most read requests that were under way at the same time. */
  maxReadsInFlight = 0;
  /** Answers the n-th `retrieveInventory` call, counting from 0; the Inventory by default. */
  script: (call: number) => ScriptedAnswer = () => ({});
  readonly #time: FakeTime;
  readonly #vms = new Map<string, VmSpec>();
  readonly #sinks = new Set<ChangeEventSink>();
  #readsInFlight = 0;

  constructor(time: FakeTime, vms: readonly VmSpec[]) {
    this.#time = time;
    for (const vm of vms) {
      this.#vms.set(vm.id, { ...vm });
    }
  }

  authenticate(): Promise<AuthResult> {
    return Promise.resolve({ outcome: "ok" });
  }

  async retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    const answer = this.script(this.reads.length);
    this.reads.push(this.#time.now() - START);
    this.#readsInFlight += 1;
    this.maxReadsInFlight = Math.max(this.maxReadsInFlight, this.#readsInFlight);
    try {
      const { delay, hold } = answer;
      if (delay !== undefined) {
        await new Promise<void>((resolve) => this.#time.setTimeout(resolve, delay));
      }
      if (hold !== undefined) {
        await hold;
      }
      return answer.failure ?? { outcome: "ok", value: this.#inventory() };
    } finally {
      this.#readsInFlight -= 1;
    }
  }

  readOne(_key: ItemKey): Promise<AdapterResult<ReadResult>> {
    return Promise.resolve({
      outcome: "provider-error",
      problem: "No read on request is scripted.",
    });
  }

  subscribeChangeEvents(sink: ChangeEventSink): Unsubscribe {
    this.#sinks.add(sink);
    return () => {
      this.#sinks.delete(sink);
    };
  }

  /** Changes the status of a VM at the provider, without a Change_Event. */
  set(id: string, status: Status): void {
    const vm = this.#vms.get(id);
    if (vm === undefined) {
      throw new Error(`The scripted provider has no VM ${id}`);
    }
    vm.status = status;
  }

  /** Changes the status of a VM and sends its Change_Event, ordered at the current time. */
  emit(id: string, status: Status): void {
    this.set(id, status);
    const vm = this.#vms.get(id) as VmSpec;
    for (const sink of [...this.#sinks]) {
      sink({
        change: "values",
        key: entityKey(CONNECTION, id),
        order: { basis: "timestamp", value: this.#time.now() },
        item: { ...rawVm(vm), category: "entity" },
      });
    }
  }

  #inventory(): RawInventory {
    const vms = [...this.#vms.values()];
    return {
      order: { basis: "timestamp", value: this.#time.now() },
      regions: [...new Set(vms.map(({ region }) => region))].map((name) => ({ name })),
      availabilityZones: [],
      entities: vms.map(rawVm),
      components: [],
      links: [],
      fallbackResources: [],
      incompleteReads: [],
    };
  }
}

function rawVm({ id, region, status }: VmSpec): RawVm {
  return {
    providerId: id as ProviderId,
    kind: COMPUTE_KINDS.vm,
    name: id,
    region,
    availabilityZone: `${region}a`,
    healthSignals: [{ name: STATUS_SIGNAL, value: status }],
    fields: {
      powerState: "Running",
      vcpuCount: 2,
      memoryBytes: 4_294_967_296,
      ipAddresses: [],
      lastPowerChange: 0,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The backend, wired by hand
// ---------------------------------------------------------------------------------------------

interface Emitted extends StateSyncEmission {
  /** The fake-clock time of the update, relative to START. */
  readonly at: number;
}

interface Backend {
  readonly config: LoadedConfig;
  readonly time: FakeTime;
  readonly provider: ScriptedProvider;
  readonly readGate: ReadGate;
  readonly sync: StateSync;
  readonly emissions: Emitted[];
  /** Moves the fake clock to START + `offset`, handling every settled promise at each step. */
  runTo(offset: number): Promise<void>;
  /** The fake-clock time, relative to START. */
  now(): number;
  stop(): Promise<void>;
}

const running: Backend[] = [];

afterEach(async () => {
  for (const backend of running.splice(0)) {
    await backend.stop();
  }
});

function loadedConfig(refreshIntervalSeconds: number): LoadedConfig {
  const result = validateConfig(
    withAccessAndAudit({
      refreshIntervalSeconds,
      cloudConnections: [{ id: CONNECTION, name: "Scripted cloud", adapterType: "aws" }],
    }),
    [computeExtension],
    { plainHttpForTests: true },
  );
  if (!result.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(result.faults)}`);
  }
  return result.config;
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Starts the backend's refresh path on the fake clock: the Backend_Configuration with the given
 * Refresh_Interval, the scripted provider behind the adapter factory's read gate, the
 * Inventory_Service, the State_Sync with in-memory SQLite storage, and the refresh scheduler,
 * which makes the first refresh at once.
 */
async function startBackend(
  refreshIntervalSeconds: number,
  vms: readonly VmSpec[],
  script?: (call: number) => ScriptedAnswer,
): Promise<Backend> {
  const config = loadedConfig(refreshIntervalSeconds);
  const { runtime, time } = fakeAdapterRuntime(START);
  const provider = new ScriptedProvider(time, vms);
  if (script !== undefined) {
    provider.script = script;
  }
  const constructors: AdapterConstructors = { aws: () => provider };
  const inventory = new InventoryService({
    registry: config.registry,
    runtime,
    secrets: new SecretResolver({ env: {} }),
    constructors,
  });
  const loaded = await inventory.load(config.cloudConnections);
  if (!loaded.ok) {
    throw new Error(`expected the Cloud_Connection to load:\n${startupFaultReport(loaded.faults)}`);
  }
  const connection = inventory.connection(CONNECTION);
  if (connection === undefined) {
    throw new Error("expected the Cloud_Connection to be registered");
  }

  const storage = SqliteStorage.open(":memory:");
  const stored = storage.loadLayouts().dataHalls.filter((hall) => hall.connectionId === CONNECTION);
  const emissions: Emitted[] = [];
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink: (emission) => emissions.push({ ...emission, at: time.now() - START }),
  });
  sync.addConnection(
    createWorldState({
      connectionId: CONNECTION,
      connectionName: connection.connection.name,
      settings: {
        registry: config.registry,
        layoutOptions: resolveLayoutOptions({
          registry: config.registry,
          config: config.parsed,
          layoutDefinition: null,
        }),
        layoutDefinitions: [],
        configuredRules: config.parsed.healthRules,
      },
      capabilitySet: connection.capabilitySet,
      refreshInterval: config.refreshInterval,
      storedLayout: { dataHalls: stored },
    }),
    connection.adapter,
  );
  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: [{ connectionId: CONNECTION, refreshInterval: config.refreshInterval }],
  });

  const backend: Backend = {
    config,
    time,
    provider,
    readGate: connection.readGate,
    sync,
    emissions,
    async runTo(offset) {
      await flush();
      while (time.now() < START + offset) {
        time.advance(Math.min(STEP_MS, START + offset - time.now()));
        await flush();
      }
    },
    now: () => time.now() - START,
    async stop() {
      await scheduler.stop();
      sync.close();
      storage.close();
    },
  };
  running.push(backend);
  scheduler.start();
  await flush();
  return backend;
}

// ---------------------------------------------------------------------------------------------
// Reading the updates
// ---------------------------------------------------------------------------------------------

type HallPart = Extract<StateSyncPart, { kind: "hall" }>;

function hallParts(update: StateSyncUpdate): HallPart[] {
  return update.parts.filter((part): part is HallPart => part.kind === "hall");
}

/** The keys of the entities that the update adds or replaces. */
function changedEntities(update: StateSyncUpdate): string[] {
  return hallParts(update)
    .flatMap(({ changes }) => changes)
    .flatMap((change) => (change.change === "entity" ? [change.entity.key] : []))
    .sort();
}

/**
 * The keys of the entities whose Health_State the update changes. Every full refresh replaces the
 * entity records, whose Health_Signals carry the receipt time, so this tells apart the items that
 * changed at the provider.
 */
function changedItemHealth(update: StateSyncUpdate): string[] {
  return hallParts(update)
    .flatMap(({ changes }) => changes)
    .flatMap((change) => (change.change === "item-health" ? [change.key] : []))
    .sort();
}

function changedDataHalls(update: StateSyncUpdate): DataHallId[] {
  return hallParts(update).map(({ dataHall }) => dataHall);
}

const vmKey = (id: string) => entityKey(CONNECTION, id);

function healthOf(backend: Backend, id: string): string | undefined {
  return backend.sync.state(CONNECTION)?.health.items.get(vmKey(id))?.state;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Req 5.1: THE State_Sync SHALL refresh the Inventory, Power_States, Health_Signals, Hosting_Associations, the fields of every Extension entity, Component, and Link, and every other Association_Kind relationship from each Cloud_Adapter once per Refresh_Interval", () => {
  it("reads the provider once per configured Refresh_Interval and applies each read as one full refresh", async () => {
    const backend = await startBackend(10, [{ id: "v1", region: "eu-west-1", status: "ok" }]);
    expect(backend.config.refreshInterval).toBe(10 * SECOND);

    await backend.runTo(60 * SECOND);
    const expected = [0, 10, 20, 30, 40, 50, 60].map((s) => s * SECOND);
    expect(backend.provider.reads).toEqual(expected);
    const refreshes = backend.emissions.filter(({ step }) => step === "full-refresh");
    expect(refreshes.map(({ at }) => at)).toEqual(expected);
    expect(backend.sync.state(CONNECTION)?.connectionStatus).toEqual({
      lastSuccessfulRefresh: START + 60 * SECOND,
      refreshInterval: 10 * SECOND,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
  });

  it("shows a change at the provider from the next full refresh on", async () => {
    const backend = await startBackend(10, [{ id: "v1", region: "eu-west-1", status: "ok" }]);
    await backend.runTo(15 * SECOND);
    backend.provider.set("v1", "fault");

    await backend.runTo(20 * SECOND - STEP_MS);
    expect(healthOf(backend, "v1")).toBe("Healthy");
    await backend.runTo(20 * SECOND);
    expect(healthOf(backend, "v1")).toBe("Critical");
    const last = backend.emissions.at(-1);
    expect(last?.at).toBe(20 * SECOND);
    expect(changedItemHealth(last?.update as StateSyncUpdate)).toEqual([vmKey("v1")]);
  });
});

describe("Req 5.2: WHERE a Cloud_Adapter's Capability_Set includes Change_Events, THE State_Sync SHALL apply each received Change_Event to the displayed state within 5 seconds of receipt; Req 8.11: THE State_Sync SHALL send in one State_Sync update the changes from all Change_Events that the State_Sync receives for one Cloud_Connection within one second, counted from the first Change_Event of the State_Sync update", () => {
  it("applies every Change_Event within 5 seconds and groups those of one second from the first into one update", async () => {
    // The longest Refresh_Interval, so no full refresh after the first one falls in the test.
    const backend = await startBackend(300, [
      { id: "v1", region: "eu-west-1", status: "ok" },
      { id: "v2", region: "eu-central-1", status: "ok" },
      { id: "v3", region: "eu-west-1", status: "ok" },
    ]);
    expect(backend.provider.capabilitySet).toContain(CHANGE_EVENTS_FEATURE);
    expect(backend.emissions.map(({ step }) => step)).toEqual(["full-refresh"]);

    // The provider's Change_Events, each with the time it is sent and received.
    const sent: { readonly id: string; readonly status: Status; readonly at: number }[] = [];
    const script: readonly [number, string, Status][] = [
      [2_000, "v1", "warning"],
      [2_400, "v2", "fault"],
      [2_900, "v3", "warning"],
      [3_500, "v1", "ok"],
      [7_000, "v3", "ok"],
    ];
    for (const [at, id, status] of script) {
      await backend.runTo(at);
      backend.provider.emit(id, status);
      sent.push({ id, status, at });
    }
    await backend.runTo(10 * SECOND);

    // One update per one-second window, opened by its first Change_Event.
    const updates = backend.emissions.filter(({ step }) => step === "change-events");
    expect(updates.map(({ at }) => at)).toEqual([
      2_000 + CHANGE_EVENT_WINDOW_MS,
      3_500 + CHANGE_EVENT_WINDOW_MS,
      7_000 + CHANGE_EVENT_WINDOW_MS,
    ]);
    expect(updates.map(({ update }) => changedEntities(update))).toEqual([
      [vmKey("v1"), vmKey("v2"), vmKey("v3")],
      [vmKey("v1")],
      [vmKey("v3")],
    ]);
    // The first window's update covers both Data_Halls that its Change_Events concern.
    expect(new Set(changedDataHalls(updates[0]?.update as StateSyncUpdate)).size).toBe(2);
    expect(backend.emissions).toHaveLength(1 + updates.length);

    // Each Change_Event is in the displayed state, and in an update, within 5 seconds of receipt.
    for (const event of sent) {
      const update = updates.find(
        ({ at, update }) => at >= event.at && changedEntities(update).includes(vmKey(event.id)),
      );
      expect(update?.at).toBeDefined();
      expect((update?.at ?? Number.POSITIVE_INFINITY) - event.at).toBeLessThanOrEqual(5 * SECOND);
    }
    expect(updates[0]?.state.health.items.get(vmKey("v2"))?.state).toBe("Critical");
    expect(updates[0]?.state.health.items.get(vmKey("v1"))?.state).toBe("Degraded");
    expect(healthOf(backend, "v1")).toBe("Healthy");
    expect(healthOf(backend, "v2")).toBe("Critical");
    expect(healthOf(backend, "v3")).toBe("Healthy");
  });
});

describe("Req 8.10: THE State_Sync SHALL send the changes from one full refresh of one Cloud_Connection in one State_Sync update", () => {
  it("sends one update for a full refresh that changes several Data_Halls", async () => {
    const backend = await startBackend(30, [
      { id: "w1", region: "eu-west-1", status: "ok" },
      { id: "w2", region: "eu-west-1", status: "ok" },
      { id: "c1", region: "eu-central-1", status: "ok" },
      { id: "c2", region: "eu-central-1", status: "ok" },
      { id: "n1", region: "eu-north-1", status: "ok" },
      { id: "n2", region: "eu-north-1", status: "ok" },
    ]);
    // The first refresh adds the three Data_Halls in one update.
    expect(backend.emissions).toHaveLength(1);
    const first = backend.emissions[0]?.update as StateSyncUpdate;
    expect(first.parts.filter(({ kind }) => kind === "data-hall-list")).toHaveLength(1);
    const halls = changedDataHalls(first);
    expect(new Set(halls).size).toBe(3);
    expect(halls).toHaveLength(3);

    // Between refreshes, one VM of each Data_Hall changes at the provider.
    await backend.runTo(10 * SECOND);
    backend.provider.set("w1", "warning");
    backend.provider.set("c2", "fault");
    backend.provider.set("n1", "warning");

    await backend.runTo(30 * SECOND);
    const later = backend.emissions.slice(1);
    expect(later.map(({ step, at }) => ({ step, at }))).toEqual([
      { step: "full-refresh", at: 30 * SECOND },
    ]);
    const update = later[0]?.update as StateSyncUpdate;
    expect(update.connectionId).toBe(CONNECTION);
    // One part per Data_Hall, each holding that Data_Hall's changes.
    expect(changedDataHalls(update).sort()).toEqual([...halls].sort());
    expect(changedItemHealth(update)).toEqual([vmKey("c2"), vmKey("n1"), vmKey("w1")]);
    expect(update.parts.filter(({ kind }) => kind === "data-hall-list")).toHaveLength(1);
    expect(update.parts.filter(({ kind }) => kind === "critical-equipment")).toHaveLength(1);
  });
});

describe("Req 5.8: IF a full refresh of a Cloud_Connection is still running when the Refresh_Interval makes the next full refresh of that Cloud_Connection due, THEN THE State_Sync SHALL skip the full refresh that is due, so that at most one full refresh of each Cloud_Connection runs at a time", () => {
  it("skips the refresh that falls due while the provider has not answered, and refreshes again at the next interval tick", async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const backend = await startBackend(
      30,
      [{ id: "v1", region: "eu-west-1", status: "ok" }],
      (call) => (call === 1 ? { hold } : {}),
    );

    // The read of 30 seconds hangs past the interval tick of 60 seconds.
    await backend.runTo(75 * SECOND);
    expect(backend.provider.reads).toEqual([0, 30 * SECOND]);
    expect(backend.sync.state(CONNECTION)?.connectionStatus.lastSuccessfulRefresh).toBe(START);

    release();
    await backend.runTo(75 * SECOND);
    expect(backend.sync.state(CONNECTION)?.connectionStatus.lastSuccessfulRefresh).toBe(
      START + 75 * SECOND,
    );

    await backend.runTo(120 * SECOND);
    expect(backend.provider.reads).toEqual([0, 30, 90, 120].map((s) => s * SECOND));
    expect(backend.provider.maxReadsInFlight).toBe(1);
    expect(
      backend.emissions.filter(({ step }) => step === "full-refresh").map(({ at }) => at),
    ).toEqual([0, 75, 90, 120].map((s) => s * SECOND));
  });
});

describe("Req 6.1: IF a Cloud_Adapter read request fails, THEN THE State_Sync SHALL retry the request with exponential backoff starting at 1 second, for at most 5 attempts per Refresh_Interval", () => {
  const providerError: AdapterFailure = {
    outcome: "provider-error",
    problem: "The provider answered 503.",
  };

  it("retries after 1, 2, 4, and 8 seconds, makes no sixth attempt, and refreshes at the next interval tick", async () => {
    // The first refresh succeeds, so the Data_Hall exists whose updates carry the status; the 5
    // attempts of the second refresh fail.
    const backend = await startBackend(
      30,
      [{ id: "v1", region: "eu-west-1", status: "ok" }],
      (call) => (call >= 1 && call <= 5 ? { failure: providerError } : {}),
    );
    await backend.runTo(60 * SECOND - STEP_MS);
    expect(backend.provider.reads).toEqual([0, 30, 31, 33, 37, 45].map((s) => s * SECOND));
    // The Cloud_Connection_Status reports the failing reads once the fifth attempt has failed.
    const statuses = backend.emissions.filter(({ step }) => step === "status");
    expect(
      statuses.map(({ at, state }) => [at, state.connectionStatus.readRequestsFailing]),
    ).toEqual([[45 * SECOND, true]]);

    await backend.runTo(60 * SECOND);
    expect(backend.provider.reads).toEqual([0, 30, 31, 33, 37, 45, 60].map((s) => s * SECOND));
    expect(backend.emissions.at(-1)?.step).toBe("full-refresh");
    expect(backend.sync.state(CONNECTION)?.connectionStatus).toEqual({
      lastSuccessfulRefresh: START + 60 * SECOND,
      refreshInterval: 30 * SECOND,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
  });

  it("counts each wait from when the failed read returned", async () => {
    const backend = await startBackend(
      30,
      [{ id: "v1", region: "eu-west-1", status: "ok" }],
      () => ({ failure: providerError, delay: 500 }),
    );
    await backend.runTo(30 * SECOND - STEP_MS);
    // Each answer takes 0.5 seconds; the waits of 1, 2, 4, and 8 seconds follow the answers.
    expect(backend.provider.reads).toEqual([0, 1_500, 4_000, 8_500, 17_000]);
  });

  it("makes fewer attempts where the configured Refresh_Interval ends before the fifth", async () => {
    // 5 seconds, the shortest Refresh_Interval: the retry due at 7 seconds would fall after the
    // next interval tick, so each refresh makes 3 attempts.
    const backend = await startBackend(
      5,
      [{ id: "v1", region: "eu-west-1", status: "ok" }],
      () => ({ failure: providerError }),
    );
    await backend.runTo(10 * SECOND);
    expect(backend.provider.reads).toEqual([0, 1_000, 3_000, 5_000, 6_000, 8_000, 10_000]);
  });
});

describe("Req 6.2: IF a cloud provider returns a rate-limit response, THEN THE Cloud_Adapter SHALL pause the read requests to that provider for the retry period the provider indicates, or for 10 seconds when the provider indicates no retry period", () => {
  it("holds the retries of the refresh until each pause ends, for the indicated period and for 10 seconds without one", async () => {
    const backend = await startBackend(
      30,
      [{ id: "v1", region: "eu-west-1", status: "ok" }],
      (call) =>
        call === 0
          ? {
              failure: {
                outcome: "rate-limited",
                problem: "Too many requests.",
                retryPeriod: 12 * SECOND,
              },
            }
          : call === 1
            ? { failure: { outcome: "rate-limited", problem: "Too many requests." } }
            : {},
    );
    expect(backend.readGate.pausedUntil()).toBe(START + 12 * SECOND);

    // The retry starts 1 second after the answer and waits at the gate until the pause ends.
    await backend.runTo(1 * SECOND);
    expect(backend.readGate.heldReads()).toBe(1);
    await backend.runTo(12 * SECOND - STEP_MS);
    expect(backend.provider.reads).toEqual([0]);

    // The second answer indicates no retry period: the reads pause for 10 seconds.
    await backend.runTo(12 * SECOND);
    expect(backend.provider.reads).toEqual([0, 12 * SECOND]);
    expect(backend.readGate.pausedUntil()).toBe(START + 12 * SECOND + DEFAULT_RATE_LIMIT_PAUSE_MS);

    await backend.runTo(22 * SECOND - STEP_MS);
    expect(backend.provider.reads).toEqual([0, 12 * SECOND]);
    await backend.runTo(22 * SECOND);
    expect(backend.provider.reads).toEqual([0, 12 * SECOND, 22 * SECOND]);
    expect(backend.readGate.pausedUntil()).toBeUndefined();
    expect(backend.emissions.at(-1)?.step).toBe("full-refresh");
    expect(backend.emissions.at(-1)?.at).toBe(22 * SECOND);
    expect(backend.sync.state(CONNECTION)?.connectionStatus.readRequestsFailing).toBe(false);

    // The next refresh comes at the interval tick, unpaused.
    await backend.runTo(30 * SECOND);
    expect(backend.provider.reads).toEqual([0, 12, 22, 30].map((s) => s * SECOND));
  });
});
