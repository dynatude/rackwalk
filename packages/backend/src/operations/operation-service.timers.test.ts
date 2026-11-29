// Unit tests of the OperationService with fake timers (vm-operations tasks.md, task 6.13; design,
// Testing Strategy, "Operation_Service with fake timers"). The cases that
// `operation-service.test.ts` already covers (30 s without response, one 5-second poll, a timeout
// read that answers another state, restart) are not repeated here.
import {
  type AdapterOperationRequest,
  type AdapterOperations,
  type AdapterResult,
  CHANGE_EVENTS_FEATURE,
  type CloudAdapter,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type Entity,
  type ItemKey,
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OperationId,
  type OperationName,
  type RawItem,
  type ReadResult,
  STATUS_SIGNAL,
  type SubmitResult,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_INTERFACE_STATES,
  FIXTURE_KINDS,
  FIXTURE_OPERATIONS,
} from "../../test/support/fixture-extension.js";
import { gateReads } from "../adapters/read-gate.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import { SessionClients, type SessionSocket } from "../auth/session-clients.js";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { componentKey, entityKey } from "../core/keys.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import {
  OperationService,
  type OperationUpdateSender,
  POLL_INTERVAL_MS,
  TIMEOUT_READ_GRACE_MS,
} from "./operation-service.js";

const C = "conn-timers" as ConnectionId;
const T0 = 1_000_000;
const TIMEOUT_MS = 60_000;
const POWER_OFF = COMPUTE_FEATURES.powerOff as string as OperationName;
const V1 = entityKey(C, "v1");
const IF1 = componentKey(C, "v1-if0");

const VM_FIELDS = { vcpuCount: 2, memoryBytes: 1024, ipAddresses: [], lastPowerChange: 0 };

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

/** A Fixture_Interface of v1, the target of Fixture_Isolate. */
const INTERFACE: Component = {
  key: IF1,
  providerId: "v1-if0" as Component["providerId"],
  kind: FIXTURE_KINDS.interface,
  name: "v1-if0",
  entityKey: V1,
  panelFace: "front",
  healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
  fields: { address: "10.0.0.5", connection: FIXTURE_INTERFACE_STATES.connected },
  groupEntities: [],
};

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

function refreshed(options: { changeEvents: boolean; components: Component[] }): WorldState {
  const features = FIXTURE_REGISTRY.features.map(({ id }) => id);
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
    capabilitySet: options.changeEvents ? [...features, CHANGE_EVENTS_FEATURE] : features,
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
        components: options.components,
        links: [],
      },
      order: { basis: "sequence", value: 1 },
    },
    T0,
  );
}

class FakeOperations implements AdapterOperations {
  readonly submits: AdapterOperationRequest[] = [];
  submit(request: AdapterOperationRequest): Promise<SubmitResult> {
    this.submits.push(request);
    // Accepted, with a completion that never arrives: only reads and timers decide.
    return Promise.resolve({
      outcome: "accepted",
      requestId: "req-1",
      completion: new Promise(() => {}),
    });
  }
  checkPermissions(): Promise<ReadonlyMap<OperationName, "Permitted">> {
    return Promise.resolve(new Map());
  }
}

const SESSION = {
  key: "session-1" as SessionKey,
  userId: "user-1" as UserId,
  identity: { issuer: "https://idp", subject: "ada", displayName: "Ada" },
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const flushAll = async () => {
  for (let i = 0; i < 5; i++) await flush();
};

/** A read answer: an adapter result, or "hang" for a read that never returns. */
type ReadAnswer = AdapterResult<ReadResult> | "hang";

interface SetupOptions {
  readonly changeEvents?: boolean;
  readonly components?: Component[];
  readonly sessionClients?: OperationUpdateSender;
  /** Puts the adapter behind its read gate, as the adapter factory does. */
  readonly gated?: boolean;
}

function setup(options: SetupOptions = {}) {
  const time = new FakeTime(T0);
  const reads = new Map<ItemKey, ReadAnswer>();
  const readKeys: ItemKey[] = [];
  let order = 10;
  const operations = new FakeOperations();
  const base = {
    readOne: (key: ItemKey): Promise<AdapterResult<ReadResult>> => {
      readKeys.push(key);
      const answer = reads.get(key) ?? { outcome: "provider-error", problem: "no read configured" };
      return answer === "hang" ? new Promise(() => {}) : Promise.resolve(answer);
    },
    operations,
  } as unknown as CloudAdapter;
  const { adapter, gate } = options.gated
    ? gateReads(base, { clock: time, timers: time })
    : { adapter: base, gate: undefined };

  const holder: { service?: OperationService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
    onStep: (connectionId, state) => holder.service?.onStep(connectionId, state),
  });
  sync.addConnection(
    refreshed({
      changeEvents: options.changeEvents ?? false,
      components: options.components ?? [],
    }),
    adapter,
  );
  const rows = new Map<OperationId, unknown>();
  const credentials = new CloudCredentials({ token: "ada-token" });
  let nextId = 0;
  const service = new OperationService({
    clock: time,
    timers: time,
    registry: FIXTURE_REGISTRY,
    stateSync: sync,
    storage: {
      saveActiveOperation: (record) => void rows.set(record.id, record),
      deleteActiveOperation: (id) => void rows.delete(id),
      loadActiveOperations: () => [],
    },
    vault: { credentialsFor: () => credentials },
    adapterOf: () => adapter,
    sessionClients: options.sessionClients ?? { send: () => {} },
    operationTimeoutMs: TIMEOUT_MS,
    newId: () => `op-${++nextId}` as OperationId,
  });
  holder.service = service;

  const setFound = (key: ItemKey, item: RawItem) =>
    reads.set(key, {
      outcome: "ok",
      value: { result: "found", key, order: { basis: "sequence", value: ++order }, item },
    });
  const notFound = (key: ItemKey) =>
    reads.set(key, {
      outcome: "ok",
      value: { result: "not-found", key, order: { basis: "sequence", value: ++order } },
    });
  const op = () => service.sessionOperations(SESSION.key)[0];
  return { time, sync, rows, operations, service, reads, readKeys, setFound, notFound, op, gate };
}

const powerOff = { operation: POWER_OFF, target: V1, confirmed: true as const };

describe("OperationService with fake timers", () => {
  it("reads the target every 5 seconds while In_Progress without Change_Events (Req 5.20)", async () => {
    const t = setup();
    t.service.request(SESSION, powerOff);
    await flushAll();
    expect(t.op()?.status).toBe("In_Progress");

    t.time.advance(POLL_INTERVAL_MS - 1);
    await flushAll();
    expect(t.readKeys).toEqual([]);
    for (let poll = 1; poll <= 3; poll++) {
      t.time.advance(poll === 1 ? 1 : POLL_INTERVAL_MS);
      await flushAll();
      expect(t.readKeys).toHaveLength(poll);
    }
    expect(t.readKeys.every((key) => key === V1)).toBe(true);
    expect(t.op()?.status).toBe("In_Progress");
  });

  it("does not poll where the Capability_Set includes Change_Events (Req 5.20)", async () => {
    const t = setup({ changeEvents: true });
    t.service.request(SESSION, powerOff);
    await flushAll();
    t.time.advance(3 * POLL_INTERVAL_MS);
    await flushAll();
    expect(t.op()?.status).toBe("In_Progress");
    expect(t.readKeys).toEqual([]);
  });

  describe("the timeout read (Req 5.9)", () => {
    it("succeeds when the timeout read answers the expected state", async () => {
      const t = setup({ changeEvents: true });
      t.service.request(SESSION, powerOff);
      await flushAll();
      t.setFound(V1, rawVm("Stopped"));

      t.time.advance(TIMEOUT_MS);
      await flushAll();
      expect(t.readKeys).toEqual([V1]);
      expect(t.op()).toMatchObject({ status: "Succeeded" });
      expect(t.op()?.errorCategory).toBeUndefined();
      expect(t.sync.state(C)?.operations.size).toBe(0);
      expect(t.time.pendingTimers()).toBe(0);
    });

    it("fails with Not_Found when the timeout read answers not-found", async () => {
      const t = setup({ changeEvents: true });
      t.service.request(SESSION, powerOff);
      await flushAll();
      t.notFound(V1);

      t.time.advance(TIMEOUT_MS);
      await flushAll();
      expect(t.op()).toMatchObject({ status: "Failed", errorCategory: "Not_Found" });
      expect(t.rows.size).toBe(0);
    });

    it("times out 30 seconds after the timeout read when it gives no result", async () => {
      const t = setup({ changeEvents: true });
      t.service.request(SESSION, powerOff);
      await flushAll();
      t.reads.set(V1, "hang");

      t.time.advance(TIMEOUT_MS);
      await flushAll();
      expect(t.readKeys).toEqual([V1]);
      expect(t.op()?.status).toBe("In_Progress");

      t.time.advance(TIMEOUT_READ_GRACE_MS - 1);
      await flushAll();
      expect(t.op()?.status).toBe("In_Progress");

      t.time.advance(1);
      await flushAll();
      expect(t.op()).toMatchObject({
        status: "Timed_Out",
        errorCategory: "Timeout",
        latestState: "Running",
      });
      expect(t.sync.state(C)?.operations.size).toBe(0);
    });
  });

  it("reads the entity of a Component target that is not found (Req 7.5)", async () => {
    const t = setup({ components: [INTERFACE] });
    const outcome = t.service.request(SESSION, {
      operation: FIXTURE_OPERATIONS.isolate,
      target: IF1,
      confirmed: true,
    });
    expect(outcome.outcome).toBe("accepted");
    await flushAll();
    expect(t.op()?.status).toBe("In_Progress");
    t.notFound(IF1);

    t.time.advance(POLL_INTERVAL_MS);
    await flushAll();
    expect(t.op()).toMatchObject({ status: "Failed", errorCategory: "Not_Found" });
    expect(t.readKeys).toEqual([IF1, V1]);
  });

  it("submits at once while the reads of the Cloud_Adapter are paused (Req 7.9)", async () => {
    const t = setup({ gated: true });
    // A rate-limit response pauses the reads of the Cloud_Connection for a minute.
    t.reads.set(V1, { outcome: "rate-limited", problem: "throttled", retryPeriod: 60_000 });
    await t.sync.requestCurrentState(V1);
    expect(t.gate?.pausedUntil()).toBe(T0 + 60_000);
    t.reads.delete(V1);

    t.service.request(SESSION, powerOff);
    expect(t.operations.submits).toHaveLength(1);
    await flushAll();
    expect(t.op()?.status).toBe("In_Progress");

    // The tracking read waits for the end of the pause; the Operation stays In_Progress.
    t.time.advance(POLL_INTERVAL_MS);
    await flushAll();
    expect(t.gate?.heldReads()).toBe(1);
    expect(t.op()?.status).toBe("In_Progress");
  });

  it("sends the terminal status to every socket of the submitting Session (Req 5.22)", async () => {
    const clients = new SessionClients({ hub: { unregister: () => {} } });
    const socket = (readyState = 1) => {
      const sent: string[] = [];
      const value: SessionSocket = {
        readyState,
        bufferedAmount: 0,
        send: (message) => void sent.push(message),
        close: () => {},
        terminate: () => {},
        once: () => undefined,
      };
      return { value, sent };
    };
    const first = socket();
    const second = socket();
    const other = socket();
    clients.add(SESSION.key, first.value);
    clients.add(SESSION.key, second.value);
    clients.add("session-2" as SessionKey, other.value);

    const t = setup({ sessionClients: clients });
    t.service.request(SESSION, powerOff);
    await flushAll();
    t.setFound(V1, rawVm("Stopped"));
    t.time.advance(POLL_INTERVAL_MS);
    await flushAll();
    expect(t.op()?.status).toBe("Succeeded");

    const statuses = (sent: string[]) =>
      sent.map((text) => (JSON.parse(text) as { operation: { status: string } }).operation.status);
    for (const { sent } of [first, second]) {
      expect(statuses(sent)).toEqual(["Submitted", "In_Progress", "Succeeded"]);
      expect(JSON.parse(sent[2] ?? "{}")).toMatchObject({
        type: OPERATION_UPDATE_MESSAGE_TYPE,
        operation: { id: "op-1", status: "Succeeded", operation: POWER_OFF },
      });
    }
    expect(other.sent).toEqual([]);
  });
});
