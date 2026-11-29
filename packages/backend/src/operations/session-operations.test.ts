import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  OperationId,
  OperationName,
  SessionOperation,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { SessionKey } from "../auth/session-store.js";
import { SESSION_OPERATIONS_CAP, SessionOperations } from "./session-operations.js";

const s1 = "s1" as SessionKey;
const s2 = "s2" as SessionKey;

function op(n: number, status: SessionOperation["status"] = "Submitted"): SessionOperation {
  return {
    id: `op-${n}` as OperationId,
    operation: "Reboot" as OperationName,
    target: {
      key: "c1:vm-1" as EntityKey,
      kind: "VM" as KindName,
      name: "vm-1",
      connectionId: "c1" as ConnectionId,
      dataHall: "c1:r1" as DataHallId,
    },
    status,
    submittedAt: n,
  };
}

describe("SessionOperations", () => {
  it("lists a Session's Operations newest first and keeps Sessions apart", () => {
    const list = new SessionOperations();
    list.add(s1, op(1));
    list.add(s1, op(2));
    list.add(s2, op(3));
    expect(list.list(s1).map((o) => o.id)).toEqual(["op-2", "op-1"]);
    expect(list.list(s2).map((o) => o.id)).toEqual(["op-3"]);
  });

  it("keeps at most 1,000 Operations per Session, dropping the oldest", () => {
    const list = new SessionOperations();
    for (let n = 1; n <= SESSION_OPERATIONS_CAP + 5; n++) {
      list.add(s1, op(n));
    }
    const ids = list.list(s1).map((o) => o.id);
    expect(ids).toHaveLength(1000);
    expect(ids[0]).toBe(`op-${SESSION_OPERATIONS_CAP + 5}`);
    expect(ids.at(-1)).toBe("op-6");
    expect(list.update(s1, op(5, "Succeeded"))).toBe(false);
  });

  it("updates an Operation in place", () => {
    const list = new SessionOperations();
    list.add(s1, op(1));
    list.add(s1, op(2));
    expect(list.update(s1, op(1, "Failed"))).toBe(true);
    expect(list.list(s1).map((o) => [o.id, o.status])).toEqual([
      ["op-2", "Submitted"],
      ["op-1", "Failed"],
    ]);
    expect(list.get(s1, "op-1" as OperationId)?.status).toBe("Failed");
  });

  it("returns a copy, and drops the list when the Session ends", () => {
    const list = new SessionOperations();
    list.add(s1, op(1));
    list.list(s1).pop();
    expect(list.list(s1)).toHaveLength(1);
    list.endSession(s1);
    expect(list.list(s1)).toEqual([]);
    expect(list.update(s1, op(1, "Succeeded"))).toBe(false);
  });
});
