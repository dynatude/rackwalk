// Feature: hall-model, Property 11: Layout determinism.
// For all Inventories mapped twice with the same enabled Extension_Declarations, Layout_Definition,
// Previous_Layout, layout options, and `hostsAbsent` flag, the two produced Layouts are identical.
//
// **Validates: Requirements 3.11**
//
// Each case is one whole `mapLayout` input from `arbLayoutInput`: an Inventory of the fixture
// registry or of any registry that `arbInventoryRegistry` gives, a Previous_Layout built by earlier
// mappings with `mapLayout` itself or built by hand, layout options, a Layout_Definition two times in
// three, and the `hostsAbsent` flag. The flag is the case's own, which is set only while the
// Inventory holds no Host, or at times a generated value, so that it is also set while Hosts are
// reported: the mapper is a pure function of the flag, whatever the State_Sync would set.
//
// The input is mapped four ways, and each result must equal the first:
// 1. The same input object again.
// 2. A deep clone of the input (`structuredClone` of every data part; the code of each declaration,
//    its module and bound Health_Rules, is shared), frozen, so the mapper reads no identity of the
//    input objects.
// 3. A frozen deep clone whose lists are permuted: in the Inventory the Regions, Availability_Zones,
//    entities, Components, Links, and each item's group-entity and pair-relationship lists; in the
//    Previous_Layout the Data_Halls, Rows, Racks, and placements; in the Layout_Definition the Rows,
//    Racks, and entries; and the order of the enabled declarations, which Req 3.11 names as a set.
//    The mapper sorts on stable keys before it iterates (design choice 8), so the inputs are the
//    same Inventory, Previous_Layout, and Layout_Definition in another order. The Layout is
//    compared as a value including the order of its lists: the mapper lists the Data_Halls by
//    Region name, Rows and Racks by position, and placements by first Rack_Slot, so the order is a
//    function of the content. The skipped Layout_Definition entries follow the order of the entries
//    (layout-definition.ts), so under permuted entries they are compared as a multiset.
// 4. Before the clones are mapped, a clone of the input taken after the first two mappings must
//    equal a clone taken before them, so `mapLayout` does not mutate its input. Mapping the frozen
//    clones also fails on any write to the input.
import type {
  Component,
  Entity,
  Inventory,
  KindName,
  Layout,
  LayoutDefinition,
  Link,
  PairAssociations,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbInventoryRegistry,
  FIXTURE_REGISTRY,
  TAPE_MAX,
  Tape,
} from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  type LayoutMapperInput,
  soleLayoutDefinition,
} from "../../test/support/arb/layout.js";
import type { ExtensionRegistry, ResolvedDeclaration } from "../extensions/registry.js";
import { type MapLayoutInput, mapLayout, type SkippedEntry } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface DeterminismCase {
  readonly registry: ExtensionRegistry;
  readonly source: "mapper" | "hand-built";
  readonly input: LayoutMapperInput;
  /** The choices of the permutations of mapping 3. */
  readonly order: readonly number[];
}

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 2 },
);

/** The case's own `hostsAbsent` flag (undefined) two times in three, else a generated one. */
const arbHostsAbsent: fc.Arbitrary<boolean | undefined> = fc.oneof(
  { arbitrary: fc.constant(undefined), weight: 2 },
  { arbitrary: fc.boolean(), weight: 1 },
);

const arbDeterminismCase: fc.Arbitrary<DeterminismCase> = fc
  .record({ registry: arbRegistry, fromMapper: fc.boolean() })
  .chain(({ registry, fromMapper }) =>
    fc
      .record({
        layoutCase: arbLayoutInput(fromMapper ? { registry, mapper: mapLayout } : { registry }),
        hostsAbsent: arbHostsAbsent,
        order: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 256, size: "max" }),
      })
      .map(
        ({ layoutCase, hostsAbsent, order }): DeterminismCase => ({
          registry,
          source: layoutCase.previous.source,
          input:
            hostsAbsent === undefined ? layoutCase.input : { ...layoutCase.input, hostsAbsent },
          order,
        }),
      ),
  );

// ---------------------------------------------------------------------------------------------
// Clones and permutations
// ---------------------------------------------------------------------------------------------

/** A deep clone of the declaration's data; the module and the bound Health_Rules are code and stay shared. */
function cloneDeclaration(declaration: ResolvedDeclaration): ResolvedDeclaration {
  const { module, healthRules, ...data } = declaration;
  return { ...structuredClone(data), module, healthRules };
}

/** A deep clone of the input that shares no data object with it. */
function cloneInput(input: MapLayoutInput): LayoutMapperInput {
  return {
    inventory: structuredClone(input.inventory),
    layoutDefinitions: structuredClone(input.layoutDefinitions),
    previousLayout: structuredClone(input.previousLayout),
    options: structuredClone(input.options),
    declarations: input.declarations.map(cloneDeclaration),
    hostsAbsent: input.hostsAbsent,
  };
}

/** Freezes a data value and everything it holds. */
function deepFrozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFrozen(child);
    }
  }
  return value;
}

/**
 * The input with its data frozen, so that a write to it throws. The code of the declarations stays
 * unfrozen, because the registries share it. The caller passes an input of its own, such as a clone.
 */
function frozenInput(input: LayoutMapperInput): MapLayoutInput {
  return Object.freeze({
    inventory: deepFrozen(input.inventory),
    layoutDefinitions: deepFrozen(input.layoutDefinitions),
    previousLayout: deepFrozen(input.previousLayout),
    options: deepFrozen(input.options),
    declarations: Object.freeze(
      input.declarations.map(({ module, healthRules, ...data }) =>
        Object.freeze({ ...deepFrozen(data), module, healthRules }),
      ),
    ),
    hostsAbsent: input.hostsAbsent,
  });
}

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

function permutedDefinition(definition: LayoutDefinition, tape: Tape): LayoutDefinition {
  return {
    ...definition,
    rows: permuted(definition.rows, tape),
    racks: permuted(definition.racks, tape),
    entries: permuted(definition.entries, tape),
  };
}

/** The input with every list that holds a set permuted. The caller passes an input of its own. */
function permutedInput(input: LayoutMapperInput, order: readonly number[]): LayoutMapperInput {
  const tape = new Tape(order);
  return {
    ...input,
    inventory: permutedInventory(input.inventory, tape),
    layoutDefinitions: input.layoutDefinitions.map((definition) =>
      permutedDefinition(definition, tape),
    ),
    previousLayout: permutedLayout(input.previousLayout, tape),
    declarations: permuted(input.declarations, tape),
  };
}

/** The records in a canonical order, for comparing them as a multiset. */
function sortedRecords(records: readonly SkippedEntry[]): SkippedEntry[] {
  return records
    .map((record) => ({ record, text: JSON.stringify(record) }))
    .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
    .map(({ record }) => record);
}

function placementCount(layout: Layout): number {
  return layout.dataHalls
    .flatMap(({ rows }) => rows)
    .flatMap(({ racks }) => racks)
    .reduce((count, { placements }) => count + placements.length, 0);
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each test takes about 1 to 2 seconds alone, with up to six mappings per case, and several times
 * that while `npm test` runs every test file in parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

describe("Feature: hall-model, Property 11: Layout determinism", () => {
  it(
    "maps the same input, a deep clone of it, and a permutation of its lists to identical Layouts without mutating the input",
    () => {
      fc.assert(
        fc.property(arbDeterminismCase, ({ input, order }) => {
          const before = cloneInput(input);
          const first = mapLayout(input);
          const second = mapLayout(input);
          // Clones on both sides: `fc.record` gives some objects a null prototype, which
          // `structuredClone` does not keep, and `toStrictEqual` compares prototypes.
          expect(cloneInput(input)).toStrictEqual(before);
          expect(second).toStrictEqual(first);

          const cloned = mapLayout(frozenInput(cloneInput(input)));
          expect(cloned).toStrictEqual(first);

          const shuffled = mapLayout(frozenInput(permutedInput(cloneInput(input), order)));
          expect(shuffled.layout).toStrictEqual(first.layout);
          expect(sortedRecords(shuffled.skipped)).toStrictEqual(sortedRecords(first.skipped));
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates Layout_Definitions, both values of the `hostsAbsent` flag, non-empty Previous_Layouts of both sources, other registries, and permutations that change the order",
    () => {
      const cases = fc.sample(arbDeterminismCase, { numRuns: 200, seed: 6_811 });
      const has = (test: (c: DeterminismCase) => boolean): boolean => cases.some(test);

      expect(has(({ input }) => (soleLayoutDefinition(input)?.entries.length ?? 0) > 0)).toBe(true);
      expect(has(({ input }) => soleLayoutDefinition(input) === null)).toBe(true);
      expect(has(({ input }) => input.hostsAbsent)).toBe(true);
      expect(has(({ input }) => !input.hostsAbsent)).toBe(true);
      for (const source of ["mapper", "hand-built"] as const) {
        expect(has((c) => c.source === source && placementCount(c.input.previousLayout) > 0)).toBe(
          true,
        );
      }
      expect(has(({ registry }) => registry !== FIXTURE_REGISTRY)).toBe(true);

      const keys = (input: LayoutMapperInput): string[] =>
        input.inventory.entities.map(({ key }) => key);
      expect(
        has(({ input, order }) => {
          const shuffled = permutedInput(cloneInput(input), order);
          return keys(shuffled).join("\n") !== keys(input).join("\n");
        }),
      ).toBe(true);
      // A case whose Previous_Layout holds Equipment and whose Layout_Definition holds more than one
      // entry, so that one permutation reaches both.
      expect(
        has(
          ({ input }) =>
            placementCount(input.previousLayout) > 0 &&
            (soleLayoutDefinition(input)?.entries.length ?? 0) > 1,
        ),
      ).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );
});
