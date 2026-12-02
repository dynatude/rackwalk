// Integration tests of the measured activity (hall-polish tasks.md, task 29.10; Req 26.5, 26.11,
// 26.13, 26.14). The unit tests of each piece are in `activity-queue.test.ts`,
// `inventory-service.activity.test.ts`, and `scheduler.test.ts`; Property 36 is in
// `activity.property.test.ts`. These tests run the pieces together on one fake clock, wired as
// `backend.ts` wires them and as `src/sync/state-sync-timing.integration.test.ts` does:
//
//   Simulated_Adapter (behind a probe) → adapter factory and read gate → Inventory_Service, with
//   its activity reads started on `activitySink` → refresh scheduler, whose 1-second timer sends
//   the `ActivityQueue`s → State_Sync pipeline (SQLite storage in memory) → recording update sink
//
// The Backend_Configuration goes through `validateConfig`, so the Refresh_Interval and the
// Activity_Interval of every test come from a real configuration.
//
// The probe is a proxy over the real Simulated_Adapter that records the fake-clock time of each
// activity read and full read that reaches the adapter, and can answer either with an injected
// failure in place of the adapter. It is needed for Req 26.13 because the Simulated_Adapter's
// Read_Failure_Percentage applies to every read request (`#read` of `simulated-adapter.ts`), so it
// would fail the full refreshes too and change the failing-reads state through them.
import {
  ACTIVITY_FEATURE_IDS,
  ACTIVITY_FEATURES,
  ACTIVITY_VALUE_FIELDS,
  type ActivityRead,
  type ActivityValues,
  type AdapterFailure,
  type AdapterResult,
  type CloudAdapter,
  type CloudConnectionStatus,
  type ConnectionId,
  type ItemKey,
  type RawInventory,
  type StateSyncPart,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterConstructors } from "../src/adapters/factory.js";
import { simulatedAdapterConstructor } from "../src/adapters/factory.js";
import { collectRecords } from "../src/administration/records.js";
import { SecretResolver } from "../src/config/secrets.js";
import {
  type LoadedConfig,
  startupFaultReport,
  validateConfig,
} from "../src/config/validate-config.js";
import { componentKey, entityKey } from "../src/core/keys.js";
import { computeExtension } from "../src/extensions/compute.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import { resolveLayoutOptions } from "../src/layout/options.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import {
  ACTIVITY_SEND_INTERVAL_MS,
  activitySink,
  MAX_ACTIVITY_ITEMS_PER_UPDATE,
  RefreshScheduler,
} from "../src/sync/scheduler.js";
import { StateSync, type StateSyncEmission } from "../src/sync/state-sync.js";
import { createWorldState } from "../src/sync/world-state.js";
import { withAccessAndAudit } from "./support/access-config.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";

/** The fake clock's time when the backend starts: 2026-01-01T00:00:00Z. */
const START = 1_767_225_600_000;
/** The step in which the tests move the fake clock. */
const STEP_MS = 100;
const SECOND = 1_000;
const CONNECTION = "sim-activity" as ConnectionId;

interface SimCounts {
  readonly availabilityZonesPerRegion: number;
  readonly hostsPerAvailabilityZone: number;
  readonly vmsPerAvailabilityZone: number;
}

// ---------------------------------------------------------------------------------------------
// The probe over the Simulated_Adapter
// ---------------------------------------------------------------------------------------------

interface Probe {
  /** The real Simulated_Adapter, once the factory has created it. */
  adapter: CloudAdapter | undefined;
  /** The fake-clock time, relative to START, of each activity read that reached the probe. */
  readonly activityReads: number[];
  /** The fake-clock time, relative to START, of each full read that reached the probe. */
  readonly fullReads: number[];
  /** The successful activity reads, each with its time relative to START. */
  readonly activityResults: { readonly at: number; readonly read: ActivityRead }[];
  /** Answers each activity read with this failure while set, without asking the adapter. */
  failActivity: AdapterFailure | undefined;
  /** Answers each full read with this failure while set, without asking the adapter. */
  failFull: AdapterFailure | undefined;
}

type AnyFunction = (...args: never[]) => unknown;

/** The constructors with the Simulated_Adapter behind the probe (file header). */
function probedConstructors(time: FakeTime, probe: Probe): AdapterConstructors {
  return {
    simulated: (connection, context) => {
      const real = simulatedAdapterConstructor(connection, context);
      probe.adapter = real;
      const innerActivity = real.readActivity;
      const readActivity =
        innerActivity === undefined
          ? undefined
          : async (): Promise<AdapterResult<ActivityRead>> => {
              const at = time.now() - START;
              probe.activityReads.push(at);
              if (probe.failActivity !== undefined) {
                return probe.failActivity;
              }
              const result = await innerActivity();
              if (result.outcome === "ok") {
                probe.activityResults.push({ at, read: result.value });
              }
              return result;
            };
      const retrieveInventory = async (): Promise<AdapterResult<RawInventory>> => {
        probe.fullReads.push(time.now() - START);
        return probe.failFull ?? (await real.retrieveInventory());
      };
      const bound = new Map<PropertyKey, AnyFunction>();
      return new Proxy(real, {
        get(target, property) {
          if (property === "readActivity") return readActivity;
          if (property === "retrieveInventory") return retrieveInventory;
          const value: unknown = Reflect.get(target, property, target);
          if (typeof value !== "function") return value;
          let binding = bound.get(property);
          if (binding === undefined) {
            binding = (value as AnyFunction).bind(target) as AnyFunction;
            bound.set(property, binding);
          }
          return binding;
        },
      });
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
  readonly time: FakeTime;
  readonly probe: Probe;
  readonly inventory: InventoryService;
  readonly sync: StateSync;
  readonly emissions: Emitted[];
  /** Moves the fake clock to START + `offset`, handling every settled promise at each step. */
  runTo(offset: number): Promise<void>;
  status(): CloudConnectionStatus;
  stop(): Promise<void>;
}

const running: Backend[] = [];

afterEach(async () => {
  for (const backend of running.splice(0)) {
    await backend.stop();
  }
});

function loadedConfig(
  refreshIntervalSeconds: number,
  activityIntervalSeconds: number,
  counts: SimCounts,
): LoadedConfig {
  const result = validateConfig(
    withAccessAndAudit({
      refreshIntervalSeconds,
      cloudConnections: [
        {
          id: CONNECTION,
          name: "Simulated activity",
          adapterType: "simulated",
          simulated: { seed: 2_610, regionCount: 1, ...counts, activityIntervalSeconds },
        },
      ],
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
 * Starts the refresh path and the activity reads on the fake clock, as `backend.ts` does: the
 * scheduler makes the first full refresh at once, and the activity reads start after it.
 */
async function startBackend(
  refreshIntervalSeconds: number,
  activityIntervalSeconds: number,
  counts: SimCounts,
): Promise<Backend> {
  const config = loadedConfig(refreshIntervalSeconds, activityIntervalSeconds, counts);
  const { runtime, time } = fakeAdapterRuntime(START);
  const probe: Probe = {
    adapter: undefined,
    activityReads: [],
    fullReads: [],
    activityResults: [],
    failActivity: undefined,
    failFull: undefined,
  };
  const inventory = new InventoryService({
    registry: config.registry,
    runtime,
    secrets: new SecretResolver({ env: {} }),
    constructors: probedConstructors(time, probe),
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
      activityIntervalSeconds,
      storedLayout: { dataHalls: [] },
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
    time,
    probe,
    inventory,
    sync,
    emissions,
    async runTo(offset) {
      await flush();
      while (time.now() < START + offset) {
        time.advance(Math.min(STEP_MS, START + offset - time.now()));
        await flush();
      }
    },
    status() {
      const state = sync.state(CONNECTION);
      if (state === undefined) throw new Error("expected the State_Sync to hold the connection");
      return state.connectionStatus;
    },
    async stop() {
      await scheduler.stop();
      await inventory.stopActivity();
      sync.close();
      storage.close();
    },
  };
  running.push(backend);
  scheduler.start();
  inventory.startActivity(activitySink(sync));
  await flush();
  return backend;
}

// ---------------------------------------------------------------------------------------------
// Reading the state and the updates
// ---------------------------------------------------------------------------------------------

type HallPart = Extract<StateSyncPart, { kind: "hall" }>;

/** The number of entities and Components that the update changes. */
function changedItems(update: StateSyncUpdate): number {
  return update.parts
    .filter((part): part is HallPart => part.kind === "hall")
    .flatMap(({ changes }) => changes)
    .filter(({ change }) => change === "entity" || change === "component").length;
}

/** The Activity_Values that the fields of each entity and Component hold in the State_Sync. */
function heldActivity(backend: Backend): Map<ItemKey, ActivityValues> {
  const held = new Map<ItemKey, ActivityValues>();
  const inventory = backend.sync.state(CONNECTION)?.inventory;
  for (const record of [...(inventory?.entities ?? []), ...(inventory?.components ?? [])]) {
    const values: ActivityValues = {};
    for (const field of ACTIVITY_VALUE_FIELDS) {
      const value = record.fields[field];
      if (typeof value === "number") values[field] = value;
    }
    if (Object.keys(values).length > 0) held.set(record.key, values);
  }
  return held;
}

/** The values of a read, by the key under which the Inventory_Service keys them (Req 2.7). */
function readValues(read: ActivityRead): Map<ItemKey, ActivityValues> {
  return new Map(
    read.items.map((item) => [
      item.category === "entity"
        ? entityKey(CONNECTION, item.providerId)
        : componentKey(CONNECTION, item.providerId),
      item.values,
    ]),
  );
}

function sameValues(a: ActivityValues | undefined, b: ActivityValues | undefined): boolean {
  return ACTIVITY_VALUE_FIELDS.every((field) => a?.[field] === b?.[field]);
}

const activityUpdates = (backend: Backend, from = 0, to = Number.POSITIVE_INFINITY) =>
  backend.emissions.filter(({ step, at }) => step === "activity" && at > from && at <= to);

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Req 26.5, 26.11, 26.14: activity reads once per Activity_Interval, sent in updates of at most 1,000 items at least 1 second apart, with lastActivityRead in the Cloud_Connection_Status", () => {
  it("reads every Activity_Interval, sends all changes of a read within ceil(M / 1,000) seconds, and sets lastActivityRead", async () => {
    // One Data_Hall of 2,504 items with Activity_Values: 2,500 VMs and 4 Hosts. The longest
    // Refresh_Interval keeps the full refreshes after the first out of the test.
    const backend = await startBackend(300, 10, {
      availabilityZonesPerRegion: 2,
      hostsPerAvailabilityZone: 2,
      vmsPerAvailabilityZone: 1_250,
    });
    expect(backend.probe.adapter?.capabilitySet).toContain(ACTIVITY_FEATURES.vmActivity);
    expect(backend.status()).toMatchObject({ lastActivityRead: null, activityIntervalSeconds: 10 });

    await backend.runTo(10 * SECOND - STEP_MS);
    expect(backend.probe.activityReads).toEqual([]);
    const before = heldActivity(backend);

    // The first read, one Activity_Interval after the start.
    await backend.runTo(10 * SECOND);
    expect(backend.probe.activityReads).toEqual([10 * SECOND]);
    expect(backend.status().lastActivityRead).toBe(START + 10 * SECOND);
    const first = backend.probe.activityResults[0];
    expect(first?.at).toBe(10 * SECOND);
    const read = readValues(first?.read as ActivityRead);
    const itemsWithActivity = read.size;
    expect(itemsWithActivity).toBe(2_504);
    const changed = [...read].filter(([key, values]) => !sameValues(values, before.get(key)));
    // Enough changed items that the changes need several updates.
    expect(changed.length).toBeGreaterThan(2 * MAX_ACTIVITY_ITEMS_PER_UPDATE);

    // Every change of the read is sent within ceil(M / 1,000) seconds, in batches of 1,000 at most.
    const bound = Math.ceil(itemsWithActivity / MAX_ACTIVITY_ITEMS_PER_UPDATE) * SECOND;
    await backend.runTo(10 * SECOND + bound);
    const sent = activityUpdates(backend, 10 * SECOND, 10 * SECOND + bound);
    expect(sent.length).toBe(Math.ceil(changed.length / MAX_ACTIVITY_ITEMS_PER_UPDATE));
    expect(sent.map(({ update }) => changedItems(update)).reduce((a, b) => a + b, 0)).toBe(
      changed.length,
    );
    const held = heldActivity(backend);
    for (const [key, values] of read) {
      expect(sameValues(held.get(key), values), key).toBe(true);
    }

    // Three more reads, one per Activity_Interval, each setting lastActivityRead.
    await backend.runTo(40 * SECOND);
    expect(backend.probe.activityReads).toEqual([10, 20, 30, 40].map((s) => s * SECOND));
    expect(backend.status().lastActivityRead).toBe(START + 40 * SECOND);
    await backend.runTo(45 * SECOND);

    // Over the whole run: each update at most 1,000 items, the updates at least 1 second apart.
    const all = activityUpdates(backend);
    expect(all.length).toBeGreaterThan(sent.length);
    for (const { update } of all) {
      expect(changedItems(update)).toBeGreaterThan(0);
      expect(changedItems(update)).toBeLessThanOrEqual(MAX_ACTIVITY_ITEMS_PER_UPDATE);
    }
    for (let i = 1; i < all.length; i += 1) {
      const gap = (all[i]?.at as number) - (all[i - 1]?.at as number);
      expect(gap).toBeGreaterThanOrEqual(ACTIVITY_SEND_INTERVAL_MS);
    }
    // After the last read, the State_Sync holds the values of the latest read of each item.
    const last = readValues(backend.probe.activityResults.at(-1)?.read as ActivityRead);
    const finalHeld = heldActivity(backend);
    for (const [key, values] of last) {
      expect(sameValues(finalHeld.get(key), values), key).toBe(true);
    }
    // The full refreshes kept their own schedule: only the first one ran.
    expect(backend.probe.fullReads).toEqual([0]);
  });
});

describe("Req 26.13: IF a read of Activity_Values fails, THEN THE Inventory_Service SHALL keep the last Activity_Values, record the failure for Administrators with the Cloud_Connection, and leave the Unavailable mark and the failing-reads state of the Cloud_Connection_Status unchanged", () => {
  const providerError: AdapterFailure = {
    outcome: "provider-error",
    problem: "The provider answered 503.",
  };
  const authenticationError: AdapterFailure = {
    outcome: "authentication-error",
    problem: "The token was refused.",
  };
  const small: SimCounts = {
    availabilityZonesPerRegion: 1,
    hostsPerAvailabilityZone: 2,
    vmsPerAvailabilityZone: 6,
  };

  function records(backend: Backend) {
    return collectRecords({
      connections: [{ id: CONNECTION, name: "Simulated activity" }],
      inventory: backend.inventory,
      stateSync: backend.sync,
      storedLayoutProblems: [],
    }).byConnection[0]?.records;
  }

  it("keeps the values and the status, records the failure, and clears the record at the next successful read", async () => {
    const backend = await startBackend(300, 10, small);
    await backend.runTo(15 * SECOND);
    expect(backend.status().lastActivityRead).toBe(START + 10 * SECOND);
    const values = heldActivity(backend);
    expect(values.size).toBeGreaterThan(0);
    const status = backend.status();
    expect(status).toMatchObject({ readRequestsFailing: false, unavailable: false });
    const emitted = backend.emissions.length;

    // The reads at 20 and 30 seconds fail: a provider error, then an authentication error.
    backend.probe.failActivity = providerError;
    await backend.runTo(25 * SECOND);
    backend.probe.failActivity = authenticationError;
    await backend.runTo(35 * SECOND);
    expect(backend.probe.activityReads).toEqual([10, 20, 30].map((s) => s * SECOND));

    // The values and the whole Cloud_Connection_Status are as before, and nothing was sent.
    expect(heldActivity(backend)).toEqual(values);
    expect(backend.status()).toEqual(status);
    expect(backend.emissions).toHaveLength(emitted);
    expect(backend.inventory.connection(CONNECTION)?.availability).toMatchObject({
      unavailable: false,
      connectionErrors: [],
    });

    // One record for Administrators, for the most recent failure, with the count in a row.
    const failed = records(backend)?.filter(({ source }) => source === "activity");
    expect(failed).toEqual([
      {
        source: "activity",
        problem: expect.objectContaining({
          kind: "activity-read-failed",
          connectionId: CONNECTION,
          outcome: "authentication-error",
          failures: 2,
          at: START + 30 * SECOND,
        }),
      },
    ]);
    expect(JSON.stringify(failed)).toContain("The token was refused.");

    // The next read succeeds: lastActivityRead moves on and the record is cleared.
    backend.probe.failActivity = undefined;
    await backend.runTo(40 * SECOND);
    expect(backend.status()).toEqual({ ...status, lastActivityRead: START + 40 * SECOND });
    expect(records(backend)?.filter(({ source }) => source === "activity")).toEqual([]);
  });

  it("leaves the failing-reads state that the full refreshes set as it is", async () => {
    // Full refreshes every 30 seconds; those from 30 seconds on fail, so the scheduler sets the
    // failing-reads state once the fifth attempt, at 45 seconds, has failed.
    const backend = await startBackend(30, 10, small);
    await backend.runTo(29 * SECOND);
    backend.probe.failFull = providerError;
    await backend.runTo(46 * SECOND);
    expect(backend.probe.fullReads).toEqual([0, 30, 31, 33, 37, 45].map((s) => s * SECOND));
    const status = backend.status();
    expect(status).toMatchObject({
      readRequestsFailing: true,
      unavailable: false,
      lastActivityRead: START + 40 * SECOND,
    });

    // The activity read at 50 seconds fails too and changes nothing of the status.
    backend.probe.failActivity = providerError;
    await backend.runTo(55 * SECOND);
    expect(backend.probe.activityReads).toContain(50 * SECOND);
    expect(backend.status()).toEqual(status);
    expect(records(backend)?.filter(({ source }) => source === "activity")).toHaveLength(1);
  });
});

describe("Req 26.5: WHILE the Activity_Interval of a Cloud_Connection is above 0, THE Cloud_Adapter SHALL read the Activity_Values; an Activity_Interval of 0 reads nothing", () => {
  it("makes no activity read and sends no activity update with an Activity_Interval of 0", async () => {
    const backend = await startBackend(30, 0, {
      availabilityZonesPerRegion: 1,
      hostsPerAvailabilityZone: 2,
      vmsPerAvailabilityZone: 6,
    });
    const adapter = backend.probe.adapter;
    expect(adapter?.readActivity).toBeUndefined();
    for (const id of ACTIVITY_FEATURE_IDS) {
      expect(adapter?.capabilitySet).not.toContain(id);
    }

    await backend.runTo(120 * SECOND);
    expect(backend.probe.fullReads).toEqual([0, 30, 60, 90, 120].map((s) => s * SECOND));
    expect(backend.probe.activityReads).toEqual([]);
    expect(activityUpdates(backend)).toEqual([]);
    expect(backend.status()).toMatchObject({ lastActivityRead: null, activityIntervalSeconds: 0 });
  });
});
