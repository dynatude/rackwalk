// Integration test of per-connection isolation (tasks.md, task 14.7; Req 2.8, 6.3). Two simulated
// Cloud_Connections run through the real pipeline: `validateConfig` loads a real
// Backend_Configuration, the Inventory_Service creates their Simulated_Adapters through the adapter
// factory, the refresh scheduler drives the Inventory_Service's `tick`, the State_Sync applies the
// results and the Change_Events, stores the Layouts in an in-memory SQLite database, and hands each
// update to the update hub, which projects it for two recording Rackwalk_Clients. Time is the fake
// clock of `fakeAdapterRuntime`; the driver moves it in steps of one second, ticks the
// Simulated_Adapters' ticker after each step, and lets the settled attempts be handled.
//
// Cloud_Connection Y refreshes normally and has a nonzero Fault_Rate, so it sends Change_Event
// updates between its full refreshes. Cloud_Connection X is the one that fails:
// (a) its Authentication_Failure_Period starts at load, so it is Unavailable from startup, and it
//     recovers when the period ends (d);
// (b) its period starts later, after X has Data_Halls, so the Unavailable status reaches the
//     clients in the `hall` parts of X's Data_Halls, and it recovers when the period ends (d);
// (c) its `authenticate` never settles.
// In every scenario, Y's ticks, Y's updates, and the messages that a client with Y's Data_Halls
// open receives for Y are compared with a baseline run in which X does not exist: they are the
// same, at the same fake-clock times, so no delay or change of Y is attributable to X. The baseline
// itself is checked against the schedule: one full refresh of Y per Refresh_Interval, applied at
// the interval tick (Req 5.1, 6.3), and every Change_Event in the displayed state within one
// second of receipt (Req 5.2, 8.11).
//
// A Cloud_Connection without Data_Halls. While X is Unavailable from startup, the State_Sync holds
// its Cloud_Connection_Status, and no client receives anything of X: the status travels in the
// `hall` parts of a Cloud_Connection's Data_Halls (design.md, "Wire contract"), and X has none.
// Scenario (a) checks this as the current behavior. No criterion asks for more: the
// Unavailable_Banner is shown on the Data_Halls of the Cloud_Connection (hall-view Req 7.2), the
// Data_Hall list carries no Cloud_Connection_Status (Req 8.1), and a client receives the status
// changes of the Data_Halls that it has open only (Req 8.12, 8.13).
//
// A hanging attempt. In (c), X's first `tick` never settles, so the scheduler skips each later
// refresh of X (Req 5.8) and X is never marked Unavailable; `RefreshScheduler.stop()` waits for the
// attempts in flight and would never resolve, so the harness does not wait for it there.
import type {
  ChangeEventSink,
  CloudAdapter,
  CloudConnectionStatus,
  ConnectionId,
  DataHallId,
  ItemKey,
  StateSyncUpdate,
  Unsubscribe,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { type FakeTime, fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { type AdapterConstructors, simulatedAdapterConstructor } from "../adapters/factory.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { InventoryService, type TickResult } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { storedLayoutOf } from "../storage/storage.js";
import { currentDataHallsOf, type HubClient, UpdateHub } from "./hub.js";
import { RefreshScheduler } from "./scheduler.js";
import { StateSync, type StateSyncEmission, type StepKind } from "./state-sync.js";
import { createWorldState, type WorldSettings } from "./world-state.js";

/** The fake clock's time when the Backend_Configuration is loaded: 2026-11-25T09:00:00Z. */
const START = Date.UTC(2026, 10, 25, 9, 0, 0);
const REFRESH_INTERVAL_SECONDS = 30;
const INTERVAL = REFRESH_INTERVAL_SECONDS * 1_000;
/** Each scenario runs for five Refresh_Intervals after startup. */
const RUN_FOR = 5 * INTERVAL;
/** The interval ticks of a run, relative to START. */
const INTERVAL_TICKS = [0, 1, 2, 3, 4, 5].map((k) => k * INTERVAL);

const X = "cloud-x" as ConnectionId;
const Y = "cloud-y" as ConnectionId;

/** Two Regions, so each Cloud_Connection has two Data_Halls and an update can span both. */
const COUNTS = {
  regionCount: 2,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 2,
  vmsPerAvailabilityZone: 4,
};

function simulatedConnection(
  id: ConnectionId,
  name: string,
  seed: number,
  settings: Readonly<Record<string, unknown>>,
): unknown {
  return { id, name, adapterType: "simulated", simulated: { seed, ...COUNTS, ...settings } };
}

/** Y: a fault every five seconds on average, each lasting 20 seconds. */
const Y_CONNECTION = simulatedConnection(Y, "Cloud Y", 11, {
  faultRate: 12,
  faultDurationSeconds: 20,
});

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface XScenario {
  /** The Simulated_Adapter settings of X beside the counts, such as its period. */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Whether X's `authenticate` returns a promise that never settles. */
  readonly hangAuthentication?: boolean;
}

interface TickRecord {
  readonly connectionId: ConnectionId;
  /** When the scheduler called `tick`, relative to START. */
  readonly at: number;
  /** When the `tick` settled, relative to START; undefined while it has not. */
  settledAt: number | undefined;
  outcome: TickResult["outcome"] | undefined;
}

interface Emitted {
  readonly connectionId: ConnectionId;
  readonly step: StepKind;
  /** Relative to START. */
  readonly at: number;
  readonly update: StateSyncUpdate;
}

/** One Change_Event that a Cloud_Adapter delivered to the State_Sync. */
interface Receipt {
  readonly connectionId: ConnectionId;
  /** When the State_Sync received it, relative to START. */
  readonly at: number;
  readonly key: ItemKey;
  /** The provider sequence number of the Change_Event. */
  readonly order: number;
  /**
   * The first time, relative to START, at which the displayed state held a value of the item at
   * least as new as the Change_Event; undefined until then.
   */
  appliedBy: number | undefined;
}

interface Message {
  /** Relative to START. */
  readonly at: number;
  readonly update: StateSyncUpdate;
}

/** A Rackwalk_Client as the hub sees it, which records every message with its time. */
class RecordingClient implements HubClient {
  readonly messages: Message[] = [];
  readonly bufferedAmount = 0;
  readonly #time: FakeTime;

  constructor(time: FakeTime) {
    this.#time = time;
  }

  send(message: string): void {
    this.messages.push({
      at: this.#time.now() - START,
      update: JSON.parse(message) as StateSyncUpdate,
    });
  }

  close(): void {
    throw new Error("The hub closed a client that keeps up with every update");
  }

  /** The messages of one Cloud_Connection. */
  of(connectionId: ConnectionId): Message[] {
    return this.messages.filter(({ update }) => update.connectionId === connectionId);
  }
}

/**
 * The adapter with each delivered Change_Event's receipt time recorded and, where asked, an
 * `authenticate` that never settles. Every other member is the adapter's own.
 */
function observed(
  adapter: CloudAdapter,
  connectionId: ConnectionId,
  time: FakeTime,
  receipts: Receipt[],
  hang: { attempts: number } | undefined,
): CloudAdapter {
  return new Proxy(adapter, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property === "authenticate" && hang !== undefined) {
        return () => {
          hang.attempts += 1;
          return new Promise<never>(() => {});
        };
      }
      if (property === "subscribeChangeEvents" && typeof value === "function") {
        return (sink: ChangeEventSink): Unsubscribe =>
          value.call(target, ((event) => {
            receipts.push({
              connectionId,
              at: time.now() - START,
              key: event.key,
              order: event.order.value,
              appliedBy: undefined,
            });
            sink(event);
          }) satisfies ChangeEventSink) as Unsubscribe;
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** One run of the backend pieces over the Cloud_Connections of a scenario. */
async function start(x: XScenario | undefined) {
  const input = {
    refreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    // X comes first, so at every interval tick the scheduler starts X's attempt before Y's.
    cloudConnections: [
      ...(x === undefined ? [] : [simulatedConnection(X, "Cloud X", 23, x.settings ?? {})]),
      Y_CONNECTION,
    ],
  };
  const validated = validateConfig(withAccessAndAudit(input), [computeExtension], {
    plainHttpForTests: true,
  });
  if (!validated.ok) {
    throw new Error(`expected the configuration to load:\n${startupFaultReport(validated.faults)}`);
  }
  const config = validated.config;
  expect(config.refreshInterval).toBe(INTERVAL);

  const { runtime, time, ticker } = fakeAdapterRuntime(START);
  const receipts: Receipt[] = [];
  const hang = x?.hangAuthentication === true ? { attempts: 0 } : undefined;
  const constructors: AdapterConstructors = {
    simulated: (connection, context) =>
      observed(
        simulatedAdapterConstructor(connection, context),
        connection.id,
        time,
        receipts,
        connection.id === X ? hang : undefined,
      ),
  };
  const service = new InventoryService({
    registry: config.registry,
    runtime,
    secrets: new SecretResolver({ env: {} }),
    constructors,
  });
  const loaded = await service.load(config.cloudConnections);
  if (!loaded.ok) {
    throw new Error(
      `expected the Cloud_Connections to load:\n${startupFaultReport(loaded.faults)}`,
    );
  }

  const storage = SqliteStorage.open(":memory:");
  const stored = storage.loadLayouts();
  const emissions: Emitted[] = [];
  const problems: unknown[] = [];
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink: (emission: StateSyncEmission) => {
      emissions.push({
        connectionId: emission.update.connectionId,
        step: emission.step,
        at: time.now() - START,
        update: emission.update,
      });
      hub.sink(emission);
    },
    onProblem: (problem) => problems.push(problem),
  });
  const hub = new UpdateHub({
    isDataHall: currentDataHallsOf(sync),
    onProblem: (problem) => problems.push(problem),
  });
  const settings: WorldSettings = {
    registry: config.registry,
    layoutOptions: resolveLayoutOptions({
      registry: config.registry,
      config: config.parsed,
      layoutDefinition: null,
    }),
    layoutDefinitions: [],
    configuredRules: config.parsed.healthRules,
  };
  for (const { connection, capabilitySet, adapter } of loaded.connections) {
    sync.addConnection(
      createWorldState({
        connectionId: connection.id,
        connectionName: connection.name,
        settings,
        capabilitySet,
        refreshInterval: config.refreshInterval,
        storedLayout: storedLayoutOf(stored, connection.id),
      }),
      adapter,
    );
  }

  const ticks: TickRecord[] = [];
  const scheduler = new RefreshScheduler({
    inventory: {
      tick: async (connectionId) => {
        const record: TickRecord = {
          connectionId,
          at: time.now() - START,
          settledAt: undefined,
          outcome: undefined,
        };
        ticks.push(record);
        const result = await service.tick(connectionId);
        record.settledAt = time.now() - START;
        record.outcome = result.outcome;
        return result;
      },
    },
    sync,
    clock: time,
    timers: time,
    connections: loaded.connections.map(({ connection }) => ({
      connectionId: connection.id,
      refreshInterval: config.refreshInterval,
    })),
    onProblem: (problem) => problems.push(problem),
  });

  const yWatcher = new RecordingClient(time);
  const xWatcher = new RecordingClient(time);
  hub.register(yWatcher, "administrator");
  hub.register(xWatcher, "administrator");

  /**
   * Lets every settled attempt be handled, the fake clock standing still meanwhile, and then
   * records for each received Change_Event whether the displayed state holds it now.
   */
  const flush = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const receipt of receipts) {
      const applied = sync.state(receipt.connectionId)?.lastApplied.get(receipt.key);
      if (
        receipt.appliedBy === undefined &&
        applied !== undefined &&
        applied.value >= receipt.order
      ) {
        receipt.appliedBy = time.now() - START;
      }
    }
  };

  const h = {
    time,
    sync,
    service,
    ticks,
    emissions,
    receipts,
    problems,
    yWatcher,
    xWatcher,
    hang,
    /** Moves the clock to START + offset in steps of one second, ticking the simulation. */
    async runTo(offset: number): Promise<void> {
      await flush();
      while (time.now() < START + offset) {
        time.advance(Math.min(1_000, START + offset - time.now()));
        ticker.tick();
        await flush();
      }
    },
    /** The current Data_Halls of a Cloud_Connection. */
    dataHalls(connectionId: ConnectionId): DataHallId[] {
      return sync.state(connectionId)?.layout.dataHalls.map(({ id }) => id) ?? [];
    },
    /** Opens every current Data_Hall of a Cloud_Connection for the client. */
    open(client: RecordingClient, connectionId: ConnectionId): void {
      const halls = h.dataHalls(connectionId);
      expect(halls).toHaveLength(COUNTS.regionCount);
      expect(hub.setOpenDataHalls(client, halls)).toBe(true);
    },
    status(connectionId: ConnectionId): CloudConnectionStatus | undefined {
      return sync.state(connectionId)?.connectionStatus;
    },
    ticksOf(connectionId: ConnectionId): TickRecord[] {
      return ticks.filter((tick) => tick.connectionId === connectionId);
    },
    emissionsOf(connectionId: ConnectionId): Emitted[] {
      return emissions.filter((emission) => emission.connectionId === connectionId);
    },
    /** Starts the scheduler, lets the first attempts settle, and opens Y's Data_Halls for yWatcher. */
    async begin(): Promise<void> {
      scheduler.start();
      await flush();
      h.open(yWatcher, Y);
    },
    /**
     * Stops the scheduler and closes the pipeline and the database. Waits for the attempts in
     * flight, except where X's authentication hangs: `stop()` would then never resolve.
     */
    async close(): Promise<void> {
      const stopped = scheduler.stop();
      if (hang === undefined) {
        await stopped;
      }
      sync.close();
      storage.close();
    },
  };
  return h;
}

type Harness = Awaited<ReturnType<typeof start>>;

/** What a run shows of Y, which no state of X may change. */
function viewOfY(h: Harness) {
  return {
    ticks: h.ticksOf(Y),
    emissions: h.emissionsOf(Y),
    messages: h.yWatcher.of(Y),
    receipts: h.receipts.filter(({ connectionId }) => connectionId === Y),
    status: h.status(Y),
  };
}

let baseline: Promise<ReturnType<typeof viewOfY>> | undefined;

/** Y's view of a run without X, computed once. */
function baselineOfY(): Promise<ReturnType<typeof viewOfY>> {
  baseline ??= (async () => {
    const h = await start(undefined);
    await h.begin();
    await h.runTo(RUN_FOR);
    const view = viewOfY(h);
    await h.close();
    expect(h.problems).toEqual([]);
    return view;
  })();
  return baseline;
}

/** The `connection-status` changes of the `hall` parts of an update, by Data_Hall. */
function statusChanges(update: StateSyncUpdate): Map<DataHallId, CloudConnectionStatus> {
  const result = new Map<DataHallId, CloudConnectionStatus>();
  for (const part of update.parts) {
    if (part.kind !== "hall") {
      continue;
    }
    for (const change of part.changes) {
      if (change.change === "connection-status") {
        result.set(part.dataHall, change.status);
      }
    }
  }
  return result;
}

/**
 * Checks Y's run against the schedule: one full refresh per Refresh_Interval, started and applied
 * at the interval tick and sent at once to the client with Y's Data_Halls open (Req 5.1, 6.3), and
 * every Change_Event applied, and sent, within one second of receipt (Req 5.2, 8.11).
 */
function expectYOnSchedule(view: ReturnType<typeof viewOfY>): void {
  expect(view.ticks.map(({ at, settledAt, outcome }) => ({ at, settledAt, outcome }))).toEqual(
    INTERVAL_TICKS.map((at) => ({ at, settledAt: at, outcome: "refreshed" })),
  );
  const refreshes = view.emissions.filter(({ step }) => step === "full-refresh");
  expect(refreshes.map(({ at }) => at)).toEqual(INTERVAL_TICKS);
  for (const { at, update } of refreshes) {
    const statuses = [...statusChanges(update).values()];
    expect(statuses).toHaveLength(COUNTS.regionCount);
    for (const status of statuses) {
      expect(status).toEqual({
        lastSuccessfulRefresh: START + at,
        refreshInterval: INTERVAL,
        readRequestsFailing: false,
        unavailable: false,
        lastActivityRead: null,
        activityIntervalSeconds: 0,
      });
    }
  }
  expect(view.status?.lastSuccessfulRefresh).toBe(START + RUN_FOR);

  // Every Change_Event is in the displayed state one second after its receipt at the latest: the
  // grouping window closes then (Req 8.11), or a full refresh at the same time already holds it.
  const due = view.receipts.filter(({ at }) => at + 1_000 <= RUN_FOR);
  expect(due.length).toBeGreaterThan(10);
  for (const { at, appliedBy } of due) {
    expect(appliedBy).toBeDefined();
    expect(appliedBy ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(at + 1_000);
  }
  // Each Change_Event update goes out when its window closes, one second after the window's first
  // Change_Event. A window whose Change_Events leave nothing changed for the clients, such as the
  // recovery of a fault and a new fault on the same item, or Change_Events that a full refresh at
  // their receipt already holds (Req 5.3), sends nothing.
  const windows = view.emissions.filter(({ step }) => step === "change-events");
  expect(windows.length).toBeGreaterThan(5);
  for (const window of windows) {
    expect(view.receipts.some(({ at }) => at === window.at - 1_000)).toBe(true);
  }
  // The hub sends each update at once. The client receives the Data_Hall list part of the first
  // refresh and, with Y's Data_Halls open from then on, every later update whole (Req 8.12).
  expect(view.messages.map(({ at }) => at)).toEqual(view.emissions.map(({ at }) => at));
  expect(view.messages.slice(1).map(({ update }) => update)).toEqual(
    view.emissions.slice(1).map(({ update }) => update),
  );
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Req 2.8: IF Inventory retrieval fails for one Cloud_Connection, THEN THE Inventory_Service SHALL continue retrieving Inventory from the other Cloud_Connections; Req 6.3: WHILE a Cloud_Connection is marked Unavailable, THE State_Sync SHALL continue refreshing every other Cloud_Connection at the Refresh_Interval", () => {
  it("baseline: without X, Y refreshes once per Refresh_Interval and sends its Change_Event updates within one second", async () => {
    expectYOnSchedule(await baselineOfY());
  });

  it("(a, d) X fails authentication from startup and recovers when its period ends, while Y keeps its schedule and its updates", async () => {
    const h = await start({
      settings: { authenticationFailurePeriod: { startSeconds: 0, lengthSeconds: 75 } },
    });
    await h.begin();
    await h.runTo(2 * INTERVAL);

    // X is Unavailable from its first attempt, and tried once per Refresh_Interval (Req 1.4, 1.15).
    expect(h.status(X)).toEqual({
      lastSuccessfulRefresh: null,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: true,
      unavailableError: expect.stringContaining("Authentication_Failure_Period"),
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    // X has no Data_Hall yet, so nothing of X reaches a client (file header).
    expect(h.dataHalls(X)).toEqual([]);
    expect(h.emissionsOf(X)).toEqual([]);
    expect(h.yWatcher.of(X)).toEqual([]);
    expect(h.xWatcher.of(X)).toEqual([]);

    // (d) The period ends at 75 s; the attempt at 90 s authenticates and retrieves (Req 1.16).
    await h.runTo(3 * INTERVAL);
    const recovery = h.emissionsOf(X);
    expect(recovery.map(({ step, at }) => ({ step, at }))).toEqual([
      { step: "full-refresh", at: 3 * INTERVAL },
    ]);
    const [first] = recovery;
    const list = first?.update.parts.find((part) => part.kind === "data-hall-list");
    expect(list?.kind === "data-hall-list" ? list.added.map(({ id }) => id) : []).toEqual(
      h.dataHalls(X),
    );
    for (const status of statusChanges(first?.update ?? { connectionId: X, parts: [] }).values()) {
      expect(status).toMatchObject({
        lastSuccessfulRefresh: START + 3 * INTERVAL,
        unavailable: false,
      });
    }
    // Every client learns of X's new Data_Halls (Req 8.9, 8.12).
    expect(h.yWatcher.of(X).map(({ at }) => at)).toEqual([3 * INTERVAL]);
    expect(h.xWatcher.of(X).map(({ at }) => at)).toEqual([3 * INTERVAL]);
    h.open(h.xWatcher, X);

    await h.runTo(RUN_FOR);
    expect(h.ticksOf(X).map(({ at, settledAt, outcome }) => ({ at, settledAt, outcome }))).toEqual([
      { at: 0, settledAt: 0, outcome: "unavailable" },
      { at: INTERVAL, settledAt: INTERVAL, outcome: "unavailable" },
      { at: 2 * INTERVAL, settledAt: 2 * INTERVAL, outcome: "unavailable" },
      { at: 3 * INTERVAL, settledAt: 3 * INTERVAL, outcome: "refreshed" },
      { at: 4 * INTERVAL, settledAt: 4 * INTERVAL, outcome: "refreshed" },
      { at: 5 * INTERVAL, settledAt: 5 * INTERVAL, outcome: "refreshed" },
    ]);
    // After the recovery, X refreshes on its own schedule, and the client that opened X's
    // Data_Halls at 90 s receives the status of each later refresh.
    expect(
      h.xWatcher
        .of(X)
        .filter(({ update }) => statusChanges(update).size > 0)
        .map(({ at }) => at),
    ).toEqual([4 * INTERVAL, 5 * INTERVAL]);

    const y = viewOfY(h);
    await h.close();
    expect(h.problems).toEqual([]);
    expectYOnSchedule(y);
    expect(y).toEqual(await baselineOfY());
  });

  it("(b, d) X turns Unavailable after it had Data_Halls: its Data_Halls carry the Unavailable status in an update, while Y keeps its schedule and its updates", async () => {
    // The period lasts from 45 s to 105 s after the load.
    const h = await start({
      settings: { authenticationFailurePeriod: { startSeconds: 45, lengthSeconds: 60 } },
    });
    await h.begin();
    const halls = h.dataHalls(X);
    h.open(h.xWatcher, X);

    await h.runTo(2 * INTERVAL);
    // The refresh at 60 s is answered with an authentication error (Req 1.4, 1.25).
    const marked = h.emissionsOf(X).filter(({ at }) => at === 2 * INTERVAL);
    expect(marked.map(({ step }) => step)).toEqual(["status"]);
    const unavailable = {
      lastSuccessfulRefresh: START + INTERVAL,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: true,
      unavailableError: expect.stringContaining("Authentication_Failure_Period"),
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    };
    const sent = statusChanges(marked[0]?.update ?? { connectionId: X, parts: [] });
    expect([...sent.keys()]).toEqual(halls);
    for (const status of sent.values()) {
      expect(status).toEqual(unavailable);
    }
    // X keeps its Data_Halls and the last known Inventory while Unavailable.
    expect(h.dataHalls(X)).toEqual(halls);
    expect(marked[0]?.update.parts.some((part) => part.kind === "data-hall-list")).toBe(false);
    // The client with X's Data_Halls open receives the status at once; the other receives none.
    const received = h.xWatcher.of(X).filter(({ at }) => at === 2 * INTERVAL);
    expect(received).toHaveLength(1);
    for (const status of statusChanges(
      received[0]?.update ?? { connectionId: X, parts: [] },
    ).values()) {
      expect(status).toEqual(unavailable);
    }
    expect(h.yWatcher.of(X).filter(({ update }) => statusChanges(update).size > 0)).toEqual([]);

    // (d) The attempt at 90 s fails again; the one at 120 s authenticates and retrieves.
    await h.runTo(3 * INTERVAL);
    expect(h.status(X)).toEqual(unavailable);
    await h.runTo(4 * INTERVAL);
    const recovered = h.emissionsOf(X).filter(({ at }) => at === 4 * INTERVAL);
    expect(recovered.map(({ step }) => step)).toEqual(["full-refresh"]);
    for (const status of statusChanges(
      recovered[0]?.update ?? { connectionId: X, parts: [] },
    ).values()) {
      expect(status).toEqual({
        lastSuccessfulRefresh: START + 4 * INTERVAL,
        refreshInterval: INTERVAL,
        readRequestsFailing: false,
        unavailable: false,
        lastActivityRead: null,
        activityIntervalSeconds: 0,
      });
    }
    expect(h.xWatcher.of(X).some(({ at }) => at === 4 * INTERVAL)).toBe(true);

    await h.runTo(RUN_FOR);
    expect(h.ticksOf(X).map(({ at, outcome }) => ({ at, outcome }))).toEqual([
      { at: 0, outcome: "refreshed" },
      { at: INTERVAL, outcome: "refreshed" },
      { at: 2 * INTERVAL, outcome: "unavailable" },
      { at: 3 * INTERVAL, outcome: "unavailable" },
      { at: 4 * INTERVAL, outcome: "refreshed" },
      { at: 5 * INTERVAL, outcome: "refreshed" },
    ]);

    const y = viewOfY(h);
    await h.close();
    expect(h.problems).toEqual([]);
    expectYOnSchedule(y);
    expect(y).toEqual(await baselineOfY());
  });

  it("(c) X's authentication never settles, and Y's refreshes and Change_Event updates are not delayed", async () => {
    const h = await start({ hangAuthentication: true });
    await h.begin();
    await h.runTo(RUN_FOR);

    // X's first attempt still runs, so each later refresh of X is skipped (Req 5.8).
    expect(h.hang?.attempts).toBe(1);
    expect(h.ticksOf(X)).toEqual([
      { connectionId: X, at: 0, settledAt: undefined, outcome: undefined },
    ]);
    expect(h.status(X)).toEqual({
      lastSuccessfulRefresh: null,
      refreshInterval: INTERVAL,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: 0,
    });
    expect(h.emissionsOf(X)).toEqual([]);

    const y = viewOfY(h);
    await h.close();
    expect(h.problems).toEqual([]);
    expectYOnSchedule(y);
    expect(y).toEqual(await baselineOfY());
  });
});
