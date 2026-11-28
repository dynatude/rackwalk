// Feature: hall-model, Property 16: Extension Rack ordering.
// For all sets of enabled Extension_Declarations and Inventories, the Racks of one Row whose
// positions are fixed by neither the Previous_Layout nor the Layout_Definition stand in the order of
// the positions that their Rack_Kinds declare (first, then middle, then last, where a Rack_Kind that
// states no position stands last) and, among the Rack_Kinds of the same position, in ascending
// alphabetical order of Rack_Kind name, whichever Racks the Row holds; the Compute_Extension
// declares the middle for Host_Rack and VM_Rack.
//
// **Validates: Requirements 3.32, 3.33, 3.34, 3.36**
//
// Each case is a whole `mapLayout` input from `arbLayoutInput`, with a Previous_Layout from earlier
// mappings with `mapLayout` or hand-built, and a Layout_Definition two times in three, for one of
// these registries:
// - the fixture registry: Fixture_Appliance_Rack first, Host_Rack and VM_Rack in the middle, and
//   Fixture_Resource_Rack with no position;
// - the Compute_Extension alone;
// - a generated declaration set of task 3.6, whose Rack_Kinds take random positions or none;
// - a positioned declaration set built here (`arbPositionedDeclarationSet`), which declares Rack_Kinds
//   of all three positions and Rack_Kinds that state no position, often several of one position, at
//   times with the Compute_Extension, and at times an Equipment_Kind that two Rack_Kinds hold. Its
//   names make an order by name alone or by declaration order fail: the first Rack_Kinds sort after
//   every other name, a last Rack_Kind sorts before every other name, the middle Rack_Kinds
//   interleave Host_Rack and VM_Rack, and the Rack_Kinds that state no position interleave the last
//   ones. Every name is an uppercase letter, lowercase letters, and `_Rack`, so the code-unit order
//   that the mapper uses and a case-insensitive alphabetical order agree on them.
// The Inventories hold Cloud_Connections without Hosts, without VMs, or without either, registries
// without the Compute_Extension, and Extension entities of no single Availability_Zone, so many Rows
// hold no Host_Rack and no VM_Rack. Two Availability_Zones per Region at most keep many Rack_Kinds in
// one Row.
//
// The expected order is read from the declarations themselves (`decl.position`, absent meaning last
// by Req 3.33), not from the registry's resolved position, and names compare by UTF-16 code units.
//
// The properties:
// 1. A fresh mapping (empty Previous_Layout, no Layout_Definition): in every Row, the Racks in
//    position order stand in (position, Rack_Kind name) order.
// 2. The case's own mapping: in every Row, the Racks new in this mapping, whose identifiers the
//    Previous_Layout of their Data_Hall does not hold and whose positions the Layout_Definition does
//    not list, stand in that order among themselves and after every Rack carried over from the
//    Previous_Layout, whatever the Rack_Kinds of the carried-over Racks.
// 3. In every case whose registry holds the Compute_Extension, Host_Rack and VM_Rack declare the
//    middle (Req 3.36).
// Each property counts the Rows that make it non-vacuous and asserts the counts after the run.
import {
  COMPUTE_KINDS,
  type DataHall,
  type DataHallId,
  type EntityKindDecl,
  type EquipmentKindDecl,
  type ExtensionDeclaration,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type Rack,
  type RackKindDecl,
  type RackPosition,
  type RowPlacement,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbValidDeclarationSet,
  type DeclarationSetCase,
} from "../../test/support/arb/declarations.js";
import {
  COMPUTE_REGISTRY,
  FIXTURE_REGISTRY,
  registryForDeclarationSet,
} from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  emptyLayout,
  type LayoutArbSize,
  type LayoutMapperInput,
  soleLayoutDefinition,
} from "../../test/support/arb/layout.js";
import { dataHallId } from "../core/keys.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../extensions/compute.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { mapLayout } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// The positioned declaration set
// ---------------------------------------------------------------------------------------------

/** The Rack_Kind names of the positioned set by declared position; `unstated` declares none. */
const POSITIONED_NAMES = {
  first: ["Whiskey_Rack", "Papa_Rack"],
  middle: ["Golf_Rack", "India_Rack", "Xray_Rack"],
  last: ["Lima_Rack", "Alpha_Rack"],
  unstated: ["Mike_Rack", "Bravo_Rack"],
} as const;

type PositionGroup = keyof typeof POSITIONED_NAMES;

const GROUP_POSITION: Readonly<Record<PositionGroup, RackPosition | undefined>> = {
  first: "first",
  middle: "middle",
  last: "last",
  unstated: undefined,
};

/** The Extensions of the positioned set; each Rack_Kind belongs to one of them. */
const POSITIONED_EXTENSIONS = ["OrderA", "OrderB", "OrderC"] as const;

/** The Equipment_Kind that two Rack_Kinds of the positioned set hold, where the case has one. */
const SHARED = { entity: "Shared_Entity", unit: "Shared_Unit" } as const;

/** How one Rack_Kind of the positioned set is declared, with its Equipment_Kind and entity kind. */
interface UnitPlan {
  readonly extension: number;
  readonly height: number;
  readonly declaredSlotCount: number;
  readonly rowPlacement: RowPlacement | undefined;
}

interface PositionedPlan {
  readonly groups: Readonly<Record<PositionGroup, readonly string[]>>;
  /** One per Rack_Kind name of `POSITIONED_NAMES`, by name. */
  readonly units: Readonly<Record<string, UnitPlan>>;
  readonly includeCompute: boolean;
  /** Picks the two Rack_Kinds that hold `SHARED.unit`, or none. */
  readonly shared: readonly [number, number] | undefined;
  readonly sharedRowPlacement: RowPlacement | undefined;
}

const k = (name: string): KindName => name as KindName;

const arbRowPlacement: fc.Arbitrary<RowPlacement | undefined> = fc.constantFrom(
  undefined,
  "rows-without-availability-zone",
  "rows-of-availability-zones",
);

const arbUnitPlan: fc.Arbitrary<UnitPlan> = fc.record({
  extension: fc.nat({ max: POSITIONED_EXTENSIONS.length - 1 }),
  height: fc.integer({ min: 1, max: 2 }),
  declaredSlotCount: fc.integer({ min: 2, max: 48 }),
  rowPlacement: arbRowPlacement,
});

const ALL_POSITIONED_NAMES: readonly string[] = Object.values(POSITIONED_NAMES).flat();

const arbPositionedPlan: fc.Arbitrary<PositionedPlan> = fc.record({
  groups: fc.record({
    first: fc.subarray([...POSITIONED_NAMES.first], { minLength: 1 }),
    middle: fc.subarray([...POSITIONED_NAMES.middle], { minLength: 1 }),
    last: fc.subarray([...POSITIONED_NAMES.last], { minLength: 1 }),
    unstated: fc.subarray([...POSITIONED_NAMES.unstated], { minLength: 1 }),
  }),
  units: fc.record(
    Object.fromEntries(
      ALL_POSITIONED_NAMES.map((name): [string, fc.Arbitrary<UnitPlan>] => [name, arbUnitPlan]),
    ),
  ),
  includeCompute: fc.boolean(),
  shared: fc.option(fc.tuple(fc.nat({ max: 99 }), fc.nat({ max: 99 })), { nil: undefined }),
  sharedRowPlacement: arbRowPlacement,
});

function baseName(rackName: string): string {
  return rackName.replace(/_Rack$/u, "");
}

function emptyDeclaration(name: string): ExtensionDeclaration {
  return {
    name,
    enabledByDefault: true,
    entityKinds: [],
    equipmentKinds: [],
    rackKinds: [],
    componentKinds: [],
    linkKinds: [],
    associationKinds: [],
    healthRules: [],
    settings: [],
    operations: [],
    capabilityFeatures: [],
    topologyEntries: [],
  };
}

function plannedUnit(plan: PositionedPlan, rackName: string): UnitPlan {
  const unit = plan.units[rackName];
  if (unit === undefined) {
    throw new Error(`no plan for ${rackName}`);
  }
  return unit;
}

/**
 * A valid declaration set of task 3.6's shape: one entity kind, Equipment_Kind, and Rack_Kind for
 * each chosen name, spread over up to three Extensions, the Compute_Extension at the end where the
 * plan includes it, and at times `SHARED.unit`, which two of the chosen Rack_Kinds hold.
 */
function positionedDeclarationSet(plan: PositionedPlan): DeclarationSetCase {
  const declarations = POSITIONED_EXTENSIONS.map(emptyDeclaration);
  const racks = new Map<string, RackKindDecl>();
  const chosen: string[] = [];
  for (const group of Object.keys(POSITIONED_NAMES) as PositionGroup[]) {
    const position = GROUP_POSITION[group];
    for (const rackName of plan.groups[group]) {
      const unit = plannedUnit(plan, rackName);
      const declaration = declarations[unit.extension];
      if (declaration === undefined) {
        throw new Error(`no Extension ${unit.extension}`);
      }
      const base = baseName(rackName);
      const entity: EntityKindDecl = { name: k(`${base}_Entity`), fields: [], healthSignals: [] };
      const equipment: EquipmentKindDecl = {
        name: k(`${base}_Unit`),
        entityKind: entity.name,
        height: unit.height,
        rackKinds: [k(rackName)],
        appearanceId: "eq",
        ...(unit.rowPlacement !== undefined ? { rowPlacement: unit.rowPlacement } : {}),
      };
      const rack: RackKindDecl = {
        name: k(rackName),
        declaredSlotCount: unit.declaredSlotCount,
        equipmentKinds: [equipment.name],
        overviewAppearanceId: "ov",
        ...(position !== undefined ? { position } : {}),
      };
      declaration.entityKinds.push(entity);
      declaration.equipmentKinds.push(equipment);
      declaration.rackKinds.push(rack);
      racks.set(rackName, rack);
      chosen.push(rackName);
    }
  }

  if (plan.shared !== undefined && chosen.length >= 2) {
    const [pickA, pickB] = plan.shared;
    const a = chosen[pickA % chosen.length];
    const b = chosen[(pickA + 1 + (pickB % (chosen.length - 1))) % chosen.length];
    const rackA = a === undefined ? undefined : racks.get(a);
    const rackB = b === undefined ? undefined : racks.get(b);
    const holder = a === undefined ? undefined : declarations[plannedUnit(plan, a).extension];
    if (rackA !== undefined && rackB !== undefined && holder !== undefined) {
      holder.entityKinds.push({ name: k(SHARED.entity), fields: [], healthSignals: [] });
      holder.equipmentKinds.push({
        name: k(SHARED.unit),
        entityKind: k(SHARED.entity),
        height: 1,
        // Listed in the reverse of the order in which they were chosen, so that the mapper's
        // choice of a new Rack's Rack_Kind cannot follow the order of this list.
        rackKinds: [rackB.name, rackA.name],
        appearanceId: "eq",
        ...(plan.sharedRowPlacement !== undefined ? { rowPlacement: plan.sharedRowPlacement } : {}),
      });
      rackA.equipmentKinds.push(k(SHARED.unit));
      rackB.equipmentKinds.push(k(SHARED.unit));
    }
  }

  const enabled = declarations.filter(({ rackKinds }) => rackKinds.length > 0);
  if (plan.includeCompute) {
    enabled.push(structuredClone(computeExtension.declaration));
  }
  return {
    declarations: enabled,
    hostSlotsPerRack: 20,
    vmSlotsPerRack: 40,
    rackKindSlots: {},
    extensionSettings: {},
    simulationCounts: {},
  };
}

const arbPositionedDeclarationSet: fc.Arbitrary<DeclarationSetCase> =
  arbPositionedPlan.map(positionedDeclarationSet);

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

type RegistrySource = "fixture" | "compute" | "generated" | "positioned";

interface RegistryCase {
  readonly source: RegistrySource;
  readonly registry: ExtensionRegistry;
}

interface OrderingCase extends RegistryCase {
  readonly previousSource: "mapper" | "hand-built";
  readonly input: LayoutMapperInput;
}

const arbRegistryCase: fc.Arbitrary<RegistryCase> = fc.oneof(
  {
    arbitrary: fc.constant<RegistryCase>({ source: "fixture", registry: FIXTURE_REGISTRY }),
    weight: 2,
  },
  {
    arbitrary: fc.constant<RegistryCase>({ source: "compute", registry: COMPUTE_REGISTRY }),
    weight: 1,
  },
  {
    arbitrary: arbValidDeclarationSet.map(
      (c): RegistryCase => ({ source: "generated", registry: registryForDeclarationSet(c) }),
    ),
    weight: 2,
  },
  {
    arbitrary: arbPositionedDeclarationSet.map(
      (c): RegistryCase => ({ source: "positioned", registry: registryForDeclarationSet(c) }),
    ),
    weight: 5,
  },
);

/** At most two Availability_Zones per Region, so that Rows of one zone gather many Rack_Kinds. */
const SIZE: Partial<LayoutArbSize> = {
  inventory: { maxRegions: 2, maxZonesPerRegion: 2, maxEntitiesPerKind: 3 },
};

/**
 * The case's own input, or, half the time, the input with Racks_Per_Row raised for the current
 * mapping. `arbLayoutOptions` draws Racks_Per_Row mostly from 1 to 4, which splits the Rack_Kinds of
 * one Availability_Zone over several Rows; a larger value keeps Rack_Kinds of all three positions in
 * one Row more often. Racks_Per_Row only grows, as it does between the states of `arbLayoutInput`,
 * so the Previous_Layout keeps every Rack in range.
 */
const arbOrderingCase: fc.Arbitrary<OrderingCase> = fc
  .record({
    registryCase: arbRegistryCase,
    fromMapper: fc.boolean(),
    racksPerRow: fc.option(fc.integer({ min: 8, max: 50 }), { nil: undefined }),
  })
  .chain(({ registryCase, fromMapper, racksPerRow }) =>
    arbLayoutInput({
      registry: registryCase.registry,
      size: SIZE,
      ...(fromMapper ? { mapper: mapLayout } : {}),
    }).map((layoutCase): OrderingCase => {
      const { input } = layoutCase;
      return {
        ...registryCase,
        previousSource: layoutCase.previous.source,
        input:
          racksPerRow === undefined
            ? input
            : {
                ...input,
                options: {
                  ...input.options,
                  racksPerRow: Math.max(input.options.racksPerRow, racksPerRow),
                },
              },
      };
    }),
  );

// ---------------------------------------------------------------------------------------------
// The expected order
// ---------------------------------------------------------------------------------------------

const POSITION_RANK: Readonly<Record<RackPosition, number>> = { first: 0, middle: 1, last: 2 };

/** A Rack_Kind with the rank of the position it declares, last where it declares none (Req 3.33). */
interface RackKindOrder {
  readonly name: KindName;
  readonly rank: number;
  /** The declared position, or undefined where the Rack_Kind states none. */
  readonly stated: RackPosition | undefined;
}

/** The Rack_Kinds of the registry by name, from their declarations. */
function rackKindOrders(registry: ExtensionRegistry): ReadonlyMap<KindName, RackKindOrder> {
  const orders = new Map<KindName, RackKindOrder>();
  for (const declaration of registry.declarations) {
    for (const rackKind of declaration.declaration.rackKinds) {
      const stated = rackKind.position;
      orders.set(rackKind.name, {
        name: rackKind.name,
        rank: POSITION_RANK[stated ?? "last"],
        stated,
      });
    }
  }
  return orders;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** By declared position, then by Rack_Kind name (Req 3.32 to 3.34). */
function compareOrders(a: RackKindOrder, b: RackKindOrder): number {
  return a.rank - b.rank || compareCodeUnits(a.name, b.name);
}

function byPosition<T extends { readonly position: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.position - b.position);
}

/** The Rack_Kind of each Rack, or a message for a Rack of a Rack_Kind that no declaration declares. */
function ordersOf(
  racks: readonly Rack[],
  orders: ReadonlyMap<KindName, RackKindOrder>,
  where: string,
  violations: string[],
): RackKindOrder[] {
  const result: RackKindOrder[] = [];
  for (const rack of racks) {
    const order = orders.get(rack.rackKind);
    if (order === undefined) {
      violations.push(`${where}: Rack ${rack.id} has the undeclared Rack_Kind ${rack.rackKind}`);
    } else {
      result.push(order);
    }
  }
  return result;
}

/** One message for each pair of neighboring Racks, in position order, that stand out of order. */
function outOfOrder(
  racks: readonly Rack[],
  orders: ReadonlyMap<KindName, RackKindOrder>,
  where: string,
  violations: string[],
): void {
  const sorted = byPosition(racks);
  for (let index = 1; index < sorted.length; index += 1) {
    const before = sorted[index - 1];
    const after = sorted[index];
    if (before === undefined || after === undefined) {
      continue;
    }
    const [a, b] = ordersOf([before, after], orders, where, violations);
    if (a !== undefined && b !== undefined && compareOrders(a, b) > 0) {
      violations.push(
        `${where}: ${before.rackKind} at Rack position ${before.position} (rank ${a.rank}) stands ` +
          `before ${after.rackKind} at Rack position ${after.position} (rank ${b.rank})`,
      );
    }
  }
}

/** What the Rack_Kinds of a group of Racks show about the property's reach. */
interface KindMix {
  /** The Rack_Kinds stand at two or more positions. */
  readonly positions: boolean;
  /** Two or more Rack_Kinds share one position. */
  readonly sharedPosition: boolean;
  /** A Rack_Kind that states no position and another Rack_Kind. */
  readonly unstated: boolean;
}

function mixOf(orders: readonly RackKindOrder[]): KindMix {
  const kinds = new Map(orders.map((order) => [order.name, order]));
  const ranks = new Set([...kinds.values()].map(({ rank }) => rank));
  return {
    positions: ranks.size >= 2,
    sharedPosition: kinds.size > ranks.size,
    unstated: kinds.size >= 2 && [...kinds.values()].some(({ stated }) => stated === undefined),
  };
}

function isComputeRack(rack: Rack): boolean {
  return rack.rackKind === COMPUTE_KINDS.hostRack || rack.rackKind === COMPUTE_KINDS.vmRack;
}

function hasCompute(registry: ExtensionRegistry): boolean {
  return registry.declarations.some(({ name }) => name === COMPUTE_EXTENSION_NAME);
}

/** Property 3: Host_Rack and VM_Rack declare the middle wherever the Compute_Extension is enabled. */
function computeRackPositions(registry: ExtensionRegistry): (RackPosition | undefined)[] {
  const orders = rackKindOrders(registry);
  return [COMPUTE_KINDS.hostRack, COMPUTE_KINDS.vmRack].map((name) => orders.get(name)?.stated);
}

function rowsOf(layout: Layout): { dataHall: DataHall; row: DataHall["rows"][number] }[] {
  return layout.dataHalls.flatMap((dataHall) => dataHall.rows.map((row) => ({ dataHall, row })));
}

/** The Data_Hall that a Layout_Definition applies to in a mapping of the Inventory, if any. */
function definitionHallOf(
  definition: LayoutDefinition | null,
  input: LayoutMapperInput,
): DataHallId | undefined {
  return definition !== null && definition.connectionId === input.inventory.connectionId
    ? dataHallId(definition.connectionId, definition.regionName)
    : undefined;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each case maps up to three times while it is generated and once or twice in the property, and
 * several property test files run in parallel under `npm test`, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

const NUM_RUNS = 200;

/**
 * The fewest Rows of each frequent kind that a run must reach. Runs of 200 cases reach each of them
 * 38 times or more; the rarer kinds, about 15 to 40 a run, must occur at least once.
 */
const MIN_ROWS = 10;

describe("Feature: hall-model, Property 16: Extension Rack ordering", () => {
  it(
    "places the Racks of every Row of a fresh mapping in declared-position, then Rack_Kind name order",
    () => {
      const reached = {
        rowsWithTwoPositions: 0,
        rowsWithSharedPosition: 0,
        rowsWithUnstatedPosition: 0,
        rowsWithoutComputeRacksWithTwoKinds: 0,
        rowsWithComputeRackBetweenFirstAndLast: 0,
        rowsWithComputeAndExtensionMiddle: 0,
        computeCases: 0,
      };
      fc.assert(
        fc.property(arbOrderingCase, ({ registry, input }) => {
          if (hasCompute(registry)) {
            reached.computeCases += 1;
            expect(computeRackPositions(registry)).toEqual(["middle", "middle"]);
          }
          const orders = rackKindOrders(registry);
          const { layout } = mapLayout({
            ...input,
            previousLayout: emptyLayout(),
            layoutDefinitions: [],
          });

          const violations: string[] = [];
          for (const { dataHall, row } of rowsOf(layout)) {
            const where = `${dataHall.id} Row ${row.position}`;
            outOfOrder(row.racks, orders, where, violations);

            const rowOrders = ordersOf(row.racks, orders, where, []);
            const mix = mixOf(rowOrders);
            reached.rowsWithTwoPositions += mix.positions ? 1 : 0;
            reached.rowsWithSharedPosition += mix.sharedPosition ? 1 : 0;
            reached.rowsWithUnstatedPosition += mix.unstated ? 1 : 0;
            if (
              !row.racks.some(isComputeRack) &&
              new Set(rowOrders.map(({ name }) => name)).size >= 2
            ) {
              reached.rowsWithoutComputeRacksWithTwoKinds += 1;
            }
            if (
              row.racks.some(isComputeRack) &&
              rowOrders.some(({ rank }) => rank === POSITION_RANK.first) &&
              rowOrders.some(({ rank }) => rank === POSITION_RANK.last)
            ) {
              reached.rowsWithComputeRackBetweenFirstAndLast += 1;
            }
            if (
              row.racks.some(isComputeRack) &&
              rowOrders.some(
                ({ name, rank }) =>
                  rank === POSITION_RANK.middle &&
                  name !== COMPUTE_KINDS.hostRack &&
                  name !== COMPUTE_KINDS.vmRack,
              )
            ) {
              reached.rowsWithComputeAndExtensionMiddle += 1;
            }
          }
          expect(violations).toEqual([]);
        }),
        { numRuns: NUM_RUNS },
      );

      // The Rows that make the property non-vacuous occurred.
      expect(reached.computeCases, "cases with the Compute_Extension").toBeGreaterThan(0);
      expect(
        reached.rowsWithTwoPositions,
        "Rows with Rack_Kinds of two positions",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithSharedPosition,
        "Rows with two Rack_Kinds of one position",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithUnstatedPosition,
        "Rows with a Rack_Kind that states no position beside another Rack_Kind",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithoutComputeRacksWithTwoKinds,
        "Rows without Host_Racks and VM_Racks with two Rack_Kinds",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithComputeRackBetweenFirstAndLast,
        "Rows with a Host_Rack or VM_Rack and Rack_Kinds that stand first and last",
      ).toBeGreaterThan(0);
      expect(
        reached.rowsWithComputeAndExtensionMiddle,
        "Rows with a Host_Rack or VM_Rack and an Extension Rack_Kind of the middle",
      ).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "places the new Racks of every Row after its carried-over Racks, in declared-position, then Rack_Kind name order",
    () => {
      const reached = {
        rowsWithCarriedAndNew: 0,
        rowsWithNewOfTwoPositions: 0,
        rowsWithNewOfSharedPosition: 0,
        rowsWithNewAheadOfCarriedInOrder: 0,
        rowsWithListedAndNew: 0,
        mapperCases: 0,
        handBuiltCases: 0,
      };
      fc.assert(
        fc.property(arbOrderingCase, ({ registry, input, previousSource }) => {
          if (input.previousLayout.dataHalls.length > 0) {
            reached[previousSource === "mapper" ? "mapperCases" : "handBuiltCases"] += 1;
          }
          const orders = rackKindOrders(registry);
          const { layout } = mapLayout(input);

          const previousIds = new Map<DataHallId, ReadonlySet<string>>();
          for (const dataHall of input.previousLayout.dataHalls) {
            if (!previousIds.has(dataHall.id)) {
              previousIds.set(
                dataHall.id,
                new Set(dataHall.rows.flatMap(({ racks }) => racks.map(({ id }) => id))),
              );
            }
          }
          const definition = soleLayoutDefinition(input);
          const definitionHall = definitionHallOf(definition, input);
          // Every position that the Layout_Definition lists counts as fixed, whether or not its
          // Rack stands: a Rack there may then be a new one, which this leaves unchecked.
          const listed = new Set(
            (definition?.racks ?? []).map(
              ({ rowPosition, position }) => `${rowPosition}:${position}`,
            ),
          );

          const violations: string[] = [];
          for (const { dataHall, row } of rowsOf(layout)) {
            const where = `${dataHall.id} Row ${row.position}`;
            const held = previousIds.get(dataHall.id) ?? new Set<string>();
            const isListed = (rack: Rack): boolean =>
              dataHall.id === definitionHall && listed.has(`${row.position}:${rack.position}`);
            const carried = row.racks.filter(({ id }) => held.has(id));
            const added = row.racks.filter((rack) => !held.has(rack.id) && !isListed(rack));

            outOfOrder(added, orders, where, violations);
            const lastCarried = Math.max(0, ...carried.map(({ position }) => position));
            for (const rack of added) {
              if (rack.position <= lastCarried) {
                violations.push(
                  `${where}: new Rack ${rack.id} at Rack position ${rack.position} stands before ` +
                    `the carried-over Rack at position ${lastCarried}`,
                );
              }
            }

            const addedOrders = ordersOf(added, orders, where, []);
            const carriedOrders = ordersOf(carried, orders, where, []);
            const mix = mixOf(addedOrders);
            reached.rowsWithCarriedAndNew += carried.length > 0 && added.length > 0 ? 1 : 0;
            reached.rowsWithNewOfTwoPositions += mix.positions ? 1 : 0;
            reached.rowsWithNewOfSharedPosition += mix.sharedPosition ? 1 : 0;
            if (addedOrders.some((a) => carriedOrders.some((c) => compareOrders(a, c) < 0))) {
              reached.rowsWithNewAheadOfCarriedInOrder += 1;
            }
            if (added.length > 0 && row.racks.some(isListed)) {
              reached.rowsWithListedAndNew += 1;
            }
          }
          expect(violations).toEqual([]);
        }),
        { numRuns: NUM_RUNS },
      );

      // The Rows that make the property non-vacuous occurred.
      expect(reached.mapperCases, "Previous_Layouts from earlier mappings").toBeGreaterThan(0);
      expect(reached.handBuiltCases, "hand-built Previous_Layouts").toBeGreaterThan(0);
      expect(
        reached.rowsWithCarriedAndNew,
        "Rows with carried-over and new Racks",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithNewOfTwoPositions,
        "Rows with new Racks of two positions",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithNewOfSharedPosition,
        "Rows with new Racks of two Rack_Kinds of one position",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithNewAheadOfCarriedInOrder,
        "Rows with a new Rack whose Rack_Kind orders before a carried-over Rack's",
      ).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(
        reached.rowsWithListedAndNew,
        "Rows with Racks that the Layout_Definition lists and new Racks",
      ).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it("declares the middle for Host_Rack and VM_Rack in the compiled Compute_Extension (Req 3.36)", () => {
    expect(computeRackPositions(COMPUTE_REGISTRY)).toEqual(["middle", "middle"]);
    expect(computeRackPositions(FIXTURE_REGISTRY)).toEqual(["middle", "middle"]);
  });
});
