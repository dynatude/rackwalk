// Unit tests of the Operation texts of the Notification_Center (vm-operations tasks.md, task 9.12;
// Requirement 5, criteria 11 and 26; Requirement 6, criterion 8).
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
import {
  NOT_COMPLETED_TEXT,
  operationListRows,
  requestIdText,
  requestNoticeText,
} from "./notification-center-model.js";
import { ACCEPTED_NO_COMPLETION } from "./operations-store.js";

function op(id: string, extra: Partial<SessionOperation> = {}): SessionOperation {
  return {
    id: id as OperationId,
    operation: "Power_Off" as OperationName,
    target: {
      key: "c1:vm-1" as EntityKey,
      kind: "VM" as KindName,
      name: "web-01",
      connectionId: "c1" as ConnectionId,
      dataHall: "c1:r1" as DataHallId,
    },
    status: "In_Progress",
    submittedAt: Date.UTC(2026, 10, 25, 14, 3, 7),
    ...extra,
  };
}

describe("operationListRows", () => {
  it("lists newest submission first with status, times, note, and request identifier", () => {
    const rows = operationListRows([
      op("a"),
      op("b", {
        status: "Succeeded",
        completedAt: Date.UTC(2026, 10, 25, 14, 4, 0),
        completion: "accepted",
        requestId: "req-42",
      }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["b", "a"]);
    expect(rows[0]).toMatchObject({
      operation: "Power Off",
      status: "Succeeded",
      submitted: "2026-11-25 14:03:07 UTC",
      completed: "2026-11-25 14:04:00 UTC",
      note: ACCEPTED_NO_COMPLETION,
      requestId: "Request ID req-42",
    });
    expect(rows[0]?.target).toContain("web-01");
    expect(rows[1]).toMatchObject({
      status: "In progress",
      completed: NOT_COMPLETED_TEXT,
      note: null,
      requestId: null,
    });
  });

  it("names the entity of a Component target", () => {
    const [row] = operationListRows([
      op("c", { target: { ...op("c").target, name: "eth0", entityName: "web-01" } }),
    ]);
    expect(row?.target).toMatch(/eth0 of web-01$/);
  });
});

describe("requestIdText and requestNoticeText", () => {
  it("shows a request identifier only where one was returned", () => {
    expect(requestIdText("r-1")).toBe("Request ID r-1");
    expect(requestIdText(null)).toBeNull();
    expect(requestIdText("")).toBeNull();
  });

  it("names the Operation, the target, and the reason", () => {
    expect(requestNoticeText("Force_Power_Off" as OperationName, "web-01", "Blocked.")).toBe(
      "Force Power Off on web-01 was not started: Blocked.",
    );
  });
});
