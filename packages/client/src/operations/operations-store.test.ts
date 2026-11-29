import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  OperationId,
  OperationName,
  OperationUpdateMessage,
  SessionOperation,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  applyOperationUpdate,
  applySessionOperations,
  completionNote,
  dismissOperationNotification,
  EMPTY_OPERATIONS,
  type OperationNotification,
  OperationsStore,
  operationNotificationText,
} from "./operations-store.js";

function op(id: string, overrides: Partial<SessionOperation> = {}): SessionOperation {
  return {
    id: id as OperationId,
    operation: "Power_Off" as OperationName,
    target: {
      key: `vm:${id}` as EntityKey,
      kind: "VM" as KindName,
      name: "web-01",
      connectionId: "conn-1" as ConnectionId,
      dataHall: "hall-1" as DataHallId,
    },
    status: "In_Progress",
    submittedAt: 1_000,
    ...overrides,
  };
}

function update(operation: SessionOperation): OperationUpdateMessage {
  return { type: "operation-update", operation };
}

describe("operations reducer", () => {
  it("orders the GET list by submission time and notifies nothing for active Operations", () => {
    const state = applySessionOperations(EMPTY_OPERATIONS, [
      op("b", { submittedAt: 2_000 }),
      op("a", { submittedAt: 1_000, status: "Submitted" }),
    ]);
    expect(state.operations.map((o) => o.id)).toEqual(["a", "b"]);
    expect(state.notifications).toEqual([]);
  });

  it("raises one notification per Operation on its first terminal status", () => {
    let state = applySessionOperations(EMPTY_OPERATIONS, [op("a")]);
    const done = op("a", { status: "Succeeded", completedAt: 5_000, requestId: "req-9" });
    state = applyOperationUpdate(state, update(done));
    state = applyOperationUpdate(state, update(done));
    state = applySessionOperations(state, [done]);
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0]).toMatchObject({
      kind: "operation-succeeded",
      id: "operation:a",
      connectionId: "conn-1",
      requestId: "req-9",
      acceptedOnly: false,
    });
    expect(state.operations[0]?.status).toBe("Succeeded");
  });

  it("never moves an Operation backwards or past a terminal status", () => {
    let state = applyOperationUpdate(EMPTY_OPERATIONS, update(op("a", { status: "Failed" })));
    // A GET answer that left before the update arrives after it.
    state = applySessionOperations(state, [op("a", { status: "In_Progress" })]);
    state = applyOperationUpdate(state, update(op("a", { status: "Succeeded" })));
    expect(state.operations[0]?.status).toBe("Failed");
    expect(state.notifications.map((n) => n.kind)).toEqual(["operation-failed"]);

    let active = applyOperationUpdate(EMPTY_OPERATIONS, update(op("b")));
    active = applySessionOperations(active, [op("b", { status: "Submitted" })]);
    expect(active.operations[0]?.status).toBe("In_Progress");
  });

  it("keeps Operations that a reconnect's GET answer lacks and notifies those that ended", () => {
    let state = applyOperationUpdate(EMPTY_OPERATIONS, update(op("a")));
    state = applySessionOperations(state, [
      op("b", { submittedAt: 500, status: "Timed_Out", errorCategory: "Timeout" }),
    ]);
    expect(state.operations.map((o) => o.id)).toEqual(["b", "a"]);
    expect(state.notifications.map((n) => n.operationId)).toEqual(["b"]);
  });

  it("does not raise a dismissed notification again", () => {
    let state = applyOperationUpdate(EMPTY_OPERATIONS, update(op("a", { status: "Succeeded" })));
    state = dismissOperationNotification(state, "operation:a");
    expect(state.notifications).toEqual([]);
    state = applySessionOperations(state, [op("a", { status: "Succeeded" })]);
    expect(state.notifications).toEqual([]);
  });
});

describe("operation notification content", () => {
  const nic = {
    key: "nic:1" as ComponentKey,
    kind: "Virtual_Interface" as KindName,
    name: "eth0",
    entityName: "web-01",
    connectionId: "conn-1" as ConnectionId,
    dataHall: "hall-1" as DataHallId,
  };

  function notify(operation: SessionOperation): OperationNotification {
    const n = applyOperationUpdate(EMPTY_OPERATIONS, update(operation)).notifications[0];
    if (n === undefined) throw new Error("no notification");
    return n;
  }

  it("names the Operation, the target's kind and name, and the entity of a Component (Req 5.5)", () => {
    const text = operationNotificationText(
      notify(
        op("a", {
          operation: "Disconnect_Interface" as OperationName,
          target: nic,
          status: "Succeeded",
        }),
      ),
    );
    expect(text).toBe("Disconnect Interface on Virtual Interface eth0 of web-01 succeeded.");
  });

  it("states that the provider only accepted the Operation (Req 5.26)", () => {
    const accepted = op("a", {
      operation: "Reboot" as OperationName,
      status: "Succeeded",
      completion: "accepted",
    });
    expect(operationNotificationText(notify(accepted))).toBe(
      "Reboot on VM web-01 succeeded: the provider accepted the Operation and reports no completion.",
    );
    expect(completionNote(accepted)).toBe("accepted, no completion reported");
    expect(completionNote(op("b", { status: "Succeeded", completion: "completed" }))).toBeNull();
  });

  it("names the Error_Category and the message of a failure (Req 5.7)", () => {
    const failed = op("a", {
      status: "Failed",
      errorCategory: "Authorization",
      message: "The provider refused the request.",
    });
    expect(operationNotificationText(notify(failed))).toBe(
      "Power Off on VM web-01 failed (Authorization). The provider refused the request.",
    );
  });

  it("names the latest reported state of a timeout (Req 5.10)", () => {
    const timedOut = op("a", {
      status: "Timed_Out",
      errorCategory: "Timeout",
      latestState: "Running",
    });
    expect(operationNotificationText(notify(timedOut))).toBe(
      "Power Off on VM web-01 timed out. Latest reported state: Running.",
    );
    const unreported = op("b", { status: "Timed_Out", errorCategory: "Timeout" });
    expect(operationNotificationText(notify(unreported))).toContain("state: not reported.");
  });
});

describe("OperationsStore", () => {
  it("applies loads, updates, and dismissals and tells its subscribers", () => {
    const store = new OperationsStore();
    const seen: number[] = [];
    const unsubscribe = store.subscribe((state) => seen.push(state.operations.length));
    store.load([op("a")]);
    store.takeUpdate(update(op("a", { status: "Succeeded" })));
    expect(store.peek().notifications).toHaveLength(1);
    store.dismissNotification("operation:a");
    expect(store.state.value.notifications).toEqual([]);
    unsubscribe();
    store.load([op("b")]);
    expect(seen).toEqual([0, 1, 1, 1]);
    expect(store.peek().operations).toHaveLength(2);
  });
});
