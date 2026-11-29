import {
  type ComponentKey,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type FeatureId,
  type KindName,
  OPERATION_ROUTES,
  type OperationId,
  type OperationName,
  type OperationPublic,
  type SessionOperation,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  addPendingOverlay,
  EMPTY_PENDING_OVERLAY,
  listSessionOperations,
  OPERATIONS_API_TEXTS,
  type OperationsFetch,
  type PendingOverlayEntry,
  pendingFieldsOf,
  reconcilePendingOverlay,
  requestOperation,
  requestPermissions,
} from "./operations-api.js";

const BASE = "https://rackwalk.test";
const VM = "c1/vm/vm-1" as EntityKey;
const PORT = "c1/vm/vm-1/vif/0" as ComponentKey;
const OP1 = "op-1" as OperationId;
const OP2 = "op-2" as OperationId;

const POWER_OFF: OperationPublic = {
  name: "Power_Off" as OperationName,
  targetKind: "VM" as KindName,
  validity: { stateField: "powerState", validFrom: ["Running"], expectedResult: "Stopped" },
  pendingValue: "Pending",
  feature: "vm-power" as FeatureId,
  disruptive: true,
  requiresTypedName: false,
  impactStatement: "The VM stops.",
};

const ENTER_MAINTENANCE: OperationPublic = {
  name: "Enter_Maintenance" as OperationName,
  targetKind: "Host" as KindName,
  validity: { stateField: "maintenanceMode", validFrom: [false], expectedResult: true },
  feature: "host-maintenance" as FeatureId,
  disruptive: true,
  requiresTypedName: true,
  impactStatement: "The provider stops placing new VMs on the Host.",
};

function sessionOperation(over: Partial<SessionOperation> = {}): SessionOperation {
  return {
    id: OP1,
    operation: "Power_Off" as OperationName,
    target: {
      key: VM,
      kind: "VM" as KindName,
      name: "vm-1",
      connectionId: "c1" as ConnectionId,
      dataHall: "c1/region-a" as DataHallId,
    },
    status: "Submitted",
    submittedAt: 1_000,
    ...over,
  };
}

interface Call {
  url: string;
  init: Parameters<OperationsFetch>[1];
}

function fakeFetch(status: number, body: unknown, calls: Call[] = []): OperationsFetch {
  return async (url, init) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (body === undefined) throw new SyntaxError("no body");
        return body;
      },
    };
  };
}

describe("requestOperation", () => {
  it("posts the body and returns the accepted Operation with its Pending overlay on a 202", async () => {
    const calls: Call[] = [];
    const operation = sessionOperation();
    const result = await requestOperation(
      { operation: POWER_OFF.name, target: VM, confirmed: true },
      POWER_OFF,
      { baseUrl: BASE, fetch: fakeFetch(202, operation, calls) },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}${OPERATION_ROUTES.operations}`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.credentials).toBe("same-origin");
    expect(JSON.parse(calls[0]?.init.body ?? "")).toEqual({
      operation: "Power_Off",
      target: VM,
      confirmed: true,
    });
    expect(result).toEqual({
      kind: "accepted",
      operation,
      pending: { operationId: OP1, target: VM, stateField: "powerState", value: "Pending" },
    });
  });

  it("sets no overlay for an Operation whose declaration has no pending value", async () => {
    const operation = sessionOperation({ operation: ENTER_MAINTENANCE.name });
    const result = await requestOperation(
      { operation: ENTER_MAINTENANCE.name, target: VM, confirmed: true },
      ENTER_MAINTENANCE,
      { baseUrl: BASE, fetch: fakeFetch(202, operation) },
    );
    expect(result).toEqual({ kind: "accepted", operation });
  });

  it("returns the rejection on a 409", async () => {
    const rejection = { failures: [{ check: "unconfirmed" }], message: "Confirm the Operation." };
    const result = await requestOperation({ operation: POWER_OFF.name, target: VM }, POWER_OFF, {
      baseUrl: BASE,
      fetch: fakeFetch(409, rejection),
    });
    expect(result).toEqual({ kind: "rejected", rejection });
  });

  it("maps 401, 404, 500, and a network error", async () => {
    const body = { operation: POWER_OFF.name, target: VM };
    const run = (fetch: OperationsFetch) =>
      requestOperation(body, POWER_OFF, { baseUrl: BASE, fetch });
    expect(await run(fakeFetch(401, {}))).toEqual({ kind: "session-ended" });
    expect(await run(fakeFetch(404, { statusCode: 404, message: "No such target." }))).toEqual({
      kind: "failed",
      status: 404,
      reason: "No such target.",
    });
    expect(await run(fakeFetch(500, undefined))).toEqual({
      kind: "failed",
      status: 500,
      reason: OPERATIONS_API_TEXTS.failed,
    });
    expect(
      await run(async () => {
        throw new TypeError("offline");
      }),
    ).toEqual({ kind: "failed", status: null, reason: OPERATIONS_API_TEXTS.unreachable });
  });
});

describe("listSessionOperations and requestPermissions", () => {
  it("reads the Session's Operations with a GET", async () => {
    const calls: Call[] = [];
    const operations = [sessionOperation({ status: "Succeeded", completedAt: 2_000 })];
    const result = await listSessionOperations({
      baseUrl: BASE,
      fetch: fakeFetch(200, { operations }, calls),
    });
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.body).toBeUndefined();
    expect(result).toEqual({ kind: "ok", operations });
  });

  it("posts the targets and returns the permissions", async () => {
    const calls: Call[] = [];
    const permissions = [{ target: VM, operation: POWER_OFF.name, permission: "Permitted" }];
    const result = await requestPermissions(
      { targets: [VM] },
      { baseUrl: BASE, fetch: fakeFetch(200, { permissions }, calls) },
    );
    expect(calls[0]?.url).toBe(`${BASE}${OPERATION_ROUTES.permissions}`);
    expect(JSON.parse(calls[0]?.init.body ?? "")).toEqual({ targets: [VM] });
    expect(result).toEqual({ kind: "ok", permissions });
  });

  it("reports a 400 with the backend's message", async () => {
    const result = await requestPermissions(
      { targets: [] },
      { baseUrl: BASE, fetch: fakeFetch(400, { message: "Name 1 to 200 targets." }) },
    );
    expect(result).toEqual({ kind: "failed", status: 400, reason: "Name 1 to 200 targets." });
  });
});

describe("the Pending overlay", () => {
  const vmEntry: PendingOverlayEntry = {
    operationId: OP1,
    target: VM,
    stateField: "powerState",
    value: "Pending",
  };
  const portEntry: PendingOverlayEntry = {
    operationId: OP2,
    target: PORT,
    stateField: "connectionState",
    value: "Pending",
  };

  it("shows the pending value on the target only", () => {
    const overlay = addPendingOverlay(addPendingOverlay(EMPTY_PENDING_OVERLAY, vmEntry), portEntry);
    expect(pendingFieldsOf(overlay, VM)).toEqual({ powerState: "Pending" });
    expect(pendingFieldsOf(overlay, PORT)).toEqual({ connectionState: "Pending" });
    expect(pendingFieldsOf(overlay, "c1/vm/other" as EntityKey)).toBeUndefined();
  });

  it("clears an entry when the hall data carries its Operation or it ends", () => {
    const overlay = addPendingOverlay(addPendingOverlay(EMPTY_PENDING_OVERLAY, vmEntry), portEntry);
    const carried = reconcilePendingOverlay(overlay, { carried: [OP1], ended: [] });
    expect(pendingFieldsOf(carried, VM)).toBeUndefined();
    expect(pendingFieldsOf(carried, PORT)).toEqual({ connectionState: "Pending" });
    const ended = reconcilePendingOverlay(carried, { carried: [], ended: [OP2] });
    expect(ended.size).toBe(0);
  });

  it("returns the same overlay where nothing changes", () => {
    const overlay = addPendingOverlay(EMPTY_PENDING_OVERLAY, vmEntry);
    expect(addPendingOverlay(overlay, undefined)).toBe(overlay);
    expect(reconcilePendingOverlay(overlay, { carried: [OP2], ended: [] })).toBe(overlay);
  });
});
