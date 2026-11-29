// Feature: vm-operations, Property 20: Operation notification content
//
// For any SessionOperation that reaches Succeeded, Failed, or Timed_Out, the notification names the
// Operation, the target's kind and name, and, for a Component target, the entity's name; a failure
// notification also names the Error_Category and the message; a timeout notification names the
// latest reported state; and a success with `completion` accepted states that the provider
// accepted the Operation and reports no completion.
//
// **Validates: Requirements 5.5, 5.7, 5.10, 5.26**
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ErrorCategory,
  FieldScalar,
  KindName,
  OperationId,
  OperationName,
  OperationStatus,
  OperationTargetInfo,
  SessionOperation,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ACCEPTED_NO_COMPLETION,
  applyOperationUpdate,
  applySessionOperations,
  completionNote,
  EMPTY_OPERATIONS,
  type OperationsState,
  operationNotification,
  operationNotificationText,
  STATE_NOT_REPORTED,
} from "./operations-store.js";

// ---- Arbitraries ------------------------------------------------------------------------------

const OPERATIONS = [
  "Power_On",
  "Power_Off",
  "Force_Power_Off",
  "Reboot",
  "Suspend",
  "Resume",
  "Enter_Maintenance",
  "Exit_Maintenance",
  "Connect_Interface",
  "Disconnect_Interface",
] as const;

const ENTITY_KINDS = ["VM", "Host", "Switch"] as const;
const COMPONENT_KINDS = ["Virtual_Interface", "Network_Port"] as const;

const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  "Authentication",
  "Authorization",
  "Not_Found",
  "Conflict",
  "Rate_Limited",
  "Timeout",
  "Provider_Error",
];

const arbName = fc.string({ minLength: 1, maxLength: 24 });

const arbFieldScalar: fc.Arbitrary<FieldScalar> = fc.oneof(
  arbName,
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.integer(),
  fc.boolean(),
);

const arbEntityTarget: fc.Arbitrary<OperationTargetInfo> = fc.record({
  key: arbName.map((s) => `vm:${s}` as EntityKey),
  kind: fc.constantFrom(...ENTITY_KINDS).map((k) => k as KindName),
  name: arbName,
  connectionId: fc.constant("conn-1" as ConnectionId),
  dataHall: fc.constant("hall-1" as DataHallId),
});

const arbComponentTarget: fc.Arbitrary<OperationTargetInfo> = fc.record({
  key: arbName.map((s) => `vif:${s}` as ComponentKey),
  kind: fc.constantFrom(...COMPONENT_KINDS).map((k) => k as KindName),
  name: arbName,
  entityName: arbName,
  connectionId: fc.constant("conn-1" as ConnectionId),
  dataHall: fc.constant("hall-1" as DataHallId),
});

const arbBase = fc.record({
  id: fc.uuid().map((s) => s as OperationId),
  operation: fc.constantFrom(...OPERATIONS).map((o) => o as OperationName),
  target: fc.oneof(arbEntityTarget, arbComponentTarget),
  submittedAt: fc.integer({ min: 0, max: 1_000_000 }),
  requestId: fc.option(arbName, { nil: undefined }),
});

type Base = typeof arbBase extends fc.Arbitrary<infer T> ? T : never;

function withBase(base: Base, status: OperationStatus): SessionOperation {
  const op: SessionOperation = {
    id: base.id,
    operation: base.operation,
    target: base.target,
    status,
    submittedAt: base.submittedAt,
  };
  if (base.requestId !== undefined) op.requestId = base.requestId;
  return op;
}

/** A terminal SessionOperation with the fields that the backend sends for its status. */
const arbTerminal: fc.Arbitrary<SessionOperation> = fc.oneof(
  fc
    .tuple(arbBase, fc.constantFrom("accepted", "completed", undefined))
    .map(([base, completion]) => {
      const op = withBase(base, "Succeeded");
      op.completedAt = base.submittedAt + 1;
      if (completion !== undefined) op.completion = completion;
      return op;
    }),
  fc.tuple(arbBase, fc.constantFrom(...ERROR_CATEGORIES), arbName).map(([base, category, msg]) => {
    const op = withBase(base, "Failed");
    op.completedAt = base.submittedAt + 1;
    op.errorCategory = category;
    op.message = msg;
    return op;
  }),
  fc
    .tuple(arbBase, fc.option(arbFieldScalar, { nil: undefined }), arbName)
    .map(([base, latest, msg]) => {
      const op = withBase(base, "Timed_Out");
      op.completedAt = base.submittedAt + 1;
      op.errorCategory = "Timeout";
      op.message = msg;
      if (latest !== undefined) op.latestState = latest;
      return op;
    }),
);

/** How the terminal status reaches the client: a GET answer, or an update after an earlier status. */
const arbRoute = fc.constantFrom("get", "update", "get-after-active", "update-after-active");

function reach(op: SessionOperation, route: string): OperationsState {
  let state = EMPTY_OPERATIONS;
  if (route.endsWith("after-active")) {
    state = applySessionOperations(state, [{ ...op, status: "In_Progress" }]);
  }
  return route.startsWith("get")
    ? applySessionOperations(state, [op])
    : applyOperationUpdate(state, { type: "operation-update", operation: op });
}

/** Names as the text shows them: underscores read as spaces. */
const shown = (s: string): string => s.replaceAll("_", " ");

// ---- Property ---------------------------------------------------------------------------------

describe("Feature: vm-operations, Property 20: Operation notification content", () => {
  it("names the Operation, the target, and the status-specific content of each terminal Operation", () => {
    fc.assert(
      fc.property(arbTerminal, arbRoute, (op, route) => {
        const state = reach(op, route);

        // Exactly one notification, for this Operation, equal to the one built from it.
        expect(state.notifications).toHaveLength(1);
        const notification = state.notifications[0];
        if (notification === undefined) throw new Error("no notification");
        expect(notification).toEqual(operationNotification(op));
        expect(notification.operationId).toBe(op.id);
        expect(notification.operation).toBe(op.operation);
        expect(notification.target).toEqual(op.target);

        const text = operationNotificationText(notification);

        // The Operation, the target's kind and name, and, for a Component, the entity's name.
        const own = `${shown(op.operation)} on ${shown(op.target.kind)} ${op.target.name}`;
        expect(text).toContain(
          op.target.entityName === undefined ? own : `${own} of ${op.target.entityName}`,
        );

        switch (op.status) {
          case "Succeeded": {
            expect(notification.kind).toBe("operation-succeeded");
            const accepted = op.completion === "accepted";
            if (notification.kind === "operation-succeeded") {
              expect(notification.acceptedOnly).toBe(accepted);
            }
            const statement = "the provider accepted the Operation and reports no completion";
            expect(text.includes(statement)).toBe(accepted);
            expect(text).toContain("succeeded");
            // The list entry carries the same statement (Req 5.26).
            expect(completionNote(op)).toBe(accepted ? ACCEPTED_NO_COMPLETION : null);
            break;
          }
          case "Failed": {
            expect(notification.kind).toBe("operation-failed");
            expect(text).toContain("failed");
            expect(text).toContain(`(${op.errorCategory})`);
            expect(text).toContain(op.message ?? "");
            break;
          }
          case "Timed_Out": {
            expect(notification.kind).toBe("operation-timed-out");
            const latest =
              op.latestState === undefined ? STATE_NOT_REPORTED : String(op.latestState);
            expect(text).toContain("timed out");
            expect(text).toContain(`Latest reported state: ${latest}.`);
            break;
          }
          default:
            throw new Error(`not terminal: ${op.status}`);
        }
      }),
      { numRuns: 200 },
    );
  });
});
