// The Operation_Status lifecycle (vm-operations design, Data Models, "Backend records"). A pure
// reducer: the Operation_Service feeds it the events of the Cloud_Adapter, its timers, and the
// State_Sync steps, and stores and sends what it returns.
import type {
  ErrorCategory,
  FieldScalar,
  FieldValue,
  OperationName,
  OperationStatus,
} from "@rackwalk/contract";
import type { OperationRecord } from "../storage/storage.js";

export type { OperationRecord };

/** One event that can change an Operation's record. */
export type LifecycleEvent =
  /** The Cloud_Adapter acknowledged the request (Req 5.13). */
  | { kind: "acknowledged"; requestId?: string }
  /** The request received no response within 30 seconds (Req 7.2). */
  | { kind: "no-response" }
  /** The Cloud_Adapter rejected the request or reported a failure (Req 5.6, 5.14, 7.1). */
  | { kind: "failed"; category: ErrorCategory; message: string }
  /** A full refresh, Change_Event, or on-demand read reported the target's state (Req 5.4). */
  | { kind: "observed"; state: FieldValue | undefined }
  /** An on-demand read of the target returned not found (Req 7.4). */
  | { kind: "not-found" }
  /** The provider completed or only accepted the Operation (Req 5.18, 5.19). */
  | { kind: "completion"; completion: "accepted" | "completed" }
  /** An accepted Force_Power_Off replaced the Operation (Req 3.12, 3.24). */
  | { kind: "preempted"; by: { operation: OperationName; submittedBy: string } }
  /** The Operation_Timeout passed and the on-demand read returned or gave no result (Req 5.9). */
  | { kind: "timed-out"; latestState: FieldScalar | null };

/** The message of an Operation that a not-found read failed (Req 7.4). */
export const NOT_FOUND_MESSAGE = "The target was not found at the provider.";

/** The message of a Timed_Out Operation (Req 5.9). */
export const TIMED_OUT_MESSAGE = "The Operation did not complete within the Operation_Timeout.";

const TERMINAL: ReadonlySet<OperationStatus> = new Set(["Succeeded", "Failed", "Timed_Out"]);

/** Whether an Operation_Status is terminal: Succeeded, Failed, or Timed_Out. */
export function isTerminal(status: OperationStatus): boolean {
  return TERMINAL.has(status);
}

/**
 * Applies one lifecycle event at time `now` (epoch milliseconds). The status changes only along
 * Submitted→In_Progress, Submitted→Failed, and In_Progress→Succeeded, Failed, or Timed_Out, and a
 * terminal record is returned unchanged (Req 5.3). Each Failed and Timed_Out record gets exactly
 * one Error_Category (Req 7.3). An event that does not apply returns the record unchanged.
 */
export function operationReduce(
  record: OperationRecord,
  event: LifecycleEvent,
  now: number,
): OperationRecord {
  if (isTerminal(record.status)) return record;
  const submitted = record.status === "Submitted";
  switch (event.kind) {
    case "acknowledged": {
      const requestId = event.requestId === undefined ? {} : { requestId: event.requestId };
      // Already In_Progress through `no-response`: only the request identifier is recorded.
      if (!submitted) return event.requestId === undefined ? record : { ...record, ...requestId };
      return { ...record, ...requestId, status: "In_Progress", inProgressSince: now };
    }
    case "no-response":
      return submitted ? { ...record, status: "In_Progress", inProgressSince: now } : record;
    case "failed":
      return fail(record, event.category, event.message, now);
    case "not-found":
      return fail(record, "Not_Found", NOT_FOUND_MESSAGE, now);
    case "preempted":
      return fail(
        record,
        "Conflict",
        `Replaced by ${event.by.operation} of ${event.by.submittedBy}.`,
        now,
      );
    case "observed":
      // Req 5.4; a self-loop Operation succeeds through `completion` only (Req 5.18).
      if (submitted || record.selfLoop || event.state !== record.expected) return record;
      return succeed(record, now);
    case "completion": {
      const recorded: OperationRecord = { ...record, completion: event.completion };
      return !submitted && record.selfLoop ? succeed(recorded, now) : recorded;
    }
    case "timed-out":
      if (submitted) return record;
      return {
        ...withoutError(record),
        status: "Timed_Out",
        completedAt: now,
        errorCategory: "Timeout",
        message: TIMED_OUT_MESSAGE,
        ...(event.latestState === null ? {} : { latestState: event.latestState }),
      };
  }
}

function fail(
  record: OperationRecord,
  category: ErrorCategory,
  message: string,
  now: number,
): OperationRecord {
  return { ...record, status: "Failed", completedAt: now, errorCategory: category, message };
}

function succeed(record: OperationRecord, now: number): OperationRecord {
  return { ...withoutError(record), status: "Succeeded", completedAt: now };
}

/** The record without an Error_Category, so that only Failed and Timed_Out carry one. */
function withoutError(record: OperationRecord): OperationRecord {
  const { errorCategory: _errorCategory, ...rest } = record;
  return rest;
}
