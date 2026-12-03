// What the Hall_Renderer rebuilds for one `HallChangeSet` (hall-view tasks.md, task 15.6; design
// choices 4 and 25; Requirement 6, criteria 1 to 3; Requirement 8, criterion 3). Pure: no
// `three`, no DOM. `HallSync` (`hall-renderer.ts`) applies the plan to the layers.
//
// The plan re-places the changed Rows and Racks through `rePlaceHall` and names, for each layer,
// the keys of the change set together with what the re-placing moved:
// - The static hall is built again when a Row, a Rack, or the floor moved, since its boxes, labels,
//   Row signs, and Cable_Trays follow the geometry; otherwise only the beacons of the named Racks
//   take their new Health_State.
// - The Equipment: the change set's Equipment items, every Equipment item that moved, and every
//   Equipment item of a Rack that a moved item left or joined whose alternating unit shade changed.
// - The Components: the change set's Components, and the Components of its entities and of the
//   Equipment items above, which the Component layer reads as "the Components of this entity".
// - The Links: the change set's Links, and the Links that end at a Component of a moved Equipment
//   item, whose routes moved with it.
import type { ComponentKey, EntityKey, ItemKey, LinkKey, RackId } from "@rackwalk/contract";
import type { GeometryOptions, HallGeometry } from "../geometry/place-hall.js";
import { rePlaceHall } from "../geometry/re-place-hall.js";
import { unitShadeIndex, unitShadeOrder } from "../render-model/equipment-instances.js";
import type { DisplayedState, HallChangeSet } from "../state/displayed-state.js";

export interface HallChangePlan {
  /** The geometry after the change; the previous geometry itself when nothing moved. */
  geometry: HallGeometry;
  /** Whether the static hall is built again from `geometry`. */
  staticHall: boolean;
  /** The Racks whose beacons take their Health_State again; empty when `staticHall` is set. */
  beacons: Set<RackId>;
  equipment: Set<EntityKey>;
  /** Component keys, and entity keys that stand for the Components of the entity. */
  components: Set<ItemKey>;
  links: Set<LinkKey>;
}

/**
 * The rebuild of one change set that `applyHallPart` made of `state`, from the geometry placed
 * before it. Without a previous geometry of the Data_Hall everything is placed and named.
 */
export function planHallChange(
  previous: HallGeometry | null,
  state: DisplayedState,
  changes: HallChangeSet,
  options?: Partial<GeometryOptions>,
): HallChangePlan {
  // The Racks_Per_Row comes from the displayed state on every change set: `rePlaceHall` compares
  // it with `previous.options.racksPerRow` and re-places the Rows when it differs, while the
  // change set's `hall` flag alone re-places nothing (design choice 31).
  const placed = rePlaceHall(previous, state.layout, changes, {
    ...(options ?? previous?.options),
    racksPerRow: state.racksPerRow,
  });
  const staticHall = placed.frameMoved || placed.movedRows.size > 0 || placed.movedRacks.size > 0;
  const equipment = new Set<EntityKey>([...changes.equipment, ...placed.movedEquipment]);
  const components = new Set<ItemKey>([...changes.components, ...changes.entities, ...equipment]);
  // After the Components: a change of shade alone redraws the plate, not the Components.
  addShadeChanges(previous, placed.geometry, placed.movedEquipment, equipment);
  const links = new Set<LinkKey>(changes.links);
  for (const entityKey of placed.movedEquipment) {
    for (const component of state.componentsByEntity.get(entityKey) ?? new Set<ComponentKey>()) {
      for (const link of state.linksByComponent.get(component) ?? []) links.add(link);
    }
  }
  return {
    geometry: placed.geometry,
    staticHall,
    beacons: staticHall ? new Set() : new Set(changes.racks),
    equipment,
    components,
    links,
  };
}

/**
 * Adds to `equipment` every Equipment item of a Rack that a moved Equipment item left or joined
 * whose alternating unit shade changed (hall-polish Requirement 2, criterion 6): an item placed
 * below others shifts the order of every item above it without moving them.
 */
function addShadeChanges(
  previous: HallGeometry | null,
  next: HallGeometry,
  moved: ReadonlySet<EntityKey>,
  equipment: Set<EntityKey>,
): void {
  if (previous === null || moved.size === 0) return;
  const racks = new Set<RackId>();
  for (const key of moved) {
    const before = previous.equipment.get(key);
    const after = next.equipment.get(key);
    if (before !== undefined) racks.add(before.rack);
    if (after !== undefined) racks.add(after.rack);
  }
  const order = unitShadeOrder(next);
  for (const rack of racks) {
    for (const key of order.byRack.get(rack) ?? []) {
      if (!equipment.has(key) && unitShadeIndex(previous, key) !== unitShadeIndex(next, key)) {
        equipment.add(key);
      }
    }
  }
}
