import type {
  ConnectionId,
  DataHallId,
  DataHallListPart,
  DataHallListResponse,
  DataHallSummary,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { applyDataHallListPart, fromDataHallListResponse } from "./data-hall-list.js";

function summary(region: string, extra: Partial<DataHallSummary> = {}): DataHallSummary {
  return {
    id: `c1:${region}` as DataHallId,
    regionName: region,
    connectionId: "c1" as ConnectionId,
    connectionName: "Lab",
    health: "Healthy",
    ...extra,
  };
}

const response: DataHallListResponse = {
  dataHalls: [summary("r1"), summary("r2"), summary("r1", { health: "Degraded" })],
  extensions: [],
};

function listPart(changes: Partial<Omit<DataHallListPart, "kind">>): DataHallListPart {
  return { kind: "data-hall-list", added: [], removed: [], changed: [], ...changes };
}

describe("fromDataHallListResponse", () => {
  it("keys the summaries by identifier, a repeated one as its last listing gives it", () => {
    const state = fromDataHallListResponse(response);
    expect([...state.dataHalls.keys()]).toEqual(["c1:r1", "c1:r2"]);
    expect(state.dataHalls.get("c1:r1" as DataHallId)?.health).toBe("Degraded");
    expect(state.declarations).toEqual([]);
  });
});

describe("applyDataHallListPart", () => {
  it("removes, adds, and replaces summaries and leaves the state it was given unchanged", () => {
    const before = fromDataHallListResponse(response);
    const after = applyDataHallListPart(
      before,
      listPart({
        removed: ["c1:r2" as DataHallId],
        added: [summary("r3")],
        changed: [summary("r1", { connectionName: "Lab 2" })],
      }),
    );
    expect([...after.dataHalls.keys()].sort()).toEqual(["c1:r1", "c1:r3"]);
    expect(after.dataHalls.get("c1:r1" as DataHallId)?.connectionName).toBe("Lab 2");
    expect([...before.dataHalls.keys()]).toEqual(["c1:r1", "c1:r2"]);
  });

  it("renames a summary when its connection name or region name changes", () => {
    const before = fromDataHallListResponse(response);
    const untouched = before.dataHalls.get("c1:r2" as DataHallId);
    const renamedConnection = applyDataHallListPart(
      before,
      listPart({ changed: [summary("r1", { connectionName: "Lab West" })] }),
    );
    expect(renamedConnection.dataHalls.get("c1:r1" as DataHallId)).toEqual(
      summary("r1", { connectionName: "Lab West" }),
    );
    expect(renamedConnection.dataHalls.get("c1:r2" as DataHallId)).toBe(untouched);

    const renamedRegion = applyDataHallListPart(
      renamedConnection,
      listPart({ changed: [{ ...summary("r2"), regionName: "Region Two" }] }),
    );
    expect(renamedRegion.dataHalls.get("c1:r2" as DataHallId)?.regionName).toBe("Region Two");
    expect(renamedRegion.dataHalls.get("c1:r1" as DataHallId)?.connectionName).toBe("Lab West");
    expect([...renamedRegion.dataHalls.keys()]).toEqual(["c1:r1", "c1:r2"]);
    expect(renamedConnection.dataHalls.get("c1:r2" as DataHallId)?.regionName).toBe("r2");
  });

  it("applies a part a second time without effect and ignores absent removals", () => {
    const part = listPart({ removed: ["c1:gone" as DataHallId], changed: [summary("r2")] });
    const once = applyDataHallListPart(fromDataHallListResponse(response), part);
    const twice = applyDataHallListPart(once, part);
    expect(twice).toEqual(once);
  });
});
