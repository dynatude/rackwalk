// The State_Sync diff (design.md, "State_Sync" and Data Models, "Wire contract"; design choices 7
// and 14; Req 5.6, 5.7, 8.8, 8.9, 8.14, 8.21). Pure: no I/O, no clock reads.
//
// `diff(prev, next)` compares two WorldStates of one Cloud_Connection, the states before and after
// one full refresh or one grouping window of Change_Events, and returns one `StateSyncUpdate`
// (Req 8.10, 8.11) that holds, in this order:
// - at most one `data-hall-list` part: the added and removed Data_Halls, and each Data_Hall whose
//   Health_State or Cloud_Connection name changed, sent whole (Req 8.9);
// - one `hall` part for each Data_Hall whose Layout or state changed, in code-unit order of the
//   Data_Hall identifiers (Req 8.8). Its changes follow the order that the contract's `HallChange`
//   states, so applying them in order never leaves a reference unresolved, and its `associations`
//   hold the pair relationships with an end in the Data_Hall that were added or removed (Req 8.21);
// - one `critical-equipment` part for each Equipment item whose Health_State changed to Critical,
//   in the order of the Data_Halls and then of the entity keys (Req 8.14).
//
// A Data_Hall that only one of the two states holds is compared with an empty Data_Hall: an added
// Data_Hall's part adds everything in it with its Health_States, the Cloud_Connection_Status, and
// the Capability_Set, and a removed Data_Hall's part removes everything in it, so nothing is
// removed implicitly.
//
// Choices where the requirements are silent:
// - Records are compared without the receipt stamps (`reportedAt`) of their Health_Signals. The
//   Inventory_Service stamps every value it receives, so each full refresh would otherwise resend
//   every entity, Component, and Link of every Data_Hall. A record that changed in any other value
//   is sent whole, with its current stamps. The Health_States, which the stamps feed through the
//   Staleness_Threshold (Req 4.9), are compared in full.
// - An Equipment item that appears already Critical counts as a change to Critical, so that the
//   clients learn of it (Req 8.14); one that stays Critical does not.
//
// Active Operations (vm-operations design choice 4, Req 5.15, 5.17). Entities and Components are
// compared and sent with the pending overlay of the active Operations applied (`overlay.ts`), so a
// provider change of an overlaid state sends nothing and the end of an Operation sends the
// provider value. Each Data_Hall's part also carries the active Operations whose targets it holds
// that started or changed (`operation`) and those that ended or whose targets left it
// (`operation-ended`).
//
// A relationship goes out only while the state holds both of its ends (Req 8.21): one whose other
// end the state does not hold yet is added once the item arrives, and one whose end a removal
// removes is removed in the same update as the removal (Req 5.7).
import type {
  ActiveOperation,
  AssociationRel,
  Component,
  ComponentKey,
  CriticalEquipmentPart,
  DataHallId,
  DataHallListPart,
  DataHallSummary,
  Entity,
  EntityKey,
  HallChange,
  HallPart,
  HealthEntry,
  ItemKey,
  KindName,
  Link,
  LinkKey,
  OperationId,
  RackId,
  RowId,
  StateSyncPart,
  StateSyncUpdate,
  WireComponent,
  WireEntity,
  WirePlacement,
  WireRack,
  WireRow,
} from "@rackwalk/contract";
import { dataHallId } from "../core/keys.js";
import { racksPerRowOf } from "../layout/options.js";
import { overlayRecord, overlaysOf } from "./overlay.js";
import { relationshipsNaming, type WorldState } from "./world-state.js";

// ---------------------------------------------------------------------------------------------
// Wire records
// ---------------------------------------------------------------------------------------------

/** The entity as the wire carries it: without `pairAssociations`, which travel as pairs. */
export function toWireEntity({ pairAssociations: _pairs, ...entity }: Entity): WireEntity {
  return entity;
}

/** The Component as the wire carries it: without `pairAssociations`, which travel as pairs. */
export function toWireComponent({
  pairAssociations: _pairs,
  ...component
}: Component): WireComponent {
  return component;
}

// ---------------------------------------------------------------------------------------------
// The contents of each Data_Hall
// ---------------------------------------------------------------------------------------------

/**
 * What one Data_Hall of a WorldState holds, keyed for comparison. The HallDataService reads the
 * same contents (`hallContentsOf`), so the Layout and state that it serves holds exactly what the
 * `hall` parts of `diff` add and remove.
 */
export interface HallContents {
  readonly id: DataHallId;
  readonly regionName: string;
  /**
   * The Racks_Per_Row in effect for the Data_Hall (Req 8.2), from `racksPerRowOf`, so it agrees
   * with the limit that the Layout_Mapper applied to the Rows.
   */
  readonly racksPerRow: number;
  readonly rows: Map<RowId, WireRow>;
  readonly racks: Map<RackId, WireRack>;
  /** The placement of each Equipment item, by the key of the entity that it represents. */
  readonly placements: Map<EntityKey, WirePlacement>;
  readonly entities: Map<EntityKey, Entity>;
  readonly components: Map<ComponentKey, Component>;
  readonly links: Map<LinkKey, Link>;
  /**
   * The active Operations whose targets the Data_Hall holds (vm-operations Req 5.17). The entities
   * and Components above carry the pending overlay of these (vm-operations design choice 4).
   */
  readonly operations: Map<OperationId, ActiveOperation>;
}

/** The Data_Halls of one WorldState and the keys of every item that the state holds. */
interface HallIndex {
  readonly halls: ReadonlyMap<DataHallId, HallContents>;
  /** Every entity, Component, and Link key of the Inventory. */
  readonly held: ReadonlySet<ItemKey>;
  /** The pair relationships with an end in each Data_Hall, built on first use. */
  readonly relationships: Map<DataHallId, ReadonlyMap<string, AssociationRel>>;
}

function emptyHall(id: DataHallId, regionName: string, racksPerRow: number): HallContents {
  return {
    id,
    regionName,
    racksPerRow,
    rows: new Map(),
    racks: new Map(),
    placements: new Map(),
    entities: new Map(),
    components: new Map(),
    links: new Map(),
    operations: new Map(),
  };
}

/**
 * The index of each WorldState that `diff` has seen. A WorldState is never changed in place, so
 * the index of a state stays valid, and the state that one `diff` receives as `next` is indexed
 * once although the following `diff` receives it as `prev`.
 */
const INDEX_CACHE = new WeakMap<WorldState, HallIndex>();

function indexOf(state: WorldState): HallIndex {
  const cached = INDEX_CACHE.get(state);
  if (cached !== undefined) {
    return cached;
  }
  const halls = new Map<DataHallId, HallContents>();
  for (const hall of state.layout.dataHalls) {
    const contents = emptyHall(
      hall.id,
      hall.regionName,
      racksPerRowOf(state.settings, state.connectionId, hall.id),
    );
    for (const { racks, ...row } of hall.rows) {
      contents.rows.set(row.id, row);
      for (const { placements, ...rack } of racks) {
        contents.racks.set(rack.id, { ...rack, row: row.id });
        for (const placement of placements) {
          contents.placements.set(placement.entityKey, { ...placement, rack: rack.id });
        }
      }
    }
    halls.set(hall.id, contents);
  }

  const held = new Set<ItemKey>();
  // The records go to the wire with the pending overlay of the active Operations applied
  // (vm-operations design choice 4); the Inventory keeps provider values.
  const overlays = overlaysOf(state);
  // An entity lies in the Data_Hall of its Region, a Component in that of its entity, and a Link
  // in that of its Components, which share one Data_Hall (Req 9.14).
  const hallOfEntity = new Map<EntityKey, HallContents>();
  for (const entity of state.inventory.entities) {
    held.add(entity.key);
    const hall = halls.get(dataHallId(state.connectionId, entity.region));
    if (hall !== undefined) {
      hall.entities.set(entity.key, overlayRecord(entity, overlays));
      hallOfEntity.set(entity.key, hall);
    }
  }
  const hallOfComponent = new Map<ComponentKey, HallContents>();
  for (const component of state.inventory.components) {
    held.add(component.key);
    const hall = hallOfEntity.get(component.entityKey);
    if (hall !== undefined) {
      hall.components.set(component.key, overlayRecord(component, overlays));
      hallOfComponent.set(component.key, hall);
    }
  }
  for (const link of state.inventory.links) {
    held.add(link.key);
    hallOfComponent.get(link.endpoints[0])?.links.set(link.key, link);
  }
  // An active Operation lies in the Data_Hall of its target; one whose target the state does not
  // hold lies in none (vm-operations Req 5.17).
  for (const active of state.operations.values()) {
    const hall =
      hallOfEntity.get(active.target as EntityKey) ??
      hallOfComponent.get(active.target as ComponentKey);
    hall?.operations.set(active.id, active);
  }

  const index: HallIndex = { halls, held, relationships: new Map() };
  INDEX_CACHE.set(state, index);
  return index;
}

/**
 * The contents of one Data_Hall of the WorldState, or undefined where its Layout holds no Data_Hall
 * with the identifier. The contents are indexed once per WorldState and shared with `diff`.
 */
export function hallContentsOf(state: WorldState, id: DataHallId): HallContents | undefined {
  return indexOf(state).halls.get(id);
}

/** The identity of one relationship, for comparing the relationships of two states. */
function relationshipId(associationKind: KindName, holder: ItemKey, otherEnd: ItemKey): string {
  return JSON.stringify([associationKind, holder, otherEnd]);
}

/**
 * The pair relationships with an end in the Data_Hall whose two ends the state holds (Req 8.21):
 * those in the `pairAssociations` of the Data_Hall's holders, and those whose other end lies in the
 * Data_Hall, which the reverse index finds also where the holder lies in another Data_Hall.
 */
function relationshipsOf(
  state: WorldState,
  index: HallIndex,
  hall: HallContents,
): ReadonlyMap<string, AssociationRel> {
  const cached = index.relationships.get(hall.id);
  if (cached !== undefined) {
    return cached;
  }
  const result = new Map<string, AssociationRel>();
  const add = (associationKind: KindName, holder: ItemKey, otherEnd: ItemKey): void => {
    if (index.held.has(holder) && index.held.has(otherEnd)) {
      result.set(relationshipId(associationKind, holder, otherEnd), {
        associationKind,
        keys: [holder, otherEnd],
      });
    }
  };
  for (const holder of [...hall.entities.values(), ...hall.components.values()]) {
    for (const [kind, otherEnds] of Object.entries(holder.pairAssociations ?? {})) {
      for (const otherEnd of otherEnds) {
        add(kind as KindName, holder.key, otherEnd);
      }
    }
  }
  for (const key of [...hall.entities.keys(), ...hall.components.keys(), ...hall.links.keys()]) {
    for (const { associationKind, keys } of relationshipsNaming(state.reverseIndex, key)) {
      add(associationKind, keys[0], keys[1]);
    }
  }
  index.relationships.set(hall.id, result);
  return result;
}

/**
 * The pair relationships with an end in the Data_Hall whose two ends the state holds (Req 8.21),
 * in the order in which `diff` lists them: by the code units of their identities, which order
 * them by Association_Kind, then holder, then other end. The Layout and state of the Data_Hall
 * serves these, so it agrees with the `associations` of the `hall` parts.
 */
export function hallRelationshipsOf(state: WorldState, hall: HallContents): AssociationRel[] {
  const relationships = relationshipsOf(state, indexOf(state), hall);
  return [...relationships.keys()]
    .sort(compareCodeUnits)
    .map((id) => relationships.get(id) as AssociationRel);
}

// ---------------------------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------------------------

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether two JSON values are equal; a property whose value is undefined counts as absent. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => deepEqual(value, b[i]))
    );
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => deepEqual(left[key], right[key]))
  );
}

/** The record without the receipt stamps of its Health_Signals (see the file header). */
function withoutStamps(record: WireEntity | WireComponent | Link): unknown {
  const { healthSignals, ...rest } = record;
  return { ...rest, healthSignals: healthSignals.map(({ name, value }) => ({ name, value })) };
}

/** Whether two wire records are equal apart from the receipt stamps (see the file header). */
export function sameRecord(
  a: WireEntity | WireComponent | Link,
  b: WireEntity | WireComponent | Link,
): boolean {
  return deepEqual(withoutStamps(a), withoutStamps(b));
}

/** The records that `after` adds or replaces and the keys that it removes, in key order. */
function diffRecords<K extends string, V>(
  before: ReadonlyMap<K, V>,
  after: ReadonlyMap<K, V>,
  same: (a: V, b: V) => boolean,
): { readonly upserted: V[]; readonly removed: K[] } {
  const upserted: V[] = [];
  for (const key of [...after.keys()].sort(compareCodeUnits)) {
    const was = before.get(key);
    const is = after.get(key) as V;
    if (was === undefined || !same(was, is)) {
      upserted.push(is);
    }
  }
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort(compareCodeUnits);
  return { upserted, removed };
}

/** The entries of `after` whose Health_State or reason differs from that in `before`, in key order. */
function changedHealth<K extends string>(
  keys: Iterable<K>,
  before: (key: K) => HealthEntry | undefined,
  after: (key: K) => HealthEntry | undefined,
): { readonly key: K; readonly health: HealthEntry }[] {
  const result: { key: K; health: HealthEntry }[] = [];
  for (const key of [...keys].sort(compareCodeUnits)) {
    const health = after(key);
    if (health !== undefined && !deepEqual(before(key), health)) {
      result.push({ key, health });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// The parts
// ---------------------------------------------------------------------------------------------

/**
 * The Data_Hall list entry of one Data_Hall (Req 8.1), as the `data-hall-list` parts send it and
 * the Data_Hall list serves it.
 */
export function summaryOf(state: WorldState, hall: HallContents): DataHallSummary {
  return {
    id: hall.id,
    regionName: hall.regionName,
    connectionId: state.connectionId,
    connectionName: state.connectionName,
    // Every Data_Hall of the Layout has a Health_State once `recompute` ran (Req 4.16).
    health: state.health.dataHalls.get(hall.id)?.state ?? "Unknown",
  };
}

function dataHallListPart(
  prev: WorldState,
  next: WorldState,
  ids: readonly DataHallId[],
): DataHallListPart | undefined {
  const before = indexOf(prev).halls;
  const after = indexOf(next).halls;
  const part: DataHallListPart = { kind: "data-hall-list", added: [], removed: [], changed: [] };
  for (const id of ids) {
    const was = before.get(id);
    const is = after.get(id);
    if (is === undefined) {
      part.removed.push(id);
    } else if (was === undefined) {
      part.added.push(summaryOf(next, is));
    } else {
      const summary = summaryOf(next, is);
      if (!deepEqual(summaryOf(prev, was), summary)) {
        part.changed.push(summary);
      }
    }
  }
  return part.added.length + part.removed.length + part.changed.length > 0 ? part : undefined;
}

/**
 * The `hall` part of one Data_Hall, or undefined where nothing in it changed. A Data_Hall that one
 * state does not hold is compared as an empty Data_Hall.
 */
function hallPart(
  prev: WorldState,
  next: WorldState,
  id: DataHallId,
  was: HallContents | undefined,
  is: HallContents | undefined,
): HallPart | undefined {
  const regionName = is?.regionName ?? was?.regionName ?? "";
  const before =
    was ?? emptyHall(id, regionName, racksPerRowOf(prev.settings, prev.connectionId, id));
  const after =
    is ?? emptyHall(id, regionName, racksPerRowOf(next.settings, next.connectionId, id));

  const rows = diffRecords(before.rows, after.rows, deepEqual);
  const racks = diffRecords(before.racks, after.racks, deepEqual);
  const placements = diffRecords(before.placements, after.placements, deepEqual);
  const entities = diffRecords(before.entities, after.entities, (a, b) =>
    sameRecord(toWireEntity(a), toWireEntity(b)),
  );
  const components = diffRecords(before.components, after.components, (a, b) =>
    sameRecord(toWireComponent(a), toWireComponent(b)),
  );
  const links = diffRecords(before.links, after.links, sameRecord);
  const operations = diffRecords(before.operations, after.operations, deepEqual);

  const changes: HallChange[] = [
    ...rows.upserted.map((row): HallChange => ({ change: "row", row })),
    ...racks.upserted.map((rack): HallChange => ({ change: "rack", rack })),
    ...entities.upserted.map(
      (entity): HallChange => ({ change: "entity", entity: toWireEntity(entity) }),
    ),
    ...placements.upserted.map((placement): HallChange => ({ change: "placement", placement })),
    ...components.upserted.map(
      (component): HallChange => ({ change: "component", component: toWireComponent(component) }),
    ),
    ...links.upserted.map((link): HallChange => ({ change: "link", link })),
    ...operations.upserted.map((operation): HallChange => ({ change: "operation", operation })),
    ...operations.removed.map((opId): HallChange => ({ change: "operation-ended", id: opId })),
    ...links.removed.map((key): HallChange => ({ change: "link-removed", key })),
    ...components.removed.map((key): HallChange => ({ change: "component-removed", key })),
    ...placements.removed.map(
      (entityKey): HallChange => ({ change: "placement-removed", entityKey }),
    ),
    ...entities.removed.map((key): HallChange => ({ change: "entity-removed", key })),
    ...racks.removed.map((rackId): HallChange => ({ change: "rack-removed", id: rackId })),
    ...rows.removed.map((rowId): HallChange => ({ change: "row-removed", id: rowId })),
  ];

  if (is !== undefined) {
    // A Health_State is compared with the one of the same item in the same Data_Hall only, so an
    // item that the part adds always comes with its Health_State.
    const dataHallHealth = next.health.dataHalls.get(id);
    if (
      dataHallHealth !== undefined &&
      (was === undefined || !deepEqual(prev.health.dataHalls.get(id), dataHallHealth))
    ) {
      changes.push({ change: "data-hall-health", health: dataHallHealth });
    }
    for (const { key, health } of changedHealth(
      after.rows.keys(),
      (rowId) => (before.rows.has(rowId) ? prev.health.rows.get(rowId) : undefined),
      (rowId) => next.health.rows.get(rowId),
    )) {
      changes.push({ change: "row-health", id: key, health });
    }
    for (const { key, health } of changedHealth(
      after.racks.keys(),
      (rackId) => (before.racks.has(rackId) ? prev.health.racks.get(rackId) : undefined),
      (rackId) => next.health.racks.get(rackId),
    )) {
      changes.push({ change: "rack-health", id: key, health });
    }
    for (const { key, health } of changedHealth(
      after.placements.keys(),
      (entityKey) =>
        before.placements.has(entityKey) ? prev.health.equipment.get(entityKey) : undefined,
      (entityKey) => next.health.equipment.get(entityKey),
    )) {
      changes.push({ change: "equipment-health", entityKey: key, health });
    }
    const itemKeys: ItemKey[] = [
      ...after.entities.keys(),
      ...after.components.keys(),
      ...after.links.keys(),
    ];
    const heldBefore = (key: ItemKey): boolean =>
      before.entities.has(key as EntityKey) ||
      before.components.has(key as ComponentKey) ||
      before.links.has(key as LinkKey);
    for (const { key, health } of changedHealth(
      itemKeys,
      (itemKey) => (heldBefore(itemKey) ? prev.health.items.get(itemKey) : undefined),
      (itemKey) => next.health.items.get(itemKey),
    )) {
      changes.push({ change: "item-health", key, health });
    }

    if (was === undefined || !deepEqual(prev.connectionStatus, next.connectionStatus)) {
      changes.push({ change: "connection-status", status: next.connectionStatus });
    }
    if (was === undefined || !deepEqual(prev.capabilitySet, next.capabilitySet)) {
      changes.push({ change: "capability-set", capabilitySet: next.capabilitySet });
    }
    // The Racks_Per_Row in effect (Req 8.8), after the Capability_Set in the fixed order.
    if (was === undefined || was.racksPerRow !== is.racksPerRow) {
      changes.push({ change: "racks-per-row", racksPerRow: is.racksPerRow });
    }
  }

  const none: ReadonlyMap<string, AssociationRel> = new Map();
  const relsBefore = was === undefined ? none : relationshipsOf(prev, indexOf(prev), was);
  const relsAfter = is === undefined ? none : relationshipsOf(next, indexOf(next), is);
  const added = [...relsAfter.keys()]
    .filter((rel) => !relsBefore.has(rel))
    .sort(compareCodeUnits)
    .map((rel) => relsAfter.get(rel) as AssociationRel);
  const removed = [...relsBefore.keys()]
    .filter((rel) => !relsAfter.has(rel))
    .sort(compareCodeUnits)
    .map((rel) => relsBefore.get(rel) as AssociationRel);

  if (changes.length === 0 && added.length === 0 && removed.length === 0) {
    return undefined;
  }
  return { kind: "hall", dataHall: id, changes, associations: { added, removed } };
}

/**
 * One `critical-equipment` part for each Equipment item of the Data_Hall whose Health_State is
 * Critical in `next` and was not in `prev`, in the order of the entity keys (Req 8.14).
 */
function criticalParts(
  prev: WorldState,
  next: WorldState,
  hall: HallContents,
): CriticalEquipmentPart[] {
  const parts: CriticalEquipmentPart[] = [];
  for (const entityKey of [...hall.placements.keys()].sort(compareCodeUnits)) {
    const health = next.health.equipment.get(entityKey);
    const placement = hall.placements.get(entityKey);
    const entity = hall.entities.get(entityKey);
    if (
      health?.state !== "Critical" ||
      prev.health.equipment.get(entityKey)?.state === "Critical" ||
      placement === undefined ||
      entity === undefined
    ) {
      continue;
    }
    parts.push({
      kind: "critical-equipment",
      dataHall: hall.id,
      equipmentKind: placement.equipmentKind,
      entityName: entity.name,
      rack: placement.rack,
      reason: health.reason,
    });
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------------------------

/**
 * The State_Sync update that takes a Rackwalk_Client from the displayed state `prev` to `next`, two
 * WorldStates of one Cloud_Connection (Req 8.8, 8.9, 8.14, 8.21). Its parts are empty where nothing
 * that the clients receive changed. Each client receives its projection (`projectUpdate`).
 */
export function diff(prev: WorldState, next: WorldState): StateSyncUpdate {
  if (prev.connectionId !== next.connectionId) {
    throw new RangeError(
      `diff compares two states of one Cloud_Connection, got ${prev.connectionId} and ${next.connectionId}`,
    );
  }
  const before = indexOf(prev).halls;
  const after = indexOf(next).halls;
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort(compareCodeUnits);

  const parts: StateSyncPart[] = [];
  const list = dataHallListPart(prev, next, ids);
  if (list !== undefined) {
    parts.push(list);
  }
  for (const id of ids) {
    const part = hallPart(prev, next, id, before.get(id), after.get(id));
    if (part !== undefined) {
      parts.push(part);
    }
  }
  for (const id of ids) {
    const hall = after.get(id);
    if (hall !== undefined) {
      parts.push(...criticalParts(prev, next, hall));
    }
  }
  return { connectionId: next.connectionId, parts };
}
