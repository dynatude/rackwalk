// Unit tests of the per-client projection of a State_Sync update (design choice 7; Req 8.12 to
// 8.14). Property 35 (task 9.10) covers the projection over generated updates.
import type {
  AssociationRel,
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
import { projectUpdate } from "./project.js";

const CONNECTION = "conn-1" as ConnectionId;
const OPEN = "conn-1:region-1" as DataHallId;
const CLOSED = "conn-1:region-2" as DataHallId;
const QUIET = "conn-1:region-3" as DataHallId;

const relationship: AssociationRel = {
  associationKind: "Hosting_Association" as KindName,
  keys: ["conn-1:v1" as EntityKey, "conn-1:h1" as EntityKey],
};

const listPart: DataHallListPart = {
  kind: "data-hall-list",
  added: [],
  removed: [],
  changed: [
    {
      id: CLOSED,
      regionName: "region-2",
      connectionId: CONNECTION,
      connectionName: "Lab",
      health: "Critical",
    },
  ],
};

function hallPart(dataHall: DataHallId, withHealth: boolean): HallPart {
  return {
    kind: "hall",
    dataHall,
    changes: [
      { change: "entity-removed", key: "conn-1:v9" as EntityKey },
      {
        change: "equipment-health",
        entityKey: "conn-1:v1" as EntityKey,
        health: { state: "Critical", reason: { inputs: [] } },
      },
      ...(withHealth
        ? [
            {
              change: "data-hall-health" as const,
              health: {
                state: "Critical" as const,
                reason: { inputs: [], determinedBy: "conn-1:v1" as EntityKey },
              },
            },
          ]
        : []),
      {
        change: "connection-status",
        status: {
          lastSuccessfulRefresh: 1,
          refreshInterval: 30_000,
          readRequestsFailing: false,
          unavailable: false,
        },
      },
    ],
    associations: { added: [relationship], removed: [] },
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

const update: StateSyncUpdate = {
  connectionId: CONNECTION,
  parts: [
    listPart,
    hallPart(OPEN, true),
    hallPart(CLOSED, true),
    hallPart(QUIET, false),
    criticalPart(OPEN),
    criticalPart(CLOSED),
  ],
};

describe("projectUpdate", () => {
  it("keeps every part of an open Data_Hall and the Data_Hall list (Req 8.12)", () => {
    const projected = projectUpdate(update, new Set([OPEN, CLOSED, QUIET]));
    expect(projected).toEqual(update);
  });

  it("keeps only the Health_State of a closed Data_Hall and every Critical change (Req 8.13, 8.14)", () => {
    const projected = projectUpdate(update, new Set([OPEN]));
    const closedHealth = hallPart(CLOSED, true).changes.find(
      ({ change }) => change === "data-hall-health",
    );
    expect(projected).toEqual({
      connectionId: CONNECTION,
      parts: [
        listPart,
        hallPart(OPEN, true),
        {
          kind: "hall",
          dataHall: CLOSED,
          changes: [closedHealth],
          associations: { added: [], removed: [] },
        },
        criticalPart(OPEN),
        criticalPart(CLOSED),
      ],
    });
  });

  it("sends a client without open Data_Halls the list, the hall Health_States, and Critical changes", () => {
    const projected = projectUpdate(update, new Set());
    expect(projected.parts.map((part) => part.kind)).toEqual([
      "data-hall-list",
      "hall",
      "hall",
      "critical-equipment",
      "critical-equipment",
    ]);
    for (const part of projected.parts) {
      if (part.kind === "hall") {
        expect(part.changes.map(({ change }) => change)).toEqual(["data-hall-health"]);
        expect(part.associations).toEqual({ added: [], removed: [] });
      }
    }
  });

  it("leaves the update unchanged and gives empty parts where nothing concerns the client", () => {
    const quiet: StateSyncUpdate = { connectionId: CONNECTION, parts: [hallPart(QUIET, false)] };
    const copy = structuredClone(quiet);
    expect(projectUpdate(quiet, new Set([OPEN]))).toEqual({ connectionId: CONNECTION, parts: [] });
    expect(quiet).toEqual(copy);
  });
});
