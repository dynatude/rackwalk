// The Change_Event and read-result reducers (design.md, "State_Sync"; design choices 5, 13, and 14;
// Req 3.35, 5.2 to 5.7, 8.18). Pure: no I/O, no clock reads, and no input is changed in place.
//
// Ordering (Req 5.3, 5.4; design choice 13). A Change_Event is applied only when its provider
// order is newer than that of the last applied value of its item, which `lastApplied` records per
// key: the last Change_Event or read result applied for the key, or the full refresh that last
// reported it or no longer reported it (`apply-refresh.ts`). A Change_Event that is not newer is
// discarded whole, with the relationships that it carries, and the state stays as it is, so
// applying a Change_Event again changes nothing. An applied Change_Event records its order for its
// key, and a removal also for every key that its cascade removes, unless the key already has a
// newer one, so an older Change_Event can neither change an item nor bring a removed one back.
//
// Values (Req 5.2, 5.6). A Change_Event with values gives the item's complete new value. The value
// is keyed and checked by `normalizeItem` of the inventory module against the displayed state, with
// the rules that `normalize` applies to a full read, so the state never holds an item that
// normalization would skip, and each skipped item, membership, and pair relationship is recorded as
// a structure problem. The checked value replaces whatever the state holds under the key, with its
// fields, Health_Signals, memberships, and `pairAssociations` whole: a relationship that the value
// leaves out is removed, and a VM's new Hosting_Association replaces its old one. The reverse index
// follows in the same step. A value that normalization skips removes the item that the state held
// under the key through the cascade, as a full refresh would no longer hold it.
//
// A relationship or membership that names a key the state does not hold stays when that key has
// no recorded order newer than the Change_Event, because the Change_Event that adds the item may
// still be on its way (design.md, "State_Sync"). Where the key's item was removed, or its value
// skipped, at a newer order, the relationship is skipped, as a full refresh taken after both
// would not hold it. Each Change_Event therefore gives the same result in any delivery order.
//
// Dependents. A new value can change what the items that depend on the item may hold: the
// Components of an entity need an Equipment_Kind that their Component_Kind lists, a Link needs both
// Components in one Data_Hall, and the holders and members that name the item need it to be of a
// kind that the Association_Kind allows, which is first checked when an item that they named
// before it arrived comes in. `checkItem` checks each such dependent again against the new state;
// a dependent that no longer passes loses the relationships that fail or, where normalization would
// skip it, is removed through the cascade, and each is recorded.
//
// Removals (Req 5.7, 8.17, 8.18). A removal and a not-found read result remove the item through the
// cascade (`cascade.ts`): with an entity go its Components, with a Component its Links, and with
// every removed Hall_Item the relationships it holds and every relationship and membership that
// names it, so a removed Host leaves its VMs without a Hosting_Association. A removal of an item
// that the state does not hold still records its order and deletes its key from every set that
// names it.
//
// A read result is applied as a Change_Event of its item (Req 8.18). An applied Change_Event that
// reports a Host clears the Cloud_Connection's `hostsAbsent` flag (Req 3.35; design choice 5); only
// a full refresh sets it. The structure problems of an applied Change_Event replace those recorded
// before for its key and for the keys that its cascade removes. `recompute` runs once after each
// applied Change_Event; a discarded one returns the state unchanged. The reducers compare and store
// provider-reported values only: the pending values of vm-operations are layered on the served
// view after them (decisions.md item 20).
import {
  type ChangeEvent,
  type Inventory,
  type ItemKey,
  isHost,
  type PairAssociations,
  type ProviderOrder,
  type RawItem,
  type ReadResult,
} from "@rackwalk/contract";
import {
  checkItem,
  type InventoryItem,
  type ItemContext,
  keyOfRawItem,
  normalizeItem,
  type StructureProblem,
  withEntityRegion,
} from "../inventory/normalize.js";
import { cascadeRemove } from "./cascade.js";
import {
  type HolderChange,
  holdersNaming,
  type ReverseIndex,
  recompute,
  updateReverseIndex,
  type WorldState,
} from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * Whether a provider order is newer than the recorded one; every order is newer than none. One
 * Cloud_Adapter uses one basis for all its reports, so the values compare (`ProviderOrder`).
 */
export function isNewer(order: ProviderOrder, recorded: ProviderOrder | undefined): boolean {
  return recorded === undefined || order.value > recorded.value;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Every item of the Inventory by its key, with its category. */
function indexOf(inventory: Inventory): Map<ItemKey, InventoryItem> {
  const index = new Map<ItemKey, InventoryItem>();
  for (const item of inventory.entities) {
    index.set(item.key, { category: "entity", item });
  }
  for (const item of inventory.components) {
    index.set(item.key, { category: "component", item });
  }
  for (const item of inventory.links) {
    index.set(item.key, { category: "link", item });
  }
  return index;
}

/** The pair relationships that the item holds; Links hold none. */
function pairsOf(entry: InventoryItem | undefined): PairAssociations | undefined {
  return entry === undefined || entry.category === "link" ? undefined : entry.item.pairAssociations;
}

/**
 * Working data that the reductions of one grouping window share, so that each Change_Event of the
 * window costs time in proportion to what it changes and not to the whole Cloud_Connection
 * (Req 7.2). It is never part of a WorldState. `index` describes `inventory` and is kept current
 * while the Change_Events only replace or add single items; `lastApplied` is a copy that the window
 * made of the recorded orders, which the window's later Change_Events change in place. The states
 * between two Change_Events of a window are seen by nothing else, so sharing these does not change
 * a state that a caller holds.
 */
export interface ReductionDraft {
  inventory?: Inventory | undefined;
  index?: Map<ItemKey, InventoryItem> | undefined;
  lastApplied?: Map<ItemKey, ProviderOrder> | undefined;
}

/** The index of the Inventory: the draft's where it describes this Inventory, else a new one. */
function draftIndex(
  draft: ReductionDraft | undefined,
  inventory: Inventory,
): Map<ItemKey, InventoryItem> {
  if (draft?.index !== undefined && draft.inventory === inventory) {
    return draft.index;
  }
  const index = indexOf(inventory);
  if (draft !== undefined) {
    draft.inventory = inventory;
    draft.index = index;
  }
  return index;
}

/** Whether two items hold the same pair relationships, kind by kind and key by key in order. */
function samePairs(a: PairAssociations | undefined, b: PairAssociations | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  const kinds = Object.keys(a);
  if (kinds.length !== Object.keys(b).length) {
    return false;
  }
  const inA: Readonly<Record<string, readonly ItemKey[]>> = a;
  const inB: Readonly<Record<string, readonly ItemKey[]>> = b;
  for (const kind of kinds) {
    const x = inA[kind];
    const y = Object.hasOwn(inB, kind) ? inB[kind] : undefined;
    if (x === undefined || y === undefined || x.length !== y.length) {
      return false;
    }
    for (let at = 0; at < x.length; at += 1) {
      if (x[at] !== y[at]) {
        return false;
      }
    }
  }
  return true;
}

/** The items with the item in place of the one with its key, or inserted in ascending key order. */
function placed<T extends { readonly key: ItemKey }>(items: readonly T[], item: T): T[] {
  const at = items.findIndex(({ key }) => key === item.key);
  if (at >= 0) {
    const next = [...items];
    next[at] = item;
    return next;
  }
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const key = items[middle]?.key;
    if (key !== undefined && key < item.key) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return [...items.slice(0, low), item, ...items.slice(low)];
}

/** The Inventory with the item in place (`placed`). */
function place(inventory: Inventory, entry: InventoryItem): Inventory {
  switch (entry.category) {
    case "entity":
      return { ...inventory, entities: placed(inventory.entities, entry.item) };
    case "component":
      return { ...inventory, components: placed(inventory.components, entry.item) };
    case "link":
      return { ...inventory, links: placed(inventory.links, entry.item) };
  }
}

/** The key of the item, membership holder, or relationship holder that a problem is about. */
function subjectOf(problem: StructureProblem): ItemKey {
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

/**
 * The recorded orders with the order set for each key that has no newer one: a copy, or, where the
 * recorded orders are already the copy of the draft's window, that copy changed in place.
 */
function withOrder(
  lastApplied: ReadonlyMap<ItemKey, ProviderOrder>,
  keys: Iterable<ItemKey>,
  order: ProviderOrder,
  draft?: ReductionDraft,
): Map<ItemKey, ProviderOrder> {
  const next =
    draft?.lastApplied !== undefined && draft.lastApplied === lastApplied
      ? draft.lastApplied
      : new Map(lastApplied);
  if (draft !== undefined) {
    draft.lastApplied = next;
  }
  for (const key of keys) {
    if (isNewer(order, next.get(key))) {
      next.set(key, order);
    }
  }
  return next;
}

/**
 * The keys of the items whose checks read the item: the Components of an entity, the Links of
 * those Components or of a Component, the holders whose `pairAssociations` name the item, and the
 * members whose `groupEntities` name it. In code-unit order, without the item itself.
 */
function dependentsOf(
  inventory: Inventory,
  reverseIndex: ReverseIndex,
  entry: InventoryItem,
): ItemKey[] {
  const key = entry.item.key;
  const dependents = new Set<ItemKey>();
  const ownComponents = new Set<ItemKey>();
  if (entry.category === "component") {
    ownComponents.add(key);
  }
  if (entry.category === "entity") {
    for (const component of inventory.components) {
      if (component.entityKey === key) {
        dependents.add(component.key);
        ownComponents.add(component.key);
      }
    }
  }
  if (ownComponents.size > 0) {
    for (const link of inventory.links) {
      if (ownComponents.has(link.endpoints[0]) || ownComponents.has(link.endpoints[1])) {
        dependents.add(link.key);
      }
    }
  }
  for (const holder of holdersNaming(reverseIndex, key)) {
    dependents.add(holder);
  }
  for (const member of [...inventory.entities, ...inventory.components, ...inventory.links]) {
    const groups: readonly ItemKey[] | undefined = member.groupEntities;
    if (groups?.includes(key) === true) {
      dependents.add(member.key);
    }
  }
  dependents.delete(key);
  return [...dependents].sort(compareCodeUnits);
}

// ---------------------------------------------------------------------------------------------
// The two kinds of step
// ---------------------------------------------------------------------------------------------

/**
 * Whether a new value leaves unchanged everything that the checks of the item's dependents read:
 * its category and kind, the Region of an entity (the Data_Hall of its Components), the entity of
 * a Component, and the two Components of a Link. The dependents then need no second check.
 */
function sameStructure(old: InventoryItem | undefined, next: InventoryItem): boolean {
  if (old === undefined || old.item.kind !== next.item.kind) {
    return false;
  }
  if (old.category === "entity" && next.category === "entity") {
    return old.item.region === next.item.region;
  }
  if (old.category === "component" && next.category === "component") {
    return old.item.entityKey === next.item.entityKey;
  }
  if (old.category === "link" && next.category === "link") {
    return (
      old.item.endpoints[0] === next.item.endpoints[0] &&
      old.item.endpoints[1] === next.item.endpoints[1]
    );
  }
  return false;
}

/**
 * The reduction of a removal or a not-found read result whose order is newer (file header),
 * before the Layout is mapped and the Health_States are computed again (`recompute`).
 */
function reduceRemoval(
  state: WorldState,
  key: ItemKey,
  order: ProviderOrder,
  draft?: ReductionDraft,
): WorldState {
  const removal = cascadeRemove(state.inventory, state.reverseIndex, [key]);
  if (draft !== undefined) {
    // A cascade also replaces the items that named what it removes: the index is built anew.
    draft.inventory = undefined;
    draft.index = undefined;
  }
  const gone = new Set<ItemKey>([key, ...removal.removed]);
  return {
    ...state,
    inventory: removal.inventory,
    reverseIndex: removal.reverseIndex,
    lastApplied: withOrder(state.lastApplied, gone, order, draft),
    problems: {
      ...state.problems,
      structure: state.problems.structure.filter((problem) => !gone.has(subjectOf(problem))),
    },
  };
}

/**
 * The reduction of a Change_Event with values or a found read result whose order is newer, before
 * the Layout is mapped and the Health_States are computed again (`recompute`).
 */
function reduceValues(
  state: WorldState,
  key: ItemKey,
  order: ProviderOrder,
  raw: RawItem,
  now: number,
  draft?: ReductionDraft,
): WorldState {
  const { connectionId, capabilitySet, settings } = state;
  const reportedKey = keyOfRawItem(connectionId, raw);
  if (reportedKey !== key) {
    throw new Error(
      `a Change_Event for ${key} gives the values of ${reportedKey}; a Change_Event's key is that of its item`,
    );
  }
  const before = draftIndex(draft, state.inventory);
  const context = (lookup: Map<ItemKey, InventoryItem>): Omit<ItemContext, "keepAbsent"> => ({
    registry: settings.registry,
    capabilitySet,
    connectionId,
    lookup: (other) => lookup.get(other),
  });
  const result = normalizeItem({
    ...context(before),
    // Keep what names an item not yet arrived; skip what names one removed at a newer order.
    keepAbsent: (absent) => {
      const recorded = state.lastApplied.get(absent);
      return recorded === undefined || recorded.value < order.value;
    },
    raw,
    receivedAt: now,
  });
  const problems: StructureProblem[] = [...result.problems];
  const gone = new Set<ItemKey>([key]);
  let { inventory, reverseIndex } = state;
  // Whether the step only puts the new value in place, so the draft's index can follow it.
  let simple = true;
  const remove = (keys: readonly ItemKey[]): void => {
    if (keys.length === 0) {
      return;
    }
    simple = false;
    const removal = cascadeRemove(inventory, reverseIndex, keys);
    inventory = removal.inventory;
    reverseIndex = removal.reverseIndex;
    for (const removed of removal.removed) {
      gone.add(removed);
    }
  };
  const replace = (entry: InventoryItem, was: InventoryItem | undefined): void => {
    inventory = place(inventory, entry);
    const change: HolderChange = {
      holder: entry.item.key,
      before: pairsOf(was),
      after: pairsOf(entry),
    };
    if (!samePairs(change.before, change.after)) {
      reverseIndex = updateReverseIndex(reverseIndex, [change]);
    }
  };

  const next = result.item;
  if (next === undefined) {
    // Normalization skips the new value, so the state holds nothing under the key.
    remove([key]);
  } else {
    let old = before.get(key);
    if (old !== undefined && old.category !== next.category) {
      remove([key]);
      old = undefined;
    }
    replace(next, old);
    if (next.category === "entity") {
      inventory = withEntityRegion(inventory, next.item);
    }

    // Check again what depends on the item, unless the new value changes nothing that those
    // checks read: a changed field or Health_Signal leaves every dependent as it is.
    const dependents = sameStructure(old, next) ? [] : dependentsOf(inventory, reverseIndex, next);
    if (dependents.length > 0) {
      simple = false;
      const after = indexOf(inventory);
      const recheck: ItemContext = { ...context(after), keepAbsent: () => true };
      const skipped: ItemKey[] = [];
      for (const dependentKey of dependents) {
        const dependent = after.get(dependentKey);
        if (dependent === undefined) {
          continue;
        }
        const checked = checkItem(dependent, recheck);
        problems.push(...checked.problems);
        if (checked.item === undefined) {
          skipped.push(dependentKey);
        } else if (checked.item !== dependent) {
          replace(checked.item, dependent);
        }
      }
      remove(skipped);
    }
  }

  if (draft !== undefined) {
    if (simple && next !== undefined) {
      before.set(key, next);
      draft.inventory = inventory;
      draft.index = before;
    } else {
      draft.inventory = undefined;
      draft.index = undefined;
    }
  }

  const reportsHost = next?.category === "entity" && isHost(next.item);
  return {
    ...state,
    inventory,
    reverseIndex,
    lastApplied: withOrder(state.lastApplied, gone, order, draft),
    hostsAbsent: state.hostsAbsent && !reportsHost,
    problems: {
      ...state.problems,
      structure: [
        ...state.problems.structure.filter((problem) => !gone.has(subjectOf(problem))),
        ...problems,
      ],
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The reducers
// ---------------------------------------------------------------------------------------------

/**
 * The WorldState after one Change_Event (file header): unchanged where the Change_Event is not
 * newer than the last applied value of its item, and otherwise with the item's new value or its
 * removal applied, the Layout mapped again, and the Health_States recomputed.
 *
 * @param now The receipt time, epoch ms: the stamp of the new Health_Signals and the time of the
 *   computation for the Staleness_Threshold (Req 4.9).
 * @throws Error when a Change_Event with values gives the values of another key.
 */
export function applyChangeEvent(state: WorldState, event: ChangeEvent, now: number): WorldState {
  const reduced = reduceChangeEvent(state, event, now);
  return reduced === state ? state : recompute(reduced, now);
}

/**
 * `applyChangeEvent` without its last part: the WorldState with the Change_Event applied to the
 * Inventory, the reverse index, the recorded orders, and the structure problems, and with the
 * Layout and the Health_States of the state before. The same object where the Change_Event is not
 * newer. A caller that applies several Change_Events as one step reduces each with this function
 * and calls `recompute` once at the end (`applyChangeEventWindow`; Req 7.2), because mapping the
 * Layout and computing the Health_States take time in proportion to the whole Cloud_Connection.
 *
 * @param now The receipt time, epoch ms: the stamp of the new Health_Signals.
 * @param draft The working data of the window, where the caller reduces several Change_Events in
 *   a row and keeps only the last state (`ReductionDraft`). The states before the last one share
 *   data with it then and must not be used again.
 * @throws Error when a Change_Event with values gives the values of another key.
 */
export function reduceChangeEvent(
  state: WorldState,
  event: ChangeEvent,
  now: number,
  draft?: ReductionDraft,
): WorldState {
  if (!isNewer(event.order, state.lastApplied.get(event.key))) {
    return state;
  }
  return event.change === "removal"
    ? reduceRemoval(state, event.key, event.order, draft)
    : reduceValues(state, event.key, event.order, event.item, now, draft);
}

/**
 * The WorldState after one read on request (Req 8.16 to 8.18): a found result is applied as a
 * Change_Event with its values, and a not-found result as the removal of its item.
 *
 * @param now As for `applyChangeEvent`.
 * @throws Error when a found result gives the values of another key.
 */
export function applyReadResult(state: WorldState, result: ReadResult, now: number): WorldState {
  if (!isNewer(result.order, state.lastApplied.get(result.key))) {
    return state;
  }
  return recompute(
    result.result === "not-found"
      ? reduceRemoval(state, result.key, result.order)
      : reduceValues(state, result.key, result.order, result.item, now),
    now,
  );
}
