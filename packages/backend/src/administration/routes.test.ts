// Unit tests of the admin HTTP routes (administration tasks.md, task 11.2; design.md, "Admin
// routes (backend)" and Error Handling, "Admin-request faults"; Req 1.8, 1.10, 3.19, 4.2, 5.10).
// Each test builds a Fastify instance with the real access gate, a real SessionStore and AuditLog
// over a MemoryAuditOutput (`test/support/test-session.ts`), and a real AdministrationService over
// in-memory SQLite, the Inventory_Service with the Simulated_Adapter, and the State_Sync on fake
// time, and sends its requests through Fastify's `inject`.
import { randomBytes } from "node:crypto";
import type { ConnectionId, RackwalkAction, SecretReference } from "@rackwalk/contract";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  createTestSessions,
  type TestSession,
  type TestSessions,
} from "../../test/support/test-session.js";
import { authorizationReason } from "../audit/audit-entry.js";
import { registerAccessGate } from "../auth/gate.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SearchService } from "../search/search-service.js";
import { ADMIN_BODY_TOO_LARGE_MESSAGE, ADMIN_INVALID_BODY_MESSAGE } from "../server/http-errors.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { RefreshScheduler } from "../sync/scheduler.js";
import { StateSync } from "../sync/state-sync.js";
import { AdministrationService } from "./administration-service.js";
import { DefinitionStore } from "./definition-store.js";
import {
  ADMIN_EXPORT_CONTENT_TYPE,
  ADMIN_ROUTES,
  CONNECTION_BODY_LIMIT_BYTES,
  exportContentDisposition,
  registerAdminRoutes,
} from "./routes.js";
import { SavedConnectionStore } from "./saved-connection-store.js";
import { SavedSecretResolver } from "./saved-secret-resolver.js";

const PUBLIC_URL = "https://rackwalk.test";
const CONFIGURED = "configured-lab" as ConnectionId;
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY = randomBytes(32).toString("base64");
/** Credential values that must reach no response body. */
const SECRET = "rwSecret-admin-route-credential-7Qx";
const CHANGED_SECRET = "rwSecret-admin-route-changed-credential-3Kp";
const TEST_SECRET = "rwSecret-admin-route-test-credential-9Lm";
const SIMULATED = {
  seed: 7,
  regionCount: 2,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 2,
};

const connectionRequest = (extra: object = {}) => ({
  adapterType: "simulated",
  name: "Saved lab",
  simulated: SIMULATED,
  credentials: { token: SECRET },
  ...extra,
});

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Harness {
  readonly app: FastifyInstance;
  readonly sessions: TestSessions;
  readonly service: AdministrationService;
  readonly sync: StateSync;
  /** Every response that the harness received, in order. */
  readonly responses: LightMyRequestResponse[];
}

async function harness(): Promise<Harness> {
  const loaded = validateConfig(
    withAccessAndAudit({
      cloudConnections: [
        { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: SIMULATED },
      ],
    }),
    [computeExtension],
    { plainHttpForTests: true },
  );
  if (!loaded.ok) throw new Error(startupFaultReport(loaded.faults));
  const config = loaded.config;
  const { runtime, time } = fakeAdapterRuntime(1_000_000);
  const storage = SqliteStorage.open(":memory:");
  cleanups.push(() => storage.close());
  const secrets = new SavedSecretResolver({
    base: new SecretResolver({ env: { RACKWALK_CREDENTIAL_KEY: KEY } }),
    storage,
    credentialKey: KEY_REFERENCE,
  });
  const store = new SavedConnectionStore({ storage, clock: time });
  const definitions = new DefinitionStore({ storage, clock: time });
  const inventory = new InventoryService({
    registry: config.registry,
    runtime,
    secrets,
    topology: (id) => definitions.topology(id),
  });
  const registration = await inventory.load(config.cloudConnections);
  if (!registration.ok) throw new Error("the configured Cloud_Connection did not load");
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink: () => {},
    layoutDefinitions: (id) => definitions.layoutDefinitions(id),
  });
  cleanups.push(() => sync.close());
  const sessions = await createTestSessions();
  const service = new AdministrationService({
    registry: config.registry,
    configured: config.cloudConnections,
    store,
    definitions,
    storage,
    inventory,
    sync,
    search: new SearchService(config.registry),
    scheduler: new RefreshScheduler({
      inventory,
      sync,
      clock: time,
      timers: time,
      connections: [],
    }),
    hallData: new HallDataService({ source: sync, registry: config.registry }),
    audit: sessions.audit,
    secrets,
    credentialKey: KEY_REFERENCE,
    settings: {
      registry: config.registry,
      layoutOptions: resolveLayoutOptions({
        registry: config.registry,
        config: config.parsed,
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: config.parsed.healthRules,
    },
    refreshInterval: config.refreshInterval,
    runtime,
  });

  const app = Fastify({ logger: false });
  cleanups.push(() => app.close());
  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
  });
  await registerAdminRoutes(app, { administration: service });
  await app.ready();
  cleanups.push(() => service.idle());
  return { app, sessions, service, sync, responses: [] };
}

interface Send {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly url: string;
  readonly payload?: string | object;
  readonly headers?: Record<string, string>;
}

/** Sends a request of `session`, with the Rackwalk origin, and records the response. */
async function send(
  h: Harness,
  session: TestSession | undefined,
  request: Send,
): Promise<LightMyRequestResponse> {
  const response = await h.app.inject({
    method: request.method,
    url: request.url,
    headers: {
      origin: PUBLIC_URL,
      ...(session === undefined ? {} : { cookie: session.cookie }),
      ...request.headers,
    },
    ...(request.payload === undefined ? {} : { payload: request.payload }),
  });
  h.responses.push(response);
  return response;
}

/** A route path with its parameters filled in. */
function path(pattern: string, params: Record<string, string>): string {
  return pattern.replace(/:([A-Za-z]+)/g, (_match, name: string) =>
    encodeURIComponent(params[name] ?? ""),
  );
}

/** Creates a saved Cloud_Connection through the route and gives its identifier and Regions. */
async function savedConnection(
  h: Harness,
  admin: TestSession,
): Promise<{ id: ConnectionId; region: string }> {
  const created = await send(h, admin, {
    method: "POST",
    url: ADMIN_ROUTES.connections,
    payload: connectionRequest(),
  });
  if (created.statusCode !== 201) throw new Error(`the create failed: ${created.body}`);
  const id = (created.json() as { connection: { id: ConnectionId } }).connection.id;
  await h.service.idle();
  const region = h.sync.state(id)?.layout.dataHalls[0]?.regionName;
  if (region === undefined) throw new Error("the saved Cloud_Connection has no Data_Hall");
  return { id, region };
}

/** Exports a definition file of a Data_Hall and uploads it again; gives the token. */
async function uploadedToken(
  h: Harness,
  admin: TestSession,
  kind: "layout" | "topology",
  id: ConnectionId,
  region: string,
): Promise<string> {
  const exported = await send(h, admin, {
    method: "GET",
    url: path(kind === "layout" ? ADMIN_ROUTES.layoutExport : ADMIN_ROUTES.topologyExport, {
      connectionId: id,
      regionName: region,
    }),
  });
  const uploaded = await send(h, admin, {
    method: "POST",
    url: kind === "layout" ? ADMIN_ROUTES.layoutUpload : ADMIN_ROUTES.topologyUpload,
    payload: exported.body,
    headers: { "content-type": "application/json" },
  });
  const result = uploaded.json() as { valid: boolean; token?: string };
  if (!result.valid || result.token === undefined) {
    throw new Error(`the upload failed: ${uploaded.body}`);
  }
  return result.token;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("admin routes access", () => {
  it("answers an Administrator on every route, each response with no-store", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const expectOk = (response: LightMyRequestResponse, statusCode: number) => {
      expect(response.statusCode, response.body).toBe(statusCode);
    };

    expectOk(await send(h, admin, { method: "GET", url: ADMIN_ROUTES.connections }), 200);
    const { id, region } = await savedConnection(h, admin);
    expect(h.responses.at(-1)?.statusCode).toBe(201);
    expectOk(
      await send(h, admin, {
        method: "PUT",
        url: path(ADMIN_ROUTES.connection, { connectionId: id }),
        payload: { adapterType: "simulated", name: "Renamed" },
      }),
      200,
    );
    await h.service.idle();
    expectOk(
      await send(h, admin, {
        method: "POST",
        url: ADMIN_ROUTES.testNew,
        payload: connectionRequest(),
      }),
      200,
    );
    expectOk(
      await send(h, admin, {
        method: "POST",
        url: path(ADMIN_ROUTES.testExisting, { connectionId: id }),
        payload: { adapterType: "simulated" },
      }),
      200,
    );
    const layoutToken = await uploadedToken(h, admin, "layout", id, region);
    expectOk(
      await send(h, admin, {
        method: "POST",
        url: path(ADMIN_ROUTES.layoutApply, { token: layoutToken }),
      }),
      204,
    );
    const topologyToken = await uploadedToken(h, admin, "topology", id, region);
    expectOk(
      await send(h, admin, {
        method: "POST",
        url: path(ADMIN_ROUTES.topologyApply, { token: topologyToken }),
      }),
      204,
    );
    await h.service.idle();
    expectOk(await send(h, admin, { method: "GET", url: ADMIN_ROUTES.records }), 200);
    expectOk(
      await send(h, admin, {
        method: "DELETE",
        url: path(ADMIN_ROUTES.connection, { connectionId: id }),
      }),
      204,
    );

    expect(h.responses.map((response) => response.statusCode)).toEqual([
      200, 201, 200, 200, 200, 200, 200, 204, 200, 200, 204, 200, 204,
    ]);
    for (const response of h.responses) {
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    // Only the changes are audited; no authorization error.
    expect(
      (h.sessions.output.entries as { eventType: string }[]).map((entry) => entry.eventType),
    ).toEqual([
      "cloud-connection-created",
      "cloud-connection-changed",
      "layout-definition-applied",
      "topology-definition-applied",
      "cloud-connection-deleted",
    ]);
  });

  const ROUTE_CASES: readonly {
    readonly method: Send["method"];
    readonly pattern: string;
    readonly action: RackwalkAction;
    readonly params: Record<string, string>;
  }[] = [
    {
      method: "GET",
      pattern: ADMIN_ROUTES.connections,
      action: "manage-cloud-connections",
      params: {},
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.connections,
      action: "manage-cloud-connections",
      params: {},
    },
    {
      method: "PUT",
      pattern: ADMIN_ROUTES.connection,
      action: "manage-cloud-connections",
      params: { connectionId: "conn-1" },
    },
    {
      method: "DELETE",
      pattern: ADMIN_ROUTES.connection,
      action: "manage-cloud-connections",
      params: { connectionId: "conn-1" },
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.testNew,
      action: "manage-cloud-connections",
      params: {},
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.testExisting,
      action: "manage-cloud-connections",
      params: { connectionId: "conn-1" },
    },
    {
      method: "GET",
      pattern: ADMIN_ROUTES.connectionSetup,
      action: "manage-cloud-connections",
      params: {},
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.connectionDrafts,
      action: "manage-cloud-connections",
      params: {},
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.layoutUpload,
      action: "manage-layout-definitions",
      params: {},
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.layoutApply,
      action: "manage-layout-definitions",
      params: { token: "token-1" },
    },
    {
      method: "GET",
      pattern: ADMIN_ROUTES.layoutExport,
      action: "manage-layout-definitions",
      params: { connectionId: "conn-1", regionName: "region-1" },
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.topologyUpload,
      action: "manage-topology-definitions",
      params: {},
    },
    {
      method: "POST",
      pattern: ADMIN_ROUTES.topologyApply,
      action: "manage-topology-definitions",
      params: { token: "token-1" },
    },
    {
      method: "GET",
      pattern: ADMIN_ROUTES.topologyExport,
      action: "manage-topology-definitions",
      params: { connectionId: "conn-1", regionName: "region-1" },
    },
    {
      method: "GET",
      pattern: ADMIN_ROUTES.records,
      action: "view-administrator-records",
      params: {},
    },
  ];

  it("denies a Member on every route with a 403 and one authorization-error Audit_Entry", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    for (const route of ROUTE_CASES) {
      const before = h.sessions.output.entries.length;
      const response = await send(h, member, {
        method: route.method,
        url: path(route.pattern, route.params),
        ...(route.method === "POST" || route.method === "PUT"
          ? { payload: connectionRequest() }
          : {}),
      });
      const context = `${route.method} ${route.pattern}`;
      expect(response.statusCode, context).toBe(403);
      expect(response.headers["cache-control"], context).toBe("no-store");
      const added = h.sessions.output.entries.slice(before);
      expect(added, context).toEqual([
        expect.objectContaining({
          eventType: "authorization-error",
          role: "Member",
          action: route.action,
          target: { type: "route", path: route.pattern, params: route.params },
          outcome: "Rejected",
          reason: authorizationReason("Member", route.action),
        }),
      ]);
    }
    expect(h.service.connections().map((view) => view.id)).toEqual([CONFIGURED]);
  });

  it("answers a request without a Session with a 401 and no Audit_Entry", async () => {
    const h = await harness();
    const response = await send(h, undefined, { method: "GET", url: ADMIN_ROUTES.connections });
    expect(response.statusCode).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(h.sessions.output.entries).toEqual([]);
  });
});

describe("admin routes status codes", () => {
  it("answers an out-of-range setting with a 400 naming the setting and a body that is no JSON with a fixed 400", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const outOfRange = await send(h, admin, {
      method: "POST",
      url: ADMIN_ROUTES.connections,
      payload: connectionRequest({ simulated: { ...SIMULATED, faultRate: 1_001 } }),
    });
    expect(outOfRange.statusCode).toBe(400);
    const body = outOfRange.json() as {
      kind: string;
      issues: { path?: string[]; message: string }[];
    };
    expect(body.kind).toBe("invalid-request");
    expect(body.issues[0]?.path).toEqual(["simulated", "faultRate"]);
    expect(body.issues[0]?.message).toMatch(/1,?000/);

    const notJson = await send(h, admin, {
      method: "POST",
      url: ADMIN_ROUTES.connections,
      payload: `{"credentials":{"token":"${SECRET}"`,
      headers: { "content-type": "application/json" },
    });
    expect(notJson.statusCode).toBe(400);
    expect(notJson.json()).toMatchObject({ message: ADMIN_INVALID_BODY_MESSAGE });

    const tooLarge = await send(h, admin, {
      method: "POST",
      url: ADMIN_ROUTES.connections,
      payload: { name: "x".repeat(CONNECTION_BODY_LIMIT_BYTES) },
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json()).toMatchObject({ message: ADMIN_BODY_TOO_LARGE_MESSAGE });
    expect(h.service.connections().map((view) => view.id)).toEqual([CONFIGURED]);
  });

  it("answers a change or delete of a configured Cloud_Connection with a 409 (Req 1.8)", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const changed = await send(h, admin, {
      method: "PUT",
      url: path(ADMIN_ROUTES.connection, { connectionId: CONFIGURED }),
      payload: { adapterType: "simulated", name: "Renamed" },
    });
    const deleted = await send(h, admin, {
      method: "DELETE",
      url: path(ADMIN_ROUTES.connection, { connectionId: CONFIGURED }),
    });
    for (const response of [changed, deleted]) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ kind: "defined-in-configuration" });
    }
    expect(h.sessions.output.entries).toEqual([]);
  });

  it("answers an apply or an export naming no Data_Hall with a 404 holding the identifier and Region (Req 3.19, 5.10)", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const { id } = await savedConnection(h, admin);
    // The upload names the last Region, whose Data_Hall a change to one Region takes away.
    const region = h.sync.state(id)?.layout.dataHalls.at(-1)?.regionName as string;
    const layoutToken = await uploadedToken(h, admin, "layout", id, region);
    const topologyToken = await uploadedToken(h, admin, "topology", id, region);
    const changed = await send(h, admin, {
      method: "PUT",
      url: path(ADMIN_ROUTES.connection, { connectionId: id }),
      payload: { adapterType: "simulated", simulated: { ...SIMULATED, regionCount: 1 } },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    await h.service.idle();
    expect(h.sync.state(id)?.layout.dataHalls.map((hall) => hall.regionName)).not.toContain(region);

    for (const pattern of [ADMIN_ROUTES.layoutApply, ADMIN_ROUTES.topologyApply]) {
      const token = pattern === ADMIN_ROUTES.layoutApply ? layoutToken : topologyToken;
      const applied = await send(h, admin, { method: "POST", url: path(pattern, { token }) });
      expect(applied.statusCode, pattern).toBe(404);
      expect(applied.json()).toMatchObject({
        kind: "data-hall-not-found",
        connectionId: id,
        regionName: region,
      });
    }
    for (const pattern of [ADMIN_ROUTES.layoutExport, ADMIN_ROUTES.topologyExport]) {
      const exported = await send(h, admin, {
        method: "GET",
        url: path(pattern, { connectionId: CONFIGURED, regionName: "nowhere-1" }),
      });
      expect(exported.statusCode, pattern).toBe(404);
      expect(exported.json()).toMatchObject({
        kind: "data-hall-not-found",
        connectionId: CONFIGURED,
        regionName: "nowhere-1",
      });
    }
  });

  it("answers an unknown token and another Session's token with a 409 asking for a new upload", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const other = h.sessions.start("Administrator");
    const { id, region } = await savedConnection(h, admin);
    const token = await uploadedToken(h, admin, "layout", id, region);

    const unknown = await send(h, admin, {
      method: "POST",
      url: path(ADMIN_ROUTES.layoutApply, { token: "no-such-token" }),
    });
    const otherSession = await send(h, other, {
      method: "POST",
      url: path(ADMIN_ROUTES.layoutApply, { token }),
    });
    const otherKind = await send(h, admin, {
      method: "POST",
      url: path(ADMIN_ROUTES.topologyApply, { token }),
    });
    for (const response of [unknown, otherSession, otherKind]) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ kind: "upload-not-found" });
    }
  });

  it("answers a change whose Audit_Log write fails with a 503 (Req 4.2)", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    h.sessions.output.rejectNextWrites(1);
    const response = await send(h, admin, {
      method: "POST",
      url: ADMIN_ROUTES.connections,
      payload: connectionRequest(),
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({ kind: "audit-unavailable" });
    expect(h.service.connections().map((view) => view.id)).toEqual([CONFIGURED]);
  });
});

describe("admin routes exports and credentials", () => {
  it("sends an export as application/json with a Content-Disposition download name", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const { id, region } = await savedConnection(h, admin);
    for (const kind of ["layout", "topology"] as const) {
      const response = await send(h, admin, {
        method: "GET",
        url: path(kind === "layout" ? ADMIN_ROUTES.layoutExport : ADMIN_ROUTES.topologyExport, {
          connectionId: id,
          regionName: region,
        }),
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe(ADMIN_EXPORT_CONTENT_TYPE);
      expect(response.headers["content-disposition"]).toBe(
        `attachment; filename="rackwalk-${kind}-${id}-${region}.json"`,
      );
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(JSON.parse(response.body)).toMatchObject({ connectionId: id, regionName: region });
    }
  });

  it("replaces every character of a download name outside [A-Za-z0-9._-]", () => {
    expect(exportContentDisposition("layout", 'lab "1"', "eu/west\r\n2")).toBe(
      'attachment; filename="rackwalk-layout-lab__1_-eu_west__2.json"',
    );
  });

  it("sends no credential value in any response body", async () => {
    const h = await harness();
    const admin = h.sessions.start("Administrator");
    const { id } = await savedConnection(h, admin);
    await send(h, admin, { method: "GET", url: ADMIN_ROUTES.connections });
    await send(h, admin, {
      method: "PUT",
      url: path(ADMIN_ROUTES.connection, { connectionId: id }),
      payload: { adapterType: "simulated", credentials: { token: CHANGED_SECRET } },
    });
    await h.service.idle();
    await send(h, admin, {
      method: "POST",
      url: ADMIN_ROUTES.testNew,
      payload: connectionRequest({ credentials: { token: TEST_SECRET } }),
    });
    await send(h, admin, {
      method: "POST",
      url: path(ADMIN_ROUTES.testExisting, { connectionId: id }),
      payload: { adapterType: "simulated", credentials: { token: TEST_SECRET } },
    });
    await send(h, admin, {
      method: "POST",
      url: ADMIN_ROUTES.connections,
      payload: connectionRequest({ simulated: { ...SIMULATED, seed: -1 } }),
    });
    await send(h, admin, { method: "GET", url: ADMIN_ROUTES.records });

    expect(h.responses.length).toBeGreaterThanOrEqual(7);
    for (const response of h.responses) {
      for (const secret of [SECRET, CHANGED_SECRET, TEST_SECRET]) {
        expect(response.body).not.toContain(secret);
      }
    }
    const listed = h.responses[1]?.json() as { id: string; credentialNames: string[] }[];
    expect(listed.find((view) => view.id === id)?.credentialNames).toEqual(["token"]);
  });
});
