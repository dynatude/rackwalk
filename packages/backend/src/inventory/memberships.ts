// The membership index of one Cloud_Connection (Req 9.21, 9.24; design.md, Inventory_Service;
// decisions.md item 48). A pure function, no I/O.
//
// The normalized Inventory carries memberships per member: each entity, Component, and Link lists
// its group entities in `groupEntities`. The index turns those lists around, from each group
// entity to its members, so that the code that needs the members of a group entity, such as the
// health of a group entity (Req 4.20), reads them without a scan. It does not hold the pairs of
// members, which grow with the square of the members; `membershipPairs` of the contract derives
// them on demand.
//
// A membership needs its group entity in the Inventory of the same Cloud_Connection (Req 9.24),
// not in the same Data_Hall, so the members of one group entity can lie in several Data_Halls, and
// the group entity in any of them or in another one. The index therefore groups the members by
// their own Data_Hall, as the hall data of each Data_Hall carries them, and also holds every
// member of each group entity across the Data_Halls of the Cloud_Connection.
import type { ComponentKey, DataHallId, EntityKey, Inventory, ItemKey } from "@rackwalk/contract";
import { dataHallId } from "../core/keys.js";

/**
 * Each group entity and its members, by the key of the group entity. The group entities come in
 * ascending order of their keys, and so do the members of each, each member once. A member that is
 * an Equipment item is given by the key of the entity that it represents.
 */
export type GroupMembers = ReadonlyMap<EntityKey, readonly ItemKey[]>;

export interface MembershipIndex {
  /**
   * For each Data_Hall that holds a member, in ascending order of the Data_Hall identifiers: each
   * group entity that has a member in the Data_Hall, with its members in the Data_Hall. A group
   * entity whose members lie in several Data_Halls appears under each of them, wherever the group
   * entity itself lies.
   */
  readonly byDataHall: ReadonlyMap<DataHallId, GroupMembers>;
  /** Each group entity that has a member, with all of its members in every Data_Hall. */
  readonly byGroupEntity: GroupMembers;
}

/** Ascending order of UTF-16 code units, which does not depend on the locale. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The members of each group entity, sorted, with every repeated member left out. */
function sortedGroupMembers(members: Map<EntityKey, ItemKey[]>): GroupMembers {
  const sorted = new Map<EntityKey, readonly ItemKey[]>();
  for (const group of [...members.keys()].sort(compareKeys)) {
    const keys = (members.get(group) ?? []).sort(compareKeys);
    sorted.set(
      group,
      keys.filter((key, index) => index === 0 || key !== keys[index - 1]),
    );
  }
  return sorted;
}

/**
 * The membership index of a normalized Inventory, built from the `groupEntities` of its entities,
 * Components, and Links (Req 9.21). The Data_Hall of an entity is the Data_Hall of its Region, a
 * Component lies in the Data_Hall of its entity, and a Link in the Data_Hall of its two Components
 * (Req 9.14).
 *
 * The index trusts the structure that normalization ensures (Req 9.13, 9.14, 9.24): it does not
 * check the kinds of members or group entities, and it leaves out the memberships of a Component
 * whose entity, or of a Link whose first Component, the Inventory does not hold, because their
 * Data_Hall is unknown. The result depends only on the items and their memberships, not on the
 * order of the Inventory's lists.
 */
export function buildMembershipIndex(inventory: Inventory): MembershipIndex {
  const hallOfRegion = new Map<string, DataHallId>();
  const hallOf = (region: string): DataHallId => {
    let hall = hallOfRegion.get(region);
    if (hall === undefined) {
      hall = dataHallId(inventory.connectionId, region);
      hallOfRegion.set(region, hall);
    }
    return hall;
  };

  const byHall = new Map<DataHallId, Map<EntityKey, ItemKey[]>>();
  const byGroup = new Map<EntityKey, ItemKey[]>();
  const add = (
    hall: DataHallId,
    member: ItemKey,
    groups: readonly EntityKey[] | undefined,
  ): void => {
    if (groups === undefined || groups.length === 0) {
      return;
    }
    let hallGroups = byHall.get(hall);
    if (hallGroups === undefined) {
      hallGroups = new Map();
      byHall.set(hall, hallGroups);
    }
    for (const group of groups) {
      const inHall = hallGroups.get(group);
      if (inHall === undefined) {
        hallGroups.set(group, [member]);
      } else {
        inHall.push(member);
      }
      const all = byGroup.get(group);
      if (all === undefined) {
        byGroup.set(group, [member]);
      } else {
        all.push(member);
      }
    }
  };

  const regionOfEntity = new Map<EntityKey, string>();
  for (const entity of inventory.entities) {
    regionOfEntity.set(entity.key, entity.region);
    add(hallOf(entity.region), entity.key, entity.groupEntities);
  }

  const hallOfComponent = new Map<ComponentKey, DataHallId>();
  for (const component of inventory.components) {
    const region = regionOfEntity.get(component.entityKey);
    if (region === undefined) {
      continue;
    }
    const hall = hallOf(region);
    hallOfComponent.set(component.key, hall);
    add(hall, component.key, component.groupEntities);
  }

  for (const link of inventory.links) {
    // Both Components of a Link lie in the same Data_Hall (Req 9.14).
    const hall = hallOfComponent.get(link.endpoints[0]);
    if (hall !== undefined) {
      add(hall, link.key, link.groupEntities);
    }
  }

  const byDataHall = new Map<DataHallId, GroupMembers>();
  for (const hall of [...byHall.keys()].sort(compareKeys)) {
    byDataHall.set(hall, sortedGroupMembers(byHall.get(hall) ?? new Map()));
  }
  return { byDataHall, byGroupEntity: sortedGroupMembers(byGroup) };
}
