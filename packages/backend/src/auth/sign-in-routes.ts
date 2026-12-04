// The sign-in routes of the Auth_Service (access-and-audit design.md, "Sign-in flow" and
// "Sign-in routes"; design choices 1, 2, and 7; Req 1.1, 1.3, 1.4, 1.5, 1.6, 1.8, 4.1, 4.5).
//
// `registerSignInRoutes` adds four routes to a Fastify instance on which the access gate
// (gate.ts) is already registered, so `request.session` is set and every route declares its
// access:
// - `GET /auth/sign-in?returnTo=` (`public`). With a valid Session, a 303 to `returnTo`.
//   Otherwise it asks the Identity_Provider client for an authorization URL, keeps the pending
//   sign-in under its `state` (10 minutes, at most 10,000, the oldest dropped first), sets the
//   cookie `__Host-rackwalk-sign-in=<state>` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`,
//   `Max-Age=600`), and answers a 302 to the authorization URL. `returnTo` passes through
//   `safeReturnTo`. Where the Identity_Provider cannot be discovered, the sign-in fails: the
//   denial page with the fixed reason and a `sign-in-failed` Audit_Entry.
// - `GET /auth/callback` (`public`). Takes the pending sign-in whose `state` equals both the
//   query's `state` and the sign-in cookie, once, so a second use finds nothing, and clears the
//   cookie. A callback without such a pending sign-in is a failed sign-in with the reason "The
//   sign-in request expired or was not started in this browser.", and no token exchange runs.
//   Otherwise the Identity_Provider client completes the sign-in:
//   - `failed`: the denial page with the reason and a `sign-in-failed` Audit_Entry with the
//     returned identity, or `unknown` (Req 1.6, 4.1, 4.5);
//   - `ok` with groups that map to no Role: the denial page that asks the person to contact an
//     Administrator, no Session, and a `sign-in-failed` Audit_Entry with that reason (Req 1.5,
//     4.5);
//   - `ok` with a Role: `SessionStore.start` with a new Session identifier, a `sign-in`
//     Audit_Entry, the cookie `__Host-rackwalk-session` (`HttpOnly`, `Secure`, `SameSite=Lax`,
//     `Path=/`, no `Domain`, no `Max-Age`), and a 303 to the pending sign-in's `returnTo`
//     (Req 1.3, 1.4, 4.1).
// - `POST /auth/sign-out` (`session`; the gate's Origin check applies). Ends the Session, which
//   writes the `sign-out` Audit_Entry and invalidates the cookie (Req 1.8, 4.1), clears the
//   cookie, and answers `{ redirectTo }`: the Identity_Provider's end-session URL with
//   `post_logout_redirect_uri` set to `/auth/signed-out` (for an Amazon Cognito user pool
//   issuer, `client_id` and `logout_uri` set to `/auth/signed-out` instead, with no
//   `id_token_hint`; design choice 1), or `/auth/signed-out` itself where the Identity_Provider
//   offers none.
// - `GET /auth/signed-out` (`public`). The signed-out page.
//
// An Audit_Entry that cannot be written is logged by its event type only; the sign-in goes on, as
// the SessionStore does for the Audit_Entries of a Session end. Nothing here logs a cookie value,
// a code, a `state`, a token, or a reason text.
import type { CookieSerializeOptions } from "@fastify/cookie";
import fastifyCookie from "@fastify/cookie";
import { AUTH_PATHS } from "@rackwalk/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type Clock, SYSTEM_CLOCK } from "../adapters/runtime.js";
import type { AuditEvent } from "../audit/audit-entry.js";
import type { AuditLog } from "../audit/audit-log.js";
import { publicOrigin, SESSION_COOKIE_NAME } from "./gate.js";
import type { IdentityProviderClient, PendingSignIn } from "./identity-provider.js";
import { denialPage, sendPage, signedOutPage } from "./pages.js";
import { safeReturnTo } from "./return-to.js";
import { assignRole, type RoleGroupMapping } from "./roles.js";
import type { SessionStore } from "./session-store.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The cookie that ties a callback to the browser that started the sign-in. */
export const SIGN_IN_COOKIE_NAME = "__Host-rackwalk-sign-in";

/** How long a started sign-in stays pending: 10 minutes. */
export const PENDING_SIGN_IN_TTL_MS = 10 * 60_000;

/** The most sign-ins pending at a time; beyond it the oldest is dropped. */
export const MAX_PENDING_SIGN_INS = 10_000;

/** The reason of a callback without a matching pending sign-in. */
export const EXPIRED_SIGN_IN_REASON =
  "The sign-in request expired or was not started in this browser.";

/** The `cache-control` of every response of these routes. */
export const SIGN_IN_CACHE_CONTROL = "no-store";

/** The attributes of the Session cookie (design choice 2): a browser-session cookie. */
export const SESSION_COOKIE_OPTIONS: Readonly<CookieSerializeOptions> = Object.freeze({
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
});

/** The attributes of the sign-in cookie: as the Session cookie, for 10 minutes. */
export const SIGN_IN_COOKIE_OPTIONS: Readonly<CookieSerializeOptions> = Object.freeze({
  ...SESSION_COOKIE_OPTIONS,
  maxAge: PENDING_SIGN_IN_TTL_MS / 1_000,
});

/** The body of the sign-out response. */
export interface SignOutResponse {
  readonly redirectTo: string;
}

// ---------------------------------------------------------------------------------------------
// The pending sign-ins
// ---------------------------------------------------------------------------------------------

/**
 * The sign-ins that wait for their callback, in memory, by `state`. A pending sign-in is used
 * once and is gone after 10 minutes; where 10,000 are pending, the oldest is dropped first.
 */
export class PendingSignInStore {
  /** By `state`, in the order of creation (Map insertion order). */
  readonly #pending = new Map<string, PendingSignIn>();

  /** The number of pending sign-ins that have not expired at `now`. */
  size(now: number): number {
    this.#dropExpired(now);
    return this.#pending.size;
  }

  /** Keeps a pending sign-in under its `state`; drops the oldest beyond the limit. */
  put(pending: PendingSignIn, now: number): void {
    this.#dropExpired(now);
    this.#pending.delete(pending.state);
    while (this.#pending.size >= MAX_PENDING_SIGN_INS) {
      const oldest = this.#pending.keys().next();
      if (oldest.done === true) break;
      this.#pending.delete(oldest.value);
    }
    this.#pending.set(pending.state, pending);
  }

  /**
   * Removes and returns the pending sign-in of `state`, or none where it does not exist or has
   * expired at `now`.
   */
  take(state: string, now: number): PendingSignIn | undefined {
    const pending = this.#pending.get(state);
    if (pending === undefined) return undefined;
    this.#pending.delete(state);
    return isExpired(pending, now) ? undefined : pending;
  }

  #dropExpired(now: number): void {
    // Insertion order is creation order, so the expired ones come first.
    for (const [state, pending] of this.#pending) {
      if (!isExpired(pending, now)) break;
      this.#pending.delete(state);
    }
  }
}

function isExpired(pending: PendingSignIn, now: number): boolean {
  return now - pending.createdAt >= PENDING_SIGN_IN_TTL_MS;
}

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/**
 * The value of a single query parameter: the string where the parameter appears once, else
 * `undefined` (absent or repeated).
 */
export function singleQueryValue(query: unknown, name: string): string | undefined {
  if (typeof query !== "object" || query === null) return undefined;
  const value = (query as Record<string, unknown>)[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * Whether a callback's `state` matches the sign-in cookie: both present, non-empty, and equal.
 * Pure.
 */
export function stateMatchesCookie(
  queryState: string | undefined,
  cookieState: string | undefined,
): queryState is string {
  return (
    queryState !== undefined &&
    queryState.length > 0 &&
    cookieState !== undefined &&
    queryState === cookieState
  );
}

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

export interface SignInRoutesOptions {
  /** The Identity_Provider client; the fake one in tests and the benchmark. */
  readonly identityProvider: IdentityProviderClient;
  /** The Sessions. */
  readonly sessions: Pick<SessionStore, "start" | "end">;
  /** The Audit_Log, for the `sign-in` and `sign-in-failed` entries. */
  readonly audit: Pick<AuditLog, "write">;
  /** `access.roleGroups` of the Backend_Configuration (Req 1.3, 1.4, 1.5). */
  readonly roleGroups: RoleGroupMapping;
  /** `server.publicUrl`, the origin of the redirect URIs. */
  readonly publicUrl: string;
  /** The time of each step; the system clock by default. */
  readonly clock?: Clock;
  /** The pending sign-ins; a new store by default. */
  readonly pendingSignIns?: PendingSignInStore;
}

/**
 * Registers the sign-in routes on `app` (file header). The access gate must be registered on
 * `app` first; `@fastify/cookie` is registered here only where `app` has no cookie parser yet.
 *
 * @throws RangeError when `publicUrl` is no `http` or `https` URL.
 */
export async function registerSignInRoutes(
  app: FastifyInstance,
  options: SignInRoutesOptions,
): Promise<void> {
  const origin = publicOrigin(options.publicUrl);
  const redirectUri = new URL(AUTH_PATHS.callback, origin).href;
  const postLogoutRedirectUri = new URL(AUTH_PATHS.signedOut, origin).href;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const pendingSignIns = options.pendingSignIns ?? new PendingSignInStore();
  const { identityProvider, sessions, audit, roleGroups } = options;

  if (!app.hasRequestDecorator("cookies")) {
    await app.register(fastifyCookie);
  }

  /** Writes an Audit_Entry; a failed write is logged by its event type and the step goes on. */
  async function record(request: FastifyRequest, event: AuditEvent): Promise<void> {
    let ok = false;
    try {
      ok = (await audit.write(event)).ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      request.log.warn(
        { eventType: event.type },
        "An Audit_Entry of a sign-in could not be written.",
      );
    }
  }

  /** A failed sign-in: the Audit_Entry, then the denial page (Req 1.5, 1.6, 4.1, 4.5). */
  async function denySignIn(
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: number,
    event: Extract<AuditEvent, { type: "sign-in-failed" }>,
  ): Promise<FastifyReply> {
    await record(request, event);
    const page =
      event.failure.kind === "no-role"
        ? denialPage({ kind: "no-role" })
        : denialPage({ kind: "failed", reason: event.failure.message });
    return sendPage(reply, statusCode, page);
  }

  app.get(AUTH_PATHS.signIn, { config: { access: { kind: "public" } } }, async (request, reply) => {
    const returnTo = safeReturnTo(singleQueryValue(request.query, "returnTo"));
    if (request.session !== undefined) {
      return reply
        .code(303)
        .header("cache-control", SIGN_IN_CACHE_CONTROL)
        .header("location", returnTo)
        .send();
    }
    const now = clock.now();
    const start = await identityProvider.beginSignIn({ redirectUri, returnTo, now });
    if (start.outcome === "failed") {
      return denySignIn(request, reply, 503, {
        type: "sign-in-failed",
        clientIp: request.ip,
        failure: { kind: "error", message: start.reason },
      });
    }
    pendingSignIns.put(start.pending, now);
    return reply
      .code(302)
      .header("cache-control", SIGN_IN_CACHE_CONTROL)
      .setCookie(SIGN_IN_COOKIE_NAME, start.pending.state, SIGN_IN_COOKIE_OPTIONS)
      .header("location", start.authorizationUrl)
      .send();
  });

  app.get(
    AUTH_PATHS.callback,
    { config: { access: { kind: "public" } } },
    async (request, reply) => {
      const now = clock.now();
      const queryState = singleQueryValue(request.query, "state");
      const cookieState = request.cookies[SIGN_IN_COOKIE_NAME];
      // The cookie is single-use too: clear it whatever the outcome.
      reply.clearCookie(SIGN_IN_COOKIE_NAME, SESSION_COOKIE_OPTIONS);

      const pending = stateMatchesCookie(queryState, cookieState)
        ? pendingSignIns.take(queryState, now)
        : undefined;
      if (pending === undefined) {
        return denySignIn(request, reply, 400, {
          type: "sign-in-failed",
          clientIp: request.ip,
          failure: { kind: "error", message: EXPIRED_SIGN_IN_REASON },
        });
      }

      const completion = await identityProvider.completeSignIn({
        callbackUrl: new URL(request.url, origin),
        pending,
      });
      if (completion.outcome === "failed") {
        return denySignIn(request, reply, 403, {
          type: "sign-in-failed",
          ...(completion.identity === undefined ? {} : { user: completion.identity }),
          clientIp: request.ip,
          failure: { kind: "error", message: completion.reason },
        });
      }

      const role = assignRole(completion.groups, roleGroups);
      if (role === undefined) {
        return denySignIn(request, reply, 403, {
          type: "sign-in-failed",
          user: completion.identity,
          clientIp: request.ip,
          failure: { kind: "no-role" },
        });
      }

      const { cookieValue } = sessions.start({
        identity: completion.identity,
        groups: completion.groups,
        role,
        idToken: completion.idToken,
        ip: request.ip,
        now: clock.now(),
      });
      await record(request, {
        type: "sign-in",
        user: completion.identity,
        role,
        clientIp: request.ip,
      });
      return reply
        .code(303)
        .header("cache-control", SIGN_IN_CACHE_CONTROL)
        .setCookie(SESSION_COOKIE_NAME, cookieValue, SESSION_COOKIE_OPTIONS)
        .header("location", safeReturnTo(pending.returnTo))
        .send();
    },
  );

  app.post(
    AUTH_PATHS.signOut,
    { config: { access: { kind: "session" } } },
    async (request, reply) => {
      const session = request.session;
      reply
        .header("cache-control", SIGN_IN_CACHE_CONTROL)
        .clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);
      if (session === undefined) {
        // The gate lets no request without a Session reach this handler; answer as signed out.
        const body: SignOutResponse = { redirectTo: AUTH_PATHS.signedOut };
        return reply.code(200).send(body);
      }
      // End the Session first, so the cookie is invalid before any call to the Identity_Provider.
      await sessions.end(session.key, "sign-out", clock.now());
      const endSessionUrl = await identityProvider.endSessionUrl({
        idTokenHint: session.idToken,
        postLogoutRedirectUri,
      });
      const body: SignOutResponse = { redirectTo: endSessionUrl ?? AUTH_PATHS.signedOut };
      return reply.code(200).send(body);
    },
  );

  app.get(
    AUTH_PATHS.signedOut,
    { config: { access: { kind: "public" } } },
    async (_request, reply) => sendPage(reply, 200, signedOutPage()),
  );
}
