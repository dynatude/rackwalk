// Route tests of the Operation routes with the real OperationService (vm-operations tasks.md,
// task 7.3; design choice 11; Req 3.6, 5.23, 6.2). routes.test.ts checks the HTTP mapping with a
// stand-in service; here the routes call the real OperationService, built as in
// operation-service.test.ts, so the tests show that the backend decides every request whatever
// the client checked.
import {
  type AdapterOperationRequest,
  type AdapterOperations,
  type AdapterResult,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  OPERATION_ROUTES,
  type OperationId,
  type OperationName,
  type OperationRejection,
  type ReadResult,
  type SessionOperation,
  STATUS_SIGNAL,
  type SubmitResult,
} from "@rackwalk/contract";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { createTestSessions, type TestSessions } from "../../test/support/test-session.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import { registerAccessGate } from "../auth/gate.js";
import type { SessionKey } from "../auth/session-store.js";
import { entityKey } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import type { OperationRecord } from "../storage/storage.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { OperationService, UNKNOWN_TARGET_MESSAGE } from "./operation-service.js";
import { INVALID_OPERATION_REQUEST_MESSAGE, registerOperationRoutes } from "./routes.js";

const PUBLIC_URL = "https://rackwalk.test";
const C = "conn-ops" as ConnectionId;
const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);
const POWER_OFF = COMPUTE_FEATURES.powerOff as string as OperationName;
const POWER_ON = "Power_On" as OperationName;
const V1 = entityKey(C, "v1");

function entity(id: string, kind: typeof COMPUTE_KINDS.vm | typeof COMPUTE_KINDS.host): Entity {
  const vm = kind === COMPUTE_KINDS.vm;
  return {
    key: entityKey(C, id),
    providerId: id,
    kind,
    name: id,
    region: "region-1",
    availabilityZone: "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
    fields: vm
      ? {
          vcpuCount: 2,
          memoryBytes: 1024,
          ipAddresses: [],
          lastPowerChange: 0,
          powerState: "Running",
        }
      : { maintenanceMode: false },
    ...(vm
      ? { pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [entityKey(C, "h1")] } }
      : {}),
  };
}

function refreshed(): WorldState {
  const initial = createWorldState({
    connectionId: C,
    settings: {
      registry: FIXTURE_REGISTRY,
      layoutOptions: resolveLayoutOptions({
        registry: FIXTURE_REGISTRY,
        config: {},
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: [],
    },
    capabilitySet: FIXTURE_REGISTRY.features.map(({ id }) => id),
    refreshInterval: 30_000,
  });
  return applyRefresh(
    initial,
    {
      inventory: {
        connectionId: C,
        regions: [{ name: "region-1" }],
        availabilityZones: [{ name: "zone-a", region: "region-1" }],
        entities: [entity("h1", COMPUTE_KINDS.host), entity("v1", COMPUTE_KINDS.vm)],
        components: [],
        links: [],
      },
      order: { basis: "sequence", value: 1 },
    },
    T0,
  );
}

class FakeOperations implements AdapterOperations {
  readonly submits: AdapterOperationRequest[] = [];
  permissionChecks = 0;

  submit(request: AdapterOperationRequest): Promise<SubmitResult> {
    this.submits.push(request);
    // The provider accepts and never completes, so the Operation stays In_Progress.
    return Promise.resolve({
      outcome: "accepted",
      requestId: "req-1",
      completion: new Promise(() => {}),
    });
  }

  checkPermissions(
    _target: unknown,
    operations: readonly OperationName[],
  ): Promise<ReadonlyMap<OperationName, "Permitted">> {
    this.permissionChecks += 1;
    return Promise.resolve(new Map(operations.map((operation) => [operation, "Permitted"])));
  }
}

interface Harness {
  readonly app: FastifyInstance;
  readonly sessions: TestSessions;
  readonly operations: FakeOperations;
  readonly service: OperationService;
  /** The Session keys that hold a Cloud_Identity for the Cloud_Connection. */
  readonly connected: Set<SessionKey>;
}

const opened: Harness[] = [];

afterEach(async () => {
  for (const h of opened.splice(0)) {
    await h.app.close();
    h.service.close();
  }
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function harness(): Promise<Harness> {
  const time = new FakeTime(T0);
  const sessions = await createTestSessions({ clock: time, timers: time });
  const holder: { service?: OperationService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
    onStep: (connectionId, state) => holder.service?.onStep(connectionId, state),
  });
  sync.addConnection(refreshed(), {
    readOne: (): Promise<AdapterResult<ReadResult>> =>
      Promise.resolve({ outcome: "provider-error", problem: "no read configured" }),
  });
  const rows = new Map<OperationId, OperationRecord>();
  const connected = new Set<SessionKey>();
  const credentials = new CloudCredentials({ token: "ada-token" });
  const operations = new FakeOperations();
  let nextId = 0;
  const service = new OperationService({
    clock: time,
    timers: time,
    registry: FIXTURE_REGISTRY,
    stateSync: sync,
    storage: {
      saveActiveOperation: (record) => void rows.set(record.id, record),
      deleteActiveOperation: (id) => void rows.delete(id),
      loadActiveOperations: () => [...rows.values()],
    },
    vault: { credentialsFor: (key) => (connected.has(key) ? credentials : undefined) },
    adapterOf: () => ({ operations }),
    sessionClients: { send: () => {} },
    operationTimeoutMs: 60_000,
    newId: () => `op-${++nextId}` as OperationId,
  });
  holder.service = service;
  const app = Fastify({ logger: false });
  const h: Harness = { app, sessions, operations, service, connected };
  opened.push(h);
  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
    clock: time,
  });
  registerOperationRoutes(app, { operations: service });
  await app.ready();
  return h;
}

function post(h: Harness, url: string, cookie: string, payload: unknown) {
  return h.app.inject({
    method: "POST",
    url,
    headers: { cookie, origin: PUBLIC_URL, "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
}

function list(h: Harness, cookie: string) {
  return h.app.inject({ method: "GET", url: OPERATION_ROUTES.operations, headers: { cookie } });
}

describe("POST /api/operations with the real OperationService", () => {
  it("rejects a request that skips the client checks with 409 and its failures (Req 3.6)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    h.connected.add(member.session.key);

    // A Disruptive_Operation without the confirmation that the Confirmation_Dialog adds.
    const unconfirmed = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_OFF,
      target: V1,
    });
    expect(unconfirmed.statusCode).toBe(409);
    const unconfirmedBody = unconfirmed.json() as OperationRejection;
    expect(unconfirmedBody.failures).toEqual([{ check: "unconfirmed" }]);
    expect(unconfirmedBody.message.length).toBeGreaterThan(0);

    // Power_On of a Running VM, which the Front_Panel would not offer.
    const invalid = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_ON,
      target: V1,
    });
    expect(invalid.statusCode).toBe(409);
    expect((invalid.json() as OperationRejection).failures).toEqual([
      expect.objectContaining({ check: "invalid-state", currentState: "Running" }),
    ]);

    expect(h.operations.submits).toEqual([]);
    expect((await list(h, member.cookie)).json()).toEqual({ operations: [] });
  });

  it("answers 400 and 404 bodies without submitting anything", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    h.connected.add(member.session.key);

    const malformed = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_OFF,
      target: V1,
      confirmed: false,
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().message).toBe(INVALID_OPERATION_REQUEST_MESSAGE);

    const missing = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_OFF,
      target: entityKey(C, "gone"),
      confirmed: true,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe(UNKNOWN_TARGET_MESSAGE);

    expect(h.operations.submits).toEqual([]);
  });
});

describe("GET /api/operations with the real OperationService", () => {
  it("returns the Session's Operations again after a reconnect (Req 5.23)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const other = h.sessions.start("Member");
    h.connected.add(member.session.key);
    h.connected.add(other.session.key);

    const accepted = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_OFF,
      target: V1,
      confirmed: true,
    });
    expect(accepted.statusCode).toBe(202);
    const operation = accepted.json() as SessionOperation;
    expect(operation.status).toBe("Submitted");
    await flush();

    // The client reconnects and loads its list again with the same Session cookie.
    const reloaded = await list(h, member.cookie);
    expect(reloaded.statusCode).toBe(200);
    const operations = (reloaded.json() as { operations: SessionOperation[] }).operations;
    expect(operations.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: operation.id, status: "In_Progress" },
    ]);

    expect((await list(h, other.cookie)).json()).toEqual({ operations: [] });
  });
});

describe("POST /api/operations/permissions with the real OperationService", () => {
  it("answers no entries without a Cloud_Identity and contacts no Cloud_Adapter (Req 6.2)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");

    const permissions = await post(h, OPERATION_ROUTES.permissions, member.cookie, {
      targets: [V1],
    });
    expect(permissions.statusCode).toBe(200);
    expect(permissions.json()).toEqual({ permissions: [] });
    expect(h.operations.permissionChecks).toBe(0);

    const request = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_OFF,
      target: V1,
      confirmed: true,
    });
    expect(request.statusCode).toBe(409);
    expect((request.json() as OperationRejection).failures).toEqual([
      { check: "no-cloud-identity" },
    ]);
    expect(h.operations.submits).toEqual([]);
  });
});
