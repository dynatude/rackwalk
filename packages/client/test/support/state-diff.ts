// A test-only diff from one Layout and state of a Data_Hall to another, as one `hall` part
// (hall-view tasks.md, task 3.3). The client cannot import the backend's State_Sync diff
// (`packages/backend/src/sync/diff.ts`), so this restates what the contract fixes for a part
// (`HallChange` in `wire.ts`):
//
// - Each change adds a record or replaces the one with the same identifier whole, or removes it.
//   A record counts as changed when any part of it differs, the receipt times of its
//   Health_Signals included, so applying the part to the first state gives exactly the second.
// - The changes come in the contract's fixed order (`HALL_CHANGE_ORDER`): additions and
//   replacements of Rows, Racks, entities, placements, Components, and Links; then removals of
//   Links, Components, placements, entities, Racks, and Rows; then Health_States, the
//   Cloud_Connection_Status, and the Capability_Set. Within one change kind, records come in key
//   order (code-unit order).
// - A removal also removes the Health_State of what it removes, so no Health_State change is sent
//   for a removed record. An added record always comes with its Health_State.
// - The pair relationships that were added or removed travel in `associations`.
import type {
  AssociationRel,
  CapabilitySet,
  CloudConnectionStatus,
  ComponentKey,
  EntityKey,
  HallChange,
  HallChangeKind,
  HallPart,
  HealthEntry,
  ItemKey,
  LayoutAndState,
  Link,
  LinkKey,
  RackId,
  RowId,
  WireComponent,
  WireEntity,
  WirePlacement,
  WireRack,
  WireRow,
} from "@rackwalk/contract";

/** The change kinds in the order in which a `hall` part lists them. */
export const HALL_CHANGE_ORDER: readonly HallChangeKind[] = [
  "row",
  "rack",
  "entity",
  "placement",
  "component",
  "link",
  "link-removed",
  "component-removed",
  "placement-removed",
  "entity-removed",
  "rack-removed",
  "row-removed",
  "data-hall-health",
  "row-health",
  "rack-health",
  "equipment-health",
  "item-health",
  "connection-status",
  "capability-set",
  "racks-per-row",
];

/** The rank of a change kind in `HALL_CHANGE_ORDER`. */
export function changeRank(kind: HallChangeKind): number {
  return HALL_CHANGE_ORDER.indexOf(kind);
}

/** The records of one Layout and state, keyed as the changes of a `hall` part name them. */
export interface HallTables {
  rows: Map<RowId, WireRow>;
  racks: Map<RackId, WireRack>;
  placements: Map<EntityKey, WirePlacement>;
  entities: Map<EntityKey, WireEntity>;
  components: Map<ComponentKey, WireComponent>;
  links: Map<LinkKey, Link>;
  /** The pair relationships, keyed by `relationKey`. */
  associations: Map<string, AssociationRel>;
  dataHallHealth: HealthEntry;
  rowHealth: Map<RowId, HealthEntry>;
  rackHealth: Map<RackId, HealthEntry>;
  equipmentHealth: Map<EntityKey, HealthEntry>;
  itemHealth: Map<ItemKey, HealthEntry>;
  connectionStatus: CloudConnectionStatus;
  capabilitySet: CapabilitySet;
  racksPerRow: number;
}

/** The key of a pair relationship: its Association_Kind and both ends, holder first. */
export function relationKey(rel: AssociationRel): string {
  return JSON.stringify([rel.associationKind, rel.keys[0], rel.keys[1]]);
}

function entriesOf<K extends string>(record: Record<K, HealthEntry>): Map<K, HealthEntry> {
  return new Map(Object.entries(record) as [K, HealthEntry][]);
}

/** The tables of a Layout and state. A record listed twice counts as its last listing gives it. */
export function tablesOf(state: LayoutAndState): HallTables {
  const tables: HallTables = {
    rows: new Map(),
    racks: new Map(),
    placements: new Map(),
    entities: new Map(state.entities.map((e) => [e.key, e])),
    components: new Map(state.components.map((c) => [c.key, c])),
    links: new Map(state.links.map((l) => [l.key, l])),
    associations: new Map(state.associations.map((rel) => [relationKey(rel), rel])),
    dataHallHealth: state.health.dataHall,
    rowHealth: entriesOf(state.health.rows),
    rackHealth: entriesOf(state.health.racks),
    equipmentHealth: entriesOf(state.health.equipment),
    itemHealth: entriesOf(state.health.items),
    connectionStatus: state.connectionStatus,
    capabilitySet: state.capabilitySet,
    racksPerRow: state.racksPerRow,
  };
  for (const { racks, ...row } of state.dataHall.rows) {
    tables.rows.set(row.id, row);
    for (const { placements, ...rack } of racks) {
      tables.racks.set(rack.id, { ...rack, row: row.id });
      for (const placement of placements) {
        tables.placements.set(placement.entityKey, { ...placement, rack: rack.id });
      }
    }
  }
  return tables;
}

/** Whether two JSON values are equal, whatever the order of their object properties. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    );
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord).filter((key) => aRecord[key] !== undefined);
  const bKeys = Object.keys(bRecord).filter((key) => bRecord[key] !== undefined);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key) => Object.hasOwn(bRecord, key) && sameJson(aRecord[key], bRecord[key]))
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The records that `after` adds or replaces and the keys that it removes, each in key order. */
function diffMap<K extends string, V>(
  before: ReadonlyMap<K, V>,
  after: ReadonlyMap<K, V>,
): { upserted: V[]; removed: K[] } {
  const upserted = [...after.keys()]
    .sort(compareText)
    .filter((key) => {
      const was = before.get(key);
      return was === undefined || !sameJson(was, after.get(key));
    })
    .map((key) => after.get(key) as V);
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort(compareText);
  return { upserted, removed };
}

/**
 * The Health_States of `after` for the keys that it holds, where the record was new or its
 * Health_State differs, in key order.
 */
function changedHealth<K extends string>(
  keys: Iterable<K>,
  heldBefore: (key: K) => boolean,
  before: ReadonlyMap<K, HealthEntry>,
  after: ReadonlyMap<K, HealthEntry>,
): { key: K; health: HealthEntry }[] {
  const result: { key: K; health: HealthEntry }[] = [];
  for (const key of [...keys].sort(compareText)) {
    const health = after.get(key);
    if (health !== undefined && (!heldBefore(key) || !sameJson(before.get(key), health))) {
      result.push({ key, health });
    }
  }
  return result;
}

/**
 * The `hall` part that takes the displayed state from `before` to `after`, two Layouts and states
 * of the same Data_Hall. It holds no change and no relationship where the two are equal.
 */
export function diffLayoutAndState(before: LayoutAndState, after: LayoutAndState): HallPart {
  const was = tablesOf(before);
  const is = tablesOf(after);

  const rows = diffMap(was.rows, is.rows);
  const racks = diffMap(was.racks, is.racks);
  const placements = diffMap(was.placements, is.placements);
  const entities = diffMap(was.entities, is.entities);
  const components = diffMap(was.components, is.components);
  const links = diffMap(was.links, is.links);

  const changes: HallChange[] = [
    ...rows.upserted.map((row): HallChange => ({ change: "row", row })),
    ...racks.upserted.map((rack): HallChange => ({ change: "rack", rack })),
    ...entities.upserted.map((entity): HallChange => ({ change: "entity", entity })),
    ...placements.upserted.map((placement): HallChange => ({ change: "placement", placement })),
    ...components.upserted.map((component): HallChange => ({ change: "component", component })),
    ...links.upserted.map((link): HallChange => ({ change: "link", link })),
    ...links.removed.map((key): HallChange => ({ change: "link-removed", key })),
    ...components.removed.map((key): HallChange => ({ change: "component-removed", key })),
    ...placements.removed.map(
      (entityKey): HallChange => ({ change: "placement-removed", entityKey }),
    ),
    ...entities.removed.map((key): HallChange => ({ change: "entity-removed", key })),
    ...racks.removed.map((id): HallChange => ({ change: "rack-removed", id })),
    ...rows.removed.map((id): HallChange => ({ change: "row-removed", id })),
  ];

  if (!sameJson(was.dataHallHealth, is.dataHallHealth)) {
    changes.push({ change: "data-hall-health", health: is.dataHallHealth });
  }
  for (const { key, health } of changedHealth(
    is.rows.keys(),
    (id) => was.rows.has(id),
    was.rowHealth,
    is.rowHealth,
  )) {
    changes.push({ change: "row-health", id: key, health });
  }
  for (const { key, health } of changedHealth(
    is.racks.keys(),
    (id) => was.racks.has(id),
    was.rackHealth,
    is.rackHealth,
  )) {
    changes.push({ change: "rack-health", id: key, health });
  }
  for (const { key, health } of changedHealth(
    is.placements.keys(),
    (entityKey) => was.placements.has(entityKey),
    was.equipmentHealth,
    is.equipmentHealth,
  )) {
    changes.push({ change: "equipment-health", entityKey: key, health });
  }
  const itemKeys: ItemKey[] = [...is.entities.keys(), ...is.components.keys(), ...is.links.keys()];
  const heldBefore = (key: ItemKey): boolean =>
    was.entities.has(key as EntityKey) ||
    was.components.has(key as ComponentKey) ||
    was.links.has(key as LinkKey);
  for (const { key, health } of changedHealth(
    itemKeys,
    heldBefore,
    was.itemHealth,
    is.itemHealth,
  )) {
    changes.push({ change: "item-health", key, health });
  }
  if (!sameJson(was.connectionStatus, is.connectionStatus)) {
    changes.push({ change: "connection-status", status: is.connectionStatus });
  }
  if (!sameJson(was.capabilitySet, is.capabilitySet)) {
    changes.push({ change: "capability-set", capabilitySet: is.capabilitySet });
  }
  if (was.racksPerRow !== is.racksPerRow) {
    changes.push({ change: "racks-per-row", racksPerRow: is.racksPerRow });
  }

  const added = [...is.associations.keys()]
    .filter((key) => !was.associations.has(key))
    .sort(compareText)
    .map((key) => is.associations.get(key) as AssociationRel);
  const removed = [...was.associations.keys()]
    .filter((key) => !is.associations.has(key))
    .sort(compareText)
    .map((key) => was.associations.get(key) as AssociationRel);

  return {
    kind: "hall",
    dataHall: after.dataHall.id,
    changes,
    associations: { added, removed },
  };
}
