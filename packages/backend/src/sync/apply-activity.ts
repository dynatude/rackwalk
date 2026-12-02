// The `activity` step (hall-polish design.md, "Backend data flow for measured activity"; design
// choice 26; decisions item 50, option A; Req 26.11, 26.12). Pure: no I/O, no clock reads.
//
// `applyActivity(state, dataHall, values)` folds the Activity_Values that one `ActivityQueue.take`
// gave into the `fields` of the entities and Components of one Data_Hall, and returns the new
// WorldState with the update that takes a client from the old to the new one. The values are
// already stepped by the Cloud_Adapter, and no Health_Rule reads them (Req 26.15, 26.16), so the
// Layout and the Health_States stay as they are and nothing is mapped or computed again. The
// update holds one `hall` part with an `entity` change for each changed entity and a `component`
// change for each changed Component, each sent whole with the pending overlay applied, in code-unit
// order of the keys, so clients apply them through the change path of every other field change.
// It equals `diff(prev, next)` and costs a lookup of the taken items instead of a comparison of
// every record.
//
// An item that the state does not hold, that lies in another Data_Hall, or whose Data_Hall the
// Layout does not hold is left out, and so is an item whose fields already hold the values.
import {
  ACTIVITY_VALUE_FIELDS,
  type ActivityValues,
  type Component,
  type DataHallId,
  type Entity,
  type FieldValues,
  type HallChange,
  type Inventory,
  type ItemKey,
  type StateSyncUpdate,
} from "@rackwalk/contract";
import { dataHallId } from "../core/keys.js";
import type { LastSentActivity } from "./activity-queue.js";
import { toWireComponent, toWireEntity } from "./diff.js";
import { overlayRecord, overlaysOf } from "./overlay.js";
import type { WorldState } from "./world-state.js";

/** Where one entity or Component lies in the Inventory's arrays, and its Data_Hall. */
interface Location {
  readonly category: "entity" | "component";
  readonly index: number;
  readonly hall: DataHallId;
}

/**
 * The location of every entity and Component of each Inventory seen. An Inventory is never changed
 * in place, and `applyActivity` hands the index on to the Inventory it makes, whose arrays hold
 * the same items at the same positions.
 */
const LOCATIONS = new WeakMap<Inventory, ReadonlyMap<ItemKey, Location>>();

function locationsOf(inventory: Inventory): ReadonlyMap<ItemKey, Location> {
  const cached = LOCATIONS.get(inventory);
  if (cached !== undefined) {
    return cached;
  }
  const locations = new Map<ItemKey, Location>();
  // An entity lies in the Data_Hall of its Region and a Component in that of its entity, as in
  // `diff` (Req 9.14).
  inventory.entities.forEach((entity, index) => {
    const hall = dataHallId(inventory.connectionId, entity.region);
    locations.set(entity.key, { category: "entity", index, hall });
  });
  inventory.components.forEach((component, index) => {
    const owner = locations.get(component.entityKey);
    if (owner?.category === "entity") {
      locations.set(component.key, { category: "component", index, hall: owner.hall });
    }
  });
  LOCATIONS.set(inventory, locations);
  return locations;
}

/** The Data_Hall of an entity or Component of the state; undefined where the state holds none. */
export function activityHallOf(state: WorldState, key: ItemKey): DataHallId | undefined {
  return locationsOf(state.inventory).get(key)?.hall;
}

/** The Activity_Values that the fields of an item hold. */
function activityOf(fields: FieldValues): ActivityValues {
  const values: ActivityValues = {};
  for (const field of ACTIVITY_VALUE_FIELDS) {
    const value = fields[field];
    if (typeof value === "number") {
      values[field] = value;
    }
  }
  return values;
}

/**
 * The Activity_Values last sent for each item: those that its fields hold in the state, which every
 * client holds once it applied the updates (`ActivityQueue.offer`). Undefined for an item that the
 * state does not hold.
 */
export function lastSentActivity(state: WorldState): LastSentActivity {
  const { entities, components } = state.inventory;
  const locations = locationsOf(state.inventory);
  return (key) => {
    const at = locations.get(key);
    const record = at === undefined ? undefined : recordAt(entities, components, at);
    return record === undefined ? undefined : activityOf(record.fields);
  };
}

function recordAt(
  entities: readonly Entity[],
  components: readonly Component[],
  at: Location,
): Entity | Component | undefined {
  return at.category === "entity" ? entities[at.index] : components[at.index];
}

/** The fields with the values folded in; undefined where every value is held already. */
function foldFields(fields: FieldValues, values: ActivityValues): FieldValues | undefined {
  let folded: FieldValues | undefined;
  for (const field of ACTIVITY_VALUE_FIELDS) {
    const value = values[field];
    if (value !== undefined && fields[field] !== value) {
      folded ??= { ...fields };
      folded[field] = value;
    }
  }
  return folded;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The result of the `activity` step. */
export interface ActivityStep {
  /** The new WorldState; the same object where the values changed nothing. */
  readonly state: WorldState;
  /** The update of the step; without parts where nothing changed. */
  readonly update: StateSyncUpdate;
}

/** Folds the taken Activity_Values of one Data_Hall into the state (file header). */
export function applyActivity(
  state: WorldState,
  dataHall: DataHallId,
  values: ReadonlyMap<ItemKey, ActivityValues>,
): ActivityStep {
  const none: ActivityStep = { state, update: { connectionId: state.connectionId, parts: [] } };
  if (!state.layout.dataHalls.some(({ id }) => id === dataHall)) {
    return none;
  }
  const locations = locationsOf(state.inventory);
  let entities: Entity[] | undefined;
  let components: Component[] | undefined;
  const changedEntities: Entity[] = [];
  const changedComponents: Component[] = [];
  for (const [key, itemValues] of values) {
    const at = locations.get(key);
    if (at === undefined || at.hall !== dataHall) {
      continue;
    }
    if (at.category === "entity") {
      const record = state.inventory.entities[at.index] as Entity;
      const fields = foldFields(record.fields, itemValues);
      if (fields !== undefined) {
        entities ??= [...state.inventory.entities];
        const changed = { ...record, fields };
        entities[at.index] = changed;
        changedEntities.push(changed);
      }
    } else {
      const record = state.inventory.components[at.index] as Component;
      const fields = foldFields(record.fields, itemValues);
      if (fields !== undefined) {
        components ??= [...state.inventory.components];
        const changed = { ...record, fields };
        components[at.index] = changed;
        changedComponents.push(changed);
      }
    }
  }
  if (entities === undefined && components === undefined) {
    return none;
  }
  const inventory: Inventory = {
    ...state.inventory,
    entities: entities ?? state.inventory.entities,
    components: components ?? state.inventory.components,
  };
  LOCATIONS.set(inventory, locations);
  const next: WorldState = { ...state, inventory };

  const overlays = overlaysOf(next);
  const byKey = (a: { key: string }, b: { key: string }) => compareCodeUnits(a.key, b.key);
  const changes: HallChange[] = [
    ...changedEntities.sort(byKey).map(
      (entity): HallChange => ({
        change: "entity",
        entity: toWireEntity(overlayRecord(entity, overlays)),
      }),
    ),
    ...changedComponents.sort(byKey).map(
      (component): HallChange => ({
        change: "component",
        component: toWireComponent(overlayRecord(component, overlays)),
      }),
    ),
  ];
  return {
    state: next,
    update: {
      connectionId: state.connectionId,
      parts: [{ kind: "hall", dataHall, changes, associations: { added: [], removed: [] } }],
    },
  };
}
