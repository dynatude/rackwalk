// Unit tests of the access gate (access-and-audit tasks.md, task 7.9; design choices 3 and 4;
// Req 1.1, 1.2). Each test builds a Fastify instance with the real gate (`gate.ts`), a real
// SessionStore and AuditLog over a MemoryAuditOutput (`test/support/test-session.ts`), and routes
// whose handlers record that they ran. The gate's Audit_Entries for denied actions are covered by
// Property 14 (`gate.authorization-entry.property.test.ts`); here the answers without a Session,
// the Origin check, and the declaration check at startup are tested.
import { once } from "node:events";
import { AUTH_PATHS, STATE_SYNC_PATH } from "@rackwalk/contract";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createTestSessions, type TestSessions } from "../../test/support/test-session.js";
import { createServer } from "../server/create-server.js";
import { crossOriginBody, unauthenticatedBody } from "../server/http-errors.js";
import { UpdateHub } from "../sync/hub.js";
import {
  declarationOf,
  GATE_CACHE_CONTROL,
  isSameOrigin,
  registerAccessGate,
  routeTarget,
  SESSION_COOKIE_NAME,
  signInRedirectUrl,
} from "./gate.js";

const PUBLIC_URL = "https://rackwalk.test.invalid";
const OTHER_ORIGIN = "https://elsewhere.test.invalid";

const apps: FastifyInstance[] = [];
const clients: WebSocket[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface Gated {
  readonly app: FastifyInstance;
  readonly sessions: TestSessions;
  /** The number of times each route's handler ran, by route path. */
  readonly runs: Map<string, number>;
}

/** A Fastify instance with the gate and a page, a session API route, and a state-changing route. */
async function gated(): Promise<Gated> {
  const app = Fastify({ logger: false });
  apps.push(app);
  const sessions = await createTestSessions();
  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
  });
  const runs = new Map<string, number>();
  const ran = (path: string) => () => {
    runs.set(path, (runs.get(path) ?? 0) + 1);
    return { ran: path };
  };
  app.get("/halls/:id", ran("/halls/:id"));
  app.get("/api/things", { config: { access: { kind: "session" } } }, ran("/api/things"));
  app.post(
    "/api/things",
    { config: { access: { kind: "action", action: "view-data-halls" } } },
    ran("POST /api/things"),
  );
  await app.ready();
  return { app, sessions, runs };
}

describe("the access gate without a Session", () => {
  it("redirects a page to the sign-in with the path and query in returnTo (Req 1.1)", async () => {
    const { app, runs } = await gated();
    const response = await app.inject({ method: "GET", url: "/halls/conn-1:region-a?view=2d&x=1" });

    expect(response.statusCode).toBe(302);
    expect(response.headers["cache-control"]).toBe(GATE_CACHE_CONTROL);
    const location = new URL(response.headers.location as string, PUBLIC_URL);
    expect(location.pathname).toBe(AUTH_PATHS.signIn);
    expect(location.searchParams.get("returnTo")).toBe("/halls/conn-1:region-a?view=2d&x=1");
    expect(runs.size).toBe(0);
  });

  it("redirects a page of no route, and a page with a cookie of no Session, alike", async () => {
    const { app } = await gated();
    const unknownPage = await app.inject({ method: "GET", url: "/somewhere/else?q=1" });
    expect(unknownPage.statusCode).toBe(302);
    expect(unknownPage.headers.location).toBe(signInRedirectUrl("/somewhere/else?q=1"));

    const endedSession = await app.inject({
      method: "GET",
      url: "/halls/a",
      headers: { cookie: `${SESSION_COOKIE_NAME}=not-a-session` },
    });
    expect(endedSession.statusCode).toBe(302);
    expect(endedSession.headers.location).toBe(signInRedirectUrl("/halls/a"));
  });

  it("serves the page once the request carries a Session", async () => {
    const { app, sessions, runs } = await gated();
    const { cookie } = sessions.start("Member");
    const response = await app.inject({ method: "GET", url: "/halls/a", headers: { cookie } });
    expect(response.statusCode).toBe(200);
    expect(runs.get("/halls/:id")).toBe(1);
  });

  it("answers an /api request with a 401, for a declared route and for no route (Req 1.2)", async () => {
    const { app, runs, sessions } = await gated();
    for (const url of ["/api/things", "/api/things?x=1", "/api/no-such-route"]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(401);
      expect(response.json(), url).toEqual(unauthenticatedBody());
      expect(response.headers["cache-control"], url).toBe(GATE_CACHE_CONTROL);
      expect(response.headers.location, url).toBeUndefined();
    }
    expect(runs.size).toBe(0);
    expect(sessions.output.lines).toEqual([]);
  });
});

describe("the Origin check (design choice 4)", () => {
  it.each([
    ["another origin", { origin: OTHER_ORIGIN }],
    ["no Origin header", {}],
    ["the origin null", { origin: "null" }],
  ])("rejects a POST with %s with a 403 and no Audit_Entry", async (_label, originHeader) => {
    const { app, sessions, runs } = await gated();
    const { cookie } = sessions.start("Administrator");
    const response = await app.inject({
      method: "POST",
      url: "/api/things",
      headers: { cookie, ...originHeader },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(crossOriginBody());
    expect(response.headers["cache-control"]).toBe(GATE_CACHE_CONTROL);
    expect(runs.size).toBe(0);
    expect(sessions.output.lines).toEqual([]);
  });

  it("lets a POST with the Rackwalk origin through", async () => {
    const { app, sessions, runs } = await gated();
    const { cookie } = sessions.start("Member");
    const response = await app.inject({
      method: "POST",
      url: "/api/things",
      headers: { cookie, origin: PUBLIC_URL },
    });
    expect(response.statusCode).toBe(200);
    expect(runs.get("POST /api/things")).toBe(1);
  });

  it("rejects a State_Sync upgrade without an Origin header with a 403 and no Audit_Entry", async () => {
    const sessions = await createTestSessions();
    const app = await createServer({
      hub: new UpdateHub({ isDataHall: () => false }),
      accessGate: { sessions: sessions.store, audit: sessions.audit, publicUrl: PUBLIC_URL },
      plainHttpForTests: true,
    });
    apps.push(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const { cookie } = sessions.start("Administrator");

    // `ws` sends no Origin header unless one is given.
    const client = new WebSocket(`${address.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
      headers: { cookie },
    });
    clients.push(client);
    client.on("error", () => {});
    const [request, response] = (await once(client, "unexpected-response")) as [
      { destroy(): void },
      { statusCode: number },
    ];
    request.destroy();
    expect(response.statusCode).toBe(403);
    expect(sessions.output.lines).toEqual([]);
  });
});

describe("the declaration check (design choice 3)", () => {
  async function gateOnly(): Promise<FastifyInstance> {
    const app = Fastify({ logger: false });
    apps.push(app);
    const sessions = await createTestSessions();
    await registerAccessGate(app, {
      sessions: sessions.store,
      audit: sessions.audit,
      publicUrl: PUBLIC_URL,
    });
    return app;
  }

  it.each(["/api/undeclared", "/auth/undeclared"])(
    "refuses the route %s without config.access",
    async (url) => {
      const app = await gateOnly();
      expect(() => app.get(url, async () => ({}))).toThrow(/declares no access in config\.access/);
    },
  );

  it("refuses a malformed declaration", async () => {
    const app = await gateOnly();
    expect(() =>
      app.get(
        "/api/malformed",
        { config: { access: { kind: "action", action: "run-anything" } as never } },
        async () => ({}),
      ),
    ).toThrow(/malformed config\.access/);
  });

  it("accepts a page route outside /api/ and /auth/ without a declaration", async () => {
    const app = await gateOnly();
    expect(() => app.get("/apiary", async () => ({}))).not.toThrow();
    await app.ready();
  });

  it("makes createServer reject for a route under /api/ without config.access", async () => {
    const sessions = await createTestSessions();
    await expect(
      createServer({
        hub: new UpdateHub({ isDataHall: () => false }),
        accessGate: { sessions: sessions.store, audit: sessions.audit, publicUrl: PUBLIC_URL },
        plainHttpForTests: true,
        routes: (app) => {
          app.get("/api/forgotten", async () => ({}));
        },
      }),
    ).rejects.toThrow(/\/api\/forgotten declares no access/);
  });
});

describe("the gate's pure helpers", () => {
  it("declarationOf: a route's own, else session under /api/ and /auth/, else page", () => {
    expect(declarationOf({ kind: "public" }, "/api/x")).toEqual({ kind: "public" });
    expect(declarationOf(undefined, "/api/x")).toEqual({ kind: "session" });
    expect(declarationOf(undefined, "/auth/x")).toEqual({ kind: "session" });
    expect(declarationOf(undefined, "/api")).toEqual({ kind: "page" });
    expect(declarationOf(undefined, "/")).toEqual({ kind: "page" });
  });

  it("signInRedirectUrl keeps a safe path and query and replaces an unsafe one with /", () => {
    expect(signInRedirectUrl("/halls/a?b=c")).toBe(
      `${AUTH_PATHS.signIn}?returnTo=${encodeURIComponent("/halls/a?b=c")}`,
    );
    expect(signInRedirectUrl("//evil.example/")).toBe(`${AUTH_PATHS.signIn}?returnTo=%2F`);
  });

  it("isSameOrigin accepts only the one origin", () => {
    expect(isSameOrigin(PUBLIC_URL, PUBLIC_URL)).toBe(true);
    expect(isSameOrigin(`${PUBLIC_URL}/`, PUBLIC_URL)).toBe(true);
    expect(isSameOrigin(OTHER_ORIGIN, PUBLIC_URL)).toBe(false);
    expect(isSameOrigin("http://rackwalk.test.invalid", PUBLIC_URL)).toBe(false);
    expect(isSameOrigin(undefined, PUBLIC_URL)).toBe(false);
    expect(isSameOrigin([PUBLIC_URL, PUBLIC_URL], PUBLIC_URL)).toBe(false);
    expect(isSameOrigin("null", PUBLIC_URL)).toBe(false);
    expect(isSameOrigin("", PUBLIC_URL)).toBe(false);
  });

  it("routeTarget keeps the route pattern and the string parameters", () => {
    expect(routeTarget("/api/x/:id", { id: "conn-1", n: 3 })).toEqual({
      type: "route",
      path: "/api/x/:id",
      params: { id: "conn-1" },
    });
    expect(routeTarget("/api/x", undefined)).toEqual({ type: "route", path: "/api/x", params: {} });
  });
});
