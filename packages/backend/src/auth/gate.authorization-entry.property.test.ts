// Feature: access-and-audit, Property 14: Exactly one authorization-error entry per denied request.
// For all requests whose declaration is an action the Session's Role is not permitted, the gate
// writes exactly one `authorization-error` Audit_Entry, with the action, the target, the outcome
// Rejected, and the authorization reason, and the route handler does not run.
//
// **Validates: Requirements 2.2, 4.3**
//
// Each run builds a Fastify instance with the real access gate (`gate.ts`), a real SessionStore
// and AuditLog over a MemoryAuditOutput (`test/support/test-session.ts`), and generated routes:
// each route has a method, a path under `/api/` with one to three parameters, and an `action`
// declaration over every RackwalkAction. Its handler records that it ran. The run then sends a
// sequence of generated requests through `inject`: with the Session of a generated Role, with an
// unknown Session cookie, or with none; with the Rackwalk origin, another origin, or no `Origin`
// header; from one of several client IP addresses; with generated parameter values. After each
// request the test checks the outcome against the Permission_Matrix:
// - a denied request (a Session whose Role the matrix does not permit for the action) is a 403,
//   its handler does not run, and the output holds exactly one new line: an `authorization-error`
//   entry with the action, the route pattern and its decoded parameters as the target, the outcome
//   Rejected, the reason "The Role <Role> is not permitted to <action text>.", the Session's User
//   and Role, and the request's client IP address;
// - a permitted request runs its handler and writes no entry;
// - a request without a Session (401) and a state-changing request that fails the Origin check
//   (403, design choice 4) write no entry and run no handler.
// Every entry identifier of a run is unique.
import { isPermitted, type RackwalkAction, type Role } from "@rackwalk/contract";
import fc from "fast-check";
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { arbRackwalkAction, arbRole } from "../../test/support/arb/access.js";
import {
  createTestSessions,
  sessionCookieHeader,
  type TestSession,
} from "../../test/support/test-session.js";
import { authorizationReason } from "../audit/audit-entry.js";
import { registerAccessGate } from "./gate.js";

const PUBLIC_URL = "https://rackwalk.test.invalid";
const OTHER_ORIGIN = "https://elsewhere.test.invalid";
const CLIENT_IPS = ["127.0.0.1", "10.2.0.17", "192.0.2.44", "::1"] as const;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const STATE_CHANGING: ReadonlySet<Method> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// ---------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------

interface RouteCase {
  readonly method: Method;
  readonly action: RackwalkAction;
  /** The parameter names, unique within the route. */
  readonly params: readonly string[];
}

type SessionChoice =
  | { readonly kind: "session"; readonly index: number }
  | { readonly kind: "unknown-cookie" }
  | { readonly kind: "none" };

type OriginChoice = "rackwalk" | "other" | "absent";

interface RequestCase {
  readonly route: number;
  readonly session: SessionChoice;
  readonly origin: OriginChoice;
  readonly ip: (typeof CLIENT_IPS)[number];
  /** One value per parameter of the route, before URL encoding; at least one character each. */
  readonly values: readonly string[];
}

interface GateCase {
  readonly roles: readonly Role[];
  readonly routes: readonly RouteCase[];
  readonly requests: readonly RequestCase[];
}

const arbMethod: fc.Arbitrary<Method> = fc.constantFrom("GET", "POST", "PUT", "PATCH", "DELETE");

const arbParamNames: fc.Arbitrary<string[]> = fc.uniqueArray(
  fc.constantFrom("connectionId", "id", "name", "layoutId", "hall", "p"),
  { minLength: 1, maxLength: 3 },
);

const arbRoute: fc.Arbitrary<RouteCase> = fc.record({
  method: arbMethod,
  action: arbRackwalkAction,
  params: arbParamNames,
});

/**
 * Parameter values with characters that URL encoding changes, decoded again by the router. A value
 * of dots only (`.`, `..`) is left out: `encodeURIComponent` keeps it, so it becomes a dot segment
 * of the URL, which URL parsing removes before the request reaches the router.
 */
const arbParamValue: fc.Arbitrary<string> = fc
  .string({
    unit: fc.constantFrom("a", "Z", "0", "-", "_", "~", ".", " ", "é", ":", "@", "+", "%", "ü"),
    minLength: 1,
    maxLength: 12,
  })
  .filter((value) => !/^\.+$/.test(value));

function arbRequestFor(routes: readonly RouteCase[], sessionCount: number) {
  return fc.integer({ min: 0, max: routes.length - 1 }).chain((route) =>
    fc.record({
      route: fc.constant(route),
      session: fc.oneof(
        {
          arbitrary: fc
            .integer({ min: 0, max: sessionCount - 1 })
            .map((index): SessionChoice => ({ kind: "session", index })),
          weight: 6,
        },
        { arbitrary: fc.constant<SessionChoice>({ kind: "unknown-cookie" }), weight: 1 },
        { arbitrary: fc.constant<SessionChoice>({ kind: "none" }), weight: 1 },
      ),
      origin: fc.oneof(
        { arbitrary: fc.constant<OriginChoice>("rackwalk"), weight: 6 },
        { arbitrary: fc.constantFrom<OriginChoice>("other", "absent"), weight: 1 },
      ),
      ip: fc.constantFrom(...CLIENT_IPS),
      values: fc.array(arbParamValue, {
        minLength: (routes[route] as RouteCase).params.length,
        maxLength: (routes[route] as RouteCase).params.length,
      }),
    }),
  );
}

const arbGateCase: fc.Arbitrary<GateCase> = fc
  .record({
    roles: fc.array(arbRole, { minLength: 1, maxLength: 3 }),
    routes: fc.array(arbRoute, { minLength: 1, maxLength: 4 }),
  })
  .chain(({ roles, routes }) =>
    fc.record({
      roles: fc.constant(roles),
      routes: fc.constant(routes),
      requests: fc.array(arbRequestFor(routes, roles.length), { minLength: 1, maxLength: 8 }),
    }),
  );

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

/** The route pattern of route `index`: `/api/property-14/r<index>/:a/:b`. */
function routePattern(index: number, route: RouteCase): string {
  return `/api/property-14/r${index}/${route.params.map((name) => `:${name}`).join("/")}`;
}

function routeUrl(index: number, values: readonly string[]): string {
  return `/api/property-14/r${index}/${values.map((value) => encodeURIComponent(value)).join("/")}`;
}

type Expected = "cross-origin" | "unauthenticated" | "allowed" | "denied";

interface Seen {
  denied: number;
  allowed: number;
  unauthenticated: number;
  crossOrigin: number;
}

function expectedOutcome(route: RouteCase, request: RequestCase, role: Role | undefined): Expected {
  if (STATE_CHANGING.has(route.method) && request.origin !== "rackwalk") return "cross-origin";
  if (role === undefined) return "unauthenticated";
  return isPermitted(role, route.action) ? "allowed" : "denied";
}

async function runGateCase(c: GateCase, seen: Seen): Promise<void> {
  const app: FastifyInstance = Fastify({ logger: false });
  try {
    const tests = await createTestSessions();
    await registerAccessGate(app, {
      sessions: tests.store,
      audit: tests.audit,
      publicUrl: PUBLIC_URL,
    });
    const handlerRuns = c.routes.map(() => 0);
    c.routes.forEach((route, index) => {
      app.route({
        method: route.method,
        url: routePattern(index, route),
        config: { access: { kind: "action", action: route.action } },
        handler: async () => {
          handlerRuns[index] = (handlerRuns[index] as number) + 1;
          return { ran: index };
        },
      });
    });
    await app.ready();

    const sessions: TestSession[] = c.roles.map((role) => tests.start(role));
    const ids = new Set<string>();

    for (const request of c.requests) {
      const route = c.routes[request.route] as RouteCase;
      const session =
        request.session.kind === "session"
          ? (sessions[request.session.index] as TestSession)
          : undefined;
      const headers: Record<string, string> = {};
      if (session !== undefined) headers.cookie = session.cookie;
      if (request.session.kind === "unknown-cookie") {
        headers.cookie = sessionCookieHeader("bm90LWEtc2Vzc2lvbi1jb29raWUtdmFsdWU");
      }
      if (request.origin === "rackwalk") headers.origin = PUBLIC_URL;
      if (request.origin === "other") headers.origin = OTHER_ORIGIN;

      const linesBefore = tests.output.lines.length;
      const runsBefore = handlerRuns[request.route] as number;
      const response = await app.inject({
        method: route.method,
        url: routeUrl(request.route, request.values),
        headers,
        remoteAddress: request.ip,
      });
      const newEntries = tests.output.entries.slice(linesBefore);
      const ran = (handlerRuns[request.route] as number) - runsBefore;
      const expected = expectedOutcome(route, request, session?.session.role);
      const context = { expected, route, request };

      switch (expected) {
        case "cross-origin":
          seen.crossOrigin += 1;
          expect(response.statusCode, JSON.stringify(context)).toBe(403);
          expect(newEntries, JSON.stringify(context)).toStrictEqual([]);
          expect(ran, JSON.stringify(context)).toBe(0);
          break;
        case "unauthenticated":
          seen.unauthenticated += 1;
          expect(response.statusCode, JSON.stringify(context)).toBe(401);
          expect(newEntries, JSON.stringify(context)).toStrictEqual([]);
          expect(ran, JSON.stringify(context)).toBe(0);
          break;
        case "allowed":
          seen.allowed += 1;
          expect(response.statusCode, JSON.stringify(context)).toBe(200);
          expect(newEntries, JSON.stringify(context)).toStrictEqual([]);
          expect(ran, JSON.stringify(context)).toBe(1);
          break;
        case "denied": {
          seen.denied += 1;
          const { identity, role } = (session as TestSession).session;
          expect(response.statusCode, JSON.stringify(context)).toBe(403);
          expect(ran, JSON.stringify(context)).toBe(0);
          expect(newEntries, JSON.stringify(context)).toHaveLength(1);
          const entry = newEntries[0] as Record<string, unknown>;
          const params = Object.fromEntries(
            route.params.map((name, index) => [name, request.values[index] as string]),
          );
          expect(entry, JSON.stringify(context)).toStrictEqual({
            record: "rackwalk-audit",
            id: expect.any(String),
            eventType: "authorization-error",
            user: {
              identity: { issuer: identity.issuer, subject: identity.subject },
              displayName: identity.displayName,
            },
            role,
            timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
            clientIp: request.ip,
            action: route.action,
            target: { type: "route", path: routePattern(request.route, route), params },
            outcome: "Rejected",
            reason: authorizationReason(role, route.action),
          });
          const id = entry.id as string;
          expect(ids.has(id), "entry identifiers are unique").toBe(false);
          ids.add(id);
          break;
        }
      }
    }

    // Across the run: one entry per denied request, and nothing else in the output.
    const denied = c.requests.filter((request) => {
      const route = c.routes[request.route] as RouteCase;
      const role =
        request.session.kind === "session"
          ? (sessions[request.session.index] as TestSession).session.role
          : undefined;
      return expectedOutcome(route, request, role) === "denied";
    }).length;
    expect(tests.output.lines).toHaveLength(denied);
  } finally {
    await app.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 14: Exactly one authorization-error entry per denied request", () => {
  it("writes exactly one authorization-error entry per denied request and runs no handler for it", async () => {
    const seen: Seen = { denied: 0, allowed: 0, unauthenticated: 0, crossOrigin: 0 };
    await fc.assert(
      fc.asyncProperty(arbGateCase, (c) => runGateCase(c, seen)),
      { numRuns: 100 },
    );
    // Every outcome occurred, so the property was not met vacuously.
    expect(seen.denied).toBeGreaterThan(0);
    expect(seen.allowed).toBeGreaterThan(0);
    expect(seen.unauthenticated).toBeGreaterThan(0);
    expect(seen.crossOrigin).toBeGreaterThan(0);
  }, 120_000);
});
