// The per-client projection of a State_Sync update (design.md, Data Models, "Wire contract";
// design choice 7; Req 8.12, 8.13, 8.14; access-and-audit design choice 9, Req 2.6). Pure: no I/O.
//
// Each Rackwalk_Client receives, of one `StateSyncUpdate`:
// - every `data-hall-list` part (Req 8.12);
// - the `hall` part of each Data_Hall that the client has open, whole (Req 8.12);
// - of the `hall` part of every other Data_Hall, only its `data-hall-health` change, without
//   relationships, and nothing where the part holds no such change (Req 8.13);
// - every `critical-equipment` part, whichever Data_Hall it names (Req 8.13, 8.14).
// The parts keep the order of the update. The projection shares the parts it keeps whole with the
// update and changes neither.
//
// The view (access-and-audit design choice 9). The error recorded with a Cloud_Connection's
// Unavailable mark reaches Administrators only (access-and-audit Req 2.6). A client of the
// `administrator` view receives the projection above unchanged. For a client of the `member` view,
// each `connection-status` change of a kept `hall` part carries the status without
// `unavailableError`. A part whose statuses carry no `unavailableError` is shared unchanged, so
// both views receive the same parts while no Cloud_Connection is Unavailable with an error.
import {
  type CloudConnectionStatus,
  type DataHallId,
  type HallChange,
  type HallPart,
  isPermitted,
  type Role,
  type StateSyncPart,
  type StateSyncUpdate,
} from "@rackwalk/contract";

/**
 * The view of the hall data that a request or socket receives: `administrator` exactly when the
 * Role's permitted actions include `view-administrator-records`, else `member`
 * (access-and-audit design choice 9).
 */
export type HallDataView = "member" | "administrator";

/** The HallDataView of a Role (access-and-audit design choice 9). */
export function hallDataViewOf(role: Role): HallDataView {
  return isPermitted(role, "view-administrator-records") ? "administrator" : "member";
}

/**
 * The HallDataView of a request's Session (access-and-audit design choice 9): that of its Role,
 * and `member` without a Session, so a request that reaches a hall data route without one
 * receives no Unavailable error (fail-closed). Takes any value with a `role`, such as the
 * `Session` of `auth/session-store.ts`.
 */
export function viewOf(session: { readonly role: Role } | undefined): HallDataView {
  return session === undefined ? "member" : hallDataViewOf(session.role);
}

/**
 * The Cloud_Connection_Status as the view receives it: unchanged for `administrator`, without
 * `unavailableError` for `member` (access-and-audit Req 2.6). Returns the given object where
 * nothing is removed, and never changes it.
 */
export function redactStatus(
  status: CloudConnectionStatus,
  view: HallDataView,
): CloudConnectionStatus {
  if (view === "administrator" || status.unavailableError === undefined) {
    return status;
  }
  const { unavailableError: _removed, ...rest } = status;
  return rest;
}

/** The `hall` part for the `member` view: the same part where no status changes. */
function redactHallPart(part: HallPart): HallPart {
  if (
    !part.changes.some(
      (change) =>
        change.change === "connection-status" && change.status.unavailableError !== undefined,
    )
  ) {
    return part;
  }
  return {
    ...part,
    changes: part.changes.map((change) =>
      change.change === "connection-status"
        ? { change: "connection-status", status: redactStatus(change.status, "member") }
        : change,
    ),
  };
}

/**
 * The parts of the update that a client with the given open Data_Halls and view receives. Its
 * `parts` are empty where the client receives nothing of the update.
 */
export function projectUpdate(
  update: StateSyncUpdate,
  openDataHalls: ReadonlySet<DataHallId>,
  view: HallDataView,
): StateSyncUpdate {
  const parts: StateSyncPart[] = [];
  for (const part of update.parts) {
    if (part.kind !== "hall") {
      parts.push(part);
      continue;
    }
    if (openDataHalls.has(part.dataHall)) {
      parts.push(view === "member" ? redactHallPart(part) : part);
      continue;
    }
    const health = part.changes.filter(
      (change): change is Extract<HallChange, { change: "data-hall-health" }> =>
        change.change === "data-hall-health",
    );
    if (health.length > 0) {
      parts.push({
        kind: "hall",
        dataHall: part.dataHall,
        changes: health,
        associations: { added: [], removed: [] },
      });
    }
  }
  return { connectionId: update.connectionId, parts };
}
