// Arbitraries of the Operation_Service's OperationRecords and of save/delete sequences over them
// (vm-operations design, Property 14). Every status occurs, not only Submitted and In_Progress,
// because `loadActiveOperations` does not filter by status: the caller decides which records it
// keeps stored. Each optional field is present or absent independently, and the text fields use
// full Unicode graphemes, so that the JSON round trip through SQLite is exercised beyond ASCII.
// Times are integers (epoch milliseconds); the scalar fields hold no -0, NaN, or infinities,
// which JSON cannot carry.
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
} from "@rackwalk/contract";
import fc from "fast-check";
import type { SessionKey, UserId } from "../../../src/auth/session-store.js";
import type { OperationRecord } from "../../../src/storage/storage.js";

const STATUSES: readonly OperationStatus[] = [
  "Submitted",
  "In_Progress",
  "Succeeded",
  "Failed",
  "Timed_Out",
];

const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  "Authentication",
  "Authorization",
  "Not_Found",
  "Conflict",
  "Rate_Limited",
  "Timeout",
  "Provider_Error",
];

const text = fc.string({ unit: "grapheme", maxLength: 12 });
const epochMs = fc.integer({ min: 0, max: 4_102_444_800_000 });

/** A scalar that survives JSON: a string, a boolean, or a finite number other than -0. */
export const arbJsonScalar: fc.Arbitrary<FieldScalar> = fc.oneof(
  text,
  fc.boolean(),
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)),
);

const arbTarget: fc.Arbitrary<OperationTargetInfo> = fc
  .record(
    {
      connectionId: fc.constantFrom("conn-a", "conn-b").map((id) => id as ConnectionId),
      providerId: text,
      component: fc.boolean(),
      name: text,
      entityName: text,
    },
    { requiredKeys: ["connectionId", "providerId", "component", "name"] },
  )
  .map(({ connectionId, providerId, component, name, entityName }) => ({
    key: (component ? `${connectionId}:vif:${providerId}` : `${connectionId}:vm:${providerId}`) as
      | EntityKey
      | ComponentKey,
    kind: (component ? "Virtual_Interface" : "VM") as KindName,
    name,
    ...(entityName === undefined ? {} : { entityName }),
    connectionId,
    dataHall: `${connectionId}:eu-west-1` as DataHallId,
  }));

/** An OperationRecord with the given identifier (file header). */
export function arbOperationRecord(id: OperationId): fc.Arbitrary<OperationRecord> {
  return fc
    .record(
      {
        operation: fc
          .constantFrom("Power_On", "Power_Off", "Reboot", "Disconnect_Interface")
          .map((name) => name as OperationName),
        target: arbTarget,
        status: fc.constantFrom(...STATUSES),
        submittedAt: epochMs,
        completedAt: epochMs,
        errorCategory: fc.constantFrom(...ERROR_CATEGORIES),
        message: text,
        requestId: text,
        completion: fc.constantFrom("accepted" as const, "completed" as const),
        latestState: arbJsonScalar,
        sessionKey: text.map((key) => key as SessionKey),
        userId: fc.tuple(text, text).map((pair) => JSON.stringify(pair) as UserId),
        submittedBy: text,
        expected: arbJsonScalar,
        selfLoop: fc.boolean(),
        inProgressSince: epochMs,
      },
      {
        requiredKeys: [
          "operation",
          "target",
          "status",
          "submittedAt",
          "sessionKey",
          "userId",
          "submittedBy",
          "expected",
          "selfLoop",
        ],
      },
    )
    .map((fields): OperationRecord => ({ id, ...fields }));
}

/** One step of a sequence over the active Operations table. */
export type OperationStorageStep =
  | { readonly kind: "save"; readonly record: OperationRecord }
  | { readonly kind: "delete"; readonly id: OperationId };

/**
 * A sequence of saves and deletes over a small pool of UUID identifiers, so that a save replaces
 * an earlier record of the same identifier, a delete removes a stored record, and a delete of an
 * identifier that is not stored also occurs.
 */
export function arbOperationStorageSteps(): fc.Arbitrary<OperationStorageStep[]> {
  return fc
    .uniqueArray(
      fc.uuid().map((uuid) => uuid as OperationId),
      { minLength: 1, maxLength: 5 },
    )
    .chain((ids) => {
      const id = fc.constantFrom(...ids);
      const step: fc.Arbitrary<OperationStorageStep> = fc.oneof(
        {
          weight: 3,
          arbitrary: id
            .chain(arbOperationRecord)
            .map((record) => ({ kind: "save" as const, record })),
        },
        { weight: 1, arbitrary: id.map((opId) => ({ kind: "delete" as const, id: opId })) },
      );
      return fc.array(step, { maxLength: 25 });
    });
}
