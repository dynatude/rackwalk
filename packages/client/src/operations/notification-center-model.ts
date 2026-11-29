// The texts that the Notification_Center shows for Operations (vm-operations tasks.md, task 9.12;
// Requirement 5, criteria 11 and 26; Requirement 6, criterion 8). Pure.
//
// - `operationListRows` gives one row per Operation of the Session, newest submission first: the
//   Operation, the target's kind and name with the entity's name for a Component target, the
//   Operation_Status, the submission and completion times, the statement of Req 5.26 where the
//   provider only accepted the Operation, and the provider's request identifier where it returned
//   one.
// - `requestNoticeText` gives the text of a request that the Rackwalk_Backend did not accept, so
//   the User learns why an Operation did not start.
import type { OperationName, OperationStatus, SessionOperation } from "@rackwalk/contract";
import { timeText } from "../panels/format.js";
import { completionNote, operationLabel, targetLabel } from "./operations-store.js";

/** The heading of the Operation list. */
export const OPERATION_LIST_HEADING = "Operations in this Session";

/** The text of an Operation_Status as the list shows it. */
export const OPERATION_STATUS_TEXT: Readonly<Record<OperationStatus, string>> = {
  Submitted: "Submitted",
  In_Progress: "In progress",
  Succeeded: "Succeeded",
  Failed: "Failed",
  Timed_Out: "Timed out",
};

/** One row of the Operation list. */
export interface OperationListRow {
  readonly id: string;
  readonly operation: string;
  readonly target: string;
  readonly status: string;
  readonly submitted: string;
  /** The completion time, or "Not completed" for an Operation that has not ended. */
  readonly completed: string;
  /** The statement of Req 5.26, or null. */
  readonly note: string | null;
  /** "Request ID …", or null where the provider returned none (Req 6.8). */
  readonly requestId: string | null;
}

/** The text for an Operation that has not ended. */
export const NOT_COMPLETED_TEXT = "Not completed";

/** The request identifier as shown (Req 6.8), or null where none was returned. */
export function requestIdText(requestId: string | null | undefined): string | null {
  return requestId === undefined || requestId === null || requestId === ""
    ? null
    : `Request ID ${requestId}`;
}

/** The rows of the Operation list, newest submission first (Req 5.11). */
export function operationListRows(operations: readonly SessionOperation[]): OperationListRow[] {
  return [...operations].reverse().map((op) => ({
    id: op.id,
    operation: operationLabel(op.operation),
    target: targetLabel(op.target),
    status: OPERATION_STATUS_TEXT[op.status],
    submitted: timeText(op.submittedAt),
    completed: op.completedAt === undefined ? NOT_COMPLETED_TEXT : timeText(op.completedAt),
    note: completionNote(op),
    requestId: requestIdText(op.requestId),
  }));
}

/** The text of an Operation request that the Rackwalk_Backend did not accept. */
export function requestNoticeText(
  operation: OperationName,
  targetName: string,
  reason: string,
): string {
  return `${operationLabel(operation)} on ${targetName} was not started: ${reason}`;
}
