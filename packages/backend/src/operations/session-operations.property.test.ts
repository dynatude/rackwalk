// Feature: vm-operations, Property 13: The Session's Operation list
// **Validates: Requirements 5.11**
//
// For any sequence of accepted and rejected requests from several Sessions, the list of each
// Session holds exactly the accepted Operations of that Session, newest first, each with the
// latest status of its record. Checked on the OperationService, whose requests, provider answers,
// and timers make records change status, and on the SessionOperations list itself, against a model
// with a small cap so that dropping the oldest is exercised.
import {
  type AdapterOperations,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EntityKey,
  FORCE_POWER_OFF,
  type OperationId,
  type OperationName,
  type OperationStatus,
  type OperationUpdateMessage,
  type SessionOperation,
  STATUS_SIGNAL,
  type SubmitResult,
} from "@rackwalk/contract";
import fc from "fast-check";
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
import {
  NO_RESPONSE_MS,
  OperationService,
  POLL_INTERVAL_MS,
  sessionOperationOf,
} from "./operation-service.js";
import { SessionOperations } from "./session-operations.js";

const C = "conn-p13" as ConnectionId;
const T0 = 1_000_000;
const TIMEOUT_MS = 60_000;
const VM_IDS = ["v1", "v2", "v3"] as const;
const VMS: readonly EntityKey[] = VM_IDS.map((id) => entityKey(C, id));
const OPERATIONS: readonly OperationName[] = [
  COMPUTE_FEATURES.powerOff as string as OperationName,
  FORCE_POWER_OFF,
  COMPUTE_FEATURES.powerOn as string as OperationName,
  COMPUTE_FEATURES.reboot as string as OperationName,
];

/** Sessions 0 and 1 hold a Cloud_Identity; session 2 holds none, so its requests are rejected. */
const SESSIONS = [0, 1, 2].map((index) => ({
  key: `session-${index}` as SessionKey,
  userId: `user-${index}` as UserId,
  identity: { issuer: "https://idp", subject: `user-${index}`, displayName: `User ${index}` },
}));
const WITHOUT_IDENTITY = SESSIONS[2]?.key;

function entity(id: string, vm: boolean): Entity {
  return {
    key: entityKey(C, id),
    providerId: id,
    kind: vm ? COMPUTE_KINDS.vm : COMPUTE_KINDS.host,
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
        entities: [entity("h1", false), ...VM_IDS.map((id) => entity(id, true))],
        components: [],
        links: [],
      },
      order: { basis: "sequence", value: 1 },
    },
    T0,
  );
}

/** How the fake Cloud_Adapter answers one submission. */
type Answer = "hang" | "fail" | "ack-hang" | "ack-done";

const never = <T>() => new Promise<T>(() => {});

function answerOf(answer: Answer): Promise<SubmitResult> {
  switch (answer) {
    case "hang":
      return never();
    case "fail":
      return Promise.resolve({ outcome: "failed", category: "Provider_Error", message: "boom" });
    case "ack-hang":
      return Promise.resolve({ outcome: "accepted", requestId: "req", completion: never() });
    case "ack-done":
      return Promise.resolve({
        outcome: "accepted",
        requestId: "req",
        completion: Promise.resolve({ outcome: "accepted" }),
      });
  }
}

type Step =
  | { kind: "request"; session: number; vm: number; operation: number; answer: Answer }
  | { kind: "flush" }
  | { kind: "advance"; ms: number };

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("request" as const),
      session: fc.integer({ min: 0, max: SESSIONS.length - 1 }),
      vm: fc.integer({ min: 0, max: VMS.length - 1 }),
      operation: fc.integer({ min: 0, max: OPERATIONS.length - 1 }),
      answer: fc.constantFrom<Answer>("hang", "fail", "ack-hang", "ack-done"),
    }),
  },
  { weight: 2, arbitrary: fc.constant<Step>({ kind: "flush" }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("advance" as const),
      ms: fc.constantFrom(POLL_INTERVAL_MS, NO_RESPONSE_MS, TIMEOUT_MS),
    }),
  },
);

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
  const time = new FakeTime(T0);
  const holder: { service?: OperationService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
    onStep: (connectionId, state) => holder.service?.onStep(connectionId, state),
  });
  // Every on-demand read fails, so polls and timeout reads leave the Operation as it is.
  sync.addConnection(refreshed(), {
    readOne: () => Promise.resolve({ outcome: "provider-error", problem: "no read" }),
  });
  const rows = new Map<OperationId, OperationRecord>();
  const credentials = new CloudCredentials({ token: "token" });
  let next: Answer = "hang";
  const operations: AdapterOperations = {
    submit: () => answerOf(next),
    checkPermissions: () => Promise.resolve(new Map()),
  };
  const messages: { key: SessionKey; message: OperationUpdateMessage }[] = [];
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
    vault: { credentialsFor: (key) => (key === WITHOUT_IDENTITY ? undefined : credentials) },
    adapterOf: () => ({ operations }),
    sessionClients: { send: (key, message) => messages.push({ key, message }) },
    operationTimeoutMs: TIMEOUT_MS,
    newId: () => `op-${++nextId}` as OperationId,
  });
  holder.service = service;
  return {
    time,
    rows,
    messages,
    service,
    answerNext: (answer: Answer) => {
      next = answer;
    },
  };
}

type Harness = ReturnType<typeof setup>;

/** The latest status of a record: its stored row while active, else its last (terminal) update. */
function latestOf(t: Harness, id: OperationId): SessionOperation | undefined {
  const row = t.rows.get(id);
  if (row !== undefined) return sessionOperationOf(row);
  const updates = t.messages.filter(({ message }) => message.operation.id === id);
  return updates.at(-1)?.message.operation;
}

function checkLists(t: Harness, accepted: Map<SessionKey, OperationId[]>): void {
  for (const session of SESSIONS) {
    const list = t.service.sessionOperations(session.key);
    // Exactly the accepted Operations of this Session, newest first.
    expect(list.map(({ id }) => id)).toEqual([...(accepted.get(session.key) ?? [])].reverse());
    for (const operation of list) {
      expect(operation).toEqual(latestOf(t, operation.id));
    }
  }
  // Every update about an Operation went to the Session that requested it.
  for (const { key, message } of t.messages) {
    expect(accepted.get(key)).toContain(message.operation.id);
  }
}

describe("Feature: vm-operations, Property 13: The Session's Operation list", () => {
  it("each Session's list holds its accepted Operations, newest first, at latest status", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbStep, { minLength: 1, maxLength: 25 }), async (steps) => {
        const t = setup();
        const accepted = new Map<SessionKey, OperationId[]>();
        try {
          for (const step of steps) {
            if (step.kind === "request") {
              const session = SESSIONS[step.session];
              const target = VMS[step.vm];
              const operation = OPERATIONS[step.operation];
              if (session === undefined || target === undefined || operation === undefined) {
                throw new Error("index out of range");
              }
              t.answerNext(step.answer);
              const outcome = t.service.request(session, { operation, target, confirmed: true });
              if (outcome.outcome === "accepted") {
                const ids = accepted.get(session.key) ?? [];
                ids.push(outcome.operation.id);
                accepted.set(session.key, ids);
              } else {
                expect(outcome.outcome).toBe("rejected");
              }
            } else if (step.kind === "flush") {
              await flush();
            } else {
              t.time.advance(step.ms);
              await flush();
            }
            checkLists(t, accepted);
          }
          await flush();
          checkLists(t, accepted);
        } finally {
          t.service.close();
        }
      }),
      { numRuns: 100 },
    );
  });

  it("SessionOperations matches a model of adds and updates across Sessions, with the cap", () => {
    const keys = ["s-a", "s-b", "s-c"] as SessionKey[];
    const statuses: readonly OperationStatus[] = [
      "Submitted",
      "In_Progress",
      "Succeeded",
      "Failed",
      "Timed_Out",
    ];
    const arbAction = fc.oneof(
      fc.record({
        kind: fc.constant("add" as const),
        session: fc.integer({ min: 0, max: keys.length - 1 }),
      }),
      fc.record({
        kind: fc.constant("update" as const),
        session: fc.integer({ min: 0, max: keys.length - 1 }),
        // An index into all ids added so far, of any Session; may be one that was dropped.
        pick: fc.nat(),
        status: fc.constantFrom(...statuses),
      }),
    );
    const base: Omit<SessionOperation, "id" | "status"> = {
      operation: COMPUTE_FEATURES.powerOff as string as OperationName,
      target: {
        key: VMS[0] as EntityKey,
        kind: COMPUTE_KINDS.vm,
        name: "v1",
        connectionId: C,
        dataHall: "hall" as DataHallId,
      },
      submittedAt: T0,
    };

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.array(arbAction, { maxLength: 40 }),
        (cap, actions) => {
          const list = new SessionOperations(cap);
          const model = new Map<SessionKey, SessionOperation[]>();
          const ids: OperationId[] = [];
          for (const action of actions) {
            const key = keys[action.session] as SessionKey;
            const entries = model.get(key) ?? [];
            model.set(key, entries);
            if (action.kind === "add") {
              const id = `id-${ids.length}` as OperationId;
              const operation: SessionOperation = { ...base, id, status: "Submitted" };
              ids.push(operation.id);
              list.add(key, operation);
              entries.unshift(operation);
              entries.length = Math.min(entries.length, cap);
            } else {
              const id = ids[action.pick % Math.max(ids.length, 1)] ?? ("none" as OperationId);
              const operation = { ...base, id, status: action.status };
              const index = entries.findIndex((entry) => entry.id === id);
              expect(list.update(key, operation)).toBe(index >= 0);
              if (index >= 0) entries[index] = operation;
            }
          }
          for (const key of keys) {
            expect(list.list(key)).toEqual(model.get(key) ?? []);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
