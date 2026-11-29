// The `operations` step (vm-operations design.md, "sync/", design choice 4; Req 5.8, 5.15 to
// 5.17). Pure: no I/O, no clock reads.
//
// `applyOperations(state, { upsert, remove })` adds or replaces active Operations and removes
// ended ones, and returns the new WorldState with the update that takes a client from the old to
// the new one. Only `operations` changes: the Inventory keeps provider values, and the Layout and
// the Health_States stay as they are, so nothing is mapped or computed again. The update holds,
// for each Data_Hall that the change touches, the replacement of each entity or Component record
// whose overlaid value changed, then the `operation` and `operation-ended` changes, in the order
// that the contract's `HallChange` states. It equals `diff(prev, next)` and costs a lookup of the
// changed targets instead of a comparison of every record.
import type {
  ActiveOperation,
  Component,
  ComponentKey,
  DataHallId,
  Entity,
  EntityKey,
  HallChange,
  HallPart,
  ItemKey,
  OperationId,
  StateSyncUpdate,
} from "@rackwalk/contract";
import {
  deepEqual,
  type HallContents,
  hallContentsOf,
  sameRecord,
  toWireComponent,
  toWireEntity,
} from "./diff.js";
import { overlayRecord, overlaysOf } from "./overlay.js";
import type { WorldState } from "./world-state.js";

/** A change of the active Operations of one Cloud_Connection, which the Operation_Service gives. */
export interface OperationsChange {
  /** Operations that were accepted or changed: Submitted or In_Progress (Req 5.12, 5.13). */
  readonly upsert?: readonly ActiveOperation[];
  /** Operations that reached a terminal Operation_Status (Req 5.8). */
  readonly remove?: readonly OperationId[];
}

/** The result of the `operations` step. */
export interface OperationsStep {
  /** The new WorldState; the same object where the change changed nothing. */
  readonly state: WorldState;
  /** The update of the step; without parts where nothing that the clients receive changed. */
  readonly update: StateSyncUpdate;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Applies the change to the WorldState's active Operations (file header). */
export function applyOperations(state: WorldState, change: OperationsChange): OperationsStep {
  let operations: Map<OperationId, ActiveOperation> | undefined;
  const touched = new Set<OperationId>();
  for (const active of change.upsert ?? []) {
    const current = (operations ?? state.operations).get(active.id);
    if (current === undefined || !deepEqual(current, active)) {
      operations ??= new Map(state.operations);
      operations.set(active.id, active);
      touched.add(active.id);
    }
  }
  for (const id of change.remove ?? []) {
    if ((operations ?? state.operations).has(id)) {
      operations ??= new Map(state.operations);
      operations.delete(id);
      touched.add(id);
    }
  }
  if (operations === undefined) {
    return { state, update: { connectionId: state.connectionId, parts: [] } };
  }
  const next: WorldState = { ...state, operations };
  return { state: next, update: operationsUpdate(state, next, touched) };
}

/** The changes of one Data_Hall, collected before they are ordered. */
interface HallDraft {
  readonly entities: Map<EntityKey, Entity>;
  readonly components: Map<ComponentKey, Component>;
  readonly upserted: Map<OperationId, ActiveOperation>;
  readonly ended: Set<OperationId>;
}

/**
 * The update between two WorldStates that differ in the touched active Operations only. The
 * Inventory and the Layout are the same, so each target lies in the same Data_Hall in both.
 */
function operationsUpdate(
  prev: WorldState,
  next: WorldState,
  touched: ReadonlySet<OperationId>,
): StateSyncUpdate {
  const halls: HallContents[] = [];
  for (const { id } of prev.layout.dataHalls) {
    const contents = hallContentsOf(prev, id);
    if (contents !== undefined) {
      halls.push(contents);
    }
  }
  const hallOf = (key: ItemKey): HallContents | undefined =>
    halls.find(
      (hall) => hall.entities.has(key as EntityKey) || hall.components.has(key as ComponentKey),
    );

  const drafts = new Map<DataHallId, HallDraft>();
  const draftOf = (hall: HallContents): HallDraft => {
    let draft = drafts.get(hall.id);
    if (draft === undefined) {
      draft = { entities: new Map(), components: new Map(), upserted: new Map(), ended: new Set() };
      drafts.set(hall.id, draft);
    }
    return draft;
  };

  // The active Operations: started or changed in the hall of the target, ended where the old one
  // lay in a hall and the new one lies in no or another hall.
  const targets = new Set<ItemKey>();
  for (const id of touched) {
    const was = prev.operations.get(id);
    const is = next.operations.get(id);
    const before = was === undefined ? undefined : hallOf(was.target);
    const after = is === undefined ? undefined : hallOf(is.target);
    if (was !== undefined) {
      targets.add(was.target);
    }
    if (is !== undefined) {
      targets.add(is.target);
    }
    if (is !== undefined && after !== undefined) {
      const shown = before?.operations.get(id);
      if (before !== after || shown === undefined || !deepEqual(shown, is)) {
        draftOf(after).upserted.set(id, is);
      }
    }
    if (before?.operations.has(id) === true && before !== after) {
      draftOf(before).ended.add(id);
    }
  }

  // The records of the touched targets whose overlaid value changed.
  const overlays = overlaysOf(next);
  for (const entity of next.inventory.entities) {
    if (targets.has(entity.key)) {
      const hall = hallOf(entity.key);
      const shown = hall?.entities.get(entity.key);
      const record = overlayRecord(entity, overlays);
      if (hall !== undefined && shown !== undefined) {
        if (!sameRecord(toWireEntity(shown), toWireEntity(record))) {
          draftOf(hall).entities.set(entity.key, record);
        }
      }
    }
  }
  for (const component of next.inventory.components) {
    if (targets.has(component.key)) {
      const hall = hallOf(component.key);
      const shown = hall?.components.get(component.key);
      const record = overlayRecord(component, overlays);
      if (hall !== undefined && shown !== undefined) {
        if (!sameRecord(toWireComponent(shown), toWireComponent(record))) {
          draftOf(hall).components.set(component.key, record);
        }
      }
    }
  }

  const parts: HallPart[] = [];
  for (const id of [...drafts.keys()].sort(compareCodeUnits)) {
    const draft = drafts.get(id) as HallDraft;
    const sorted = <K extends string>(keys: Iterable<K>): K[] => [...keys].sort(compareCodeUnits);
    const changes: HallChange[] = [
      ...sorted(draft.entities.keys()).map(
        (key): HallChange => ({
          change: "entity",
          entity: toWireEntity(draft.entities.get(key) as Entity),
        }),
      ),
      ...sorted(draft.components.keys()).map(
        (key): HallChange => ({
          change: "component",
          component: toWireComponent(draft.components.get(key) as Component),
        }),
      ),
      ...sorted(draft.upserted.keys()).map(
        (key): HallChange => ({
          change: "operation",
          operation: draft.upserted.get(key) as ActiveOperation,
        }),
      ),
      ...sorted(draft.ended).map((key): HallChange => ({ change: "operation-ended", id: key })),
    ];
    if (changes.length > 0) {
      parts.push({ kind: "hall", dataHall: id, changes, associations: { added: [], removed: [] } });
    }
  }
  return { connectionId: next.connectionId, parts };
}
