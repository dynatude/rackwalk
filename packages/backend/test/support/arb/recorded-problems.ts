// fast-check arbitraries for the records collector (administration tasks.md, task 10.10; design.md,
// design choice 15 and Property 18; Req 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13).
//
// `arbRecordedProblems` gives the problems that the running components hold across several
// Cloud_Connections, from every source that `collectRecords` reads:
// - the Inventory_Service's `recordedProblems`: authentication and Secret_Reference errors,
//   `incomplete-data` records, skipped Components, Links, memberships, pair relationships, and
//   duplicate provider identifiers, and superseded Topology_Definition entries;
// - the WorldState's unmatched Health_Signal values and skipped and unmatched Layout_Definition
//   entries, for the Cloud_Connections that have a WorldState. Each WorldState also carries copies
//   of the Inventory_Service's problems, as the real one does, which the collector must not read
//   again;
// - the stored-Layout problems, also of Cloud_Connections that are no longer listed, interleaved
//   across Cloud_Connections in one list;
// - the State_Sync's own problems.
//
// Every problem names its own Cloud_Connection and has a problem text that no other problem has,
// so a test can compare records as multisets. Each Cloud_Connection carries a credential value,
// starting with `CREDENTIAL_MARKER`, that no generated problem holds; the collector is given the
// connections with it, so a test can check that no record carries it. The listed Cloud_Connections
// name one identifier twice at times.
import type {
  ConnectionId,
  ItemKey,
  KindName,
  LayoutDefinitionEntry,
  LayoutEntrySkipped,
  LayoutIdentifierUnmatched,
  ProviderId,
  RecordedProblem,
  SecretReference,
  UnmatchedHealthSignals,
} from "@rackwalk/contract";
import fc from "fast-check";
import type { RecordSources, RecordsWorldState } from "../../../src/administration/records.js";
import { componentKey, dataHallId, entityKey, linkKey } from "../../../src/core/keys.js";
import type { StoredLayoutProblem } from "../../../src/storage/storage.js";
import type { StateSyncProblem } from "../../../src/sync/state-sync.js";

/** The prefix of every generated credential value; no generated problem text or key holds it. */
export const CREDENTIAL_MARKER = "CREDENTIAL::";

/** A WorldState with the copies of the Inventory_Service's problems that the real one carries. */
export type RecordsWorld = RecordsWorldState & {
  readonly problems: RecordsWorldState["problems"] & {
    readonly connectionErrors: readonly RecordedProblem[];
  };
};

/** The problems that the running components hold for one Cloud_Connection. */
export interface ConnectionProblems {
  readonly id: ConnectionId;
  readonly name: string;
  readonly credential: string;
  /** Listed in the configured and saved Cloud_Connections; else only stored-Layout problems remain. */
  readonly listed: boolean;
  readonly inventory: readonly RecordedProblem[];
  /** Undefined where the Cloud_Connection has no WorldState yet. */
  readonly state: RecordsWorld | undefined;
  readonly stateSync: readonly StateSyncProblem[];
  readonly storedLayout: readonly StoredLayoutProblem[];
}

export interface RecordedProblemsCase {
  readonly connections: readonly ConnectionProblems[];
  /** The listed Cloud_Connections in the order the collector is given them, one repeated at times. */
  readonly listedOrder: readonly ConnectionId[];
  /** Every stored-Layout problem, interleaved across Cloud_Connections. */
  readonly storedLayoutProblems: readonly StoredLayoutProblem[];
}

// ---------------------------------------------------------------------------------------------
// One problem of each kind
// ---------------------------------------------------------------------------------------------

const arbName = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,7}$/);
const arbProviderId = arbName.map((name) => name as ProviderId);
const arbKind = fc.constantFrom(
  "vm",
  "host",
  "switch",
  "network-port",
  "generic",
) as fc.Arbitrary<KindName>;
const arbRegion = fc.constantFrom("eu-west-1", "us-east-1", "ap-south-2");
const arbText = fc.constantFrom("first", "second", "third");

function arbEntityKey(c: ConnectionId) {
  return arbProviderId.map((id) => entityKey(c, id));
}
function arbComponentKey(c: ConnectionId) {
  return arbProviderId.map((id) => componentKey(c, id));
}
function arbLinkKey(c: ConnectionId) {
  return arbProviderId.map((id) => linkKey(c, id));
}
function arbItemKey(c: ConnectionId): fc.Arbitrary<ItemKey> {
  return fc.oneof(arbEntityKey(c), arbComponentKey(c), arbLinkKey(c));
}
function arbDataHall(c: ConnectionId) {
  return arbRegion.map((region) => dataHallId(c, region));
}

const arbEntry: fc.Arbitrary<LayoutDefinitionEntry> = fc.record({
  providerId: arbProviderId,
  equipmentKind: fc.constantFrom(
    "vm-server",
    "host-server",
    "switch-equipment",
  ) as fc.Arbitrary<KindName>,
  rowPosition: fc.integer({ min: 1, max: 60 }),
  rackPosition: fc.integer({ min: 1, max: 50 }),
  firstSlot: fc.integer({ min: 1, max: 60 }),
});

/** The problems that the Inventory_Service holds (Req 1.11, 1.13, 1.15, 1.18, 5.13). */
function arbInventoryProblem(c: ConnectionId): fc.Arbitrary<RecordedProblem> {
  const base = { connectionId: fc.constant(c), problem: arbText };
  return fc.oneof(
    fc.record({
      ...base,
      kind: fc.constant("connection-error" as const),
      cause: fc.constant("authentication" as const),
    }),
    fc.record({
      ...base,
      kind: fc.constant("connection-error" as const),
      cause: fc.constant("secret-reference" as const),
      secretReference: fc.oneof(
        arbName.map(
          (name): SecretReference => ({
            env: `RACKWALK_${name.toUpperCase().replaceAll("-", "_")}`,
          }),
        ),
        arbName.map((name): SecretReference => ({ store: `rackwalk/${name}` })),
      ),
    }),
    fc.record(
      {
        ...base,
        kind: fc.constant("incomplete-data" as const),
        itemKind: arbKind,
        region: arbRegion,
      },
      { requiredKeys: ["connectionId", "problem", "kind"] },
    ),
    fc.record({
      ...base,
      kind: fc.constant("component-skipped" as const),
      componentKey: arbComponentKey(c),
      componentKind: arbKind,
      entityKeys: fc.array(arbEntityKey(c), { maxLength: 2 }),
      reason: fc.constantFrom(
        "no-entity" as const,
        "more-than-one-entity" as const,
        "equipment-kind-not-listed" as const,
      ),
    }),
    fc.record({
      ...base,
      kind: fc.constant("link-skipped" as const),
      linkKey: arbLinkKey(c),
      linkKind: arbKind,
      endpoints: fc.tuple(arbComponentKey(c), arbComponentKey(c)),
      reason: fc.constantFrom(
        "component-absent" as const,
        "component-kind-not-listed" as const,
        "self-connection" as const,
        "different-data-halls" as const,
      ),
    }),
    fc.record({
      ...base,
      kind: fc.constant("membership-skipped" as const),
      memberKey: arbItemKey(c),
      groupEntityKey: arbEntityKey(c),
      reason: fc.constantFrom(
        "member-absent" as const,
        "member-kind-not-allowed" as const,
        "group-entity-absent" as const,
        "group-entity-kind-mismatch" as const,
      ),
    }),
    fc.record({
      ...base,
      kind: fc.constant("pair-association-skipped" as const),
      associationKind: arbKind,
      keys: fc.tuple(arbItemKey(c), arbItemKey(c)),
      reason: fc.constantFrom(
        "holder-absent" as const,
        "holder-kind-not-allowed" as const,
        "other-end-absent" as const,
        "other-end-kind-not-allowed" as const,
        "more-than-one-other-end" as const,
      ),
    }),
    fc.record({
      ...base,
      kind: fc.constant("duplicate-provider-id-skipped" as const),
      key: arbItemKey(c),
      providerId: arbProviderId,
      itemKind: arbKind,
    }),
    fc.record(
      {
        ...base,
        kind: fc.constant("topology-entry-superseded" as const),
        dataHall: arbDataHall(c),
        entryCategory: fc.constantFrom(
          "entity" as const,
          "component" as const,
          "link" as const,
          "membership" as const,
        ),
        key: arbItemKey(c),
        associationKind: arbKind,
        groupEntityKey: arbEntityKey(c),
      },
      { requiredKeys: ["connectionId", "problem", "kind", "dataHall", "entryCategory", "key"] },
    ),
  );
}

/** The unmatched Health_Signal values that the WorldState holds (Req 1.14). */
function arbUnmatched(c: ConnectionId): fc.Arbitrary<UnmatchedHealthSignals> {
  return fc.record({
    connectionId: fc.constant(c),
    problem: arbText,
    kind: fc.constant("unmatched-health-signals" as const),
    itemKey: arbItemKey(c),
    itemKind: arbKind,
    values: fc.array(
      fc.record({
        itemKey: arbItemKey(c),
        signal: arbName,
        value: fc.oneof(arbName, fc.integer(), fc.array(arbName, { maxLength: 2 })),
      }),
      { maxLength: 3 },
    ),
  });
}

/** The skipped and unmatched Layout_Definition entries that the WorldState holds (Req 3.15, 3.16, 3.25). */
function arbLayoutProblem(
  c: ConnectionId,
): fc.Arbitrary<LayoutEntrySkipped | LayoutIdentifierUnmatched> {
  return fc.oneof(
    fc.record({
      connectionId: fc.constant(c),
      problem: arbText,
      kind: fc.constant("layout-entry-skipped" as const),
      dataHall: arbDataHall(c),
      entityKey: arbEntityKey(c),
      entry: arbEntry,
      reason: fc.constantFrom(
        "row-outside-allowed-rows" as const,
        "rack-kind-mismatch" as const,
        "slots-beyond-rack" as const,
        "overlaps-other-entry" as const,
      ),
    }),
    fc.record({
      connectionId: fc.constant(c),
      problem: arbText,
      kind: fc.constant("layout-identifier-unmatched" as const),
      dataHall: arbDataHall(c),
      entry: arbEntry,
    }),
  );
}

function arbStoredLayoutProblem(c: ConnectionId): fc.Arbitrary<StoredLayoutProblem> {
  return fc.record({
    kind: fc.constant("stored-layout-unreadable" as const),
    connectionId: fc.constant(c),
    dataHall: arbDataHall(c),
    reason: fc.constantFrom(
      "schema-version-mismatch" as const,
      "unparsable-json" as const,
      "invalid-layout" as const,
    ),
    problem: arbText,
  });
}

const arbStep = fc.constantFrom(
  "full-refresh" as const,
  "change-events" as const,
  "read-result" as const,
  "status" as const,
  "recompute" as const,
  "definitions" as const,
  "rename" as const,
  "removal" as const,
);

function arbStateSyncProblem(c: ConnectionId): fc.Arbitrary<StateSyncProblem> {
  return fc.oneof(
    fc.record({
      kind: fc.constant("layout-not-stored" as const),
      connectionId: fc.constant(c),
      dataHall: arbDataHall(c),
      problem: arbText,
    }),
    fc.record({
      kind: fc.constant("step-failed" as const),
      connectionId: fc.constant(c),
      step: arbStep,
      problem: arbText,
    }),
    fc.record({
      kind: fc.constant("change-events-dropped" as const),
      connectionId: fc.constant(c),
      dropped: fc.integer({ min: 1, max: 10_000 }),
      problem: arbText,
    }),
    fc.record({
      kind: fc.constant("sink-failed" as const),
      connectionId: fc.constant(c),
      step: arbStep,
      problem: arbText,
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The problems of several Cloud_Connections
// ---------------------------------------------------------------------------------------------

const MAX = 5;

function arbConnectionProblems(id: ConnectionId): fc.Arbitrary<ConnectionProblems> {
  return fc
    .record({
      listed: fc.boolean(),
      name: arbName.map((name) => `Connection ${name}`),
      credential: fc
        .string({ minLength: 1, maxLength: 16 })
        .map((value) => `${CREDENTIAL_MARKER}${value}`),
      inventory: fc.array(arbInventoryProblem(id), { maxLength: MAX }),
      state: fc.option(
        fc.record({
          unmatched: fc.array(arbUnmatched(id), { maxLength: MAX }),
          layout: fc.array(arbLayoutProblem(id), { maxLength: MAX }),
        }),
        { nil: undefined },
      ),
      stateSync: fc.array(arbStateSyncProblem(id), { maxLength: MAX }),
      storedLayout: fc.array(arbStoredLayoutProblem(id), { maxLength: MAX }),
    })
    .map(({ listed, name, credential, inventory, state, stateSync, storedLayout }) => ({
      id,
      name,
      credential,
      listed,
      inventory,
      state:
        state === undefined
          ? undefined
          : {
              health: { unmatched: state.unmatched },
              problems: {
                layout: state.layout,
                connectionErrors: inventory.filter(
                  (problem) => problem.kind === "connection-error",
                ),
              },
            },
      stateSync,
      storedLayout,
    }));
}

/** Gives every problem a text that no other problem has, so records compare as multisets. */
function numbered(connections: ConnectionProblems[]): ConnectionProblems[] {
  let next = 0;
  const number = <T extends { problem: string }>(problem: T): T => {
    next += 1;
    return { ...problem, problem: `${problem.problem} problem #${next}` };
  };
  return connections.map((connection) => {
    const inventory = connection.inventory.map(number);
    return {
      ...connection,
      inventory,
      state:
        connection.state === undefined
          ? undefined
          : {
              health: { unmatched: connection.state.health.unmatched.map(number) },
              problems: {
                layout: connection.state.problems.layout.map(number),
                connectionErrors: inventory.filter(
                  (problem) => problem.kind === "connection-error",
                ),
              },
            },
      stateSync: connection.stateSync.map(number),
      storedLayout: connection.storedLayout.map(number),
    };
  });
}

/** The recorded problems of up to six Cloud_Connections, from every source (Property 18). */
export const arbRecordedProblems: fc.Arbitrary<RecordedProblemsCase> = fc
  .uniqueArray(arbName, { maxLength: 6 })
  .chain((names) =>
    fc.tuple(...names.map((name) => arbConnectionProblems(`conn-${name}` as ConnectionId))),
  )
  .map((connections) => numbered(connections))
  .chain((connections) => {
    const listed = connections.filter((connection) => connection.listed).map((c) => c.id);
    const stored = connections.flatMap((connection) => connection.storedLayout);
    return fc.record({
      connections: fc.constant(connections),
      listedOrder: fc
        .tuple(
          fc.shuffledSubarray(listed, { minLength: listed.length }),
          fc.option(fc.constantFrom(...(listed.length > 0 ? listed : ["" as ConnectionId])), {
            nil: undefined,
          }),
        )
        .map(([order, repeated]) =>
          repeated === undefined || listed.length === 0 ? order : [...order, repeated],
        ),
      storedLayoutProblems: fc.shuffledSubarray(stored, { minLength: stored.length }),
    });
  });

/**
 * The running components as `collectRecords` reads them, over a generated case. Each listed
 * Cloud_Connection is given with its credential value, which the collector must not copy.
 */
export function recordSourcesOf(testCase: RecordedProblemsCase): RecordSources {
  const byId = new Map(testCase.connections.map((connection) => [connection.id, connection]));
  const of = (id: ConnectionId): ConnectionProblems | undefined => byId.get(id);
  return {
    connections: testCase.listedOrder.map((id) => {
      const connection = of(id) as ConnectionProblems;
      return { id, name: connection.name, credential: connection.credential };
    }),
    inventory: { recordedProblems: (id) => of(id)?.inventory ?? [] },
    stateSync: {
      state: (id) => of(id)?.state,
      recordedProblems: (id) => of(id)?.stateSync ?? [],
    },
    storedLayoutProblems: testCase.storedLayoutProblems,
  };
}
