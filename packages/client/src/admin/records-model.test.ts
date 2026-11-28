// Unit tests of the RecordsPanel model (administration tasks.md, task 14.4; design choice 15).
import type {
  AdminRecordsResponse,
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  ProviderId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  fieldLabel,
  fieldValue,
  groupHeading,
  loadedAnnouncement,
  recordGroups,
  recordRow,
} from "./records-model.js";

const LAB = "lab" as ConnectionId;

describe("fieldLabel and fieldValue", () => {
  it("turns field names into labels", () => {
    expect(fieldLabel("componentKey")).toBe("Component key");
    expect(fieldLabel("dataHall")).toBe("Data hall");
    expect(fieldLabel("reason")).toBe("Reason");
  });

  it("formats scalars, scalar lists, scalar objects, and other JSON", () => {
    expect(fieldValue("lab:port-1")).toBe("lab:port-1");
    expect(fieldValue(3)).toBe("3");
    expect(fieldValue(["lab:a", "lab:b"])).toBe("lab:a, lab:b");
    expect(fieldValue([])).toBe("");
    expect(fieldValue({ env: "LAB_KEY" })).toBe("env: LAB_KEY");
    expect(fieldValue([{ itemKey: "lab:vm-1", signal: "status", value: "odd" }])).toBe(
      '[{"itemKey":"lab:vm-1","signal":"status","value":"odd"}]',
    );
  });
});

describe("recordRow", () => {
  it("shows the source by its component, the kind, the problem text, and every other field", () => {
    const row = recordRow({
      source: "inventory",
      problem: {
        kind: "component-skipped",
        connectionId: LAB,
        problem: "The Component names no entity.",
        componentKey: "lab:port-9" as ComponentKey,
        componentKind: "Network_Port" as KindName,
        entityKeys: [],
        reason: "no-entity",
      },
    });
    expect(row).toEqual({
      source: "Inventory_Service",
      kind: "component-skipped",
      problem: "The Component names no entity.",
      fields: [
        { label: "Component key", value: "lab:port-9" },
        { label: "Component kind", value: "Network_Port" },
        { label: "Entity keys", value: "" },
        { label: "Reason", value: "no-entity" },
      ],
    });
  });

  it("shows a record of a source and kind that the client does not know", () => {
    expect(
      recordRow({ source: "future", problem: { kind: "new-kind", problem: "Text.", extra: 1 } }),
    ).toEqual({
      source: "future",
      kind: "new-kind",
      problem: "Text.",
      fields: [{ label: "Extra", value: "1" }],
    });
    expect(recordRow(null)).toEqual({
      source: "unknown",
      kind: "unknown",
      problem: "",
      fields: [],
    });
  });
});

describe("recordGroups", () => {
  it("keeps the backend's order and the records of each Cloud_Connection", () => {
    const response: AdminRecordsResponse = {
      byConnection: [
        { connectionId: LAB, connectionName: "Lab", records: [] },
        {
          connectionId: "prod" as ConnectionId,
          connectionName: "Production",
          records: [
            {
              source: "layout",
              problem: {
                kind: "layout-identifier-unmatched",
                connectionId: "prod" as ConnectionId,
                problem: "No entity has the provider identifier.",
                dataHall: "prod:eu-1" as DataHallId,
                entry: {
                  providerId: "i-9" as ProviderId,
                  equipmentKind: "VM_Server" as KindName,
                  rowPosition: 1,
                  rackPosition: 2,
                  firstSlot: 3,
                },
              },
            },
            {
              source: "stored-layout",
              problem: {
                kind: "read-failed",
                connectionId: "prod" as ConnectionId,
                problem: "The stored Layout could not be read.",
              },
            },
          ],
        },
      ],
    };
    const groups = recordGroups(response);
    expect(groups.map((group) => [groupHeading(group), group.records.length])).toEqual([
      ["Lab (lab)", 0],
      ["Production (prod)", 2],
    ]);
    expect(groups[1]?.records[0]?.fields).toEqual([
      { label: "Data hall", value: "prod:eu-1" },
      {
        label: "Entry",
        value:
          "providerId: i-9, equipmentKind: VM_Server, rowPosition: 1, rackPosition: 2, firstSlot: 3",
      },
    ]);
    expect(groups[1]?.records[1]?.source).toBe("Stored Layout");
    expect(loadedAnnouncement(groups)).toBe("Records loaded: 2 records in 2 Cloud_Connections.");
  });

  it("is empty for a response without Cloud_Connections", () => {
    expect(recordGroups({ byConnection: [] })).toEqual([]);
    expect(loadedAnnouncement([])).toBe("Records loaded: 0 records in 0 Cloud_Connections.");
  });

  it("names a superseded Topology_Definition entry by its key", () => {
    const [group] = recordGroups({
      byConnection: [
        {
          connectionId: LAB,
          connectionName: "Lab",
          records: [
            {
              source: "inventory",
              problem: {
                kind: "topology-entry-superseded",
                connectionId: LAB,
                problem: "The provider reports the entity.",
                dataHall: "lab:region-1" as DataHallId,
                entryCategory: "entity",
                key: "lab:switch-1" as EntityKey,
              },
            },
          ],
        },
      ],
    });
    expect(group?.records[0]?.fields).toContainEqual({ label: "Key", value: "lab:switch-1" });
  });
});
