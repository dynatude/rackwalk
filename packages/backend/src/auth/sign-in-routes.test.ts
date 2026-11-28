// Unit tests of the sign-in routes against the fake Identity_Provider (access-and-audit tasks.md,
// task 8.9; design.md, "Sign-in flow" and "Sign-in routes"; design choices 1, 2, and 7; Req 1.3,
// 1.5, 1.6, 1.8, 4.1, 4.5). Each test builds a Fastify instance with the real access gate, a real
// SessionStore, and a real AuditLog over a MemoryAuditOutput, and drives the sign-in as a browser
// would: GET /auth/sign-in, then GET /auth/callback with the query of the fake issuer and the
// sign-in cookie.
import { AUTH_PATHS } from "@rackwalk/contract";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  callbackQuery,
  FAKE_AUTHORIZATION_ENDPOINT,
  FAKE_END_SESSION_ENDPOINT,
  FAKE_ISSUER,
  FakeIdentityProvider,
} from "../../test/support/fake-identity-provider.js";
import { createTestSessions, type TestSessions } from "../../test/support/test-session.js";
import { NO_ROLE_REASON } from "../audit/audit-entry.js";
import { registerAccessGate, SESSION_COOKIE_NAME } from "./gate.js";
import { escapeHtml, NO_ROLE_MESSAGE } from "./pages.js";
import type { RoleGroupMapping } from "./roles.js";
import {
  EXPIRED_SIGN_IN_REASON,
  PendingSignInStore,
  registerSignInRoutes,
  SIGN_IN_COOKIE_NAME,
  singleQueryValue,
  stateMatchesCookie,
} from "./sign-in-routes.js";

const PUBLIC_URL = "https://rackwalk.test";
const ROLE_GROUPS: RoleGroupMapping = {
  Member: ["rackwalk-users"],
  Administrator: ["rackwalk-admins"],
};

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface Harness {
  readonly app: FastifyInstance;
  readonly idp: FakeIdentityProvider;
  readonly sessions: TestSessions;
}

const opened: FastifyInstance[] = [];

afterEach(async () => {
  for (const app of opened.splice(0)) await app.close();
});

async function harness(): Promise<Harness> {
  const app = Fastify({ logger: false });
  opened.push(app);
  const sessions = await createTestSessions();
  const idp = new FakeIdentityProvider();
  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
  });
  await registerSignInRoutes(app, {
    identityProvider: idp,
    sessions: sessions.store,
    audit: sessions.audit,
    roleGroups: ROLE_GROUPS,
    publicUrl: PUBLIC_URL,
  });
  await app.ready();
  return { app, idp, sessions };
}

interface ParsedCookie {
  readonly name: string;
  readonly value: string;
  /** The attributes by lowercase name; a flag attribute has the value `true`. */
  readonly attributes: ReadonlyMap<string, string | true>;
}

function setCookies(response: LightMyRequestResponse): ParsedCookie[] {
  const header = response.headers["set-cookie"];
  const lines = header === undefined ? [] : Array.isArray(header) ? header : [header];
  return lines.map((line) => {
    const [pair = "", ...rest] = line.split(";").map((part) => part.trim());
    const equals = pair.indexOf("=");
    const attributes = new Map<string, string | true>();
    for (const attribute of rest) {
      const at = attribute.indexOf("=");
      if (at === -1) attributes.set(attribute.toLowerCase(), true);
      else attributes.set(attribute.slice(0, at).toLowerCase(), attribute.slice(at + 1));
    }
    return { name: pair.slice(0, equals), value: pair.slice(equals + 1), attributes };
  });
}

function cookieNamed(response: LightMyRequestResponse, name: string): ParsedCookie {
  const cookie = setCookies(response).find((candidate) => candidate.name === name);
  if (cookie === undefined) throw new Error(`The response sets no cookie ${name}.`);
  return cookie;
}

/** Whether the response clears the cookie: an empty value that expired in the past. */
function expectCleared(response: LightMyRequestResponse, name: string): void {
  const cookie = cookieNamed(response, name);
  expect(cookie.value).toBe("");
  const expires = cookie.attributes.get("expires");
  const maxAge = cookie.attributes.get("max-age");
  const expired =
    (typeof expires === "string" && Date.parse(expires) <= Date.now()) || maxAge === "0";
  expect(expired, `the cookie ${name} is cleared`).toBe(true);
}

interface StartedSignIn {
  readonly response: LightMyRequestResponse;
  readonly location: string;
  /** The value of the sign-in cookie, the pending sign-in's `state`. */
  readonly state: string;
}

async function beginSignIn(app: FastifyInstance, returnTo?: string): Promise<StartedSignIn> {
  const url =
    returnTo === undefined
      ? AUTH_PATHS.signIn
      : `${AUTH_PATHS.signIn}?returnTo=${encodeURIComponent(returnTo)}`;
  const response = await app.inject({ method: "GET", url });
  expect(response.statusCode).toBe(302);
  const location = String(response.headers.location);
  return { response, location, state: cookieNamed(response, SIGN_IN_COOKIE_NAME).value };
}

async function callback(
  app: FastifyInstance,
  query: string,
  signInCookie: string | undefined,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "GET",
    url: `${AUTH_PATHS.callback}?${query}`,
    ...(signInCookie === undefined
      ? {}
      : { headers: { cookie: `${SIGN_IN_COOKIE_NAME}=${signInCookie}` } }),
  });
}

/** A full sign-in; returns the callback response and the Session cookie value. */
async function signIn(
  app: FastifyInstance,
  returnTo?: string,
): Promise<{ response: LightMyRequestResponse; cookieValue: string }> {
  const started = await beginSignIn(app, returnTo);
  const response = await callback(app, callbackQuery(started.location), started.state);
  expect(response.statusCode).toBe(303);
  return { response, cookieValue: cookieNamed(response, SESSION_COOKIE_NAME).value };
}

interface EntryShape {
  readonly eventType: string;
  readonly user: { readonly identity: unknown; readonly displayName?: string };
  readonly role: string | null;
  readonly outcome: string;
  readonly reason?: string;
  readonly clientIp: string | null;
  readonly action: string;
}

function entries(h: Harness): EntryShape[] {
  return h.sessions.output.entries as EntryShape[];
}

function expectPageHeaders(response: LightMyRequestResponse): void {
  expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.headers["content-security-policy"]).toMatch(/^default-src 'none'; style-src/);
  expect(response.headers["referrer-policy"]).toBe("no-referrer");
  expect(response.headers["x-content-type-options"]).toBe("nosniff");
}

// ---------------------------------------------------------------------------------------------
// Pure helpers and the pending store
// ---------------------------------------------------------------------------------------------

describe("singleQueryValue and stateMatchesCookie", () => {
  it("reads a parameter only where it appears once", () => {
    expect(singleQueryValue({ state: "a" }, "state")).toBe("a");
    expect(singleQueryValue({ state: ["a", "b"] }, "state")).toBeUndefined();
    expect(singleQueryValue({}, "state")).toBeUndefined();
    expect(singleQueryValue(null, "state")).toBeUndefined();
  });

  it("matches only a present, non-empty, equal state", () => {
    expect(stateMatchesCookie("s1", "s1")).toBe(true);
    expect(stateMatchesCookie("s1", "s2")).toBe(false);
    expect(stateMatchesCookie("s1", undefined)).toBe(false);
    expect(stateMatchesCookie(undefined, "s1")).toBe(false);
    expect(stateMatchesCookie("", "")).toBe(false);
  });
});

describe("PendingSignInStore", () => {
  it("gives a pending sign-in once and drops it after 10 minutes", async () => {
    const idp = new FakeIdentityProvider();
    const store = new PendingSignInStore();
    const start = await idp.beginSignIn({ redirectUri: `${PUBLIC_URL}/cb`, returnTo: "/", now: 0 });
    if (start.outcome !== "redirect") throw new Error("expected a redirect");
    store.put(start.pending, 0);
    expect(store.take(start.pending.state, 1)).toBe(start.pending);
    expect(store.take(start.pending.state, 2)).toBeUndefined();

    store.put(start.pending, 0);
    expect(store.take(start.pending.state, 10 * 60_000)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// GET /auth/sign-in
// ---------------------------------------------------------------------------------------------

describe("GET /auth/sign-in", () => {
  it("redirects to the authorization URL and sets the sign-in cookie", async () => {
    const h = await harness();
    const started = await beginSignIn(h.app, "/halls/eu-west-1");
    const location = new URL(started.location);
    expect(`${location.origin}${location.pathname}`).toBe(FAKE_AUTHORIZATION_ENDPOINT);
    expect(location.searchParams.get("redirect_uri")).toBe(`${PUBLIC_URL}${AUTH_PATHS.callback}`);
    expect(location.searchParams.get("state")).toBe(started.state);
    expect(started.response.headers["cache-control"]).toBe("no-store");

    const cookie = cookieNamed(started.response, SIGN_IN_COOKIE_NAME);
    expect(cookie.name.startsWith("__Host-")).toBe(true);
    expect(cookie.attributes.get("httponly")).toBe(true);
    expect(cookie.attributes.get("secure")).toBe(true);
    expect(cookie.attributes.get("samesite")).toBe("Lax");
    expect(cookie.attributes.get("path")).toBe("/");
    expect(cookie.attributes.get("max-age")).toBe("600");
    expect(cookie.attributes.has("domain")).toBe(false);
    expect(h.idp.beginCalls).toBe(1);
  });

  it("sends a signed-in User straight to the safe return path", async () => {
    const h = await harness();
    const { cookieValue } = await signIn(h.app);
    const response = await h.app.inject({
      method: "GET",
      url: `${AUTH_PATHS.signIn}?returnTo=${encodeURIComponent("/halls/x?y=1")}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookieValue}` },
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/halls/x?y=1");
    expect(h.idp.beginCalls).toBe(1);
  });

  it("fails the sign-in with the denial page where the Identity_Provider is unreachable", async () => {
    const h = await harness();
    h.idp.failBeginWith("The Identity_Provider could not be reached.");
    const response = await h.app.inject({ method: "GET", url: AUTH_PATHS.signIn });
    expect(response.statusCode).toBe(503);
    expectPageHeaders(response);
    expect(response.body).toContain("The Identity_Provider could not be reached.");
    expect(setCookies(response)).toHaveLength(0);
    expect(entries(h)).toMatchObject([
      {
        eventType: "sign-in-failed",
        user: { identity: "unknown" },
        role: null,
        outcome: "Failed",
        reason: "The Identity_Provider could not be reached.",
      },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// GET /auth/callback
// ---------------------------------------------------------------------------------------------

describe("GET /auth/callback", () => {
  it("fails without a token exchange where the state differs from the sign-in cookie", async () => {
    const h = await harness();
    const first = await beginSignIn(h.app);
    const second = await beginSignIn(h.app);
    const response = await callback(h.app, callbackQuery(first.location), second.state);
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain(escapeHtml(EXPIRED_SIGN_IN_REASON));
    expect(h.idp.completeCalls).toBe(0);
    expect(h.sessions.store.size).toBe(0);
    expectCleared(response, SIGN_IN_COOKIE_NAME);
    expect(entries(h)).toMatchObject([
      { eventType: "sign-in-failed", outcome: "Failed", reason: EXPIRED_SIGN_IN_REASON },
    ]);
  });

  it("fails without a token exchange where the cookie or the state is missing", async () => {
    const h = await harness();
    const started = await beginSignIn(h.app);
    const withoutCookie = await callback(h.app, callbackQuery(started.location), undefined);
    expect(withoutCookie.statusCode).toBe(400);
    const withoutState = await callback(h.app, "code=abc", started.state);
    expect(withoutState.statusCode).toBe(400);
    const repeatedState = await callback(
      h.app,
      `code=abc&state=${started.state}&state=${started.state}`,
      started.state,
    );
    expect(repeatedState.statusCode).toBe(400);
    expect(h.idp.completeCalls).toBe(0);
    expect(h.sessions.store.size).toBe(0);
  });

  it("uses a pending sign-in once", async () => {
    const h = await harness();
    const started = await beginSignIn(h.app);
    const query = callbackQuery(started.location);
    const first = await callback(h.app, query, started.state);
    expect(first.statusCode).toBe(303);
    const replay = await callback(h.app, query, started.state);
    expect(replay.statusCode).toBe(400);
    expect(replay.body).toContain(escapeHtml(EXPIRED_SIGN_IN_REASON));
    expect(h.idp.completeCalls).toBe(1);
    expect(h.sessions.store.size).toBe(1);
  });

  it("denies a person whose groups map to no Role and starts no Session (Req 1.5, 4.5)", async () => {
    const h = await harness();
    h.idp.signInAs({ subject: "outsider", displayName: "Out Sider", groups: ["finance"] });
    const started = await beginSignIn(h.app);
    const response = await callback(h.app, callbackQuery(started.location), started.state);
    expect(response.statusCode).toBe(403);
    expectPageHeaders(response);
    expect(response.body).toContain(escapeHtml(NO_ROLE_MESSAGE));
    expect(response.body).toMatch(/Contact an Administrator/);
    expect(setCookies(response).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE_NAME);
    expect(h.sessions.store.size).toBe(0);
    expect(entries(h)).toMatchObject([
      {
        eventType: "sign-in-failed",
        user: { identity: { issuer: FAKE_ISSUER, subject: "outsider" } },
        role: null,
        outcome: "Failed",
        action: "sign-in",
        reason: NO_ROLE_REASON,
      },
    ]);
  });

  it("shows the Identity_Provider's reason HTML-escaped and records the identity (Req 1.6, 4.5)", async () => {
    const h = await harness();
    const reason = `Account <b>locked</b> & "disabled"`;
    h.idp.failWith(reason, { issuer: FAKE_ISSUER, subject: "locked-1", displayName: "Locked" });
    const started = await beginSignIn(h.app);
    const response = await callback(h.app, callbackQuery(started.location), started.state);
    expect(response.statusCode).toBe(403);
    expectPageHeaders(response);
    expect(response.body).toContain(escapeHtml(reason));
    expect(response.body).not.toContain("<b>locked</b>");
    expect(h.sessions.store.size).toBe(0);
    expect(entries(h)).toMatchObject([
      {
        eventType: "sign-in-failed",
        user: { identity: { issuer: FAKE_ISSUER, subject: "locked-1" } },
        role: null,
        outcome: "Failed",
        reason,
      },
    ]);
  });

  it("records unknown where the failed sign-in returns no identity (Req 4.5)", async () => {
    const h = await harness();
    const started = await beginSignIn(h.app);
    const query = `${callbackQuery(started.location)}&error=access_denied&error_description=${encodeURIComponent("The user cancelled.")}`;
    const response = await callback(h.app, query, started.state);
    expect(response.statusCode).toBe(403);
    expect(response.body).toContain("The user cancelled.");
    expect(entries(h)).toMatchObject([
      {
        eventType: "sign-in-failed",
        user: { identity: "unknown" },
        role: null,
        outcome: "Failed",
        reason: "The user cancelled.",
      },
    ]);
  });

  it("starts a Session with the Session cookie and redirects to the return path (Req 1.3, 4.1)", async () => {
    const h = await harness();
    h.idp.signInAs({ subject: "ana", displayName: "Ana Ruiz", groups: ["rackwalk-users"] });
    const { response, cookieValue } = await signIn(h.app, "/halls/eu-west-1?row=3");
    expect(response.headers.location).toBe("/halls/eu-west-1?row=3");
    expect(response.headers["cache-control"]).toBe("no-store");

    const cookie = cookieNamed(response, SESSION_COOKIE_NAME);
    expect(cookie.name.startsWith("__Host-")).toBe(true);
    expect(cookie.attributes.get("httponly")).toBe(true);
    expect(cookie.attributes.get("secure")).toBe(true);
    expect(cookie.attributes.get("samesite")).toBe("Lax");
    expect(cookie.attributes.get("path")).toBe("/");
    expect(cookie.attributes.has("domain")).toBe(false);
    expect(cookie.attributes.has("max-age")).toBe(false);
    expect(cookie.attributes.has("expires")).toBe(false);
    expectCleared(response, SIGN_IN_COOKIE_NAME);

    const session = h.sessions.store.lookup(cookieValue, Date.now());
    expect(session?.role).toBe("Member");
    expect(session?.identity).toStrictEqual({
      issuer: FAKE_ISSUER,
      subject: "ana",
      displayName: "Ana Ruiz",
    });
    expect(entries(h)).toMatchObject([
      {
        eventType: "sign-in",
        user: { identity: { issuer: FAKE_ISSUER, subject: "ana" }, displayName: "Ana Ruiz" },
        role: "Member",
        outcome: "Succeeded",
      },
    ]);
  });

  it("assigns Administrator where the groups map to both Roles (Req 1.4)", async () => {
    const h = await harness();
    h.idp.signInAs({ subject: "both", groups: ["rackwalk-users", "rackwalk-admins"] });
    const { cookieValue } = await signIn(h.app);
    expect(h.sessions.store.lookup(cookieValue, Date.now())?.role).toBe("Administrator");
  });

  it.each(["//evil.example/steal", "/\\evil.example", "https://evil.example/", "/auth/sign-out"])(
    "replaces the unsafe return path %s with /",
    async (returnTo) => {
      const h = await harness();
      const { response } = await signIn(h.app, returnTo);
      expect(response.headers.location).toBe("/");
    },
  );

  it("gives each sign-in a new Session identifier", async () => {
    const h = await harness();
    const first = await signIn(h.app);
    const second = await signIn(h.app);
    expect(second.cookieValue).not.toBe(first.cookieValue);
    const firstSession = h.sessions.store.lookup(first.cookieValue, Date.now());
    const secondSession = h.sessions.store.lookup(second.cookieValue, Date.now());
    expect(firstSession).toBeDefined();
    expect(secondSession).toBeDefined();
    expect(secondSession?.key).not.toBe(firstSession?.key);
    expect(h.sessions.store.size).toBe(2);
  });

  it("does not turn a cookie set before the sign-in into a Session", async () => {
    const h = await harness();
    const planted = "planted-cookie-value";
    const started = await beginSignIn(h.app);
    const response = await h.app.inject({
      method: "GET",
      url: `${AUTH_PATHS.callback}?${callbackQuery(started.location)}`,
      headers: {
        cookie: `${SIGN_IN_COOKIE_NAME}=${started.state}; ${SESSION_COOKIE_NAME}=${planted}`,
      },
    });
    expect(response.statusCode).toBe(303);
    expect(cookieNamed(response, SESSION_COOKIE_NAME).value).not.toBe(planted);
    expect(h.sessions.store.lookup(planted, Date.now())).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// POST /auth/sign-out and GET /auth/signed-out
// ---------------------------------------------------------------------------------------------

describe("POST /auth/sign-out", () => {
  async function signOut(h: Harness, cookieValue: string): Promise<LightMyRequestResponse> {
    return h.app.inject({
      method: "POST",
      url: AUTH_PATHS.signOut,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`, origin: PUBLIC_URL },
    });
  }

  it("ends the Session, clears the cookie, and answers /auth/signed-out (Req 1.8, 4.1)", async () => {
    const h = await harness();
    const { cookieValue } = await signIn(h.app);
    const response = await signOut(h, cookieValue);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toStrictEqual({ redirectTo: AUTH_PATHS.signedOut });
    expectCleared(response, SESSION_COOKIE_NAME);

    // The cookie no longer works.
    expect(h.sessions.store.lookup(cookieValue, Date.now())).toBeUndefined();
    expect(h.sessions.store.size).toBe(0);
    const again = await signOut(h, cookieValue);
    expect(again.statusCode).toBe(401);

    expect(entries(h).map((entry) => [entry.eventType, entry.outcome])).toStrictEqual([
      ["sign-in", "Succeeded"],
      ["sign-out", "Succeeded"],
    ]);
    expect(entries(h)[1]).toMatchObject({ role: "Member", action: "sign-out" });
  });

  it("answers the Identity_Provider's end-session URL where it offers one", async () => {
    const h = await harness();
    h.idp.withEndSession();
    const { cookieValue } = await signIn(h.app);
    const response = await signOut(h, cookieValue);
    expect(response.statusCode).toBe(200);
    const redirectTo = new URL((response.json() as { redirectTo: string }).redirectTo);
    expect(`${redirectTo.origin}${redirectTo.pathname}`).toBe(FAKE_END_SESSION_ENDPOINT);
    expect(redirectTo.searchParams.get("post_logout_redirect_uri")).toBe(
      `${PUBLIC_URL}${AUTH_PATHS.signedOut}`,
    );
    expect(h.sessions.store.lookup(cookieValue, Date.now())).toBeUndefined();
  });

  it("rejects a sign-out from another origin and keeps the Session", async () => {
    const h = await harness();
    const { cookieValue } = await signIn(h.app);
    const response = await h.app.inject({
      method: "POST",
      url: AUTH_PATHS.signOut,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookieValue}`, origin: "https://evil.example" },
    });
    expect(response.statusCode).toBe(403);
    expect(h.sessions.store.lookup(cookieValue, Date.now())).toBeDefined();
  });
});

describe("GET /auth/signed-out", () => {
  it("serves the signed-out page with the security headers", async () => {
    const h = await harness();
    const response = await h.app.inject({ method: "GET", url: AUTH_PATHS.signedOut });
    expect(response.statusCode).toBe(200);
    expectPageHeaders(response);
    expect(response.body).toContain('href="/auth/sign-in"');
  });
});
