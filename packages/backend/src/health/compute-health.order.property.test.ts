// Feature: hall-model, Property 19: Health order independence.
// For all Inventories and Layouts, permuting the order in which the Health_Aggregator processes
// Components, Links, Equipment items, Racks, and Rows yields the same Health_State for every
// Equipment item, Rack, Row, and Data_Hall.
//
// **Validates: Requirements 4.8**
//
// Each case is an Inventory of the fixture registry or of any registry that `arbInventoryRegistry`
// gives, with its Health_Signals restamped inside and outside the Staleness_Threshold
// (`arbInventoryReceipts`), configured Health_Rules for the registry's kinds in random order
// (`arbConfiguredHealthRulesFor`), and a Layout: either the Layout that `mapLayout` maps for the
// Inventory, or the Previous_Layout of the case, which can place entities that the Inventory no
// longer holds and leave out entities that it holds.
//
// `computeHealth` runs on the case and on a copy whose lists are permuted: in the Inventory the
// Regions, Availability_Zones, entities, Components, Links, and each item's group-entity and
// pair-relationship lists, which also reorders the membership index that `computeHealth` builds;
// in the Layout the Data_Halls, Rows, Racks within each Row, and placements within each Rack. The
// two results must be equal, the reasons included: the aggregation breaks ties by a fixed rule
// (the entity before its Components, then the smaller key) and related inputs are sorted by key
// (compute-health.ts, inputs.ts), so the item named in `determinedBy` and the recorded inputs do
// not depend on the order either. The own Health_Signals of an item keep their order, because a
// reason repeats them in the order reported, and so do the enabled declarations, which Req 4.8
// does not name.
import type {
  Component,
  Entity,
  HealthEntry,
  Inventory,
  KindName,
  Layout,
  Link,
  PairAssociations,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbConfiguredHealthRulesFor,
  arbInventoryReceipts,
  type InventoryReceiptsCase,
} from "../../test/support/arb/health.js";
import {
  arbInventoryRegistry,
  FIXTURE_REGISTRY,
  TAPE_MAX,
  Tape,
} from "../../test/support/arb/inventory.js";
import { arbLayoutInput, placementsIn } from "../../test/support/arb/layout.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { mapLayout } from "../layout/map-layout.js";
import { type ComputeHealthInput, computeHealth, type HealthResult } from "./compute-health.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface OrderCase {
  readonly registry: ExtensionRegistry;
  /** Whether the Layout is the mapped one or the case's Previous_Layout. */
  readonly layoutSource: "mapped" | "previous";
  readonly input: ComputeHealthInput;
  readonly receipts: InventoryReceiptsCase;
  /** The choices of the permutations. */
  readonly order: readonly number[];
}

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 2 },
);

const arbOrderCase: fc.Arbitrary<OrderCase> = arbRegistry.chain((registry) =>
  fc
    .record({
      layoutCase: arbLayoutInput({ registry, mapper: mapLayout }),
      layoutSource: fc.constantFrom("mapped" as const, "previous" as const),
    })
    .chain(({ layoutCase, layoutSource }) => {
      const { input } = layoutCase;
      const layout: Layout =
        layoutSource === "mapped" ? mapLayout(input).layout : input.previousLayout;
      return fc
        .record({
          receipts: arbInventoryReceipts(input.inventory),
          configuredRules: arbConfiguredHealthRulesFor(registry),
          order: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 512, size: "max" }),
        })
        .map(
          ({ receipts, configuredRules, order }): OrderCase => ({
            registry,
            layoutSource,
            receipts,
            order,
            input: {
              inventory: receipts.inventory,
              layout,
              configuredRules,
              declarations: registry.declarations,
              now: receipts.clock.now,
              refreshIntervalMs: receipts.clock.refreshIntervalMs,
            },
          }),
        );
    }),
);

// ---------------------------------------------------------------------------------------------
// Permutations
// ---------------------------------------------------------------------------------------------

/** A permutation of the items that the tape chooses; an empty tape keeps the order. */
function permuted<T>(items: readonly T[], tape: Tape): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = index - tape.below(index + 1);
    const item = result[index] as T;
    result[index] = result[other] as T;
    result[other] = item;
  }
  return result;
}

function permutedPairs(pairs: PairAssociations, tape: Tape): PairAssociations {
  const result: PairAssociations = {};
  for (const [kind, keys] of Object.entries(pairs)) {
    result[kind as KindName] = permuted(keys, tape);
  }
  return result;
}

function permutedEntity(entity: Entity, tape: Tape): Entity {
  return {
    ...entity,
    ...(entity.groupEntities !== undefined
      ? { groupEntities: permuted(entity.groupEntities, tape) }
      : {}),
    ...(entity.pairAssociations !== undefined
      ? { pairAssociations: permutedPairs(entity.pairAssociations, tape) }
      : {}),
  };
}

function permutedComponent(component: Component, tape: Tape): Component {
  return {
    ...component,
    groupEntities: permuted(component.groupEntities, tape),
    ...(component.pairAssociations !== undefined
      ? { pairAssociations: permutedPairs(component.pairAssociations, tape) }
      : {}),
  };
}

function permutedLink(link: Link, tape: Tape): Link {
  return {
    ...link,
    ...(link.groupEntities !== undefined
      ? { groupEntities: permuted(link.groupEntities, tape) }
      : {}),
  };
}

function permutedInventory(inventory: Inventory, tape: Tape): Inventory {
  return {
    ...inventory,
    regions: permuted(inventory.regions, tape),
    availabilityZones: permuted(inventory.availabilityZones, tape),
    entities: permuted(inventory.entities, tape).map((entity) => permutedEntity(entity, tape)),
    components: permuted(inventory.components, tape).map((component) =>
      permutedComponent(component, tape),
    ),
    links: permuted(inventory.links, tape).map((link) => permutedLink(link, tape)),
  };
}

function permutedLayout(layout: Layout, tape: Tape): Layout {
  return {
    dataHalls: permuted(layout.dataHalls, tape).map((dataHall) => ({
      ...dataHall,
      rows: permuted(dataHall.rows, tape).map((row) => ({
        ...row,
        racks: permuted(row.racks, tape).map((rack) => ({
          ...rack,
          placements: permuted(rack.placements, tape),
        })),
      })),
    })),
  };
}

/** The input with every list of the Inventory and the Layout permuted. */
function permutedInput(input: ComputeHealthInput, order: readonly number[]): ComputeHealthInput {
  const tape = new Tape(order);
  return {
    ...input,
    inventory: permutedInventory(input.inventory, tape),
    layout: permutedLayout(input.layout, tape),
  };
}

// ---------------------------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------------------------

/** The entries of a map in ascending order of keys, so that maps compare whatever their insertion order. */
function sortedEntries<K extends string>(map: ReadonlyMap<K, HealthEntry>): [K, HealthEntry][] {
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function comparable(result: HealthResult) {
  return {
    items: sortedEntries(result.items),
    equipment: sortedEntries(result.equipment),
    racks: sortedEntries(result.racks),
    rows: sortedEntries(result.rows),
    dataHalls: sortedEntries(result.dataHalls),
    unmatched: result.unmatched,
  };
}

function hasState(map: ReadonlyMap<string, HealthEntry>, state: HealthEntry["state"]): boolean {
  return [...map.values()].some((entry) => entry.state === state);
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/** One case maps a Layout and computes health twice; `npm test` runs files in parallel. */
const TEST_TIMEOUT_MS = 60_000;

describe("Feature: hall-model, Property 19: Health order independence", () => {
  it(
    "gives every entity, Component, Link, Equipment item, Rack, Row, and Data_Hall the same Health_State and reason under a permutation of the Inventory's and the Layout's lists",
    () => {
      fc.assert(
        fc.property(arbOrderCase, ({ input, order }) => {
          const first = computeHealth(input);
          const shuffled = computeHealth(permutedInput(input, order));
          expect(comparable(shuffled)).toStrictEqual(comparable(first));
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates both Layout sources, other registries, Racks and Rows of every severe Health_State, ties among severe Equipment items, unmatched signals, and permutations that change the order",
    () => {
      const cases = fc.sample(arbOrderCase, { numRuns: 200, seed: 1_919 });
      const results = cases.map((c) => ({ c, result: computeHealth(c.input) }));
      const has = (test: (r: (typeof results)[number]) => boolean): boolean => results.some(test);

      for (const source of ["mapped", "previous"] as const) {
        expect(
          has(({ c }) => c.layoutSource === source && placementsIn(c.input.layout).length > 0),
        ).toBe(true);
      }
      expect(has(({ c }) => c.registry !== FIXTURE_REGISTRY)).toBe(true);
      for (const state of ["Critical", "Degraded", "Unknown", "Healthy"] as const) {
        expect(has(({ result }) => hasState(result.racks, state))).toBe(true);
        expect(has(({ result }) => hasState(result.rows, state))).toBe(true);
      }
      // A Rack with two Equipment items at its most severe state, so the tie-break decides the
      // reason.
      expect(
        has(({ c, result }) =>
          c.input.layout.dataHalls.some((hall) =>
            hall.rows.some((row) =>
              row.racks.some((rack) => {
                const rackState = result.racks.get(rack.id)?.state;
                const worst = rack.placements.filter(
                  ({ entityKey }) => result.equipment.get(entityKey)?.state === rackState,
                );
                return rackState !== "Healthy" && worst.length >= 2;
              }),
            ),
          ),
        ),
      ).toBe(true);
      // An Equipment item whose state a Component determined.
      expect(
        has(({ c, result }) =>
          c.input.inventory.components.some(
            ({ key, entityKey }) => result.equipment.get(entityKey)?.reason?.determinedBy === key,
          ),
        ),
      ).toBe(true);
      // An Equipment item whose entity the Inventory does not hold.
      expect(
        has(({ c }) => {
          const keys = new Set(c.input.inventory.entities.map(({ key }) => key));
          return placementsIn(c.input.layout).some(
            ({ placement }) => !keys.has(placement.entityKey),
          );
        }),
      ).toBe(true);
      expect(has(({ result }) => result.unmatched.length > 0)).toBe(true);

      const changed = (test: (input: ComputeHealthInput) => string[]): boolean =>
        cases.some(
          (c) => test(permutedInput(c.input, c.order)).join("\n") !== test(c.input).join("\n"),
        );
      expect(changed(({ inventory }) => inventory.components.map(({ key }) => key))).toBe(true);
      expect(changed(({ inventory }) => inventory.links.map(({ key }) => key))).toBe(true);
      expect(
        changed(({ layout }) =>
          placementsIn(layout).map(({ placement }) => placement.entityKey as string),
        ),
      ).toBe(true);
      expect(
        changed(({ layout }) =>
          layout.dataHalls.flatMap(({ rows }) =>
            rows.flatMap(({ racks }) => racks.map(({ id }) => id)),
          ),
        ),
      ).toBe(true);
      expect(
        changed(({ layout }) => layout.dataHalls.flatMap(({ rows }) => rows.map(({ id }) => id))),
      ).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );
});
