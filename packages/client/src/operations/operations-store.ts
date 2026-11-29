// The Session's Operation list and the Operation notifications of the Notification_Center
// (vm-operations design.md, "operations/operations-store.ts"; Property 20; tasks.md, task 9.3;
// Requirement 5, criteria 5, 7, 10, 11, 22, 23, and 26; Requirement 6, criterion 8).
//
// A pure reducer plus a thin subscribable wrapper. The reducer takes two inputs as plain values:
// the list of `GET /api/operations` on load and on each reconnect (Req 5.23), and each
// `OperationUpdateMessage` of the State_Sync socket (Req 5.22). The caller fetches and listens;
// this module does no I/O.
//
// Merging. The list holds each Operation once, keyed by its id, in the order of submission. A
// newer value replaces the held one unless it would move the Operation_Status backwards
// (Submitted, then In_Progress, then a terminal status), because the GET answer and an update
// message can arrive in either order, and a terminal Operation_Status never changes (Req 5.3).
// Operations that the client holds and a GET answer lacks stay in the list: the backend never
// drops an Operation from a Session's list, so such an Operation came from an update message that
// overtook the answer.
//
// Notifications. The reducer raises one notification per Operation, on the first terminal status
// that it learns, whether from an update message or from a GET answer, so an Operation that ended
// while the client was disconnected is still notified after the reconnect. The ids that have been
// notified are kept apart from the notifications, so dismissing a notification never brings it
// back. A reloaded page starts with an empty state, so its first GET answer notifies each
// Operation of the Session that has already ended.
//
// The notifications follow the shape of `health/notifications.ts`: a `kind` discriminant, an `id`
// by which the Notification_Center keys its rendering, the `connectionId`, and the structured
// content that `operationNotificationText` formats.
import { type ReadonlySignal, signal } from "@preact/signals";
import type {
  ConnectionId,
  ErrorCategory,
  FieldScalar,
  OperationId,
  OperationName,
  OperationStatus,
  OperationTargetInfo,
  OperationUpdateMessage,
  SessionOperation,
} from "@rackwalk/contract";
import { spokenKind } from "../a11y/announcements.js";

/** The statement of Req 5.26 for an Operation that the provider only accepted. */
export const ACCEPTED_NO_COMPLETION = "accepted, no completion reported";

/** The text for a latest reported state that the provider did not report (Req 5.10). */
export const STATE_NOT_REPORTED = "not reported";

interface OperationNotificationBase {
  id: string;
  connectionId: ConnectionId;
  operationId: OperationId;
  operation: OperationName;
  /** The target's kind and name and, for a Component target, the entity's name. */
  target: OperationTargetInfo;
  /** The provider's request identifier, where it returned one (Req 6.8). */
  requestId: string | null;
}

/** The success notification of an Operation (Req 5.5, 5.26). */
export interface OperationSucceededNotification extends OperationNotificationBase {
  kind: "operation-succeeded";
  /** True where the provider reported only that it accepted the Operation (Req 5.26). */
  acceptedOnly: boolean;
}

/** The failure notification of an Operation (Req 5.7). */
export interface OperationFailedNotification extends OperationNotificationBase {
  kind: "operation-failed";
  /** Null only when the backend sent none, which Req 7.3 rules out. */
  errorCategory: ErrorCategory | null;
  /** The provider error message or the Operation_Service's message; null when none was sent. */
  message: string | null;
}

/** The timeout notification of an Operation (Req 5.10). */
export interface OperationTimedOutNotification extends OperationNotificationBase {
  kind: "operation-timed-out";
  /** The target's latest reported state; null when the provider reported none. */
  latestState: FieldScalar | null;
}

/** A notification of the Notification_Center about one Operation's terminal status. */
export type OperationNotification =
  | OperationSucceededNotification
  | OperationFailedNotification
  | OperationTimedOutNotification;

/** The reducer state: the Session's Operations, the notifications, and the notified ids. */
export interface OperationsState {
  /** Every Operation of the Session, ordered by submission time, then by id (Req 5.11). */
  readonly operations: readonly SessionOperation[];
  /** The notifications that have not been dismissed, oldest first. */
  readonly notifications: readonly OperationNotification[];
  /** The ids of the Operations that have been notified, dismissed or not. */
  readonly notified: ReadonlySet<OperationId>;
}

export const EMPTY_OPERATIONS: OperationsState = {
  operations: [],
  notifications: [],
  notified: new Set(),
};

/** True for Succeeded, Failed, and Timed_Out. */
export function isTerminal(status: OperationStatus): boolean {
  return status === "Succeeded" || status === "Failed" || status === "Timed_Out";
}

function rank(status: OperationStatus): number {
  if (status === "Submitted") return 0;
  if (status === "In_Progress") return 1;
  return 2;
}

/** Whether `incoming` replaces `held`: never past a terminal status, never backwards. */
function replaces(held: SessionOperation, incoming: SessionOperation): boolean {
  if (isTerminal(held.status)) return false;
  return rank(incoming.status) >= rank(held.status);
}

function bySubmission(a: SessionOperation, b: SessionOperation): number {
  if (a.submittedAt !== b.submittedAt) return a.submittedAt - b.submittedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The notification of one Operation in a terminal status; null for any other status. */
export function operationNotification(op: SessionOperation): OperationNotification | null {
  const base: OperationNotificationBase = {
    id: `operation:${op.id}`,
    connectionId: op.target.connectionId,
    operationId: op.id,
    operation: op.operation,
    target: op.target,
    requestId: op.requestId ?? null,
  };
  switch (op.status) {
    case "Succeeded":
      return { ...base, kind: "operation-succeeded", acceptedOnly: op.completion === "accepted" };
    case "Failed":
      return {
        ...base,
        kind: "operation-failed",
        errorCategory: op.errorCategory ?? null,
        message: op.message ?? null,
      };
    case "Timed_Out":
      return { ...base, kind: "operation-timed-out", latestState: op.latestState ?? null };
    default:
      return null;
  }
}

function merge(state: OperationsState, incoming: readonly SessionOperation[]): OperationsState {
  const byId = new Map<OperationId, SessionOperation>();
  for (const op of state.operations) byId.set(op.id, op);
  let changed = false;
  for (const op of incoming) {
    const held = byId.get(op.id);
    if (held === undefined || replaces(held, op)) {
      byId.set(op.id, op);
      changed = true;
    }
  }
  if (!changed) return state;

  const operations = [...byId.values()].sort(bySubmission);
  const added: OperationNotification[] = [];
  for (const op of operations) {
    if (state.notified.has(op.id)) continue;
    const notification = operationNotification(op);
    if (notification !== null) added.push(notification);
  }
  if (added.length === 0) return { ...state, operations };
  return {
    operations,
    notifications: [...state.notifications, ...added],
    notified: new Set([...state.notified, ...added.map((n) => n.operationId)]),
  };
}

/** Takes the Session's Operations of a `GET /api/operations` answer, on load or reconnect (Req 5.23). */
export function applySessionOperations(
  state: OperationsState,
  operations: readonly SessionOperation[],
): OperationsState {
  return merge(state, operations);
}

/** Takes one `OperationUpdateMessage` of the State_Sync socket (Req 5.22). */
export function applyOperationUpdate(
  state: OperationsState,
  message: OperationUpdateMessage,
): OperationsState {
  return merge(state, [message.operation]);
}

/** Removes one notification; its Operation stays notified, so it is not raised again. */
export function dismissOperationNotification(state: OperationsState, id: string): OperationsState {
  const notifications = state.notifications.filter((n) => n.id !== id);
  return notifications.length === state.notifications.length ? state : { ...state, notifications };
}

// ---- Texts ------------------------------------------------------------------------------------

/** An Operation name as it is shown: underscores as spaces. */
export function operationLabel(operation: OperationName): string {
  return operation.replaceAll("_", " ");
}

/** The target's kind and name and, for a Component target, the entity's name. */
export function targetLabel(target: OperationTargetInfo): string {
  const own = `${spokenKind(target.kind)} ${target.name}`;
  return target.entityName === undefined ? own : `${own} of ${target.entityName}`;
}

/** The statement of Req 5.26 for a list entry; null unless the provider only accepted it. */
export function completionNote(op: SessionOperation): string | null {
  return op.status === "Succeeded" && op.completion === "accepted" ? ACCEPTED_NO_COMPLETION : null;
}

/** The text of one Operation notification (Req 5.5, 5.7, 5.10, 5.26). */
export function operationNotificationText(notification: OperationNotification): string {
  const what = `${operationLabel(notification.operation)} on ${targetLabel(notification.target)}`;
  switch (notification.kind) {
    case "operation-succeeded":
      return notification.acceptedOnly
        ? `${what} succeeded: the provider accepted the Operation and reports no completion.`
        : `${what} succeeded.`;
    case "operation-failed": {
      const category = notification.errorCategory ?? "Unknown error";
      const message = notification.message === null ? "" : ` ${notification.message}`;
      return `${what} failed (${category}).${message}`;
    }
    case "operation-timed-out": {
      const state =
        notification.latestState === null ? STATE_NOT_REPORTED : String(notification.latestState);
      return `${what} timed out. Latest reported state: ${state}.`;
    }
  }
}

// ---- Subscribable wrapper ---------------------------------------------------------------------

/** The Session's Operations and their notifications as signals, over the pure reducer. */
export class OperationsStore {
  readonly #state = signal<OperationsState>(EMPTY_OPERATIONS);

  /** The whole reducer state. */
  get state(): ReadonlySignal<OperationsState> {
    return this.#state;
  }

  /** The current reducer state, without subscribing. */
  peek(): OperationsState {
    return this.#state.peek();
  }

  /** Calls `listener` with the current state now and after each change; returns the unsubscribe. */
  subscribe(listener: (state: OperationsState) => void): () => void {
    return this.#state.subscribe(listener);
  }

  /** Takes the list of a `GET /api/operations` answer, on load or reconnect (Req 5.23). */
  load(operations: readonly SessionOperation[]): void {
    this.#set(applySessionOperations(this.#state.peek(), operations));
  }

  /** Takes one `OperationUpdateMessage` (Req 5.22). */
  takeUpdate(message: OperationUpdateMessage): void {
    this.#set(applyOperationUpdate(this.#state.peek(), message));
  }

  dismissNotification(id: string): void {
    this.#set(dismissOperationNotification(this.#state.peek(), id));
  }

  #set(next: OperationsState): void {
    if (next !== this.#state.peek()) this.#state.value = next;
  }
}
