import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  OperationId,
  OperationName,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import type { SessionKey, UserId } from "../auth/session-store.js";
import {
  type LifecycleEvent,
  NOT_FOUND_MESSAGE,
  type OperationRecord,
  operationReduce,
  TIMED_OUT_MESSAGE,
} from "./lifecycle.js";

function record(overrides: Partial<OperationRecord> = {}): OperationRecord {
  return {
    id: "op-1" as OperationId,
    operation: "Power_Off" as OperationName,
    target: {
      key: "vm-1" as EntityKey,
      kind: "VM" as KindName,
      name: "web-01",
      connectionId: "sim" as ConnectionId,
      dataHall: "hall-1" as DataHallId,
    },
    status: "Submitted",
    submittedAt: 1_000,
    sessionKey: "session-1" as SessionKey,
    userId: "user-1" as UserId,
    submittedBy: "Ada",
    expected: "Stopped",
    selfLoop: false,
    ...overrides,
  };
}

const inProgress = (overrides: Partial<OperationRecord> = {}): OperationRecord =>
  record({ status: "In_Progress", inProgressSince: 2_000, ...overrides });

describe("operationReduce", () => {
  it("moves a Submitted record to In_Progress on acknowledgement with the request identifier", () => {
    const next = operationReduce(record(), { kind: "acknowledged", requestId: "req-7" }, 5_000);
    expect(next.status).toBe("In_Progress");
    expect(next.requestId).toBe("req-7");
    expect(next.inProgressSince).toBe(5_000);
    expect(next.errorCategory).toBeUndefined();
  });

  it("moves a Submitted record to In_Progress without an Error_Category after no response", () => {
    const next = operationReduce(record(), { kind: "no-response" }, 31_000);
    expect(next).toMatchObject({ status: "In_Progress", inProgressSince: 31_000 });
    expect(next.errorCategory).toBeUndefined();
  });

  it("records only the request identifier for a late acknowledgement", () => {
    const next = operationReduce(inProgress(), { kind: "acknowledged", requestId: "r" }, 40_000);
    expect(next).toEqual({ ...inProgress(), requestId: "r" });
  });

  it("fails a Submitted record that the Cloud_Adapter rejects", () => {
    const event: LifecycleEvent = { kind: "failed", category: "Authorization", message: "no" };
    const next = operationReduce(record(), event, 3_000);
    expect(next).toMatchObject({
      status: "Failed",
      errorCategory: "Authorization",
      message: "no",
      completedAt: 3_000,
    });
  });

  it("succeeds an In_Progress record whose observed state is the expected result", () => {
    expect(operationReduce(inProgress(), { kind: "observed", state: "Running" }, 9).status).toBe(
      "In_Progress",
    );
    const next = operationReduce(inProgress(), { kind: "observed", state: "Stopped" }, 9_000);
    expect(next).toMatchObject({ status: "Succeeded", completedAt: 9_000 });
    expect(next.errorCategory).toBeUndefined();
  });

  it("does not succeed a Submitted record on an observed state", () => {
    const before = record();
    expect(operationReduce(before, { kind: "observed", state: "Stopped" }, 9)).toBe(before);
  });

  it("succeeds a self-loop record only on completion and records which completion", () => {
    const reboot = inProgress({ operation: "Reboot" as OperationName, expected: "Running" });
    const selfLoop = { ...reboot, selfLoop: true };
    expect(operationReduce(selfLoop, { kind: "observed", state: "Running" }, 9)).toBe(selfLoop);
    const next = operationReduce(selfLoop, { kind: "completion", completion: "accepted" }, 9_000);
    expect(next).toMatchObject({ status: "Succeeded", completion: "accepted", completedAt: 9_000 });
  });

  it("records completion without success on a non-self-loop or Submitted record", () => {
    const event: LifecycleEvent = { kind: "completion", completion: "completed" };
    expect(operationReduce(inProgress(), event, 9)).toMatchObject({
      status: "In_Progress",
      completion: "completed",
    });
    expect(operationReduce(record({ selfLoop: true }), event, 9)).toMatchObject({
      status: "Submitted",
      completion: "completed",
    });
  });

  it("fails with Not_Found on a not-found read", () => {
    expect(operationReduce(inProgress(), { kind: "not-found" }, 7)).toMatchObject({
      status: "Failed",
      errorCategory: "Not_Found",
      message: NOT_FOUND_MESSAGE,
    });
  });

  it("fails a preempted record with Conflict naming the Force_Power_Off and its User", () => {
    const event: LifecycleEvent = {
      kind: "preempted",
      by: { operation: "Force_Power_Off" as OperationName, submittedBy: "Grace" },
    };
    for (const before of [record(), inProgress()]) {
      expect(operationReduce(before, event, 8)).toMatchObject({
        status: "Failed",
        errorCategory: "Conflict",
        message: "Replaced by Force_Power_Off of Grace.",
      });
    }
  });

  it("times out an In_Progress record with the Timeout category and the latest state", () => {
    const next = operationReduce(inProgress(), { kind: "timed-out", latestState: "Running" }, 9);
    expect(next).toMatchObject({
      status: "Timed_Out",
      errorCategory: "Timeout",
      message: TIMED_OUT_MESSAGE,
      latestState: "Running",
      completedAt: 9,
    });
    const unreported = operationReduce(inProgress(), { kind: "timed-out", latestState: null }, 9);
    expect(unreported).not.toHaveProperty("latestState");
  });

  it("does not time out a Submitted record", () => {
    const before = record();
    expect(operationReduce(before, { kind: "timed-out", latestState: null }, 9)).toBe(before);
  });

  it("returns every terminal record unchanged", () => {
    const events: LifecycleEvent[] = [
      { kind: "acknowledged", requestId: "x" },
      { kind: "no-response" },
      { kind: "failed", category: "Provider_Error", message: "m" },
      { kind: "observed", state: "Stopped" },
      { kind: "not-found" },
      { kind: "completion", completion: "completed" },
      {
        kind: "preempted",
        by: { operation: "Force_Power_Off" as OperationName, submittedBy: "G" },
      },
      { kind: "timed-out", latestState: "Stopped" },
    ];
    const terminals = [
      inProgress({ status: "Succeeded", completedAt: 5 }),
      inProgress({ status: "Failed", completedAt: 5, errorCategory: "Conflict", message: "m" }),
      inProgress({ status: "Timed_Out", completedAt: 5, errorCategory: "Timeout", message: "m" }),
    ];
    for (const terminal of terminals) {
      for (const event of events) expect(operationReduce(terminal, event, 99)).toBe(terminal);
    }
  });
});
