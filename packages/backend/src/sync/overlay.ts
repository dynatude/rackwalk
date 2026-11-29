// The pending overlay (vm-operations design.md, design choice 4, and "sync/"; vm-operations
// Req 5.8, 5.15, 5.16). Pure: no I/O, no clock reads.
//
// While an Operation is Submitted or In_Progress, the State_Sync reports the state of its target as
// the pending value that the Operation's declaration states: the Pending Power_State for an
// Operation on a VM, the declared pending value for an Extension Operation (Req 5.15). The overlay
// is derived from the WorldState's active Operations and the declarations, never stored, and is
// applied only where the State_Sync projects records to the wire: the Layout and state and `diff`.
// `WorldState.inventory` keeps provider values only, so the reducers' idempotence and convergence
// hold for those values unchanged (Req 5.16), and the Health_States come from provider values. Once
// the Operation ends, the target shows its provider value again (Req 5.8).
//
// An Operation without a pending value, such as a Host Operation (design choice 2), overlays
// nothing. An Operation whose name no enabled declaration declares overlays nothing either.
import type {
  ActiveOperation,
  FieldScalar,
  FieldValues,
  ItemKey,
  OperationDecl,
  OperationId,
  OperationName,
} from "@rackwalk/contract";
import type { ResolvedDeclaration } from "../extensions/registry.js";
import type { WorldState } from "./world-state.js";

/** The overlaid field values of each target, by the target's key. */
export type PendingOverlays = ReadonlyMap<ItemKey, Readonly<FieldValues>>;

const NO_OVERLAYS: PendingOverlays = new Map();

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The pending overlay of each target of the active Operations: the state field of the Operation's
 * validity table set to its pending value. Where two active Operations overlay one field of one
 * target, the one started last wins, then the greater identifier, so the result does not depend on
 * the order of the map.
 */
export function pendingOverlays(
  operations: ReadonlyMap<OperationId, ActiveOperation>,
  declarations: readonly ResolvedDeclaration[],
): PendingOverlays {
  if (operations.size === 0) {
    return NO_OVERLAYS;
  }
  const decls = new Map<OperationName, OperationDecl>();
  for (const { declaration } of declarations) {
    for (const decl of declaration.operations) {
      decls.set(decl.name, decl);
    }
  }
  const ordered = [...operations.values()].sort(
    (a, b) => a.startedAt - b.startedAt || compareCodeUnits(a.id, b.id),
  );
  const result = new Map<ItemKey, Record<string, FieldScalar>>();
  for (const active of ordered) {
    const decl = decls.get(active.operation);
    if (decl?.pendingValue === undefined) {
      continue;
    }
    let fields = result.get(active.target);
    if (fields === undefined) {
      fields = {};
      result.set(active.target, fields);
    }
    fields[decl.validity.stateField] = decl.pendingValue;
  }
  return result;
}

/** The overlays of each WorldState, derived on first use; a WorldState never changes in place. */
const OVERLAY_CACHE = new WeakMap<WorldState, PendingOverlays>();

/** The pending overlays of the WorldState's active Operations under its declarations. */
export function overlaysOf(state: WorldState): PendingOverlays {
  let overlays = OVERLAY_CACHE.get(state);
  if (overlays === undefined) {
    overlays = pendingOverlays(state.operations, state.settings.registry.declarations);
    OVERLAY_CACHE.set(state, overlays);
  }
  return overlays;
}

/**
 * The record as the wire shows it: its fields with the target's overlay applied. The same object
 * where no overlay names the record or every overlaid field already holds its pending value.
 */
export function overlayRecord<R extends { readonly key: ItemKey; readonly fields: FieldValues }>(
  record: R,
  overlays: PendingOverlays,
): R {
  const overlay = overlays.get(record.key);
  if (overlay === undefined) {
    return record;
  }
  const changes = Object.entries(overlay).filter(
    ([field, value]) => record.fields[field] !== value,
  );
  if (changes.length === 0) {
    return record;
  }
  return { ...record, fields: { ...record.fields, ...Object.fromEntries(changes) } };
}
