// Feature: hall-model, Property 29: Inventory structure validity.
// For all raw reports and Topology_Definition entries (valid and invalid), the normalized Inventory
// contains only kinds that enabled Extension_Declarations declare, contains each Component as part
// of exactly one entity whose Equipment_Kind the Component_Kind lists, and contains each Link as a
// connection between two distinct Components of one Data_Hall whose Component_Kinds the Link_Kind
// lists; every item that violates these rules, and every membership whose member is not of a
// member kind or whose Group_Entity is missing or of the wrong entity kind, is skipped and recorded
// with its key and problem. Every pair Association_Kind relationship that the normalized Inventory
// keeps has both ends in that Inventory, in the same Data_Hall or in different ones, and each end
// of a kind that the Association_Kind allows at that end, and no holder keeps more than one
// relationship of an `atMostOneOtherEnd` Association_Kind, so no VM keeps more than one
// Hosting_Association; every other pair relationship that the raw reports or entries carry is
// skipped and recorded with its Association_Kind, the keys of its two Hall_Items, and the problem.
// The recorded problems hold exactly one `incomplete-data` problem for each record of incomplete
// data that the raw report carries, with the kind and the Region that the record names. No two
// items of the normalized Inventory share a key: every item whose provider identifier repeats one
// already in the Cloud_Connection's Inventory, apart from a Topology_Definition item that a
// reported item supersedes, is skipped and recorded with its key and the problem. The normalized
// Inventory's Regions are the reported Regions and the Region of every kept entity, and its
// Availability_Zones are the reported Availability_Zones and the Availability_Zone of every kept
// entity that belongs to one.
//
// **Validates: Requirements 2.7, 2.10, 9.11, 9.13, 9.14, 9.15, 9.16, 9.24, 9.32**
//
// How the test reads the property:
// - The clauses about what the Inventory holds are checked on the normalized Inventory itself,
//   against the declarations of the registry, whatever the arbitrary meant to inject.
// - The clause "skipped and recorded" applies to the structure violations of Req 9.13 to 9.16
//   (Components and Links), 9.24 (memberships), and 9.32 (pair relationships), and to the repeated
//   provider identifiers that the property names in its own sentence (Req 2.7). An item or a
//   relationship of an undeclared kind is only left out, and the test checks that the Inventory
//   holds none of that kind: Req 9.11 asks only that the Inventory hold no such item, Req 9.10 and
//   9.34 leave items out by kind without asking for a record, design choice 16 has normalization
//   drop items of undeclared kinds, and the design's Error Handling records malformed items under
//   Req 9.15, 9.16, 9.24, and 9.32 only.
// - Each injected fault must be recorded as `expectedProblems` gives it, with a problem text that
//   names the skipped item's key, and the recorded problems must be exactly those of the injected
//   faults, so that no valid item is reported to Administrators as skipped.
// - The arbitrary of task 4.4 injects faults into reported items only, so the second property adds
//   invalid Topology_Definition entries to the reports of the fixture Extension, whose declaration
//   is the only one with Topology_Definition entries.
import {
  type AssociationKindDecl,
  COMPUTE_KINDS,
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EntityKey,
  type IncompleteData,
  type Inventory,
  type ItemKey,
  type KindName,
  type Link,
  type MembershipAssociationKindDecl,
  type ProviderId,
  type TopologyItem,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbInventoryRegistry,
  arbRawInventory,
  type ExpectedProblem,
  FIXTURE_REGISTRY,
  normalizeConnection,
  type RawConnectionCase,
  type RawInventoryCase,
} from "../../test/support/arb/inventory.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { componentKey, dataHallId, entityKey, linkKey } from "../core/keys.js";
import type { ExtensionRegistry, ResolvedKind } from "../extensions/registry.js";
import type { NormalizeResult, StructureProblem } from "./normalize.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The JSON text of a value with the members of every object in ascending order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((name) => record[name] !== undefined)
      .sort(compareText)
      .map((name) => `${JSON.stringify(name)}:${canonical(record[name])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The values as a sorted list of canonical texts, for comparisons of multisets. */
function sortedTexts(values: readonly unknown[]): string[] {
  return values.map(canonical).sort(compareText);
}

/** A recorded problem without its text, in the form of `expectedProblems` with the connection. */
function withoutText(problem: StructureProblem): string {
  return canonical(
    Object.fromEntries(Object.entries(problem).filter(([name]) => name !== "problem")),
  );
}

/** The key of the item that a problem names first: the skipped item, the member, or the holder. */
function primaryKey(problem: ExpectedProblem): ItemKey {
  switch (problem.kind) {
    case "duplicate-provider-id-skipped":
      return problem.key;
    case "component-skipped":
      return problem.componentKey;
    case "link-skipped":
      return problem.linkKey;
    case "membership-skipped":
      return problem.memberKey;
    case "pair-association-skipped":
      return problem.keys[0];
  }
}

function isMembershipDecl(decl: AssociationKindDecl): decl is MembershipAssociationKindDecl {
  return decl.membershipGroupEntityKind !== undefined;
}

/** The kind of that name in the category, among the kinds of the enabled declarations. */
function declared<C extends ResolvedKind["category"]>(
  registry: ExtensionRegistry,
  name: KindName,
  category: C,
  what: string,
): Extract<ResolvedKind, { category: C }> {
  const kind = registry.kind(name);
  if (kind?.category !== category) {
    throw new Error(`${what} is of the kind ${name}, which no enabled declaration declares`);
  }
  return kind as Extract<ResolvedKind, { category: C }>;
}

function present<K, V>(map: ReadonlyMap<K, V>, key: K, what: string): V {
  const value = map.get(key);
  if (value === undefined) {
    throw new Error(`the Inventory holds no ${what} ${String(key)}`);
  }
  return value;
}

function pickFrom<T>(items: readonly T[], pick: number): T | undefined {
  return items.length === 0 ? undefined : items[pick % items.length];
}

// ---------------------------------------------------------------------------------------------
// The clauses about what the normalized Inventory holds
// ---------------------------------------------------------------------------------------------

/** The kept items by key, with the kind under which Association_Kinds name each one. */
interface KeptIndex {
  readonly keys: ReadonlySet<ItemKey>;
  readonly entities: ReadonlyMap<ItemKey, Entity>;
  readonly components: ReadonlyMap<ItemKey, Component>;
  readonly links: ReadonlyMap<ItemKey, Link>;
  /**
   * The Equipment_Kind of an entity (undefined for an entity without Equipment), and the
   * Component_Kind or Link_Kind of a Component or Link.
   */
  readonly endKinds: ReadonlyMap<ItemKey, KindName | undefined>;
}

/**
 * Checks the kept items: one key each, derived from the Cloud_Connection identifier and the
 * provider identifier (Req 2.7); only declared kinds (Req 9.11); each Component on one entity whose
 * Equipment_Kind its Component_Kind lists (Req 9.13); each Link between two different Components
 * of one Data_Hall, of Component_Kinds that its Link_Kind lists (Req 9.14).
 */
function checkItems(
  registry: ExtensionRegistry,
  connectionId: ConnectionId,
  inventory: Inventory,
): KeptIndex {
  const keys: ItemKey[] = [
    ...inventory.entities.map(({ key }) => key),
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ];
  const keySet = new Set<ItemKey>(keys);
  expect(keySet.size, "two items of the Inventory share a key").toBe(keys.length);

  const entities = new Map<ItemKey, Entity>();
  const components = new Map<ItemKey, Component>();
  const links = new Map<ItemKey, Link>();
  const endKinds = new Map<ItemKey, KindName | undefined>();
  const hallOf = new Map<ItemKey, DataHallId>();

  for (const entity of inventory.entities) {
    expect(entity.key).toBe(entityKey(connectionId, entity.providerId));
    const kind = declared(registry, entity.kind, "entity", `the entity ${entity.key}`);
    entities.set(entity.key, entity);
    endKinds.set(entity.key, kind.equipmentKind);
  }

  for (const component of inventory.components) {
    expect(component.key).toBe(componentKey(connectionId, component.providerId));
    const what = `the Component ${component.key}`;
    const kind = declared(registry, component.kind, "component", what);
    const entity = present(entities, component.entityKey, `entity of ${what}, the entity`);
    const equipmentKind = endKinds.get(entity.key);
    expect(
      equipmentKind !== undefined && kind.decl.equipmentKinds.includes(equipmentKind),
      `${what} is part of the ${entity.kind} ${entity.key}, whose Equipment_Kind ` +
        `${equipmentKind ?? "(none)"} its Component_Kind does not list`,
    ).toBe(true);
    components.set(component.key, component);
    endKinds.set(component.key, component.kind);
    hallOf.set(component.key, dataHallId(connectionId, entity.region));
  }

  for (const link of inventory.links) {
    expect(link.key).toBe(linkKey(connectionId, link.providerId));
    const what = `the Link ${link.key}`;
    const kind = declared(registry, link.kind, "link", what);
    const [firstKey, secondKey] = link.endpoints;
    expect(firstKey, `${what} connects a Component to itself`).not.toBe(secondKey);
    for (const endpoint of link.endpoints) {
      const component = present(
        components,
        endpoint,
        `Component that ${what} names, the Component`,
      );
      expect(kind.decl.componentKinds, `${what} names ${endpoint}`).toContain(component.kind);
    }
    expect(hallOf.get(firstKey), `${what} connects two Data_Halls`).toBe(hallOf.get(secondKey));
    links.set(link.key, link);
    endKinds.set(link.key, link.kind);
  }

  return { keys: keySet, entities, components, links, endKinds };
}

/** The group entities of each kept member. */
function membersOf(index: KeptIndex): { key: ItemKey; groups: readonly EntityKey[] }[] {
  return [
    ...[...index.entities.values()].map(({ key, groupEntities }) => ({
      key,
      groups: groupEntities ?? [],
    })),
    ...[...index.components.values()].map(({ key, groupEntities }) => ({
      key,
      groups: groupEntities,
    })),
    ...[...index.links.values()].map(({ key, groupEntities }) => ({
      key,
      groups: groupEntities ?? [],
    })),
  ];
}

/** Each kept membership has a member of a member kind and a group entity of the group kind (Req 9.24). */
function checkMemberships(registry: ExtensionRegistry, index: KeptIndex): void {
  const membershipKinds = registry.declarations
    .flatMap(({ associationKinds }) => associationKinds)
    .flatMap(({ decl }) => (isMembershipDecl(decl) ? [decl] : []));
  for (const { key, groups } of membersOf(index)) {
    const memberKind = index.endKinds.get(key);
    for (const groupKey of groups) {
      const group = present(index.entities, groupKey, `group entity of ${key}, the entity`);
      expect(
        membershipKinds.some(
          (decl) =>
            decl.membershipGroupEntityKind === group.kind &&
            memberKind !== undefined &&
            decl.memberKinds.includes(memberKind),
        ),
        `${key} of kind ${memberKind ?? "(no Equipment)"} keeps a membership in the ` +
          `${group.kind} ${groupKey}, which no membership Association_Kind allows`,
      ).toBe(true);
    }
  }
}

/**
 * Each kept pair relationship has both ends in the Inventory, each of a kind that its declared pair
 * Association_Kind allows at that end, and a holder keeps at most one relationship of an
 * `atMostOneOtherEnd` Association_Kind, so no VM keeps more than one Hosting_Association (Req 9.32).
 */
function checkPairs(registry: ExtensionRegistry, index: KeptIndex): void {
  const holders = [...index.entities.values(), ...index.components.values()];
  for (const holder of holders) {
    const holderKind = index.endKinds.get(holder.key);
    for (const [name, others] of Object.entries(holder.pairAssociations ?? {})) {
      const what = `the ${name} relationships of ${holder.key}`;
      const { decl } = declared(registry, name as KindName, "association", what);
      if (isMembershipDecl(decl)) {
        throw new Error(`${what} are kept as pair relationships of a membership Association_Kind`);
      }
      expect(
        holderKind !== undefined && decl.holderKinds.includes(holderKind),
        `${what}: the holder is of kind ${holderKind ?? "(no Equipment)"}`,
      ).toBe(true);
      if (decl.atMostOneOtherEnd === true) {
        expect(others.length, `${what} name more than one other end`).toBeLessThanOrEqual(1);
      }
      for (const other of others) {
        expect(index.keys.has(other), `${what} name ${other}, which is absent`).toBe(true);
        const otherKind = index.endKinds.get(other);
        expect(
          otherKind !== undefined && decl.otherEndKinds.includes(otherKind),
          `${what} name ${other} of kind ${otherKind ?? "(no Equipment)"}`,
        ).toBe(true);
      }
    }
  }
  for (const vm of index.entities.values()) {
    if (vm.kind === COMPUTE_KINDS.vm) {
      const hosts = vm.pairAssociations?.[COMPUTE_KINDS.hostingAssociation] ?? [];
      expect(hosts.length, `the VM ${vm.key} keeps more than one Hosting_Association`).toBeLessThan(
        2,
      );
    }
  }
}

/**
 * The Regions are the reported ones and the Region of every kept entity, and the
 * Availability_Zones the reported ones and the zone of every kept entity that has one, each once
 * (Req 2.10).
 */
function checkRegionsAndZones(connection: RawConnectionCase, inventory: Inventory): void {
  const { raw } = connection;
  const regions = inventory.regions.map(({ name }) => name);
  const expectedRegions = new Set([
    ...raw.regions.map(({ name }) => name),
    ...inventory.entities.map(({ region }) => region),
  ]);
  expect(sortedTexts(regions), "the Regions").toEqual(sortedTexts([...expectedRegions]));

  const zones = inventory.availabilityZones.map(({ name, region }) => canonical({ name, region }));
  const expectedZones = new Set([
    ...raw.availabilityZones.map(({ name, region }) => canonical({ name, region })),
    ...inventory.entities.flatMap(({ availabilityZone, region }) =>
      availabilityZone === undefined || availabilityZone === "none"
        ? []
        : [canonical({ name: availabilityZone, region })],
    ),
  ]);
  expect([...zones].sort(compareText), "the Availability_Zones").toEqual(
    [...expectedZones].sort(compareText),
  );
}

/** One `incomplete-data` problem for each `incompleteReads` entry, with its kind and Region. */
function checkIncompleteData(connection: RawConnectionCase, result: NormalizeResult): void {
  const records = [...result.problems, ...result.incompleteData].filter(
    (problem): problem is IncompleteData => problem.kind === "incomplete-data",
  );
  expect(
    sortedTexts(
      records.map(({ connectionId, itemKind, region, problem }) => ({
        connectionId,
        itemKind,
        region,
        problem,
      })),
    ),
    "the incomplete-data problems",
  ).toEqual(
    sortedTexts(
      connection.raw.incompleteReads.map(({ kind, region, problem }) => ({
        connectionId: connection.connectionId,
        itemKind: kind,
        region,
        problem,
      })),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// The clauses about skipped and recorded items
// ---------------------------------------------------------------------------------------------

/** Whether the Inventory shows the skip that the expected problem records. */
function skipShown(problem: ExpectedProblem, index: KeptIndex): boolean {
  switch (problem.kind) {
    case "duplicate-provider-id-skipped":
      // One item stays under the key, and the uniqueness of keys leaves no room for the other.
      return index.keys.has(problem.key);
    case "component-skipped":
      return !index.keys.has(problem.componentKey);
    case "link-skipped":
      return !index.keys.has(problem.linkKey);
    case "membership-skipped":
      return !membersOf(index).some(
        ({ key, groups }) => key === problem.memberKey && groups.includes(problem.groupEntityKey),
      );
    case "pair-association-skipped": {
      const [holderKey, otherKey] = problem.keys;
      const holder = index.entities.get(holderKey) ?? index.components.get(holderKey);
      return !(holder?.pairAssociations?.[problem.associationKind] ?? []).includes(otherKey);
    }
  }
}

/**
 * Each expected problem is recorded with the Cloud_Connection and a problem text that names the
 * key, and its item or relationship is skipped; the recorded problems are exactly the expected ones.
 */
function checkRecords(
  connectionId: ConnectionId,
  result: NormalizeResult,
  index: KeptIndex,
  expected: readonly ExpectedProblem[],
): void {
  const recorded = new Map<string, StructureProblem>();
  for (const problem of result.problems) {
    recorded.set(withoutText(problem), problem);
  }
  for (const problem of expected) {
    const text = canonical({ connectionId, ...problem });
    const record = recorded.get(text);
    expect(record, `no record ${text} among ${JSON.stringify([...recorded.keys()])}`).toBeDefined();
    expect(record?.problem, `the problem text of ${text}`).toContain(primaryKey(problem));
    expect(skipShown(problem, index), `the Inventory does not show the skip of ${text}`).toBe(true);
  }
  expect(result.problems.map(withoutText).sort(compareText), "the recorded problems").toEqual(
    expected.map((problem) => canonical({ connectionId, ...problem })).sort(compareText),
  );
}

/** The Inventory holds no item and no pair relationship of each undeclared kind (Req 9.11). */
function checkUndeclaredKinds(connection: RawConnectionCase, index: KeptIndex): void {
  for (const fault of connection.faults) {
    const kind = fault.undeclaredKind;
    if (kind === undefined) {
      continue;
    }
    const items = [
      ...index.entities.values(),
      ...index.components.values(),
      ...index.links.values(),
    ];
    expect(
      items.filter((item) => item.kind === kind).map(({ key }) => key),
      `items of the undeclared kind ${kind}`,
    ).toEqual([]);
    const holders = [...index.entities.values(), ...index.components.values()];
    expect(
      holders
        .filter((holder) => holder.pairAssociations?.[kind] !== undefined)
        .map(({ key }) => key),
      `holders of relationships of the undeclared kind ${kind}`,
    ).toEqual([]);
  }
}

/** Every clause of Property 29 for one normalized Cloud_Connection. */
function checkProperty29(
  registry: ExtensionRegistry,
  connection: RawConnectionCase,
  result: NormalizeResult,
  extraExpected: readonly ExpectedProblem[] = [],
): void {
  const { connectionId } = connection;
  const index = checkItems(registry, connectionId, result.inventory);
  checkMemberships(registry, index);
  checkPairs(registry, index);
  checkRegionsAndZones(connection, result.inventory);
  checkIncompleteData(connection, result);
  checkRecords(connectionId, result, index, [
    ...connection.faults.flatMap(({ expectedProblems }) => expectedProblems),
    ...extraExpected,
  ]);
  checkUndeclaredKinds(connection, index);
  // A Topology_Definition item that a reported item supersedes is no repeated provider identifier.
  expect(sortedTexts(result.superseded), "the superseded Topology_Definition items").toEqual(
    sortedTexts(connection.superseded),
  );
}

// ---------------------------------------------------------------------------------------------
// Invalid Topology_Definition entries
// ---------------------------------------------------------------------------------------------

/** The invalid Topology_Definition entries that the second property adds. */
const TOPOLOGY_FAULT_LABELS = [
  /** A Component that names an entity that the Inventory does not hold (Req 9.15). */
  "component-without-entity",
  /** A Link that names a Component that the Inventory does not hold (Req 9.16). */
  "link-component-absent",
  /** A Link that connects a kept Component to itself (Req 9.14, 9.16). */
  "link-self-connection",
  /** A membership of a kept member in a group entity that the Inventory does not hold (Req 9.24). */
  "membership-group-entity-absent",
] as const;

type TopologyFaultLabel = (typeof TOPOLOGY_FAULT_LABELS)[number];

interface TopologyFaultChoice {
  readonly label: TopologyFaultLabel;
  /** Picks the kept item that the entry names, where it names one. */
  readonly pick: number;
}

interface TopologyFault {
  readonly label: TopologyFaultLabel;
  readonly entry: TopologyItem;
  readonly expected: ExpectedProblem;
}

type TopologyComponent = Extract<TopologyItem, { category: "component" }>;
type TopologyLink = Extract<TopologyItem, { category: "link" }>;

/**
 * The invalid entry of the choice for a Cloud_Connection whose valid normalized Inventory is
 * `base`, or undefined where `base` holds no item that the entry needs. Every provider identifier
 * that the entry gives is new: `topology-fault:` never begins a generated identifier, which ends in
 * `-` and a number.
 */
function topologyFault(
  connectionId: ConnectionId,
  base: Inventory,
  { label, pick }: TopologyFaultChoice,
  position: number,
): TopologyFault | undefined {
  const id = (what: string): ProviderId => `topology-fault:${position}:${what}`;
  const ports = base.components.filter(({ kind }) => kind === FIXTURE_KINDS.port);
  const cable = (endpoints: [ProviderId, ProviderId]): TopologyLink => ({
    category: "link",
    providerId: id("cable"),
    kind: FIXTURE_KINDS.cable,
    endpoints,
    healthSignals: [],
    fields: {},
  });
  const linkSkipped = (
    entry: TopologyLink,
    reason: "component-absent" | "self-connection",
  ): ExpectedProblem => ({
    kind: "link-skipped",
    linkKey: linkKey(connectionId, entry.providerId),
    linkKind: entry.kind,
    endpoints: [
      componentKey(connectionId, entry.endpoints[0]),
      componentKey(connectionId, entry.endpoints[1]),
    ],
    reason,
  });

  switch (label) {
    case "component-without-entity": {
      const missing = id("missing-entity");
      const entry: TopologyComponent = {
        category: "component",
        providerId: id("port"),
        kind: FIXTURE_KINDS.port,
        name: `topology port ${position}`,
        entityProviderId: missing,
        healthSignals: [],
        fields: { mac: `02:00:00:00:00:${(position % 256).toString(16).padStart(2, "0")}` },
      };
      return {
        label,
        entry,
        expected: {
          kind: "component-skipped",
          componentKey: componentKey(connectionId, entry.providerId),
          componentKind: entry.kind,
          entityKeys: [entityKey(connectionId, missing)],
          reason: "no-entity",
        },
      };
    }
    case "link-component-absent": {
      const missing = id("missing-port");
      const other = pickFrom(ports, pick)?.providerId ?? id("other-missing-port");
      const entry = cable(pick % 2 === 0 ? [missing, other] : [other, missing]);
      return { label, entry, expected: linkSkipped(entry, "component-absent") };
    }
    case "link-self-connection": {
      const port = pickFrom(ports, pick);
      if (port === undefined) {
        return undefined;
      }
      const entry = cable([port.providerId, port.providerId]);
      return { label, entry, expected: linkSkipped(entry, "self-connection") };
    }
    case "membership-group-entity-absent": {
      // A member without kept memberships, so that no reported membership supersedes the entry.
      const memberKinds: readonly KindName[] = [
        FIXTURE_KINDS.port,
        FIXTURE_KINDS.interface,
        FIXTURE_KINDS.cable,
      ];
      const members = [
        ...base.components.filter(({ groupEntities }) => groupEntities.length === 0),
        ...base.links.filter(({ groupEntities }) => (groupEntities ?? []).length === 0),
      ].filter(({ kind }) => memberKinds.includes(kind));
      const member = pickFrom(members, pick);
      if (member === undefined) {
        return undefined;
      }
      const missing = id("missing-segment");
      return {
        label,
        entry: {
          category: "membership",
          associationKind: FIXTURE_KINDS.segmentMembership,
          memberProviderId: member.providerId,
          groupEntityProviderId: missing,
        },
        expected: {
          kind: "membership-skipped",
          memberKey: member.key,
          groupEntityKey: entityKey(connectionId, missing),
          reason: "group-entity-absent",
        },
      };
    }
  }
}

/** A Cloud_Connection of a case with the invalid entries of the choices added to its entries. */
interface ConnectionWithTopologyFaults {
  readonly connection: RawConnectionCase;
  readonly faults: readonly TopologyFault[];
}

function withTopologyFaults(
  { registry, connections }: RawInventoryCase,
  choices: readonly TopologyFaultChoice[],
): ConnectionWithTopologyFaults[] {
  return connections.map((connection) => {
    const base = normalizeConnection(registry, connection).inventory;
    const faults = choices.flatMap((choice, position) => {
      const fault = topologyFault(connection.connectionId, base, choice, position);
      return fault === undefined ? [] : [fault];
    });
    return {
      connection: {
        ...connection,
        topology: [...connection.topology, ...faults.map((f) => f.entry)],
      },
      faults,
    };
  });
}

const arbTopologyFaultChoices: fc.Arbitrary<TopologyFaultChoice[]> = fc.array(
  fc.record({ label: fc.constantFrom(...TOPOLOGY_FAULT_LABELS), pick: fc.nat() }),
  { minLength: 1, maxLength: 4 },
);

const arbFixtureWithFaults = arbRawInventory({ registry: FIXTURE_REGISTRY, inject: true });

// ---------------------------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 29: Inventory structure validity", () => {
  it("keeps only valid items and relationships, skips and records each injected fault, and completes the Regions and Availability_Zones", () => {
    fc.assert(
      fc.property(
        arbInventoryRegistry.chain((registry) => arbRawInventory({ registry, inject: true })),
        ({ registry, connections }) => {
          for (const connection of connections) {
            checkProperty29(registry, connection, normalizeConnection(registry, connection));
          }
        },
      ),
      // Some fault labels need kinds that only some registries declare, so more runs than the
      // minimum of 100 give each label several cases.
      { numRuns: 500 },
    );
  });

  it("skips and records invalid Topology_Definition entries beside the reported faults", () => {
    fc.assert(
      fc.property(arbFixtureWithFaults, arbTopologyFaultChoices, (inventoryCase, choices) => {
        for (const { connection, faults } of withTopologyFaults(inventoryCase, choices)) {
          checkProperty29(
            FIXTURE_REGISTRY,
            connection,
            normalizeConnection(FIXTURE_REGISTRY, connection),
            faults.map(({ expected }) => expected),
          );
        }
      }),
      { numRuns: 200 },
    );
  });

  it("makes every kind of invalid Topology_Definition entry across samples", () => {
    const samples = fc.sample(fc.tuple(arbFixtureWithFaults, arbTopologyFaultChoices), {
      numRuns: 200,
      seed: 4_505,
    });
    const made = new Set(
      samples.flatMap(([inventoryCase, choices]) =>
        withTopologyFaults(inventoryCase, choices).flatMap(({ faults }) =>
          faults.map(({ label }) => label),
        ),
      ),
    );
    expect([...made].sort(compareText)).toEqual([...TOPOLOGY_FAULT_LABELS].sort(compareText));
  });
});
