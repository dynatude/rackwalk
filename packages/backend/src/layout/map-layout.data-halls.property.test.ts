// Feature: hall-model, Property 8: One Data_Hall per Region.
// For all Inventories, including Inventories without Hosts or VMs, the set of Data_Halls in the
// produced Layout equals the set of distinct (Cloud_Connection, Region) pairs of the Inventory's
// `regions`, which hold the Region of every entity (Requirement 2, criterion 10).
//
// **Validates: Requirements 3.1**
//
// The cases, each over a registry that `arbInventoryRegistry` draws (the Compute_Extension with the
// fixture Extension, the Compute_Extension alone, a generated declaration set, or no Extension):
// - One Cloud_Connection from `arbLayoutInput`, with a Previous_Layout from earlier mappings with
//   `mapLayout` or hand-built, and at times a Layout_Definition, which names a Region without a
//   Data_Hall where the Inventory lists no Region. Some cases are varied in ways the property must
//   also hold for: the Previous_Layout holds the stored Data_Hall of a Region that the Inventory no
//   longer lists, holding Rows copied from another Data_Hall, or a Data_Hall of another
//   Cloud_Connection under a Region name of this one; or the Inventory lists every Region twice.
// - Two or three Cloud_Connections from `arbInventory`, which may repeat each other's Region names,
//   each mapped once with an empty Previous_Layout and then again with the Layouts of all of them
//   as the Previous_Layout, as stored Data_Halls of every Cloud_Connection.
// The Inventories include Cloud_Connections without Hosts, without VMs, or without either,
// Inventories without any Region, Regions without entities, and Regions whose entities are all
// Extension entities.
//
// For each mapping the test checks that the Inventory's `regions` hold the Region of every entity
// (Req 2.10), that the Layout holds each Data_Hall once, that its Data_Hall identifiers are exactly
// `dataHallId(connection, region)` of the distinct Region names of `regions`, that each Data_Hall
// names its Cloud_Connection and its Region, and that the Equipment of every entity with Equipment
// lies in the Data_Hall of its Region and in no other. Across the Cloud_Connections of one case it
// checks that no Data_Hall identifier appears in two Layouts and that together the Layouts hold one
// Data_Hall per distinct (Cloud_Connection, Region) pair.
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type DataHallId,
  type Entity,
  type EntityKey,
  type Inventory,
  type Layout,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbInventory,
  arbInventoryRegistry,
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
} from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  arbLayoutOptions,
  emptyLayout,
  placementsIn,
  soleLayoutDefinition,
} from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { equipmentKindOf } from "./allowed-rows.js";
import { type MapLayoutInput, mapLayout } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sorted<T extends string>(values: Iterable<T>): T[] {
  return [...values].sort(compareCodeUnits);
}

function isComputeEntity({ kind }: Pick<Entity, "kind">): boolean {
  return kind === COMPUTE_KINDS.host || kind === COMPUTE_KINDS.vm;
}

function hasHost(inventory: Inventory): boolean {
  return inventory.entities.some(({ kind }) => kind === COMPUTE_KINDS.host);
}

/** The distinct Region names of the Inventory's `regions`. */
function regionNamesOf(inventory: Inventory): Set<string> {
  return new Set(inventory.regions.map(({ name }) => name));
}

/** The Data_Hall identifiers of the distinct (Cloud_Connection, Region) pairs of `regions`. */
function expectedHallIds(inventory: Inventory): Set<DataHallId> {
  return new Set(
    [...regionNamesOf(inventory)].map((name) => dataHallId(inventory.connectionId, name)),
  );
}

/** A name from `prefix` that `isTaken` does not take. */
function freshName(prefix: string, isTaken: (name: string) => boolean): string {
  let name = prefix;
  for (let suffix = 2; isTaken(name); suffix += 1) {
    name = `${prefix}-${suffix}`;
  }
  return name;
}

type RegistryLabel = "fixture" | "compute" | "empty" | "generated";

function registryLabelOf(registry: ExtensionRegistry): RegistryLabel {
  if (registry === FIXTURE_REGISTRY) {
    return "fixture";
  }
  if (registry === COMPUTE_REGISTRY) {
    return "compute";
  }
  return registry === EMPTY_REGISTRY ? "empty" : "generated";
}

// ---------------------------------------------------------------------------------------------
// The cases
// ---------------------------------------------------------------------------------------------

/** Changes to a generated input for which the property must hold as well. */
interface Variation {
  /** Add the stored Data_Hall of a Region that the Inventory no longer lists. */
  readonly removedRegionHall: boolean;
  /** Add a stored Data_Hall of another Cloud_Connection under a Region name of this one. */
  readonly otherConnectionHall: boolean;
  /** List every Region of the Inventory twice, the first time in reverse order. */
  readonly repeatRegions: boolean;
}

const arbVariation: fc.Arbitrary<Variation> = fc.record({
  removedRegionHall: fc.boolean(),
  otherConnectionHall: fc.boolean(),
  repeatRegions: fc.boolean(),
});

/** One Cloud_Connection's mapping input. */
interface SingleCase {
  readonly kind: "single";
  readonly source: "mapper" | "hand-built";
  readonly registry: ExtensionRegistry;
  readonly input: MapLayoutInput;
}

/** Two or three Cloud_Connections of one registry, each with its own mapping input. */
interface ConnectionsCase {
  readonly kind: "connections";
  readonly registry: ExtensionRegistry;
  /** One per Cloud_Connection, each with an empty Previous_Layout and no Layout_Definition. */
  readonly inputs: readonly MapLayoutInput[];
}

type DataHallCase = SingleCase | ConnectionsCase;

/**
 * The input with the variation applied. The added Data_Halls come first in the Previous_Layout and
 * hold the Rows of its first Data_Hall, with their placements of the Inventory's entities, so that
 * a mapper that took the Previous_Layout's Data_Halls or their Equipment would show it.
 */
function varied(input: MapLayoutInput, variation: Variation): MapLayoutInput {
  const { inventory, previousLayout } = input;
  const layoutDefinition = soleLayoutDefinition(input);
  const regionNames = regionNamesOf(inventory);
  const rows = previousLayout.dataHalls[0]?.rows ?? [];
  const added: DataHall[] = [];
  if (variation.removedRegionHall) {
    const regionName = freshName(
      "removed-region",
      (name) => regionNames.has(name) || name === layoutDefinition?.regionName,
    );
    added.push({
      id: dataHallId(inventory.connectionId, regionName),
      connectionId: inventory.connectionId,
      regionName,
      rows,
    });
  }
  if (variation.otherConnectionHall) {
    const connectionId = `${inventory.connectionId}-other` as ConnectionId;
    const regionName = inventory.regions[0]?.name ?? "removed-region";
    added.push({ id: dataHallId(connectionId, regionName), connectionId, regionName, rows });
  }
  return {
    ...input,
    inventory: variation.repeatRegions
      ? { ...inventory, regions: [...inventory.regions].reverse().concat(inventory.regions) }
      : inventory,
    previousLayout:
      added.length === 0 ? previousLayout : { dataHalls: [...added, ...previousLayout.dataHalls] },
  };
}

function arbSingleCase(source: SingleCase["source"]): fc.Arbitrary<SingleCase> {
  return arbInventoryRegistry.chain((registry) =>
    fc
      .record({
        layoutInput:
          source === "mapper"
            ? arbLayoutInput({ registry, mapper: mapLayout })
            : arbLayoutInput({ registry }),
        variation: fc.option(arbVariation, { nil: undefined, freq: 2 }),
      })
      .map(
        ({ layoutInput, variation }): SingleCase => ({
          kind: "single",
          source,
          registry,
          input: variation === undefined ? layoutInput.input : varied(layoutInput.input, variation),
        }),
      ),
  );
}

const arbConnectionsCase: fc.Arbitrary<ConnectionsCase> = arbInventoryRegistry.chain((registry) =>
  arbInventory({ registry, minConnections: 2, maxConnections: 3 }).chain(({ inventories }) =>
    fc
      .tuple(
        ...inventories.map((inventory) =>
          fc.record({ options: arbLayoutOptions(registry), hostsAbsent: fc.boolean() }).map(
            ({ options, hostsAbsent }): MapLayoutInput => ({
              inventory,
              layoutDefinitions: [],
              previousLayout: emptyLayout(),
              options,
              declarations: registry.declarations,
              // Set only while the Inventory holds no Host, as the full-refresh reducer sets it.
              hostsAbsent: hostsAbsent && !hasHost(inventory),
            }),
          ),
        ),
      )
      .map((inputs): ConnectionsCase => ({ kind: "connections", registry, inputs })),
  ),
);

const arbDataHallCase: fc.Arbitrary<DataHallCase> = fc.oneof(
  { arbitrary: arbSingleCase("mapper"), weight: 2 },
  { arbitrary: arbSingleCase("hand-built"), weight: 1 },
  { arbitrary: arbConnectionsCase, weight: 1 },
);

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** What the generated cases held, so that the test can tell that its edge cases occurred. */
interface Seen {
  hallsByRegistry: Record<RegistryLabel, number>;
  /** Data_Halls of Inventories without Hosts and VMs. */
  hallsWithoutHostsOrVms: number;
  /** Data_Halls of Regions with Equipment whose entities are all Extension entities. */
  extensionOnlyHalls: number;
  /** Data_Halls of Regions without entities. */
  hallsWithoutEntities: number;
  /** Inventories without any Region. */
  withoutRegions: number;
  /** Inventories whose `regions` list a Region more than once. */
  repeatedRegions: number;
  /** Data_Halls of the Previous_Layout for which the Layout holds no Data_Hall. */
  staleHalls: number;
  /** Layout_Definitions of this Cloud_Connection that name a Region without a Data_Hall. */
  definitionsWithoutHall: number;
  /** Cases of several Cloud_Connections of which two list the same Region name. */
  sharedRegionNames: number;
  /** Equipment items checked. */
  placements: number;
}

/** The checks of one mapping of one Cloud_Connection. */
function checkMapping(
  registry: ExtensionRegistry,
  input: MapLayoutInput,
  layout: Layout,
  what: string,
  seen: Seen,
): void {
  const { inventory } = input;
  const connectionId = inventory.connectionId;
  const regionNames = regionNamesOf(inventory);
  const expected = expectedHallIds(inventory);

  // The Inventory's `regions` hold the Region of every entity (Req 2.10).
  for (const entity of inventory.entities) {
    expect(regionNames.has(entity.region), `${what}: the Region of ${entity.key} is listed`).toBe(
      true,
    );
  }

  // One Data_Hall per distinct (Cloud_Connection, Region) pair, and no other (Req 3.1).
  const ids = layout.dataHalls.map(({ id }) => id);
  expect(new Set(ids).size, `${what}: each Data_Hall once`).toBe(ids.length);
  expect(sorted(ids), `${what}: the Data_Halls`).toEqual(sorted(expected));
  for (const hall of layout.dataHalls) {
    expect(hall.connectionId, `${what}: the Cloud_Connection of ${hall.id}`).toBe(connectionId);
    expect(regionNames.has(hall.regionName), `${what}: the Region of ${hall.id}`).toBe(true);
    expect(hall.id, `${what}: the identifier of ${hall.id}`).toBe(
      dataHallId(hall.connectionId, hall.regionName),
    );
  }

  // The Equipment of every entity with Equipment lies in the Data_Hall of its Region, and in no
  // other.
  const entities = new Map<EntityKey, Entity>(
    inventory.entities.map((entity) => [entity.key, entity]),
  );
  const hallsOf = new Map<EntityKey, Set<DataHallId>>();
  for (const { dataHall, placement } of placementsIn(layout)) {
    seen.placements += 1;
    const entity = entities.get(placement.entityKey);
    if (entity === undefined) {
      expect.fail(`${what}: ${dataHall.id} places ${placement.entityKey}, not in the Inventory`);
    }
    expect(dataHall.id, `${what}: the Data_Hall of ${entity.key}`).toBe(
      dataHallId(connectionId, entity.region),
    );
    const halls = hallsOf.get(entity.key) ?? new Set<DataHallId>();
    halls.add(dataHall.id);
    hallsOf.set(entity.key, halls);
  }
  for (const entity of inventory.entities) {
    if (equipmentKindOf(entity, registry) !== undefined) {
      expect(
        sorted(hallsOf.get(entity.key) ?? []),
        `${what}: the Data_Hall of ${entity.key}`,
      ).toEqual([dataHallId(connectionId, entity.region)]);
    }
  }

  // What the case held.
  seen.hallsByRegistry[registryLabelOf(registry)] += layout.dataHalls.length;
  if (!inventory.entities.some(isComputeEntity)) {
    seen.hallsWithoutHostsOrVms += layout.dataHalls.length;
  }
  for (const regionName of regionNames) {
    const ofRegion = inventory.entities.filter(({ region }) => region === regionName);
    if (ofRegion.length === 0) {
      seen.hallsWithoutEntities += 1;
    } else if (
      !ofRegion.some(isComputeEntity) &&
      ofRegion.some((entity) => equipmentKindOf(entity, registry) !== undefined)
    ) {
      seen.extensionOnlyHalls += 1;
    }
  }
  if (regionNames.size === 0) {
    seen.withoutRegions += 1;
  }
  if (inventory.regions.length > regionNames.size) {
    seen.repeatedRegions += 1;
  }
  seen.staleHalls += input.previousLayout.dataHalls.filter(({ id }) => !expected.has(id)).length;
  const definition = soleLayoutDefinition(input);
  if (
    definition !== null &&
    definition.connectionId === connectionId &&
    !regionNames.has(definition.regionName)
  ) {
    seen.definitionsWithoutHall += 1;
  }
}

/** The checks of one mapping of each of several Cloud_Connections, with their Layouts. */
function checkConnections(
  registry: ExtensionRegistry,
  inputs: readonly MapLayoutInput[],
  layouts: readonly Layout[],
  round: string,
  seen: Seen,
): void {
  for (const [index, input] of inputs.entries()) {
    const layout = layouts[index];
    if (layout === undefined) {
      expect.fail(`${round}: no Layout for ${input.inventory.connectionId}`);
    }
    checkMapping(registry, input, layout, `${round}, ${input.inventory.connectionId}`, seen);
  }

  // Together, one Data_Hall per distinct (Cloud_Connection, Region) pair, none in two Layouts.
  const ids = layouts.flatMap(({ dataHalls }) => dataHalls.map(({ id }) => id));
  const pairs = new Set(
    inputs.flatMap(({ inventory }) =>
      [...regionNamesOf(inventory)].map((name) => JSON.stringify([inventory.connectionId, name])),
    ),
  );
  expect(new Set(ids).size, `${round}: no Data_Hall in two Layouts`).toBe(ids.length);
  expect(ids.length, `${round}: one Data_Hall per pair`).toBe(pairs.size);
  expect(sorted(ids), `${round}: the Data_Halls`).toEqual(
    sorted(inputs.flatMap(({ inventory }) => [...expectedHallIds(inventory)])),
  );

  const regionCounts = new Map<string, number>();
  for (const { inventory } of inputs) {
    for (const name of regionNamesOf(inventory)) {
      regionCounts.set(name, (regionCounts.get(name) ?? 0) + 1);
    }
  }
  if ([...regionCounts.values()].some((count) => count > 1)) {
    seen.sharedRegionNames += 1;
  }
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 8: One Data_Hall per Region", () => {
  it("creates exactly one Data_Hall per distinct (Cloud_Connection, Region) pair of the Inventory's regions, holding the Equipment of that Region's entities", () => {
    const seen: Seen = {
      hallsByRegistry: { fixture: 0, compute: 0, empty: 0, generated: 0 },
      hallsWithoutHostsOrVms: 0,
      extensionOnlyHalls: 0,
      hallsWithoutEntities: 0,
      withoutRegions: 0,
      repeatedRegions: 0,
      staleHalls: 0,
      definitionsWithoutHall: 0,
      sharedRegionNames: 0,
      placements: 0,
    };
    fc.assert(
      fc.property(arbDataHallCase, (c) => {
        if (c.kind === "single") {
          const { layout } = mapLayout(c.input);
          checkMapping(c.registry, c.input, layout, `${c.source} case`, seen);
          return;
        }
        const first = c.inputs.map((input) => mapLayout(input).layout);
        checkConnections(c.registry, c.inputs, first, "first mapping", seen);
        // Map again with the stored Data_Halls of every Cloud_Connection as the Previous_Layout.
        const stored: Layout = { dataHalls: first.flatMap(({ dataHalls }) => dataHalls) };
        const again = c.inputs.map(
          (input): MapLayoutInput => ({ ...input, previousLayout: stored }),
        );
        checkConnections(
          c.registry,
          again,
          again.map((input) => mapLayout(input).layout),
          "second mapping",
          seen,
        );
      }),
      { numRuns: 200 },
    );

    // The edge cases occurred, so the checks above were not vacuous.
    for (const label of ["fixture", "compute", "empty", "generated"] as const) {
      expect(seen.hallsByRegistry[label], `Data_Halls of the ${label} registry`).toBeGreaterThan(0);
    }
    expect(seen.hallsWithoutHostsOrVms, "Data_Halls without Hosts or VMs").toBeGreaterThan(0);
    expect(seen.extensionOnlyHalls, "Data_Halls of Extension entities only").toBeGreaterThan(0);
    expect(seen.hallsWithoutEntities, "Data_Halls without entities").toBeGreaterThan(0);
    expect(seen.withoutRegions, "Inventories without Regions").toBeGreaterThan(0);
    expect(seen.repeatedRegions, "Inventories that list a Region twice").toBeGreaterThan(0);
    expect(seen.staleHalls, "stored Data_Halls without a Region").toBeGreaterThan(0);
    expect(seen.definitionsWithoutHall, "Layout_Definitions of no Data_Hall").toBeGreaterThan(0);
    expect(seen.sharedRegionNames, "Cloud_Connections that share a Region name").toBeGreaterThan(0);
    expect(seen.placements, "Equipment items").toBeGreaterThan(0);
  });
});
