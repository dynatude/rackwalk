import type {
  ActivityReadFailed,
  ConnectionId,
  KindName,
  LayoutEntrySkipped,
  LayoutRePlaced,
  ProviderId,
  RecordedProblem,
  UnmatchedHealthSignals,
} from "@rackwalk/contract";
import { describe, expect, expectTypeOf, it } from "vitest";
import { dataHallId, entityKey } from "../core/keys.js";
import type { InventoryService } from "../inventory/inventory-service.js";
import type { StoredLayoutProblem } from "../storage/storage.js";
import type { StateSync, StateSyncProblem } from "../sync/state-sync.js";
import {
  type AdministratorRecord,
  collectRecords,
  type RecordSources,
  type RecordsWorldState,
} from "./records.js";

const A = "conn-a" as ConnectionId;
const B = "conn-b" as ConnectionId;
const GONE = "conn-gone" as ConnectionId;

const authError: RecordedProblem = {
  kind: "connection-error",
  connectionId: A,
  cause: "secret-reference",
  secretReference: { env: "RACKWALK_A_KEY" },
  problem: "The Secret_Reference env RACKWALK_A_KEY cannot be read",
};
const superseded: RecordedProblem = {
  kind: "topology-entry-superseded",
  connectionId: A,
  dataHall: dataHallId(A, "eu-west-1"),
  entryCategory: "entity",
  key: entityKey(A, "sw-1" as ProviderId),
  problem: "The entry for sw-1 is superseded by the reported entity",
};
const unmatched: UnmatchedHealthSignals = {
  kind: "unmatched-health-signals",
  connectionId: A,
  itemKey: entityKey(A, "vm-1" as ProviderId),
  itemKind: "vm" as KindName,
  values: [],
  problem: "No Health_Rule matches the Health_Signals of vm-1",
};
const skipped: LayoutEntrySkipped = {
  kind: "layout-entry-skipped",
  connectionId: A,
  dataHall: dataHallId(A, "eu-west-1"),
  entityKey: entityKey(A, "vm-2" as ProviderId),
  entry: {
    providerId: "vm-2" as ProviderId,
    equipmentKind: "vm-server" as KindName,
    rowPosition: 1,
    rackPosition: 1,
    firstSlot: 99,
  },
  reason: "slots-beyond-rack",
  problem: "The entry for vm-2 lies beyond its Rack",
};
const storedA: StoredLayoutProblem = {
  kind: "stored-layout-unreadable",
  connectionId: A,
  dataHall: dataHallId(A, "eu-west-1"),
  reason: "unparsable-json",
  problem: "The stored Layout of eu-west-1 is not JSON",
};
const storedGone: StoredLayoutProblem = {
  ...storedA,
  connectionId: GONE,
  dataHall: dataHallId(GONE, "us-east-1"),
};
const notStored: StateSyncProblem = {
  kind: "layout-not-stored",
  connectionId: A,
  dataHall: dataHallId(A, "eu-west-1"),
  problem: "The Layout of eu-west-1 could not be stored",
};

const rePlaced: LayoutRePlaced = {
  kind: "layout-re-placed",
  connectionId: A,
  dataHall: dataHallId(A, "eu-west-1"),
  moved: 2,
  problem: "The stored Layout of eu-west-1 was placed again from the middle of each Rack",
};

/** A WorldState whose own copies of the Inventory_Service's problems must not be read again. */
const worldA: RecordsWorldState & { problems: { connectionErrors: RecordedProblem[] } } = {
  health: { unmatched: [unmatched] },
  problems: { layout: [skipped], rePlaced: [rePlaced], connectionErrors: [authError] },
};

function sources(overrides: Partial<RecordSources> = {}): RecordSources {
  return {
    connections: [
      { id: A, name: "Alpha" },
      { id: B, name: "Beta" },
    ],
    inventory: {
      recordedProblems: (id) => (id === A ? [authError, superseded] : []),
    },
    stateSync: {
      state: (id) => (id === A ? worldA : undefined),
      recordedProblems: (id) => (id === A ? [notStored] : []),
    },
    storedLayoutProblems: [storedA],
    ...overrides,
  };
}

describe("collectRecords", () => {
  it("gathers every source of a Cloud_Connection once, in source order", () => {
    const result = collectRecords(sources());
    const expected: AdministratorRecord[] = [
      { source: "inventory", problem: authError },
      { source: "inventory", problem: superseded },
      { source: "health", problem: unmatched },
      { source: "layout", problem: skipped },
      { source: "re-placed", problem: rePlaced },
      { source: "stored-layout", problem: storedA },
      { source: "state-sync", problem: notStored },
    ];
    expect(result.byConnection).toEqual([
      { connectionId: A, connectionName: "Alpha", records: expected },
      { connectionId: B, connectionName: "Beta", records: [] },
    ]);
  });

  it("keeps a stored-Layout problem of a Cloud_Connection that is no longer listed", () => {
    const result = collectRecords(sources({ storedLayoutProblems: [storedA, storedGone] }));
    expect(result.byConnection.map((group) => group.connectionId)).toEqual([A, B, GONE]);
    expect(result.byConnection[2]).toEqual({
      connectionId: GONE,
      connectionName: GONE,
      records: [{ source: "stored-layout", problem: storedGone }],
    });
  });

  it("lists the failed activity reads after the Inventory_Service's problems (hall-polish Req 26.13)", () => {
    const failed: ActivityReadFailed = {
      kind: "activity-read-failed",
      connectionId: A,
      outcome: "provider-error",
      failures: 2,
      at: 5_000,
      problem: "A read of the Activity_Values failed with a provider error: 503",
    };
    const result = collectRecords(
      sources({
        inventory: {
          recordedProblems: (id) => (id === A ? [authError] : []),
          activityProblems: (id) => (id === A ? [failed] : []),
        },
      }),
    );
    expect(result.byConnection[0]?.records.slice(0, 3)).toEqual([
      { source: "inventory", problem: authError },
      { source: "activity", problem: failed },
      { source: "health", problem: unmatched },
    ]);
  });

  it("lists a Cloud_Connection named twice only once", () => {
    const result = collectRecords(
      sources({
        connections: [
          { id: A, name: "Alpha" },
          { id: A, name: "Alpha" },
        ],
      }),
    );
    expect(result.byConnection).toHaveLength(1);
  });

  it("reads the running Inventory_Service and State_Sync as they are", () => {
    expectTypeOf<InventoryService>().toMatchTypeOf<RecordSources["inventory"]>();
    expectTypeOf<StateSync>().toMatchTypeOf<RecordSources["stateSync"]>();
  });
});
