// The relationships of membership Association_Kinds (Req 9.21; decisions.md item 48). Pure
// functions, no I/O.
//
// A membership Association_Kind relates every two Hall_Items that are members of the same group
// entity. The Rackwalk_Backend does not send those pairs: each member carries the keys of its
// group entities in its own `groupEntities`, which keeps the hall data and the State_Sync updates
// linear in the number of members. A Rackwalk_Client derives the pairs on demand with
// `membershipPairs`, and finds the members of one group entity, such as a Selected_Group_Entity,
// with `membersOfGroupEntity`. The backend can use the same functions on its own records.
//
// `groupEntities` is one list for every membership Association_Kind of the member. The kind of a
// group entity tells which Association_Kind a membership belongs to: a membership in a group
// entity of the kind's `membershipGroupEntityKind` is a membership of that Association_Kind.
import type { EntityKey, ItemKey, KindName } from "./keys.js";

/**
 * What the functions here read of an entity, Component, or Link record. The records of the
 * normalized Inventory (`Entity`, `Component`, `Link`) and of the wire (`WireEntity`,
 * `WireComponent`, `Link`) satisfy it. An Equipment item is given by the record of the entity that
 * it represents, so the entity's key stands for the Equipment item (Req 8.21).
 */
export interface MemberRecord {
  readonly key: ItemKey;
  /**
   * The record kind: the entity kind, Component_Kind, or Link_Kind. Read only where the
   * Association_Kind lists `memberRecordKinds`, and a record without it is then no member.
   */
  readonly kind?: KindName | undefined;
  /** The group entities of which the item is a member; absent or empty for an item that is none. */
  readonly groupEntities?: readonly EntityKey[] | undefined;
}

/** What `membershipPairs` reads of a group entity's record. `Entity` and `WireEntity` satisfy it. */
export interface GroupEntityRecord {
  readonly key: EntityKey;
  readonly kind: KindName;
}

/**
 * A membership Association_Kind. The backend's `MembershipAssociationKindDecl` satisfies it, and
 * so does an `AssociationKindPublic` that `isMembershipKind` accepts.
 */
export interface MembershipKind {
  readonly name: KindName;
  /** The entity kind of the group entities, such as Network. */
  readonly membershipGroupEntityKind: KindName;
  /**
   * The kinds of the records that may be members (network-topology design choice 20). Where
   * given, a record whose kind it does not list is no member of this Association_Kind; where
   * absent, every record is.
   */
  readonly memberRecordKinds?: readonly KindName[] | undefined;
}

/**
 * One relationship of a membership Association_Kind: two different members that share at least
 * one group entity of the Association_Kind. It has the shape of an `AssociationRel`, so a client
 * can list it with the relationships of pair Association_Kinds, but neither end is a holder.
 */
export interface MembershipPair {
  associationKind: KindName;
  /** The two members, two different keys, the one that comes first in the input first. */
  keys: [ItemKey, ItemKey];
}

/**
 * Whether an Association_Kind is declared as membership in a group entity (Req 9.21): whether it
 * names the entity kind of its group entities. It accepts the declarations of the backend and the
 * public parts that Rackwalk_Clients receive with the Data_Hall list (Req 8.23).
 */
export function isMembershipKind<
  K extends { readonly name: KindName; readonly membershipGroupEntityKind?: KindName | undefined },
>(kind: K): kind is K & MembershipKind {
  return kind.membershipGroupEntityKind !== undefined;
}

/** One distinct member while `membershipPairs` runs. */
interface MemberEntry {
  readonly key: ItemKey;
  /** The order in which the member's key first appears in the input, from 0. */
  readonly order: number;
  /** The member's group entities of the Association_Kind, in the order the records list them. */
  readonly groups: EntityKey[];
  /** The order of the member whose pairs were last emitted with this member as the first end. */
  pairedWith: number;
}

/**
 * The relationships of one membership Association_Kind among the given members (Req 9.21): each
 * unordered pair of two different members that share at least one group entity whose kind is the
 * Association_Kind's `membershipGroupEntityKind`, once, however many such group entities they
 * share. A member is never related to itself.
 *
 * `groupEntities` gives the kind of each group entity. A group entity whose record it does not
 * hold, or whose kind is another, makes no pair. A client passes the entities of the hall data,
 * which hold the group entities of the Data_Hall, and the entities, Components, and Links of the
 * Data_Hall as `members`. Records that repeat a key count as one member with the group entities
 * of all of them. Where the Association_Kind lists `memberRecordKinds`, only the records whose
 * `kind` it lists are members.
 *
 * The order of the result depends only on the order of `members` and of each member's
 * `groupEntities`, so the same input always gives the same list: the pairs come in the order in
 * which their later member first appears, and each pair holds first the member that appears first.
 *
 * The time is linear in the records and memberships read plus the pairs returned, where a pair
 * whose members share more than one group entity counts once for each of them.
 */
export function membershipPairs(
  members: Iterable<MemberRecord>,
  groupEntities: Iterable<GroupEntityRecord>,
  associationKind: MembershipKind,
): MembershipPair[] {
  const groupsOfKind = new Set<EntityKey>();
  for (const group of groupEntities) {
    if (group.kind === associationKind.membershipGroupEntityKind) {
      groupsOfKind.add(group.key);
    }
  }

  // One entry per distinct member key, in the order of first appearance, with the group entities
  // of the Association_Kind that all records of the key name.
  const entries: MemberEntry[] = [];
  const entryOf = new Map<ItemKey, MemberEntry>();
  const recordKinds =
    associationKind.memberRecordKinds === undefined
      ? undefined
      : new Set<KindName>(associationKind.memberRecordKinds);
  for (const record of members) {
    if (recordKinds !== undefined && (record.kind === undefined || !recordKinds.has(record.kind))) {
      continue;
    }
    for (const group of record.groupEntities ?? []) {
      if (!groupsOfKind.has(group)) {
        continue;
      }
      let entry = entryOf.get(record.key);
      if (entry === undefined) {
        entry = { key: record.key, order: entries.length, groups: [], pairedWith: -1 };
        entryOf.set(record.key, entry);
        entries.push(entry);
      }
      entry.groups.push(group);
    }
  }

  // Each member joins the member lists of its group entities in turn and is paired with every
  // member already in them. All of one member's joins happen together, so a member that is
  // already the last in a list has listed that group entity before, and a partner whose
  // `pairedWith` is the member's order shares an earlier group entity with it.
  const pairs: MembershipPair[] = [];
  const membersOf = new Map<EntityKey, MemberEntry[]>();
  for (const entry of entries) {
    for (const group of entry.groups) {
      let list = membersOf.get(group);
      if (list === undefined) {
        list = [];
        membersOf.set(group, list);
      } else if (list.at(-1) === entry) {
        continue;
      }
      for (const partner of list) {
        if (partner.pairedWith !== entry.order) {
          partner.pairedWith = entry.order;
          pairs.push({ associationKind: associationKind.name, keys: [partner.key, entry.key] });
        }
      }
      list.push(entry);
    }
  }
  return pairs;
}

/**
 * The members of one group entity among the given records (Req 9.21), such as the Hall_Items that
 * the Association_Highlight marks while the group entity is the Selected_Group_Entity: the key of
 * every record whose `groupEntities` holds the group entity's key, once each, in the order of
 * first appearance. The time is linear in the records and memberships read.
 */
export function membersOfGroupEntity(
  members: Iterable<MemberRecord>,
  groupEntityKey: EntityKey,
): ItemKey[] {
  const found = new Set<ItemKey>();
  for (const record of members) {
    if (record.groupEntities?.includes(groupEntityKey) === true) {
      found.add(record.key);
    }
  }
  return [...found];
}
