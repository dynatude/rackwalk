// Unit tests of the Session routes (access-and-audit tasks.md, task 8.10; design.md, "Session
// routes"; design choices 3, 6, and 15; Req 1.12, 1.16, 2.5). Each test builds a Fastify instance
// with the real access gate, a real SessionStore and AuditLog (test/support/test-session.ts), a
// real CloudIdentityVault, and a real SqliteStorage over an in-memory database, so a request passes
// the gate as a Rackwalk_Client's request would.
import {
  ACCESS_ROUTES,
  type ConnectionId,
  DEFAULT_SETTINGS,
  permittedActions,
  type RackwalkSettings,
} from "@rackwalk/contract";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import {
  createTestSessions,
  type TestSession,
  type TestSessions,
} from "../../test/support/test-session.js";
import { UNAUTHENTICATED_MESSAGE } from "../server/http-errors.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { CloudCredentials } from "./cloud-identity/credentials.js";
import { CloudIdentityVault, type VaultConnectionInfo } from "./cloud-identity/vault.js";
import { registerAccessGate } from "./gate.js";
import {
  INVALID_SETTINGS_MESSAGE,
  registerSessionRoutes,
  SESSION_ROUTE_FAILED_MESSAGE,
  SETTINGS_BODY_LIMIT_BYTES,
} from "./session-routes.js";

const PUBLIC_URL = "https://rackwalk.test";
const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);
const MINUTE = 60_000;

const CONNECTION_ID = "sim-lab" as ConnectionId;
const CONNECTIONS: readonly VaultConnectionInfo[] = Object.freeze([
  {
    connectionId: CONNECTION_ID,
    connectionName: "Simulated lab",
    signIn: { method: "simulated", displayName: "Simulated sign-in" },
  },
  {
    connectionId: "no-sign-in" as ConnectionId,
    connectionName: "Read-only",
    signIn: null,
  },
]);

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

interface Harness {
  readonly app: FastifyInstance;
  readonly time: FakeTime;
  readonly sessions: TestSessions;
  readonly vault: CloudIdentityVault;
  readonly storage: SqliteStorage;
}

const opened: Harness[] = [];

afterEach(async () => {
  for (const h of opened.splice(0)) {
    await h.app.close();
    h.storage.close();
  }
});

async function harness(): Promise<Harness> {
  const time = new FakeTime(T0);
  const sessions = await createTestSessions({ clock: time, timers: time });
  const vault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => CONNECTIONS,
    flowFor: () => undefined,
  });
  const storage = SqliteStorage.open(":memory:");
  const app = Fastify({ logger: false });
  const h: Harness = { app, time, sessions, vault, storage };
  opened.push(h);
  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
    clock: time,
  });
  registerSessionRoutes(app, {
    sessions: sessions.store,
    cloudIdentities: vault,
    storage,
    clock: time,
  });
  await app.ready();
  return h;
}

function getSession(h: Harness, session: TestSession): Promise<LightMyRequestResponse> {
  return h.app.inject({
    method: "GET",
    url: ACCESS_ROUTES.session,
    headers: { cookie: session.cookie },
  });
}

function reportActivity(h: Harness, session: TestSession): Promise<LightMyRequestResponse> {
  return h.app.inject({
    method: "POST",
    url: ACCESS_ROUTES.activity,
    headers: { cookie: session.cookie, origin: PUBLIC_URL },
  });
}

function putSettings(
  h: Harness,
  session: TestSession,
  payload: string,
  contentType = "application/json",
): Promise<LightMyRequestResponse> {
  return h.app.inject({
    method: "PUT",
    url: ACCESS_ROUTES.settings,
    headers: { cookie: session.cookie, origin: PUBLIC_URL, "content-type": contentType },
    payload,
  });
}

function expectNoStore(response: LightMyRequestResponse): void {
  expect(response.headers["cache-control"]).toBe("no-store");
}

function expectInvalidSettings(response: LightMyRequestResponse): void {
  expect(response.statusCode).toBe(400);
  expectNoStore(response);
  expect(response.json()).toStrictEqual({
    statusCode: 400,
    error: "Bad Request",
    message: INVALID_SETTINGS_MESSAGE,
  });
}

const CHANGED_SETTINGS: RackwalkSettings = {
  walkingSpeed: 2.5,
  reducedMotion: true,
  focusSwitchKey: "F8",
  componentDrawDistance: 20,
  viewLayersOn: { network: false, generic: true },
  reducedDetailMode: true,
  // The hall-polish fields away from their defaults, so the round trips carry them too.
  lookSensitivity: 1.5,
  invertedLook: true,
  fieldOfView: 50,
  sound: true,
  colorByMode: "vm-size",
};

// ---------------------------------------------------------------------------------------------
// GET /api/session
// ---------------------------------------------------------------------------------------------

describe("GET /api/session", () => {
  it("answers a Member's SessionInfo with the Member's actions and no stored settings (Req 2.5)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const response = await getSession(h, member);
    expect(response.statusCode).toBe(200);
    expectNoStore(response);
    expect(response.json()).toStrictEqual({
      user: { displayName: member.session.identity.displayName },
      role: "Member",
      permittedActions: ["view-data-halls", "use-cloud-identity"],
      cloudIdentities: [
        {
          connectionId: CONNECTION_ID,
          connectionName: "Simulated lab",
          signIn: { method: "simulated", displayName: "Simulated sign-in" },
          state: "none",
        },
        {
          connectionId: "no-sign-in",
          connectionName: "Read-only",
          signIn: null,
          state: "none",
        },
      ],
      settings: null,
      sessionIdleTimeout: 30 * MINUTE,
      sessionTag: member.session.tag,
    });
    expect(member.session.tag).not.toBe(member.cookieValue);
  });

  it("answers an Administrator's SessionInfo with the stored settings and a connected Cloud_Identity", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    h.storage.saveSettings(admin.session.userId, CHANGED_SETTINGS, h.time.now());
    h.vault.connect(
      admin.session.key,
      admin.session.userId,
      CONNECTION_ID,
      {
        kind: "connected",
        identityName: "Simulated identity of Admin",
        credentials: new CloudCredentials({ token: "rwSecret-session-routes-token" }),
        renewable: false,
      },
      h.time.now(),
    );

    const response = await getSession(h, admin);
    expect(response.statusCode).toBe(200);
    expectNoStore(response);
    expect(response.body).not.toContain("rwSecret-session-routes-token");
    const info = response.json();
    expect(info.role).toBe("Administrator");
    expect(info.permittedActions).toStrictEqual(permittedActions("Administrator"));
    expect(info.permittedActions).toContain("view-administrator-records");
    expect(info.settings).toStrictEqual(CHANGED_SETTINGS);
    expect(info.cloudIdentities[0]).toStrictEqual({
      connectionId: CONNECTION_ID,
      connectionName: "Simulated lab",
      signIn: { method: "simulated", displayName: "Simulated sign-in" },
      state: "connected",
      identityName: "Simulated identity of Admin",
    });
  });

  it("answers 401 with no-store without a Session", async () => {
    const h = await harness();
    const response = await h.app.inject({ method: "GET", url: ACCESS_ROUTES.session });
    expect(response.statusCode).toBe(401);
    expectNoStore(response);
    expect(response.json().message).toBe(UNAUTHENTICATED_MESSAGE);
  });
});

// ---------------------------------------------------------------------------------------------
// POST /api/session/activity
// ---------------------------------------------------------------------------------------------

describe("POST /api/session/activity", () => {
  it("moves the idle deadline to the time of the report (Req 1.7, 1.12)", async () => {
    const h = await harness();
    const reporting = h.sessions.start("Member");
    const silent = h.sessions.start("Member");

    h.time.advance(20 * MINUTE);
    const report = await reportActivity(h, reporting);
    expect(report.statusCode).toBe(204);
    expectNoStore(report);
    expect(report.body).toBe("");
    expect(h.sessions.store.lookup(reporting.cookieValue, h.time.now())?.lastActivityAt).toBe(
      T0 + 20 * MINUTE,
    );

    // 40 minutes after the start: past the 30-minute Session_Idle_Timeout of the silent Session,
    // within it for the Session that reported at 20 minutes.
    h.time.advance(20 * MINUTE);
    expect((await getSession(h, reporting)).statusCode).toBe(200);
    expect((await getSession(h, silent)).statusCode).toBe(401);

    // A report after the deadline is too late: the Session has ended.
    h.time.advance(31 * MINUTE);
    const late = await reportActivity(h, reporting);
    expect(late.statusCode).toBe(401);
    expectNoStore(late);
    expect((await getSession(h, reporting)).statusCode).toBe(401);
  });

  it("does not move the deadline for other requests of the Session", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    h.time.advance(20 * MINUTE);
    expect((await getSession(h, session)).statusCode).toBe(200);
    expect(h.sessions.store.lookup(session.cookieValue, h.time.now())?.lastActivityAt).toBe(T0);
    h.time.advance(10 * MINUTE);
    expect((await getSession(h, session)).statusCode).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------------
// PUT /api/settings
// ---------------------------------------------------------------------------------------------

describe("PUT /api/settings", () => {
  it("stores valid settings for the User, so that a later Session gets them (Req 1.16)", async () => {
    const h = await harness();
    const first = h.sessions.start("Member");
    const response = await putSettings(h, first, JSON.stringify(CHANGED_SETTINGS));
    expect(response.statusCode).toBe(204);
    expectNoStore(response);
    expect(response.body).toBe("");

    const later = h.sessions.start("Member", { identity: first.session.identity });
    expect((await getSession(h, later)).json().settings).toStrictEqual(CHANGED_SETTINGS);
    const other = h.sessions.start("Member");
    expect((await getSession(h, other)).json().settings).toBeNull();
  });

  it.each([
    ["a value out of range", JSON.stringify({ ...DEFAULT_SETTINGS, walkingSpeed: 99 })],
    ["an unknown key", JSON.stringify({ ...DEFAULT_SETTINGS, apiToken: "x" })],
    ["a missing field", JSON.stringify({ walkingSpeed: 1.5 })],
    ["a body that is not JSON", "{not json"],
    ["an empty JSON body", "null"],
  ])("answers 400 with the fixed message for %s and keeps the stored settings", async (_, body) => {
    const h = await harness();
    const session = h.sessions.start("Member");
    expect((await putSettings(h, session, JSON.stringify(CHANGED_SETTINGS))).statusCode).toBe(204);
    const response = await putSettings(h, session, body);
    expectInvalidSettings(response);
    expect(response.body).not.toContain("not json");
    expect((await getSession(h, session)).json().settings).toStrictEqual(CHANGED_SETTINGS);
  });

  it("answers 400 for settings within the schema but larger than 16 KiB", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    const viewLayersOn: Record<string, boolean> = {};
    for (let index = 0; index < 256; index += 1) {
      viewLayersOn[`${String(index).padStart(3, "0")}-${"x".repeat(124)}`] = index % 2 === 0;
    }
    const payload = JSON.stringify({ ...DEFAULT_SETTINGS, viewLayersOn });
    expect(Buffer.byteLength(payload)).toBeGreaterThan(SETTINGS_BODY_LIMIT_BYTES);
    expectInvalidSettings(await putSettings(h, session, payload));
    expect(h.storage.loadSettings(session.session.userId).found).toBe(false);
  });

  it("answers 400 for a body of another media type", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    expectInvalidSettings(
      await putSettings(h, session, JSON.stringify(CHANGED_SETTINGS), "text/plain"),
    );
    expect(h.storage.loadSettings(session.session.userId).found).toBe(false);
  });

  it("answers 400 for a View_Layer named __proto__, which Fastify's prototype-poisoning check rejects", async () => {
    // Current behaviour, documented: the schema and the client accept "__proto__" as an Extension
    // name, but Fastify's default `onProtoPoisoning: "error"` rejects the JSON body before the
    // route runs, so such settings cannot be stored through this route.
    const h = await harness();
    const session = h.sessions.start("Member");
    const payload = `{"walkingSpeed":1.5,"reducedMotion":false,"focusSwitchKey":"F6","componentDrawDistance":10,"viewLayersOn":{"__proto__":true},"reducedDetailMode":false}`;
    expectInvalidSettings(await putSettings(h, session, payload));
    expect(h.storage.loadSettings(session.session.userId).found).toBe(false);
  });

  it("answers 500 with a fixed message where the settings cannot be stored", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    h.storage.close();
    const response = await putSettings(h, session, JSON.stringify(CHANGED_SETTINGS));
    expect(response.statusCode).toBe(500);
    expectNoStore(response);
    expect(response.json()).toStrictEqual({
      statusCode: 500,
      error: "Internal Server Error",
      message: SESSION_ROUTE_FAILED_MESSAGE,
    });
  });

  it.each([
    ["lookSensitivity", 5],
    ["fieldOfView", 30],
    ["colorByMode", "rainbow"],
    ["sound", "yes"],
    ["invertedLook", 1],
  ])(
    "answers 400 for the added field %s out of range (hall-polish Req 17.11)",
    async (key, value) => {
      const h = await harness();
      const session = h.sessions.start("Member");
      expectInvalidSettings(
        await putSettings(h, session, JSON.stringify({ ...DEFAULT_SETTINGS, [key]: value })),
      );
      expect(h.storage.loadSettings(session.session.userId).found).toBe(false);
    },
  );

  it("fills each added field that the body leaves out from the stored settings (hall-polish Req 17.11)", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    const stored: RackwalkSettings = {
      ...CHANGED_SETTINGS,
      lookSensitivity: 2,
      invertedLook: true,
      fieldOfView: 70,
      sound: true,
      colorByMode: "availability-zone",
    };
    h.storage.saveSettings(session.session.userId, stored, h.time.now());
    const {
      lookSensitivity: _l,
      invertedLook: _i,
      fieldOfView: _f,
      sound: _s,
      colorByMode: _c,
      ...earlier
    } = DEFAULT_SETTINGS;
    // The body sets one added field and leaves the others out.
    const body = { ...earlier, walkingSpeed: 3, sound: false };
    expect((await putSettings(h, session, JSON.stringify(body))).statusCode).toBe(204);
    expect(h.storage.loadSettings(session.session.userId)).toStrictEqual({
      found: true,
      settings: { ...stored, ...earlier, walkingSpeed: 3, sound: false },
    });
  });

  it("fills each added field that the body leaves out with its default where none are stored", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    const {
      lookSensitivity: _l,
      invertedLook: _i,
      fieldOfView: _f,
      sound: _s,
      colorByMode: _c,
      ...earlier
    } = CHANGED_SETTINGS;
    expect((await putSettings(h, session, JSON.stringify(earlier))).statusCode).toBe(204);
    expect(h.storage.loadSettings(session.session.userId)).toStrictEqual({
      found: true,
      settings: { ...DEFAULT_SETTINGS, ...earlier },
    });
  });

  it("rejects a request without a Session or from another origin", async () => {
    const h = await harness();
    const session = h.sessions.start("Member");
    const anonymous = await h.app.inject({
      method: "PUT",
      url: ACCESS_ROUTES.settings,
      headers: { origin: PUBLIC_URL, "content-type": "application/json" },
      payload: JSON.stringify(CHANGED_SETTINGS),
    });
    expect(anonymous.statusCode).toBe(401);
    const crossOrigin = await h.app.inject({
      method: "PUT",
      url: ACCESS_ROUTES.settings,
      headers: {
        cookie: session.cookie,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      payload: JSON.stringify(CHANGED_SETTINGS),
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(h.storage.loadSettings(session.session.userId).found).toBe(false);
  });
});
