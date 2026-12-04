// The Audit_Entry builder (access-and-audit design.md, design choices 12 and 13; Data Models,
// "Backend: Audit_Entry").
//
// An AuditEvent is what a Rackwalk_Backend component reports: the event type and the fields that
// its Audit_Entry needs. `buildAuditEntry` turns one event into one AuditEntry, and `auditLine`
// writes the entry as one JSON line. Both are pure: the entry identifier and the time come from the
// caller (the AuditLog draws a random UUID and reads its Clock), so the same event, identifier, and
// time always give the same line.
//
// Rules:
// - The Audit_Outcome comes from a fixed table per event type: `sign-in-failed` Failed,
//   `session-timeout` Timed_Out, `authorization-error` Rejected, every other event of this spec
//   Succeeded (Req 4.1, 4.3).
// - Every entry records the identifier, the event type, the User identity, the Role, the UTC
//   timestamp, the client IP address, the action, the target where the action has one, the outcome,
//   and the reason where there is one (Req 4.4). The Role is `null` where no Role exists yet, as for
//   a failed sign-in (Open point 6), and a failed sign-in without an identity records `unknown`
//   (Req 4.5).
// - No credential or secret reaches an entry (Req 4.9). The event types hold no field of a secret
//   type, which the compile-time checks at the end of the file enforce (a `SecretValue`, a
//   `SecretText`, or `CloudCredentials` has methods and so is no JSON), and the builder copies the
//   named fields only, so a property that a caller adds to an event object never reaches the entry.
//   A reason is fixed text, a name, or the error text that the Identity_Provider or the provider
//   returned.
// - The timestamp is the time in epoch milliseconds written as ISO 8601 UTC with milliseconds.
//
// administration (administration design.md, "Audit_Entry additions"; administration Req 4.1, 4.3)
// adds one success event and one `-failed` event per change type. The success event is the entry
// written before the change takes effect and has the outcome Accepted; the `-failed` event is the
// second entry of a change that failed afterwards and has the outcome Failed and the reason. Both
// record the change type as the action and the affected Cloud_Connection, or the Data_Hall that the
// applied definition names, as the target, so a failure names the same action and target as its
// success event.
//
// keyless-connections (design choice 15; criterion 2.23) adds the start and stop of reading with a
// Reading_Cloud_Identity (Succeeded, action `use-cloud-identity`, a stop with its fixed reason) and
// the pass (Succeeded) and fail (Failed, the provider's error code as the reason) of an Azure
// ownership check (action `manage-cloud-connections`). Each records the Cloud_Connection as the
// target and the Cloud_Identity name.
import type {
  Brand,
  ConnectionId,
  DataHallId,
  ExpectTrue,
  IsJson,
  RackwalkAction,
  Role,
} from "@rackwalk/contract";

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/** The event types of access-and-audit. */
export type AccessAuditEventType =
  | "sign-in"
  | "sign-in-failed"
  | "sign-out"
  | "session-timeout"
  | "session-end"
  | "cloud-sign-in"
  | "cloud-sign-in-failed"
  | "cloud-identity-disconnected"
  | "cloud-identity-expired"
  | "authorization-error";

/** The event types of administration: a success and a `-failed` event per change type (Req 4.1, 4.3). */
export type AdminAuditEventType =
  | "cloud-connection-created"
  | "cloud-connection-create-failed"
  | "cloud-connection-changed"
  | "cloud-connection-change-failed"
  | "cloud-connection-deleted"
  | "cloud-connection-delete-failed"
  | "layout-definition-applied"
  | "layout-definition-apply-failed"
  | "topology-definition-applied"
  | "topology-definition-apply-failed";

/**
 * The event types of keyless-connections (design choice 15; criterion 2.23): the start and stop of
 * reading with a Reading_Cloud_Identity, and the pass and fail of an Azure ownership check.
 */
export type KeylessAuditEventType =
  | "cloud-connection-reader-started"
  | "cloud-connection-reader-stopped"
  | "azure-ownership-check"
  | "azure-ownership-check-failed";

/** Every event type. */
export type AuditEventType = AccessAuditEventType | AdminAuditEventType | KeylessAuditEventType;

/** Every event type of access-and-audit. */
export const ACCESS_AUDIT_EVENT_TYPES = Object.freeze([
  "sign-in",
  "sign-in-failed",
  "sign-out",
  "session-timeout",
  "session-end",
  "cloud-sign-in",
  "cloud-sign-in-failed",
  "cloud-identity-disconnected",
  "cloud-identity-expired",
  "authorization-error",
] as const satisfies readonly AccessAuditEventType[]);

/** Every event type of administration. */
export const ADMIN_AUDIT_EVENT_TYPES = Object.freeze([
  "cloud-connection-created",
  "cloud-connection-create-failed",
  "cloud-connection-changed",
  "cloud-connection-change-failed",
  "cloud-connection-deleted",
  "cloud-connection-delete-failed",
  "layout-definition-applied",
  "layout-definition-apply-failed",
  "topology-definition-applied",
  "topology-definition-apply-failed",
] as const satisfies readonly AdminAuditEventType[]);

/** Every event type of keyless-connections. */
export const KEYLESS_AUDIT_EVENT_TYPES = Object.freeze([
  "cloud-connection-reader-started",
  "cloud-connection-reader-stopped",
  "azure-ownership-check",
  "azure-ownership-check-failed",
] as const satisfies readonly KeylessAuditEventType[]);

/** Every event type. */
export const AUDIT_EVENT_TYPES = Object.freeze([
  ...ACCESS_AUDIT_EVENT_TYPES,
  ...ADMIN_AUDIT_EVENT_TYPES,
  ...KEYLESS_AUDIT_EVENT_TYPES,
] as const satisfies readonly AuditEventType[]);

/**
 * The change type that an administration entry records as its action (administration Req 4.1).
 * It is no Permission_Matrix action: the gate checks that one on the route.
 */
export type AdminChangeAction =
  | "create-cloud-connection"
  | "change-cloud-connection"
  | "delete-cloud-connection"
  | "apply-layout-definition"
  | "apply-topology-definition";

/**
 * The Audit_Outcome: Accepted or Rejected for the decision on a request, and Succeeded, Failed, or
 * Timed_Out for the result of an action or event.
 */
export type AuditOutcome = "Accepted" | "Rejected" | "Succeeded" | "Failed" | "Timed_Out";

/** The unique identifier of one Audit_Entry: a random UUID, version 4 (design choice 13). */
export type AuditEntryId = Brand<string, "AuditEntryId">;

/** The `record` marker that sets Audit_Entries apart from the server's log lines (design choice 12). */
export const AUDIT_RECORD_MARKER = "rackwalk-audit";

/**
 * The identity of a User as the Identity_Provider confirmed it. A `UserIdentity` of the
 * SessionStore is assignable; only `issuer`, `subject`, and `displayName` reach the entry.
 */
export interface AuditUserIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly displayName?: string;
}

/** The Cloud_Connection that a Cloud_Identity event concerns (Req 4.2). */
export interface AuditConnection {
  readonly id: ConnectionId;
  readonly name: string;
}

/**
 * The target of an entry: a Cloud_Connection, the Data_Hall that an applied Layout_Definition or
 * Topology_Definition names (administration Req 4.1), or the route of a denied request with its
 * parameters. The Data_Hall target also holds, for readability, its Cloud_Connection identifier
 * and Region name.
 */
export type AuditTarget =
  | { type: "cloud-connection"; id: ConnectionId; name: string }
  | { type: "data-hall"; id: DataHallId; connectionId: ConnectionId; regionName: string }
  | { type: "route"; path: string; params: Record<string, string> };

/** The target of a Cloud_Connection change. */
export type AuditCloudConnectionTarget = Extract<AuditTarget, { type: "cloud-connection" }>;

/** The target of a Layout_Definition or Topology_Definition application. */
export type AuditDataHallTarget = Extract<AuditTarget, { type: "data-hall" }>;

/** The fields that every event of a signed-in User carries. */
interface SessionEventBase {
  /** The User whose Session caused the event. */
  readonly user: AuditUserIdentity;
  /** The User's Role. */
  readonly role: Role;
  /**
   * The client IP address of the request that caused the event, or, for an event that no request
   * causes (a timeout, an expiry, a stop), of the Session's most recent request; `null` where none
   * is known (design choice 13).
   */
  readonly clientIp: string | null;
}

/** The reason of a failed sign-in (Req 4.5). */
export type SignInFailure =
  /** The Identity_Provider error, or a fixed reason of the sign-in routes such as an expired request. */
  | { readonly kind: "error"; readonly message: string }
  /** The person's Identity_Provider groups map to no Role (Req 1.5). */
  | { readonly kind: "no-role" };

/** Why the Auth_Service ended a Session by timeout (Req 1.7, 1.14). */
export type SessionTimeoutCause = "idle-timeout" | "max-lifetime";

/** Why a Session ended other than by sign-out or timeout (design choice 20). */
export type SessionEndCause = "backend-stopped";

/**
 * Why reading with a Reading_Cloud_Identity stopped (keyless-connections design choice 15). A
 * hand-over to another Cloud_Identity writes a stop and then a start.
 */
export type ReaderStopCause =
  | "session-ended"
  | "cloud-identity-disconnected"
  | "cloud-identity-expired"
  | "cloud-connection-deleted";

/** The fields of a start or stop of reading: the owner's Session, the Cloud_Connection, the Cloud_Identity. */
type ReaderEventBase = SessionEventBase & {
  /** The Cloud_Connection that the Reading_Cloud_Identity reads. */
  readonly connection: AuditConnection;
  /** The name of the Reading_Cloud_Identity as the provider reports it. */
  readonly cloudIdentity: string;
};

/** The fields of an Azure ownership check: the Administrator's Session, the draft, the Cloud_Identity. */
type OwnershipCheckEventBase = SessionEventBase & {
  /** The draft's Cloud_Connection identifier and name. */
  readonly connection: AuditConnection;
  /** The name of the Cloud_Identity that made the check, as the provider reports it. */
  readonly cloudIdentity: string;
};

/** An administration change that an Administrator requested, before it takes effect (Req 4.1). */
type AdminChangeEvent<
  T extends AdminAuditEventType,
  Target extends AuditTarget,
> = SessionEventBase & {
  readonly type: T;
  /** The affected Cloud_Connection, or the Data_Hall that the applied definition names. */
  readonly target: Target;
};

/** An administration change that failed after its Accepted entry was written (Req 4.3). */
type AdminChangeFailedEvent<
  T extends AdminAuditEventType,
  Target extends AuditTarget,
> = AdminChangeEvent<T, Target> & {
  /** Why the change failed: a fixed reason of Rackwalk, or the error text that the provider gave. */
  readonly reason: string;
};

/** An event that a Rackwalk_Backend component reports to the AuditLog. */
export type AuditEvent =
  /** A person signed in and a Session started (Req 4.1). */
  | (SessionEventBase & { readonly type: "sign-in" })
  /** A person failed to sign in (Req 1.5, 1.6, 4.1, 4.5). No Session and no Role exist. */
  | {
      readonly type: "sign-in-failed";
      /** The identity that the Identity_Provider returned, if any; absent records `unknown`. */
      readonly user?: AuditUserIdentity;
      readonly clientIp: string | null;
      readonly failure: SignInFailure;
    }
  /** A User signed out (Req 1.8, 4.1). */
  | (SessionEventBase & { readonly type: "sign-out" })
  /** The Auth_Service ended a Session by the Session_Idle_Timeout or Session_Max_Lifetime (Req 4.1). */
  | (SessionEventBase & { readonly type: "session-timeout"; readonly cause: SessionTimeoutCause })
  /** A Session ended because the Rackwalk_Backend stopped (design choice 20). */
  | (SessionEventBase & { readonly type: "session-end"; readonly cause: SessionEndCause })
  /** A User completed a Cloud_Sign_In (Req 3.2, 4.2). */
  | (SessionEventBase & {
      readonly type: "cloud-sign-in";
      readonly connection: AuditConnection;
      /** The name of the Cloud_Identity as the provider reports it. */
      readonly cloudIdentity: string;
    })
  /** A Cloud_Sign_In failed or the User cancelled it (Req 3.11, 4.2). */
  | (SessionEventBase & {
      readonly type: "cloud-sign-in-failed";
      readonly connection: AuditConnection;
      /** The name of the Cloud_Identity where the provider reported one. */
      readonly cloudIdentity?: string;
      /** The reason that the provider gives, or a fixed reason of Rackwalk. */
      readonly reason: string;
    })
  /** A User disconnected a Cloud_Identity (Req 3.6, 4.2). */
  | (SessionEventBase & {
      readonly type: "cloud-identity-disconnected";
      readonly connection: AuditConnection;
      readonly cloudIdentity?: string;
    })
  /** A Cloud_Identity was marked as expired (Req 3.8, 4.2). */
  | (SessionEventBase & {
      readonly type: "cloud-identity-expired";
      readonly connection: AuditConnection;
      readonly cloudIdentity?: string;
    })
  /** The Auth_Service rejected a request with an authorization error (Req 2.2, 4.3). */
  | (SessionEventBase & {
      readonly type: "authorization-error";
      /** The requested action that the Permission_Matrix denies for the Role. */
      readonly action: RackwalkAction;
      /** The target of the request, where the action has one. */
      readonly target?: AuditTarget;
    })
  // administration (Req 4.1, 4.3): a success event and a `-failed` event per change type.
  | AdminChangeEvent<"cloud-connection-created", AuditCloudConnectionTarget>
  | AdminChangeFailedEvent<"cloud-connection-create-failed", AuditCloudConnectionTarget>
  | AdminChangeEvent<"cloud-connection-changed", AuditCloudConnectionTarget>
  | AdminChangeFailedEvent<"cloud-connection-change-failed", AuditCloudConnectionTarget>
  | AdminChangeEvent<"cloud-connection-deleted", AuditCloudConnectionTarget>
  | AdminChangeFailedEvent<"cloud-connection-delete-failed", AuditCloudConnectionTarget>
  | AdminChangeEvent<"layout-definition-applied", AuditDataHallTarget>
  | AdminChangeFailedEvent<"layout-definition-apply-failed", AuditDataHallTarget>
  | AdminChangeEvent<"topology-definition-applied", AuditDataHallTarget>
  | AdminChangeFailedEvent<"topology-definition-apply-failed", AuditDataHallTarget>
  // keyless-connections (design choice 15; criterion 2.23).
  /** A Reading_Cloud_Identity started reading a Cloud_Connection. */
  | (ReaderEventBase & { readonly type: "cloud-connection-reader-started" })
  /** A Reading_Cloud_Identity stopped reading a Cloud_Connection. */
  | (ReaderEventBase & {
      readonly type: "cloud-connection-reader-stopped";
      readonly cause: ReaderStopCause;
    })
  /** An Azure ownership check of a draft passed. */
  | (OwnershipCheckEventBase & { readonly type: "azure-ownership-check" })
  /** An Azure ownership check of a draft failed. */
  | (OwnershipCheckEventBase & {
      readonly type: "azure-ownership-check-failed";
      /** The error code that the provider returned. */
      readonly errorCode: string;
    });

/** One record of the Audit_Log (Req 4.4), in the order in which the fields are written. */
export interface AuditEntry {
  record: typeof AUDIT_RECORD_MARKER;
  id: AuditEntryId;
  eventType: AuditEventType;
  user: { identity: { issuer: string; subject: string } | "unknown"; displayName?: string };
  /** `null` where no Role exists yet (Open point 6). */
  role: Role | null;
  /** ISO 8601 UTC with milliseconds. */
  timestamp: string;
  clientIp: string | null;
  /** `sign-in`, `sign-out`, `end-session`, an AdminChangeAction, or a RackwalkAction. */
  action: string;
  target?: AuditTarget;
  /** The name of the Cloud_Identity as the provider reports it (Req 4.2). */
  cloudIdentity?: string;
  outcome: AuditOutcome;
  reason?: string;
}

// ---------------------------------------------------------------------------------------------
// Fixed tables
// ---------------------------------------------------------------------------------------------

/** The Audit_Outcome of each event type (Req 4.1, 4.3). */
export const AUDIT_OUTCOME_BY_EVENT: Readonly<Record<AuditEventType, AuditOutcome>> = Object.freeze(
  {
    "sign-in": "Succeeded",
    "sign-in-failed": "Failed",
    "sign-out": "Succeeded",
    "session-timeout": "Timed_Out",
    "session-end": "Succeeded",
    "cloud-sign-in": "Succeeded",
    "cloud-sign-in-failed": "Succeeded",
    "cloud-identity-disconnected": "Succeeded",
    "cloud-identity-expired": "Succeeded",
    "authorization-error": "Rejected",
    "cloud-connection-created": "Accepted",
    "cloud-connection-create-failed": "Failed",
    "cloud-connection-changed": "Accepted",
    "cloud-connection-change-failed": "Failed",
    "cloud-connection-deleted": "Accepted",
    "cloud-connection-delete-failed": "Failed",
    "layout-definition-applied": "Accepted",
    "layout-definition-apply-failed": "Failed",
    "topology-definition-applied": "Accepted",
    "topology-definition-apply-failed": "Failed",
    "cloud-connection-reader-started": "Succeeded",
    "cloud-connection-reader-stopped": "Succeeded",
    "azure-ownership-check": "Succeeded",
    "azure-ownership-check-failed": "Failed",
  },
);

/** The recorded action of each event type other than `authorization-error`, which records its own. */
const ACTION_BY_EVENT: Readonly<Record<Exclude<AuditEventType, "authorization-error">, string>> =
  Object.freeze({
    "sign-in": "sign-in",
    "sign-in-failed": "sign-in",
    "sign-out": "sign-out",
    "session-timeout": "end-session",
    "session-end": "end-session",
    "cloud-sign-in": "use-cloud-identity",
    "cloud-sign-in-failed": "use-cloud-identity",
    "cloud-identity-disconnected": "use-cloud-identity",
    "cloud-identity-expired": "use-cloud-identity",
    "cloud-connection-created": "create-cloud-connection",
    "cloud-connection-create-failed": "create-cloud-connection",
    "cloud-connection-changed": "change-cloud-connection",
    "cloud-connection-change-failed": "change-cloud-connection",
    "cloud-connection-deleted": "delete-cloud-connection",
    "cloud-connection-delete-failed": "delete-cloud-connection",
    "layout-definition-applied": "apply-layout-definition",
    "layout-definition-apply-failed": "apply-layout-definition",
    "topology-definition-applied": "apply-topology-definition",
    "topology-definition-apply-failed": "apply-topology-definition",
    "cloud-connection-reader-started": "use-cloud-identity",
    "cloud-connection-reader-stopped": "use-cloud-identity",
    "azure-ownership-check": "manage-cloud-connections",
    "azure-ownership-check-failed": "manage-cloud-connections",
  } satisfies Record<
    Exclude<AuditEventType, "authorization-error">,
    "sign-in" | "sign-out" | "end-session" | AdminChangeAction | RackwalkAction
  >);

/** The text of each action of the Permission_Matrix, as the rows of Requirement 2 name it. */
export const ACTION_TEXT: Readonly<Record<RackwalkAction, string>> = Object.freeze({
  "view-data-halls": "view every Data_Hall, with health and details",
  "use-cloud-identity": "connect a Cloud_Identity and request Operations",
  "manage-cloud-connections": "manage Cloud_Connections",
  "manage-layout-definitions": "upload, apply, and export Layout_Definitions",
  "manage-topology-definitions": "upload, apply, and export Topology_Definitions",
  "view-administrator-records": "see the errors and records that Rackwalk keeps for Administrators",
});

/** The reason of a sign-in whose Identity_Provider groups map to no Role (Req 4.5). */
export const NO_ROLE_REASON = "The person's Identity_Provider groups map to no Role.";

/** The reason of each timeout cause. */
export const SESSION_TIMEOUT_REASON: Readonly<Record<SessionTimeoutCause, string>> = Object.freeze({
  "idle-timeout": "No User activity was reported within the Session_Idle_Timeout.",
  "max-lifetime": "The Session reached the Session_Max_Lifetime.",
});

/** The reason of each other cause of a Session end (design choice 20). */
export const SESSION_END_REASON: Readonly<Record<SessionEndCause, string>> = Object.freeze({
  "backend-stopped": "The Rackwalk_Backend stopped.",
});

/** The reason of each cause of a stop of reading (keyless-connections design choice 15). */
export const READER_STOP_REASON: Readonly<Record<ReaderStopCause, string>> = Object.freeze({
  "session-ended": "The Session ended.",
  "cloud-identity-disconnected": "The Cloud_Identity was disconnected.",
  "cloud-identity-expired": "The Cloud_Identity expired.",
  "cloud-connection-deleted": "The Cloud_Connection was deleted.",
});

/** The authorization error of a denied request: "The Role <Role> is not permitted to <action text>." */
export function authorizationReason(role: Role, action: RackwalkAction): string {
  return `The Role ${role} is not permitted to ${ACTION_TEXT[action]}.`;
}

// ---------------------------------------------------------------------------------------------
// Identifier
// ---------------------------------------------------------------------------------------------

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The AuditEntryId of a UUID version 4 in lower case, as `crypto.randomUUID()` returns it.
 * Throws a RangeError for any other value.
 */
export function auditEntryId(value: string): AuditEntryId {
  if (!UUID_V4.test(value)) {
    throw new RangeError("An Audit_Entry identifier must be a lower-case UUID version 4.");
  }
  return value as AuditEntryId;
}

// ---------------------------------------------------------------------------------------------
// Builder and line
// ---------------------------------------------------------------------------------------------

/**
 * The Audit_Entry of `event`, with the identifier `id`, at the time `now` in epoch milliseconds.
 * Pure. Throws a RangeError where `now` is no valid time.
 */
export function buildAuditEntry(event: AuditEvent, id: AuditEntryId, now: number): AuditEntry {
  const timestamp = isoTimestamp(now);
  const outcome = AUDIT_OUTCOME_BY_EVENT[event.type];
  const head = { record: AUDIT_RECORD_MARKER, id, eventType: event.type } as const;

  switch (event.type) {
    case "sign-in-failed":
      return {
        ...head,
        user: event.user === undefined ? { identity: "unknown" } : userOf(event.user),
        role: null,
        timestamp,
        clientIp: event.clientIp,
        action: ACTION_BY_EVENT[event.type],
        outcome,
        reason: event.failure.kind === "no-role" ? NO_ROLE_REASON : event.failure.message,
      };
    case "sign-in":
    case "sign-out":
      return { ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]), outcome };
    case "session-timeout":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        outcome,
        reason: SESSION_TIMEOUT_REASON[event.cause],
      };
    case "session-end":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        outcome,
        reason: SESSION_END_REASON[event.cause],
      };
    case "cloud-sign-in":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: connectionTarget(event.connection),
        cloudIdentity: event.cloudIdentity,
        outcome,
      };
    case "cloud-sign-in-failed":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: connectionTarget(event.connection),
        ...(event.cloudIdentity === undefined ? {} : { cloudIdentity: event.cloudIdentity }),
        outcome,
        reason: event.reason,
      };
    case "cloud-identity-disconnected":
    case "cloud-identity-expired":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: connectionTarget(event.connection),
        ...(event.cloudIdentity === undefined ? {} : { cloudIdentity: event.cloudIdentity }),
        outcome,
      };
    case "authorization-error":
      return {
        ...sessionPart(head, event, timestamp, event.action),
        ...(event.target === undefined ? {} : { target: copyTarget(event.target) }),
        outcome,
        reason: authorizationReason(event.role, event.action),
      };
    case "cloud-connection-created":
    case "cloud-connection-changed":
    case "cloud-connection-deleted":
    case "layout-definition-applied":
    case "topology-definition-applied":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: copyTarget(event.target),
        outcome,
      };
    case "cloud-connection-create-failed":
    case "cloud-connection-change-failed":
    case "cloud-connection-delete-failed":
    case "layout-definition-apply-failed":
    case "topology-definition-apply-failed":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: copyTarget(event.target),
        outcome,
        reason: event.reason,
      };
    case "cloud-connection-reader-started":
    case "azure-ownership-check":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: connectionTarget(event.connection),
        cloudIdentity: event.cloudIdentity,
        outcome,
      };
    case "cloud-connection-reader-stopped":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: connectionTarget(event.connection),
        cloudIdentity: event.cloudIdentity,
        outcome,
        reason: READER_STOP_REASON[event.cause],
      };
    case "azure-ownership-check-failed":
      return {
        ...sessionPart(head, event, timestamp, ACTION_BY_EVENT[event.type]),
        target: connectionTarget(event.connection),
        cloudIdentity: event.cloudIdentity,
        outcome,
        reason: event.errorCode,
      };
  }
}

/**
 * The entry as one line of JSON Lines: one JSON object, UTF-8, ending in `\n` (design choice 12).
 * `JSON.stringify` escapes every control character, including line breaks, and every lone
 * surrogate; U+2028 and U+2029, which it leaves as they are, are escaped too, so that no reader
 * splits the record. Pure.
 */
export function auditLine(entry: AuditEntry): string {
  return `${JSON.stringify(entry).replace(/[\u2028\u2029]/g, escapeCodeUnit)}\n`;
}

function escapeCodeUnit(character: string): string {
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

function isoTimestamp(now: number): string {
  if (!Number.isFinite(now)) {
    throw new RangeError(
      "The time of an Audit_Entry must be a finite number of epoch milliseconds.",
    );
  }
  // Throws a RangeError beyond the range of a Date.
  return new Date(now).toISOString();
}

function userOf(identity: AuditUserIdentity): AuditEntry["user"] {
  const user: AuditEntry["user"] = {
    identity: { issuer: identity.issuer, subject: identity.subject },
  };
  if (identity.displayName !== undefined) {
    user.displayName = identity.displayName;
  }
  return user;
}

function sessionPart(
  head: Pick<AuditEntry, "record" | "id" | "eventType">,
  event: SessionEventBase,
  timestamp: string,
  action: string,
): Omit<AuditEntry, "outcome"> {
  return {
    ...head,
    user: userOf(event.user),
    role: event.role,
    timestamp,
    clientIp: event.clientIp,
    action,
  };
}

function connectionTarget(connection: AuditConnection): AuditTarget {
  return { type: "cloud-connection", id: connection.id, name: connection.name };
}

function copyTarget(target: AuditTarget): AuditTarget {
  if (target.type === "cloud-connection") {
    return connectionTarget(target);
  }
  if (target.type === "data-hall") {
    return {
      type: "data-hall",
      id: target.id,
      connectionId: target.connectionId,
      regionName: target.regionName,
    };
  }
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(target.params)) {
    params[name] = value;
  }
  return { type: "route", path: target.path, params };
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// No event holds a function, a method, a symbol, or a bigint at any depth, so none can hold a
// `SecretValue`, `SecretText`, or `CloudCredentials`, which all have methods (Req 4.9).
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type EventsHoldNoSecretType = ExpectTrue<IsJson<AuditEvent>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type EntryIsJson = ExpectTrue<IsJson<AuditEntry>>;
// Every event type has a member of the AuditEvent union and every member names an event type.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type EventsCoverEventTypes = ExpectTrue<
  [AuditEventType] extends [AuditEvent["type"]]
    ? [AuditEvent["type"]] extends [AuditEventType]
      ? true
      : false
    : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type EventTypesListed = ExpectTrue<
  [AuditEventType] extends [(typeof AUDIT_EVENT_TYPES)[number]] ? true : false
>;
