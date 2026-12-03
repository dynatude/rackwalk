// Unit tests of the State_Sync pipeline (tasks.md, task 14.1; design.md, "State_Sync"; design
// choice 13; Req 3.18, 5.2, 8.10, 8.11, 8.16 to 8.18), with fake time, a scripted Cloud_Adapter,
// an in-memory SqliteStorage, and a recording update sink. Task 14.6 adds the timing integration
// tests with the scheduler.
import {
  type AdapterResult,
  type ChangeEvent,
  type ChangeEventSink,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type Entity,
  type EntityKey,
  type Inventory,
  type ItemKey,
  type LayoutDefinition,
  type ProviderOrder,
  type RawItem,
  type ReadResult,
  STATUS_SIGNAL,
  type StateSyncPart,
  type Unsubscribe,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import type { Storage, StoredLayouts } from "../storage/storage.js";
import { storedLayoutOf, storedMiddleOutOf } from "../storage/storage.js";
import type { FullRefresh } from "./apply-refresh.js";
import {
  CHANGE_EVENT_WINDOW_MS,
  MAX_HELD_CHANGE_EVENTS,
  StateSync,
  type StateSyncAdapter,
  type StateSyncEmission,
  type StateSyncProblem,
} from "./state-sync.js";
import { createWorldState, type WorldState } from "./world-state.js";

const C1 = "conn-1" as ConnectionId;
const C2 = "conn-2" as ConnectionId;
const T0 = 1_000_000;
const REFRESH_INTERVAL = 30_000;
const HOSTING = COMPUTE_KINDS.hostingAssociation;
const ZONE: Record<string, string> = { "region-1": "zone-a", "region-2": "zone-b" };
const FEATURES = FIXTURE_REGISTRY.features.map(({ id }) => id);

const seq = (value: number): ProviderOrder => ({ basis: "sequence", value });
const hallOf = (connectionId: ConnectionId, region: string): DataHallId =>
  dataHallId(connectionId, region);

// ---------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------

const VM_FIELDS = {
  powerState: "Running",
  vcpuCount: 2,
  memoryBytes: 1024,
  ipAddresses: [],
  lastPowerChange: 0,
};

function hostEntity(connectionId: ConnectionId, id: string, region = "region-1"): Entity {
  return {
    key: entityKey(connectionId, id),
    providerId: id,
    kind: COMPUTE_KINDS.host,
    name: id,
    region,
    availabilityZone: ZONE[region] ?? "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
    fields: {},
  };
}

function vmEntity(
  connectionId: ConnectionId,
  id: string,
  hostId: string,
  region = "region-1",
): Entity {
  return {
    key: entityKey(connectionId, id),
    providerId: id,
    kind: COMPUTE_KINDS.vm,
    name: id,
    region,
    availabilityZone: ZONE[region] ?? "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
    fields: VM_FIELDS,
    pairAssociations: { [HOSTING]: [entityKey(connectionId, hostId)] },
  };
}

/** A VM as a Change_Event or a read on request reports it. */
function rawVm(id: string, hostId: string, status: string, region = "region-1"): RawItem {
  return {
    category: "entity",
    providerId: id,
    kind: COMPUTE_KINDS.vm,
    name: id,
    region,
    availabilityZone: ZONE[region] ?? "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: status }],
    fields: VM_FIELDS,
    pairAssociations: { [HOSTING]: [hostId] },
  };
}

function vmEvent(
  connectionId: ConnectionId,
  id: string,
  hostId: string,
  status: string,
  order: number,
  region = "region-1",
): ChangeEvent {
  return {
    change: "values",
    key: entityKey(connectionId, id),
    order: seq(order),
    item: rawVm(id, hostId, status, region),
  };
}

function inventoryOf(connectionId: ConnectionId, entities: readonly Entity[]): Inventory {
  const regions = [...new Set(entities.map(({ region }) => region))].sort();
  return {
    connectionId,
    regions: regions.map((name) => ({ name })),
    availabilityZones: regions.map((region) => ({ name: ZONE[region] ?? "zone-a", region })),
    entities: [...entities],
    components: [],
    links: [],
  };
}

/** Two Data_Halls: h1 with v1 and v2 in region-1, h3 with v4 in region-2. */
function hallEntities(connectionId: ConnectionId): Entity[] {
  return [
    hostEntity(connectionId, "h1"),
    vmEntity(connectionId, "v1", "h1"),
    vmEntity(connectionId, "v2", "h1"),
    hostEntity(connectionId, "h3", "region-2"),
    vmEntity(connectionId, "v4", "h3", "region-2"),
  ];
}

/** A full refresh of the hall, with v2 reporting the given status. */
function refreshOf(connectionId: ConnectionId, order: number, v2Status = "ok"): FullRefresh {
  const entities = hallEntities(connectionId).map((entity) =>
    entity.providerId === "v2"
      ? { ...entity, healthSignals: [{ name: STATUS_SIGNAL, value: v2Status, reportedAt: T0 }] }
      : entity,
  );
  return { inventory: inventoryOf(connectionId, entities), order: seq(order) };
}

function worldOf(connectionId: ConnectionId, stored?: StoredLayouts): WorldState {
  return createWorldState({
    connectionId,
    connectionName: `Connection ${connectionId}`,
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
    refreshInterval: REFRESH_INTERVAL,
    ...(stored === undefined
      ? {}
      : {
          storedLayout: storedLayoutOf(stored, connectionId),
          storedMiddleOut: storedMiddleOutOf(stored, connectionId),
        }),
  });
}

// ---------------------------------------------------------------------------------------------
// The scripted adapter, the recording storage, and the harness
// ---------------------------------------------------------------------------------------------

class ScriptedAdapter implements StateSyncAdapter {
  sink: ChangeEventSink | undefined;
  readonly reads = new Map<ItemKey, AdapterResult<ReadResult>>();
  readonly requested: ItemKey[] = [];

  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    this.requested.push(key);
    return Promise.resolve(
      this.reads.get(key) ?? { outcome: "provider-error", problem: "No read is scripted." },
    );
  }

  subscribeChangeEvents(sink: ChangeEventSink): Unsubscribe {
    this.sink = sink;
    return () => {
      this.sink = undefined;
    };
  }

  emit(event: ChangeEvent): void {
    this.sink?.(event);
  }
}

/** An in-memory SqliteStorage that records each save and can be made to fail. */
class RecordingStorage implements Pick<Storage, "saveLayout"> {
  readonly inner = SqliteStorage.open(":memory:");
  saved: DataHallId[] = [];
  failing = false;

  saveLayout(dataHall: DataHall, middleOut?: boolean): void {
    if (this.failing) {
      throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    }
    this.inner.saveLayout(dataHall, middleOut);
    this.saved.push(dataHall.id);
  }
}

const opened: RecordingStorage[] = [];

afterEach(() => {
  for (const storage of opened.splice(0)) {
    storage.inner.close();
  }
});

interface Emitted extends StateSyncEmission {
  readonly at: number;
}

function harness(storage = new RecordingStorage()) {
  opened.push(storage);
  const time = new FakeTime(T0);
  const emissions: Emitted[] = [];
  const problems: StateSyncProblem[] = [];
  /** The applied Layout_Definitions that `applyDefinitions` reads, by Cloud_Connection. */
  const definitions = new Map<ConnectionId, readonly LayoutDefinition[]>();
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink: (emission) => emissions.push({ ...emission, at: time.now() }),
    onProblem: (problem) => problems.push(problem),
    layoutDefinitions: (connectionId) => definitions.get(connectionId) ?? [],
  });
  const adapters = new Map<ConnectionId, ScriptedAdapter>();
  const add = (connectionId: ConnectionId, stored?: StoredLayouts): ScriptedAdapter => {
    const adapter = new ScriptedAdapter();
    adapters.set(connectionId, adapter);
    sync.addConnection(worldOf(connectionId, stored), adapter);
    return adapter;
  };
  return { sync, time, storage, emissions, problems, definitions, add };
}

const criticalNames = (parts: readonly StateSyncPart[]): string[] =>
  parts.flatMap((part) => (part.kind === "critical-equipment" ? [part.entityName] : [])).sort();

const statusOf = (state: WorldState | undefined, key: EntityKey): unknown =>
  state?.inventory.entities.find((entity) => entity.key === key)?.healthSignals[0]?.value;

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("StateSync full refreshes", () => {
  it("applies one full refresh across several Data_Halls as one step with one update (Req 8.10)", () => {
    const { sync, emissions, add } = harness();
    add(C1);
    expect(emissions).toEqual([]);

    const update = sync.applyFullRefresh(C1, refreshOf(C1, 10));

    expect(emissions).toHaveLength(1);
    const [emission] = emissions;
    expect(emission?.step).toBe("full-refresh");
    expect(emission?.update).toBe(update);
    expect(emission?.update.connectionId).toBe(C1);
    const list = emission?.update.parts.find((part) => part.kind === "data-hall-list");
    expect(list?.kind === "data-hall-list" && list.added.map(({ id }) => id).sort()).toEqual([
      hallOf(C1, "region-1"),
      hallOf(C1, "region-2"),
    ]);
    const halls = emission?.update.parts.flatMap((part) =>
      part.kind === "hall" ? [part.dataHall] : [],
    );
    expect(halls).toEqual([hallOf(C1, "region-1"), hallOf(C1, "region-2")]);
    expect(emission?.state).toBe(sync.state(C1));
    expect(sync.state(C1)?.inventory.entities).toHaveLength(5);
  });

  it("sends the Cloud_Connection_Status given with the refresh in the same update", () => {
    const { sync, emissions, add } = harness();
    add(C1);
    const status = {
      lastSuccessfulRefresh: T0,
      refreshInterval: REFRESH_INTERVAL,
      readRequestsFailing: false,
      unavailable: false,
    };
    sync.applyFullRefresh(C1, refreshOf(C1, 10), { status });

    expect(emissions).toHaveLength(1);
    expect(sync.state(C1)?.connectionStatus).toEqual(status);
  });

  it("throws for a Cloud_Connection that it does not hold", () => {
    const { sync } = harness();
    expect(() => sync.applyFullRefresh(C1, refreshOf(C1, 10))).toThrow(RangeError);
  });
});

describe("StateSync Change_Events", () => {
  it("groups the Change_Events of one second from the first buffered one into one update (Req 5.2, 8.11)", () => {
    const { sync, time, emissions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;

    // The window opens at the first buffered Change_Event, off any fixed grid.
    time.advance(200);
    const firstReceipt = time.now();
    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    time.advance(300);
    adapter.emit(vmEvent(C1, "v4", "h3", "fault", 12, "region-2"));
    time.advance(CHANGE_EVENT_WINDOW_MS - 300 - 1);
    expect(emissions).toEqual([]);
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("ok");

    time.advance(1);
    expect(emissions).toHaveLength(1);
    const [batch] = emissions;
    expect(batch?.step).toBe("change-events");
    expect(batch?.at).toBe(firstReceipt + CHANGE_EVENT_WINDOW_MS);
    expect(batch?.at).toBeLessThanOrEqual(firstReceipt + 5_000);
    expect(criticalNames(batch?.update.parts ?? [])).toEqual(["v1", "v4"]);
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("fault");
    expect(statusOf(sync.state(C1), entityKey(C1, "v4"))).toBe("fault");

    // A Change_Event after the window closed opens the next window.
    time.advance(150);
    const nextReceipt = time.now();
    adapter.emit(vmEvent(C1, "v1", "h1", "ok", 13));
    time.advance(CHANGE_EVENT_WINDOW_MS - 1);
    expect(emissions).toHaveLength(1);
    time.advance(1);
    expect(emissions).toHaveLength(2);
    expect(emissions[1]?.at).toBe(nextReceipt + CHANGE_EVENT_WINDOW_MS);
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("ok");
  });

  it("sends nothing for a window whose Change_Events are all not newer than the displayed state (Req 5.3)", () => {
    const { sync, time, emissions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;
    const before = sync.state(C1);

    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 9));
    time.advance(CHANGE_EVENT_WINDOW_MS);

    expect(emissions).toEqual([]);
    expect(sync.state(C1)).toBe(before);
  });

  it("applies a full refresh at once while Change_Events are buffered, and the newer buffered ones on top", () => {
    const { sync, time, emissions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;

    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 12));
    adapter.emit(vmEvent(C1, "v4", "h3", "fault", 14, "region-2"));
    time.advance(400);
    sync.applyFullRefresh(C1, refreshOf(C1, 13, "fault"));
    expect(emissions.map(({ step }) => step)).toEqual(["full-refresh"]);
    expect(criticalNames(emissions[0]?.update.parts ?? [])).toEqual(["v2"]);

    time.advance(CHANGE_EVENT_WINDOW_MS - 400);
    expect(emissions.map(({ step }) => step)).toEqual(["full-refresh", "change-events"]);
    // v1's Change_Event is older than the refresh and is discarded; v4's is newer and is kept.
    expect(criticalNames(emissions[1]?.update.parts ?? [])).toEqual(["v4"]);
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("ok");
    expect(statusOf(sync.state(C1), entityKey(C1, "v4"))).toBe("fault");
  });

  it("leaves out a Change_Event that cannot be applied and applies the rest of its window", () => {
    const { sync, time, emissions, problems, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;

    // The values are those of v2, under the key of v1.
    adapter.emit({ ...vmEvent(C1, "v2", "h1", "fault", 11), key: entityKey(C1, "v1") });
    adapter.emit(vmEvent(C1, "v4", "h3", "fault", 12, "region-2"));
    time.advance(CHANGE_EVENT_WINDOW_MS);

    expect(emissions).toHaveLength(1);
    expect(criticalNames(emissions[0]?.update.parts ?? [])).toEqual(["v4"]);
    expect(problems).toEqual([
      expect.objectContaining({ kind: "step-failed", connectionId: C1, step: "change-events" }),
    ]);
  });

  it("ends the subscription and drops the open window when a Cloud_Connection is removed", () => {
    const { sync, time, emissions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;

    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    sync.removeConnection(C1);
    time.advance(CHANGE_EVENT_WINDOW_MS);

    expect(adapter.sink).toBeUndefined();
    expect(time.pendingTimers()).toBe(0);
    expect(emissions).toEqual([]);
    expect(sync.state(C1)).toBeUndefined();
  });

  it("holds a window that closes before the first full refresh and applies its newer Change_Events after that refresh (Req 5.2)", () => {
    const { sync, time, storage, emissions, add } = harness();
    const adapter = add(C1);

    // v1's Change_Event is older than the refresh's snapshot; v4's came after the snapshot was
    // taken, while the full read was still running.
    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    adapter.emit(vmEvent(C1, "v4", "h3", "fault", 25, "region-2"));
    time.advance(CHANGE_EVENT_WINDOW_MS);
    expect(emissions).toEqual([]);
    expect(storage.saved).toEqual([]);

    sync.applyFullRefresh(C1, refreshOf(C1, 20));
    expect(emissions.map(({ step }) => step)).toEqual(["full-refresh", "change-events"]);
    expect(criticalNames(emissions[1]?.update.parts ?? [])).toEqual(["v4"]);
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("ok");
    expect(statusOf(sync.state(C1), entityKey(C1, "v4"))).toBe("fault");

    // Nothing stays held: the next refresh sends no second change-events step.
    emissions.length = 0;
    sync.applyFullRefresh(C1, refreshOf(C1, 30));
    expect(emissions.map(({ step }) => step)).not.toContain("change-events");
  });

  it(`holds at most ${MAX_HELD_CHANGE_EVENTS} Change_Events before the first full refresh and records the dropped ones`, () => {
    const { sync, time, problems, add } = harness();
    const adapter = add(C1);

    for (let i = 0; i < MAX_HELD_CHANGE_EVENTS + 2; i += 1) {
      adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11 + i));
    }
    time.advance(CHANGE_EVENT_WINDOW_MS);

    expect(problems).toEqual([
      expect.objectContaining({ kind: "change-events-dropped", connectionId: C1, dropped: 2 }),
    ]);
    // The newest held Change_Event is kept and applied on top of the refresh.
    sync.applyFullRefresh(C1, refreshOf(C1, 20));
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("fault");
  });

  it("holds a window that closes before the first full refresh, and stores nothing (Req 3.19)", () => {
    const { sync, time, storage, emissions, add } = harness();
    const adapter = add(C1);

    // No full refresh has been applied, so the state holds no Inventory that the Change_Event
    // could change: applying it would show a Data_Hall of this one VM.
    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    time.advance(CHANGE_EVENT_WINDOW_MS);
    expect(emissions).toEqual([]);
    expect(sync.state(C1)?.inventory.entities).toEqual([]);
    expect(sync.state(C1)?.layout.dataHalls).toEqual([]);
    expect(storage.saved).toEqual([]);

    // The first full refresh gives the state of every item, and later Change_Events apply.
    sync.applyFullRefresh(C1, refreshOf(C1, 20));
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("ok");
    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 21));
    time.advance(CHANGE_EVENT_WINDOW_MS);
    expect(statusOf(sync.state(C1), entityKey(C1, "v1"))).toBe("fault");
  });
});

describe("StateSync reads on request", () => {
  it("reads the item from its Cloud_Adapter and applies a found result at once as its own step (Req 8.16, 8.18)", async () => {
    const { sync, emissions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;
    const key = entityKey(C1, "v1");
    adapter.reads.set(key, {
      outcome: "ok",
      value: { result: "found", key, order: seq(20), item: rawVm("v1", "h1", "fault") },
    });

    const result = await sync.requestCurrentState(key);

    expect(adapter.requested).toEqual([key]);
    expect(result.outcome).toBe("applied");
    expect(emissions.map(({ step }) => step)).toEqual(["read-result"]);
    expect(criticalNames(emissions[0]?.update.parts ?? [])).toEqual(["v1"]);
    expect(statusOf(sync.state(C1), key)).toBe("fault");
  });

  it("applies a not-found result as the removal of the item (Req 8.17, 8.18)", async () => {
    const { sync, emissions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;
    const key = entityKey(C1, "v4");
    adapter.reads.set(key, {
      outcome: "ok",
      value: { result: "not-found", key, order: seq(20) },
    });

    await sync.requestCurrentState(key);

    expect(sync.state(C1)?.inventory.entities.some((entity) => entity.key === key)).toBe(false);
    const hall = emissions[0]?.update.parts.find((part) => part.kind === "hall");
    expect(
      hall?.kind === "hall" &&
        hall.changes.some((change) => change.change === "entity-removed" && change.key === key),
    ).toBe(true);
  });

  it("returns a failed read and applies nothing", async () => {
    const { sync, emissions, add } = harness();
    add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;
    const before = sync.state(C1);

    const result = await sync.requestCurrentState(entityKey(C1, "v1"));

    expect(result).toEqual({
      outcome: "read-failed",
      failure: { outcome: "provider-error", problem: "No read is scripted." },
    });
    expect(emissions).toEqual([]);
    expect(sync.state(C1)).toBe(before);
  });

  it("finds the Cloud_Connection by the key and rejects a key of no held Cloud_Connection", async () => {
    const { sync, add } = harness();
    const first = add(C1);
    const second = add(C2);

    await sync.requestCurrentState(entityKey(C2, "v1"));
    expect(first.requested).toEqual([]);
    expect(second.requested).toEqual([entityKey(C2, "v1")]);
    await expect(
      sync.requestCurrentState(entityKey("conn-3" as ConnectionId, "v1")),
    ).rejects.toThrow(RangeError);
  });
});

describe("StateSync stored Layouts (Req 3.18)", () => {
  it("stores no Layout before the first full refresh, also for a read on request (Req 3.19)", async () => {
    const { sync, storage, add } = harness();
    const adapter = add(C1);
    const key = entityKey(C1, "v1");
    adapter.reads.set(key, {
      outcome: "ok",
      value: { result: "found", key, order: seq(5), item: rawVm("v1", "h1", "ok") },
    });

    // The read is applied, but its Layout holds one VM: storing it would replace the Layout
    // stored before a restart, which is the Previous_Layout of the first full refresh.
    await sync.requestCurrentState(key);
    expect(storage.saved).toEqual([]);

    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    expect(storage.saved.length).toBeGreaterThan(0);
  });

  it("stores the Layouts that a step changed and not those it left unchanged", () => {
    const { sync, time, storage, add } = harness();
    const adapter = add(C1);

    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    expect(storage.saved.sort()).toEqual([hallOf(C1, "region-1"), hallOf(C1, "region-2")]);
    expect(storage.inner.loadLayouts().dataHalls).toEqual(sync.state(C1)?.layout.dataHalls);

    // A change of health only leaves every Layout as it was.
    storage.saved = [];
    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    time.advance(CHANGE_EVENT_WINDOW_MS);
    expect(storage.saved).toEqual([]);

    // A new VM changes the Layout of its Data_Hall only.
    adapter.emit(vmEvent(C1, "v5", "h3", "ok", 12, "region-2"));
    time.advance(CHANGE_EVENT_WINDOW_MS);
    expect(storage.saved).toEqual([hallOf(C1, "region-2")]);
    expect(storage.inner.loadLayouts().dataHalls).toEqual(sync.state(C1)?.layout.dataHalls);
  });

  it("stores nothing after a restart until a Layout differs from the stored one", () => {
    const before = harness();
    before.add(C1);
    before.sync.applyFullRefresh(C1, refreshOf(C1, 10));
    const stored = before.storage.inner.loadLayouts();
    expect(stored.dataHalls).toHaveLength(2);

    const after = harness();
    after.add(C1, stored);
    after.sync.applyFullRefresh(C1, refreshOf(C1, 10));

    expect(after.emissions).toHaveLength(1);
    expect(after.storage.saved).toEqual([]);
  });

  it("stores a stored Layout without the Middle_Out_Order marker once with it, and records the re-placement (hall-polish Req 24.5, 24.6)", () => {
    const halls = [hallOf(C1, "region-1"), hallOf(C1, "region-2")];
    const before = harness();
    before.add(C1);
    before.sync.applyFullRefresh(C1, refreshOf(C1, 10));
    // The stored rows as a build before the Middle_Out_Order left them: without the marker.
    for (const hall of before.storage.inner.loadLayouts().dataHalls) {
      before.storage.inner.saveLayout(hall, false);
    }
    const unmarked = before.storage.inner.loadLayouts();
    expect(unmarked.middleOut).toEqual(new Set());

    const after = harness();
    after.add(C1, unmarked);
    after.sync.applyFullRefresh(C1, refreshOf(C1, 10));
    // Each Data_Hall is stored once with the marker, also where the re-placement changed nothing.
    expect(after.storage.saved.sort()).toEqual(halls);
    expect(after.storage.inner.loadLayouts().middleOut).toEqual(new Set(halls));
    expect(after.sync.state(C1)?.problems.rePlaced.map(({ dataHall }) => dataHall)).toEqual(halls);

    // A later step keeps the record and stores nothing more.
    after.storage.saved = [];
    after.sync.applyFullRefresh(C1, refreshOf(C1, 11));
    expect(after.storage.saved).toEqual([]);
    expect(after.sync.state(C1)?.problems.rePlaced.map(({ dataHall }) => dataHall)).toEqual(halls);

    // After the next restart, the marked rows are not re-placed again.
    const third = harness();
    third.add(C1, after.storage.inner.loadLayouts());
    third.sync.applyFullRefresh(C1, refreshOf(C1, 12));
    expect(third.storage.saved).toEqual([]);
    expect(third.sync.state(C1)?.problems.rePlaced).toEqual([]);
    expect(third.sync.state(C1)?.layout.dataHalls).toEqual(after.sync.state(C1)?.layout.dataHalls);
  });

  it("keeps sending updates when storing fails, and stores the Layout with a later step", () => {
    const { sync, time, storage, emissions, problems, add } = harness();
    const adapter = add(C1);
    storage.failing = true;

    sync.applyFullRefresh(C1, refreshOf(C1, 10));

    expect(emissions).toHaveLength(1);
    expect(problems.map(({ kind }) => kind)).toEqual(["layout-not-stored", "layout-not-stored"]);
    expect(problems[0]?.problem).toContain("SQLITE_FULL");
    expect(sync.recordedProblems(C1)).toHaveLength(2);

    storage.failing = false;
    adapter.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    time.advance(CHANGE_EVENT_WINDOW_MS);

    expect(emissions).toHaveLength(2);
    expect(storage.saved.sort()).toEqual([hallOf(C1, "region-1"), hallOf(C1, "region-2")]);
    expect(sync.recordedProblems(C1)).toEqual([]);
  });
});

describe("StateSync per Cloud_Connection", () => {
  it("keeps the State_Sync of each Cloud_Connection independent", () => {
    const { sync, time, emissions, add } = harness();
    const first = add(C1);
    const second = add(C2);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    sync.applyFullRefresh(C2, refreshOf(C2, 10));
    expect(emissions.map(({ update }) => update.connectionId)).toEqual([C1, C2]);
    emissions.length = 0;
    const secondBefore = sync.state(C2);

    first.emit(vmEvent(C1, "v1", "h1", "fault", 11));
    time.advance(500);
    second.emit(vmEvent(C2, "v2", "h1", "fault", 11));
    time.advance(500);
    expect(emissions.map(({ update }) => update.connectionId)).toEqual([C1]);
    expect(sync.state(C2)).toBe(secondBefore);

    time.advance(500);
    expect(emissions.map(({ update }) => update.connectionId)).toEqual([C1, C2]);
    expect(criticalNames(emissions[0]?.update.parts ?? [])).toEqual(["v1"]);
    expect(criticalNames(emissions[1]?.update.parts ?? [])).toEqual(["v2"]);
  });
});

describe("StateSync status and recompute steps", () => {
  it("sends a new Cloud_Connection_Status and the Health_States past the Staleness_Threshold", () => {
    const { sync, time, emissions, add } = harness();
    add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;

    const status = {
      lastSuccessfulRefresh: T0,
      refreshInterval: REFRESH_INTERVAL,
      readRequestsFailing: true,
      unavailable: false,
    };
    sync.updateStatus(C1, { status });
    expect(emissions.map(({ step }) => step)).toEqual(["status"]);
    const statusChanges = emissions[0]?.update.parts.flatMap((part) =>
      part.kind === "hall"
        ? part.changes.filter(({ change }) => change === "connection-status")
        : [],
    );
    expect(statusChanges).toHaveLength(2);

    // Nothing is stale yet: a recompute sends nothing.
    expect(sync.recomputeNow(C1)).toBeUndefined();

    time.advance(3 * REFRESH_INTERVAL + 1);
    sync.recomputeNow(C1);
    expect(emissions.map(({ step }) => step)).toEqual(["status", "recompute"]);
    expect(sync.state(C1)?.health.items.get(entityKey(C1, "v1"))?.state).toBe("Unknown");
  });
});

describe("StateSync.applyDefinitions (administration Req 3.13, 3.17)", () => {
  it("maps the Layout again with the applied Layout_Definitions in one update and reads no provider", () => {
    const { sync, emissions, definitions, add } = harness();
    const adapter = add(C1);
    sync.applyFullRefresh(C1, refreshOf(C1, 10));
    emissions.length = 0;
    const vmRacks = (region: string): number[] =>
      (sync.state(C1)?.layout.dataHalls ?? [])
        .filter(({ regionName }) => regionName === region)
        .flatMap(({ rows }) => rows.flatMap(({ racks }) => racks))
        .filter(({ rackKind }) => rackKind === COMPUTE_KINDS.vmRack)
        .map(({ slotCount }) => slotCount);
    expect(vmRacks("region-1")).toEqual([30]);

    definitions.set(C1, [
      {
        connectionId: C1,
        regionName: "region-1",
        options: { vmSlotsPerRack: 1 },
        rows: [],
        racks: [],
        entries: [],
      },
    ]);
    const update = sync.applyDefinitions(C1);

    expect(emissions).toHaveLength(1);
    expect(emissions[0]?.step).toBe("definitions");
    expect(emissions[0]?.update).toBe(update);
    expect(sync.state(C1)?.settings.layoutDefinitions).toEqual(definitions.get(C1));
    // v1 and v2 now take one VM_Rack each; the Data_Hall of region-2 keeps the options as given.
    expect(vmRacks("region-1")).toEqual([1, 1]);
    expect(vmRacks("region-2")).toEqual([30]);
    const halls = update?.parts.flatMap((part) => (part.kind === "hall" ? [part.dataHall] : []));
    expect(halls).toContain(hallOf(C1, "region-1"));
    expect(adapter.requested).toEqual([]);
  });
});
