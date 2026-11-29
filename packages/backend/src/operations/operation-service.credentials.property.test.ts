// Property test of the credentials of submissions (vm-operations tasks.md, task 6.10; design,
// Property 10). The setup follows operation-service.test.ts, with several Cloud_Connections, each
// with its own fake Cloud_Adapter, and a vault keyed by Session, User, and Cloud_Connection.
import {
  type AdapterOperationRequest,
  type AdapterOperations,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  type EntityKey,
  type OperationId,
  type OperationName,
  type ReadResult,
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
import { applyRefresh } from "../sync/apply-refresh.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { OperationService } from "./operation-service.js";

const T0 = 1_000_000;
const POWER_OFF = COMPUTE_FEATURES.powerOff as string as OperationName;
const VMS_PER_CONNECTION = 4;
const CONNECTIONS = ["conn-a", "conn-b", "conn-c"] as ConnectionId[];

function connection(i: number): ConnectionId {
  return CONNECTIONS[i] as ConnectionId;
}

function entity(c: ConnectionId, id: string, vm: boolean): Entity {
  return {
    key: entityKey(c, id),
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
      ? { pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [entityKey(c, "h1")] } }
      : {}),
  };
}

function refreshed(c: ConnectionId): WorldState {
  const initial = createWorldState({
    connectionId: c,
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
  const vms = Array.from({ length: VMS_PER_CONNECTION }, (_, i) => entity(c, `v${i}`, true));
  return applyRefresh(
    initial,
    {
      inventory: {
        connectionId: c,
        regions: [{ name: "region-1" }],
        availabilityZones: [{ name: "zone-a", region: "region-1" }],
        entities: [entity(c, "h1", false), ...vms],
        components: [],
        links: [],
      },
      order: { basis: "sequence", value: 1 },
    },
    T0,
  );
}

/** A fake Cloud_Adapter that records each submission and never answers it. */
class RecordingOperations implements AdapterOperations {
  readonly submits: AdapterOperationRequest[] = [];
  submit(request: AdapterOperationRequest): Promise<SubmitResult> {
    this.submits.push(request);
    return new Promise(() => {});
  }
  checkPermissions(): Promise<ReadonlyMap<OperationName, "Permitted">> {
    return Promise.resolve(new Map());
  }
}

interface Scenario {
  connectionCount: number;
  /** The User of each Session; several Sessions can belong to one User. */
  sessionUsers: number[];
  /** Whether the vault holds a Cloud_Identity for [session][connection]. */
  connected: boolean[][];
  /** Requests, each on a distinct target, so that no accepted request blocks another. */
  requests: { session: number; connection: number; vm: number }[];
}

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    connectionCount: fc.integer({ min: 1, max: CONNECTIONS.length }),
    sessionUsers: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 4 }),
  })
  .chain(({ connectionCount, sessionUsers }) =>
    fc.record({
      connectionCount: fc.constant(connectionCount),
      sessionUsers: fc.constant(sessionUsers),
      connected: fc.array(
        fc.array(fc.boolean(), { minLength: connectionCount, maxLength: connectionCount }),
        {
          minLength: sessionUsers.length,
          maxLength: sessionUsers.length,
        },
      ),
      requests: fc.uniqueArray(
        fc.record({
          session: fc.integer({ min: 0, max: sessionUsers.length - 1 }),
          connection: fc.integer({ min: 0, max: connectionCount - 1 }),
          vm: fc.integer({ min: 0, max: VMS_PER_CONNECTION - 1 }),
        }),
        { selector: ({ connection, vm }) => `${connection}/${vm}`, maxLength: 12 },
      ),
    }),
  );

const vaultKey = (session: SessionKey, user: UserId, c: ConnectionId) => `${session}|${user}|${c}`;

function run(scenario: Scenario) {
  const time = new FakeTime(T0);
  const holder: { service?: OperationService } = {};
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
    onStep: (c, state) => holder.service?.onStep(c, state),
  });
  const adapters = new Map<ConnectionId, RecordingOperations>();
  for (let i = 0; i < scenario.connectionCount; i++) {
    const c = connection(i);
    sync.addConnection(refreshed(c), {
      readOne: () =>
        Promise.resolve<
          { outcome: "provider-error"; problem: string } | { outcome: "ok"; value: ReadResult }
        >({ outcome: "provider-error", problem: "no read configured" }),
    });
    adapters.set(c, new RecordingOperations());
  }
  const sessions = scenario.sessionUsers.map((user, i) => ({
    key: `session-${i}` as SessionKey,
    userId: `user-${user}` as UserId,
    identity: { issuer: "https://idp", subject: `user-${user}`, displayName: `User ${user}` },
  }));
  // Each connected Cloud_Identity gets its own credentials object, compared by identity.
  const vault = new Map<string, CloudCredentials>();
  sessions.forEach((session, s) => {
    for (let i = 0; i < scenario.connectionCount; i++) {
      if (scenario.connected[s]?.[i] === true) {
        const c = connection(i);
        vault.set(
          vaultKey(session.key, session.userId, c),
          new CloudCredentials({ token: `t-${s}-${i}` }),
        );
      }
    }
  });
  let nextId = 0;
  const service = new OperationService({
    clock: time,
    timers: time,
    registry: FIXTURE_REGISTRY,
    stateSync: sync,
    storage: {
      saveActiveOperation: () => {},
      deleteActiveOperation: () => {},
      loadActiveOperations: () => [],
    },
    vault: { credentialsFor: (key, user, c) => vault.get(vaultKey(key, user, c)) },
    adapterOf: (c) => {
      const operations = adapters.get(c);
      return operations === undefined ? undefined : { operations };
    },
    sessionClients: { send: () => {} },
    operationTimeoutMs: 60_000,
    newId: () => `op-${++nextId}` as OperationId,
  });
  holder.service = service;
  return { sessions, vault, adapters, service };
}

describe("OperationService credentials", () => {
  // Feature: vm-operations, Property 10: Operations use only the requester's Cloud_Identity
  // **Validates: Requirements 6.1, 6.3**
  it("submits every accepted request with the requester's credentials for the target's Cloud_Connection only", () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const { sessions, vault, adapters, service } = run(scenario);
        const expected = new Map<
          ConnectionId,
          { target: EntityKey; credentials: CloudCredentials }[]
        >();

        for (const request of scenario.requests) {
          const session = sessions[request.session];
          if (session === undefined) throw new Error("no session");
          const c = connection(request.connection);
          const target = entityKey(c, `v${request.vm}`);
          const held = vault.get(vaultKey(session.key, session.userId, c));
          const outcome = service.request(session, {
            operation: POWER_OFF,
            target,
            confirmed: true,
          });

          // Accepted exactly when the vault holds the requester's Cloud_Identity (Req 6.1, 6.2).
          expect(outcome.outcome).toBe(held === undefined ? "rejected" : "accepted");
          if (outcome.outcome === "accepted" && held !== undefined) {
            const list = expected.get(c) ?? [];
            list.push({ target, credentials: held });
            expected.set(c, list);
          }
        }

        for (const [c, operations] of adapters) {
          const submits = operations.submits.map((submit) => ({
            target: entityKey(c, submit.target.providerId),
            credentials: submit.credentials,
          }));
          expect(submits).toHaveLength(expected.get(c)?.length ?? 0);
          submits.forEach((submit, i) => {
            const want = expected.get(c)?.[i];
            expect(submit.target).toBe(want?.target);
            // The very credentials object that the vault holds, and no other (Req 6.3).
            expect(submit.credentials).toBe(want?.credentials);
          });
        }
      }),
      { numRuns: 100 },
    );
  });
});
