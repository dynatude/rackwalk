// The `WorldState` of one Cloud_Connection (design.md, "The hall snapshot and the computation
// pipeline" and "State_Sync"; design choices 5, 8, 13, 14, and 15; Req 3.12, 3.35, 4.1, 5.1, 5.7,
// 8.7, 8.21). Pure: no I/O, no clock reads.
//
// The backend holds one WorldState per Cloud_Connection: the normalized Inventory, the Layout of
// each Data_Hall, the Health_States with their reasons, the provider order of the last applied
// value of each item, the Capability_Set, the Cloud_Connection_Status, the `hostsAbsent` flag, and
// the problems recorded for Administrators. The State_Sync reducers (`apply-refresh.ts`,
// `apply-event.ts`, `cascade.ts`) produce a new WorldState from the old one and run `recompute`
// after every step, so the Layout and the Health_States always follow from the Inventory through
// the same pure functions (design choice 8). A WorldState is never changed in place.
//
// The reverse index maps each key to the holders whose `pairAssociations` name it, by
// Association_Kind. Every reducer step keeps it current with `updateReverseIndex`, so that:
// - a removal finds every holder that names the removed key and deletes the key from that holder's
//   set in the same step (Req 5.7);
// - the hall data and updates of a Data_Hall find the relationships whose holder lies in another
//   Data_Hall of the same Cloud_Connection (Req 8.21);
// - each Host maps to the VMs that it runs, because the Hosting_Association of each VM is in the
//   VM's `pairAssociations` like every other pair relationship (design choice 14).
// A key that a holder names but the Inventory does not hold, for example because the Change_Event
// that adds the item has not arrived yet, stays in the index, as it stays in the holder's set.
// `buildReverseIndex(state.inventory)` equals the index of every WorldState.
//
// Nothing here assumes a Host or a VM: an Inventory without either is ordinary (design choice 15).
import {
  type ActiveOperation,
  type AssociationRel,
  type CapabilitySet,
  type CloudConnectionError,
  type CloudConnectionStatus,
  COMPUTE_KINDS,
  type ConfiguredHealthRule,
  type ConnectionId,
  type DataHallId,
  type EntityKey,
  type IncompleteData,
  type Inventory,
  type ItemKey,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutOptions,
  type LayoutRePlaced,
  type OperationId,
  type PairAssociations,
  type ProviderOrder,
  type RecordedProblem,
} from "@rackwalk/contract";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { computeHealth, type HealthResult } from "../health/compute-health.js";
import type { StructureProblem } from "../inventory/normalize.js";
import { mapLayout, type SkippedEntry } from "../layout/map-layout.js";

// ---------------------------------------------------------------------------------------------
// The WorldState
// ---------------------------------------------------------------------------------------------

/**
 * The inputs of the mapping and the health computation that stay fixed while the backend runs,
 * apart from `layoutDefinitions`, which the State_Sync's `definitions` step replaces. Two
 * WorldStates that any other reducer step relates share one `WorldSettings`.
 */
export interface WorldSettings {
  /** The enabled Extensions; `mapLayout` and `computeHealth` read its declarations. */
  readonly registry: ExtensionRegistry;
  /** The layout options without a Layout_Definition (`resolveLayoutOptions`). */
  readonly layoutOptions: LayoutOptions;
  /**
   * The applied Layout_Definitions of the Cloud_Connection, at most one per Data_Hall, which
   * administration supplies; empty in hall-model (administration design choice 7).
   */
  readonly layoutDefinitions: readonly LayoutDefinition[];
  /** The configured Health_Rules in Backend_Configuration order (design choice 9). */
  readonly configuredRules: readonly ConfiguredHealthRule[];
}

/** The problems that the WorldState of one Cloud_Connection records for Administrators. */
export interface WorldProblems {
  /** The skipped items, memberships, and pair relationships of the last normalization. */
  readonly structure: readonly StructureProblem[];
  /**
   * The `incomplete-data` problems of the last successful full read; a failed retrieval keeps
   * them (design choice 17).
   */
  readonly incompleteData: readonly IncompleteData[];
  /** The errors that mark the Cloud_Connection Unavailable (Req 1.4, 1.23). */
  readonly connectionErrors: readonly CloudConnectionError[];
  /** The Layout_Definition entries that the last mapping skipped; `recompute` sets them. */
  readonly layout: readonly SkippedEntry[];
  /**
   * The one-time re-placement of each Data_Hall whose stored Layout lacked the Middle_Out_Order
   * marker (hall-polish Req 24.5), one per Data_Hall, in Data_Hall order. `recompute` adds or
   * replaces the record of each Data_Hall that a mapping re-places and keeps the others, so the
   * record stands after the mapping that drops the stored Layout.
   */
  readonly rePlaced: readonly LayoutRePlaced[];
}

/**
 * The reverse index: for each key that a holder's `pairAssociations` name, by Association_Kind,
 * the holders that name it. Read it through `holdersNaming` and `relationshipsNaming`, whose
 * results do not depend on the order in which the holders were added.
 */
export type ReverseIndex = ReadonlyMap<ItemKey, ReadonlyMap<KindName, ReadonlySet<ItemKey>>>;

/** The state of one Cloud_Connection that the State_Sync keeps. */
export interface WorldState {
  readonly connectionId: ConnectionId;
  /**
   * The name of the Cloud_Connection, which the Data_Hall list shows; a rename is a change of the
   * Data_Hall list (Req 8.1, 8.9).
   */
  readonly connectionName: string;
  readonly settings: WorldSettings;
  /** The normalized Inventory, with provider-reported values only (decisions.md item 20). */
  readonly inventory: Inventory;
  /**
   * The Layout of each Data_Hall of the Cloud_Connection, as the last `recompute` mapped it. Empty
   * until the first `recompute`.
   */
  readonly layout: Layout;
  /**
   * The Layout that storage held for the Data_Halls of the Cloud_Connection at startup, which
   * `recompute` uses as the Previous_Layout in place of `layout` until a full refresh has been
   * applied, so the stored positions survive a restart (Req 3.19, 3.20). Null afterwards.
   */
  readonly storedLayout: Layout | null;
  /**
   * The Data_Halls of `storedLayout` whose stored Layout carries the Middle_Out_Order marker
   * (hall-polish design choice 24). `recompute` passes them to `mapLayout` with the stored Layout,
   * which re-places the other Data_Halls once (hall-polish Req 24.5, 24.6).
   */
  readonly storedMiddleOut: ReadonlySet<DataHallId>;
  /** Whether a full refresh has been applied; `applyRefresh` sets it. */
  readonly fullRefreshApplied: boolean;
  /** The Health_States with their reasons, as the last `recompute` computed them (Req 4.1, 4.11). */
  readonly health: HealthResult;
  /**
   * The provider timestamp or sequence number of the last applied value of each entity,
   * Component, and Link (Req 5.3; design choice 13).
   */
  readonly lastApplied: ReadonlyMap<ItemKey, ProviderOrder>;
  readonly capabilitySet: CapabilitySet;
  /** The Cloud_Connection_Status (Req 8.7); its `refreshInterval` gives the Staleness_Threshold. */
  readonly connectionStatus: CloudConnectionStatus;
  /**
   * Set when a full refresh reports no Host, cleared when a full refresh or an applied
   * Change_Event reports one (Req 3.35; design choice 5).
   */
  readonly hostsAbsent: boolean;
  readonly problems: WorldProblems;
  /** The holders that name each key in their `pairAssociations` (design choice 14). */
  readonly reverseIndex: ReverseIndex;
  /**
   * The Submitted and In_Progress Operations on targets of the Cloud_Connection, which the
   * Operation_Service sets through `StateSync.applyOperations` (vm-operations Req 5.17). Their
   * pending overlay (`overlay.ts`) is applied only where records go to the wire, never to
   * `inventory` (vm-operations design choice 4).
   */
  readonly operations: ReadonlyMap<OperationId, ActiveOperation>;
}

/** What `createWorldState` needs. */
export interface WorldStateInit {
  readonly connectionId: ConnectionId;
  /** The name that the Backend_Configuration gives the Cloud_Connection; the identifier when absent. */
  readonly connectionName?: string | undefined;
  readonly settings: WorldSettings;
  readonly capabilitySet: CapabilitySet;
  /** The Refresh_Interval of the Cloud_Connection, in milliseconds. */
  readonly refreshInterval: number;
  /**
   * The Activity_Interval of the Cloud_Connection in seconds (`activityIntervalSecondsOf`), which
   * the Cloud_Connection_Status carries (hall-polish Req 26.14). Absent: 0, the reads are off.
   */
  readonly activityIntervalSeconds?: number | undefined;
  /** The Layout that storage holds for the Cloud_Connection's Data_Halls; none means empty (Req 3.20). */
  readonly storedLayout?: Layout | undefined;
  /**
   * The Data_Halls of `storedLayout` whose stored Layout carries the Middle_Out_Order marker
   * (`storedMiddleOutOf`). Absent: every Data_Hall of `storedLayout` carries it.
   */
  readonly storedMiddleOut?: ReadonlySet<DataHallId> | undefined;
}

/** An Inventory of the Cloud_Connection that holds nothing. */
export function emptyInventory(connectionId: ConnectionId): Inventory {
  return {
    connectionId,
    regions: [],
    availabilityZones: [],
    entities: [],
    components: [],
    links: [],
  };
}

/** The Health_States of an empty Inventory and an empty Layout. */
export function emptyHealth(): HealthResult {
  return {
    items: new Map(),
    equipment: new Map(),
    racks: new Map(),
    rows: new Map(),
    dataHalls: new Map(),
    unmatched: [],
  };
}

/** No recorded problem. */
export const NO_PROBLEMS: WorldProblems = {
  structure: [],
  incompleteData: [],
  connectionErrors: [],
  layout: [],
  rePlaced: [],
};

/** The index of no holder. */
export const EMPTY_REVERSE_INDEX: ReverseIndex = new Map();

/**
 * The WorldState of a Cloud_Connection before its first full refresh: no Inventory, no Layout, no
 * Health_State, no applied value, and a Cloud_Connection_Status without a successful refresh.
 */
export function createWorldState(init: WorldStateInit): WorldState {
  return {
    connectionId: init.connectionId,
    connectionName: init.connectionName ?? init.connectionId,
    settings: init.settings,
    inventory: emptyInventory(init.connectionId),
    layout: { dataHalls: [] },
    storedLayout: init.storedLayout ?? { dataHalls: [] },
    storedMiddleOut:
      init.storedMiddleOut ?? new Set((init.storedLayout?.dataHalls ?? []).map(({ id }) => id)),
    fullRefreshApplied: false,
    health: emptyHealth(),
    lastApplied: new Map(),
    capabilitySet: init.capabilitySet,
    connectionStatus: {
      lastSuccessfulRefresh: null,
      refreshInterval: init.refreshInterval,
      readRequestsFailing: false,
      unavailable: false,
      lastActivityRead: null,
      activityIntervalSeconds: init.activityIntervalSeconds ?? 0,
    },
    hostsAbsent: false,
    problems: NO_PROBLEMS,
    reverseIndex: EMPTY_REVERSE_INDEX,
    operations: new Map(),
  };
}

/**
 * Every problem that the WorldState records for Administrators: the Cloud_Connection errors, the
 * incomplete data, the structure problems, the skipped Layout_Definition entries, and the items
 * whose Health_Signals match no Health_Rule (Req 4.10), in that order.
 */
export function recordedProblems(state: WorldState): RecordedProblem[] {
  const { problems } = state;
  return [
    ...problems.connectionErrors,
    ...problems.incompleteData,
    ...problems.structure,
    ...problems.layout,
    ...state.health.unmatched,
  ];
}

// ---------------------------------------------------------------------------------------------
// recompute
// ---------------------------------------------------------------------------------------------

/**
 * Maps the Layout again and then recomputes the Health_States, the step that runs after every
 * reducer step. `mapLayout` receives the current Layout as the Previous_Layout, so Equipment keeps
 * its Rack_Slots under non-structural change (Req 3.12), and the Cloud_Connection's `hostsAbsent`
 * flag (Req 3.35). Before the first full refresh, the stored Layout is the Previous_Layout; the
 * first `recompute` after a full refresh uses it and drops it.
 *
 * @param now The time of the computation, epoch ms, for the Staleness_Threshold (Req 4.9).
 */
export function recompute(state: WorldState, now: number): WorldState {
  const { settings, inventory } = state;
  const declarations = settings.registry.declarations;
  const mapped = mapLayout({
    inventory,
    layoutDefinitions: settings.layoutDefinitions,
    previousLayout: state.storedLayout ?? state.layout,
    options: settings.layoutOptions,
    declarations,
    hostsAbsent: state.hostsAbsent,
    // The mapper's own Layout carries the marker; only a stored Layout can lack it.
    ...(state.storedLayout !== null ? { previousMiddleOut: state.storedMiddleOut } : {}),
  });
  const health = computeHealth({
    inventory,
    layout: mapped.layout,
    configuredRules: settings.configuredRules,
    declarations,
    now,
    refreshIntervalMs: state.connectionStatus.refreshInterval,
  });
  return {
    ...state,
    layout: mapped.layout,
    storedLayout: state.fullRefreshApplied ? null : state.storedLayout,
    health,
    problems: {
      ...state.problems,
      layout: mapped.skipped,
      rePlaced: withRePlaced(state.problems.rePlaced, mapped.rePlaced),
    },
  };
}

/** The re-placement records with those of a mapping added, one per Data_Hall, in Data_Hall order. */
function withRePlaced(
  recorded: readonly LayoutRePlaced[],
  added: readonly LayoutRePlaced[],
): readonly LayoutRePlaced[] {
  if (added.length === 0) {
    return recorded;
  }
  const byHall = new Map(recorded.map((record) => [record.dataHall, record] as const));
  for (const record of added) {
    byHall.set(record.dataHall, record);
  }
  return [...byHall.values()].sort((a, b) => compareCodeUnits(a.dataHall, b.dataHall));
}

// ---------------------------------------------------------------------------------------------
// The reverse index
// ---------------------------------------------------------------------------------------------

/**
 * One holder whose `pairAssociations` change in a reducer step: from `before` (absent for a holder
 * that the state did not hold) to `after` (absent for a holder that the step removes).
 */
export interface HolderChange {
  readonly holder: ItemKey;
  readonly before?: PairAssociations | undefined;
  readonly after?: PairAssociations | undefined;
}

/** The keys of each Association_Kind of a holder's `pairAssociations`, each once. */
function keysByKind(associations: PairAssociations | undefined): Map<KindName, Set<ItemKey>> {
  const result = new Map<KindName, Set<ItemKey>>();
  if (associations === undefined) {
    return result;
  }
  for (const [kind, keys] of Object.entries(associations)) {
    if (keys.length > 0) {
      result.set(kind as KindName, new Set(keys));
    }
  }
  return result;
}

/**
 * The index after the holders' changes. Copies only what the changes touch, so the index of the
 * WorldState before the step stays as it was.
 */
export function updateReverseIndex(
  index: ReverseIndex,
  changes: Iterable<HolderChange>,
): ReverseIndex {
  let next: Map<ItemKey, ReadonlyMap<KindName, ReadonlySet<ItemKey>>> | undefined;
  /** The entries that this call copied and may change. */
  const copied = new Map<ItemKey, Map<KindName, Set<ItemKey>>>();

  const entryFor = (otherEnd: ItemKey): Map<KindName, Set<ItemKey>> => {
    let entry = copied.get(otherEnd);
    if (entry === undefined) {
      next ??= new Map(index);
      entry = new Map();
      for (const [kind, holders] of next.get(otherEnd) ?? []) {
        entry.set(kind, new Set(holders));
      }
      copied.set(otherEnd, entry);
      next.set(otherEnd, entry);
    }
    return entry;
  };

  for (const { holder, before, after } of changes) {
    const was = keysByKind(before);
    const is = keysByKind(after);
    for (const [kind, keys] of was) {
      const kept = is.get(kind);
      for (const otherEnd of keys) {
        if (kept?.has(otherEnd) !== true) {
          entryFor(otherEnd).get(kind)?.delete(holder);
        }
      }
    }
    for (const [kind, keys] of is) {
      const had = was.get(kind);
      for (const otherEnd of keys) {
        if (had?.has(otherEnd) !== true) {
          const entry = entryFor(otherEnd);
          let holders = entry.get(kind);
          if (holders === undefined) {
            holders = new Set();
            entry.set(kind, holders);
          }
          holders.add(holder);
        }
      }
    }
  }

  if (next === undefined) {
    return index;
  }
  // Drop what no holder names any longer, so a removed key leaves no entry behind.
  for (const [otherEnd, entry] of copied) {
    for (const [kind, holders] of entry) {
      if (holders.size === 0) {
        entry.delete(kind);
      }
    }
    if (entry.size === 0) {
      next.delete(otherEnd);
    }
  }
  return next;
}

/** The reverse index of every entity and Component of the Inventory that holds relationships. */
export function buildReverseIndex(inventory: Inventory): ReverseIndex {
  const changes: HolderChange[] = [];
  for (const holder of [...inventory.entities, ...inventory.components]) {
    if (holder.pairAssociations !== undefined) {
      changes.push({ holder: holder.key, after: holder.pairAssociations });
    }
  }
  return updateReverseIndex(EMPTY_REVERSE_INDEX, changes);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The holders whose `pairAssociations` name the key, of the Association_Kind where one is given
 * and of every Association_Kind otherwise, each once, in code-unit order.
 */
export function holdersNaming(
  index: ReverseIndex,
  key: ItemKey,
  associationKind?: KindName,
): ItemKey[] {
  const entry = index.get(key);
  if (entry === undefined) {
    return [];
  }
  const holders = new Set<ItemKey>();
  for (const [kind, ofKind] of entry) {
    if (associationKind === undefined || kind === associationKind) {
      for (const holder of ofKind) {
        holders.add(holder);
      }
    }
  }
  return [...holders].sort(compareCodeUnits);
}

/**
 * Every relationship in which the key is the other end, as `AssociationRel`s with the holder
 * first (Req 8.21), ordered by Association_Kind and then by holder, in code-unit order. With the
 * relationships in the `pairAssociations` of the Data_Hall's own holders, these give every pair
 * relationship with an end in the Data_Hall, including those whose holder lies in another
 * Data_Hall of the same Cloud_Connection.
 */
export function relationshipsNaming(index: ReverseIndex, key: ItemKey): AssociationRel[] {
  const entry = index.get(key);
  if (entry === undefined) {
    return [];
  }
  const result: AssociationRel[] = [];
  for (const kind of [...entry.keys()].sort(compareCodeUnits)) {
    for (const holder of [...(entry.get(kind) ?? [])].sort(compareCodeUnits)) {
      result.push({ associationKind: kind, keys: [holder, key] });
    }
  }
  return result;
}

/**
 * The VMs whose Hosting_Association names the Host, in code-unit order (design choice 14). Empty
 * for a key that no VM names, and while the Compute_Extension is disabled.
 */
export function vmsOfHost(index: ReverseIndex, hostKey: EntityKey): EntityKey[] {
  return holdersNaming(index, hostKey, COMPUTE_KINDS.hostingAssociation) as EntityKey[];
}
