// The displayed state of one open Data_Hall (hall-view design.md, Data Models, "DisplayedState";
// Requirement 6: "the displayed state means the state that the Rackwalk_Client shows"), and the
// change set through which the State_Sync client reducer names what an update touched (design
// choice 25).
//
// The state holds the hall data of a `LayoutAndState` in keyed maps, plus indices for the
// relationships and memberships, so that selection resolves without scanning and an update costs
// work proportional to its changes. `fromLayoutAndState` builds a new state and is pure. The
// reducer `applyHallPart` (apply-hall-part.ts) then advances the state in place and maintains
// every index incrementally (design choice 25).
//
// The module imports neither `three` nor the DOM (design choice 3).
//
// Invariants that `fromLayoutAndState` establishes and the reducer keeps:
// - The state shares no mutable structure with the response it was built from: the Layout is
//   copied down to its placements and the Health_State records are copied, so mutating the state
//   never changes the response. Entity, Component, and Link records and Health_State entries are
//   shared, because the reducer replaces each of them whole and never mutates one.
// - `layout` is in a canonical order: Rows by position, Racks by position within their Row, and
//   placements by first Rack_Slot, each with ties broken by identifier in code-unit order. Two
//   states of the same Layout therefore compare equal whatever order the wire listed it in.
// - No index holds an empty set or an empty list: an index entry exists only while it has members.
// - Each index reflects the records in the keyed maps. A record listed twice in the response
//   counts once, as its last listing gives it.
// - `layout` holds only resolved Racks and placements. A Rack whose Row is absent waits in
//   `unresolvedRacks`, and a placement whose Rack is absent waits in `unresolvedPlacements` (it is
//   in `placements` all the same), until the record that it names arrives. A Layout and state
//   never holds such a reference, so both maps are empty in a new state.
//
// A reference that does not resolve is kept, never thrown on: the `is...Resolved` predicates below
// tell the draw set and the panels which records to leave out until the record they name arrives.
//
// The active Operations of the Data_Hall (`LayoutAndState.operations`, vm-operations Req 5.17) are
// held by identifier in `operations` and indexed by target in `operationsByTarget`, from which the
// panels show the name and elapsed time of each active Operation on a target (Req 5.2). An active
// Operation whose target the state does not hold is kept all the same; it is shown once the target
// arrives.
import type {
  ActiveOperation,
  AssociationRel,
  Brand,
  CapabilitySet,
  CloudConnectionStatus,
  ComponentKey,
  DataHall,
  DataHallId,
  EntityKey,
  EquipmentPlacement,
  HallHealth,
  ItemKey,
  KindName,
  LayoutAndState,
  Link,
  LinkKey,
  OperationId,
  Rack,
  RackId,
  Row,
  RowId,
  WireComponent,
  WireEntity,
  WirePlacement,
} from "@rackwalk/contract";

/** The target of an Operation: an entity or a Component. */
export type OperationTargetKey = ActiveOperation["target"];

/**
 * The key of one pair relationship in `DisplayedState.pairs`: its Association_Kind and both item
 * keys, holder first. Applying the same relationship twice therefore stores it once.
 */
export type PairKey = Brand<string, "PairKey">;

/** One entry of `pairsByItem`: the Association_Kind and the item at the other end. */
export interface PairIndexEntry {
  kind: KindName;
  other: ItemKey;
}

/** The displayed state of one open Data_Hall. */
export interface DisplayedState {
  dataHallId: DataHallId;
  /** The Racks_Per_Row in effect for the Data_Hall, 1 to 50 (hall-model Req 8.2). */
  racksPerRow: number;
  /** The Rows, Racks, and placements of the Data_Hall, in the canonical order described above. */
  layout: DataHall;
  /** The placement of each Equipment item, by the key of the entity that it represents. */
  placements: Map<EntityKey, WirePlacement>;
  entities: Map<EntityKey, WireEntity>;
  components: Map<ComponentKey, WireComponent>;
  links: Map<LinkKey, Link>;
  /** The pair Association_Kind relationships, keyed by `pairKey` (idempotent). */
  pairs: Map<PairKey, AssociationRel>;
  health: HallHealth;
  capabilitySet: CapabilitySet;
  connectionStatus: CloudConnectionStatus;
  /** The Submitted and In_Progress Operations on targets in the Data_Hall (vm-operations Req 5.17). */
  operations: Map<OperationId, ActiveOperation>;
  // Incrementally maintained indices:
  /** The active Operations of each target (vm-operations Req 5.2). */
  operationsByTarget: Map<OperationTargetKey, Set<OperationId>>;
  /** The Components of each entity, by the Component's `entityKey`. */
  componentsByEntity: Map<EntityKey, Set<ComponentKey>>;
  /** The Links that end at each Component. */
  linksByComponent: Map<ComponentKey, Set<LinkKey>>;
  /** The pair relationships of each item, in both directions (symmetry). */
  pairsByItem: Map<ItemKey, PairIndexEntry[]>;
  /** The members of each group entity (Req 5.27, 5.34). */
  membersByGroup: Map<EntityKey, Set<ItemKey>>;
  /** The group entities of each member (Req 5.20). */
  groupsByMember: Map<ItemKey, Set<EntityKey>>;
  /** Racks whose Row the layout does not hold yet, by Rack identifier (see the header). */
  unresolvedRacks: Map<RackId, UnresolvedRack>;
  /** The placements whose Rack the state does not hold yet, by the Rack that they name. */
  unresolvedPlacements: Map<RackId, Set<EntityKey>>;
  /** Counts the updates applied since the state was built; 0 for a new state. */
  version: number;
}

/** A Rack that waits for its Row, with the placements that it holds. */
export interface UnresolvedRack {
  row: RowId;
  rack: Rack;
}

/**
 * What one `hall` part touched (design choice 25): the renderer marks the named instance buffers
 * dirty and the overlays update the named signals. A key names a record that was added, replaced,
 * or removed, whose Health_State changed, or whose references resolved or stopped resolving.
 */
export interface HallChangeSet {
  /** Rows added, replaced, or removed, or whose Health_State changed. */
  rows: Set<RowId>;
  /** Racks added, replaced, removed, re-placed by their Row, or whose contents changed. */
  racks: Set<RackId>;
  /**
   * Equipment items, by entity key: placed, moved, or removed, whose entity record or Health_State
   * changed, or whose Components were added or removed.
   */
  equipment: Set<EntityKey>;
  /** Entity records added, replaced, or removed, or whose Health_State changed, placed or not. */
  entities: Set<EntityKey>;
  components: Set<ComponentKey>;
  links: Set<LinkKey>;
  /** Whether a pair Association_Kind relationship was added or removed, or an end of one arrived or left. */
  associations: boolean;
  /** The members whose group entities changed. */
  memberships: Set<ItemKey>;
  /** Whether the Data_Hall's Health_State, Cloud_Connection_Status, or Capability_Set changed. */
  hall: boolean;
  /**
   * The targets whose active Operations changed: an Operation added, replaced, or ended
   * (vm-operations Req 5.2, 5.17). A replacement that moves an Operation names both targets.
   */
  operationTargets: Set<OperationTargetKey>;
  /** The touched records that the state holds but whose references do not resolve yet. */
  unresolved: UnresolvedReport;
}

/** The records of a change set that are held but not resolved, so not drawn or listed yet. */
export interface UnresolvedReport {
  /** Racks whose Row is absent. */
  racks: Set<RackId>;
  /** Placed Equipment items whose entity or Rack is absent, or whose Rack is unresolved. */
  equipment: Set<EntityKey>;
  /** Components whose entity is absent. */
  components: Set<ComponentKey>;
  /** Links with an endpoint that is absent or unresolved. */
  links: Set<LinkKey>;
  /** Pair relationships added by the part with an end that the state does not hold. */
  pairs: Set<PairKey>;
}

/** A change set that names nothing. */
export function emptyChangeSet(): HallChangeSet {
  return {
    rows: new Set(),
    racks: new Set(),
    equipment: new Set(),
    entities: new Set(),
    components: new Set(),
    links: new Set(),
    associations: false,
    memberships: new Set(),
    hall: false,
    operationTargets: new Set(),
    unresolved: {
      racks: new Set(),
      equipment: new Set(),
      components: new Set(),
      links: new Set(),
      pairs: new Set(),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

/**
 * Whether the Equipment item of the entity is drawable: its placement, its entity, and its Rack
 * are held, and the Rack's Row is held.
 */
export function isEquipmentResolved(state: DisplayedState, entityKey: EntityKey): boolean {
  const placement = state.placements.get(entityKey);
  return (
    placement !== undefined &&
    state.entities.has(entityKey) &&
    !state.unresolvedPlacements.has(placement.rack) &&
    !state.unresolvedRacks.has(placement.rack)
  );
}

/** Whether the Component is held and its entity is held. */
export function isComponentResolved(state: DisplayedState, key: ComponentKey): boolean {
  const component = state.components.get(key);
  return component !== undefined && state.entities.has(component.entityKey);
}

/** Whether the Link is held and both of its endpoint Components are resolved. */
export function isLinkResolved(state: DisplayedState, key: LinkKey): boolean {
  const link = state.links.get(key);
  return (
    link !== undefined &&
    isComponentResolved(state, link.endpoints[0]) &&
    isComponentResolved(state, link.endpoints[1])
  );
}

/** Whether the state holds the entity, Component, or Link with the key. */
export function holdsItem(state: DisplayedState, key: ItemKey): boolean {
  return (
    state.entities.has(key as EntityKey) ||
    state.components.has(key as ComponentKey) ||
    state.links.has(key as LinkKey)
  );
}

/** Whether the state holds both ends of the pair relationship. */
export function isPairResolved(state: DisplayedState, rel: AssociationRel): boolean {
  return holdsItem(state, rel.keys[0]) && holdsItem(state, rel.keys[1]);
}

/**
 * The active Operations on the target, oldest first by `startedAt`, ties by identifier
 * (vm-operations Req 5.2). Empty where the target has none.
 */
export function activeOperationsOn(
  state: DisplayedState,
  target: OperationTargetKey,
): ActiveOperation[] {
  const result: ActiveOperation[] = [];
  for (const id of state.operationsByTarget.get(target) ?? []) {
    const operation = state.operations.get(id);
    if (operation !== undefined) {
      result.push(operation);
    }
  }
  return result.sort((a, b) => a.startedAt - b.startedAt || compareText(a.id, b.id));
}

/** The key of a pair relationship in `DisplayedState.pairs`. */
export function pairKey(rel: AssociationRel): PairKey {
  return JSON.stringify([rel.associationKind, rel.keys[0], rel.keys[1]]) as PairKey;
}

/**
 * Builds a new displayed state from the Layout and state of one Data_Hall. Pure: it reads the
 * response and never changes it, and the state it returns shares no mutable structure with it.
 */
export function fromLayoutAndState(response: LayoutAndState): DisplayedState {
  const layout = copyLayout(response.dataHall);

  const placements = new Map<EntityKey, WirePlacement>();
  for (const row of layout.rows) {
    for (const rack of row.racks) {
      for (const placement of rack.placements) {
        placements.set(placement.entityKey, { ...copyPlacement(placement), rack: rack.id });
      }
    }
  }

  const entities = new Map<EntityKey, WireEntity>();
  for (const entity of response.entities) {
    entities.set(entity.key, entity);
  }
  const components = new Map<ComponentKey, WireComponent>();
  for (const component of response.components) {
    components.set(component.key, component);
  }
  const links = new Map<LinkKey, Link>();
  for (const link of response.links) {
    links.set(link.key, link);
  }
  const pairs = new Map<PairKey, AssociationRel>();
  for (const rel of response.associations) {
    pairs.set(pairKey(rel), {
      associationKind: rel.associationKind,
      keys: [rel.keys[0], rel.keys[1]],
    });
  }

  const state: DisplayedState = {
    dataHallId: layout.id,
    racksPerRow: response.racksPerRow,
    layout,
    placements,
    entities,
    components,
    links,
    pairs,
    health: copyHealth(response.health),
    capabilitySet: [...response.capabilitySet],
    connectionStatus: { ...response.connectionStatus },
    operations: new Map(),
    operationsByTarget: new Map(),
    componentsByEntity: new Map(),
    linksByComponent: new Map(),
    pairsByItem: new Map(),
    membersByGroup: new Map(),
    groupsByMember: new Map(),
    unresolvedRacks: new Map(),
    unresolvedPlacements: new Map(),
    version: 0,
  };

  for (const component of components.values()) {
    addToSetIndex(state.componentsByEntity, component.entityKey, component.key);
    addMemberships(state, component.key, component.groupEntities);
  }
  for (const link of links.values()) {
    addToSetIndex(state.linksByComponent, link.endpoints[0], link.key);
    addToSetIndex(state.linksByComponent, link.endpoints[1], link.key);
    addMemberships(state, link.key, link.groupEntities);
  }
  for (const entity of entities.values()) {
    addMemberships(state, entity.key, entity.groupEntities);
  }
  for (const operation of response.operations) {
    const previous = state.operations.get(operation.id);
    if (previous !== undefined) {
      removeFromSetIndex(state.operationsByTarget, previous.target, previous.id);
    }
    state.operations.set(operation.id, operation);
    addToSetIndex(state.operationsByTarget, operation.target, operation.id);
  }
  for (const rel of pairs.values()) {
    const [holder, other] = rel.keys;
    addToListIndex(state.pairsByItem, holder, { kind: rel.associationKind, other });
    if (other !== holder) {
      addToListIndex(state.pairsByItem, other, { kind: rel.associationKind, other: holder });
    }
  }
  return state;
}

// ---------------------------------------------------------------------------------------------
// Copies in canonical order
// ---------------------------------------------------------------------------------------------

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The canonical order of Rows in `layout`: by position, then by identifier. */
export function compareRows(a: Row, b: Row): number {
  return a.position - b.position || compareText(a.id, b.id);
}

/** The canonical order of Racks within a Row: by position, then by identifier. */
export function compareRacks(a: Rack, b: Rack): number {
  return a.position - b.position || compareText(a.id, b.id);
}

/** The canonical order of placements within a Rack: by first Rack_Slot, then by entity key. */
export function comparePlacements(a: EquipmentPlacement, b: EquipmentPlacement): number {
  return a.firstSlot - b.firstSlot || compareText(a.entityKey, b.entityKey);
}

/** A placement as the layout holds it: the fields of `EquipmentPlacement` only. */
export function copyPlacement(placement: EquipmentPlacement): EquipmentPlacement {
  return {
    entityKey: placement.entityKey,
    equipmentKind: placement.equipmentKind,
    firstSlot: placement.firstSlot,
    slotSpan: placement.slotSpan,
  };
}

function copyLayout(dataHall: DataHall): DataHall {
  const rows: Row[] = dataHall.rows.map((row) => ({
    id: row.id,
    position: row.position,
    availabilityZone: row.availabilityZone,
    racks: row.racks.map(copyRack).sort(compareRacks),
  }));
  rows.sort(compareRows);
  return {
    id: dataHall.id,
    connectionId: dataHall.connectionId,
    regionName: dataHall.regionName,
    rows,
  };
}

function copyRack(rack: Rack): Rack {
  const placements: EquipmentPlacement[] = rack.placements.map(copyPlacement);
  placements.sort(comparePlacements);
  return {
    id: rack.id,
    position: rack.position,
    rackKind: rack.rackKind,
    slotCount: rack.slotCount,
    placements,
  };
}

function copyHealth(health: HallHealth): HallHealth {
  return {
    dataHall: health.dataHall,
    rows: { ...health.rows },
    racks: { ...health.racks },
    equipment: { ...health.equipment },
    items: { ...health.items },
  };
}

// ---------------------------------------------------------------------------------------------
// Index helpers
// ---------------------------------------------------------------------------------------------

/** Adds the value to the set of the key, creating the set when the key has none. */
export function addToSetIndex<K, V>(index: Map<K, Set<V>>, key: K, value: V): void {
  const set = index.get(key);
  if (set === undefined) {
    index.set(key, new Set([value]));
  } else {
    set.add(value);
  }
}

/** Removes the value from the set of the key, and the key once its set is empty. */
export function removeFromSetIndex<K, V>(index: Map<K, Set<V>>, key: K, value: V): void {
  const set = index.get(key);
  if (set?.delete(value) && set.size === 0) {
    index.delete(key);
  }
}

/** Appends the entry to the list of the key, creating the list when the key has none. */
export function addToListIndex<K>(
  index: Map<K, PairIndexEntry[]>,
  key: K,
  entry: PairIndexEntry,
): void {
  const list = index.get(key);
  if (list === undefined) {
    index.set(key, [entry]);
  } else {
    list.push(entry);
  }
}

/** Removes one entry equal to the given one from the list of the key, and the key once it is empty. */
export function removeFromListIndex<K>(
  index: Map<K, PairIndexEntry[]>,
  key: K,
  entry: PairIndexEntry,
): void {
  const list = index.get(key);
  if (list === undefined) {
    return;
  }
  const at = list.findIndex((item) => item.kind === entry.kind && item.other === entry.other);
  if (at >= 0) {
    list.splice(at, 1);
    if (list.length === 0) {
      index.delete(key);
    }
  }
}

function addMemberships(
  state: DisplayedState,
  member: ItemKey,
  groups: readonly EntityKey[] | undefined,
): void {
  for (const group of groups ?? []) {
    addToSetIndex(state.membersByGroup, group, member);
    addToSetIndex(state.groupsByMember, member, group);
  }
}
