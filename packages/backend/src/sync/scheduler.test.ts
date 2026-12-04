// Unit tests of the refresh scheduler (tasks.md, task 14.2; design.md, "State_Sync" and Error
// Handling; Req 1.15, 4.9, 5.1, 5.8, 6.1, 6.3, 8.7), with fake time, a scripted Inventory_Service,
// and the real State_Sync pipeline. Task 14.6 adds the timing integration tests.
import {
  type AdapterResult,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type ReadResult,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { dataHallId, entityKey } from "../core/keys.js";
import type { ConnectionAvailability, TickResult } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { diff } from "./diff.js";
import {
  ACTIVITY_SEND_INTERVAL_MS,
  activitySink,
  MAX_ACTIVITY_ITEMS_PER_UPDATE,
  RefreshScheduler,
  retryDelay,
} from "./scheduler.js";
import { StateSync, type StateSyncAdapter, type StateSyncEmission } from "./state-sync.js";
import { createWorldState, type WorldState } from "./world-state.js";

const C1 = "conn-1" as ConnectionId;
const C2 = "conn-2" as ConnectionId;
const C3 = "conn-3" as ConnectionId;
const T0 = 1_000_000;
const INTERVAL = 30_000;
const FEATURES = FIXTURE_REGISTRY.features.map(({ id }) => id);

// ---------------------------------------------------------------------------------------------
// Tick results
// ---------------------------------------------------------------------------------------------

const AVAILABLE: ConnectionAvailability = { unavailable: false, connectionErrors: [] };

function unavailableAvailability(connectionId: ConnectionId): ConnectionAvailability {
  const problem = "The provider rejected the authentication of the Cloud_Connection: denied";
  return {
    unavailable: true,
    unavailableError: problem,
    connectionErrors: [
      { kind: "connection-error", connectionId, cause: "authentication", problem },
    ],
  };
}

function entities(connectionId: ConnectionId, at: number): Entity[] {
  const signals = [{ name: STATUS_SIGNAL, value: "ok", reportedAt: at }];
  const base = { region: "region-1", availabilityZone: "zone-a", healthSignals: signals };
  return [
    {
      ...base,
      key: entityKey(connectionId, "h1"),
      providerId: "h1",
      kind: COMPUTE_KINDS.host,
      name: "h1",
      fields: {},
    },
    {
      ...base,
      key: entityKey(connectionId, "v1"),
      providerId: "v1",
      kind: COMPUTE_KINDS.vm,
      name: "v1",
      fields: {
        powerState: "Running",
        vcpuCount: 2,
        memoryBytes: 1024,
        ipAddresses: [],
        lastPowerChange: 0,
      },
      pairAssociations: {
        [COMPUTE_KINDS.hostingAssociation]: [entityKey(connectionId, "h1")],
      },
    },
  ];
}

/** A refresh as the Inventory_Service returns it, its Health_Signals received at `at`. */
function refreshed(connectionId: ConnectionId, at: number): TickResult {
  return {
    outcome: "refreshed",
    connectionId,
    refresh: {
      inventory: {
        connectionId,
        regions: [{ name: "region-1" }],
        availabilityZones: [{ name: "zone-a", region: "region-1" }],
        entities: entities(connectionId, at),
        components: [],
        links: [],
      },
      order: { basis: "sequence", value: at },
    },
    superseded: [],
    availability: AVAILABLE,
  };
}

function readFailed(connectionId: ConnectionId, rateLimited = false): TickResult {
  return {
    outcome: "read-failed",
    connectionId,
    failure: rateLimited
      ? { outcome: "rate-limited", problem: "Too many requests." }
      : { outcome: "provider-error", problem: "The provider answered 503." },
    availability: AVAILABLE,
  };
}

function unavailable(connectionId: ConnectionId): TickResult {
  return {
    outcome: "unavailable",
    connectionId,
    availability: unavailableAvailability(connectionId),
  };
}

// ---------------------------------------------------------------------------------------------
// The scripted Inventory_Service and the harness
// ---------------------------------------------------------------------------------------------

type Script = (call: number, at: number) => TickResult | Promise<TickResult>;

class ScriptedInventory {
  readonly calls: { readonly connectionId: ConnectionId; readonly at: number }[] = [];
  readonly scripts = new Map<ConnectionId, Script>();

  readonly time: FakeTime;

  constructor(time: FakeTime) {
    this.time = time;
  }

  tick(connectionId: ConnectionId): Promise<TickResult> {
    const call = this.calls.filter((c) => c.connectionId === connectionId).length;
    const at = this.time.now();
    this.calls.push({ connectionId, at });
    const script = this.scripts.get(connectionId) ?? ((_, when) => refreshed(connectionId, when));
    return Promise.resolve(script(call, at));
  }

  /** The times of the ticks of a Cloud_Connection, relative to T0. */
  times(connectionId: ConnectionId): number[] {
    return this.calls.filter((c) => c.connectionId === connectionId).map(({ at }) => at - T0);
  }
}

/** A Cloud_Adapter for the pipeline that reads nothing on request and offers no Change_Events. */
const NO_READS: StateSyncAdapter = {
  readOne: (): Promise<AdapterResult<ReadResult>> =>
    Promise.resolve({ outcome: "provider-error", problem: "No read is scripted." }),
};

function worldOf(connectionId: ConnectionId, refreshInterval: number): WorldState {
  return createWorldState({
    connectionId,
    settings: {
      registry: FIXTURE_REGISTRY,
      layoutOptions: resolveLayoutOptions({
        registry: FIXTURE_REGISTRY,
        config: {},
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: [],
    },
    capabilitySet: FEATURES,
    refreshInterval,
  });
}

interface Emitted extends StateSyncEmission {
  readonly at: number;
}

function harness(connections: readonly ConnectionId[] = [C1], refreshInterval = INTERVAL) {
  const time = new FakeTime(T0);
  const emissions: Emitted[] = [];
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: (emission) => emissions.push({ ...emission, at: time.now() }),
  });
  for (const connectionId of connections) {
    sync.addConnection(worldOf(connectionId, refreshInterval), NO_READS);
  }
  const inventory = new ScriptedInventory(time);
  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: connections.map((connectionId) => ({ connectionId, refreshInterval })),
  });
  /** Lets every settled tick be handled. */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  /** Moves time forward in steps of one second, handling the ticks after each step. */
  const run = async (ms: number) => {
    const end = time.now() + ms;
    await flush();
    while (time.now() < end) {
      time.advance(Math.min(1_000, end - time.now()));
      await flush();
    }
  };
  const status = (connectionId: ConnectionId = C1) => sync.state(connectionId)?.connectionStatus;
  return { time, sync, emissions, inventory, scheduler, flush, run, status };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("RefreshScheduler timing", () => {
  it("ticks every Cloud_Connection at once at start, then once per Refresh_Interval (Req 5.1)", async () => {
    const h = harness([C1, C2]);
    h.scheduler.start();
    expect(h.inventory.times(C1)).toEqual([0]);
    expect(h.inventory.times(C2)).toEqual([0]);

    await h.run(3 * INTERVAL);
    expect(h.inventory.times(C1)).toEqual([0, INTERVAL, 2 * INTERVAL, 3 * INTERVAL]);
    expect(h.inventory.times(C2)).toEqual([0, INTERVAL, 2 * INTERVAL, 3 * INTERVAL]);
    expect(h.status()?.lastSuccessfulRefresh).toBe(T0 + 3 * INTERVAL);
    await h.scheduler.stop();
  });

  it("skips a refresh that falls due while the previous one still runs (Req 5.8)", async () => {
    const h = harness();
    const slow = deferred<TickResult>();
    h.inventory.scripts.set(C1, (call, at) => (call === 0 ? slow.promise : refreshed(C1, at)));
    h.scheduler.start();

    await h.run(INTERVAL + 5_000);
    expect(h.inventory.times(C1)).toEqual([0]);

    slow.resolve(refreshed(C1, h.time.now()));
    await h.flush();
    expect(h.status()?.lastSuccessfulRefresh).toBe(T0 + INTERVAL + 5_000);

    await h.run(INTERVAL - 5_000);
    expect(h.inventory.times(C1)).toEqual([0, 2 * INTERVAL]);
    await h.scheduler.stop();
  });
});

describe("RefreshScheduler retries", () => {
  it("waits 1, 2, 4, and 8 seconds between attempts", () => {
    expect([1, 2, 3, 4].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 8_000]);
  });

  it("retries a failed read with backoff from 1 second, at most 5 attempts per Refresh_Interval (Req 6.1, 8.7)", async () => {
    const h = harness();
    // Provider errors and rate-limit responses alike count as failed attempts.
    h.inventory.scripts.set(C1, (call, at) =>
      call < 5 ? readFailed(C1, call % 2 === 1) : refreshed(C1, at),
    );
    h.scheduler.start();

    await h.run(14_000);
    expect(h.inventory.times(C1)).toEqual([0, 1_000, 3_000, 7_000]);
    expect(h.status()?.readRequestsFailing).toBe(false);

    await h.run(1_000);
    expect(h.inventory.times(C1)).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
    expect(h.status()?.readRequestsFailing).toBe(true);

    await h.run(INTERVAL - 15_000 - 1_000);
    expect(h.inventory.times(C1)).toHaveLength(5);

    await h.run(1_000);
    expect(h.inventory.times(C1)).toEqual([0, 1_000, 3_000, 7_000, 15_000, INTERVAL]);
    expect(h.status()).toEqual({
      lastSuccessfulRefresh: T0 + INTERVAL,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    await h.scheduler.stop();
  });

  it("makes no attempt at or after the next interval tick, which starts a new refresh", async () => {
    const interval = 5_000;
    const h = harness([C1], interval);
    h.inventory.scripts.set(C1, () => readFailed(C1));
    h.scheduler.start();

    await h.run(3_000);
    expect(h.inventory.times(C1)).toEqual([0, 1_000, 3_000]);
    expect(h.status()?.readRequestsFailing).toBe(true);

    await h.run(7_000);
    expect(h.inventory.times(C1)).toEqual([0, 1_000, 3_000, 5_000, 6_000, 8_000, 10_000]);
    expect(h.status()?.refreshInterval).toBe(interval);
    await h.scheduler.stop();
  });

  it("tries an Unavailable Cloud_Connection once per Refresh_Interval, without backoff (Req 1.15)", async () => {
    const h = harness();
    // A first refresh gives the Cloud_Connection Data_Halls, whose updates carry its status.
    h.inventory.scripts.set(C1, (call, at) =>
      call === 0 || call > 3 ? refreshed(C1, at) : unavailable(C1),
    );
    h.scheduler.start();

    await h.run(3 * INTERVAL);
    expect(h.inventory.times(C1)).toEqual([0, INTERVAL, 2 * INTERVAL, 3 * INTERVAL]);
    const marked = unavailableAvailability(C1);
    expect(h.status()).toEqual({
      lastSuccessfulRefresh: T0,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: true,
      unavailableError: marked.unavailableError,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    expect(h.sync.state(C1)?.problems.connectionErrors).toEqual(marked.connectionErrors);
    // The status goes out once; the repeated, unchanged result sends nothing more.
    expect(h.emissions.filter(({ step }) => step === "status").map(({ at }) => at)).toEqual([
      T0 + INTERVAL,
    ]);

    await h.run(INTERVAL);
    expect(h.status()).toEqual({
      lastSuccessfulRefresh: T0 + 4 * INTERVAL,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    expect(h.sync.state(C1)?.problems.connectionErrors).toEqual([]);
    await h.scheduler.stop();
  });

  it("keeps every other Cloud_Connection on its schedule while one hangs and one fails (Req 6.3)", async () => {
    const h = harness([C1, C2, C3]);
    h.inventory.scripts.set(C1, () => new Promise<TickResult>(() => {}));
    h.inventory.scripts.set(C2, () => readFailed(C2));
    h.scheduler.start();

    await h.run(2 * INTERVAL);
    expect(h.inventory.times(C1)).toEqual([0]);
    expect(h.inventory.times(C2)).toEqual([
      0,
      1_000,
      3_000,
      7_000,
      15_000,
      INTERVAL,
      INTERVAL + 1_000,
      INTERVAL + 3_000,
      INTERVAL + 7_000,
      INTERVAL + 15_000,
      2 * INTERVAL,
    ]);
    expect(h.inventory.times(C3)).toEqual([0, INTERVAL, 2 * INTERVAL]);
    expect(h.status(C3)?.lastSuccessfulRefresh).toBe(T0 + 2 * INTERVAL);
    expect(h.status(C3)?.readRequestsFailing).toBe(false);
    expect(h.status(C2)?.readRequestsFailing).toBe(true);
    expect(h.status(C1)?.lastSuccessfulRefresh).toBeNull();
  });
});

describe("RefreshScheduler status and health", () => {
  it("sends a refresh and its Cloud_Connection_Status in one update (Req 8.7, 8.10)", async () => {
    const h = harness();
    h.scheduler.start();
    await h.flush();

    expect(h.emissions.map(({ step }) => step)).toEqual(["full-refresh"]);
    expect(h.emissions[0]?.state.connectionStatus).toEqual({
      lastSuccessfulRefresh: T0,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    await h.scheduler.stop();
  });

  it("recomputes on every interval tick, so items turn Unknown past the Staleness_Threshold without new data (Req 4.9)", async () => {
    const h = harness();
    h.inventory.scripts.set(C1, (call, at) => (call === 0 ? refreshed(C1, at) : unavailable(C1)));
    const vm = entityKey(C1, "v1");
    const vmHealth = () => h.sync.state(C1)?.health.items.get(vm)?.state;
    h.scheduler.start();
    await h.flush();
    expect(vmHealth()).toBe("Healthy");

    await h.run(3 * INTERVAL);
    expect(vmHealth()).toBe("Healthy");

    await h.run(INTERVAL);
    expect(vmHealth()).toBe("Unknown");
    const last = h.emissions.at(-1);
    expect(last?.step).toBe("recompute");
    expect(last?.at).toBe(T0 + 4 * INTERVAL);
    await h.scheduler.stop();
  });
});

describe("RefreshScheduler start and stop", () => {
  it("stop cancels every timer, waits for the attempt in flight, and starts no new one", async () => {
    const h = harness();
    const slow = deferred<TickResult>();
    h.inventory.scripts.set(C1, () => slow.promise);
    h.scheduler.start();
    await h.flush();

    let stopped = false;
    const stopping = h.scheduler.stop().then(() => {
      stopped = true;
    });
    await h.flush();
    expect(stopped).toBe(false);
    expect(h.time.pendingTimers()).toBe(0);

    slow.resolve(readFailed(C1));
    await stopping;
    expect(h.time.pendingTimers()).toBe(0);
    await h.run(2 * INTERVAL);
    expect(h.inventory.times(C1)).toEqual([0]);
    expect(() => h.scheduler.start()).toThrow();
  });
});

describe("RefreshScheduler runtime add, remove, and replace (administration design choice 17)", () => {
  it("adds a Cloud_Connection whose first interval tick falls one Refresh_Interval later, leaving the others on their schedule (Req 1.3)", async () => {
    const h = harness([C1]);
    h.scheduler.start();
    await h.run(5_000);

    h.sync.addConnection(worldOf(C2, INTERVAL), NO_READS);
    h.scheduler.addConnection({ connectionId: C2, refreshInterval: INTERVAL });
    expect(h.inventory.times(C2)).toEqual([]);

    await h.run(2 * INTERVAL);
    expect(h.inventory.times(C1)).toEqual([0, INTERVAL, 2 * INTERVAL]);
    expect(h.inventory.times(C2)).toEqual([5_000 + INTERVAL, 5_000 + 2 * INTERVAL]);
    expect(h.status(C2)?.lastSuccessfulRefresh).toBe(T0 + 5_000 + 2 * INTERVAL);
    expect(() =>
      h.scheduler.addConnection({ connectionId: C2, refreshInterval: INTERVAL }),
    ).toThrow();
    await h.scheduler.stop();
  });

  it("removes a Cloud_Connection, dropping the result of its attempt in flight (Req 1.6)", async () => {
    const h = harness([C1, C2]);
    const slow = deferred<TickResult>();
    h.inventory.scripts.set(C1, () => slow.promise);
    h.scheduler.start();
    await h.flush();

    h.scheduler.removeConnection(C1);
    h.scheduler.removeConnection(C3); // Not scheduled: nothing happens.
    slow.resolve(refreshed(C1, h.time.now()));
    await h.flush();
    expect(h.status(C1)?.lastSuccessfulRefresh).toBeNull();

    await h.run(2 * INTERVAL);
    expect(h.inventory.times(C1)).toEqual([0]);
    expect(h.inventory.times(C2)).toEqual([0, INTERVAL, 2 * INTERVAL]);
    expect(h.status(C1)?.lastSuccessfulRefresh).toBeNull();
    await h.scheduler.stop();
    expect(h.time.pendingTimers()).toBe(0);
  });

  it("replaces a Cloud_Connection's Refresh_Interval, dropping the attempt in flight and never ticking beside it", async () => {
    const h = harness([C1, C2]);
    const slow = deferred<TickResult>();
    h.inventory.scripts.set(C1, (call, at) => (call === 0 ? slow.promise : refreshed(C1, at)));
    h.scheduler.start();
    await h.run(5_000);

    h.scheduler.replaceConnection({ connectionId: C1, refreshInterval: 10_000 });
    await h.run(10_000);
    // The new entry's first interval tick at 15 s is skipped: the old attempt still runs.
    expect(h.inventory.times(C1)).toEqual([0]);

    slow.resolve(refreshed(C1, h.time.now()));
    await h.flush();
    expect(h.status(C1)?.lastSuccessfulRefresh).toBeNull();

    await h.run(20_000);
    expect(h.inventory.times(C1)).toEqual([0, 25_000, 35_000]);
    expect(h.status(C1)?.refreshInterval).toBe(10_000);
    expect(h.inventory.times(C2)).toEqual([0, INTERVAL]);
    expect(() => h.scheduler.replaceConnection({ connectionId: C3, refreshInterval: 1 })).toThrow();
    expect(() => h.scheduler.replaceConnection({ connectionId: C1, refreshInterval: 0 })).toThrow(
      RangeError,
    );
    await h.scheduler.stop();
  });

  it("before start, changes only the list that start ticks", async () => {
    const h = harness([C1, C2]);
    h.sync.addConnection(worldOf(C3, INTERVAL), NO_READS);
    h.scheduler.removeConnection(C2);
    h.scheduler.addConnection({ connectionId: C3, refreshInterval: INTERVAL });
    h.scheduler.replaceConnection({ connectionId: C1, refreshInterval: 10_000 });
    expect(h.inventory.calls).toEqual([]);
    expect(h.time.pendingTimers()).toBe(0);

    h.scheduler.start();
    await h.run(10_000);
    expect(h.inventory.times(C1)).toEqual([0, 10_000]);
    expect(h.inventory.times(C2)).toEqual([]);
    expect(h.inventory.times(C3)).toEqual([0]);
    await h.scheduler.stop();
  });
});

describe("RefreshScheduler activity updates (hall-polish Req 26.11; decisions item 50, option A)", () => {
  const HALL = dataHallId(C1, "region-1");

  /** A refresh of `refreshed` with `count` more VMs in the same Data_Hall. */
  function withVms(at: number, count: number): TickResult {
    const result = refreshed(C1, at);
    if (result.outcome !== "refreshed") {
      throw new Error("unreachable");
    }
    const [, vm] = entities(C1, at);
    const extra = Array.from({ length: count }, (_, i): Entity => {
      const id = `vm-${String(i).padStart(4, "0")}`;
      return { ...(vm as Entity), key: entityKey(C1, id), providerId: id, name: id };
    });
    result.refresh.inventory.entities.push(...extra);
    return result;
  }

  const activityEmissions = (h: ReturnType<typeof harness>) =>
    h.emissions.filter(({ step }) => step === "activity");

  it("sends pending items once per second, at most 1,000 of a Data_Hall per update, as entity changes", async () => {
    const h = harness();
    h.inventory.scripts.set(C1, (_, at) => withVms(at, 1_500));
    h.scheduler.start();
    await h.flush();

    const keys = Array.from({ length: 1_500 }, (_, i) =>
      entityKey(C1, `vm-${String(i).padStart(4, "0")}`),
    );
    h.sync.offerActivity(C1, new Map(keys.map((key) => [key, { cpuUtilization: 50 }])));
    expect(h.sync.activityPending(C1)).toBe(1_500);
    const before = h.sync.state(C1) as WorldState;

    await h.run(ACTIVITY_SEND_INTERVAL_MS - 1);
    expect(activityEmissions(h)).toEqual([]);

    await h.run(1);
    const [first] = activityEmissions(h);
    expect(first?.at).toBe(T0 + ACTIVITY_SEND_INTERVAL_MS);
    // The update is what the diff of the two states gives: entity changes of one Data_Hall.
    expect(first?.update).toEqual(diff(before, first?.state as WorldState));
    const part = first?.update.parts[0];
    expect(first?.update.parts).toHaveLength(1);
    expect(part?.kind === "hall" && part.dataHall).toBe(HALL);
    const changes = part?.kind === "hall" ? part.changes : [];
    expect(changes).toHaveLength(MAX_ACTIVITY_ITEMS_PER_UPDATE);
    expect(
      changes.every((c) => c.change === "entity" && c.entity.fields.cpuUtilization === 50),
    ).toBe(true);
    expect(h.sync.activityPending(C1)).toBe(500);

    await h.run(ACTIVITY_SEND_INTERVAL_MS);
    const second = activityEmissions(h)[1];
    expect(second?.at).toBe(T0 + 2 * ACTIVITY_SEND_INTERVAL_MS);
    const rest = second?.update.parts[0];
    expect(rest?.kind === "hall" && rest.changes).toHaveLength(500);
    expect(h.sync.activityPending(C1)).toBe(0);
    expect(
      h.sync.state(C1)?.inventory.entities.filter(({ fields }) => fields.cpuUtilization === 50),
    ).toHaveLength(1_500);

    await h.run(3 * ACTIVITY_SEND_INTERVAL_MS);
    expect(activityEmissions(h)).toHaveLength(2);
    await h.scheduler.stop();
    expect(h.time.pendingTimers()).toBe(0);
  });

  it("sends the latest unsent value, and nothing for a value equal to the one sent", async () => {
    const h = harness();
    h.scheduler.start();
    await h.flush();
    const vm = entityKey(C1, "v1");

    h.sync.offerActivity(C1, new Map([[vm, { cpuUtilization: 10, memoryUtilization: 40 }]]));
    h.sync.offerActivity(C1, new Map([[vm, { cpuUtilization: 20 }]]));
    expect(h.sync.activityPending(C1)).toBe(1);
    await h.run(ACTIVITY_SEND_INTERVAL_MS);
    const sent = activityEmissions(h).map(({ update }) => update.parts);
    expect(sent).toHaveLength(1);
    const change = sent[0]?.[0]?.kind === "hall" ? sent[0][0].changes[0] : undefined;
    expect(change?.change === "entity" && change.entity.fields).toMatchObject({
      cpuUtilization: 20,
      memoryUtilization: 40,
    });

    h.sync.offerActivity(C1, new Map([[vm, { cpuUtilization: 30 }]]));
    h.sync.offerActivity(C1, new Map([[vm, { cpuUtilization: 20 }]]));
    expect(h.sync.activityPending(C1)).toBe(0);
    await h.run(2 * ACTIVITY_SEND_INTERVAL_MS);
    expect(activityEmissions(h)).toHaveLength(1);
    await h.scheduler.stop();
  });
});

describe("activitySink (hall-polish Req 26.11, 26.14)", () => {
  it("offers a read's values to the ActivityQueue and sets lastActivityRead only", async () => {
    const h = harness();
    h.scheduler.start();
    await h.flush();
    const before = h.status();
    const sink = activitySink(h.sync);

    sink.read(C1, new Map([[entityKey(C1, "v1"), { cpuUtilization: 30 }]]), T0 + 5);
    expect(h.sync.activityPending(C1)).toBe(1);
    expect(h.status()).toEqual({ ...before, lastActivityRead: T0 + 5 });

    // A Cloud_Connection that the State_Sync does not hold is left out.
    expect(() => sink.read(C3, new Map(), T0 + 6)).not.toThrow();
    await h.scheduler.stop();
  });
});

describe("RefreshScheduler and the No_Reader state (keyless-connections design choices 7, 8)", () => {
  function noReader(connectionId: ConnectionId): TickResult {
    return {
      outcome: "no-reader",
      connectionId,
      availability: { unavailable: false, noReader: true, connectionErrors: [] },
    };
  }

  it("sets noReader without a retry or a failing-reads count, and drops it once a read succeeds", async () => {
    const h = harness();
    let reader = false;
    h.inventory.scripts.set(C1, (_, at) => (reader ? refreshed(C1, at) : noReader(C1)));
    h.scheduler.start();
    await h.run(10_000);
    expect(h.inventory.times(C1)).toEqual([0]);
    expect(h.status()).toMatchObject({
      noReader: true,
      unavailable: false,
      readRequestsFailing: false,
    });

    reader = true;
    h.scheduler.refreshNow(C1);
    await h.flush();
    expect(h.inventory.times(C1)).toEqual([0, 10_000]);
    expect(h.status()?.lastSuccessfulRefresh).toBe(T0 + 10_000);
    expect(h.status()).toBeDefined();
    expect(Object.hasOwn(h.status() ?? {}, "noReader")).toBe(false);
    // The interval ticks keep their fixed rate.
    await h.run(INTERVAL - 10_000);
    expect(h.inventory.times(C1)).toEqual([0, 10_000, INTERVAL]);
    await h.scheduler.stop();
  });

  it("refreshNow waits for the attempt that runs and replaces a pending retry", async () => {
    const h = harness();
    const slow = deferred<TickResult>();
    h.inventory.scripts.set(C1, (call, at) => {
      if (call === 0) return slow.promise;
      if (call === 1) return readFailed(C1);
      return refreshed(C1, at);
    });
    h.scheduler.start();
    h.scheduler.refreshNow(C1);
    expect(h.inventory.times(C1)).toEqual([0]);
    slow.resolve(refreshed(C1, h.time.now()));
    await h.flush();
    await h.flush();
    // The asked refresh starts once the first attempt has returned; it fails and waits 1 s.
    expect(h.inventory.times(C1)).toEqual([0, 0]);
    h.scheduler.refreshNow(C1);
    await h.flush();
    expect(h.inventory.times(C1)).toEqual([0, 0, 0]);
    await h.run(5_000);
    // The cancelled retry makes no attempt.
    expect(h.inventory.times(C1)).toEqual([0, 0, 0]);
    await h.scheduler.stop();
  });

  it("refreshNow does nothing before start or for an unscheduled Cloud_Connection", async () => {
    const h = harness();
    h.scheduler.refreshNow(C1);
    h.scheduler.refreshNow(C3);
    expect(h.inventory.calls).toEqual([]);
    h.scheduler.start();
    h.scheduler.refreshNow(C3);
    expect(h.inventory.times(C1)).toEqual([0]);
    await h.scheduler.stop();
  });
});
