import type {
  ConnectionId,
  DataHallId,
  DataHallListResponse,
  DataHallSummary,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { applyDataHallListPart, fromDataHallListResponse } from "../state/data-hall-list.js";
import { groupDataHalls } from "./model.js";

function summary(
  connectionId: string,
  connectionName: string,
  region: string,
  health: DataHallSummary["health"] = "Healthy",
): DataHallSummary {
  return {
    id: `${connectionId}:${region}` as DataHallId,
    regionName: region,
    connectionId: connectionId as ConnectionId,
    connectionName,
    health,
  };
}

function listOf(...dataHalls: DataHallSummary[]) {
  const response: DataHallListResponse = { dataHalls, extensions: [] };
  return fromDataHallListResponse(response);
}

describe("groupDataHalls", () => {
  it("returns no groups for an empty list", () => {
    expect(groupDataHalls(listOf())).toEqual([]);
  });

  it("groups Data_Halls under their Cloud_Connection with name, Region name, and Health_State", () => {
    const groups = groupDataHalls(
      listOf(
        summary("aws-1", "Production", "us-east-1", "Critical"),
        summary("sim", "Lab", "sim-north"),
        summary("aws-1", "Production", "eu-west-1", "Degraded"),
      ),
    );
    expect(groups).toEqual([
      {
        connectionId: "sim",
        connectionName: "Lab",
        dataHalls: [{ id: "sim:sim-north", regionName: "sim-north", health: "Healthy" }],
      },
      {
        connectionId: "aws-1",
        connectionName: "Production",
        dataHalls: [
          { id: "aws-1:eu-west-1", regionName: "eu-west-1", health: "Degraded" },
          { id: "aws-1:us-east-1", regionName: "us-east-1", health: "Critical" },
        ],
      },
    ]);
  });

  it("keeps two Cloud_Connections with the same name as separate groups, ordered by identifier", () => {
    const groups = groupDataHalls(
      listOf(
        summary("b", "Shared", "r1"),
        summary("a", "Shared", "r1"),
        summary("b", "Shared", "r2"),
      ),
    );
    expect(groups.map((g) => [g.connectionId, g.dataHalls.map((d) => d.id)])).toEqual([
      ["a", ["a:r1"]],
      ["b", ["b:r1", "b:r2"]],
    ]);
  });

  it("orders independently of the list's insertion order", () => {
    const halls = [
      summary("c2", "Beta", "r2"),
      summary("c1", "Alpha", "r1"),
      summary("c2", "Beta", "r1"),
    ];
    expect(groupDataHalls(listOf(...halls))).toEqual(groupDataHalls(listOf(...halls.reverse())));
  });

  it("reflects an added Data_Hall, a removed one, and a renamed Cloud_Connection after a part", () => {
    const before = listOf(summary("c1", "Old", "r1"), summary("c1", "Old", "r2"));
    const after = applyDataHallListPart(before, {
      kind: "data-hall-list",
      added: [summary("c1", "New", "r3")],
      removed: ["c1:r2" as DataHallId],
      changed: [summary("c1", "New", "r1")],
    });
    expect(groupDataHalls(after)).toEqual([
      {
        connectionId: "c1",
        connectionName: "New",
        dataHalls: [
          { id: "c1:r1", regionName: "r1", health: "Healthy" },
          { id: "c1:r3", regionName: "r3", health: "Healthy" },
        ],
      },
    ]);
  });
});
