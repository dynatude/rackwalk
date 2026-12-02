// The full-refresh reducer (design.md, "State_Sync"; design choices 5, 14, 15, and 17; Req 3.35,
// 5.1, 5.6, 5.7). Pure: no I/O, no clock reads, and no input is changed in place.
//
// A full refresh gives the state of every item of the Cloud_Connection as of one provider order.
// `applyRefresh` replaces the items that the state holds with those that the refresh reports: the
// fields and Health_Signals of every entity, Hosts, VMs, and Extension entities alike, of every
// Component and Link, each item's memberships, and each holder's `pairAssociations` whole, the
// Hosting_Association of each VM among them (Req 5.1, 5.6). A relationship that the refresh leaves
// out of a holder's set is gone, and a VM that the refresh reports on another Host has the new
// Hosting_Association. What the refresh no longer reports is removed through the cascade
// (`cascade.ts`, Req 5.7), so nothing that the state keeps names a removed Hall_Item.
//
// The refresh is a normalized Inventory (`normalize` in the inventory module), which holds no
// Component without its entity, no Link without its Components, and no relationship whose other
// end it does not hold, so the cascade only has to clean up what a caller-built Inventory still
// names. The structure problems and the `incomplete-data` problems of the refresh replace those
// of the full refresh before (design choice 17).
//
// The `hostsAbsent` flag is set when the refresh reports no entity of the kind Host and cleared
// when it reports one (Req 3.35; design choice 5). A refresh without VMs needs no flag: no rule
// removes VM_Racks, and an Inventory without Hosts or VMs is ordinary (design choice 15).
//
// `lastApplied` records the refresh's provider order for every item that the refresh reports and
// for every item that the state held or had recorded and the refresh no longer reports, so a
// Change_Event older than the refresh neither changes a reported item nor brings back a removed
// one (Req 5.3; design choice 13). The pending values of vm-operations stay outside the reducer
// (decisions.md item 20). The Cloud_Connection_Status stays as it is; the refresh scheduler sets it.
//
// Activity_Values (hall-polish Req 26.11; design choice 26). While the Capability_Set of the
// Cloud_Connection includes an activity feature, the activity reads own the Activity_Value fields
// (`ACTIVITY_VALUE_FIELDS`) and send their changes through the `ActivityQueue` in batches. A full
// refresh then keeps each Activity_Value field that the state already holds for an entity or
// Component, in place of the value that the full read reports, so the refresh neither overwrites
// nor sends the activity fields in bulk, and a Simulated_Adapter whose full read and activity read
// both report the `cpuUtilization` and `memoryUtilization` of a Host does not flip its gauges
// between the two. A field that the state does not hold yet, as for a new item, takes the value of
// the full read.
import {
  ACTIVITY_FEATURE_IDS,
  ACTIVITY_VALUE_FIELDS,
  type CapabilitySet,
  type FieldValues,
  type IncompleteData,
  type Inventory,
  type ItemKey,
  isHost,
  type PairAssociations,
  type ProviderOrder,
} from "@rackwalk/contract";
import type { StructureProblem } from "../inventory/normalize.js";
import { cascadeRemove } from "./cascade.js";
import {
  type HolderChange,
  recompute,
  updateReverseIndex,
  type WorldState,
} from "./world-state.js";

/**
 * One full refresh of a Cloud_Connection. A `NormalizeResult` with the provider order of its raw
 * report added (`{ ...normalize(input), order: input.raw.order }`) is one.
 */
export interface FullRefresh {
  /** The normalized Inventory of the refresh. */
  readonly inventory: Inventory;
  /** The provider order as of which the refresh gives the state of every item (`RawInventory.order`). */
  readonly order: ProviderOrder;
  /** The skipped items, memberships, and pair relationships of the refresh; none where absent. */
  readonly problems?: readonly StructureProblem[] | undefined;
  /** The `incomplete-data` problems of the refresh (design choice 17); none where absent. */
  readonly incompleteData?: readonly IncompleteData[] | undefined;
}

/** Every key of the Inventory: its entities, Components, and Links. */
function keysOf(inventory: Inventory): Set<ItemKey> {
  const keys = new Set<ItemKey>();
  for (const { key } of inventory.entities) {
    keys.add(key);
  }
  for (const { key } of inventory.components) {
    keys.add(key);
  }
  for (const { key } of inventory.links) {
    keys.add(key);
  }
  return keys;
}

/** The `pairAssociations` of each holder of the Inventory that holds relationships. */
function pairsOf(inventory: Inventory): Map<ItemKey, PairAssociations> {
  const result = new Map<ItemKey, PairAssociations>();
  for (const holder of [...inventory.entities, ...inventory.components]) {
    if (holder.pairAssociations !== undefined) {
      result.set(holder.key, holder.pairAssociations);
    }
  }
  return result;
}

/** Whether the activity reads own the Activity_Value fields of the Cloud_Connection (file header). */
function activityOwned(capabilitySet: CapabilitySet): boolean {
  return ACTIVITY_FEATURE_IDS.some((id) => capabilitySet.includes(id));
}

/**
 * The reported Inventory with the Activity_Value fields that `held` holds for each entity and
 * Component kept in place of the reported ones (file header). Records whose fields already agree
 * are kept as they are.
 */
function withHeldActivity(reported: Inventory, held: Inventory): Inventory {
  const heldFields = new Map<ItemKey, FieldValues>();
  for (const { key, fields } of held.entities) heldFields.set(key, fields);
  for (const { key, fields } of held.components) heldFields.set(key, fields);
  if (heldFields.size === 0) {
    return reported;
  }
  let changed = false;
  const keep = <T extends { readonly key: ItemKey; readonly fields: FieldValues }>(
    record: T,
  ): T => {
    const was = heldFields.get(record.key);
    if (was === undefined) {
      return record;
    }
    let fields: FieldValues | undefined;
    for (const field of ACTIVITY_VALUE_FIELDS) {
      const value = was[field];
      if (value === undefined || record.fields[field] === value) {
        continue;
      }
      fields ??= { ...record.fields };
      fields[field] = value;
    }
    if (fields === undefined) {
      return record;
    }
    changed = true;
    return { ...record, fields };
  };
  const entities = reported.entities.map(keep);
  const components = reported.components.map(keep);
  return changed ? { ...reported, entities, components } : reported;
}

/**
 * The WorldState after a full refresh, with the Layout mapped again and the Health_States
 * recomputed (file header).
 *
 * @param now The time of the computation, epoch ms, for the Staleness_Threshold (Req 4.9).
 * @throws Error when the refresh is of another Cloud_Connection.
 */
export function applyRefresh(state: WorldState, refresh: FullRefresh, now: number): WorldState {
  if (refresh.inventory.connectionId !== state.connectionId) {
    throw new Error(
      `a full refresh of Cloud_Connection ${refresh.inventory.connectionId} cannot be applied to the state of ${state.connectionId}`,
    );
  }
  const reported = activityOwned(state.capabilitySet)
    ? withHeldActivity(refresh.inventory, state.inventory)
    : refresh.inventory;

  // Replace the relationships of every holder whole: each holder's newest report decides them.
  const before = pairsOf(state.inventory);
  const after = pairsOf(reported);
  const changes: HolderChange[] = [];
  for (const [holder, pairs] of after) {
    const was = before.get(holder);
    if (was !== pairs) {
      changes.push({ holder, before: was, after: pairs });
    }
  }
  for (const [holder, was] of before) {
    if (!after.has(holder)) {
      changes.push({ holder, before: was });
    }
  }
  const replacedIndex = updateReverseIndex(state.reverseIndex, changes);

  // Remove through the cascade what the refresh no longer reports.
  const reportedKeys = keysOf(reported);
  const gone = [...keysOf(state.inventory)].filter((key) => !reportedKeys.has(key));
  const { inventory, reverseIndex } = cascadeRemove(reported, replacedIndex, gone);

  const lastApplied = new Map<ItemKey, ProviderOrder>();
  for (const key of state.lastApplied.keys()) {
    lastApplied.set(key, refresh.order);
  }
  for (const key of gone) {
    lastApplied.set(key, refresh.order);
  }
  for (const key of reportedKeys) {
    lastApplied.set(key, refresh.order);
  }

  return recompute(
    {
      ...state,
      inventory,
      reverseIndex,
      fullRefreshApplied: true,
      lastApplied,
      hostsAbsent: !inventory.entities.some(isHost),
      problems: {
        ...state.problems,
        structure: [...(refresh.problems ?? [])],
        incompleteData: [...(refresh.incompleteData ?? [])],
      },
    },
    now,
  );
}
