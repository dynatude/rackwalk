// Unit tests of the update hub (tasks.md, task 14.3; design choice 7; Req 7.2, 8.9, 8.12 to
// 8.14), with fake clients that record what they receive. Task 14.5 tests the hub over real
// sockets.
import type {
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  DataHallListPart,
  EntityKey,
  HallPart,
  KindName,
  RackId,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  currentDataHallsOf,
  type HubClient,
  type HubProblem,
  SEND_FAILED_CLOSE_CODE,
  SLOW_CLIENT_CLOSE_CODE,
  UpdateHub,
} from "./hub.js";
import { projectUpdate } from "./project.js";
import type { WorldState } from "./world-state.js";

const CONNECTION = "conn-1" as ConnectionId;
const A = "conn-1:region-a" as DataHallId;
const B = "conn-1:region-b" as DataHallId;
const C = "conn-1:region-c" as DataHallId;
const UNKNOWN = "conn-1:region-gone" as DataHallId;
const CURRENT = new Set([A, B, C]);

class FakeClient implements HubClient {
  readonly received: string[] = [];
  readonly closed: { code: number; reason: string }[] = [];
  bufferedAmount = 0;
  failSend = false;

  send(message: string): void {
    if (this.failSend) {
      throw new Error("socket broke");
    }
    this.received.push(message);
  }

  close(code: number, reason: string): void {
    this.closed.push({ code, reason });
  }

  /** The updates received, parsed. */
  get updates(): StateSyncUpdate[] {
    return this.received.map((message) => JSON.parse(message) as StateSyncUpdate);
  }
}

function hallPart(dataHall: DataHallId, withHealth: boolean): HallPart {
  return {
    kind: "hall",
    dataHall,
    changes: [
      { change: "entity-removed", key: `${dataHall}-vm` as EntityKey },
      ...(withHealth
        ? [
            {
              change: "data-hall-health" as const,
              health: { state: "Degraded" as const, reason: { inputs: [] } },
            },
          ]
        : []),
    ],
    associations: { added: [], removed: [] },
  };
}

function criticalPart(dataHall: DataHallId): CriticalEquipmentPart {
  return {
    kind: "critical-equipment",
    dataHall,
    equipmentKind: "VM_Server" as KindName,
    entityName: "web-1",
    rack: `${dataHall}/row-1/rack-1` as RackId,
    reason: { inputs: [] },
  };
}

function listPart(removed: DataHallId[] = []): DataHallListPart {
  return { kind: "data-hall-list", added: [], removed, changed: [] };
}

const update = (...parts: StateSyncUpdate["parts"]): StateSyncUpdate => ({
  connectionId: CONNECTION,
  parts,
});

interface Setup {
  readonly hub: UpdateHub;
  readonly serialized: StateSyncUpdate[];
  readonly problems: HubProblem[];
}

function setup(maxBufferedBytes?: number): Setup {
  const serialized: StateSyncUpdate[] = [];
  const problems: HubProblem[] = [];
  const hub = new UpdateHub({
    isDataHall: (dataHall) => CURRENT.has(dataHall),
    ...(maxBufferedBytes === undefined ? {} : { maxBufferedBytes }),
    serialize: (projected) => {
      serialized.push(projected);
      return JSON.stringify(projected);
    },
    onProblem: (problem) => problems.push(problem),
  });
  return { hub, serialized, problems };
}

function connect(hub: UpdateHub, open: DataHallId[]): FakeClient {
  const client = new FakeClient();
  hub.register(client, "administrator");
  hub.setOpenDataHalls(client, open);
  return client;
}

describe("UpdateHub", () => {
  const mixed = update(listPart(), hallPart(A, true), hallPart(B, false), criticalPart(B));

  it("sends each client its projection of the update (Req 8.12 to 8.14)", () => {
    const { hub } = setup();
    const openA = connect(hub, [A]);
    const openB = connect(hub, [B]);
    const none = connect(hub, []);
    hub.publish(mixed);
    expect(openA.updates).toEqual([projectUpdate(mixed, new Set([A]), "administrator")]);
    expect(openB.updates).toEqual([projectUpdate(mixed, new Set([B]), "administrator")]);
    expect(none.updates).toEqual([projectUpdate(mixed, new Set(), "administrator")]);
    // The client without open Data_Halls gets the list, A's Health_State, and B's Critical change.
    expect(none.updates[0]?.parts.map(({ kind }) => kind)).toEqual([
      "data-hall-list",
      "hall",
      "critical-equipment",
    ]);
  });

  it("serializes each distinct projection once and sends the same text to its group", () => {
    const { hub, serialized } = setup();
    // C has no part in the update, so [A] and [A, C] share a projection, as do [] and [C].
    const group1 = [connect(hub, [A]), connect(hub, [A, C]), connect(hub, [C, A, A])];
    const group2 = [connect(hub, [B])];
    const group3 = [connect(hub, []), connect(hub, [C])];
    const group4 = [connect(hub, [B, A]), connect(hub, [A, B, C])];
    hub.publish(mixed);
    expect(serialized).toHaveLength(4);
    for (const group of [group1, group2, group3, group4]) {
      const [first, ...rest] = group;
      expect(first?.received).toHaveLength(1);
      for (const client of rest) {
        expect(client.received).toEqual(first?.received);
      }
    }
    expect(group4[0]?.updates).toEqual([mixed]);
  });

  it("sends nothing, and serializes nothing, where nothing of the update concerns a client", () => {
    const { hub, serialized } = setup();
    const openA = connect(hub, [A]);
    const openB = connect(hub, [B]);
    hub.publish(update(hallPart(A, false)));
    expect(openA.updates).toEqual([update(hallPart(A, false))]);
    expect(openB.received).toEqual([]);
    expect(serialized).toHaveLength(1);
  });

  it("sends every Data_Hall list change to every client (Req 8.9, 8.12)", () => {
    const { hub } = setup();
    const clients = [connect(hub, [A]), connect(hub, [B, C]), connect(hub, [])];
    const listOnly = update({
      kind: "data-hall-list",
      added: [],
      removed: [],
      changed: [
        {
          id: A,
          regionName: "region-a",
          connectionId: CONNECTION,
          connectionName: "Lab",
          health: "Healthy",
        },
      ],
    });
    hub.publish(listOnly);
    for (const client of clients) {
      expect(client.updates).toEqual([listOnly]);
    }
  });

  it("is the update sink of the State_Sync", () => {
    const { hub } = setup();
    const openA = connect(hub, [A]);
    hub.sink({ step: "full-refresh", update: mixed, state: {} as WorldState });
    expect(openA.updates).toEqual([projectUpdate(mixed, new Set([A]), "administrator")]);
  });

  describe("open Data_Halls", () => {
    it("starts a registered client with none and replaces the set with each message", () => {
      const { hub } = setup();
      const client = new FakeClient();
      hub.register(client, "administrator");
      expect(hub.openDataHalls(client)).toEqual(new Set());
      expect(hub.setOpenDataHalls(client, [A, B, A])).toBe(true);
      expect(hub.openDataHalls(client)).toEqual(new Set([A, B]));
      hub.setOpenDataHalls(client, [C]);
      expect(hub.openDataHalls(client)).toEqual(new Set([C]));
      hub.setOpenDataHalls(client, []);
      expect(hub.openDataHalls(client)).toEqual(new Set());
    });

    it("opens nothing for an identifier of no current Data_Hall", () => {
      const { hub } = setup();
      const client = connect(hub, [UNKNOWN, A]);
      expect(hub.openDataHalls(client)).toEqual(new Set([A]));
      const gone = update(hallPart(UNKNOWN, false));
      hub.publish(gone);
      expect(client.received).toEqual([]);
    });

    it("closes, for every client, a Data_Hall that the update removes from the list", () => {
      const { hub } = setup();
      const first = connect(hub, [A, B]);
      const second = connect(hub, [A]);
      hub.publish(update(listPart([A])));
      expect(hub.openDataHalls(first)).toEqual(new Set([B]));
      expect(hub.openDataHalls(second)).toEqual(new Set());
      hub.publish(update(hallPart(A, false)));
      expect(first.received).toHaveLength(1);
      expect(second.received).toHaveLength(1);
    });

    it("ignores the open Data_Halls of a client that is not registered", () => {
      const { hub } = setup();
      const client = connect(hub, [A]);
      hub.unregister(client);
      hub.unregister(client);
      expect(hub.setOpenDataHalls(client, [B])).toBe(false);
      expect(hub.openDataHalls(client)).toBeUndefined();
      expect(hub.clientCount).toBe(0);
      hub.publish(mixed);
      expect(client.received).toEqual([]);
    });
  });

  describe("slow and failing clients (Req 7.2)", () => {
    it("closes and removes a client whose queue exceeds the limit, and serves the others", () => {
      const { hub, problems } = setup(1_000);
      const slow = connect(hub, [A]);
      const atLimit = connect(hub, [A]);
      const other = connect(hub, [B]);
      slow.bufferedAmount = 1_001;
      atLimit.bufferedAmount = 1_000;
      hub.publish(mixed);
      expect(slow.received).toEqual([]);
      expect(slow.closed).toEqual([{ code: SLOW_CLIENT_CLOSE_CODE, reason: expect.any(String) }]);
      expect(atLimit.received).toHaveLength(1);
      expect(other.received).toHaveLength(1);
      expect(hub.openDataHalls(slow)).toBeUndefined();
      expect(hub.clientCount).toBe(2);
      expect(problems).toEqual([
        { kind: "slow-client-closed", bufferedAmount: 1_001, problem: expect.any(String) },
      ]);
      hub.publish(mixed);
      expect(slow.received).toEqual([]);
      expect(slow.closed).toHaveLength(1);
    });

    it("sends an update larger than the limit to a client whose queue is empty", () => {
      const { hub, problems } = setup(10);
      const client = connect(hub, [A]);
      hub.publish(mixed);
      expect(client.received).toHaveLength(1);
      expect(problems).toEqual([]);
    });

    it("leaves out a client whose send throws, without affecting the others", () => {
      const { hub, problems } = setup();
      const broken = connect(hub, [A]);
      const sameGroup = connect(hub, [A]);
      broken.failSend = true;
      broken.close = () => {
        throw new Error("already closed");
      };
      hub.publish(mixed);
      expect(sameGroup.updates).toEqual([projectUpdate(mixed, new Set([A]), "administrator")]);
      expect(hub.openDataHalls(broken)).toBeUndefined();
      expect(problems).toEqual([{ kind: "send-failed", problem: expect.any(String) }]);
      expect(problems[0]?.problem).not.toContain("socket broke");
    });

    it("closes a failing client with the send-failed code", () => {
      const { hub } = setup();
      const broken = connect(hub, [A]);
      broken.failSend = true;
      hub.publish(mixed);
      expect(broken.closed).toEqual([{ code: SEND_FAILED_CLOSE_CODE, reason: expect.any(String) }]);
    });
  });

  describe("views (access-and-audit design choice 9, Req 2.6)", () => {
    const UNAVAILABLE_ERROR = "Authentication failed for the secret RACKWALK_LAB_KEY.";
    const statusPart: HallPart = {
      kind: "hall",
      dataHall: A,
      changes: [
        {
          change: "connection-status",
          status: {
            lastSuccessfulRefresh: null,
            refreshInterval: 30_000,
            readRequestsFailing: true,
            unavailable: true,
            unavailableError: UNAVAILABLE_ERROR,
          },
        },
      ],
      associations: { added: [], removed: [] },
    };

    function connectAs(hub: UpdateHub, view: "member" | "administrator", open: DataHallId[]) {
      const client = new FakeClient();
      hub.register(client, view);
      hub.setOpenDataHalls(client, open);
      return client;
    }

    it("puts a Member and an Administrator with the same open Data_Halls in two groups", () => {
      const { hub, serialized } = setup();
      const members = [connectAs(hub, "member", [A]), connectAs(hub, "member", [A, C])];
      const administrators = [
        connectAs(hub, "administrator", [A]),
        connectAs(hub, "administrator", [C, A]),
      ];
      const withError = update(listPart(), statusPart);
      hub.publish(withError);

      expect(serialized).toHaveLength(2);
      const member = projectUpdate(withError, new Set([A]), "member");
      const administrator = projectUpdate(withError, new Set([A]), "administrator");
      for (const client of members) {
        expect(client.updates).toEqual([member]);
        expect(client.received[0]).not.toContain(UNAVAILABLE_ERROR);
      }
      for (const client of administrators) {
        expect(client.updates).toEqual([administrator]);
        expect(client.received[0]).toContain(UNAVAILABLE_ERROR);
      }
    });

    it("keeps the two views apart while no status carries an error", () => {
      const { hub, serialized } = setup();
      const member = connectAs(hub, "member", [A]);
      const administrator = connectAs(hub, "administrator", [A]);
      hub.publish(mixed);
      expect(serialized).toHaveLength(2);
      expect(member.received).toEqual(administrator.received);
    });

    it("keeps the view of a client that registers again", () => {
      const { hub } = setup();
      const client = connectAs(hub, "member", [A]);
      hub.register(client, "administrator");
      hub.publish(update(statusPart));
      expect(client.received[0]).not.toContain(UNAVAILABLE_ERROR);
    });
  });

  it("rejects a limit that is not a positive integer", () => {
    for (const maxBufferedBytes of [0, -1, 1.5, Number.NaN]) {
      expect(() => new UpdateHub({ isDataHall: () => true, maxBufferedBytes })).toThrow(RangeError);
    }
  });
});

describe("currentDataHallsOf", () => {
  it("accepts the Data_Halls of the Layout of every Cloud_Connection, read at each call", () => {
    const other = "conn-2" as ConnectionId;
    const halls = new Map<ConnectionId, DataHallId[]>([
      [CONNECTION, [A]],
      [other, []],
    ]);
    const sync = {
      connectionIds: [CONNECTION, other],
      state: (connectionId: ConnectionId) =>
        ({
          layout: { dataHalls: (halls.get(connectionId) ?? []).map((id) => ({ id })) },
        }) as unknown as WorldState,
    };
    const isDataHall = currentDataHallsOf(sync);
    expect(isDataHall(A)).toBe(true);
    expect(isDataHall(B)).toBe(false);
    halls.set(other, ["conn-2:region-b" as DataHallId]);
    expect(isDataHall("conn-2:region-b" as DataHallId)).toBe(true);
  });
});
