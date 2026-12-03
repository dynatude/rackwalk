// The State_Sync client reducer of one open Data_Hall (hall-view design.md, design choice 25;
// Requirement 6, criteria 1 to 3 and 13).
//
// `applyHallPart(state, part)` advances the `DisplayedState` it is given in place by one `hall`
// part and returns the `HallChangeSet` naming what the part touched. It is deterministic and does
// no I/O, but it mutates the state: no 130,000-entry map is copied per update, and each index is
// maintained incrementally, so the work is proportional to the part's changes. The Layout lookups
// use a Row and Rack index that the reducer builds once per part, at the first Layout change, from
// the at most some thousand Racks of the Data_Hall.
//
// Rules, from the contract (`HallChange` in `@rackwalk/contract` wire.ts):
// - The changes apply in the contract's fixed order: additions and replacements of Rows, Racks,
//   entities, placements, Components, and Links; the active Operations added, replaced, or ended
//   (vm-operations Req 5.17); removals of Links, Components, placements, entities, Racks, and
//   Rows; then Health_States, the Cloud_Connection_Status, and the Capability_Set. The reducer buckets the changes by that order, keeping the part's order
//   within each bucket, so a part listed in another order applies as if listed in it.
// - A change without `-removed` replaces the keyed record whole; a `-removed` change removes only
//   the named record and its Health_State. An `operation` change replaces the active Operation
//   whole and `operation-ended` removes it; the change set names the targets in
//   `operationTargets`. Nothing is removed implicitly. Removing an absent
//   record does nothing, and adding a present relationship again does nothing, so a part that the
//   state already holds applies again without effect (the ack-time replay).
// - A Rack carries no placements on the wire, so replacing a Rack keeps the placements it holds.
// - A membership change is a change of the member's record: its `groupEntities` replace the
//   member's group entities in both membership indices. No co-member pairs are computed.
// - The pair relationships of `associations.removed` are removed and those of
//   `associations.added` added after the changes. The two lists never name the same relationship.
// - A reference that does not resolve (a Rack whose Row is absent, a placement whose Rack is
//   absent, a Component whose entity is absent, a Link whose endpoint is absent, a relationship
//   with an absent end) is kept in the state and reported in `unresolved`; no step throws. When
//   the named record arrives, the waiting records resolve and the change set names them.
//
// A part for another Data_Hall changes nothing and returns an empty change set. `version` counts
// each part applied to the state.
import type {
  ActiveOperation,
  AssociationRel,
  CapabilitySet,
  CloudConnectionStatus,
  ComponentKey,
  EntityKey,
  EquipmentPlacement,
  HallChange,
  HallPart,
  HealthEntry,
  ItemKey,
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
  WireRack,
  WireRow,
} from "@rackwalk/contract";
import {
  addToListIndex,
  addToSetIndex,
  comparePlacements,
  compareRacks,
  compareRows,
  copyPlacement,
  type DisplayedState,
  emptyChangeSet,
  type HallChangeSet,
  isComponentResolved,
  isEquipmentResolved,
  isLinkResolved,
  isPairResolved,
  pairKey,
  removeFromListIndex,
  removeFromSetIndex,
} from "./displayed-state.js";

/**
 * Applies one `hall` part to the displayed state in place and returns what it touched (design
 * choice 25). See the file header for the rules.
 */
export function applyHallPart(state: DisplayedState, part: HallPart): HallChangeSet {
  const changes = emptyChangeSet();
  if (part.dataHall !== state.dataHallId) {
    return changes;
  }
  const ctx: Context = { state, changes, layout: undefined };

  for (const bucket of inFixedOrder(part.changes)) {
    for (const change of bucket) {
      applyChange(ctx, change);
    }
  }
  for (const rel of part.associations.removed) {
    removePair(ctx, rel);
  }
  for (const rel of part.associations.added) {
    addPair(ctx, rel);
  }

  reportUnresolved(state, changes, part.associations.added);
  state.version += 1;
  return changes;
}

// ---------------------------------------------------------------------------------------------
// The fixed order
// ---------------------------------------------------------------------------------------------

/** The rank of each change kind in the contract's fixed order; Health_States share one rank. */
const RANK: Record<HallChange["change"], number> = {
  row: 0,
  rack: 1,
  entity: 2,
  placement: 3,
  component: 4,
  link: 5,
  operation: 6,
  "operation-ended": 6,
  "link-removed": 7,
  "component-removed": 8,
  "placement-removed": 9,
  "entity-removed": 10,
  "rack-removed": 11,
  "row-removed": 12,
  "data-hall-health": 13,
  "row-health": 13,
  "rack-health": 13,
  "equipment-health": 13,
  "item-health": 13,
  "connection-status": 14,
  "capability-set": 15,
  "racks-per-row": 16,
};

const RANK_COUNT = 17;

/** The changes in buckets of the fixed order, each in the part's order. Unknown kinds are left out. */
function inFixedOrder(changes: readonly HallChange[]): HallChange[][] {
  const buckets: HallChange[][] = Array.from({ length: RANK_COUNT }, () => []);
  for (const change of changes) {
    const rank = RANK[change.change];
    if (rank !== undefined) {
      buckets[rank]?.push(change);
    }
  }
  return buckets;
}

// ---------------------------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------------------------

/** The Rows of the layout by identifier, and the Row of each Rack that the layout holds. */
interface LayoutIndex {
  rows: Map<RowId, Row>;
  rackRows: Map<RackId, RowId>;
}

interface Context {
  state: DisplayedState;
  changes: HallChangeSet;
  /** Built at the first Layout change of the part, then kept current while the part applies. */
  layout: LayoutIndex | undefined;
}

function layoutIndex(ctx: Context): LayoutIndex {
  if (ctx.layout === undefined) {
    const rows = new Map<RowId, Row>();
    const rackRows = new Map<RackId, RowId>();
    for (const row of ctx.state.layout.rows) {
      rows.set(row.id, row);
      for (const rack of row.racks) {
        rackRows.set(rack.id, row.id);
      }
    }
    ctx.layout = { rows, rackRows };
  }
  return ctx.layout;
}

function applyChange(ctx: Context, change: HallChange): void {
  switch (change.change) {
    case "row":
      upsertRow(ctx, change.row);
      return;
    case "row-removed":
      removeRow(ctx, change.id);
      return;
    case "rack":
      upsertRack(ctx, change.rack);
      return;
    case "rack-removed":
      removeRack(ctx, change.id);
      return;
    case "entity":
      upsertEntity(ctx, change.entity);
      return;
    case "entity-removed":
      removeEntity(ctx, change.key);
      return;
    case "placement":
      upsertPlacement(ctx, change.placement);
      return;
    case "placement-removed":
      removePlacement(ctx, change.entityKey);
      return;
    case "component":
      upsertComponent(ctx, change.component);
      return;
    case "component-removed":
      removeComponent(ctx, change.key);
      return;
    case "link":
      upsertLink(ctx, change.link);
      return;
    case "link-removed":
      removeLink(ctx, change.key);
      return;
    case "data-hall-health":
      ctx.state.health.dataHall = change.health;
      ctx.changes.hall = true;
      return;
    case "row-health":
      ctx.state.health.rows[change.id] = change.health;
      ctx.changes.rows.add(change.id);
      return;
    case "rack-health":
      ctx.state.health.racks[change.id] = change.health;
      ctx.changes.racks.add(change.id);
      return;
    case "equipment-health":
      ctx.state.health.equipment[change.entityKey] = change.health;
      ctx.changes.equipment.add(change.entityKey);
      return;
    case "item-health":
      setItemHealth(ctx, change.key, change.health);
      return;
    case "connection-status":
      ctx.state.connectionStatus = copyStatus(change.status);
      ctx.changes.hall = true;
      return;
    case "capability-set":
      ctx.state.capabilitySet = copyCapabilities(change.capabilitySet);
      ctx.changes.hall = true;
      return;
    case "racks-per-row":
      ctx.state.racksPerRow = change.racksPerRow;
      ctx.changes.hall = true;
      return;
    case "operation":
      upsertOperation(ctx, change.operation);
      return;
    case "operation-ended":
      endOperation(ctx, change.id);
      return;
  }
}

// ---------------------------------------------------------------------------------------------
// Active Operations (vm-operations Req 5.2, 5.17)
// ---------------------------------------------------------------------------------------------

/** Adds or replaces the active Operation whole and names its target, and the old one if it moved. */
function upsertOperation(ctx: Context, operation: ActiveOperation): void {
  const { state, changes } = ctx;
  const old = state.operations.get(operation.id);
  if (old !== undefined) {
    removeFromSetIndex(state.operationsByTarget, old.target, old.id);
    changes.operationTargets.add(old.target);
  }
  state.operations.set(operation.id, operation);
  addToSetIndex(state.operationsByTarget, operation.target, operation.id);
  changes.operationTargets.add(operation.target);
}

/** Removes the active Operation that reached a terminal status; an absent one is no change. */
function endOperation(ctx: Context, id: OperationId): void {
  const { state, changes } = ctx;
  const old = state.operations.get(id);
  if (old === undefined) {
    return;
  }
  state.operations.delete(id);
  removeFromSetIndex(state.operationsByTarget, old.target, id);
  changes.operationTargets.add(old.target);
}

// ---------------------------------------------------------------------------------------------
// Layout: Rows, Racks, and placements
// ---------------------------------------------------------------------------------------------

function insertSorted<T>(list: T[], item: T, compare: (a: T, b: T) => number): void {
  const at = list.findIndex((other) => compare(other, item) > 0);
  if (at < 0) {
    list.push(item);
  } else {
    list.splice(at, 0, item);
  }
}

function removeItem<T>(list: T[], item: T): void {
  const at = list.indexOf(item);
  if (at >= 0) {
    list.splice(at, 1);
  }
}

/** Names a Rack and the Equipment items in it, whose resolution changed with the Rack's. */
function nameRackContents(changes: HallChangeSet, rack: Rack): void {
  changes.racks.add(rack.id);
  for (const placement of rack.placements) {
    changes.equipment.add(placement.entityKey);
  }
}

function upsertRow(ctx: Context, wire: WireRow): void {
  const { state, changes } = ctx;
  const index = layoutIndex(ctx);
  const old = index.rows.get(wire.id);
  let racks: Rack[];
  if (old !== undefined) {
    removeItem(state.layout.rows, old);
    racks = old.racks;
    // The Row's position may have moved its Racks.
    for (const rack of racks) {
      changes.racks.add(rack.id);
    }
  } else {
    racks = adoptUnresolvedRacks(ctx, wire.id);
    for (const rack of racks) {
      index.rackRows.set(rack.id, wire.id);
      nameRackContents(changes, rack);
    }
  }
  const row: Row = {
    id: wire.id,
    position: wire.position,
    availabilityZone: wire.availabilityZone,
    racks,
  };
  insertSorted(state.layout.rows, row, compareRows);
  index.rows.set(row.id, row);
  changes.rows.add(row.id);
}

/** Takes the Racks that wait for the Row out of `unresolvedRacks`, in canonical order. */
function adoptUnresolvedRacks(ctx: Context, rowId: RowId): Rack[] {
  const racks: Rack[] = [];
  for (const [rackId, waiting] of ctx.state.unresolvedRacks) {
    if (waiting.row === rowId) {
      racks.push(waiting.rack);
      ctx.state.unresolvedRacks.delete(rackId);
    }
  }
  return racks.sort(compareRacks);
}

function removeRow(ctx: Context, id: RowId): void {
  const { state, changes } = ctx;
  const index = layoutIndex(ctx);
  const row = index.rows.get(id);
  if (row !== undefined) {
    removeItem(state.layout.rows, row);
    index.rows.delete(id);
    // Its Racks stay, waiting for a Row with this identifier.
    for (const rack of row.racks) {
      index.rackRows.delete(rack.id);
      state.unresolvedRacks.set(rack.id, { row: id, rack });
      nameRackContents(changes, rack);
    }
    changes.rows.add(id);
  }
  if (deleteKey(state.health.rows, id)) {
    changes.rows.add(id);
  }
}

/** Where a Rack is held: in a Row of the layout, or waiting for its Row. */
interface FoundRack {
  rack: Rack;
  row: RowId;
  resolved: boolean;
}

function findRack(ctx: Context, id: RackId): FoundRack | undefined {
  const index = layoutIndex(ctx);
  const rowId = index.rackRows.get(id);
  if (rowId !== undefined) {
    const rack = index.rows.get(rowId)?.racks.find((candidate) => candidate.id === id);
    if (rack !== undefined) {
      return { rack, row: rowId, resolved: true };
    }
  }
  const waiting = ctx.state.unresolvedRacks.get(id);
  return waiting === undefined ? undefined : { ...waiting, resolved: false };
}

function detachRack(ctx: Context, found: FoundRack): void {
  const index = layoutIndex(ctx);
  if (found.resolved) {
    const row = index.rows.get(found.row);
    if (row !== undefined) {
      removeItem(row.racks, found.rack);
    }
    index.rackRows.delete(found.rack.id);
  } else {
    ctx.state.unresolvedRacks.delete(found.rack.id);
  }
}

/** Puts the Rack into its Row, or into `unresolvedRacks` while the Row is absent; true if placed. */
function attachRack(ctx: Context, rack: Rack, rowId: RowId): boolean {
  const index = layoutIndex(ctx);
  const row = index.rows.get(rowId);
  if (row === undefined) {
    ctx.state.unresolvedRacks.set(rack.id, { row: rowId, rack });
    return false;
  }
  insertSorted(row.racks, rack, compareRacks);
  index.rackRows.set(rack.id, rowId);
  return true;
}

function upsertRack(ctx: Context, wire: WireRack): void {
  const { state, changes } = ctx;
  const found = findRack(ctx, wire.id);
  let placements: EquipmentPlacement[];
  if (found !== undefined) {
    detachRack(ctx, found);
    placements = found.rack.placements;
  } else {
    placements = adoptUnresolvedPlacements(state, wire.id);
  }
  const rack: Rack = {
    id: wire.id,
    position: wire.position,
    rackKind: wire.rackKind,
    slotCount: wire.slotCount,
    placements,
  };
  const resolved = attachRack(ctx, rack, wire.row);
  if (found === undefined || found.resolved !== resolved) {
    nameRackContents(changes, rack);
  } else {
    changes.racks.add(rack.id);
  }
}

/** Takes the placements that wait for the Rack out of `unresolvedPlacements`, in canonical order. */
function adoptUnresolvedPlacements(state: DisplayedState, rackId: RackId): EquipmentPlacement[] {
  const keys = state.unresolvedPlacements.get(rackId);
  if (keys === undefined) {
    return [];
  }
  state.unresolvedPlacements.delete(rackId);
  const placements: EquipmentPlacement[] = [];
  for (const key of keys) {
    const placement = state.placements.get(key);
    if (placement !== undefined) {
      placements.push(copyPlacement(placement));
    }
  }
  return placements.sort(comparePlacements);
}

function removeRack(ctx: Context, id: RackId): void {
  const { state, changes } = ctx;
  const found = findRack(ctx, id);
  if (found !== undefined) {
    detachRack(ctx, found);
    // Its placements stay, waiting for a Rack with this identifier.
    if (found.rack.placements.length > 0) {
      state.unresolvedPlacements.set(
        id,
        new Set(found.rack.placements.map((placement) => placement.entityKey)),
      );
    }
    nameRackContents(changes, found.rack);
  }
  if (deleteKey(state.health.racks, id)) {
    changes.racks.add(id);
  }
}

/** Takes the placement out of its Rack, or out of `unresolvedPlacements`. */
function detachPlacement(ctx: Context, placement: WirePlacement): void {
  const found = findRack(ctx, placement.rack);
  if (found === undefined) {
    removeFromSetIndex(ctx.state.unresolvedPlacements, placement.rack, placement.entityKey);
    return;
  }
  const list = found.rack.placements;
  const at = list.findIndex((candidate) => candidate.entityKey === placement.entityKey);
  if (at >= 0) {
    list.splice(at, 1);
  }
}

/** Puts the placement into its Rack, or into `unresolvedPlacements` while the Rack is absent. */
function attachPlacement(ctx: Context, placement: WirePlacement): void {
  const found = findRack(ctx, placement.rack);
  if (found === undefined) {
    addToSetIndex(ctx.state.unresolvedPlacements, placement.rack, placement.entityKey);
    return;
  }
  insertSorted(found.rack.placements, copyPlacement(placement), comparePlacements);
}

function upsertPlacement(ctx: Context, wire: WirePlacement): void {
  const { state, changes } = ctx;
  const old = state.placements.get(wire.entityKey);
  if (old !== undefined) {
    detachPlacement(ctx, old);
    changes.racks.add(old.rack);
  }
  const placement: WirePlacement = { ...copyPlacement(wire), rack: wire.rack };
  state.placements.set(placement.entityKey, placement);
  attachPlacement(ctx, placement);
  changes.racks.add(placement.rack);
  changes.equipment.add(placement.entityKey);
}

function removePlacement(ctx: Context, entityKey: EntityKey): void {
  const { state, changes } = ctx;
  const old = state.placements.get(entityKey);
  if (old !== undefined) {
    detachPlacement(ctx, old);
    state.placements.delete(entityKey);
    changes.racks.add(old.rack);
    changes.equipment.add(entityKey);
  }
  if (deleteKey(state.health.equipment, entityKey)) {
    changes.equipment.add(entityKey);
  }
}

// ---------------------------------------------------------------------------------------------
// Entities, Components, and Links
// ---------------------------------------------------------------------------------------------

/**
 * Replaces the member's group entities in both membership indices with `groups` (Req 6.13), and
 * names the member when they changed.
 */
function setMemberships(
  ctx: Context,
  member: ItemKey,
  groups: readonly EntityKey[] | undefined,
): void {
  const { state, changes } = ctx;
  const before = state.groupsByMember.get(member);
  const after = new Set(groups ?? []);
  let changed = false;
  if (before !== undefined) {
    for (const group of before) {
      if (!after.has(group)) {
        removeFromSetIndex(state.membersByGroup, group, member);
        changed = true;
      }
    }
  }
  for (const group of after) {
    if (before === undefined || !before.has(group)) {
      addToSetIndex(state.membersByGroup, group, member);
      changed = true;
    }
  }
  if (after.size === 0) {
    state.groupsByMember.delete(member);
  } else {
    state.groupsByMember.set(member, after);
  }
  if (changed) {
    changes.memberships.add(member);
  }
}

/** Names the Equipment item of the entity, where it has one. */
function nameEquipmentOf(ctx: Context, entityKey: EntityKey): void {
  if (ctx.state.placements.has(entityKey)) {
    ctx.changes.equipment.add(entityKey);
  }
}

/** Names the Links that end at the Component, whose resolution follows the Component's. */
function nameLinksOf(ctx: Context, key: ComponentKey): void {
  for (const link of ctx.state.linksByComponent.get(key) ?? []) {
    ctx.changes.links.add(link);
  }
}

/** Notes that an item arrived or left, which resolves or unresolves its pair relationships. */
function namePairsOf(ctx: Context, key: ItemKey): void {
  if (ctx.state.pairsByItem.has(key)) {
    ctx.changes.associations = true;
  }
}

/** Names the records whose resolution follows the entity's: its Components and their Links. */
function nameDependentsOfEntity(ctx: Context, key: EntityKey): void {
  for (const component of ctx.state.componentsByEntity.get(key) ?? []) {
    ctx.changes.components.add(component);
    nameLinksOf(ctx, component);
  }
  nameEquipmentOf(ctx, key);
  namePairsOf(ctx, key);
}

function upsertEntity(ctx: Context, entity: WireEntity): void {
  const { state, changes } = ctx;
  const old = state.entities.get(entity.key);
  state.entities.set(entity.key, entity);
  setMemberships(ctx, entity.key, entity.groupEntities);
  changes.entities.add(entity.key);
  nameEquipmentOf(ctx, entity.key);
  if (old === undefined) {
    nameDependentsOfEntity(ctx, entity.key);
  }
}

function removeEntity(ctx: Context, key: EntityKey): void {
  const { state, changes } = ctx;
  if (state.entities.delete(key)) {
    setMemberships(ctx, key, undefined);
    changes.entities.add(key);
    nameDependentsOfEntity(ctx, key);
  }
  if (deleteKey(state.health.items, key)) {
    changes.entities.add(key);
  }
}

function upsertComponent(ctx: Context, component: WireComponent): void {
  const { state, changes } = ctx;
  const old = state.components.get(component.key);
  state.components.set(component.key, component);
  if (old !== undefined && old.entityKey !== component.entityKey) {
    removeFromSetIndex(state.componentsByEntity, old.entityKey, component.key);
    nameEquipmentOf(ctx, old.entityKey);
  }
  addToSetIndex(state.componentsByEntity, component.entityKey, component.key);
  setMemberships(ctx, component.key, component.groupEntities);
  changes.components.add(component.key);
  if (old === undefined || old.entityKey !== component.entityKey) {
    // The Equipment item's Components changed, and the Links' resolution may have.
    nameEquipmentOf(ctx, component.entityKey);
    nameLinksOf(ctx, component.key);
  }
  if (old === undefined) {
    namePairsOf(ctx, component.key);
  }
}

function removeComponent(ctx: Context, key: ComponentKey): void {
  const { state, changes } = ctx;
  const old = state.components.get(key);
  if (old !== undefined) {
    state.components.delete(key);
    removeFromSetIndex(state.componentsByEntity, old.entityKey, key);
    setMemberships(ctx, key, undefined);
    changes.components.add(key);
    nameEquipmentOf(ctx, old.entityKey);
    nameLinksOf(ctx, key);
    namePairsOf(ctx, key);
  }
  if (deleteKey(state.health.items, key)) {
    changes.components.add(key);
  }
}

function indexLinkEndpoints(state: DisplayedState, link: Link): void {
  addToSetIndex(state.linksByComponent, link.endpoints[0], link.key);
  addToSetIndex(state.linksByComponent, link.endpoints[1], link.key);
}

function unindexLinkEndpoints(state: DisplayedState, link: Link): void {
  removeFromSetIndex(state.linksByComponent, link.endpoints[0], link.key);
  removeFromSetIndex(state.linksByComponent, link.endpoints[1], link.key);
}

function upsertLink(ctx: Context, link: Link): void {
  const { state, changes } = ctx;
  const old = state.links.get(link.key);
  state.links.set(link.key, link);
  if (old !== undefined) {
    unindexLinkEndpoints(state, old);
  }
  indexLinkEndpoints(state, link);
  setMemberships(ctx, link.key, link.groupEntities);
  changes.links.add(link.key);
  if (old === undefined) {
    namePairsOf(ctx, link.key);
  }
}

function removeLink(ctx: Context, key: LinkKey): void {
  const { state, changes } = ctx;
  const old = state.links.get(key);
  if (old !== undefined) {
    state.links.delete(key);
    unindexLinkEndpoints(state, old);
    setMemberships(ctx, key, undefined);
    changes.links.add(key);
    namePairsOf(ctx, key);
  }
  if (deleteKey(state.health.items, key)) {
    changes.links.add(key);
  }
}

// ---------------------------------------------------------------------------------------------
// Health_States, status, and capabilities
// ---------------------------------------------------------------------------------------------

/** Deletes the key from the record; true if it was there. */
function deleteKey<K extends string>(record: Partial<Record<K, HealthEntry>>, key: K): boolean {
  if (Object.hasOwn(record, key)) {
    delete record[key];
    return true;
  }
  return false;
}

/** Sets the Health_State of an entity, Component, or Link and names the record that has it. */
function setItemHealth(ctx: Context, key: ItemKey, health: HealthEntry): void {
  const { state, changes } = ctx;
  state.health.items[key] = health;
  if (state.entities.has(key as EntityKey)) {
    changes.entities.add(key as EntityKey);
  }
  if (state.components.has(key as ComponentKey)) {
    changes.components.add(key as ComponentKey);
  }
  if (state.links.has(key as LinkKey)) {
    changes.links.add(key as LinkKey);
  }
}

function copyStatus(status: CloudConnectionStatus): CloudConnectionStatus {
  return { ...status };
}

function copyCapabilities(capabilitySet: CapabilitySet): CapabilitySet {
  return [...capabilitySet];
}

// ---------------------------------------------------------------------------------------------
// Pair relationships
// ---------------------------------------------------------------------------------------------

function addPair(ctx: Context, rel: AssociationRel): void {
  const { state, changes } = ctx;
  const key = pairKey(rel);
  if (state.pairs.has(key)) {
    return;
  }
  const [holder, other] = rel.keys;
  state.pairs.set(key, { associationKind: rel.associationKind, keys: [holder, other] });
  addToListIndex(state.pairsByItem, holder, { kind: rel.associationKind, other });
  if (other !== holder) {
    addToListIndex(state.pairsByItem, other, { kind: rel.associationKind, other: holder });
  }
  changes.associations = true;
}

function removePair(ctx: Context, rel: AssociationRel): void {
  const { state, changes } = ctx;
  const key = pairKey(rel);
  if (!state.pairs.delete(key)) {
    return;
  }
  const [holder, other] = rel.keys;
  removeFromListIndex(state.pairsByItem, holder, { kind: rel.associationKind, other });
  if (other !== holder) {
    removeFromListIndex(state.pairsByItem, other, { kind: rel.associationKind, other: holder });
  }
  changes.associations = true;
}

// ---------------------------------------------------------------------------------------------
// The unresolved report
// ---------------------------------------------------------------------------------------------

/** Fills `changes.unresolved` with the touched records that are held but do not resolve. */
function reportUnresolved(
  state: DisplayedState,
  changes: HallChangeSet,
  added: readonly AssociationRel[],
): void {
  const { unresolved } = changes;
  for (const rack of changes.racks) {
    if (state.unresolvedRacks.has(rack)) {
      unresolved.racks.add(rack);
    }
  }
  for (const key of changes.equipment) {
    if (state.placements.has(key) && !isEquipmentResolved(state, key)) {
      unresolved.equipment.add(key);
    }
  }
  for (const key of changes.components) {
    if (state.components.has(key) && !isComponentResolved(state, key)) {
      unresolved.components.add(key);
    }
  }
  for (const key of changes.links) {
    if (state.links.has(key) && !isLinkResolved(state, key)) {
      unresolved.links.add(key);
    }
  }
  for (const rel of added) {
    const key = pairKey(rel);
    if (state.pairs.has(key) && !isPairResolved(state, rel)) {
      unresolved.pairs.add(key);
    }
  }
}
