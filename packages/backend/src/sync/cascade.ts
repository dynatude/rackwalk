// Cascading removal (design.md, "State_Sync"; design choice 14; Req 5.7; decisions.md item 41).
// Pure: no I/O, no clock reads, and no input is changed in place.
//
// Removing an entity or a Component removes, in the same step:
// - the Components of each removed entity;
// - the Links of each removed Component;
// - the relationships that each removed Hall_Item holds: its `pairAssociations` and its own
//   memberships (`groupEntities`) leave with it;
// - every pair relationship whose other end is a removed Hall_Item: the reverse index finds each
//   holder that names the removed key, and the key is deleted from that holder's set, so a removed
//   Host leaves each of its VMs without a Hosting_Association through the same code as every other
//   pair Association_Kind;
// - every membership in a removed Group_Entity: the key is deleted from each member's
//   `groupEntities`.
// The reverse index is updated in the same step, so it equals `buildReverseIndex` of the Inventory
// that the removal returns.
//
// A requested key that the Inventory does not hold is still removed from every holder's set and
// every member's `groupEntities`, with the Components and Links that depend on it, so a removal
// that arrives for an item that is already gone leaves nothing that names it. A key that is not
// requested and not removed stays in every set that names it, also where the Inventory does not
// hold its item (design.md, "State_Sync").
//
// Emptied sets take the shape that normalization gives them: an Association_Kind without keys and
// `pairAssociations` without Association_Kinds are left out, `groupEntities` of an entity or a Link
// is left out when empty, and that of a Component stays as an empty list.
//
// The items that the removal keeps stay in their order. `lastApplied` is not touched: the provider
// order of each removed item stays recorded, so a Change_Event older than the removal cannot bring
// the item back (Req 5.3); `apply-event.ts` records the order of a removal event itself.
import type {
  Component,
  Entity,
  EntityKey,
  Inventory,
  ItemKey,
  KindName,
  Link,
  PairAssociations,
} from "@rackwalk/contract";
import {
  type HolderChange,
  type ReverseIndex,
  updateReverseIndex,
  type WorldState,
} from "./world-state.js";

/** The result of a cascading removal. */
export interface Removal {
  /** The Inventory without the removed Hall_Items and without every reference to them. */
  readonly inventory: Inventory;
  /** The reverse index of that Inventory. */
  readonly reverseIndex: ReverseIndex;
  /**
   * The keys of the Hall_Items that the removal took out of the Inventory, the requested ones and
   * those that the cascade added, each once, in code-unit order. A requested key whose item the
   * Inventory did not hold is not among them.
   */
  readonly removed: readonly ItemKey[];
  /**
   * The keys of the kept holders whose `pairAssociations` lost a key, in code-unit order. The diff
   * and the Change_Event reducer can use them; the reverse index already reflects them.
   */
  readonly changedHolders: readonly ItemKey[];
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The relationships without the dropped keys, or undefined where none remains. */
function pairsWithout(
  associations: PairAssociations,
  dropped: ReadonlySet<ItemKey>,
): PairAssociations | undefined {
  const result: PairAssociations = {};
  let any = false;
  for (const [kind, keys] of Object.entries(associations)) {
    const kept = keys.filter((key) => !dropped.has(key));
    if (kept.length > 0) {
      result[kind as KindName] = kept;
      any = true;
    }
  }
  return any ? result : undefined;
}

/**
 * The memberships without the removed Group_Entities, or undefined where they name none of them,
 * so the caller keeps the item as it is.
 */
function groupsWithout(
  groups: readonly EntityKey[] | undefined,
  removedGroups: ReadonlySet<ItemKey>,
): EntityKey[] | undefined {
  if (removedGroups.size === 0 || !groups?.some((group) => removedGroups.has(group))) {
    return undefined;
  }
  return groups.filter((group) => !removedGroups.has(group));
}

/**
 * Removes the Hall_Items with the given keys from the Inventory, together with everything that
 * depends on them (file header), and updates the reverse index to match.
 *
 * @param inventory The Inventory to remove from.
 * @param reverseIndex The reverse index of that Inventory (`buildReverseIndex(inventory)`).
 * @param keys The keys of the entities, Components, or Links to remove.
 */
export function cascadeRemove(
  inventory: Inventory,
  reverseIndex: ReverseIndex,
  keys: Iterable<ItemKey>,
): Removal {
  const removing = new Set<ItemKey>(keys);
  if (removing.size === 0) {
    return { inventory, reverseIndex, removed: [], changedHolders: [] };
  }
  const removed: ItemKey[] = [];
  const changes: HolderChange[] = [];

  // The removed items: the requested entities, the Components of a removed entity, and the Links
  // of a removed Component. Each removed holder takes its relationships out of the index.
  const keptEntities: Entity[] = [];
  for (const entity of inventory.entities) {
    if (removing.has(entity.key)) {
      removed.push(entity.key);
      if (entity.pairAssociations !== undefined) {
        changes.push({ holder: entity.key, before: entity.pairAssociations });
      }
    } else {
      keptEntities.push(entity);
    }
  }
  const removedComponentsAndLinks = new Set<ItemKey>();
  const keptComponents: Component[] = [];
  for (const component of inventory.components) {
    if (removing.has(component.key) || removing.has(component.entityKey)) {
      removing.add(component.key);
      removedComponentsAndLinks.add(component.key);
      removed.push(component.key);
      if (component.pairAssociations !== undefined) {
        changes.push({ holder: component.key, before: component.pairAssociations });
      }
    } else {
      keptComponents.push(component);
    }
  }
  const keptLinks: Link[] = [];
  for (const link of inventory.links) {
    const [first, second] = link.endpoints;
    if (removing.has(link.key) || removing.has(first) || removing.has(second)) {
      removing.add(link.key);
      removedComponentsAndLinks.add(link.key);
      removed.push(link.key);
    } else {
      keptLinks.push(link);
    }
  }

  // The kept holders that name a removed key, found through the reverse index.
  const droppedOf = new Map<ItemKey, Set<ItemKey>>();
  for (const key of removing) {
    for (const holdersOfKind of reverseIndex.get(key)?.values() ?? []) {
      for (const holderKey of holdersOfKind) {
        if (!removing.has(holderKey)) {
          let dropped = droppedOf.get(holderKey);
          if (dropped === undefined) {
            dropped = new Set();
            droppedOf.set(holderKey, dropped);
          }
          dropped.add(key);
        }
      }
    }
  }

  // Group entities are entities, so only a removed entity or a requested key that names no
  // removed Component or Link can be a Group_Entity whose memberships go.
  const removedGroups = new Set<ItemKey>();
  for (const key of removing) {
    if (!removedComponentsAndLinks.has(key)) {
      removedGroups.add(key);
    }
  }
  const withPairs = <T extends Entity | Component>(item: T): T => {
    const dropped = droppedOf.get(item.key);
    if (dropped === undefined || item.pairAssociations === undefined) {
      return item;
    }
    const after = pairsWithout(item.pairAssociations, dropped);
    changes.push({ holder: item.key, before: item.pairAssociations, after });
    const { pairAssociations: _before, ...rest } = item;
    return (after === undefined ? rest : { ...rest, pairAssociations: after }) as T;
  };

  const entities = keptEntities.map((entity): Entity => {
    const next = withPairs(entity);
    const groups = groupsWithout(next.groupEntities, removedGroups);
    if (groups === undefined) {
      return next;
    }
    const { groupEntities: _before, ...rest } = next;
    return groups.length > 0 ? { ...rest, groupEntities: groups } : rest;
  });
  const components = keptComponents.map((component): Component => {
    const next = withPairs(component);
    const groups = groupsWithout(next.groupEntities, removedGroups);
    return groups === undefined ? next : { ...next, groupEntities: groups };
  });
  const links = keptLinks.map((link): Link => {
    const groups = groupsWithout(link.groupEntities, removedGroups);
    if (groups === undefined) {
      return link;
    }
    const { groupEntities: _before, ...rest } = link;
    return groups.length > 0 ? { ...rest, groupEntities: groups } : rest;
  });

  const unchanged =
    removed.length === 0 &&
    droppedOf.size === 0 &&
    entities.every((entity, i) => entity === keptEntities[i]) &&
    components.every((component, i) => component === keptComponents[i]) &&
    links.every((link, i) => link === keptLinks[i]);
  if (unchanged) {
    return { inventory, reverseIndex, removed: [], changedHolders: [] };
  }

  return {
    inventory: { ...inventory, entities, components, links },
    reverseIndex: updateReverseIndex(reverseIndex, changes),
    removed: removed.sort(compareCodeUnits),
    changedHolders: [...droppedOf.keys()].sort(compareCodeUnits),
  };
}

/**
 * The WorldState after a cascading removal of the given keys: its Inventory and its reverse index
 * as `cascadeRemove` returns them. The Layout and the Health_States are not recomputed; the
 * reducer that calls this runs `recompute` once after its whole step.
 */
export function removeFromState(state: WorldState, keys: Iterable<ItemKey>): WorldState {
  const removal = cascadeRemove(state.inventory, state.reverseIndex, keys);
  if (removal.inventory === state.inventory && removal.reverseIndex === state.reverseIndex) {
    return state;
  }
  return { ...state, inventory: removal.inventory, reverseIndex: removal.reverseIndex };
}
