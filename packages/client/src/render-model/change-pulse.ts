// The targets of the Change_Pulse (hall-polish Requirement 16, criteria 1 and 4; design choice 13;
// decisions item 25). Pure: no `three`, no DOM.
//
// A State_Sync update names in `HallChangeSet.equipment` each Equipment item whose Health_State or
// entity record changed, and a VM's Power_State lives in its entity record, so those keys are the
// changed Equipment items. A key without Equipment in the geometry (a removed item, or one of
// another Data_Hall) gets no pulse. While at most `max` items changed, each of them is a target,
// in view or not. Above `max`, the targets are the `max` changed items nearest the camera among
// those that the camera's view can show, by the draw-set test of `drawnEquipment`
// (`equipmentBoxInView`); the Overview_Map marks the Racks of all of them (task 15.5).
//
// "Nearest" is the distance from the eye to the centre of the Equipment item's box, ties broken
// by entity key, so the choice is deterministic.
//
// `HallChangeSet.equipment` also names Equipment items that only moved, were re-placed, or whose
// entity record changed in another field, so `ChangeBaseline` narrows each change set to the items
// whose Health_State or VM Power_State differs from the one last seen (task 15.5). It is reset on
// each new displayed state, so the Layout and state that opening a Data_Hall or a reconnection
// loads pulses nothing (Requirement 16, criterion 5). `pulseFrame` gives the outline's margin and
// opacity at a time since the pulse started (criteria 1 and 3).
import { COMPUTE_KINDS, type DataHallId, type EntityKey } from "@rackwalk/contract";
import type { HallGeometry } from "../geometry/place-hall.js";
import { type Box3, distance3, type Vec3 } from "../geometry/vec.js";
import { equipmentHealthState } from "../health/displayed-health.js";
import {
  type DisplayedState,
  type HallChangeSet,
  isEquipmentResolved,
} from "../state/displayed-state.js";
import { type Camera, type CullSettings, equipmentBoxInView } from "./draw-set.js";
import { CHANGE_PULSE_STYLE } from "./highlight-instances.js";

/** The most Change_Pulses that one State_Sync update draws (Requirement 16, criterion 4). */
export const CHANGE_PULSE_MAX = 200;
/** How long the Change_Pulse grows and fades, in milliseconds (Requirement 16, criterion 1). */
export const CHANGE_PULSE_MS = 1_500;
/** How long the static outline of reduced motion and the change marks stay (criteria 3, 4, 6). */
export const CHANGE_MARK_MS = 3_000;
/** How far the pulse outline grows beyond the margin of `CHANGE_PULSE_STYLE`, in metres. */
export const CHANGE_PULSE_GROWTH = 0.03;

/**
 * The Equipment items whose Health_State or VM Power_State one applied `hall` part changed, in
 * the change set's order; `sequence` grows with each such part.
 */
export interface EquipmentChanges {
  readonly sequence: number;
  readonly dataHallId: DataHallId;
  readonly equipment: readonly EntityKey[];
}

const POWER_STATES: ReadonlySet<string> = new Set([
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
]);

/** The Health_State and, for a VM, the Power_State of a drawable Equipment item, as one value. */
function changeMark(state: DisplayedState, key: EntityKey): string {
  const entity = state.entities.get(key);
  const raw = entity?.kind === COMPUTE_KINDS.vm ? entity.fields.powerState : undefined;
  const power =
    entity?.kind !== COMPUTE_KINDS.vm
      ? ""
      : typeof raw === "string" && POWER_STATES.has(raw)
        ? raw
        : "Unknown";
  return `${equipmentHealthState(state, key)}|${power}`;
}

/**
 * The last seen Health_State and Power_State of each drawable Equipment item of one displayed
 * state. An item that is not drawable, or that becomes drawable, is no change.
 */
export class ChangeBaseline {
  readonly #marks = new Map<EntityKey, string>();

  /** Starts over on a new displayed state, or on none: nothing of it counts as changed. */
  reset(state: DisplayedState | null): void {
    this.#marks.clear();
    if (state === null) return;
    for (const key of state.placements.keys()) {
      if (isEquipmentResolved(state, key)) this.#marks.set(key, changeMark(state, key));
    }
  }

  /**
   * The Equipment items of `changes.equipment` whose Health_State or Power_State differs from the
   * last seen, after `changes` was applied to `state`; remembers the new values.
   */
  narrow(state: DisplayedState, changes: Pick<HallChangeSet, "equipment">): EntityKey[] {
    const changed: EntityKey[] = [];
    for (const key of changes.equipment) {
      const before = this.#marks.get(key);
      if (!isEquipmentResolved(state, key)) {
        this.#marks.delete(key);
        continue;
      }
      const after = changeMark(state, key);
      this.#marks.set(key, after);
      if (before !== undefined && before !== after) changed.push(key);
    }
    return changed;
  }
}

/** The margin, in metres, and the opacity of the Change_Pulse outline at one time. */
export interface PulseFrame {
  margin: number;
  alpha: number;
}

/**
 * The Change_Pulse `elapsed` milliseconds after it started: an outline that grows from the margin
 * of `CHANGE_PULSE_STYLE` by `CHANGE_PULSE_GROWTH` and fades out over `CHANGE_PULSE_MS`, or, under
 * reduced motion, the static outline at that margin for `CHANGE_MARK_MS`; null once it is over.
 */
export function pulseFrame(elapsed: number, reducedMotion: boolean): PulseFrame | null {
  const start = CHANGE_PULSE_STYLE.equipmentMargin;
  const t = Math.max(0, elapsed);
  if (reducedMotion) return t < CHANGE_MARK_MS ? { margin: start, alpha: 1 } : null;
  if (t >= CHANGE_PULSE_MS) return null;
  const progress = t / CHANGE_PULSE_MS;
  return { margin: start + CHANGE_PULSE_GROWTH * progress, alpha: 1 - progress };
}

function centre(box: Box3): Vec3 {
  return {
    x: (box.min.x + box.max.x) / 2,
    y: (box.min.y + box.max.y) / 2,
    z: (box.min.z + box.max.z) / 2,
  };
}

/**
 * The Equipment items that get the Change_Pulse for one change set: every changed Equipment item
 * of the geometry, in the change set's order, while there are at most `max`; otherwise the `max`
 * nearest the camera that its view can show, nearest first.
 */
export function pulseTargets(
  changed: { readonly equipment: ReadonlySet<EntityKey> },
  geometry: HallGeometry,
  camera: Camera,
  max: number = CHANGE_PULSE_MAX,
  settings?: CullSettings,
): EntityKey[] {
  const placed: { key: EntityKey; box: Box3 }[] = [];
  for (const key of changed.equipment) {
    const equipment = geometry.equipment.get(key);
    if (equipment !== undefined) placed.push({ key, box: equipment.box });
  }
  if (placed.length <= max) return placed.map((p) => p.key);
  const inView = equipmentBoxInView(camera, settings);
  const eye = camera.pose.position;
  return placed
    .filter((p) => inView(p.box))
    .map((p) => ({ key: p.key, distance: distance3(eye, centre(p.box)) }))
    .sort((a, b) => a.distance - b.distance || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, Math.max(0, max))
    .map((p) => p.key);
}
