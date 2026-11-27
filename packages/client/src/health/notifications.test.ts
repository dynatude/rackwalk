import type {
  ConnectionId,
  CriticalEquipmentPart,
  DataHallId,
  DataHallSummary,
  EntityKey,
  HallPart,
  KindName,
  RackId,
  StateSyncPart,
  StateSyncUpdate,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fromDataHallListResponse } from "../state/data-hall-list.js";
import { CRITICAL_GROUP_LIMIT, criticalNotifications, dataHallLabel } from "./notifications.js";

const CONNECTION = "c1" as ConnectionId;
const EAST = "c1:east" as DataHallId;
const WEST = "c1:west" as DataHallId;
const UNLISTED = "c1:new" as DataHallId;

function summary(id: DataHallId, regionName: string): DataHallSummary {
  return { id, regionName, connectionId: CONNECTION, connectionName: "Lab", health: "Critical" };
}

const list = fromDataHallListResponse({
  dataHalls: [summary(EAST, "us-east-1"), summary(WEST, "us-west-2")],
  extensions: [],
});

function critical(index: number, dataHall: DataHallId = EAST): CriticalEquipmentPart {
  return {
    kind: "critical-equipment",
    dataHall,
    equipmentKind: "VM_Server" as KindName,
    entityName: `vm-${index}`,
    rack: `rack-${index % 3}` as RackId,
    reason: { inputs: [] },
  };
}

const hallPart: HallPart = {
  kind: "hall",
  dataHall: EAST,
  changes: [{ change: "data-hall-health", health: { state: "Critical", reason: { inputs: [] } } }],
  associations: { added: [], removed: [] },
};

function update(parts: StateSyncPart[]): StateSyncUpdate {
  return { connectionId: CONNECTION, parts };
}

function criticalParts(count: number): CriticalEquipmentPart[] {
  return Array.from({ length: count }, (_, index) => critical(index, index % 2 ? WEST : EAST));
}

describe("criticalNotifications", () => {
  it("gives no notification for an update without critical-equipment parts", () => {
    const parts: StateSyncPart[] = [
      { kind: "data-hall-list", added: [], removed: [], changed: [] },
      hallPart,
    ];
    expect(criticalNotifications(update(parts), list)).toEqual([]);
  });

  it("names the Equipment_Kind, entity, Data_Hall, Rack, and reason of one part", () => {
    const part: CriticalEquipmentPart = {
      ...critical(1, WEST),
      reason: { inputs: [{ itemKey: "vm:1" as EntityKey, signal: "status", value: "impaired" }] },
    };
    const [notification, ...rest] = criticalNotifications(update([hallPart, part]), list);
    expect(rest).toEqual([]);
    expect(notification).toEqual({
      kind: "critical-equipment",
      id: expect.any(String),
      connectionId: CONNECTION,
      equipmentKind: "VM_Server",
      entityName: "vm-1",
      dataHall: { id: WEST, listed: true, regionName: "us-west-2", connectionName: "Lab" },
      rack: "rack-1",
      reason: part.reason,
    });
  });

  it(`gives one notification per part, in part order, at ${CRITICAL_GROUP_LIMIT} parts`, () => {
    const parts = criticalParts(CRITICAL_GROUP_LIMIT);
    const notifications = criticalNotifications(update([hallPart, ...parts]), list);
    expect(notifications).toHaveLength(CRITICAL_GROUP_LIMIT);
    expect(notifications.map((n) => n.kind === "critical-equipment" && n.entityName)).toEqual(
      parts.map(({ entityName }) => entityName),
    );
    expect(new Set(notifications.map(({ id }) => id)).size).toBe(CRITICAL_GROUP_LIMIT);
  });

  it(`gives one grouped notification with the count and the Data_Halls above ${CRITICAL_GROUP_LIMIT}`, () => {
    const parts = criticalParts(CRITICAL_GROUP_LIMIT + 1);
    const notifications = criticalNotifications(update([...parts, hallPart]), list);
    expect(notifications).toEqual([
      {
        kind: "critical-group",
        id: expect.any(String),
        connectionId: CONNECTION,
        count: CRITICAL_GROUP_LIMIT + 1,
        dataHalls: [
          { id: EAST, listed: true, regionName: "us-east-1", connectionName: "Lab" },
          { id: WEST, listed: true, regionName: "us-west-2", connectionName: "Lab" },
        ],
      },
    ]);
  });

  it("names a Data_Hall that the list does not hold by its identifier", () => {
    const [single] = criticalNotifications(update([critical(0, UNLISTED)]), list);
    expect(single?.kind === "critical-equipment" && single.dataHall).toEqual({
      id: UNLISTED,
      listed: false,
    });
    expect(single?.kind === "critical-equipment" && dataHallLabel(single.dataHall)).toBe(UNLISTED);

    const grouped = criticalNotifications(
      update([...criticalParts(CRITICAL_GROUP_LIMIT), critical(99, UNLISTED)]),
      list,
    );
    expect(
      grouped[0]?.kind === "critical-group" && grouped[0].dataHalls.map(dataHallLabel),
    ).toEqual(["us-east-1 (Lab)", "us-west-2 (Lab)", UNLISTED]);
  });

  it("gives the same ids for the same update and sequence, and others for another sequence", () => {
    const given = update(criticalParts(3));
    const ids = (sequence: number) =>
      criticalNotifications(given, list, sequence).map(({ id }) => id);
    expect(ids(4)).toEqual(ids(4));
    expect(ids(5).some((id) => ids(4).includes(id))).toBe(false);
  });
});
