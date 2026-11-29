// Arbitraries of active OperationRecords and lifecycle events (vm-operations tasks.md, task 6.3;
// design Property 6; Req 3.12, 5.4, 5.6, 5.13, 5.14, 5.18, 7.1, 7.4).
//
// `arbActiveRecord` gives a Submitted or In_Progress record, self-loop or not, with or without a
// request identifier and a completion. The event arbitraries give each LifecycleEvent kind; the
// `observed` events draw their state from a small pool that contains the record's expected state,
// so that both the expected state and other states occur often.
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
} from "@rackwalk/contract";
import fc from "fast-check";
import type { SessionKey, UserId } from "../../../src/auth/session-store.js";
import type { LifecycleEvent, OperationRecord } from "../../../src/operations/lifecycle.js";

/** Every Error_Category. */
export const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  "Authentication",
  "Authorization",
  "Not_Found",
  "Conflict",
  "Rate_Limited",
  "Timeout",
  "Provider_Error",
];

const OPERATION_NAMES = [
  "Power_On",
  "Power_Off",
  "Force_Power_Off",
  "Reboot",
  "Suspend",
  "Resume",
  "Enter_Maintenance",
  "Connect_Interface",
] as OperationName[];

/** The pool of states from which records and `observed` events draw. */
const STATE_POOL: readonly FieldScalar[] = ["Running", "Stopped", "Suspended", "Pending", true, 0];

/** A record time in epoch milliseconds. */
export const arbTime = (): fc.Arbitrary<number> =>
  fc.integer({ min: 1_000_000, max: 2_000_000_000_000 });

/** A Submitted or In_Progress record (file header). */
export function arbActiveRecord(
  options: { readonly status?: "Submitted" | "In_Progress"; readonly selfLoop?: boolean } = {},
): fc.Arbitrary<OperationRecord> {
  return fc
    .record({
      n: fc.nat(9999),
      operation: fc.constantFrom(...OPERATION_NAMES),
      status:
        options.status === undefined
          ? fc.constantFrom<"Submitted" | "In_Progress">("Submitted", "In_Progress")
          : fc.constant(options.status),
      selfLoop: options.selfLoop === undefined ? fc.boolean() : fc.constant(options.selfLoop),
      expected: fc.constantFrom(...STATE_POOL),
      submittedAt: arbTime(),
      requestId: fc.option(fc.uuid(), { nil: undefined }),
      completion: fc.option(fc.constantFrom<"accepted" | "completed">("accepted", "completed"), {
        nil: undefined,
      }),
      submittedBy: fc.constantFrom("Ada", "Grace", "Linus"),
    })
    .map(
      ({
        n,
        operation,
        status,
        selfLoop,
        expected,
        submittedAt,
        requestId,
        completion,
        submittedBy,
      }) => {
        const record: OperationRecord = {
          id: `op-${n}` as OperationId,
          operation,
          target: {
            key: `c1/vm-${n}` as EntityKey,
            kind: "VM" as KindName,
            name: `vm-${n}`,
            connectionId: "c1" as ConnectionId,
            dataHall: "c1/eu-west-1" as DataHallId,
          },
          status,
          submittedAt,
          sessionKey: `session-${n}` as SessionKey,
          userId: `user-${submittedBy}` as UserId,
          submittedBy,
          expected,
          selfLoop,
          ...(requestId === undefined ? {} : { requestId }),
          ...(completion === undefined ? {} : { completion }),
          ...(status === "In_Progress" ? { inProgressSince: submittedAt } : {}),
        };
        return record;
      },
    );
}

/** An `acknowledged` event, with or without a request identifier. */
export const arbAcknowledged = (): fc.Arbitrary<LifecycleEvent> =>
  fc
    .option(fc.uuid(), { nil: undefined })
    .map((requestId) =>
      requestId === undefined ? { kind: "acknowledged" } : { kind: "acknowledged", requestId },
    );

/** A `failed` event of any Error_Category. */
export const arbFailed = (): fc.Arbitrary<Extract<LifecycleEvent, { kind: "failed" }>> =>
  fc.record({
    kind: fc.constant("failed" as const),
    category: fc.constantFrom(...ERROR_CATEGORIES),
    message: fc.string({ minLength: 1, maxLength: 40 }),
  });

/** An `observed` event whose state is a pool state, a list, or absent. */
export const arbObserved = (): fc.Arbitrary<LifecycleEvent> =>
  fc
    .oneof(
      { arbitrary: fc.constantFrom<FieldValue | undefined>(...STATE_POOL), weight: 4 },
      { arbitrary: fc.array(fc.constantFrom(...STATE_POOL), { maxLength: 2 }), weight: 1 },
      { arbitrary: fc.constant(undefined), weight: 1 },
    )
    .map((state) => ({ kind: "observed", state }));

/** A `completion` event. */
export const arbCompletion = (): fc.Arbitrary<Extract<LifecycleEvent, { kind: "completion" }>> =>
  fc.record({
    kind: fc.constant("completion" as const),
    completion: fc.constantFrom<"accepted" | "completed">("accepted", "completed"),
  });

/** A `preempted` event: a Force_Power_Off of some submitter replaced the Operation. */
export const arbPreempted = (): fc.Arbitrary<Extract<LifecycleEvent, { kind: "preempted" }>> =>
  fc.constantFrom("Ada", "Grace", "Linus", "Margaret Hamilton").map((submittedBy) => ({
    kind: "preempted" as const,
    by: { operation: "Force_Power_Off" as OperationName, submittedBy },
  }));

/**
 * Any event that Property 6 lists: every LifecycleEvent kind except `timed-out`, which the
 * Operation_Timeout handles (Req 5.9).
 */
export const arbListedEvent = (): fc.Arbitrary<LifecycleEvent> =>
  fc.oneof(
    arbAcknowledged(),
    fc.constant<LifecycleEvent>({ kind: "no-response" }),
    arbFailed(),
    arbObserved(),
    fc.constant<LifecycleEvent>({ kind: "not-found" }),
    arbCompletion(),
    arbPreempted(),
  );
