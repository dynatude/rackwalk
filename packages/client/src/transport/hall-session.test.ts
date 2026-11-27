// The session controller against a fake BackendClient and fake timers: the startup flow with the
// empty first open, the open flow with the FIFO acknowledgement matching and the replay of
// buffered parts, the discard of a stale fetch, the reconnection backoff and reload order, and the
// closing of a removed current Data_Hall (Requirement 6, criteria 5 to 7, 11, 12).
import {
  type ConnectionId,
  type DataHallId,
  type DataHallListPart,
  type DataHallListResponse,
  type DataHallSummary,
  type EntityKey,
  type HealthEntry,
  type HealthState,
  type KindName,
  type LayoutAndState,
  layoutAndStatePath,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  at,
  createFakeBackend,
  createFakeTimers,
  fetched,
  flush,
} from "../../test/support/fake-transport.js";
import { BackendHttpError } from "./backend-client.js";
import {
  type ConnectionStatus,
  createHallSession,
  type HallLoadCause,
  type RemovedDataHall,
} from "./hall-session.js";

const conn = "c1" as ConnectionId;
const hallA = "c1:region-a" as DataHallId;
const hallB = "c1:region-b" as DataHallId;
const vm = "c1:vm-1" as EntityKey;

function summary(id: DataHallId): DataHallSummary {
  return {
    id,
    regionName: id.slice(3),
    connectionId: conn,
    connectionName: "Conn 1",
    health: "Healthy",
  };
}

function listOf(...ids: DataHallId[]): DataHallListResponse {
  return { dataHalls: ids.map(summary), extensions: [] };
}

function layoutAndState(id: DataHallId): LayoutAndState {
  const healthy: HealthEntry = { state: "Healthy" };
  return {
    dataHall: { id, connectionId: conn, regionName: id.slice(3), rows: [] },
    entities: [
      {
        key: vm,
        providerId: "vm-1",
        kind: "VM" as KindName,
        name: "vm-1",
        region: id.slice(3),
        healthSignals: [],
        fields: {},
      },
    ],
    components: [],
    links: [],
    associations: [],
    health: { dataHall: healthy, rows: {}, racks: {}, equipment: {}, items: { [vm]: healthy } },
    capabilitySet: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
}

function healthEntry(state: HealthState): HealthEntry {
  return state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
}

function vmHealth(id: DataHallId, state: HealthState): StateSyncUpdate {
  return {
    connectionId: conn,
    parts: [
      {
        kind: "hall",
        dataHall: id,
        changes: [{ change: "item-health", key: vm, health: healthEntry(state) }],
        associations: { added: [], removed: [] },
      },
    ],
  };
}

function listPart(part: Omit<DataHallListPart, "kind">): StateSyncUpdate {
  return { connectionId: conn, parts: [{ kind: "data-hall-list", ...part }] };
}

interface Loaded {
  id: DataHallId;
  cause: HallLoadCause;
  vm: HealthState | undefined;
}

function harness(random: () => number = () => 0.5) {
  const backend = createFakeBackend();
  const { timers, scheduled, pending } = createFakeTimers();
  const statuses: ConnectionStatus[] = [];
  const loaded: Loaded[] = [];
  const changed: (HealthState | undefined)[] = [];
  const removed: RemovedDataHall[] = [];
  /** The order of the update hooks and of the reports that an update causes. */
  const order: string[] = [];
  const session = createHallSession({
    client: backend.client,
    logger: { warn: () => {} },
    timers,
    random,
    listener: {
      onConnectionStatus: (s) => statuses.push(s),
      onDataHallList: (list) => order.push(`list ${list.dataHalls.size}`),
      onHallLoaded: (state, cause) =>
        loaded.push({ id: state.dataHallId, cause, vm: state.health.items[vm]?.state }),
      onHallChanged: (state) => {
        changed.push(state.health.items[vm]?.state);
        order.push(`changed ${state.health.items[vm]?.state}`);
      },
      onHallRemoved: (r) => removed.push(r),
      onUpdateReceived: (update) => order.push(`received ${update.parts.length}`),
      onUpdateApplied: (update) => order.push(`applied ${update.parts.length}`),
    },
  });
  const pendingTimers = pending;
  return {
    ...backend,
    session,
    scheduled,
    pendingTimers,
    statuses,
    loaded,
    changed,
    removed,
    order,
  };
}

type Harness = ReturnType<typeof harness>;

/** Runs startup to connected with the given Data_Hall list. */
async function startConnected(h: Harness, list = listOf(hallA, hallB)): Promise<void> {
  h.session.start();
  h.ack(0, []);
  at(h.lists, 0, "list request").resolve(fetched(list));
  await flush();
}

/** Opens `id` on socket 0 and loads its Layout and state. */
async function openLoaded(h: Harness, id: DataHallId): Promise<void> {
  h.session.openDataHall(id);
  h.ack(0, [id]);
  at(h.halls, h.halls.length - 1, "hall request").response.resolve(fetched(layoutAndState(id)));
  await flush();
}

describe("startup", () => {
  it("sends the empty open set first and fetches the list only after its ack", async () => {
    const h = harness();
    h.session.start();
    expect(at(h.sockets, 0, "socket").sent).toEqual([[]]);
    // A list part that arrives before the ack is buffered for the list response.
    h.update(0, listPart({ added: [summary(hallB)], removed: [], changed: [] }));
    expect(h.lists).toHaveLength(0);
    expect(h.session.connectionStatus()).toBe("connecting");

    h.ack(0, []);
    expect(h.lists).toHaveLength(1);
    h.update(0, listPart({ added: [], removed: [hallA], changed: [] }));
    expect(h.statuses).toEqual([]);

    at(h.lists, 0).resolve(fetched(listOf(hallA)));
    await flush();
    expect([...(h.session.dataHallList()?.dataHalls.keys() ?? [])]).toEqual([hallB]);
    expect(h.statuses).toEqual(["connected"]);
  });
});

describe("opening a Data_Hall", () => {
  it("fetches after the ack and replays only the parts received after it", async () => {
    const h = harness();
    await startConnected(h);
    h.session.openDataHall(hallA);
    expect(at(h.sockets, 0).sent).toEqual([[], [hallA]]);
    // Before the gating ack the fetch will hold the part, so it is not replayed.
    h.update(0, vmHealth(hallA, "Degraded"));
    expect(h.halls).toHaveLength(0);

    h.ack(0, [hallA]);
    expect(h.halls.map((r) => r.id)).toEqual([hallA]);
    h.update(0, vmHealth(hallA, "Critical"));
    at(h.halls, 0).response.resolve(fetched(layoutAndState(hallA)));
    await flush();
    expect(h.loaded).toEqual([{ id: hallA, cause: "open", vm: "Critical" }]);

    // Once loaded, an update advances the displayed state in place.
    h.update(0, vmHealth(hallA, "Healthy"));
    expect(h.changed).toEqual(["Healthy"]);
  });

  it("reports each update on receipt and again after its list and hall changes", async () => {
    const h = harness();
    await startConnected(h);
    await openLoaded(h, hallA);
    h.order.length = 0;

    const hallUpdate = vmHealth(hallA, "Degraded");
    const listUpdate = listPart({ added: [], removed: [], changed: [summary(hallB)] });
    h.update(0, { connectionId: conn, parts: [...listUpdate.parts, ...hallUpdate.parts] });
    expect(h.order).toEqual(["received 2", "list 2", "changed Degraded", "applied 2"]);
  });

  it("drops a part received before the ack", async () => {
    const h = harness();
    await startConnected(h);
    h.session.openDataHall(hallA);
    h.update(0, vmHealth(hallA, "Critical"));
    h.ack(0, [hallA]);
    at(h.halls, 0).response.resolve(fetched(layoutAndState(hallA)));
    await flush();
    expect(h.loaded).toEqual([{ id: hallA, cause: "open", vm: "Healthy" }]);
  });

  it("matches acks first in, first out under rapid switching", async () => {
    const h = harness();
    await startConnected(h);
    h.session.openDataHall(hallA);
    h.session.openDataHall(hallB);
    expect(at(h.sockets, 0).sent).toEqual([[], [hallA], [hallB]]);

    // The ack of the [A] message does not gate the open of B.
    h.ack(0, [hallA]);
    expect(h.halls).toHaveLength(0);
    h.ack(0, [hallB]);
    expect(h.halls.map((r) => r.id)).toEqual([hallB]);
  });

  it("discards a fetched Layout and state whose Data_Hall is no longer current", async () => {
    const h = harness();
    await startConnected(h);
    h.session.openDataHall(hallA);
    h.ack(0, [hallA]);
    h.session.openDataHall(hallB);
    h.ack(0, [hallB]);
    expect(h.halls.map((r) => r.id)).toEqual([hallA, hallB]);

    at(h.halls, 0).response.resolve(fetched(layoutAndState(hallA)));
    await flush();
    expect(h.loaded).toEqual([]);
    at(h.halls, 1).response.resolve(fetched(layoutAndState(hallB)));
    await flush();
    expect(h.loaded).toEqual([{ id: hallB, cause: "open", vm: "Healthy" }]);
    expect(h.session.displayedState()?.dataHallId).toBe(hallB);
  });

  it("closes a Data_Hall whose Layout and state answers 404, and retries other failures", async () => {
    const h = harness();
    await startConnected(h);
    h.session.openDataHall(hallA);
    h.ack(0, [hallA]);
    at(h.halls, 0).response.reject(new BackendHttpError(404, layoutAndStatePath(hallA)));
    await flush();
    expect(h.removed).toEqual([{ dataHall: hallA, summary: summary(hallA) }]);
    expect(h.session.currentDataHall()).toBeUndefined();
    expect(at(h.sockets, 0).sent.at(-1)).toEqual([]);
    expect(h.pendingTimers()).toHaveLength(0);

    h.session.openDataHall(hallB);
    h.ack(0, []);
    h.ack(0, [hallB]);
    at(h.halls, 1).response.reject(new BackendHttpError(503, layoutAndStatePath(hallB)));
    await flush();
    expect(h.removed).toHaveLength(1);
    const retry = at(h.pendingTimers(), 0, "retry timer");
    retry.run();
    expect(h.halls.map((r) => r.id)).toEqual([hallA, hallB, hallB]);
    at(h.halls, 2).response.resolve(fetched(layoutAndState(hallB)));
    await flush();
    expect(h.loaded).toEqual([{ id: hallB, cause: "open", vm: "Healthy" }]);
  });
});

describe("reconnection", () => {
  it("backs off up to 30 s per failed attempt and resets on a successful handshake", async () => {
    const h = harness(() => 1 - Number.EPSILON);
    h.session.start();
    const delays: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      h.lose(i);
      const timer = at(h.scheduled, h.scheduled.length - 1, "reconnect timer");
      delays.push(timer.ms);
      timer.run();
    }
    expect(delays).toEqual([499, 999, 1_999, 3_999, 7_999, 15_999, 29_999, 29_999, 29_999, 29_999]);
    expect(Math.max(...delays)).toBeLessThanOrEqual(30_000);
    expect(h.statuses).toEqual(["disconnected"]);

    h.ack(10, []);
    at(h.lists, 0).resolve(fetched(listOf(hallA)));
    await flush();
    expect(h.statuses).toEqual(["disconnected", "connected"]);
    h.lose(10);
    expect(h.scheduled.at(-1)?.ms).toBe(499);
  });

  it("clears the banner only after the list and the Layout and state are reloaded", async () => {
    const h = harness();
    await startConnected(h);
    await openLoaded(h, hallA);
    const shown = h.session.displayedState();

    h.lose(0);
    expect(h.statuses).toEqual(["connected", "disconnected"]);
    at(h.scheduled, h.scheduled.length - 1).run();
    expect(at(h.sockets, 1).sent).toEqual([[hallA]]);
    expect(h.lists).toHaveLength(1);

    h.ack(1, [hallA]);
    expect(h.lists).toHaveLength(2);
    expect(h.halls).toHaveLength(1);
    h.update(1, vmHealth(hallA, "Critical"));

    // A failed list reload is retried while the last displayed state stays shown.
    at(h.lists, 1).reject(new Error("network"));
    await flush();
    expect(h.session.displayedState()).toBe(shown);
    at(h.pendingTimers(), 0, "list retry timer").run();
    at(h.lists, 2).resolve(fetched(listOf(hallA, hallB)));
    await flush();
    expect(h.halls).toHaveLength(2);
    expect(h.statuses.at(-1)).toBe("disconnected");

    at(h.halls, 1).response.resolve(fetched(layoutAndState(hallA)));
    await flush();
    expect(h.loaded.at(-1)).toEqual({ id: hallA, cause: "reload", vm: "Critical" });
    expect(h.statuses).toEqual(["connected", "disconnected", "connected"]);
  });

  it("closes a current Data_Hall that the reloaded list no longer holds, without a reload", async () => {
    const h = harness();
    await startConnected(h);
    await openLoaded(h, hallA);

    h.lose(0);
    at(h.scheduled, h.scheduled.length - 1).run();
    h.ack(1, [hallA]);
    at(h.lists, 1).resolve(fetched(listOf(hallB)));
    await flush();

    expect(h.halls).toHaveLength(1);
    expect(h.removed).toEqual([{ dataHall: hallA, summary: summary(hallA) }]);
    expect(h.session.currentDataHall()).toBeUndefined();
    expect(h.session.displayedState()).toBeUndefined();
    expect(at(h.sockets, 1).sent).toEqual([[hallA], []]);
    expect(h.statuses.at(-1)).toBe("connected");
  });
});
