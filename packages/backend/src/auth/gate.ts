// The access gate of the Auth_Service (access-and-audit design.md, design choices 3, 4, and 5;
// Components, "Access gate"; Req 1.1, 1.2, 2.1, 2.2, 4.3).
//
// `registerAccessGate` puts one gate in front of every route of a Fastify instance. It must be
// called on the root instance before any route is registered (create-server.ts, task 7.3), because
// its `onRoute` hook only sees the routes added after it.
//
// Route declarations. Every route under `/api/` or `/auth/` declares what it needs in
// `config.access` (`AccessDeclaration` of decide-access.ts). The `onRoute` hook throws for such a
// route without a declaration, and for any route whose declaration is malformed, so the server
// cannot be built with a route left open by mistake (design choice 3). A route outside `/api/` and
// `/auth/` may declare nothing: its requests are pages, `{ kind: "page" }`, as are the requests of
// the built client that `@fastify/static` serves. A request that matches no declared route (the
// not-found handler, or the static wildcard for a path under `/api/` or `/auth/`) is treated as
// `{ kind: "session" }`, so it is a 401 without a Session and reveals nothing about the routes.
//
// The `onRequest` hook runs before every handler, in this order:
//   1. The Origin check (design choice 4): a `POST`, `PUT`, `PATCH`, or `DELETE`, and every
//      WebSocket upgrade, whose `Origin` header is absent or names another origin than
//      `publicUrl` is a 403. It is no authorization error of the Permission_Matrix, so it writes
//      no Audit_Entry; it is logged at warn level with the method and the path only.
//   2. The Session: the hook reads the cookie `__Host-rackwalk-session` through `@fastify/cookie`,
//      looks the Session up (the lookup applies the Session deadline, Req 1.7, 1.14), decorates
//      `request.session` with it, and records the client IP address of the request for the
//      Audit_Entries of a later timeout (design choice 13).
//   3. The decision, `decideAccess(declaration, session)`:
//      - `allow`: the handler runs;
//      - `unauthenticated` for a page: a 302 to `/auth/sign-in?returnTo=<path and query>`
//        (Req 1.1);
//      - `unauthenticated` for a WebSocket upgrade of a socket route, such as the State_Sync
//        socket: the upgrade goes on with `request.session` undefined, and the socket route
//        accepts it and closes it at once with `SESSION_ENDED_CLOSE_CODE` (4401) without
//        registering it (design choice 5, task 7.4), because a browser's WebSocket cannot read
//        the HTTP status of a refused upgrade;
//      - `unauthenticated` otherwise, an API request or a plain GET on a socket route: a 401
//        (Req 1.2);
//      - `forbidden`: exactly one `authorization-error` Audit_Entry with the action, the route and
//        its parameters as the target, the outcome Rejected, and the reason "The Role <Role> is
//        not permitted to <action text>.", then a 403 (Req 2.2, 4.3). The hook waits for the
//        audit write before it answers, and the handler never runs, so the entry is exactly one.
//        A failed write is logged with the action only; the request is denied regardless.
// Every 302, 401, and 403 of the gate carries `cache-control: no-store`.
import fastifyCookie from "@fastify/cookie";
import { AUTH_PATHS, RACKWALK_ACTIONS, type RackwalkAction } from "@rackwalk/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type Clock, SYSTEM_CLOCK } from "../adapters/runtime.js";
import type { AuditTarget } from "../audit/audit-entry.js";
import type { AuditLog } from "../audit/audit-log.js";
import {
  crossOriginBody,
  forbiddenBody,
  type HttpErrorBody,
  unauthenticatedBody,
} from "../server/http-errors.js";
import { type AccessDeclaration, decideAccess } from "./decide-access.js";
import { safeReturnTo } from "./return-to.js";
import type { Session, SessionStore } from "./session-store.js";

declare module "fastify" {
  interface FastifyContextConfig {
    /** What a request of the route needs before its handler runs (design choice 3). */
    access?: AccessDeclaration;
  }
  interface FastifyRequest {
    /** The Session of the request, set by the access gate; undefined where it has none. */
    session: Session | undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The Session cookie (design choice 2). */
export const SESSION_COOKIE_NAME = "__Host-rackwalk-session";

/** The path prefixes whose routes must declare `config.access` (design choice 3). */
export const DECLARED_PATH_PREFIXES = Object.freeze(["/api/", "/auth/"] as const);

/** The methods that change state and so pass the Origin check (design choice 4). */
export const STATE_CHANGING_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/** The `cache-control` of every response of the gate. */
export const GATE_CACHE_CONTROL = "no-store";

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/** The path of a request URL, without its query string. */
export function pathOf(url: string): string {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
}

/** Whether a path lies under `/api/` or `/auth/`, whose routes must declare their access. */
export function isDeclaredPath(path: string): boolean {
  return DECLARED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * The declaration of a request: the route's own where it has one; otherwise `session` for a path
 * under `/api/` or `/auth/` (a request that matches no declared route) and `page` for any other
 * path (file header).
 */
export function declarationOf(
  routeDeclaration: AccessDeclaration | undefined,
  path: string,
): AccessDeclaration {
  if (routeDeclaration !== undefined) return routeDeclaration;
  return isDeclaredPath(path) ? { kind: "session" } : { kind: "page" };
}

/** The sign-in URL that a page without a Session is sent to, with its path and query (Req 1.1). */
export function signInRedirectUrl(requestUrl: string): string {
  return `${AUTH_PATHS.signIn}?returnTo=${encodeURIComponent(safeReturnTo(requestUrl))}`;
}

/**
 * The origin of `publicUrl`, such as `https://rackwalk.example.com`.
 *
 * @throws RangeError when `publicUrl` is no `http` or `https` URL.
 */
export function publicOrigin(publicUrl: string): string {
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    throw new RangeError("The access gate's publicUrl must be an absolute http or https URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RangeError("The access gate's publicUrl must be an absolute http or https URL.");
  }
  return url.origin;
}

/**
 * Whether an `Origin` header names `expectedOrigin` (design choice 4). An absent header, a repeated
 * one, `null`, and anything that is no URL do not.
 */
export function isSameOrigin(
  header: string | string[] | undefined,
  expectedOrigin: string,
): boolean {
  if (typeof header !== "string" || header.length === 0) return false;
  try {
    return new URL(header).origin === expectedOrigin;
  } catch {
    return false;
  }
}

/** Whether a request asks for a WebSocket upgrade. */
export function isUpgradeRequest(method: string, upgrade: string | undefined): boolean {
  return method === "GET" && typeof upgrade === "string" && upgrade.toLowerCase() === "websocket";
}

const ACTIONS: ReadonlySet<string> = new Set<string>(RACKWALK_ACTIONS);

/** Whether a value is a well-formed AccessDeclaration. */
export function isAccessDeclaration(value: unknown): value is AccessDeclaration {
  if (typeof value !== "object" || value === null) return false;
  const { kind } = value as { kind?: unknown };
  if (kind === "public" || kind === "session" || kind === "page") return true;
  if (kind !== "action") return false;
  const { action } = value as { action?: unknown };
  return typeof action === "string" && ACTIONS.has(action);
}

/** The target of an authorization error: the route pattern and its string parameters (Req 4.3). */
export function routeTarget(routePath: string, params: unknown): AuditTarget {
  const copied: Record<string, string> = {};
  if (typeof params === "object" && params !== null) {
    for (const [name, value] of Object.entries(params)) {
      if (typeof value === "string") copied[name] = value;
    }
  }
  return { type: "route", path: routePath, params: copied };
}

// ---------------------------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------------------------

export interface AccessGateOptions {
  /** The Sessions; `lookup` applies the Session deadline. */
  readonly sessions: Pick<SessionStore, "lookup" | "recordRequest">;
  /** The Audit_Log, for the `authorization-error` entries. */
  readonly audit: Pick<AuditLog, "write">;
  /** `server.publicUrl`, whose origin the Origin check expects (design choice 4). */
  readonly publicUrl: string;
  /** The time of each Session lookup; the system clock by default. */
  readonly clock?: Clock;
}

/**
 * Registers the access gate on `app` (file header): `@fastify/cookie` where `app` has no cookie
 * parser yet, the `request.session` decorator, the `onRoute` declaration check, and the
 * `onRequest` hook. Call it on the root instance before any route is registered.
 *
 * @throws RangeError when `publicUrl` is no `http` or `https` URL.
 */
export async function registerAccessGate(
  app: FastifyInstance,
  options: AccessGateOptions,
): Promise<void> {
  const expectedOrigin = publicOrigin(options.publicUrl);
  const clock = options.clock ?? SYSTEM_CLOCK;
  const { sessions, audit } = options;
  /** The URLs of the WebSocket routes, whose unauthenticated upgrades go on (file header). */
  const socketRoutes = new Set<string>();

  if (!app.hasRequestDecorator("cookies")) {
    await app.register(fastifyCookie);
  }
  app.decorateRequest("session", undefined);

  app.addHook("onRoute", (route) => {
    const access = route.config?.access;
    const methods = Array.isArray(route.method) ? route.method.join(",") : route.method;
    if (access === undefined) {
      if (isDeclaredPath(route.url)) {
        throw new Error(
          `The route ${methods} ${route.url} declares no access in config.access (access-and-audit design choice 3).`,
        );
      }
    } else if (!isAccessDeclaration(access)) {
      throw new Error(`The route ${methods} ${route.url} declares a malformed config.access.`);
    }
    const socket = route as { websocket?: unknown; wsHandler?: unknown };
    if (socket.websocket === true || typeof socket.wsHandler === "function") {
      socketRoutes.add(route.url);
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    const path = pathOf(request.url);
    const upgrade = isUpgradeRequest(request.method, request.headers.upgrade);

    // 1. The Origin check (design choice 4).
    if (
      (upgrade || STATE_CHANGING_METHODS.has(request.method)) &&
      !isSameOrigin(request.headers.origin, expectedOrigin)
    ) {
      request.log.warn(
        { method: request.method, path },
        "A request without the Rackwalk origin was rejected.",
      );
      return deny(reply, 403, crossOriginBody());
    }

    // 2. The Session.
    const session = sessions.lookup(sessionCookieOf(app, request), clock.now());
    request.session = session;
    if (session !== undefined) sessions.recordRequest(session.key, request.ip);

    // 3. The decision.
    const routeUrl = request.routeOptions.url;
    // The not-found handler has a config without `access`; the optional chain guards a missing one.
    const declaration = declarationOf(request.routeOptions.config?.access, path);
    const decision = decideAccess(declaration, session);
    if (decision === "allow") return;

    if (decision === "unauthenticated") {
      if (declaration.kind === "page") {
        return reply
          .code(302)
          .header("cache-control", GATE_CACHE_CONTROL)
          .header("location", signInRedirectUrl(request.url))
          .send();
      }
      if (upgrade && routeUrl !== undefined && socketRoutes.has(routeUrl)) {
        // The socket route closes the socket with 4401 (design choice 5).
        return;
      }
      return deny(reply, 401, unauthenticatedBody());
    }

    // `forbidden` happens only for an action declaration with a Session (decide-access.ts).
    if (declaration.kind === "action" && session !== undefined) {
      await writeAuthorizationError(request, session, declaration.action, routeUrl ?? path, audit);
    }
    return deny(reply, 403, forbiddenBody());
  });
}

/** The Session cookie value of a request, through `@fastify/cookie`. */
function sessionCookieOf(app: FastifyInstance, request: FastifyRequest): string | undefined {
  // The cookie plugin's own onRequest hook, registered before the gate's, has parsed the header.
  // Where the plugin was registered with another hook option and has not parsed it yet, parse the
  // header here.
  const cookies =
    (request.cookies as FastifyRequest["cookies"] | null | undefined) ??
    app.parseCookie(request.headers.cookie ?? "");
  return cookies[SESSION_COOKIE_NAME];
}

/** Writes the one `authorization-error` Audit_Entry of a denied request (Req 4.3). */
async function writeAuthorizationError(
  request: FastifyRequest,
  session: Session,
  action: RackwalkAction,
  routePath: string,
  audit: Pick<AuditLog, "write">,
): Promise<void> {
  let ok = false;
  try {
    const result = await audit.write({
      type: "authorization-error",
      user: session.identity,
      role: session.role,
      clientIp: request.ip,
      action,
      target: routeTarget(routePath, request.params),
    });
    ok = result.ok;
  } catch {
    ok = false;
  }
  if (!ok) {
    request.log.warn(
      { action },
      "The Audit_Entry of an authorization error could not be written; the request was denied.",
    );
  }
}

function deny(reply: FastifyReply, statusCode: 401 | 403, body: HttpErrorBody): FastifyReply {
  return reply.code(statusCode).header("cache-control", GATE_CACHE_CONTROL).send(body);
}
