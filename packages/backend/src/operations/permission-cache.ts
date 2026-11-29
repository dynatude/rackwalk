// The permission cache (vm-operations design choice 9): the Operation_Permissions that the
// Cloud_Adapters determined, per Session and Cloud_Connection. A Session holds at most one
// Cloud_Identity per Cloud_Connection, so `(SessionKey, ConnectionId, target, OperationName)`
// identifies the Cloud_Identity's Operation_Permission.
//
// An entry is used for less than 5 minutes after it was determined (Req 6.6). The entries of a
// Session and Cloud_Connection are dropped when the vault reports `connected` for the pair, and
// the entries of a Session when the Session ends. An Authorization failure writes Refused through
// `set` (Req 7.6). The clock is injected, so tests run on fake time.
import type {
  ComponentKey,
  ConnectionId,
  EntityKey,
  OperationName,
  OperationPermission,
} from "@rackwalk/contract";
import type { Clock } from "../adapters/runtime.js";
import type { SessionKey } from "../auth/session-store.js";

/** How long a determined Operation_Permission is used: 5 minutes (Req 6.6). */
export const PERMISSION_CACHE_EXPIRY_MS = 5 * 60 * 1000;

interface CachedPermission {
  readonly permission: OperationPermission;
  /** Epoch milliseconds at which the Operation_Permission was determined. */
  readonly determinedAt: number;
}

type Target = EntityKey | ComponentKey;

/** The entries of one Session and Cloud_Connection, keyed by target, then Operation. */
type ConnectionEntries = Map<Target, Map<OperationName, CachedPermission>>;

export class PermissionCache {
  readonly #clock: Clock;
  readonly #sessions = new Map<SessionKey, Map<ConnectionId, ConnectionEntries>>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /**
   * The cached Operation_Permission, or undefined where none was determined less than 5 minutes
   * ago since the last `connected` notice for the pair. An expired entry is dropped.
   */
  get(
    session: SessionKey,
    connection: ConnectionId,
    target: Target,
    operation: OperationName,
  ): OperationPermission | undefined {
    const byOperation = this.#sessions.get(session)?.get(connection)?.get(target);
    const entry = byOperation?.get(operation);
    if (byOperation === undefined || entry === undefined) {
      return undefined;
    }
    if (this.#clock.now() - entry.determinedAt >= PERMISSION_CACHE_EXPIRY_MS) {
      byOperation.delete(operation);
      return undefined;
    }
    return entry.permission;
  }

  /** Records an Operation_Permission determined now, replacing any earlier one. */
  set(
    session: SessionKey,
    connection: ConnectionId,
    target: Target,
    operation: OperationName,
    permission: OperationPermission,
  ): void {
    let byConnection = this.#sessions.get(session);
    if (byConnection === undefined) {
      byConnection = new Map();
      this.#sessions.set(session, byConnection);
    }
    let byTarget = byConnection.get(connection);
    if (byTarget === undefined) {
      byTarget = new Map();
      byConnection.set(connection, byTarget);
    }
    let byOperation = byTarget.get(target);
    if (byOperation === undefined) {
      byOperation = new Map();
      byTarget.set(target, byOperation);
    }
    byOperation.set(operation, { permission, determinedAt: this.#clock.now() });
  }

  /** The vault reported `connected` for the pair: drops its entries (Req 6.6). */
  connected(session: SessionKey, connection: ConnectionId): void {
    const byConnection = this.#sessions.get(session);
    byConnection?.delete(connection);
    if (byConnection?.size === 0) {
      this.#sessions.delete(session);
    }
  }

  /** The Session ended: drops all of its entries. */
  endSession(session: SessionKey): void {
    this.#sessions.delete(session);
  }
}
