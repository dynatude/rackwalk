// Unit tests of the main paths of the OperationService (vm-operations tasks.md, task 6.8; design,
// "operations/"). The fake-timer cases of the Testing Strategy are task 6.13.
import {
  type AdapterOperationRequest,
  type AdapterOperations,
  type AdapterResult,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type EntityKey,
  FORCE_POWER_OFF,
  type ItemKey,
  type OperationId,
  type OperationName,
  type OperationUpdateMessage,
  type RawItem,
  type ReadResult,
  STATUS_SIGNAL,
  type SubmitResult,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { entityKey } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import type { OperationRecord } from "../storage/storage.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { NO_RESPONSE_MS, OperationService, POLL_INTERVAL_MS } from "./operation-service.js";

const C = "conn-ops" as ConnectionId;
const T0 = 1_000_000;
const TIMEOUT_MS = 60_000;
const POWER_OFF = COMPUTE_FEATURES.powerOff as string as OperationName;
const V1 = entityKey(C, "v1");

const VM_FIELDS = {
  vcpuCount: 2,
  memoryBytes: 1024,
  ipAddresses: [],
  lastPowerChange: 0,
};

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
    fields: vm ? { ...VM_FIELDS, powerState: "Running" } : { maintenanceMode: false },
    ...(vm
      ? { pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [entityKey(C, "h1")] } }
      : {}),
  };
}

function rawVm(powerState: string): RawItem {
  return {
    category: "entity",
    providerId: "v1",
    kind: COMPUTE_KINDS.vm,
    name: "v1",
    region: "region-1",
    availabilityZone: "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok" }],
    fields: { ...VM_FIELDS, powerState },
    pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: ["h1"] },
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
    // No Change_Events, so In_Progress Operations are polled (Req 5.20).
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
  answer: () => Promise<SubmitResult> = () =>
    Promise.resolve({
      outcome: "accepted",
      requestId: "req-1",
      completion: Promise.resolve({ outcome: "accepted" }),
    });

  submit(request: AdapterOperationRequest): Promise<SubmitResult> {
    this.submits.push(request);
    return this.answer();
  }

  checkPermissions(
    _target: unknown,
    operations: readonly OperationName[],
  ): Promise<ReadonlyMap<OperationName, "Permitted">> {
    this.permissionChecks += 1;
    return Promise.resolve(new Map(operations.map((operation) => [operation, "Permitted"])));
  }
}

const SESSION = {
  key: "session-1" as SessionKey,
  userId: "user-1" as UserId,
  identity: { issuer: "https://idp", subject: "ada", displayName: "Ada" },
};
const OTHER = {
  key: "session-2" as SessionKey,
  userId: "user-2" as UserId,
  identity: { issuer: "https://idp", subject: "bob", displayName: "Bob" },
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(options: { stored?: OperationRecord[]; withCredentials?: boolean } = {}) {
  const time = new FakeTime(T0);
  const reads = new Map<ItemKey, AdapterResult<ReadResult>>();
  const readKeys: ItemKey[] = [];
  const holder: { service?: OperationService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
    onStep: (connectionId, state) => holder.service?.onStep(connectionId, state),
  });
  sync.addConnection(refreshed(), {
    readOne: (key) => {
      readKeys.push(key);
      return Promise.resolve(
        reads.get(key) ?? { outcome: "provider-error", problem: "no read configured" },
      );
    },
  });
  const rows = new Map<OperationId, OperationRecord>(
    (options.stored ?? []).map((record) => [record.id, record]),
  );
  const storage = {
    failSaves: false,
    saveActiveOperation(record: OperationRecord) {
      if (this.failSaves) throw new Error("disk full");
      rows.set(record.id, record);
    },
    deleteActiveOperation: (id: OperationId) => void rows.delete(id),
    loadActiveOperations: () => [...rows.values()],
  };
  const credentials = new CloudCredentials({ token: "ada-token" });
  const operations = new FakeOperations();
  const messages: { key: SessionKey; message: OperationUpdateMessage }[] = [];
  let nextId = 0;
  const service = new OperationService({
    clock: time,
    timers: time,
    registry: FIXTURE_REGISTRY,
    stateSync: sync,
    storage,
    vault: {
      credentialsFor: (key) =>
        options.withCredentials !== false && key !== OTHER.key ? credentials : undefined,
    },
    adapterOf: () => ({ operations }),
    sessionClients: { send: (key, message) => messages.push({ key, message }) },
    operationTimeoutMs: TIMEOUT_MS,
    newId: () => `op-${++nextId}` as OperationId,
  });
  holder.service = service;
  const found = (powerState: string) =>
    reads.set(V1, {
      outcome: "ok",
      value: {
        result: "found",
        key: V1,
        order: { basis: "sequence", value: 10 + readKeys.length },
        item: rawVm(powerState),
      },
    });
  return { time, sync, rows, storage, credentials, operations, messages, service, found, readKeys };
}

const powerOff = { operation: POWER_OFF, target: V1, confirmed: true as const };

describe("OperationService", () => {
  it("accepts, submits with the vault's credentials, and succeeds on the observed state", async () => {
    const t = setup();
    const outcome = t.service.request(SESSION, powerOff);

    expect(outcome.outcome).toBe("accepted");
    const id = "op-1" as OperationId;
    expect(t.rows.get(id)?.status).toBe("Submitted");
    expect([...(t.sync.state(C)?.operations.keys() ?? [])]).toEqual([id]);
    expect(t.operations.submits).toHaveLength(1);
    expect(t.operations.submits[0]?.credentials).toBe(t.credentials);
    expect(t.operations.submits[0]?.target.fields.powerState).toBe("Running");
    expect(t.service.sessionOperations(SESSION.key).map((op) => op.status)).toEqual(["Submitted"]);

    await flush();
    expect(t.rows.get(id)?.status).toBe("In_Progress");
    expect(t.rows.get(id)?.requestId).toBe("req-1");

    // The 5-second poll reads the provider's Stopped state (Req 5.4, 5.20).
    t.found("Stopped");
    t.time.advance(POLL_INTERVAL_MS);
    await flush();

    expect(t.readKeys).toEqual([V1]);
    expect(t.service.sessionOperations(SESSION.key)[0]?.status).toBe("Succeeded");
    expect(t.rows.has(id)).toBe(false);
    expect(t.sync.state(C)?.operations.size).toBe(0);
    expect(t.messages.map(({ message }) => message.operation.status)).toEqual([
      "Submitted",
      "In_Progress",
      "Succeeded",
    ]);
    expect(t.messages.every(({ key }) => key === SESSION.key)).toBe(true);
    expect(t.time.pendingTimers()).toBe(0);
  });

  it("rejects without a Cloud_Identity and contacts no Cloud_Adapter (Req 6.2)", () => {
    const t = setup();
    const outcome = t.service.request(OTHER, powerOff);

    expect(outcome.outcome).toBe("rejected");
    expect(outcome.outcome === "rejected" && outcome.rejection.failures).toEqual([
      { check: "no-cloud-identity" },
    ]);
    expect(t.operations.submits).toEqual([]);
    expect(t.rows.size).toBe(0);
    expect(t.service.sessionOperations(OTHER.key)).toEqual([]);
  });

  it("answers 404 outcomes for an unknown target or Operation", () => {
    const t = setup();
    expect(
      t.service.request(SESSION, { ...powerOff, target: entityKey(C, "missing") }).outcome,
    ).toBe("not-found");
    expect(
      t.service.request(SESSION, { ...powerOff, operation: "Nope" as OperationName }).outcome,
    ).toBe("not-found");
  });

  it("rejects with an error before submission when the record cannot be stored", () => {
    const t = setup();
    t.storage.failSaves = true;
    const outcome = t.service.request(SESSION, powerOff);

    expect(outcome.outcome).toBe("error");
    expect(t.operations.submits).toEqual([]);
    expect(t.sync.state(C)?.operations.size).toBe(0);
    expect(t.service.sessionOperations(SESSION.key)).toEqual([]);
  });

  it("evaluates a later request against the accepted one, and a Force_Power_Off preempts it", async () => {
    const t = setup();
    t.operations.answer = () => new Promise(() => {});
    t.service.request(SESSION, powerOff);

    const second = t.service.request(SESSION, powerOff);
    expect(second.outcome === "rejected" && second.rejection.failures).toContainEqual({
      check: "blocked",
      by: {
        id: "op-1",
        operation: POWER_OFF,
        target: V1,
        targetName: "v1",
        submittedBy: "Ada",
      },
    });

    const force = t.service.request(SESSION, { ...powerOff, operation: FORCE_POWER_OFF });
    expect(force.outcome).toBe("accepted");
    const [forced, preempted] = t.service.sessionOperations(SESSION.key);
    expect(forced?.status).toBe("Submitted");
    expect(preempted).toMatchObject({
      status: "Failed",
      errorCategory: "Conflict",
      message: "Replaced by Force_Power_Off of Ada.",
    });
    // A rejected request creates no Operation, so the Force_Power_Off is the second one.
    expect([...(t.sync.state(C)?.operations.keys() ?? [])]).toEqual(["op-2"]);
    expect(t.rows.has("op-1" as OperationId)).toBe(false);
  });

  it("moves to In_Progress after 30 s without response, then fails with Authorization and caches Refused", async () => {
    const t = setup();
    let answer: (result: SubmitResult) => void = () => {};
    t.operations.answer = () => new Promise((resolve) => (answer = resolve));
    t.service.request(SESSION, powerOff);

    t.time.advance(NO_RESPONSE_MS);
    const op = () => t.service.sessionOperations(SESSION.key)[0];
    expect(op()?.status).toBe("In_Progress");
    expect(op()?.errorCategory).toBeUndefined();

    answer({ outcome: "failed", category: "Authorization", message: "UnauthorizedOperation" });
    await flush();
    expect(op()).toMatchObject({ status: "Failed", errorCategory: "Authorization" });

    const { permissions } = await t.service.permissions(SESSION, [V1 as EntityKey]);
    expect(permissions.find((p) => p.operation === POWER_OFF)?.permission).toBe("Refused");
    expect(permissions.find((p) => p.operation === FORCE_POWER_OFF)?.permission).toBe("Permitted");
    expect(t.operations.permissionChecks).toBe(1);
  });

  it("times out after the Operation_Timeout with the latest state of the timeout read (Req 5.9)", async () => {
    const t = setup();
    t.service.request(SESSION, powerOff);
    await flush();
    t.found("Running");

    t.time.advance(TIMEOUT_MS);
    await flush();
    await flush();
    expect(t.service.sessionOperations(SESSION.key)[0]).toMatchObject({
      status: "Timed_Out",
      errorCategory: "Timeout",
      latestState: "Running",
    });
    expect(t.sync.state(C)?.operations.size).toBe(0);
  });

  it("continues a stored Operation after a restart as In_Progress without submitting it (Req 5.25)", async () => {
    const stored: OperationRecord = {
      id: "op-stored" as OperationId,
      operation: POWER_OFF,
      target: {
        key: V1,
        kind: COMPUTE_KINDS.vm,
        name: "v1",
        connectionId: C,
        dataHall: "conn-ops:region-1" as OperationRecord["target"]["dataHall"],
      },
      status: "Submitted",
      submittedAt: T0 - 10_000,
      sessionKey: SESSION.key,
      userId: SESSION.userId,
      submittedBy: "Ada",
      expected: "Stopped",
      selfLoop: false,
    };
    const t = setup({ stored: [stored] });
    t.service.start();

    expect(t.rows.get(stored.id)).toMatchObject({ status: "In_Progress", inProgressSince: T0 });
    expect([...(t.sync.state(C)?.operations.keys() ?? [])]).toEqual([stored.id]);
    expect(t.operations.submits).toEqual([]);

    t.found("Stopped");
    t.time.advance(POLL_INTERVAL_MS);
    await flush();
    expect(t.rows.has(stored.id)).toBe(false);
    expect(t.sync.state(C)?.operations.size).toBe(0);
  });
});
