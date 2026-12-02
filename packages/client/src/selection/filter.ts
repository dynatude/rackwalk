// The Filter match of the Rackwalk_Client (hall-polish design.md, design choice 15; Requirement 14,
// criteria 1 and 4). Pure: it reads the displayed state and changes nothing, and imports neither
// `three` nor the DOM.
//
// A Filter holds the chosen values of each group. An Equipment item matches when it matches at
// least one chosen value of every group that has a chosen value; a group without a chosen value
// does not narrow the match, so a Filter without any chosen value matches every Equipment item and
// is not active. The groups read:
// - Equipment_Kind: the Equipment_Kind of the item's placement.
// - Health_State: the Equipment item's Health_State, Unknown where the state holds none.
// - Power_State: the `powerState` field of a VM, Unknown for a value that is no Power_State. Any
//   other entity has no Power_State and matches no chosen Power_State.
// - Availability_Zone: the entity's `availabilityZone` ("none" for Equipment of no single zone).
// - Provider type: the entity's `providerType` field, which Generic_Resources carry.
// - Tags: the entity's `tags` field, read kind-free, so that it covers Generic_Resources and the
//   Hosts and VMs that declare it (hall-polish task 25); an item matches when one of its tags is
//   chosen.
//
// `dimmedItems` gives the drawable Equipment items of the Data_Hall that the Filter does not match
// (criterion 4), and is empty while the Filter is not active. `filterDimming` gives the same set
// with the Racks that hold a matching item and the matching count, which the store keeps
// (hall-polish task 20.6).
import type {
  EntityKey,
  FieldValue,
  HealthState,
  KindName,
  PowerState,
  RackId,
  WireEntity,
} from "@rackwalk/contract";
import { COMPUTE_KINDS } from "@rackwalk/contract";
import { type Dimming, NO_DIMMING } from "../render-model/dim.js";
import { type DisplayedState, isEquipmentResolved } from "../state/displayed-state.js";

/** The chosen values of each group of the Filter (Requirement 14, criterion 1). */
export interface Filter {
  equipmentKinds: Set<KindName>;
  health: Set<HealthState>;
  power: Set<PowerState>;
  zones: Set<string>;
  providerTypes: Set<string>;
  tags: Set<string>;
}

/** The field of a Generic_Resource that names its provider type. */
export const PROVIDER_TYPE_FIELD = "providerType";

/** The field that holds the tags of Generic_Resources, Hosts, and VMs. */
export const TAGS_FIELD = "tags";

const POWER_STATES: ReadonlySet<string> = new Set<PowerState>([
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
]);

/** A Filter with no chosen value in any group. */
export function emptyFilter(): Filter {
  return {
    equipmentKinds: new Set(),
    health: new Set(),
    power: new Set(),
    zones: new Set(),
    providerTypes: new Set(),
    tags: new Set(),
  };
}

/** Whether the Filter has a chosen value in at least one group. */
export function filterActive(filter: Filter): boolean {
  return (
    filter.equipmentKinds.size > 0 ||
    filter.health.size > 0 ||
    filter.power.size > 0 ||
    filter.zones.size > 0 ||
    filter.providerTypes.size > 0 ||
    filter.tags.size > 0
  );
}

/**
 * Whether the Equipment item of the entity matches the Filter (Requirement 14, criterion 1). An
 * entity without a placement or without a record matches only a Filter that is not active.
 */
export function filterMatches(state: DisplayedState, key: EntityKey, filter: Filter): boolean {
  if (!filterActive(filter)) return true;
  const placement = state.placements.get(key);
  const entity = state.entities.get(key);
  if (placement === undefined || entity === undefined) return false;
  if (filter.equipmentKinds.size > 0 && !filter.equipmentKinds.has(placement.equipmentKind)) {
    return false;
  }
  if (filter.health.size > 0) {
    const health = state.health.equipment[key]?.state ?? "Unknown";
    if (!filter.health.has(health)) return false;
  }
  if (filter.power.size > 0) {
    const power = powerStateOf(entity);
    if (power === undefined || !filter.power.has(power)) return false;
  }
  if (filter.zones.size > 0) {
    const zone = entity.availabilityZone;
    if (zone === undefined || !filter.zones.has(zone)) return false;
  }
  if (filter.providerTypes.size > 0) {
    const type = entity.fields[PROVIDER_TYPE_FIELD];
    if (typeof type !== "string" || !filter.providerTypes.has(type)) return false;
  }
  if (
    filter.tags.size > 0 &&
    !stringsOf(entity.fields[TAGS_FIELD]).some((t) => filter.tags.has(t))
  ) {
    return false;
  }
  return true;
}

/**
 * The drawable Equipment items of the Data_Hall that the Filter does not match (Requirement 14,
 * criterion 4); empty while the Filter is not active.
 */
export function dimmedItems(state: DisplayedState, filter: Filter): Set<EntityKey> {
  const dimmed = new Set<EntityKey>();
  if (!filterActive(filter)) return dimmed;
  for (const key of state.placements.keys()) {
    if (isEquipmentResolved(state, key) && !filterMatches(state, key, filter)) dimmed.add(key);
  }
  return dimmed;
}

/**
 * The Dimmed_Items of the Filter (`dimmedItems`), the Racks that hold a matching Equipment item,
 * and the count of the matching Equipment items (Requirement 14, criteria 2, 3, 6, 7); the
 * `Dimming` of no Filter while the Filter is not active. One pass over the drawable Equipment.
 */
export function filterDimming(state: DisplayedState, filter: Filter): Dimming {
  if (!filterActive(filter)) return NO_DIMMING;
  const dimmed = new Set<EntityKey>();
  const matchingRacks = new Set<RackId>();
  let matching = 0;
  for (const [key, placement] of state.placements) {
    if (!isEquipmentResolved(state, key)) continue;
    if (filterMatches(state, key, filter)) {
      matching += 1;
      matchingRacks.add(placement.rack);
    } else {
      dimmed.add(key);
    }
  }
  return { active: true, dimmed, matchingRacks, matching };
}

/** Whether two `Dimming`s dim the same items and mark the same Racks. */
export function sameDimming(a: Dimming, b: Dimming): boolean {
  if (a === b) return true;
  if (a.active !== b.active || a.matching !== b.matching) return false;
  return sameSet(a.dimmed, b.dimmed) && sameSet(a.matchingRacks, b.matchingRacks);
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function powerStateOf(entity: WireEntity): PowerState | undefined {
  if (entity.kind !== COMPUTE_KINDS.vm) return undefined;
  const value = entity.fields.powerState;
  return typeof value === "string" && POWER_STATES.has(value) ? (value as PowerState) : "Unknown";
}

function stringsOf(value: FieldValue | undefined): string[] {
  if (value === undefined) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.filter((v): v is string => typeof v === "string");
}
