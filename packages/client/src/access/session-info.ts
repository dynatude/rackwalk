// The SessionInfo of the Rackwalk_Client (access-and-audit design.md, "Client: SessionInfo,
// activity, ended Sessions, Cloud_Sign_In, settings"; Req 1.15, 2.5, 3.9).
//
// The bootstrap fetches `GET /api/session` before the hall-view startup flow. The answer tells the
// client the User's displayed name, the Role with the actions that the Permission_Matrix permits
// for it, the state of the User's Cloud_Identity for every Cloud_Connection, the stored
// Rackwalk_Settings, the Session_Idle_Timeout, and the `sessionTag`.
//
// `fetchSessionInfo` ends with one result:
// - `ok`: the body, copied field by field, so a field that the contract does not declare is not
//   passed on. An unknown action in `permittedActions` is dropped. A Cloud_Identity status that is
//   none in shape makes the whole body malformed. `settings` is `null` where the backend stores
//   none; otherwise `sanitizeSettings` reads it field by field, as the client reads every stored
//   value, so a bad field takes its default (hall-view design choice 27).
// - `session-ended`: an HTTP 401. The BackendClient has already reported the end of the Session
//   to its `onSessionEnded` listeners (design choice 17), and the caller redirects to `signInUrl`.
// - `failed`: another status, an unreachable backend, or a malformed body; the caller shows the
//   reason and starts nothing.
import {
  ACCESS_ROUTES,
  type CloudIdentityStatus,
  RACKWALK_ACTIONS,
  type RackwalkAction,
  type RackwalkSettings,
  ROLES,
  type Role,
  type SessionInfo,
} from "@rackwalk/contract";
import { sanitizeSettings } from "../settings/settings.js";
import {
  type BackendClient,
  BackendHttpError,
  parseIdentityStatus,
} from "../transport/backend-client.js";

/** The fixed texts of a failed SessionInfo fetch. */
export const SESSION_INFO_TEXTS = Object.freeze({
  unreachable:
    "Rackwalk could not load your session, because the Rackwalk_Backend is not reachable.",
  status: "Rackwalk could not load your session; the Rackwalk_Backend answered with an error.",
  malformed:
    "Rackwalk could not load your session; the Rackwalk_Backend sent an answer it cannot read.",
} as const);

/** How `fetchSessionInfo` ended (file header). */
export type SessionInfoResult =
  | { readonly kind: "ok"; readonly info: SessionInfo }
  | { readonly kind: "session-ended" }
  | { readonly kind: "failed"; readonly status: number | null; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRole(value: unknown): value is Role {
  return (ROLES as readonly unknown[]).includes(value);
}

function isAction(value: unknown): value is RackwalkAction {
  return (RACKWALK_ACTIONS as readonly unknown[]).includes(value);
}

/**
 * The `SessionInfo` that a `GET /api/session` body holds, copied field by field, or undefined
 * where the body is none in shape (file header). Pure.
 */
export function parseSessionInfo(value: unknown): SessionInfo | undefined {
  if (!isRecord(value)) return undefined;
  const { user, role, permittedActions, cloudIdentities, settings } = value;
  const { sessionIdleTimeout, sessionTag } = value;
  if (!isRecord(user) || typeof user.displayName !== "string") return undefined;
  if (!isRole(role)) return undefined;
  if (!Array.isArray(permittedActions) || !Array.isArray(cloudIdentities)) return undefined;
  if (
    typeof sessionIdleTimeout !== "number" ||
    !Number.isFinite(sessionIdleTimeout) ||
    sessionIdleTimeout <= 0
  ) {
    return undefined;
  }
  if (typeof sessionTag !== "string" || sessionTag === "") return undefined;

  const actions: RackwalkAction[] = [];
  for (const action of permittedActions) {
    if (isAction(action) && !actions.includes(action)) actions.push(action);
  }

  const identities: CloudIdentityStatus[] = [];
  for (const item of cloudIdentities) {
    const status = parseIdentityStatus(item);
    if (status === undefined) return undefined;
    identities.push(status);
  }

  let storedSettings: RackwalkSettings | null;
  if (settings === null) {
    storedSettings = null;
  } else if (isRecord(settings)) {
    storedSettings = sanitizeSettings(settings);
  } else {
    return undefined;
  }

  return {
    user: { displayName: user.displayName },
    role,
    permittedActions: actions,
    cloudIdentities: identities,
    settings: storedSettings,
    sessionIdleTimeout,
    sessionTag,
  };
}

/** Fetches the SessionInfo of the requesting Session (file header). */
export async function fetchSessionInfo(
  client: Pick<BackendClient, "get">,
): Promise<SessionInfoResult> {
  let body: unknown;
  try {
    body = await client.get(ACCESS_ROUTES.session);
  } catch (error) {
    if (error instanceof BackendHttpError) {
      if (error.status === 401) return { kind: "session-ended" };
      return { kind: "failed", status: error.status, reason: SESSION_INFO_TEXTS.status };
    }
    // `response.json()` rejects with a SyntaxError for a body that is no JSON; any other
    // rejection is a fetch that did not reach the backend.
    if (error instanceof SyntaxError) {
      return { kind: "failed", status: null, reason: SESSION_INFO_TEXTS.malformed };
    }
    return { kind: "failed", status: null, reason: SESSION_INFO_TEXTS.unreachable };
  }
  const info = parseSessionInfo(body);
  if (info === undefined) {
    return { kind: "failed", status: null, reason: SESSION_INFO_TEXTS.malformed };
  }
  return { kind: "ok", info };
}
