// The User's own Session routes (access-and-audit design.md, "Session routes"; design choices 3, 6,
// and 15; Req 1.12, 1.15, 1.16, 2.5, 3.4, 3.9).
//
// - GET `ACCESS_ROUTES.session`: the `SessionInfo` of the requesting Session: the displayed name,
//   the Role, the actions that the Permission_Matrix permits for it, the Cloud_Identity status of
//   every Cloud_Connection, the Rackwalk_Settings stored for the User or `null`, the
//   Session_Idle_Timeout in milliseconds, and the `sessionTag` (Req 1.15, 2.5, 3.9).
// - POST `ACCESS_ROUTES.activity`: one User activity report, without a body; it moves the
//   Session's idle deadline to the time of receipt and answers 204 (Req 1.7, 1.12). A Session
//   whose deadline passed before the report arrived is a 401, as the gate answers a request
//   without a Session.
// - PUT `ACCESS_ROUTES.settings`: the whole `RackwalkSettings` of the User as JSON, at most
//   `SETTINGS_BODY_LIMIT_BYTES`, checked by `rackwalkSettingsSchema`; 204 once stored, or a 400
//   with a fixed message for a body that is too large, not JSON, or fails the schema (Req 1.16).
//   The schema rejects an unknown key and a value out of range; each field that hall-polish added
//   and the body leaves out keeps the User's stored value, or the default where none are stored
//   (hall-polish design choice 18, Req 17.11).
//
// Every route declares `{ kind: "session" }`: the Permission_Matrix holds no row for them, and
// every signed-in User may make them (design choice 3, Open point 2). The gate (gate.ts) answers a
// request without a Session before these handlers run; a handler that still finds no Session
// answers 401 the same way. The Origin check of the gate covers the POST and the PUT (design
// choice 4).
//
// No credential and no group leaves through these routes (Req 3.4). `buildSessionInfo` copies each
// field it sends by name, from the Session's displayed name, Role, and tag, from the vault's
// status, and from the stored settings, and never spreads a Session, a status, or a vault record,
// so the ID token, the Identity_Provider groups, and the Cloud_Identity credentials cannot reach
// the response (Property 11, task 8.6).
//
// Every response, errors included, carries `cache-control: no-store`. A stored settings row that
// cannot be used is logged with its reason only, never its content or the User's identity, and
// the User gets `settings: null`; the next save replaces the row (design choice 15). A failure to
// store the settings is a 500 with a fixed message, logged with the error's code or name only.
//
// The routes are registered by the composition root (tasks 7.3 and 9.1) after the access gate.
import {
  ACCESS_ROUTES,
  type CloudIdentityStatus,
  completeSettings,
  DEFAULT_SETTINGS,
  permittedActions,
  type RackwalkSettings,
  rackwalkSettingsSchema,
  type SessionInfo,
} from "@rackwalk/contract";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type Clock, SYSTEM_CLOCK } from "../adapters/runtime.js";
import { describeError, httpErrorBody, unauthenticatedBody } from "../server/http-errors.js";
import type { Storage } from "../storage/storage.js";
import type { AccessDeclaration } from "./decide-access.js";
import type { Session, SessionKey, SessionStore } from "./session-store.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The `cache-control` of every response of the Session routes. */
export const SESSION_ROUTES_CACHE_CONTROL = "no-store";

/** The largest body of `PUT /api/settings`: 16 KiB (design choice 15). */
export const SETTINGS_BODY_LIMIT_BYTES = 16 * 1024;

/** The largest body of the activity report, which carries none. */
export const ACTIVITY_BODY_LIMIT_BYTES = 1024;

/** The message of the 400 of `PUT /api/settings`. */
export const INVALID_SETTINGS_MESSAGE =
  "The Rackwalk_Settings are not valid or are larger than 16 KiB.";

/** The message of the 400 of a malformed activity report. */
export const INVALID_ACTIVITY_MESSAGE = "The activity report is not valid.";

/** The message of a 500 of the Session routes. */
export const SESSION_ROUTE_FAILED_MESSAGE = "The request could not be handled.";

/** The declaration of every Session route (design choice 3). */
const SESSION_ACCESS: AccessDeclaration = Object.freeze({ kind: "session" });

// ---------------------------------------------------------------------------------------------
// The SessionInfo builder
// ---------------------------------------------------------------------------------------------

/** What `buildSessionInfo` reads besides the Session. */
export interface SessionInfoInput {
  /** The vault's Cloud_Identity status of the Session, one per Cloud_Connection. */
  readonly cloudIdentities: readonly CloudIdentityStatus[];
  /** The Rackwalk_Settings stored for the User, or `null` where none are usable. */
  readonly settings: RackwalkSettings | null;
  /** The Session_Idle_Timeout in milliseconds. */
  readonly sessionIdleTimeout: number;
}

/** A copy of one Cloud_Identity status with exactly the fields that its type declares (Req 3.4). */
export function copyCloudIdentityStatus(status: CloudIdentityStatus): CloudIdentityStatus {
  const copy: CloudIdentityStatus = {
    connectionId: status.connectionId,
    connectionName: status.connectionName,
    signIn:
      status.signIn === null
        ? null
        : { method: status.signIn.method, displayName: status.signIn.displayName },
    state: status.state,
  };
  if (status.state !== "none" && status.identityName !== undefined) {
    copy.identityName = status.identityName;
  }
  return copy;
}

/**
 * The `SessionInfo` of a Session (Req 1.15, 2.5, 3.9). Pure. It reads the Session's displayed
 * name, Role, and tag only, so neither the ID token, the groups, nor the Session key can reach it
 * (Req 3.4).
 */
export function buildSessionInfo(
  session: Pick<Session, "identity" | "role" | "tag">,
  input: SessionInfoInput,
): SessionInfo {
  return {
    user: { displayName: session.identity.displayName },
    role: session.role,
    permittedActions: permittedActions(session.role),
    cloudIdentities: input.cloudIdentities.map(copyCloudIdentityStatus),
    settings: input.settings === null ? null : copySettings(input.settings),
    sessionIdleTimeout: input.sessionIdleTimeout,
    sessionTag: session.tag,
  };
}

/** A copy of stored settings with exactly the fields of `RackwalkSettings`. */
function copySettings(settings: RackwalkSettings): RackwalkSettings {
  return {
    walkingSpeed: settings.walkingSpeed,
    reducedMotion: settings.reducedMotion,
    focusSwitchKey: settings.focusSwitchKey,
    componentDrawDistance: settings.componentDrawDistance,
    viewLayersOn: { ...settings.viewLayersOn },
    reducedDetailMode: settings.reducedDetailMode,
    lookSensitivity: settings.lookSensitivity,
    invertedLook: settings.invertedLook,
    fieldOfView: settings.fieldOfView,
    sound: settings.sound,
    colorByMode: settings.colorByMode,
  };
}

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

/** The collaborators of the Session routes, each narrowed to what the routes call. */
export interface SessionRoutesOptions {
  /** The Sessions: the activity report and the Session_Idle_Timeout. */
  readonly sessions: Pick<SessionStore, "recordActivity" | "limits">;
  /** The Cloud_Identity vault: the status of the Session's Cloud_Identities (Req 3.9). */
  readonly cloudIdentities: { status(key: SessionKey): CloudIdentityStatus[] };
  /** The per-User Rackwalk_Settings (Req 1.15, 1.16). */
  readonly storage: Pick<Storage, "loadSettings" | "saveSettings">;
  /** The time of an activity report and a settings save; the system clock by default. */
  readonly clock?: Clock;
}

/** Registers the Session routes on `app` (file header). Call it after the access gate. */
export function registerSessionRoutes(app: FastifyInstance, options: SessionRoutesOptions): void {
  const { sessions, cloudIdentities, storage } = options;
  const clock = options.clock ?? SYSTEM_CLOCK;

  app.get(
    ACCESS_ROUTES.session,
    {
      config: { access: SESSION_ACCESS },
      errorHandler: fixedErrorHandler(SESSION_ROUTE_FAILED_MESSAGE),
    },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const info = buildSessionInfo(session, {
        cloudIdentities: cloudIdentities.status(session.key),
        settings: storedSettingsOf(storage, session, request),
        sessionIdleTimeout: sessions.limits.idleTimeout,
      });
      return reply.code(200).header("cache-control", SESSION_ROUTES_CACHE_CONTROL).send(info);
    },
  );

  app.post(
    ACCESS_ROUTES.activity,
    {
      config: { access: SESSION_ACCESS },
      bodyLimit: ACTIVITY_BODY_LIMIT_BYTES,
      errorHandler: fixedErrorHandler(INVALID_ACTIVITY_MESSAGE),
    },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      if (!sessions.recordActivity(session.key, clock.now())) return unauthenticated(reply);
      return reply.code(204).header("cache-control", SESSION_ROUTES_CACHE_CONTROL).send();
    },
  );

  app.put(
    ACCESS_ROUTES.settings,
    {
      config: { access: SESSION_ACCESS },
      bodyLimit: SETTINGS_BODY_LIMIT_BYTES,
      errorHandler: fixedErrorHandler(INVALID_SETTINGS_MESSAGE),
    },
    async (request, reply) => {
      const session = request.session;
      if (session === undefined) return unauthenticated(reply);
      const parsed = rackwalkSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .header("cache-control", SESSION_ROUTES_CACHE_CONTROL)
          .send(httpErrorBody(400, INVALID_SETTINGS_MESSAGE));
      }
      let settings: RackwalkSettings;
      try {
        // Each added field that the body leaves out keeps the User's stored value, or takes the
        // default where none are stored or the stored row cannot be used (hall-polish Req 17.11).
        const stored = storage.loadSettings(session.userId);
        settings = completeSettings(parsed.data, stored.found ? stored.settings : DEFAULT_SETTINGS);
      } catch (error) {
        request.log.error(
          { error: describeError(error) },
          "The stored Rackwalk_Settings could not be read.",
        );
        return failed(reply);
      }
      try {
        storage.saveSettings(session.userId, settings, clock.now());
      } catch (error) {
        request.log.error(
          { error: describeError(error) },
          "The Rackwalk_Settings could not be stored.",
        );
        return failed(reply);
      }
      return reply.code(204).header("cache-control", SESSION_ROUTES_CACHE_CONTROL).send();
    },
  );
}

/**
 * The stored Rackwalk_Settings of the Session's User, or `null` where none are stored or the
 * stored row cannot be used; the latter is logged with its reason only (file header).
 */
function storedSettingsOf(
  storage: Pick<Storage, "loadSettings">,
  session: Session,
  request: FastifyRequest,
): RackwalkSettings | null {
  const stored = storage.loadSettings(session.userId);
  if (stored.found) return stored.settings;
  if (stored.problem !== undefined) {
    request.log.warn(
      { reason: stored.problem.reason },
      "The stored Rackwalk_Settings of a User could not be used; the User gets none.",
    );
  }
  return null;
}

function unauthenticated(reply: FastifyReply): FastifyReply {
  return reply
    .code(401)
    .header("cache-control", SESSION_ROUTES_CACHE_CONTROL)
    .send(unauthenticatedBody());
}

function failed(reply: FastifyReply): FastifyReply {
  return reply
    .code(500)
    .header("cache-control", SESSION_ROUTES_CACHE_CONTROL)
    .send(httpErrorBody(500, SESSION_ROUTE_FAILED_MESSAGE));
}

/**
 * A route error handler with fixed messages: a client error, such as a body that is too large
 * (413), of another media type (415), or not JSON, is a 400 with `clientMessage`; anything else is
 * a 500, logged with the error's code or name only. Fastify's own messages can quote the body, so
 * they are never sent.
 */
function fixedErrorHandler(
  clientMessage: string,
): (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => FastifyReply {
  return (error, request, reply) => {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return reply
        .code(400)
        .header("cache-control", SESSION_ROUTES_CACHE_CONTROL)
        .send(httpErrorBody(400, clientMessage));
    }
    request.log.error({ error: describeError(error) }, "A Session route failed.");
    return failed(reply);
  };
}
