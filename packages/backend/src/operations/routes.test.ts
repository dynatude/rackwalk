// Unit tests of the Operation routes (vm-operations tasks.md, task 7.1; design choice 11; Req 3.6,
// 5.12, 5.23, 6.2, 6.4). Each test builds a Fastify instance with the real access gate and a real
// SessionStore (test/support/test-session.ts). The OperationService's decisions have their own
// tests; here a recording stand-in returns each outcome, so the tests check the HTTP mapping.
import {
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type KindName,
  OPERATION_ROUTES,
  type OperationId,
  type OperationName,
  type OperationRejection,
  type OperationRequestBody,
  type PermissionsResponse,
  type SessionOperation,
} from "@rackwalk/contract";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { createTestSessions, type TestSessions } from "../../test/support/test-session.js";
import { registerAccessGate } from "../auth/gate.js";
import type { SessionKey } from "../auth/session-store.js";
import type {
  OperationRequestOutcome,
  OperationService,
  OperationSession,
} from "./operation-service.js";
import {
  INVALID_OPERATION_REQUEST_MESSAGE,
  INVALID_PERMISSIONS_REQUEST_MESSAGE,
  MAX_PERMISSION_TARGETS,
  registerOperationRoutes,
} from "./routes.js";

const PUBLIC_URL = "https://rackwalk.test";
const T0 = Date.UTC(2026, 10, 28, 9, 0, 0);
const VM = "conn/vm/v1" as EntityKey;
const POWER_OFF = "Power_Off" as OperationName;

const OPERATION: SessionOperation = {
  id: "op-1" as OperationId,
  operation: POWER_OFF,
  target: {
    key: VM,
    kind: "VM" as KindName,
    name: "v1",
    connectionId: "conn" as ConnectionId,
    dataHall: "conn/region-1" as DataHallId,
  },
  status: "Submitted",
  submittedAt: T0,
};

class RecordingOperations
  implements Pick<OperationService, "request" | "sessionOperations" | "permissions">
{
  readonly requests: { session: OperationSession; body: OperationRequestBody }[] = [];
  readonly permissionRequests: { session: OperationSession; targets: readonly string[] }[] = [];
  outcome: OperationRequestOutcome = { outcome: "accepted", operation: OPERATION };
  readonly lists = new Map<SessionKey, SessionOperation[]>();

  request(session: OperationSession, body: OperationRequestBody): OperationRequestOutcome {
    this.requests.push({ session, body });
    return this.outcome;
  }

  sessionOperations(sessionKey: SessionKey): SessionOperation[] {
    return this.lists.get(sessionKey) ?? [];
  }

  permissions(
    session: OperationSession,
    targets: readonly (EntityKey | ComponentKey)[],
  ): Promise<PermissionsResponse> {
    this.permissionRequests.push({ session, targets });
    return Promise.resolve({
      permissions: targets.map((target) => ({
        target,
        operation: POWER_OFF,
        permission: "Permitted" as const,
      })),
    });
  }
}

interface Harness {
  readonly app: FastifyInstance;
  readonly sessions: TestSessions;
  readonly operations: RecordingOperations;
}

const opened: Harness[] = [];

afterEach(async () => {
  for (const h of opened.splice(0)) await h.app.close();
});

async function harness(): Promise<Harness> {
  const time = new FakeTime(T0);
  const sessions = await createTestSessions({ clock: time, timers: time });
  const operations = new RecordingOperations();
  const app = Fastify({ logger: false });
  const h: Harness = { app, sessions, operations };
  opened.push(h);
  await registerAccessGate(app, {
    sessions: sessions.store,
    audit: sessions.audit,
    publicUrl: PUBLIC_URL,
    clock: time,
  });
  registerOperationRoutes(app, { operations });
  await app.ready();
  return h;
}

function post(h: Harness, url: string, cookie: string | undefined, payload: unknown) {
  return h.app.inject({
    method: "POST",
    url,
    headers: {
      ...(cookie === undefined ? {} : { cookie }),
      origin: PUBLIC_URL,
      "content-type": "application/json",
    },
    payload: JSON.stringify(payload),
  });
}

describe("POST /api/operations", () => {
  it("answers 401 without a Session and never asks the OperationService", async () => {
    const h = await harness();
    const response = await post(h, OPERATION_ROUTES.operations, undefined, {
      operation: POWER_OFF,
      target: VM,
    });
    expect(response.statusCode).toBe(401);
    expect(h.operations.requests).toEqual([]);
  });

  it("answers 400 for a body that fails the strict schema (Req 3.6)", async () => {
    const h = await harness();
    const { cookie } = h.sessions.start("Member");
    for (const payload of [
      { operation: POWER_OFF },
      { operation: POWER_OFF, target: VM, confirmed: false },
      { operation: POWER_OFF, target: VM, extra: 1 },
    ]) {
      const response = await post(h, OPERATION_ROUTES.operations, cookie, payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toBe(INVALID_OPERATION_REQUEST_MESSAGE);
    }
    expect(h.operations.requests).toEqual([]);
  });

  it("passes the Session and the body to the OperationService and answers 202", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const response = await post(h, OPERATION_ROUTES.operations, member.cookie, {
      operation: POWER_OFF,
      target: VM,
      confirmed: true,
    });
    expect(response.statusCode).toBe(202);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual(OPERATION);
    expect(h.operations.requests).toHaveLength(1);
    expect(h.operations.requests[0]?.session.key).toBe(member.session.key);
    expect(h.operations.requests[0]?.body).toEqual({
      operation: POWER_OFF,
      target: VM,
      confirmed: true,
    });
  });

  it("maps rejected to 409, not-found to 404, and error to 500 (design choice 11)", async () => {
    const h = await harness();
    const { cookie } = h.sessions.start("Member");
    const rejection: OperationRejection = {
      failures: [{ check: "no-cloud-identity" }, { check: "unconfirmed" }],
      message: "Connect a Cloud_Identity. Confirm the Operation.",
    };
    const body = { operation: POWER_OFF, target: VM };

    h.operations.outcome = { outcome: "rejected", rejection };
    const rejected = await post(h, OPERATION_ROUTES.operations, cookie, body);
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toEqual(rejection);

    h.operations.outcome = { outcome: "not-found", message: "The target is no longer reported." };
    const missing = await post(h, OPERATION_ROUTES.operations, cookie, body);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe("The target is no longer reported.");

    h.operations.outcome = { outcome: "error", message: "Not stored." };
    const failed = await post(h, OPERATION_ROUTES.operations, cookie, body);
    expect(failed.statusCode).toBe(500);
  });
});

describe("GET /api/operations", () => {
  it("returns the requesting Session's Operations only (Req 5.23)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const other = h.sessions.start("Administrator");
    h.operations.lists.set(member.session.key, [OPERATION]);

    const own = await h.app.inject({
      method: "GET",
      url: OPERATION_ROUTES.operations,
      headers: { cookie: member.cookie },
    });
    expect(own.statusCode).toBe(200);
    expect(own.json()).toEqual({ operations: [OPERATION] });

    const theirs = await h.app.inject({
      method: "GET",
      url: OPERATION_ROUTES.operations,
      headers: { cookie: other.cookie },
    });
    expect(theirs.json()).toEqual({ operations: [] });
  });
});

describe("POST /api/operations/permissions", () => {
  it("answers the Operation_Permissions of the targets for the Session (Req 6.4)", async () => {
    const h = await harness();
    const member = h.sessions.start("Member");
    const response = await post(h, OPERATION_ROUTES.permissions, member.cookie, {
      targets: [VM],
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      permissions: [{ target: VM, operation: POWER_OFF, permission: "Permitted" }],
    });
    expect(h.operations.permissionRequests[0]?.session.key).toBe(member.session.key);
  });

  it("answers 400 for no targets or more than 200", async () => {
    const h = await harness();
    const { cookie } = h.sessions.start("Member");
    const tooMany = Array.from({ length: MAX_PERMISSION_TARGETS + 1 }, (_, i) => `conn/vm/v${i}`);
    for (const targets of [[], tooMany]) {
      const response = await post(h, OPERATION_ROUTES.permissions, cookie, { targets });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toBe(INVALID_PERMISSIONS_REQUEST_MESSAGE);
    }
    expect(h.operations.permissionRequests).toEqual([]);
  });
});
