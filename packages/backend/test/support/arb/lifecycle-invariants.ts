// Arbitraries of Operation records and lifecycle event sequences for the Operation_Status
// lifecycle invariants (vm-operations design, Property 5; tasks.md, task 6.2).
//
// The records are well formed: a Submitted or In_Progress record carries no Error_Category, a
// Failed record carries one other than Timeout, and a Timed_Out record carries Timeout. The
// expected state and the observed states come from one small set, so that an `observed` event
// matches the expected state often enough for In_Progress→Succeeded to occur.
import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  ErrorCategory,
  FieldScalar,
  FieldValue,
  KindName,
  OperationId,
  OperationName,
  OperationStatus,
} from "@rackwalk/contract";
import fc from "fast-check";
import type { SessionKey, UserId } from "../../../src/auth/session-store.js";
import type { LifecycleEvent, OperationRecord } from "../../../src/operations/lifecycle.js";

/** The submission time of every generated record. */
export const LIFECYCLE_T0 = 1_000_000;

const STATES: readonly FieldScalar[] = ["Running", "Stopped", "Suspended", "Pending"];

const ALL_CATEGORIES: readonly ErrorCategory[] = [
  "Authentication",
  "Authorization",
  "Not_Found",
  "Conflict",
  "Rate_Limited",
  "Timeout",
  "Provider_Error",
];

const FAILED_CATEGORIES = ALL_CATEGORIES.filter((category) => category !== "Timeout");

const arbState: fc.Arbitrary<FieldScalar> = fc.constantFrom(...STATES);

const arbObserved: fc.Arbitrary<FieldValue | undefined> = fc.oneof(
  { arbitrary: arbState, weight: 4 },
  { arbitrary: fc.constant(undefined), weight: 1 },
  { arbitrary: fc.array(arbState, { maxLength: 2 }), weight: 1 },
);

/** One lifecycle event of any kind. */
export const arbLifecycleEvent: fc.Arbitrary<LifecycleEvent> = fc.oneof(
  fc
    .option(fc.string({ minLength: 1, maxLength: 8 }), { nil: undefined })
    .map(
      (requestId): LifecycleEvent =>
        requestId === undefined ? { kind: "acknowledged" } : { kind: "acknowledged", requestId },
    ),
  fc.constant<LifecycleEvent>({ kind: "no-response" }),
  fc.record({
    kind: fc.constant("failed" as const),
    category: fc.constantFrom(...ALL_CATEGORIES),
    message: fc.string({ maxLength: 12 }),
  }),
  arbObserved.map((state): LifecycleEvent => ({ kind: "observed", state })),
  fc.constant<LifecycleEvent>({ kind: "not-found" }),
  fc
    .constantFrom("accepted" as const, "completed" as const)
    .map((completion): LifecycleEvent => ({ kind: "completion", completion })),
  fc.constantFrom("Power_Off", "Force_Power_Off").map(
    (operation): LifecycleEvent => ({
      kind: "preempted",
      by: { operation: operation as OperationName, submittedBy: "Grace" },
    }),
  ),
  fc
    .option(arbState, { nil: null })
    .map((latestState): LifecycleEvent => ({ kind: "timed-out", latestState })),
);

/** A well-formed Operation record in any Operation_Status (file header). */
export const arbOperationRecord: fc.Arbitrary<OperationRecord> = fc
  .record({
    status: fc.constantFrom<OperationStatus>(
      "Submitted",
      "In_Progress",
      "Succeeded",
      "Failed",
      "Timed_Out",
    ),
    expected: arbState,
    selfLoop: fc.boolean(),
    failedCategory: fc.constantFrom(...FAILED_CATEGORIES),
  })
  .map(({ status, expected, selfLoop, failedCategory }): OperationRecord => {
    const base: OperationRecord = {
      id: "op-1" as OperationId,
      operation: (selfLoop ? "Reboot" : "Power_On") as OperationName,
      target: {
        key: "conn-1/vm-1" as EntityKey,
        kind: "VM" as KindName,
        name: "vm-1",
        connectionId: "conn-1" as ConnectionId,
        dataHall: "conn-1/region-1" as DataHallId,
      },
      status,
      submittedAt: LIFECYCLE_T0,
      sessionKey: "session-1" as SessionKey,
      userId: "user-1" as UserId,
      submittedBy: "Ada",
      expected,
      selfLoop,
    };
    switch (status) {
      case "Submitted":
        return base;
      case "In_Progress":
        return { ...base, inProgressSince: LIFECYCLE_T0 };
      case "Succeeded":
        return { ...base, inProgressSince: LIFECYCLE_T0, completedAt: LIFECYCLE_T0 + 1 };
      case "Failed":
        return {
          ...base,
          completedAt: LIFECYCLE_T0 + 1,
          errorCategory: failedCategory,
          message: "failed",
        };
      default:
        return {
          ...base,
          inProgressSince: LIFECYCLE_T0,
          completedAt: LIFECYCLE_T0 + 1,
          errorCategory: "Timeout",
          message: "timed out",
        };
    }
  });

/** A record and a sequence of lifecycle events to apply to it in order. */
export const arbLifecycleCase = fc.record({
  record: arbOperationRecord,
  events: fc.array(arbLifecycleEvent, { maxLength: 12 }),
});
