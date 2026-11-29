// The per-Session list of Operations (vm-operations Req 5.11, 5.23, design choice 8): every
// Operation that the Session submitted, newest first, with its current status. The list lives in
// memory with the Session and ends with it. At most 1,000 Operations are kept per Session; adding
// one more drops the oldest.
import type { OperationId, SessionOperation } from "@rackwalk/contract";
import type { SessionKey } from "../auth/session-store.js";

/** The most Operations that the list keeps per Session. */
export const SESSION_OPERATIONS_CAP = 1000;

export class SessionOperations {
  readonly #cap: number;
  /** Per Session, newest first. */
  readonly #lists = new Map<SessionKey, SessionOperation[]>();

  constructor(cap: number = SESSION_OPERATIONS_CAP) {
    if (!Number.isInteger(cap) || cap < 1) {
      throw new RangeError(`The Session list cap must be a positive integer, got ${cap}.`);
    }
    this.#cap = cap;
  }

  /** Adds a newly accepted Operation at the front, dropping the oldest beyond the cap. */
  add(session: SessionKey, operation: SessionOperation): void {
    let list = this.#lists.get(session);
    if (list === undefined) {
      list = [];
      this.#lists.set(session, list);
    }
    list.unshift(operation);
    if (list.length > this.#cap) {
      list.length = this.#cap;
    }
  }

  /**
   * Replaces the Operation with the same id in place, keeping its position. Returns false where
   * the Session's list does not hold it (the Session ended or the Operation was dropped).
   */
  update(session: SessionKey, operation: SessionOperation): boolean {
    const list = this.#lists.get(session);
    const index = list?.findIndex((entry) => entry.id === operation.id) ?? -1;
    if (list === undefined || index < 0) {
      return false;
    }
    list[index] = operation;
    return true;
  }

  /** The Operation with that id in the Session's list, or undefined. */
  get(session: SessionKey, id: OperationId): SessionOperation | undefined {
    return this.#lists.get(session)?.find((entry) => entry.id === id);
  }

  /** The Session's Operations, newest first; empty for a Session with none. */
  list(session: SessionKey): SessionOperation[] {
    return [...(this.#lists.get(session) ?? [])];
  }

  /** The Session ended: drops its list. */
  endSession(session: SessionKey): void {
    this.#lists.delete(session);
  }
}
