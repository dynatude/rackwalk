// The Health_State that the Rackwalk_Client shows for each Equipment item, Rack, entity, Component,
// and Link of the open Data_Hall (hall-view tasks.md, task 8.3; Requirement 3, criteria 1, 2, 9,
// and 18; Requirement 4, criterion 21; Requirement 10, criterion 5; design Property 13).
//
// Every lookup reads only the backend's `HallHealth` in the displayed state. The Health_Aggregator
// already folds the counted Components into each Equipment item's Health_State and the Equipment
// items into each Rack's (hall-model Requirement 4, criteria 4, 5, 7, 14, and 21), so the client
// recomputes nothing. The functions take no View_Layer setting and no Component_Draw_Distance, so
// what they return cannot depend on either: the Status_LEDs, Rack_Beacons, Overview_Map, and
// Health_Summary show the same Health_State whatever View_Layers are on and however far the camera
// is from a Component (Requirement 4, criterion 21; Requirement 10, criterion 5).
//
// An Equipment item has one Health_State, which the Status_LEDs on its Front_Panel and its
// Rear_Panel both show (Requirement 3, criterion 1). A Rack's Health_State is shown on its
// Rack_Beacon and on the Overview_Map (Requirement 3, criteria 2 and 9).
//
// An item without a Health_State entry shows Unknown. The State_Sync sends a Health_State with
// every Row, Rack, Equipment item, entity, Component, and Link that it adds (hall-model Requirement
// 8, criteria 5 and 8; the `HallChange` contract), so a missing entry only means that no
// Health_State has reached the client. Unknown is the Health_State for an item without health data
// (hall-model Requirement 4, criterion 9), and it is what the Health_Aggregator assigns to the
// Equipment item of an entity that the Inventory does not hold, with the same empty reason.
//
// The Health_State colours and icon shapes are the overlay palette's (task 10.7), not this module's.
// The module is pure and imports neither `three` nor the DOM (design choice 3).
import type {
  ComponentKey,
  EntityKey,
  HealthEntry,
  HealthState,
  ItemKey,
  LinkKey,
  RackId,
} from "@rackwalk/contract";
import type { DisplayedState } from "../state/displayed-state.js";

/**
 * What the displayed health reads: the backend's Health_States of the open Data_Hall, and nothing
 * from the View_Layers or the Component_Draw_Distance.
 */
export type HealthSource = Pick<DisplayedState, "health">;

/** The Health_State shown for an item without a Health_State entry: Unknown, with no inputs. */
export const MISSING_HEALTH: HealthEntry = Object.freeze({
  state: "Unknown",
  reason: Object.freeze({ inputs: [] }),
});

/** The entry of the key, read as an own property so that keys such as `constructor` stay safe. */
function entryIn<K extends string>(record: Partial<Record<K, HealthEntry>>, key: K): HealthEntry {
  return Object.hasOwn(record, key) ? (record[key] ?? MISSING_HEALTH) : MISSING_HEALTH;
}

/**
 * The Health_State of the Equipment item of the entity, with its recorded reason: the state that
 * the Status_LEDs on both faces show, including the Components that count toward the Equipment
 * item, wherever those Components lie and whatever View_Layers are on.
 */
export function equipmentHealth(state: HealthSource, entityKey: EntityKey): HealthEntry {
  return entryIn(state.health.equipment, entityKey);
}

/** The Health_State of the Rack, shown on its Rack_Beacon and on the Overview_Map. */
export function rackHealth(state: HealthSource, rackId: RackId): HealthEntry {
  return entryIn(state.health.racks, rackId);
}

/**
 * The own Health_State of an entity, Component, or Link, apart from the Health_State of any
 * Equipment item (an Equipment item also counts its Components, hall-model Requirement 4,
 * criterion 4).
 */
export function itemHealth(state: HealthSource, key: ItemKey): HealthEntry {
  return entryIn(state.health.items, key);
}

/** The Health_State shown on a drawn Component (Requirement 3, criterion 18). */
export function componentHealth(state: HealthSource, key: ComponentKey): HealthEntry {
  return itemHealth(state, key);
}

/** The Health_State shown on a drawn Link and in its tooltip (Requirement 3, criterion 21). */
export function linkHealth(state: HealthSource, key: LinkKey): HealthEntry {
  return itemHealth(state, key);
}

/** The Health_State alone of the Equipment item of the entity. */
export function equipmentHealthState(state: HealthSource, entityKey: EntityKey): HealthState {
  return equipmentHealth(state, entityKey).state;
}

/** The Health_State alone of the Rack. */
export function rackHealthState(state: HealthSource, rackId: RackId): HealthState {
  return rackHealth(state, rackId).state;
}
