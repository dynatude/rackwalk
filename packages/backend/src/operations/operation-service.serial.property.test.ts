// Property 3 of the vm-operations design: requests are evaluated one at a time in the order
// received (vm-operations tasks.md, task 6.9). A sequence of requests from several Users for the
// same VMs, Hosts, and Components goes to one OperationService; each outcome must equal the fold
// of `decideOperationRequest` over the sequence, where each accepted request joins the active set
// and each Operation that a Force_Power_Off preempts leaves it. Every `blocked` or `conflict`
// failure must name an Operation accepted from an earlier request and the User who submitted it.
//
// The fixture's Fixture_Isolate is declared here with `conflictsWith` Power_Off and Reboot, so the
// sequence also reaches the entity and Component conflicts (Req 3.21, 3.22). The Cloud_Adapter
// never answers a submission, so no Operation ends during the sequence other than by preemption.
import {
  type ActiveOperation,
  type ActiveOperationForDecision,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type Component,
  type ComponentKey,
  type ConnectionId,
  type Decision,
  decideOperationRequest,
  type Entity,
  type EntityKey,
  type FieldValues,
  type ItemKey,
  type OperationDecl,
  type OperationId,
  type OperationName,
  type OperationRequestBody,
  type ProviderId,
  STATUS_SIGNAL,
  type SubmitResult,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_INTERFACE_STATES,
  FIXTURE_KINDS,
  FIXTURE_OPERATIONS,
  fixtureDeclaration,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { componentKey, entityKey } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../extensions/registry.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { pendingOverlays } from "../sync/overlay.js";
import { StateSync } from "../sync/state-sync.js";
import { createWorldState } from "../sync/world-state.js";
import {
  type OperationRequestOutcome,
  OperationService,
  type OperationSession,
  UNKNOWN_OPERATION_MESSAGE,
  UNKNOWN_TARGET_MESSAGE,
} from "./operation-service.js";

const TAG =
  "Feature: vm-operations, Property 3: Requests are evaluated one at a time in the order received";

const C = "conn-serial" as ConnectionId;
const T0 = 1_000_000;
const POWER_OFF = COMPUTE_FEATURES.powerOff as string as OperationName;
const REBOOT = COMPUTE_FEATURES.reboot as string as OperationName;

/** The Compute_Extension and the fixture, with Fixture_Isolate conflicting with VM Operations. */
const REGISTRY: ExtensionRegistry = (() => {
  const declaration = {
    ...fixtureDeclaration,
    operations: fixtureDeclaration.operations.map((operation) =>
      operation.name === FIXTURE_OPERATIONS.isolate
        ? { ...operation, conflictsWith: [POWER_OFF, REBOOT] }
        : operation,
    ),
  };
  const result = buildExtensionRegistry(
    { extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } },
    [computeExtension, { ...fixtureExtension, declaration }],
  );
  if (!result.ok) throw new Error(result.faults.map((fault) => fault.message).join("; "));
  return result.registry;
})();

const DECLS = new Map<OperationName, OperationDecl>(
  REGISTRY.declarations.flatMap(({ declaration }) =>
    declaration.operations.map((decl) => [decl.name, decl] as const),
  ),
);
const OPERATION_NAMES = [...DECLS.keys()];
const UNKNOWN_OPERATION = "Unknown_Operation" as OperationName;
const CAPABILITY_SET = REGISTRY.features.map(({ id }) => id);

const VM_IDS = ["v1", "v2", "v3"] as const;
const HOST_IDS = ["h1", "h2"] as const;
/** Each Fixture_Interface with the VM it belongs to. */
const INTERFACES = [
  ["i1", "v1"],
  ["i2", "v1"],
  ["i3", "v2"],
] as const;
const UNKNOWN_TARGET = entityKey(C, "gone" as ProviderId);

const SESSIONS: readonly OperationSession[] = [
  {
    key: "session-ada" as SessionKey,
    userId: "user-ada" as UserId,
    identity: { issuer: "https://idp", subject: "ada", displayName: "Ada" },
  },
  {
    key: "session-bob" as SessionKey,
    userId: "user-bob" as UserId,
    identity: { issuer: "https://idp", subject: "bob", displayName: "Bob" },
  },
  // Without a Cloud_Identity for the Cloud_Connection.
  {
    key: "session-cy" as SessionKey,
    userId: "user-cy" as UserId,
    identity: { issuer: "https://idp", subject: "cy", displayName: "Cy" },
  },
];
const WITHOUT_IDENTITY = SESSIONS[2]?.key;

// -- the world --------------------------------------------------------------------------------

interface World {
  readonly entities: Entity[];
  readonly components: Component[];
}

const arbWorld: fc.Arbitrary<World> = fc
  .record({
    vms: fc.tuple(
      ...VM_IDS.map(() =>
        fc.record({
          powerState: fc.constantFrom("Running", "Stopped", "Suspended", "Pending", "Unknown"),
          canSuspend: fc.boolean(),
        }),
      ),
    ),
    hosts: fc.tuple(...HOST_IDS.map(() => fc.boolean())),
    interfaces: fc.tuple(
      ...INTERFACES.map(() =>
        fc.constantFrom(FIXTURE_INTERFACE_STATES.connected, FIXTURE_INTERFACE_STATES.isolated),
      ),
    ),
  })
  .map(({ vms, hosts, interfaces }) => ({
    entities: [
      ...HOST_IDS.map((id, index) =>
        entity(id, COMPUTE_KINDS.host, { maintenanceMode: hosts[index] ?? false }),
      ),
      ...VM_IDS.map((id, index) =>
        entity(id, COMPUTE_KINDS.vm, {
          vcpuCount: 2,
          memoryBytes: 1024,
          ipAddresses: [],
          lastPowerChange: 0,
          powerState: vms[index]?.powerState ?? "Running",
          canSuspend: vms[index]?.canSuspend ?? false,
        }),
      ),
    ],
    components: INTERFACES.map(([id, vm], index) => ({
      key: componentKey(C, id as ProviderId),
      providerId: id as ProviderId,
      kind: FIXTURE_KINDS.interface,
      name: id,
      entityKey: entityKey(C, vm as ProviderId),
      panelFace: "front" as const,
      healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
      fields: {
        address: `10.0.0.${index + 1}`,
        connection: interfaces[index] ?? FIXTURE_INTERFACE_STATES.connected,
      },
      groupEntities: [],
    })),
  }));

function entity(id: string, kind: Entity["kind"], fields: FieldValues): Entity {
  return {
    key: entityKey(C, id as ProviderId),
    providerId: id as ProviderId,
    kind,
    name: id,
    region: "region-1",
    availabilityZone: "zone-a",
    healthSignals: [{ name: STATUS_SIGNAL, value: "ok", reportedAt: T0 }],
    fields,
  };
}

const TARGETS: readonly (EntityKey | ComponentKey)[] = [
  ...HOST_IDS.map((id) => entityKey(C, id as ProviderId)),
  ...VM_IDS.map((id) => entityKey(C, id as ProviderId)),
  ...INTERFACES.map(([id]) => componentKey(C, id as ProviderId)),
];

function kindOfTarget(target: ItemKey): Entity["kind"] | undefined {
  const index = TARGETS.indexOf(target as EntityKey);
  if (index < 0) return undefined;
  if (index < HOST_IDS.length) return COMPUTE_KINDS.host;
  if (index < HOST_IDS.length + VM_IDS.length) return COMPUTE_KINDS.vm;
  return FIXTURE_KINDS.interface;
}

// -- the requests -----------------------------------------------------------------------------

interface Request {
  readonly session: number;
  readonly body: OperationRequestBody;
}

/** Mostly an Operation declared for the target's kind; sometimes any pairing or unknown names. */
const arbBody: fc.Arbitrary<OperationRequestBody> = fc
  .oneof(
    {
      weight: 6,
      arbitrary: fc.constantFrom(...TARGETS).chain((target) =>
        fc.record({
          target: fc.constant(target),
          operation: fc.constantFrom(
            ...OPERATION_NAMES.filter(
              (name) => DECLS.get(name)?.targetKind === kindOfTarget(target),
            ),
          ),
          confirmed: fc.oneof(fc.constant(true as const), fc.constant(undefined)),
        }),
      ),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        target: fc.constantFrom<EntityKey | ComponentKey>(...TARGETS, UNKNOWN_TARGET),
        operation: fc.constantFrom(...OPERATION_NAMES, UNKNOWN_OPERATION),
        confirmed: fc.oneof(fc.constant(true as const), fc.constant(undefined)),
      }),
    },
  )
  .map(({ target, operation, confirmed }) =>
    confirmed === undefined ? { target, operation } : { target, operation, confirmed },
  );

const arbRequests: fc.Arbitrary<Request[]> = fc.array(
  fc.record({ session: fc.nat({ max: SESSIONS.length - 1 }), body: arbBody }),
  { minLength: 1, maxLength: 30 },
);

interface Case {
  readonly world: World;
  readonly requests: Request[];
}

const FORCE_POWER_OFF = COMPUTE_FEATURES.forcePowerOff as string as OperationName;
/** The indexes of the sessions that hold a Cloud_Identity for the Cloud_Connection. */
const IDENTITY_SESSIONS = SESSIONS.flatMap((session, index) =>
  session.key === WITHOUT_IDENTITY ? [] : [index],
);

/** The world with one VM Running, so that a Power_Off or Reboot on it can be accepted. */
function withRunningVm(world: World, vm: EntityKey): World {
  return {
    entities: world.entities.map((item) =>
      item.key === vm ? { ...item, fields: { ...item.fields, powerState: "Running" } } : item,
    ),
    components: world.components,
  };
}

/**
 * A random sequence with two requests inserted: a confirmed Power_Off or Reboot on one Running VM,
 * and later a confirmed Force_Power_Off on the same VM, both from Users with a Cloud_Identity.
 * Plain random sequences reach preemption only now and then, so without these cases some seeds
 * would never exercise it. The fold still decides every request, the inserted ones included.
 */
const arbPreemptingCase: fc.Arbitrary<Case> = fc
  .record({
    world: arbWorld,
    requests: arbRequests,
    vm: fc.constantFrom(...VM_IDS),
    first: fc.constantFrom(POWER_OFF, REBOOT),
    firstSession: fc.constantFrom(...IDENTITY_SESSIONS),
    secondSession: fc.constantFrom(...IDENTITY_SESSIONS),
    at: fc.nat(),
    gap: fc.nat(),
  })
  .map(({ world, requests, vm, first, firstSession, secondSession, at, gap }) => {
    const target = entityKey(C, vm as ProviderId);
    const firstAt = at % (requests.length + 1);
    const secondAt = firstAt + 1 + (gap % (requests.length - firstAt + 1));
    const sequence = [...requests];
    sequence.splice(firstAt, 0, {
      session: firstSession,
      body: { target, operation: first, confirmed: true },
    });
    sequence.splice(secondAt, 0, {
      session: secondSession,
      body: { target, operation: FORCE_POWER_OFF, confirmed: true },
    });
    return { world: withRunningVm(world, target), requests: sequence };
  });

/** Mostly plain random sequences; about one case in three is built to contain a preemption. */
const arbCase: fc.Arbitrary<Case> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ world: arbWorld, requests: arbRequests }) },
  { weight: 1, arbitrary: arbPreemptingCase },
);

// -- the service ------------------------------------------------------------------------------

function idOf(n: number): OperationId {
  return `op-${String(n).padStart(4, "0")}` as OperationId;
}

function serviceFor(world: World): OperationService {
  const time = new FakeTime(T0);
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
  });
  const initial = createWorldState({
    connectionId: C,
    settings: {
      registry: REGISTRY,
      layoutOptions: resolveLayoutOptions({
        registry: REGISTRY,
        config: {},
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: [],
    },
    capabilitySet: CAPABILITY_SET,
    refreshInterval: 30_000,
  });
  const state = applyRefresh(
    initial,
    {
      inventory: {
        connectionId: C,
        regions: [{ name: "region-1" }],
        availabilityZones: [{ name: "zone-a", region: "region-1" }],
        entities: world.entities,
        components: world.components,
        links: [],
      },
      order: { basis: "sequence", value: 1 },
    },
    T0,
  );
  // The model reads the generated items, so the refresh must keep every one of them.
  expect(state.inventory.entities).toHaveLength(world.entities.length);
  expect(state.inventory.components).toHaveLength(world.components.length);
  sync.addConnection(state, {
    readOne: () => Promise.resolve({ outcome: "provider-error", problem: "no reads" }),
  });
  const credentials = new CloudCredentials({ token: "token" });
  let nextId = 0;
  return new OperationService({
    clock: time,
    timers: time,
    registry: REGISTRY,
    stateSync: sync,
    storage: {
      saveActiveOperation: () => {},
      deleteActiveOperation: () => {},
      loadActiveOperations: () => [],
    },
    vault: { credentialsFor: (key) => (key === WITHOUT_IDENTITY ? undefined : credentials) },
    // Never answers, so every accepted Operation stays Submitted for the whole sequence.
    adapterOf: () => ({
      operations: {
        submit: () => new Promise<SubmitResult>(() => {}),
        checkPermissions: () => Promise.resolve(new Map()),
      },
    }),
    sessionClients: { send: () => {} },
    operationTimeoutMs: 60_000,
    newId: () => idOf(++nextId),
  });
}

// -- the model: decideOperationRequest folded over the sequence ------------------------------

type ModelOutcome =
  | { readonly outcome: "not-found"; readonly message: string }
  | { readonly outcome: "decided"; readonly decision: Decision; readonly id?: OperationId };

interface ModelActive extends ActiveOperationForDecision {
  readonly startedAt: number;
}

function foldModel(world: World, requests: readonly Request[]): ModelOutcome[] {
  const entities = new Map(world.entities.map((item) => [item.key as ItemKey, item]));
  const components = new Map(world.components.map((item) => [item.key as ItemKey, item]));
  let active: ModelActive[] = [];
  let accepted = 0;
  const outcomes: ModelOutcome[] = [];
  for (const { session, body } of requests) {
    const component = components.get(body.target);
    const item = component ?? entities.get(body.target);
    if (item === undefined) {
      outcomes.push({ outcome: "not-found", message: UNKNOWN_TARGET_MESSAGE });
      continue;
    }
    const decl = DECLS.get(body.operation);
    if (decl === undefined) {
      outcomes.push({ outcome: "not-found", message: UNKNOWN_OPERATION_MESSAGE });
      continue;
    }
    const overlays = pendingOverlays(
      new Map<OperationId, ActiveOperation>(
        active.map((op) => [
          op.id,
          {
            id: op.id,
            operation: op.operation,
            target: op.target,
            submittedBy: op.submittedBy,
            startedAt: op.startedAt,
          },
        ]),
      ),
      REGISTRY.declarations,
    );
    const overlaid = (record: Entity | Component): FieldValues => ({
      ...record.fields,
      ...overlays.get(record.key),
    });
    const owner = component === undefined ? undefined : entities.get(component.entityKey);
    const decision = decideOperationRequest({
      request: body,
      decl,
      targetKind: item.kind,
      targetFields: overlaid(item),
      ...(component === undefined
        ? {}
        : {
            entityKey: component.entityKey,
            ...(owner === undefined ? {} : { entityFields: overlaid(owner) }),
          }),
      capabilitySet: CAPABILITY_SET,
      targetKindFeatures: REGISTRY.kind(item.kind)?.features ?? [],
      hasCloudIdentity: SESSIONS[session]?.key !== WITHOUT_IDENTITY,
      active: active.map(({ startedAt: _startedAt, ...op }) => op),
    });
    if (decision.outcome === "reject") {
      outcomes.push({ outcome: "decided", decision });
      continue;
    }
    const id = idOf(++accepted);
    const preempted = new Set<OperationId>(decision.preempted);
    active = active.filter((op) => !preempted.has(op.id));
    active.push({
      id,
      operation: decl.name,
      target: body.target as EntityKey | ComponentKey,
      targetName: item.name,
      ...(component === undefined ? {} : { entityKey: component.entityKey }),
      ...(decl.conflictsWith === undefined ? {} : { conflictsWith: decl.conflictsWith }),
      submittedBy: SESSIONS[session]?.identity.displayName ?? "",
      startedAt: T0,
    });
    outcomes.push({ outcome: "decided", decision, id });
  }
  return outcomes;
}

function sameOutcome(actual: OperationRequestOutcome, expected: ModelOutcome): void {
  if (expected.outcome === "not-found") {
    expect(actual).toEqual(expected);
  } else if (expected.decision.outcome === "reject") {
    expect(actual).toEqual({ outcome: "rejected", rejection: expected.decision.rejection });
  } else {
    expect(actual.outcome).toBe("accepted");
    expect(actual.outcome === "accepted" && actual.operation.id).toBe(expected.id);
  }
}

describe(TAG, () => {
  it("decides each request as the fold of decideOperationRequest over the sequence", () => {
    // **Validates: Requirements 3.10, 3.16, 3.25**
    const seen = { accepted: 0, blocked: 0, conflict: 0, preempted: 0 };
    fc.assert(
      fc.property(arbCase, ({ world, requests }) => {
        const service = serviceFor(world);
        const expected = foldModel(world, requests);
        // Who submitted each accepted Operation, and at which request index.
        const acceptedBy = new Map<OperationId, { index: number; submittedBy: string }>();
        requests.forEach(({ session, body }, index) => {
          const caller = SESSIONS[session];
          if (caller === undefined) throw new Error("no session");
          const actual = service.request(caller, body);
          const model = expected[index];
          if (model === undefined) throw new Error("no model outcome");
          sameOutcome(actual, model);

          if (actual.outcome === "accepted") {
            seen.accepted += 1;
            if (model.outcome === "decided" && model.decision.outcome === "accept") {
              seen.preempted += model.decision.preempted.length;
            }
            acceptedBy.set(actual.operation.id, {
              index,
              submittedBy: caller.identity.displayName,
            });
          }
          if (actual.outcome === "rejected") {
            for (const failure of actual.rejection.failures) {
              if (failure.check !== "blocked" && failure.check !== "conflict") continue;
              seen[failure.check] += 1;
              const earlier = acceptedBy.get(failure.by.id);
              expect(earlier).toBeDefined();
              expect(earlier?.index).toBeLessThan(index);
              expect(failure.by.submittedBy).toBe(earlier?.submittedBy);
            }
          }
        });
        service.close();
      }),
      { numRuns: 200 },
    );
    // The sequences reach acceptance, blocking, conflicts, and preemption.
    expect(seen.accepted).toBeGreaterThan(0);
    expect(seen.blocked).toBeGreaterThan(0);
    expect(seen.conflict).toBeGreaterThan(0);
    expect(seen.preempted).toBeGreaterThan(0);
  });
});
