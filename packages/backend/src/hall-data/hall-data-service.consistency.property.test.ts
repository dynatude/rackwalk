// Feature: hall-model, Property 34: Hall-data reference consistency.
// For all WorldStates, the assembled Layout-and-state response is internally consistent: every
// placement's entity is present, every VM is the holder of at most one Hosting_Association entry
// in `associations`, whose other end is a Host, every Component's entity key resolves, every
// Link's two endpoint keys resolve to Components of the same Data_Hall, every `associations` entry
// is a relationship of a pair Association_Kind with both ends in the WorldState and at least one
// end in the Data_Hall, and every item carries a Health_State.
//
// **Validates: Requirements 8.2, 8.3, 8.4, 8.5, 8.6, 8.19, 8.20, 8.21, 8.22**
//
// The WorldStates come from the State_Sync reducers, as the running backend builds them. Each case
// draws an `arbChangeEventSequence` case (with the fixture registry, or with a registry of
// `arbInventoryRegistry`: the Compute_Extension alone, a generated declaration set, or no
// Extension), a stored Layout, a prefix of the delivered steps, and one of three histories:
// - `refreshed`: a full refresh of `initial`, then the steps;
// - `stored-then-refresh`: a WorldState that carries the stored Layout, a full refresh of
//   `initial`, then the steps, so the stored Layout is the Previous_Layout of the first mapping;
// - `before-refresh`: a WorldState that carries the stored Layout and receives the steps with no
//   full refresh at all, as after a restart whose first refresh has not come back yet.
// The stored Layout is empty, the Layout that a full refresh of `initial` or of `final` maps, or a
// hand-built Layout for `initial`. The steps are shuffled, so the states hold relationships whose
// other end has not arrived yet, removals, and pair relationships across Data_Halls; the
// Inventories hold Cloud_Connections without Hosts (`hostsAbsent`), Group_Entities without
// Equipment, and the fixture Extension's kinds.
//
// Placements before a full refresh (Req 8.2). Each Equipment item represents an entity of the
// Inventory, so the response gives the placement of an Equipment item only together with its
// entity. The stored Layout is never served: it is the Previous_Layout of the mapping only
// (Req 3.19, 3.20), and the WorldState's Layout is what `recompute` maps from the current
// Inventory, empty until the first `recompute`. So the property holds for every WorldState, also
// before a full refresh, and the test checks it there too, including states whose stored Layout
// places entities that the Inventory does not hold.
//
// The checks live in `test/support/hall-data-checks.ts`, which the end-to-end integration test
// (`src/backend.integration.test.ts`) shares. For every Data_Hall of each state's Layout, the test
// checks every clause of the property, plus:
// the Layout part is the state's Layout of the Data_Hall; the entities, Components, and Links are
// exactly those of the Inventory that lie in the Data_Hall, each as the wire carries it (without
// `pairAssociations`); `associations` is exactly the set of pair relationships of the state with
// both ends held and an end in the Data_Hall, each once, in code-unit order of their identities,
// and names every Equipment item by its entity's key, because every end resolves to an entity,
// Component, or Link that the state holds; memberships travel only as each member's
// `groupEntities`, never as an `associations` entry; every Health_State is the state's; and the
// Capability_Set and the Cloud_Connection_Status are the state's.
import { COMPUTE_KINDS, type ItemKey, isVm, type Layout } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbChangeEventSequence,
  type ChangeEventSequenceCase,
} from "../../test/support/arb/change-events.js";
import { arbInventoryRegistry } from "../../test/support/arb/inventory.js";
import { arbHandBuiltLayout, emptyLayout } from "../../test/support/arb/layout.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { checkState, indexState, placementsOf } from "../../test/support/hall-data-checks.js";
import {
  applyStep,
  initialStateOf,
  orderIn,
  worldOfSequence,
} from "../../test/support/sync-sequence.js";
import { applyRefresh } from "../sync/apply-refresh.js";
import { createWorldState, type WorldState } from "../sync/world-state.js";
import { layoutAndStateOf } from "./hall-data-service.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/** The one computation time of every step and refresh. */
const NOW = 1_950_000_000_000;

const HISTORIES = ["refreshed", "stored-then-refresh", "before-refresh"] as const;
type History = (typeof HISTORIES)[number];

const STORED_SOURCES = ["empty", "mapped-initial", "mapped-final", "hand-built"] as const;
type StoredSource = (typeof STORED_SOURCES)[number];

interface ConsistencyCase {
  readonly sequence: ChangeEventSequenceCase;
  readonly history: History;
  readonly storedSource: StoredSource;
  /** The stored Layout that the `stored-then-refresh` and `before-refresh` states carry. */
  readonly stored: Layout;
  /** How many of the delivered steps are applied. */
  readonly stepCount: number;
}

const arbSequence: fc.Arbitrary<ChangeEventSequenceCase> = fc.oneof(
  { arbitrary: arbChangeEventSequence(), weight: 3 },
  {
    arbitrary: arbInventoryRegistry.chain((registry) => arbChangeEventSequence({ registry })),
    weight: 2,
  },
);

function storedLayoutArb(
  sequence: ChangeEventSequenceCase,
  source: StoredSource,
): fc.Arbitrary<Layout> {
  switch (source) {
    case "empty":
      return fc.constant(emptyLayout());
    case "mapped-initial":
      return fc.constant(initialStateOf(sequence, NOW).layout);
    case "mapped-final":
      return fc.constant(
        applyRefresh(
          worldOfSequence(sequence),
          { inventory: sequence.final, order: orderIn(sequence, sequence.baselineOrder) },
          NOW,
        ).layout,
      );
    case "hand-built": {
      const world = worldOfSequence(sequence);
      return arbHandBuiltLayout({
        inventory: sequence.initial,
        registry: sequence.registry,
        options: world.settings.layoutOptions,
      });
    }
  }
}

const arbCase: fc.Arbitrary<ConsistencyCase> = arbSequence.chain((sequence) =>
  fc
    .record({
      history: fc.constantFrom(...HISTORIES),
      storedSource: fc.constantFrom(...STORED_SOURCES),
      stepCount: fc.integer({ min: 0, max: sequence.steps.length }),
    })
    .chain(({ history, storedSource, stepCount }) =>
      storedLayoutArb(sequence, storedSource).map(
        (stored): ConsistencyCase => ({ sequence, history, storedSource, stored, stepCount }),
      ),
    ),
);

/** The WorldState of the case: its history, then its prefix of the delivered steps. */
function stateOf(c: ConsistencyCase): WorldState {
  const { sequence } = c;
  let state: WorldState;
  if (c.history === "refreshed") {
    state = initialStateOf(sequence, NOW);
  } else {
    const world = worldOfSequence(sequence);
    state = createWorldState({
      connectionId: sequence.connectionId,
      settings: world.settings,
      capabilitySet: sequence.capabilitySet,
      refreshInterval: world.connectionStatus.refreshInterval,
      storedLayout: c.stored,
    });
    if (c.history === "stored-then-refresh") {
      state = applyRefresh(
        state,
        { inventory: sequence.initial, order: orderIn(sequence, sequence.baselineOrder) },
        NOW,
      );
    }
  }
  for (const step of sequence.steps.slice(0, c.stepCount)) {
    state = applyStep(state, step, NOW);
  }
  return state;
}

// ---------------------------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------------------------

const FIXTURE_KIND_NAMES = new Set<string>(Object.values(FIXTURE_KINDS));

function labelsOf(c: ConsistencyCase, state: WorldState): Set<string> {
  const labels = new Set<string>([c.history]);
  const index = indexState(state);
  if (state.layout.dataHalls.length > 0) {
    labels.add(`${c.history}-served`);
  }
  if (state.hostsAbsent) {
    labels.add("hosts-absent");
  }
  for (const step of c.sequence.steps.slice(0, c.stepCount)) {
    if (step.labels.includes("entity-removal") || step.labels.includes("component-removal")) {
      labels.add("removal-applied");
    }
  }
  if (c.history !== "refreshed" && state.layout.dataHalls.length > 0) {
    const stored = c.stored.dataHalls.flatMap(placementsOf);
    if (stored.some(({ entityKey }) => !index.entities.has(entityKey))) {
      labels.add("stored-placement-of-absent-entity");
    }
  }
  const groupKeys = new Set<ItemKey>();
  for (const item of [
    ...index.entities.values(),
    ...index.components.values(),
    ...index.links.values(),
  ]) {
    for (const group of item.groupEntities ?? []) {
      groupKeys.add(group);
      labels.add("membership");
    }
  }
  for (const holder of [...index.entities.values(), ...index.components.values()]) {
    for (const otherEnds of Object.values(holder.pairAssociations ?? {})) {
      if (otherEnds.some((key) => !index.held.has(key))) {
        labels.add("relationship-naming-absent-key");
      }
    }
  }
  for (const hall of state.layout.dataHalls) {
    const response = layoutAndStateOf(state, hall.id);
    if (response === undefined) {
      continue;
    }
    const inHall = new Set<ItemKey>([
      ...response.entities.map(({ key }) => key),
      ...response.components.map(({ key }) => key),
      ...response.links.map(({ key }) => key),
    ]);
    const placed = new Set<ItemKey>(placementsOf(hall).map(({ entityKey }) => entityKey));
    for (const entity of response.entities) {
      if (groupKeys.has(entity.key) && !placed.has(entity.key)) {
        labels.add("group-entity-without-equipment");
      }
      if (FIXTURE_KIND_NAMES.has(entity.kind)) {
        labels.add("fixture-kind");
      }
      if (
        isVm(entity) &&
        !response.associations.some(
          (rel) =>
            rel.associationKind === COMPUTE_KINDS.hostingAssociation && rel.keys[0] === entity.key,
        )
      ) {
        labels.add("vm-without-host");
      }
    }
    if (response.components.length > 0) {
      labels.add("component");
    }
    if (response.links.length > 0) {
      labels.add("link");
    }
    for (const rel of response.associations) {
      if (rel.associationKind === COMPUTE_KINDS.hostingAssociation) {
        labels.add("hosting-association");
      } else {
        labels.add("extension-pair-association");
      }
      if (!inHall.has(rel.keys[0]) || !inHall.has(rel.keys[1])) {
        labels.add("cross-hall-association");
      }
    }
  }
  return labels;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** Each case applies up to about twenty steps, each of which maps and computes health again. */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 34: Hall-data reference consistency", () => {
  it(
    "serves for every Data_Hall of every WorldState a Layout and state whose references all resolve",
    () => {
      fc.assert(
        fc.property(arbCase, (c) => {
          checkState(stateOf(c));
        }),
        { numRuns: 100 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates every history, stored placements of absent entities, cross-hall and dangling relationships, Hosts-absent, Group_Entities, and fixture kinds",
    () => {
      const seen = new Set<string>();
      for (const c of fc.sample(arbCase, { numRuns: 200, seed: 34_034 })) {
        for (const label of labelsOf(c, stateOf(c))) {
          seen.add(label);
        }
      }
      const required = [
        "refreshed-served",
        "stored-then-refresh-served",
        "before-refresh",
        "before-refresh-served",
        "stored-placement-of-absent-entity",
        "removal-applied",
        "hosts-absent",
        "membership",
        "relationship-naming-absent-key",
        "group-entity-without-equipment",
        "fixture-kind",
        "vm-without-host",
        "component",
        "link",
        "hosting-association",
        "extension-pair-association",
        "cross-hall-association",
      ];
      for (const label of required) {
        expect(seen, label).toContain(label);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
