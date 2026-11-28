// Feature: hall-model, Property 33: Conservative extension.
// For all Inventories, Layout_Definitions, and Previous_Layouts: with the Compute_Extension as the
// only enabled Extension the Layout holds only Host_Racks, VM_Racks, and Servers in Rows each
// assigned to one Availability_Zone and holds no Component or Link, and each Server's Health_State
// is its Host's or VM's state with Racks/Rows/Data_Halls worst-wins over Servers; with no Extension
// enabled the Layout holds no Rack, no Equipment, no Component, and no Link; and for every enabled
// Extension, the Layout computed with that Extension disabled equals the Layout computed with it
// enabled after removing that Extension's Hall_Items, its Rack_Kinds' Racks, and every Row that held
// only such Racks. Disabling that Extension also removes the relationships of the Extension's pair
// Association_Kinds and every pair relationship with an end among the Extension's Hall_Items, and
// leaves every other pair Association_Kind relationship unchanged.
//
// **Validates: Requirements 9.17, 9.18, 9.19, 9.36**
//
// Each case holds a registry (the fixture registry, or any registry that `arbInventoryRegistry`
// gives: the Compute_Extension alone, no Extension, or a generated declaration set with or without
// the Compute_Extension), one whole `mapLayout` input of that registry (`arbLayoutInput`, with a
// Previous_Layout from earlier mappings with `mapLayout` or hand-built, a Layout_Definition two
// times in three, and the case's `hostsAbsent` flag), one raw report of one Cloud_Connection of the
// same registry (`arbRawInventory`), and receipt stamps and configured Health_Rules for the
// Compute_Extension's kinds.
//
// The oracles:
// 1. The Compute_Extension alone (Req 9.17, 9.18). `mapLayout` maps the case's input with the
//    Compute_Extension's declaration only. Every Rack must be a Host_Rack or a VM_Rack, every
//    Equipment item a Host_Server of a Host in a Host_Rack or a VM_Server of a VM in a VM_Rack, and
//    every Row must hold an Availability_Zone, apart from a Row that the Layout_Definition lists
//    without one: the Layout_Mapper creates each listed Row as listed (administration
//    Requirement 3, criteria 16 and 20), so criterion 17 covers the Rows that the Layout_Mapper
//    derives (user decision, 2026-11-26, task 7.12). The Inventory that the Inventory_Service
//    builds under the Compute_Extension alone (`normalize` of the raw report with that registry)
//    holds only Hosts and VMs and no Component or Link. `computeHealth` over the Inventory that
//    holds only the
//    Compute_Extension's items, restamped, and the Compute_Extension's Layout must give each Server
//    the Health_State of its Host or VM, and each Rack, Row, and Data_Hall the most severe
//    Health_State among the Servers it holds, or Healthy where it holds none.
// 2. No Extension (Req 9.36). `mapLayout` maps the case's input with no declaration: no Row holds
//    a Rack, so the Layout holds no Rack and no Equipment. `normalize` of the raw report with no
//    Extension enabled gives no entity, no Component, and no Link.
// 3. One Extension disabled (Req 9.19). For every enabled Extension whose disabling the startup
//    checks of Req 9.3 to 9.8 allow (the registry builds without it; decisions.md item 32), the
//    Layout with the Extension enabled, L1, is the mapping of the case's input. The Inventory with
//    the Extension disabled is the projection below of the case's Inventory, and its mapping with
//    the other declarations and with L1 as the Previous_Layout must equal L1 without the Equipment
//    items of the Extension's Equipment_Kinds and of the entities that the projection removes,
//    without the Racks of the Extension's Rack_Kinds, and without each Row that held at least one
//    Rack and only such Racks. A Row that the Layout_Definition lists without listing a Rack in it
//    stays: the Layout_Mapper creates it whichever Extensions are enabled (administration
//    Requirement 3, criterion 20), so the Row removal of criterion 19 covers the Rows that the
//    Layout_Mapper derives (user decision, 2026-11-26, task 7.12). A listed Row whose listed Racks
//    are all of the Extension's Rack_Kinds still goes (administration Requirement 3, criterion 26).
//    The projection of an Inventory onto the remaining declarations keeps the Regions and
//    Availability_Zones, as criterion 19 compares Layouts for the same Inventory (decisions.md
//    item 32), and removes the entities, Components, and Links of kinds that they do not declare,
//    each Component of a removed entity, each Link with a removed Component, each membership in a
//    removed group entity or of an Association_Kind they do not declare, and, in the
//    `pairAssociations` of every remaining holder, the relationships of the pair Association_Kinds
//    they do not declare and every relationship with an end among the removed Hall_Items, an
//    Equipment item of a removed Equipment_Kind among them. The projection is checked itself: the
//    Inventory that `normalize` builds from the raw report with the Extension disabled must hold the
//    same entities, Components, and Links, with the same memberships and pair relationships, as the
//    projection of the Inventory that it builds with the Extension enabled. Every other pair
//    Association_Kind relationship is thereby unchanged.
import {
  COMPUTE_KINDS,
  type Component,
  type ConfiguredHealthRule,
  type DataHall,
  type Entity,
  type EntityKey,
  type HealthState,
  type Inventory,
  type ItemKey,
  isHost,
  isVm,
  type KindName,
  type Layout,
  type LayoutDefinitionRow,
  type Link,
  type PairAssociations,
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
  arbRawInventory,
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
  normalizeConnection,
  type RawConnectionCase,
} from "../../test/support/arb/inventory.js";
import {
  arbLayoutInput,
  type LayoutInputCase,
  soleLayoutDefinition,
} from "../../test/support/arb/layout.js";
import { FIXTURE_EXTENSION_NAME } from "../../test/support/fixture-extension.js";
import { dataHallId } from "../core/keys.js";
import { COMPUTE_EXTENSION_NAME } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryExtensionConfig,
} from "../extensions/registry.js";
import { computeHealth, type HealthResult, mostSevere } from "../health/compute-health.js";
import { equipmentKindOf } from "./allowed-rows.js";
import { type MapLayoutInput, mapLayout } from "./map-layout.js";

// ---------------------------------------------------------------------------------------------
// Registries with one Extension disabled
// ---------------------------------------------------------------------------------------------

/** One enabled Extension whose disabling the startup checks allow, with the registry without it. */
interface Disabling {
  readonly name: string;
  /** The registry of the other enabled Extensions, with the same settings and slot counts. */
  readonly registry: ExtensionRegistry;
  readonly equipmentKinds: ReadonlySet<KindName>;
  readonly rackKinds: ReadonlySet<KindName>;
}

/** The Extensions of each registry that can be disabled; the others are named in `blocked`. */
interface Disablings {
  readonly allowed: readonly Disabling[];
  /** The Extensions whose disabling a startup check stops, as another declaration names their kinds. */
  readonly blocked: readonly string[];
}

/**
 * The registry built from the same compiled modules and the same Backend_Configuration values as
 * `registry`, with the Extension `name` disabled, or undefined where a startup check stops it.
 */
function registryWithout(registry: ExtensionRegistry, name: string): ExtensionRegistry | undefined {
  const extensions: Record<string, RegistryExtensionConfig> = {};
  const rackKindSlots: Record<string, number> = {};
  for (const declaration of registry.declarations) {
    extensions[declaration.name] = {
      enabled: declaration.name !== name,
      settings: declaration.settings,
    };
    for (const rackKind of declaration.rackKinds) {
      if (rackKind.name !== COMPUTE_KINDS.hostRack && rackKind.name !== COMPUTE_KINDS.vmRack) {
        rackKindSlots[rackKind.name] = rackKind.slotCount;
      }
    }
  }
  const hostSlotsPerRack = registry.rackKindSlots(COMPUTE_KINDS.hostRack);
  const vmSlotsPerRack = registry.rackKindSlots(COMPUTE_KINDS.vmRack);
  const result = buildExtensionRegistry(
    {
      extensions,
      rackKindSlots,
      ...(hostSlotsPerRack !== undefined ? { hostSlotsPerRack } : {}),
      ...(vmSlotsPerRack !== undefined ? { vmSlotsPerRack } : {}),
    },
    registry.declarations.map(({ module }) => module),
  );
  return result.ok ? result.registry : undefined;
}

const disablingsCache = new WeakMap<ExtensionRegistry, Disablings>();

function disablingsOf(registry: ExtensionRegistry): Disablings {
  const cached = disablingsCache.get(registry);
  if (cached !== undefined) {
    return cached;
  }
  const allowed: Disabling[] = [];
  const blocked: string[] = [];
  for (const declaration of registry.declarations) {
    const without = registryWithout(registry, declaration.name);
    if (without === undefined) {
      blocked.push(declaration.name);
      continue;
    }
    allowed.push({
      name: declaration.name,
      registry: without,
      equipmentKinds: new Set(declaration.equipmentKinds.map(({ name }) => name)),
      rackKinds: new Set(declaration.rackKinds.map(({ name }) => name)),
    });
  }
  const disablings = { allowed, blocked };
  disablingsCache.set(registry, disablings);
  return disablings;
}

// ---------------------------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------------------------

/**
 * The Inventory with only the items and relationships that the declarations of `kept` declare:
 * the projection that the file header describes. Regions and Availability_Zones stay.
 */
function projectInventory(inventory: Inventory, kept: ExtensionRegistry): Inventory {
  const declares = (name: KindName, category: string): boolean =>
    kept.kind(name)?.category === category;

  const entities = inventory.entities.filter(({ kind }) => declares(kind, "entity"));
  const entityByKey = new Map<ItemKey, Entity>(entities.map((entity) => [entity.key, entity]));
  const components = inventory.components.filter(
    ({ kind, entityKey }) => declares(kind, "component") && entityByKey.has(entityKey),
  );
  const componentKeys = new Set<ItemKey>(components.map(({ key }) => key));
  const links = inventory.links.filter(
    ({ kind, endpoints }) =>
      declares(kind, "link") && endpoints.every((endpoint) => componentKeys.has(endpoint)),
  );

  // The kind of each remaining Hall_Item at an end of a relationship: the Equipment_Kind for an
  // entity (undefined where none of the remaining declarations gives it Equipment), else its kind.
  const endKind = new Map<ItemKey, KindName | undefined>();
  for (const entity of entities) {
    endKind.set(entity.key, equipmentKindOf(entity, kept)?.name);
  }
  for (const { key, kind } of [...components, ...links]) {
    endKind.set(key, kind);
  }
  const membershipKinds = kept.declarations
    .flatMap(({ associationKinds }) => associationKinds)
    .filter(({ membership }) => membership);

  const groupsOf = (member: ItemKey, groups: readonly EntityKey[] | undefined): EntityKey[] => {
    const memberKind = endKind.get(member);
    return (groups ?? []).filter((groupKey) => {
      const group = entityByKey.get(groupKey);
      return (
        group !== undefined &&
        memberKind !== undefined &&
        membershipKinds.some(
          ({ decl }) =>
            decl.membershipGroupEntityKind === group.kind &&
            decl.memberKinds?.includes(memberKind) === true,
        )
      );
    });
  };

  const pairsOf = (
    holder: ItemKey,
    pairs: PairAssociations | undefined,
  ): PairAssociations | undefined => {
    const holderKind = endKind.get(holder);
    const result: PairAssociations = {};
    for (const [name, others] of Object.entries(pairs ?? {})) {
      const kind = kept.kind(name as KindName);
      if (kind?.category !== "association" || kind.membership || holderKind === undefined) {
        continue;
      }
      if (kind.decl.holderKinds?.includes(holderKind) !== true) {
        continue;
      }
      const otherEndKinds = kind.decl.otherEndKinds ?? [];
      const remaining = others.filter((other) => {
        const otherKind = endKind.get(other);
        return otherKind !== undefined && otherEndKinds.includes(otherKind);
      });
      if (remaining.length > 0) {
        result[name as KindName] = remaining;
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  };

  return {
    ...inventory,
    entities: entities.map((entity): Entity => {
      const { groupEntities: _groups, pairAssociations: _pairs, ...rest } = entity;
      const groups = groupsOf(entity.key, entity.groupEntities);
      const pairs = pairsOf(entity.key, entity.pairAssociations);
      return {
        ...rest,
        ...(groups.length > 0 ? { groupEntities: groups } : {}),
        ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
      };
    }),
    components: components.map((component): Component => {
      const { pairAssociations: _pairs, ...rest } = component;
      const pairs = pairsOf(component.key, component.pairAssociations);
      return {
        ...rest,
        groupEntities: groupsOf(component.key, component.groupEntities),
        ...(pairs !== undefined ? { pairAssociations: pairs } : {}),
      };
    }),
    links: links.map((link): Link => {
      const { groupEntities: _groups, ...rest } = link;
      const groups = groupsOf(link.key, link.groupEntities);
      return { ...rest, ...(groups.length > 0 ? { groupEntities: groups } : {}) };
    }),
  };
}

/** What the Layout projection removes. */
interface LayoutRemoval {
  /** The entities that the Inventory projection removes. */
  readonly entities: ReadonlySet<EntityKey>;
  /** The disabled Extension's Equipment_Kinds and Rack_Kinds. */
  readonly equipmentKinds: ReadonlySet<KindName>;
  readonly rackKinds: ReadonlySet<KindName>;
  /** The positions of the Rows that stay whatever they held, by Data_Hall identifier. */
  readonly keptRows: ReadonlyMap<string, ReadonlySet<number>>;
}

/**
 * The Layout without the removed Equipment items, without the Racks of the removed Rack_Kinds, and
 * without each Row that held at least one Rack and only such Racks, apart from the kept Rows.
 */
function projectLayout(layout: Layout, removal: LayoutRemoval): Layout {
  return {
    dataHalls: layout.dataHalls.map(
      (dataHall): DataHall => ({
        ...dataHall,
        rows: dataHall.rows.flatMap((row) => {
          const racks = row.racks
            .filter(({ rackKind }) => !removal.rackKinds.has(rackKind))
            .map((rack) => ({
              ...rack,
              placements: rack.placements.filter(
                ({ entityKey, equipmentKind }) =>
                  !removal.entities.has(entityKey) && !removal.equipmentKinds.has(equipmentKind),
              ),
            }));
          const kept = removal.keptRows.get(dataHall.id)?.has(row.position) === true;
          return !kept && row.racks.length > 0 && racks.length === 0 ? [] : [{ ...row, racks }];
        }),
      }),
    ),
  };
}

/** The parts of an Inventory that the Inventory projection is checked on. */
function itemsOf(inventory: Inventory): Pick<Inventory, "entities" | "components" | "links"> {
  return {
    entities: inventory.entities,
    components: inventory.components,
    links: inventory.links,
  };
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

interface ConservativeCase {
  readonly registry: ExtensionRegistry;
  readonly layoutCase: LayoutInputCase;
  /** The case's Inventory projected onto the Compute_Extension and restamped. */
  readonly computeReceipts: InventoryReceiptsCase;
  readonly configuredRules: readonly ConfiguredHealthRule[];
  /** One raw report of one Cloud_Connection of the registry's kinds. */
  readonly raw: RawConnectionCase;
}

const arbRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
  { arbitrary: arbInventoryRegistry, weight: 3 },
);

const arbConservativeCase: fc.Arbitrary<ConservativeCase> = fc
  .record({ registry: arbRegistry, fromMapper: fc.boolean() })
  .chain(({ registry, fromMapper }) =>
    arbLayoutInput(fromMapper ? { registry, mapper: mapLayout } : { registry }).chain(
      (layoutCase) =>
        fc
          .record({
            computeReceipts: arbInventoryReceipts(
              projectInventory(layoutCase.input.inventory, COMPUTE_REGISTRY),
            ),
            configuredRules: arbConfiguredHealthRulesFor(COMPUTE_REGISTRY),
            raw: arbRawInventory({ registry, minConnections: 1, maxConnections: 1 }).map(
              ({ connections }) => {
                const [connection] = connections;
                if (connection === undefined) {
                  throw new Error("arbRawInventory gives at least one Cloud_Connection");
                }
                return connection;
              },
            ),
          })
          .map((parts): ConservativeCase => ({ registry, layoutCase, ...parts })),
    ),
  );

// ---------------------------------------------------------------------------------------------
// Mappings and checks
// ---------------------------------------------------------------------------------------------

function mapWith(input: MapLayoutInput, registry: ExtensionRegistry): Layout {
  return mapLayout({ ...input, declarations: registry.declarations }).layout;
}

/**
 * The positions of the Rows that the Layout_Definition lists without an Availability_Zone, in the
 * Data_Hall that it names, by Data_Hall identifier. The Layout_Mapper creates them as listed
 * (administration Requirement 3, criteria 16 and 20), so Req 9.17 covers the Rows that the
 * Layout_Mapper derives and not these (user decision, 2026-11-26, task 7.12).
 */
function listedRowsOfNone(input: MapLayoutInput): ReadonlyMap<string, ReadonlySet<number>> {
  return listedRowPositions(input, (row) => row.availabilityZone === null);
}

/**
 * The positions of the Rows that the Layout_Definition lists without listing a Rack in them, by
 * Data_Hall identifier. The Layout_Mapper creates each of them whichever Extensions are enabled
 * (administration Requirement 3, criterion 20), so the Row removal of Req 9.19 does not apply to
 * them (user decision, 2026-11-26, task 7.12).
 */
function listedRowsWithoutRacks(input: MapLayoutInput): ReadonlyMap<string, ReadonlySet<number>> {
  const rackRows = new Set(
    soleLayoutDefinition(input)?.racks.map(({ rowPosition }) => rowPosition),
  );
  return listedRowPositions(input, ({ position }) => !rackRows.has(position));
}

/** The positions of the listed Rows that pass `test`, in the Data_Hall of the Layout_Definition. */
function listedRowPositions(
  input: MapLayoutInput,
  test: (row: LayoutDefinitionRow) => boolean,
): ReadonlyMap<string, ReadonlySet<number>> {
  const definition = soleLayoutDefinition(input);
  if (definition === null || definition.connectionId !== input.inventory.connectionId) {
    return new Map();
  }
  const positions = new Set(definition.rows.filter(test).map(({ position }) => position));
  return new Map([[dataHallId(definition.connectionId, definition.regionName), positions]]);
}

/** The ways in which a Layout of the Compute_Extension alone breaks Req 9.17, as readable lines. */
function computeOnlyViolations(layout: Layout, input: MapLayoutInput): string[] {
  const { inventory } = input;
  const byKey = new Map<ItemKey, Entity>(inventory.entities.map((entity) => [entity.key, entity]));
  const listedOfNone = listedRowsOfNone(input);
  const violations: string[] = [];
  for (const dataHall of layout.dataHalls) {
    for (const row of dataHall.rows) {
      if (
        row.availabilityZone === null &&
        listedOfNone.get(dataHall.id)?.has(row.position) !== true
      ) {
        violations.push(`Row ${row.id} holds no Availability_Zone`);
      }
      for (const rack of row.racks) {
        if (rack.rackKind !== COMPUTE_KINDS.hostRack && rack.rackKind !== COMPUTE_KINDS.vmRack) {
          violations.push(`Rack ${rack.id} is a ${rack.rackKind}`);
        }
        for (const { entityKey, equipmentKind } of rack.placements) {
          const entity = byKey.get(entityKey);
          const expected =
            entity !== undefined && isHost(entity)
              ? { equipment: COMPUTE_KINDS.hostServer, rack: COMPUTE_KINDS.hostRack }
              : entity !== undefined && isVm(entity)
                ? { equipment: COMPUTE_KINDS.vmServer, rack: COMPUTE_KINDS.vmRack }
                : undefined;
          if (
            expected === undefined ||
            equipmentKind !== expected.equipment ||
            rack.rackKind !== expected.rack
          ) {
            violations.push(
              `Rack ${rack.id} (${rack.rackKind}) holds ${equipmentKind} of ${entityKey} (${entity?.kind ?? "absent"})`,
            );
          }
        }
      }
    }
  }
  return violations;
}

/** The ways in which the health of a Layout of the Compute_Extension alone breaks Req 9.18. */
function computeHealthViolations(layout: Layout, health: HealthResult): string[] {
  const violations: string[] = [];
  const serverState = (entityKey: EntityKey): HealthState | undefined => {
    const server = health.equipment.get(entityKey)?.state;
    const entity = health.items.get(entityKey)?.state;
    if (server === undefined || server !== entity) {
      violations.push(`Server of ${entityKey} is ${server}, its Host or VM ${entity}`);
    }
    return server;
  };
  const worst = (states: readonly (HealthState | undefined)[]): HealthState =>
    mostSevere(states.filter((state): state is HealthState => state !== undefined)) ?? "Healthy";
  const check = (what: string, actual: HealthState | undefined, expected: HealthState): void => {
    if (actual !== expected) {
      violations.push(`${what} is ${actual}, the worst of its Servers ${expected}`);
    }
  };
  for (const dataHall of layout.dataHalls) {
    const hallStates: (HealthState | undefined)[] = [];
    for (const row of dataHall.rows) {
      const rowStates: (HealthState | undefined)[] = [];
      for (const rack of row.racks) {
        const rackStates = rack.placements.map(({ entityKey }) => serverState(entityKey));
        check(`Rack ${rack.id}`, health.racks.get(rack.id)?.state, worst(rackStates));
        rowStates.push(...rackStates);
      }
      check(`Row ${row.id}`, health.rows.get(row.id)?.state, worst(rowStates));
      hallStates.push(...rowStates);
    }
    check(`Data_Hall ${dataHall.id}`, health.dataHalls.get(dataHall.id)?.state, worst(hallStates));
  }
  return violations;
}

/** The outcome of one disabling, for the checks and the coverage test. */
interface DisablingOutcome {
  readonly name: string;
  readonly enabled: Layout;
  readonly expected: Layout;
  readonly actual: Layout;
  readonly inventory: Inventory;
  readonly projected: Inventory;
  /** The raw report normalized with the Extension enabled, projected, and with it disabled. */
  readonly rawProjected: Inventory;
  readonly rawDisabled: Inventory;
  readonly rawEnabled: Inventory;
}

function disable(c: ConservativeCase, disabling: Disabling, enabled: Layout): DisablingOutcome {
  const { input } = c.layoutCase;
  const projected = projectInventory(input.inventory, disabling.registry);
  const kept = new Set<EntityKey>(projected.entities.map(({ key }) => key));
  const removed = new Set<EntityKey>(
    input.inventory.entities.map(({ key }) => key).filter((key) => !kept.has(key)),
  );
  const actual = mapLayout({
    ...input,
    inventory: projected,
    previousLayout: enabled,
    declarations: disabling.registry.declarations,
  }).layout;
  const expected = projectLayout(enabled, {
    entities: removed,
    equipmentKinds: disabling.equipmentKinds,
    rackKinds: disabling.rackKinds,
    keptRows: listedRowsWithoutRacks(input),
  });
  const rawEnabled = normalizeConnection(c.registry, c.raw).inventory;
  return {
    name: disabling.name,
    enabled,
    expected,
    actual,
    inventory: input.inventory,
    projected,
    rawProjected: projectInventory(rawEnabled, disabling.registry),
    rawDisabled: normalizeConnection(disabling.registry, c.raw).inventory,
    rawEnabled,
  };
}

// ---------------------------------------------------------------------------------------------
// Coverage helpers
// ---------------------------------------------------------------------------------------------

function racksOf(layout: Layout): number {
  return layout.dataHalls
    .flatMap(({ rows }) => rows)
    .reduce((count, { racks }) => count + racks.length, 0);
}

function rowsOf(layout: Layout): number {
  return layout.dataHalls.reduce((count, { rows }) => count + rows.length, 0);
}

function placementsOf(layout: Layout): number {
  return layout.dataHalls
    .flatMap(({ rows }) => rows)
    .flatMap(({ racks }) => racks)
    .reduce((count, { placements }) => count + placements.length, 0);
}

function rackKindsIn(layout: Layout): Set<KindName> {
  return new Set(
    layout.dataHalls
      .flatMap(({ rows }) => rows)
      .flatMap(({ racks }) => racks)
      .map(({ rackKind }) => rackKind),
  );
}

/** The number of pair relationships, by holder and other end, in an Inventory. */
function pairCount(inventory: Pick<Inventory, "entities" | "components">): number {
  let count = 0;
  for (const holder of [...inventory.entities, ...inventory.components]) {
    for (const others of Object.values(holder.pairAssociations ?? {})) {
      count += others.length;
    }
  }
  return count;
}

/** Whether a holder that stays keeps fewer pair relationships after the projection. */
function remainingHolderLostPairs(before: Inventory, after: Inventory): boolean {
  const count = (pairs: PairAssociations | undefined): number =>
    Object.values(pairs ?? {}).reduce((total, others) => total + others.length, 0);
  const afterPairs = new Map<ItemKey, PairAssociations | undefined>(
    [...after.entities, ...after.components].map((holder) => [holder.key, holder.pairAssociations]),
  );
  return [...before.entities, ...before.components].some(
    (holder) =>
      afterPairs.has(holder.key) &&
      count(afterPairs.get(holder.key)) < count(holder.pairAssociations),
  );
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

/**
 * Each case maps one Layout three times and once more per Extension that can be disabled, computes
 * health once, and normalizes one report three times and twice more per such Extension; slower
 * while `npm test` runs every test file in parallel.
 */
const TEST_TIMEOUT_MS = 180_000;

describe("Feature: hall-model, Property 33: Conservative extension", () => {
  it(
    "maps the Compute_Extension alone to Host_Racks, VM_Racks, and Servers with worst-wins health, no Extension to no Rack, and one Extension disabled to the projection of the Layout with it enabled",
    () => {
      fc.assert(
        fc.property(arbConservativeCase, (c) => {
          const { input } = c.layoutCase;
          const enabled = mapLayout(input).layout;

          // 1. The Compute_Extension alone (Req 9.17, 9.18).
          const computeLayout = mapWith(input, COMPUTE_REGISTRY);
          expect(computeOnlyViolations(computeLayout, input)).toStrictEqual([]);
          const computeRaw = normalizeConnection(COMPUTE_REGISTRY, c.raw).inventory;
          expect(computeRaw.components).toStrictEqual([]);
          expect(computeRaw.links).toStrictEqual([]);
          expect(computeRaw.entities.filter((entity) => !isHost(entity) && !isVm(entity))).toEqual(
            [],
          );
          const health = computeHealth({
            inventory: c.computeReceipts.inventory,
            layout: computeLayout,
            configuredRules: c.configuredRules,
            declarations: COMPUTE_REGISTRY.declarations,
            now: c.computeReceipts.clock.now,
            refreshIntervalMs: c.computeReceipts.clock.refreshIntervalMs,
          });
          expect(computeHealthViolations(computeLayout, health)).toStrictEqual([]);

          // 2. No Extension (Req 9.36).
          const emptyLayout = mapWith(input, EMPTY_REGISTRY);
          expect(racksOf(emptyLayout)).toBe(0);
          expect(itemsOf(normalizeConnection(EMPTY_REGISTRY, c.raw).inventory)).toStrictEqual({
            entities: [],
            components: [],
            links: [],
          });

          // 3. Each Extension disabled in turn (Req 9.19).
          for (const disabling of disablingsOf(c.registry).allowed) {
            const outcome = disable(c, disabling, enabled);
            expect(outcome.actual, `the Layout with ${disabling.name} disabled`).toStrictEqual(
              outcome.expected,
            );
            expect(
              itemsOf(outcome.rawDisabled),
              `the Inventory with ${disabling.name} disabled`,
            ).toStrictEqual(itemsOf(outcome.rawProjected));
          }
        }),
        { numRuns: 150 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates disablings of the fixture, of the Compute_Extension, and of generated Extensions that remove Racks, Rows, and pair relationships, blocked disablings, Layout_Definitions, and Compute-only Layouts with both Rack_Kinds and non-Healthy Racks",
    () => {
      const cases = fc.sample(arbConservativeCase, { numRuns: 150, seed: 3_317 });
      const counts = {
        disablings: 0,
        fixtureDisabled: 0,
        computeDisabled: 0,
        generatedDisabled: 0,
        blocked: 0,
        racksRemoved: 0,
        rowsRemoved: 0,
        equipmentRemoved: 0,
        layoutPairsRemoved: 0,
        rawPairsRemoved: 0,
        rawItemsRemoved: 0,
        withEntries: 0,
        computeBothRackKinds: 0,
        computeDroppedOtherRacks: 0,
        computeNonHealthyRack: 0,
        computeListedRowOfNone: 0,
        emptyIgnoresEquipment: 0,
      };
      for (const c of cases) {
        const { input } = c.layoutCase;
        const enabled = mapLayout(input).layout;
        const { allowed, blocked } = disablingsOf(c.registry);
        counts.blocked += blocked.length;
        if ((soleLayoutDefinition(input)?.entries.length ?? 0) > 0) {
          counts.withEntries += 1;
        }

        const computeLayout = mapWith(input, COMPUTE_REGISTRY);
        const computeKinds = rackKindsIn(computeLayout);
        if (computeKinds.has(COMPUTE_KINDS.hostRack) && computeKinds.has(COMPUTE_KINDS.vmRack)) {
          counts.computeBothRackKinds += 1;
        }
        if (
          computeLayout.dataHalls.some(({ rows }) =>
            rows.some(({ availabilityZone }) => availabilityZone === null),
          )
        ) {
          counts.computeListedRowOfNone += 1;
        }
        const otherKinds = [...rackKindsIn(input.previousLayout)].filter(
          (kind) => kind !== COMPUTE_KINDS.hostRack && kind !== COMPUTE_KINDS.vmRack,
        );
        if (otherKinds.length > 0) {
          counts.computeDroppedOtherRacks += 1;
        }
        const health = computeHealth({
          inventory: c.computeReceipts.inventory,
          layout: computeLayout,
          configuredRules: c.configuredRules,
          declarations: COMPUTE_REGISTRY.declarations,
          now: c.computeReceipts.clock.now,
          refreshIntervalMs: c.computeReceipts.clock.refreshIntervalMs,
        });
        if ([...health.racks.values()].some(({ state }) => state !== "Healthy")) {
          counts.computeNonHealthyRack += 1;
        }
        if (c.registry.declarations.length > 0 && placementsOf(enabled) > 0) {
          counts.emptyIgnoresEquipment += 1;
        }

        for (const disabling of allowed) {
          const outcome = disable(c, disabling, enabled);
          counts.disablings += 1;
          if (disabling.name === FIXTURE_EXTENSION_NAME) {
            counts.fixtureDisabled += 1;
          } else if (disabling.name === COMPUTE_EXTENSION_NAME) {
            counts.computeDisabled += 1;
          } else {
            counts.generatedDisabled += 1;
          }
          if (racksOf(outcome.expected) < racksOf(enabled)) {
            counts.racksRemoved += 1;
          }
          if (rowsOf(outcome.expected) < rowsOf(enabled)) {
            counts.rowsRemoved += 1;
          }
          if (placementsOf(outcome.expected) < placementsOf(enabled)) {
            counts.equipmentRemoved += 1;
          }
          if (remainingHolderLostPairs(outcome.inventory, outcome.projected)) {
            counts.layoutPairsRemoved += 1;
          }
          if (pairCount(outcome.rawDisabled) < pairCount(outcome.rawEnabled)) {
            counts.rawPairsRemoved += 1;
          }
          const size = (inventory: Inventory): number =>
            inventory.entities.length + inventory.components.length + inventory.links.length;
          if (size(outcome.rawDisabled) < size(outcome.rawEnabled)) {
            counts.rawItemsRemoved += 1;
          }
        }
      }
      expect(counts.fixtureDisabled).toBeGreaterThan(0);
      expect(counts.computeDisabled).toBeGreaterThan(0);
      expect(counts.generatedDisabled).toBeGreaterThan(0);
      expect(counts.blocked).toBeGreaterThan(0);
      expect(counts.racksRemoved).toBeGreaterThan(0);
      expect(counts.rowsRemoved).toBeGreaterThan(0);
      expect(counts.equipmentRemoved).toBeGreaterThan(0);
      expect(counts.layoutPairsRemoved).toBeGreaterThan(0);
      expect(counts.rawPairsRemoved).toBeGreaterThan(0);
      expect(counts.rawItemsRemoved).toBeGreaterThan(0);
      expect(counts.withEntries).toBeGreaterThan(0);
      expect(counts.computeBothRackKinds).toBeGreaterThan(0);
      expect(counts.computeDroppedOtherRacks).toBeGreaterThan(0);
      expect(counts.computeNonHealthyRack).toBeGreaterThan(0);
      // A Row of none under the Compute_Extension alone comes only from a Layout_Definition.
      expect(counts.computeListedRowOfNone).toBeGreaterThan(0);
      expect(counts.emptyIgnoresEquipment).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
