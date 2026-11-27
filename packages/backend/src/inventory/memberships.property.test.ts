// Feature: hall-model, Property 32: Membership equivalence.
// For all sets of group memberships, the pairwise Association_Kind relationships derived per
// Data_Hall are exactly the unordered pairs of distinct Hall_Items that share a Group_Entity, and
// the per-member Group_Entity lists carried in the hall data and State_Sync updates reconstruct
// those same pairs.
//
// **Validates: Requirements 9.21**
//
// The cases come from two sources:
// - `arbInventory` (task 4.4) with the fixture registry, whose membership Association_Kind is
//   Fixture_Segment_Membership with the group entity kind Fixture_Segment. Its members are
//   Fixture_Ports, Fixture_Interfaces, and Fixture_Cables, in one or more Data_Halls of each
//   Cloud_Connection, and a member's group entities may lie in other Data_Halls.
// - Small Inventories built here, independent of `arbInventory`, so that the edge cases are dense:
//   entities, Components, and Links as members, members in several group entities, a group entity
//   repeated in one member's list, group entities that are members themselves, group entities of
//   a second membership Association_Kind's group entity kind, and memberships in a group entity
//   that the Inventory does not hold. Both membership Association_Kinds are checked on them.
// For every case the test also splits each member's record into several records with the same key,
// each with a part of the member's group entities, in a shuffled order, because a Rackwalk_Client
// may hold a member's record more than once and `membershipPairs` counts records that repeat a key
// as one member with the group entities of all of them.
//
// The oracle is brute force: per Data_Hall, every unordered pair of two distinct member keys whose
// records together name a common group entity whose kind, read from the entity records of the
// Cloud_Connection, is the Association_Kind's group entity kind. For each Data_Hall and each
// membership Association_Kind the test checks that
// (a) `membershipPairs` over the members of the Data_Hall, given the entity records of the
//     Cloud_Connection as the group entity records, returns exactly the oracle's pairs, each once,
//     none relating a member to itself, all of the Association_Kind, and so does it over the
//     records with repeated keys;
// (b) the result is the same from the normalized records and from the records of the wire
//     (`WireEntity`, `WireComponent`, `Link`) as a Layout and state and as the changes of a
//     State_Sync `hall` part carry them, each sent as JSON;
// (c) `buildMembershipIndex(...).byDataHall` lists exactly the members of each group entity in
//     each Data_Hall, in ascending key order, and the pairs derived from it equal the oracle's; and
// (d) `membersOfGroupEntity` over the Data_Hall's records, with or without repeated keys, returns
//     the members that the index lists for each group entity, each once.
// It checks the same across the whole Cloud_Connection against `byGroupEntity`, which holds the
// pairs whose members lie in two Data_Halls.
//
// The hall data builder (task 16.1) and the State_Sync (tasks 9 and 14) do not exist yet, so the
// test models the hall data of a Data_Hall as the wire records of its entities, Components, and
// Links, and the State_Sync update as a `hall` part whose changes add each of those records.
//
// Spec gap, noted and left as the requirements state it: a Rackwalk_Client that holds the hall data
// of one Data_Hall cannot derive a pair whose members lie in two Data_Halls, nor a pair through a
// group entity that lies in another Data_Hall, because the hall data of a Data_Hall carries only its
// own Extension entities (Req 8.22) and so not the record that gives the group entity's kind.
// Property 32 speaks of the pairs derived per Data_Hall, so the test derives them per Data_Hall and
// supplies the entity records of the whole Cloud_Connection as the group entity records.
import {
  type Component,
  type ConnectionId,
  type DataHallId,
  type Entity,
  type EntityKey,
  type HallChange,
  type HallPart,
  type Inventory,
  type ItemKey,
  isMembershipKind,
  type KindName,
  type LayoutAndState,
  type Link,
  type MemberRecord,
  type MembershipKind,
  type MembershipPair,
  membershipPairs,
  membersOfGroupEntity,
  type WireComponent,
  type WireEntity,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbInventory, FIXTURE_REGISTRY } from "../../test/support/arb/inventory.js";
import { FIXTURE_KINDS } from "../../test/support/fixture-extension.js";
import { componentKey, dataHallId, entityKey, linkKey } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { buildMembershipIndex, type GroupMembers } from "./memberships.js";

// ---------------------------------------------------------------------------------------------
// Membership Association_Kinds
// ---------------------------------------------------------------------------------------------

/** The membership Association_Kinds of the enabled declarations (Req 9.21). */
function membershipKindsOf(registry: ExtensionRegistry): MembershipKind[] {
  return registry.declarations.flatMap(({ associationKinds }) =>
    associationKinds.map(({ decl }) => decl).filter(isMembershipKind),
  );
}

/** Fixture_Segment_Membership, the one membership Association_Kind of the fixture registry. */
const FIXTURE_MEMBERSHIP_KINDS = membershipKindsOf(FIXTURE_REGISTRY);

/** The group entity kind of a second membership Association_Kind, used by the small Inventories. */
const ZONE_GROUP = "Direct_Zone_Group" as KindName;
const ZONE_MEMBERSHIP: MembershipKind = {
  name: "Direct_Zone_Membership" as KindName,
  membershipGroupEntityKind: ZONE_GROUP,
};

const DIRECT_KINDS: readonly MembershipKind[] = [...FIXTURE_MEMBERSHIP_KINDS, ZONE_MEMBERSHIP];

// ---------------------------------------------------------------------------------------------
// Small Inventories, independent of arbInventory
// ---------------------------------------------------------------------------------------------

/** A Cloud_Connection identifier with `:` and `%`, which the keys percent-encode (Req 2.7). */
const DIRECT_CONNECTION = "direct:p32%" as ConnectionId;
const DIRECT_REGIONS = ["r1", "r2", "r3"] as const;
const DIRECT_GROUP_IDS = ["g1", "g2", "g3", "g4", "g5"] as const;

type GroupId = (typeof DIRECT_GROUP_IDS)[number];

/** Up to five group entities, repeats allowed, so one member may name a group entity twice. */
const arbGroupIds = fc.array(fc.constantFrom(...DIRECT_GROUP_IDS), { maxLength: 5 });
const arbOptionalGroupIds = fc.option(arbGroupIds, { nil: undefined, freq: 6 });

/**
 * The plan of one small Inventory. Each of the five group entity identifiers is an entity of
 * Fixture_Segment, an entity of the second group entity kind, or absent from the Inventory; group
 * entities may be members themselves. Components belong to member entities, and Links connect two
 * different Components of one Data_Hall (Req 9.13, 9.14); a Link whose two Components do not
 * qualify is left out.
 */
const arbDirectPlan = fc.record({
  groups: fc.array(
    fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constant<KindName | undefined>(FIXTURE_KINDS.segment), weight: 4 },
        { arbitrary: fc.constant<KindName | undefined>(ZONE_GROUP), weight: 2 },
        { arbitrary: fc.constant<KindName | undefined>(undefined), weight: 1 },
      ),
      region: fc.constantFrom(...DIRECT_REGIONS),
      groups: arbOptionalGroupIds,
    }),
    { minLength: DIRECT_GROUP_IDS.length, maxLength: DIRECT_GROUP_IDS.length },
  ),
  members: fc.array(
    fc.record({ region: fc.constantFrom(...DIRECT_REGIONS), groups: arbOptionalGroupIds }),
    { maxLength: 5 },
  ),
  components: fc.array(fc.record({ owner: fc.nat(), groups: arbGroupIds }), { maxLength: 8 }),
  links: fc.array(fc.record({ first: fc.nat(), second: fc.nat(), groups: arbOptionalGroupIds }), {
    maxLength: 4,
  }),
});

type DirectPlan = typeof arbDirectPlan extends fc.Arbitrary<infer T> ? T : never;

function directInventory(plan: DirectPlan): Inventory {
  const conn = DIRECT_CONNECTION;
  const groupKeys = (ids: readonly GroupId[]): EntityKey[] => ids.map((id) => entityKey(conn, id));
  const optionalGroups = (ids: readonly GroupId[] | undefined) =>
    ids === undefined ? {} : { groupEntities: groupKeys(ids) };
  const entity = (
    id: string,
    kind: KindName,
    region: string,
    groups: readonly GroupId[] | undefined,
  ): Entity => ({
    key: entityKey(conn, id),
    providerId: id,
    kind,
    name: id,
    region,
    healthSignals: [],
    fields: {},
    ...optionalGroups(groups),
  });

  const groupEntities = DIRECT_GROUP_IDS.flatMap((id, index): Entity[] => {
    const group = plan.groups[index];
    return group?.kind === undefined ? [] : [entity(id, group.kind, group.region, group.groups)];
  });
  const members = plan.members.map((member, index) => ({
    ...entity(`e${index}`, FIXTURE_KINDS.appliance, member.region, member.groups),
    availabilityZone: "none",
  }));

  const regionOf = new Map<ItemKey, string>(members.map(({ key, region }) => [key, region]));
  const components: Component[] = [];
  for (const [index, { owner, groups }] of plan.components.entries()) {
    const entityOf = members[owner % Math.max(1, members.length)];
    if (entityOf === undefined) {
      continue;
    }
    const id = `p${index}`;
    const component: Component = {
      key: componentKey(conn, id),
      providerId: id,
      kind: FIXTURE_KINDS.port,
      name: id,
      entityKey: entityOf.key,
      panelFace: "rear",
      healthSignals: [],
      fields: {},
      groupEntities: groupKeys(groups),
    };
    regionOf.set(component.key, entityOf.region);
    components.push(component);
  }

  const links: Link[] = [];
  for (const [index, { first, second, groups }] of plan.links.entries()) {
    const count = Math.max(1, components.length);
    const from = components[first % count];
    const to = components[second % count];
    if (
      from === undefined ||
      to === undefined ||
      from.key === to.key ||
      regionOf.get(from.key) !== regionOf.get(to.key)
    ) {
      continue;
    }
    const id = `l${index}`;
    links.push({
      key: linkKey(conn, id),
      providerId: id,
      kind: FIXTURE_KINDS.cable,
      endpoints: [from.key, to.key],
      healthSignals: [],
      fields: {},
      ...optionalGroups(groups),
    });
  }

  const entities = [...groupEntities, ...members];
  return {
    connectionId: conn,
    regions: [...new Set(entities.map(({ region }) => region))].sort().map((name) => ({ name })),
    availabilityZones: [],
    entities,
    components,
    links,
  };
}

// ---------------------------------------------------------------------------------------------
// The cases
// ---------------------------------------------------------------------------------------------

type Source = "arbInventory" | "direct";

interface MembershipWorld {
  readonly source: Source;
  readonly inventories: readonly Inventory[];
  readonly kinds: readonly MembershipKind[];
}

const arbWorld: fc.Arbitrary<MembershipWorld> = fc.oneof(
  arbInventory().map(
    ({ registry, inventories }): MembershipWorld => ({
      source: "arbInventory",
      inventories,
      kinds: membershipKindsOf(registry),
    }),
  ),
  arbDirectPlan.map(
    (plan): MembershipWorld => ({
      source: "direct",
      inventories: [directInventory(plan)],
      kinds: DIRECT_KINDS,
    }),
  ),
);

/** A world with the choices that split each member's record into records with the same key. */
const arbCase = fc.record({
  world: arbWorld,
  splitTape: fc.array(fc.nat({ max: 0xff }), { maxLength: 64 }),
});

// ---------------------------------------------------------------------------------------------
// Data_Halls, the wire, and repeated keys
// ---------------------------------------------------------------------------------------------

interface HallItems {
  readonly entities: Entity[];
  readonly components: Component[];
  readonly links: Link[];
}

/** The member records of a Data_Hall, normalized or of the wire: entities, Components, Links. */
interface MemberLists {
  readonly entities: readonly MemberRecord[];
  readonly components: readonly MemberRecord[];
  readonly links: readonly MemberRecord[];
}

function recordsOf(items: MemberLists): MemberRecord[] {
  return [...items.entities, ...items.components, ...items.links];
}

/**
 * The entities, Components, and Links of each Data_Hall that holds any: an entity lies in the
 * Data_Hall of its Region, a Component in that of its entity, and a Link in that of its two
 * Components, which normalization keeps in one Data_Hall (Req 9.13, 9.14).
 */
function itemsByDataHall(inventory: Inventory): Map<DataHallId, HallItems> {
  const halls = new Map<DataHallId, HallItems>();
  const itemsIn = (hall: DataHallId): HallItems => {
    let items = halls.get(hall);
    if (items === undefined) {
      items = { entities: [], components: [], links: [] };
      halls.set(hall, items);
    }
    return items;
  };
  const hallOf = new Map<ItemKey, DataHallId>();
  for (const entity of inventory.entities) {
    const hall = dataHallId(inventory.connectionId, entity.region);
    hallOf.set(entity.key, hall);
    itemsIn(hall).entities.push(entity);
  }
  for (const component of inventory.components) {
    const hall = hallOf.get(component.entityKey);
    expect(hall, `the entity of ${component.key}`).toBeDefined();
    if (hall !== undefined) {
      hallOf.set(component.key, hall);
      itemsIn(hall).components.push(component);
    }
  }
  for (const link of inventory.links) {
    const [first, second] = link.endpoints.map((key) => hallOf.get(key));
    expect(second, `the Data_Halls of the Components of ${link.key}`).toBe(first);
    if (first !== undefined) {
      itemsIn(first).links.push(link);
    }
  }
  return halls;
}

function toWireEntity({ pairAssociations: _pairs, ...entity }: Entity): WireEntity {
  return entity;
}

function toWireComponent({ pairAssociations: _pairs, ...component }: Component): WireComponent {
  return component;
}

/** What the wire carries, sent as JSON text and read back as a Rackwalk_Client reads it. */
function overTheWire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The hall data of a Data_Hall: the records of its Layout and state (Req 8.19 to 8.22). */
type HallRecords = Pick<LayoutAndState, "entities" | "components" | "links">;

function hallRecordsOf(items: HallItems): HallRecords {
  return {
    entities: items.entities.map(toWireEntity),
    components: items.components.map(toWireComponent),
    links: items.links,
  };
}

/** A State_Sync `hall` part that adds every record of the Data_Hall (Req 5.6, 9.21). */
function hallPartAdding(dataHall: DataHallId, items: HallItems): HallPart {
  const changes: HallChange[] = [
    ...items.entities.map(
      (entity): HallChange => ({ change: "entity", entity: toWireEntity(entity) }),
    ),
    ...items.components.map(
      (component): HallChange => ({ change: "component", component: toWireComponent(component) }),
    ),
    ...items.links.map((link): HallChange => ({ change: "link", link })),
  ];
  return { kind: "hall", dataHall, changes, associations: { added: [], removed: [] } };
}

function recordsOfPart(part: HallPart): MemberRecord[] {
  return part.changes.flatMap((change): MemberRecord[] => {
    switch (change.change) {
      case "entity":
        return [change.entity];
      case "component":
        return [change.component];
      case "link":
        return [change.link];
      default:
        return [];
    }
  });
}

/**
 * The records again, each split into one to three records with its key, each holding a part of its
 * group entities or none, in an order shuffled by the tape. An empty tape keeps one record each,
 * in the original order.
 */
function withRepeatedKeys(
  records: readonly MemberRecord[],
  tape: readonly number[],
): MemberRecord[] {
  let position = 0;
  const next = (): number => {
    const value = tape.length === 0 ? 0 : (tape[position % tape.length] ?? 0);
    position += 1;
    return value;
  };
  const copies: MemberRecord[] = [];
  for (const { key, groupEntities } of records) {
    const parts: EntityKey[][] = Array.from({ length: 1 + (next() % 3) }, () => []);
    for (const group of groupEntities ?? []) {
      parts[next() % parts.length]?.push(group);
    }
    for (const part of parts) {
      copies.push(part.length === 0 && next() % 2 === 0 ? { key } : { key, groupEntities: part });
    }
  }
  return copies
    .map((record) => ({ record, rank: next() }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ record }) => record);
}

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/** An unordered pair of keys as one string, the same for both orders. */
type PairId = string;

function pairId(a: ItemKey, b: ItemKey): PairId {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

/** Ascending order of UTF-16 code units, as `Array.prototype.sort` orders strings. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface ExpectedPairs {
  /** The oracle's pairs, sorted. */
  readonly pairs: readonly PairId[];
  /** The number of those pairs whose members share more than one group entity of the kind. */
  readonly sharingSeveral: number;
  /** The number of member keys with more than one group entity of the kind. */
  readonly inSeveral: number;
  /** The number of memberships in a group entity that is not of the kind or not in the Inventory. */
  readonly foreign: number;
}

/**
 * Every unordered pair of two distinct member keys whose records, taken together per key, name a
 * common group entity of the kind `groupKind`, by brute force over all pairs of keys.
 */
function bruteForcePairs(
  records: readonly MemberRecord[],
  kindOf: ReadonlyMap<EntityKey, KindName>,
  groupKind: KindName,
): ExpectedPairs {
  const groupsOf = new Map<ItemKey, Set<EntityKey>>();
  let foreign = 0;
  for (const { key, groupEntities } of records) {
    const groups = groupsOf.get(key) ?? new Set<EntityKey>();
    for (const group of groupEntities ?? []) {
      if (kindOf.get(group) === groupKind) {
        groups.add(group);
      } else {
        foreign += 1;
      }
    }
    groupsOf.set(key, groups);
  }
  const members = [...groupsOf];
  const pairs: PairId[] = [];
  let sharingSeveral = 0;
  for (const [index, [a, groupsOfA]] of members.entries()) {
    for (const [b, groupsOfB] of members.slice(index + 1)) {
      const shared = [...groupsOfA].filter((group) => groupsOfB.has(group)).length;
      if (shared > 0) {
        pairs.push(pairId(a, b));
      }
      if (shared > 1) {
        sharingSeveral += 1;
      }
    }
  }
  return {
    pairs: pairs.sort(compareText),
    sharingSeveral,
    inSeveral: members.filter(([, groups]) => groups.size > 1).length,
    foreign,
  };
}

type GroupEntries = [EntityKey, ItemKey[]][];

/** Each group entity named in the records with its member keys, both sorted, each key once. */
function bruteForceGroups(records: readonly MemberRecord[]): GroupEntries {
  const membersOf = new Map<EntityKey, Set<ItemKey>>();
  for (const { key, groupEntities } of records) {
    for (const group of groupEntities ?? []) {
      const members = membersOf.get(group) ?? new Set<ItemKey>();
      members.add(key);
      membersOf.set(group, members);
    }
  }
  return [...membersOf]
    .map(([group, members]): [EntityKey, ItemKey[]] => [group, [...members].sort(compareText)])
    .sort(([a], [b]) => compareText(a, b));
}

/** The index's group entities with their members, as nested lists that keep the order. */
function entriesOf(groups: GroupMembers): GroupEntries {
  return [...groups].map(([group, members]): [EntityKey, ItemKey[]] => [group, [...members]]);
}

/** The pairs of every two members that the index lists for one group entity of the kind. */
function pairsFromIndex(
  groups: GroupMembers,
  kindOf: ReadonlyMap<EntityKey, KindName>,
  groupKind: KindName,
): PairId[] {
  const pairs = new Set<PairId>();
  for (const [group, members] of groups) {
    if (kindOf.get(group) !== groupKind) {
      continue;
    }
    for (const [index, a] of members.entries()) {
      for (const b of members.slice(index + 1)) {
        pairs.add(pairId(a, b));
      }
    }
  }
  return [...pairs].sort(compareText);
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** What the generated cases held, so that the test can tell that its edge cases occurred. */
interface Seen {
  hallsWithPairs: Record<Source, number>;
  crossHallPairs: number;
  sharingSeveral: number;
  inSeveral: number;
  foreign: number;
  repeatedKeys: number;
}

/** Each pair once, none relating a member to itself, all of the kind, exactly the oracle's pairs. */
function expectPairs(
  actual: readonly MembershipPair[],
  expected: ExpectedPairs,
  kind: MembershipKind,
  what: string,
): void {
  expect(
    actual.filter(({ keys: [a, b] }) => a === b),
    `${what}: pairs that relate a member to itself`,
  ).toEqual([]);
  expect(
    actual.filter(({ associationKind }) => associationKind !== kind.name),
    `${what}: pairs of another Association_Kind`,
  ).toEqual([]);
  expect(
    actual.map(({ keys: [a, b] }) => pairId(a, b)).sort(compareText),
    `${what}: the pairs, each once`,
  ).toEqual(expected.pairs);
}

function expectMembersOf(
  records: readonly MemberRecord[],
  groups: GroupMembers,
  groupKeys: readonly EntityKey[],
  what: string,
): void {
  for (const group of groupKeys) {
    expect(
      [...membersOfGroupEntity(records, group)].sort(compareText),
      `${what}: the members of ${group}`,
    ).toEqual(groups.get(group) ?? []);
  }
}

function checkInventory(
  inventory: Inventory,
  kinds: readonly MembershipKind[],
  splitTape: readonly number[],
  source: Source,
  seen: Seen,
): void {
  const index = buildMembershipIndex(inventory);
  const halls = itemsByDataHall(inventory);
  const allRecords = [...inventory.entities, ...inventory.components, ...inventory.links];
  const kindOf = new Map<EntityKey, KindName>(
    inventory.entities.map(({ key, kind }) => [key, kind]),
  );
  // The group entity records of the whole Cloud_Connection, as the wire carries them (spec gap in
  // the header).
  const wireGroupRecords = overTheWire(inventory.entities.map(toWireEntity));
  const groupKeys = [
    ...new Set<EntityKey>([
      ...inventory.entities.map(({ key }) => key),
      ...allRecords.flatMap(({ groupEntities }) => groupEntities ?? []),
    ]),
  ];

  // (c) The index lists exactly the members of each group entity per Data_Hall and in all, in
  // ascending key order, and holds no Data_Hall without a membership.
  const expectedByHall = [...halls]
    .map(([hall, items]): [DataHallId, GroupEntries] => [hall, bruteForceGroups(recordsOf(items))])
    .filter(([, groups]) => groups.length > 0)
    .sort(([a], [b]) => compareText(a, b));
  expect(
    [...index.byDataHall].map(([hall, groups]) => [hall, entriesOf(groups)]),
    "byDataHall",
  ).toEqual(expectedByHall);
  expect(entriesOf(index.byGroupEntity), "byGroupEntity").toEqual(bruteForceGroups(allRecords));

  // (d) across the Cloud_Connection.
  expectMembersOf(allRecords, index.byGroupEntity, groupKeys, "Cloud_Connection");

  const pairsPerHall = new Map<KindName, number>();
  for (const [hall, items] of halls) {
    const records = recordsOf(items);
    const repeated = withRepeatedKeys(records, splitTape);
    if (repeated.length > new Set(repeated.map(({ key }) => key)).size) {
      seen.repeatedKeys += 1;
    }
    const hallGroups: GroupMembers = index.byDataHall.get(hall) ?? new Map();
    const hallData = overTheWire(hallRecordsOf(items));
    const wireRecords = recordsOf(hallData);
    const syncRecords = recordsOfPart(overTheWire(hallPartAdding(hall, items)));

    // (d) per Data_Hall, with and without repeated keys.
    expectMembersOf(records, hallGroups, groupKeys, hall);
    expectMembersOf(repeated, hallGroups, groupKeys, `${hall} with repeated keys`);

    for (const kind of kinds) {
      const what = `${hall}, ${kind.name}`;
      const expected = bruteForcePairs(records, kindOf, kind.membershipGroupEntityKind);
      pairsPerHall.set(kind.name, (pairsPerHall.get(kind.name) ?? 0) + expected.pairs.length);
      if (expected.pairs.length > 0) {
        seen.hallsWithPairs[source] += 1;
      }
      seen.sharingSeveral += expected.sharingSeveral;
      seen.inSeveral += expected.inSeveral;
      seen.foreign += expected.foreign;

      // (a) from the normalized records, and from records that repeat keys.
      const derived = membershipPairs(records, inventory.entities, kind);
      expectPairs(derived, expected, kind, what);
      expectPairs(
        membershipPairs(repeated, inventory.entities, kind),
        expected,
        kind,
        `${what} with repeated keys`,
      );

      // (b) the same pairs, in the same order, from the hall data and the State_Sync records.
      expect(membershipPairs(wireRecords, wireGroupRecords, kind), `${what}: hall data`).toEqual(
        derived,
      );
      expect(membershipPairs(syncRecords, wireGroupRecords, kind), `${what}: State_Sync`).toEqual(
        derived,
      );

      // (c) the pairs derived from the index.
      expect(pairsFromIndex(hallGroups, kindOf, kind.membershipGroupEntityKind), what).toEqual(
        expected.pairs,
      );
    }
  }

  // Across the Cloud_Connection, which adds the pairs whose members lie in two Data_Halls.
  for (const kind of kinds) {
    const what = `Cloud_Connection, ${kind.name}`;
    const expected = bruteForcePairs(allRecords, kindOf, kind.membershipGroupEntityKind);
    expectPairs(membershipPairs(allRecords, inventory.entities, kind), expected, kind, what);
    expect(
      pairsFromIndex(index.byGroupEntity, kindOf, kind.membershipGroupEntityKind),
      what,
    ).toEqual(expected.pairs);
    seen.crossHallPairs += expected.pairs.length - (pairsPerHall.get(kind.name) ?? 0);
  }
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

/**
 * Each case normalizes several Inventories and builds their hall data, State_Sync records, and
 * membership index, which under a full parallel run takes longer than Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 120_000;

describe("Feature: hall-model, Property 32: Membership equivalence", () => {
  it(
    "derives per Data_Hall exactly the pairs of distinct members that share a group entity, from the normalized records, the hall data, the State_Sync records, and the membership index alike",
    () => {
      expect(
        FIXTURE_MEMBERSHIP_KINDS.map(({ name, membershipGroupEntityKind }) => [
          name,
          membershipGroupEntityKind,
        ]),
      ).toEqual([[FIXTURE_KINDS.segmentMembership, FIXTURE_KINDS.segment]]);

      const seen: Seen = {
        hallsWithPairs: { arbInventory: 0, direct: 0 },
        crossHallPairs: 0,
        sharingSeveral: 0,
        inSeveral: 0,
        foreign: 0,
        repeatedKeys: 0,
      };
      fc.assert(
        fc.property(arbCase, ({ world, splitTape }) => {
          for (const inventory of world.inventories) {
            checkInventory(inventory, world.kinds, splitTape, world.source, seen);
          }
        }),
        { numRuns: 200 },
      );

      // The edge cases occurred, so the checks above were not vacuous.
      expect(
        seen.hallsWithPairs.arbInventory,
        "Data_Halls of arbInventory with pairs",
      ).toBeGreaterThan(0);
      expect(seen.hallsWithPairs.direct, "small Data_Halls with pairs").toBeGreaterThan(0);
      expect(seen.crossHallPairs, "pairs whose members lie in two Data_Halls").toBeGreaterThan(0);
      expect(seen.sharingSeveral, "pairs that share several group entities").toBeGreaterThan(0);
      expect(seen.inSeveral, "members in several group entities").toBeGreaterThan(0);
      expect(seen.foreign, "memberships in group entities of another kind").toBeGreaterThan(0);
      expect(seen.repeatedKeys, "Data_Halls with repeated keys").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
