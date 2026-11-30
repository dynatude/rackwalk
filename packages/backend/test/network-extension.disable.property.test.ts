// Feature: network-topology, Property 11: Disabling the Network_Extension equals a core-only
// Rackwalk.
// For all data that Cloud_Adapters report, Topology_Definitions in effect, Layout_Definitions,
// Previous_Layouts, and sequences of VM and Host Operation requests, with the Network_Extension
// disabled and the Compute_Extension the only enabled Extension, the Layout, the Health_States, the
// hall data, and the acceptance decisions and Operation_Statuses of those requests equal those of a
// Rackwalk built from the core specs alone with the same inputs.
//
// **Validates: Requirements 13.1, 13.2**
//
// The setup is that of hall-model's Property 33 (`src/layout/map-layout.conservative.property.test.ts`)
// for the Network_Extension. Two Rackwalks receive the same inputs:
// - the run with the Network module disabled: the registry of the compiled modules
//   (`EXTENSION_MODULES`) with the Network_Extension and the Generic_Extension disabled, so the
//   Compute_Extension is the only enabled Extension;
// - the core-only run: the registry of the Compute module alone (`COMPUTE_REGISTRY`), a Rackwalk
//   built from the core specs without the Network_Extension.
//
// The inputs come from the registry with every compiled module enabled (`ALL_MODULES`), so they hold
// what a provider and an Administrator can give while the Network_Extension is off: Switches,
// Networks, Network_Ports, Virtual_Interfaces, Network_Cables, memberships, Generic_Resources, and
// Topology_Definition items of the network entries (`arbRawInventory`); Layout_Definitions that
// place Switch_Equipment in Network_Racks (`arbLayoutDefinition`); Previous_Layouts with Network_Racks,
// hand-built (`arbHandBuiltLayout`), mapped with every module enabled, or empty; configured
// Health_Rules that name network kinds (`arbConfiguredHealthRulesFor`); and Operation requests that
// pair the declared Operations, Connect_Interface and Disconnect_Interface among them, and an
// undeclared one with the Hosts, VMs, and network items of the report and with a key that it does
// not hold (`operationDeclsOf`, `UNDECLARED_OPERATION`), as in `arbOperationsWorld`.
//
// Each run goes through the backend's own pipeline: `normalize` of the report with the run's
// registry and with the Capability_Set that its Cloud_Adapter reports (the reported features of
// the run's enabled Extensions and the features that no compiled module declares), a WorldState
// with the Layout_Definition, the Previous_Layout as the stored Layout, and the configured
// Health_Rules, and one full refresh (`applyRefresh`), which maps the Layout and computes the
// Health_States. The Operation requests go in order to an `OperationService` over a `StateSync` that
// holds the WorldState. The Cloud_Adapter answers each submission with the next generated answer
// (refused, or accepted with a completion that succeeds, is only accepted, fails, or never comes),
// and, in half of the cases, a later full read reports each accepted Operation's target at the
// Operation's expected result, which the State_Sync applies and the Operation_Service observes. The
// fake clock then passes the Operation_Timeout and the timeout read's grace, so the Operations
// reach every Operation_Status. The two runs must give equal:
// - Layouts, skipped Layout_Definition entries, Health_States, and recorded problems after the
//   refresh, and equal Topology_Definition items superseded by the report;
// - hall data after the requests: the Data_Hall list with the public parts of the enabled
//   Extension_Declarations and the Layout and state of every Data_Hall (`layoutAndStateOf`), with
//   the active Operations and their pending values;
// - the outcome of each request (accepted with its Operation, rejected with its failed checks, or
//   not found), each Session's list of Operations with their Operation_Statuses, and every update
//   sent to a Session.
//
// The mapping alone is also checked on Property 33's whole `mapLayout` input (`arbLayoutInput`, with
// a Previous_Layout from earlier mappings or hand-built, a `hostsAbsent` flag, and a
// Layout_Definition two times in three) of the registry with every module enabled: the
// declarations of the two runs map it to the same Layout and skip the same entries.
import type {
  CapabilitySet,
  CompletionReport,
  ComponentKey,
  ConfiguredHealthRule,
  ConnectionId,
  EntityKey,
  ErrorCategory,
  FeatureId,
  FieldValues,
  Inventory,
  KindName,
  Layout,
  LayoutDefinition,
  LayoutOptions,
  OperationDecl,
  OperationId,
  OperationName,
  OperationRequestBody,
  OperationUpdateMessage,
  ProviderId,
  SubmitResult,
} from "@rackwalk/contract";
import { GENERIC_EXTENSION_NAME } from "@rackwalk/extension-generic";
import {
  NETWORK_EXTENSION_NAME,
  NETWORK_KINDS,
  NETWORK_OPERATIONS,
} from "@rackwalk/extension-network";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CloudCredentials } from "../src/auth/cloud-identity/credentials.js";
import type { SessionKey, UserId } from "../src/auth/session-store.js";
import { entityKey } from "../src/core/keys.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { buildExtensionRegistry, type ExtensionRegistry } from "../src/extensions/registry.js";
import { dataHallSummaries, layoutAndStateOf } from "../src/hall-data/hall-data-service.js";
import { normalize } from "../src/inventory/normalize.js";
import { mapLayout } from "../src/layout/map-layout.js";
import {
  NO_RESPONSE_MS,
  type OperationRequestOutcome,
  OperationService,
  type OperationSession,
  TIMEOUT_READ_GRACE_MS,
} from "../src/operations/operation-service.js";
import { applyRefresh } from "../src/sync/apply-refresh.js";
import { StateSync } from "../src/sync/state-sync.js";
import { createWorldState, recordedProblems, type WorldState } from "../src/sync/world-state.js";
import { arbConfiguredHealthRulesFor } from "./support/arb/health.js";
import {
  arbRawInventory,
  COMPUTE_REGISTRY,
  normalizeConnection,
  type RawConnectionCase,
} from "./support/arb/inventory.js";
import {
  arbHandBuiltLayout,
  arbLayoutDefinition,
  arbLayoutInput,
  arbLayoutOptions,
  emptyLayout,
  type LayoutInputCase,
  layoutDefinitionsOf,
} from "./support/arb/layout.js";
import { operationDeclsOf, UNDECLARED_OPERATION } from "./support/arb/operations.js";
import { FakeTime } from "./support/fake-runtime.js";

// ---------------------------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------------------------

function registryOf(enabled: boolean): ExtensionRegistry {
  const result = buildExtensionRegistry(
    {
      extensions: {
        [GENERIC_EXTENSION_NAME]: { enabled },
        [NETWORK_EXTENSION_NAME]: { enabled },
      },
    },
    EXTENSION_MODULES,
  );
  if (!result.ok) {
    throw new Error(result.faults.map((fault) => fault.message).join("; "));
  }
  return result.registry;
}

/** Every compiled module enabled: the registry whose kinds the inputs hold. */
const ALL_MODULES = registryOf(true);
/** The compiled modules with the Network_Extension (and the Generic_Extension) disabled. */
const NETWORK_DISABLED = registryOf(false);
/** A Rackwalk built from the core specs alone: the Compute module and nothing else. */
const CORE_ONLY = COMPUTE_REGISTRY;

/** The features that some compiled module declares. */
const MODULE_FEATURES = new Set<FeatureId>(ALL_MODULES.features.map(({ id }) => id));

/**
 * The Capability_Set that the Cloud_Adapter of a Rackwalk with the registry reports: the reported
 * features of its enabled Extensions and those that no compiled module declares.
 */
function reportedCapabilitySet(
  registry: ExtensionRegistry,
  reported: CapabilitySet,
): CapabilitySet {
  const enabled = new Set<FeatureId>(registry.features.map(({ id }) => id));
  return reported.filter((id) => enabled.has(id) || !MODULE_FEATURES.has(id));
}

const NETWORK_KIND_NAMES = new Set<KindName>(Object.values(NETWORK_KINDS));
const NETWORK_OPERATION_NAMES = new Set<string>(Object.values(NETWORK_OPERATIONS));

// ---------------------------------------------------------------------------------------------
// Operation requests and the Cloud_Adapter's answers
// ---------------------------------------------------------------------------------------------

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

interface Request {
  readonly session: number;
  readonly body: OperationRequestBody;
}

/**
 * Requests over the items of the Inventory with every module enabled: mostly a declared Operation
 * with a target of its target kind, else any declared or undeclared Operation with any held or
 * unheld target (as `arbOperationsWorld` pairs them).
 */
function arbRequests(inventory: Inventory): fc.Arbitrary<Request[]> {
  const decls = [...operationDeclsOf(ALL_MODULES).values()];
  const targets: { key: EntityKey | ComponentKey; kind: KindName }[] = [
    ...inventory.entities.map(({ key, kind }) => ({ key: key as EntityKey | ComponentKey, kind })),
    ...inventory.components.map(({ key, kind }) => ({
      key: key as EntityKey | ComponentKey,
      kind,
    })),
  ];
  const unheld = entityKey(inventory.connectionId, "not-held-by-the-inventory" as ProviderId);
  const any = fc.record({
    operation: fc.constantFrom(...decls.map(({ name }) => name), UNDECLARED_OPERATION),
    target: fc.constantFrom<EntityKey | ComponentKey>(...targets.map(({ key }) => key), unheld),
  });
  const matched = decls.flatMap((decl) =>
    targets
      .filter(({ kind }) => kind === decl.targetKind)
      .map(({ key }) => ({ operation: decl.name, target: key })),
  );
  const pair =
    matched.length === 0
      ? any
      : fc.oneof(
          { arbitrary: fc.constantFrom(...matched), weight: 3 },
          { arbitrary: any, weight: 1 },
        );
  const body = fc
    .record({ pair, confirmed: fc.boolean() })
    .map(
      ({ pair: { operation, target }, confirmed }): OperationRequestBody =>
        confirmed ? { target, operation, confirmed: true } : { target, operation },
    );
  return fc.array(fc.record({ session: fc.nat({ max: SESSIONS.length - 1 }), body }), {
    minLength: 1,
    maxLength: 12,
  });
}

const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  "Authentication",
  "Authorization",
  "Not_Found",
  "Conflict",
  "Rate_Limited",
  "Timeout",
  "Provider_Error",
];

/** The Cloud_Adapter's answer to one submission. */
type Answer =
  | { readonly submit: "failed"; readonly category: ErrorCategory }
  | {
      readonly submit: "accepted";
      readonly requestId: string | undefined;
      readonly completion: "completed" | "accepted" | "failed" | "never";
      readonly category: ErrorCategory;
    };

const arbAnswer: fc.Arbitrary<Answer> = fc.oneof(
  {
    weight: 1,
    arbitrary: fc.record({
      submit: fc.constant("failed" as const),
      category: fc.constantFrom(...ERROR_CATEGORIES),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      submit: fc.constant("accepted" as const),
      requestId: fc.option(fc.constantFrom("req-1", "req-2"), { nil: undefined }),
      completion: fc.constantFrom(
        "completed" as const,
        "accepted" as const,
        "failed" as const,
        "never" as const,
      ),
      category: fc.constantFrom(...ERROR_CATEGORIES),
    }),
  },
);

/**
 * The Inventory with the state field of each accepted Operation's target at the Operation's
 * expected result, as the provider reports it once the Operation has taken effect.
 */
function withExpectedResults(
  inventory: Inventory,
  outcomes: readonly OperationRequestOutcome[],
  decls: ReadonlyMap<OperationName, OperationDecl>,
): Inventory {
  const results = new Map<string, FieldValues>();
  for (const outcome of outcomes) {
    if (outcome.outcome !== "accepted") continue;
    const decl = decls.get(outcome.operation.operation);
    if (decl === undefined) continue;
    const key = outcome.operation.target.key;
    results.set(key, {
      ...results.get(key),
      [decl.validity.stateField]: decl.validity.expectedResult,
    });
  }
  return {
    ...inventory,
    entities: inventory.entities.map((entity) => {
      const fields = results.get(entity.key);
      return fields === undefined ? entity : { ...entity, fields: { ...entity.fields, ...fields } };
    }),
    components: inventory.components.map((component) => {
      const fields = results.get(component.key);
      return fields === undefined
        ? component
        : { ...component, fields: { ...component.fields, ...fields } };
    }),
  };
}

function submitResultOf(answer: Answer): SubmitResult {
  if (answer.submit === "failed") {
    return { outcome: "failed", category: answer.category, message: "refused by the provider" };
  }
  const completion: Promise<CompletionReport> =
    answer.completion === "never"
      ? new Promise<CompletionReport>(() => {})
      : Promise.resolve(
          answer.completion === "failed"
            ? { outcome: "failed", category: answer.category, message: "failed at the provider" }
            : { outcome: answer.completion },
        );
  return {
    outcome: "accepted",
    ...(answer.requestId === undefined ? {} : { requestId: answer.requestId }),
    completion,
  };
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface DisableCase {
  readonly raw: RawConnectionCase;
  /** The report normalized with every module enabled, from which the other inputs are drawn. */
  readonly full: Inventory;
  readonly options: LayoutOptions;
  readonly previousLayout: Layout;
  readonly layoutDefinitions: readonly LayoutDefinition[];
  readonly configuredRules: readonly ConfiguredHealthRule[];
  readonly requests: readonly Request[];
  readonly answers: readonly Answer[];
  /** Whether a later full read reports the expected result of every accepted Operation. */
  readonly reportsResults: boolean;
  /** Property 33's whole `mapLayout` input with every module enabled. */
  readonly layoutCase: LayoutInputCase;
}

const arbDisableCase: fc.Arbitrary<DisableCase> = fc
  .record({
    raw: arbRawInventory({ registry: ALL_MODULES, minConnections: 1, maxConnections: 1 }).map(
      ({ connections }) => {
        const [connection] = connections;
        if (connection === undefined) {
          throw new Error("arbRawInventory gives at least one Cloud_Connection");
        }
        return connection;
      },
    ),
    options: arbLayoutOptions(ALL_MODULES),
    configuredRules: arbConfiguredHealthRulesFor(ALL_MODULES),
    fromMapper: fc.boolean(),
  })
  .chain(({ raw, options, configuredRules, fromMapper }) => {
    const full = normalizeConnection(ALL_MODULES, raw).inventory;
    const mapped = mapLayout({
      inventory: full,
      layoutDefinitions: [],
      previousLayout: emptyLayout(),
      options,
      declarations: ALL_MODULES.declarations,
      hostsAbsent: false,
    }).layout;
    return fc
      .record({
        previousLayout: fc.oneof(
          { arbitrary: fc.constant(emptyLayout()), weight: 1 },
          {
            arbitrary: arbHandBuiltLayout({ inventory: full, registry: ALL_MODULES, options }),
            weight: 2,
          },
          { arbitrary: fc.constant(mapped), weight: 2 },
        ),
        definition: fc.option(
          arbLayoutDefinition({ inventory: full, registry: ALL_MODULES, options }),
          { nil: undefined, freq: 3 },
        ),
        requests: arbRequests(full),
        answers: fc.array(arbAnswer, { minLength: 1, maxLength: 6 }),
        reportsResults: fc.boolean(),
        layoutCase: arbLayoutInput(
          fromMapper ? { registry: ALL_MODULES, mapper: mapLayout } : { registry: ALL_MODULES },
        ),
      })
      .map(
        ({
          previousLayout,
          definition,
          requests,
          answers,
          reportsResults,
          layoutCase,
        }): DisableCase => ({
          raw,
          full,
          options,
          previousLayout,
          layoutDefinitions: layoutDefinitionsOf(definition?.layoutDefinition),
          configuredRules,
          requests,
          answers,
          reportsResults,
          layoutCase,
        }),
      );
  });

// ---------------------------------------------------------------------------------------------
// One Rackwalk
// ---------------------------------------------------------------------------------------------

const CONNECTION_NAME = "Lab";
const REFRESH_INTERVAL_MS = 30_000;
const OPERATION_TIMEOUT_MS = 60_000;

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const flushAll = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await flush();
};

/** What one Rackwalk gives for the case's inputs (file header). */
interface RunOutput {
  readonly refreshed: {
    readonly layout: Layout;
    readonly health: unknown;
    readonly problems: unknown;
    readonly superseded: unknown;
  };
  readonly hallData: {
    readonly list: unknown;
    readonly extensions: unknown;
    readonly halls: unknown;
  };
  readonly operations: {
    readonly outcomes: readonly OperationRequestOutcome[];
    readonly sessions: readonly unknown[];
    readonly messages: readonly {
      readonly key: SessionKey;
      readonly message: OperationUpdateMessage;
    }[];
  };
}

async function runRackwalk(registry: ExtensionRegistry, c: DisableCase): Promise<RunOutput> {
  const { raw } = c;
  const capabilitySet = reportedCapabilitySet(registry, raw.capabilitySet);
  const normalized = normalize({
    raw: raw.raw,
    topology: raw.topology,
    registry,
    capabilitySet,
    connectionId: raw.connectionId,
    receivedAt: raw.receivedAt,
  });
  const initial = createWorldState({
    connectionId: raw.connectionId,
    connectionName: CONNECTION_NAME,
    settings: {
      registry,
      layoutOptions: c.options,
      layoutDefinitions: c.layoutDefinitions,
      configuredRules: c.configuredRules,
    },
    capabilitySet,
    refreshInterval: REFRESH_INTERVAL_MS,
    storedLayout: c.previousLayout,
  });
  const state = applyRefresh(
    initial,
    {
      inventory: normalized.inventory,
      order: raw.raw.order,
      problems: normalized.problems,
      incompleteData: normalized.incompleteData,
    },
    raw.receivedAt,
  );

  // The Operation requests, in order, against the refreshed state.
  const time = new FakeTime(raw.receivedAt + 1_000);
  let onStep: ((connectionId: ConnectionId, state: WorldState) => void) | undefined;
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: () => {},
    onStep: (connectionId, current) => onStep?.(connectionId, current),
  });
  sync.addConnection(state, {
    readOne: () => Promise.resolve({ outcome: "provider-error", problem: "no reads" }),
  });
  const credentials = new CloudCredentials({ token: "token" });
  const messages: { key: SessionKey; message: OperationUpdateMessage }[] = [];
  let nextId = 0;
  let nextAnswer = 0;
  const service = new OperationService({
    clock: time,
    timers: time,
    registry,
    stateSync: sync,
    storage: {
      saveActiveOperation: () => {},
      deleteActiveOperation: () => {},
      loadActiveOperations: () => [],
    },
    vault: { credentialsFor: (key) => (key === WITHOUT_IDENTITY ? undefined : credentials) },
    adapterOf: () => ({
      operations: {
        submit: () => {
          const answer = c.answers[nextAnswer++ % c.answers.length];
          if (answer === undefined) throw new Error("no answer");
          return Promise.resolve(submitResultOf(answer));
        },
        checkPermissions: () => Promise.resolve(new Map()),
      },
    }),
    sessionClients: { send: (key, message) => messages.push({ key, message }) },
    operationTimeoutMs: OPERATION_TIMEOUT_MS,
    newId: () => `op-${String(++nextId).padStart(4, "0")}` as OperationId,
  });
  onStep = (connectionId, current) => service.onStep(connectionId, current);
  const outcomes = c.requests.map(({ session, body }) => {
    const caller = SESSIONS[session];
    if (caller === undefined) throw new Error("no session");
    return service.request(caller, body);
  });
  await flushAll();
  time.advance(NO_RESPONSE_MS);
  await flushAll();
  if (c.reportsResults) {
    // The provider's next full read reports the expected result of every accepted Operation.
    sync.applyFullRefresh(raw.connectionId, {
      inventory: withExpectedResults(state.inventory, outcomes, operationDeclsOf(registry)),
      order: { ...raw.raw.order, value: raw.raw.order.value + 1 },
    });
    await flushAll();
  }
  time.advance(OPERATION_TIMEOUT_MS + 1);
  await flushAll();
  time.advance(TIMEOUT_READ_GRACE_MS + 1);
  await flushAll();
  const sessions = SESSIONS.map(({ key }) => service.sessionOperations(key));

  // The hall data after the requests, with the active Operations.
  const current = sync.state(raw.connectionId) ?? state;
  const hallData = {
    list: dataHallSummaries([current]),
    extensions: registry.publicParts(),
    halls: current.layout.dataHalls.map(({ id }) => layoutAndStateOf(current, id)),
  };
  service.close();

  return {
    refreshed: {
      layout: state.layout,
      health: state.health,
      problems: recordedProblems(state),
      superseded: normalized.superseded,
    },
    hallData,
    operations: { outcomes, sessions, messages },
  };
}

// ---------------------------------------------------------------------------------------------
// Coverage helpers
// ---------------------------------------------------------------------------------------------

function holdsNetworkItems(inventory: Inventory): boolean {
  return [...inventory.entities, ...inventory.components, ...inventory.links].some(({ kind }) =>
    NETWORK_KIND_NAMES.has(kind),
  );
}

function holdsNetworkRacks(layout: Layout): boolean {
  return layout.dataHalls.some(({ rows }) =>
    rows.some(({ racks }) => racks.some(({ rackKind }) => rackKind === NETWORK_KINDS.networkRack)),
  );
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: network-topology, Property 11: Disabling the Network_Extension equals a core-only Rackwalk", () => {
  it("gives the Layout, Health_States, hall data, request outcomes, and Operation_Statuses of the core-only Rackwalk with the Network_Extension disabled", async () => {
    const seen = {
      networkItems: 0,
      networkRacksPrevious: 0,
      networkRacksMapped: 0,
      networkEntries: 0,
      networkRequests: 0,
      halls: 0,
      accepted: 0,
      rejected: 0,
      notFound: 0,
      statuses: new Set<string>(),
    };
    await fc.assert(
      fc.asyncProperty(arbDisableCase, async (c) => {
        const disabled = await runRackwalk(NETWORK_DISABLED, c);
        const core = await runRackwalk(CORE_ONLY, c);

        expect(disabled.refreshed.layout, "the Layout").toStrictEqual(core.refreshed.layout);
        expect(disabled.refreshed.health, "the Health_States").toStrictEqual(core.refreshed.health);
        expect(disabled.refreshed.problems, "the recorded problems").toStrictEqual(
          core.refreshed.problems,
        );
        expect(disabled.refreshed.superseded, "the superseded items").toStrictEqual(
          core.refreshed.superseded,
        );
        expect(disabled.hallData, "the hall data").toStrictEqual(core.hallData);
        expect(disabled.operations.outcomes, "the request outcomes").toStrictEqual(
          core.operations.outcomes,
        );
        expect(disabled.operations.sessions, "the Sessions' Operations").toStrictEqual(
          core.operations.sessions,
        );
        expect(disabled.operations.messages, "the Operation updates").toStrictEqual(
          core.operations.messages,
        );

        // Property 33's whole mapping input with every module enabled.
        const { input } = c.layoutCase;
        expect(
          mapLayout({ ...input, declarations: NETWORK_DISABLED.declarations }),
          "the mapping of the Property 33 input",
        ).toStrictEqual(mapLayout({ ...input, declarations: CORE_ONLY.declarations }));

        // Coverage of what the Network_Extension would have shown.
        if (holdsNetworkItems(c.full)) seen.networkItems += 1;
        if (holdsNetworkRacks(c.previousLayout)) seen.networkRacksPrevious += 1;
        if (holdsNetworkRacks(input.previousLayout)) seen.networkRacksMapped += 1;
        const switches = new Set<string>(
          c.full.entities.filter(({ kind }) => kind === NETWORK_KINDS.switch).map(({ key }) => key),
        );
        const definition = c.layoutDefinitions[0];
        if (
          definition?.entries.some(({ providerId }) =>
            switches.has(entityKey(c.raw.connectionId, providerId)),
          ) === true
        ) {
          seen.networkEntries += 1;
        }
        const networkKeys = new Set<string>(
          [...c.full.entities, ...c.full.components]
            .filter(({ kind }) => NETWORK_KIND_NAMES.has(kind))
            .map(({ key }) => key),
        );
        if (
          c.requests.some(
            ({ body }) =>
              NETWORK_OPERATION_NAMES.has(body.operation) || networkKeys.has(body.target),
          )
        ) {
          seen.networkRequests += 1;
        }
        if (core.refreshed.layout.dataHalls.some(({ rows }) => rows.length > 0)) seen.halls += 1;
        for (const outcome of core.operations.outcomes) {
          if (outcome.outcome === "accepted") seen.accepted += 1;
          if (outcome.outcome === "rejected") seen.rejected += 1;
          if (outcome.outcome === "not-found") seen.notFound += 1;
        }
        for (const { message } of core.operations.messages) {
          seen.statuses.add(message.operation.status);
        }
      }),
    );
    // The inputs hold network items, Racks, entries, and requests, and the requests reach every
    // outcome and Operation_Status.
    expect(seen.networkItems).toBeGreaterThan(0);
    expect(seen.networkRacksPrevious).toBeGreaterThan(0);
    expect(seen.networkRacksMapped).toBeGreaterThan(0);
    expect(seen.networkEntries).toBeGreaterThan(0);
    expect(seen.networkRequests).toBeGreaterThan(0);
    expect(seen.halls).toBeGreaterThan(0);
    expect(seen.accepted).toBeGreaterThan(0);
    expect(seen.rejected).toBeGreaterThan(0);
    expect(seen.notFound).toBeGreaterThan(0);
    expect([...seen.statuses].sort()).toStrictEqual([
      "Failed",
      "In_Progress",
      "Submitted",
      "Succeeded",
      "Timed_Out",
    ]);
  });
});
