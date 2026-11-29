// The Confirmation_Dialog model (vm-operations design.md, Components, "Rackwalk_Client";
// Requirement 4). A pure model with no DOM: `overlays/ConfirmationDialog.tsx` renders the state
// that these functions return, and the Fallback_View reuses them.
//
// - `requestOperation` routes a request: a non-disruptive Operation goes straight to the
//   Operation_Service (Req 4.6), and a Disruptive_Operation opens the dialog (Req 4.1, 4.2, 4.9).
// - `typeTargetName` feeds the typed-name gate (Req 4.5).
// - `onStateChange` takes the current hall data of the target. When the target's state, or the
//   state of the target's entity that the validity table names, changed, it shows the new state,
//   fills the impact statement again, and resets the confirmation (Req 4.7, 4.9; decisions items
//   25 and 31). Otherwise the impact statement stays as it was filled (decisions item 31).
// - `confirmOperation` gives the request with the recorded confirmation (Req 4.8) only while the
//   confirm control is enabled; `cancelConfirmation` discards the request (Req 4.4).
//
// Reset: for an Operation that requires the typed name, the reset clears the typed text, so the
// User confirms again by typing the exact name again. For any other Disruptive_Operation, the
// reset holds the confirm control disabled until the User acknowledges the new state through
// `acknowledgeStateChange`, the renewed confirmation that Property 17 asks for.
import {
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ComponentKey,
  type EntityKey,
  type FieldValue,
  type FieldValues,
  fillImpactTemplate,
  type KindName,
  type OperationName,
  type OperationPublic,
  type OperationRequestBody,
  type PowerState,
  parseImpactTemplate,
} from "@rackwalk/contract";

/** Where the target's Equipment is mounted (Req 4.1, 4.9). */
export interface ConfirmationLocation {
  dataHall: string;
  row: string;
  rack: string;
  /** The Rack_Slots of the Equipment, lowest first. */
  rackSlots: readonly number[];
}

/** The current hall data of the target of a requested Operation. */
export interface ConfirmationTarget {
  key: EntityKey | ComponentKey;
  kind: KindName;
  name: string;
  /** The provider's identifier of the target, shown for a VM or Host (Req 4.1). */
  identifier: string;
  /** The target's current fields, including the field that the validity table names. */
  fields: FieldValues;
  /** The target's entity, for a Component target (Req 4.9). */
  entity?: { name: string; fields: FieldValues };
  /** The names of the Group_Entities of which the target is a member. */
  groupEntities: readonly string[];
  location: ConfirmationLocation;
}

/** The counts that the dialog of Enter_Maintenance shows (Req 4.2). */
export interface HostVmCounts {
  /** The VMs that the Host runs, by the Hosting_Associations in the hall data. */
  total: number;
  /** Those of them whose Power_State is Running. */
  running: number;
}

/** The state of an open Confirmation_Dialog. */
export interface ConfirmationDialogState {
  operation: OperationName;
  targetKey: EntityKey | ComponentKey;
  targetKind: KindName;
  targetName: string;
  /** Present for a VM or Host target only (Req 4.1; decisions item 24). */
  targetIdentifier?: string;
  /** Present for a Component target (Req 4.9). */
  entityName?: string;
  location: ConfirmationLocation;
  /** The impact statement, filled when the dialog opened or last reset (Req 4.9). */
  impactStatement: string;
  /** Present for Enter_Maintenance (Req 4.2). */
  hostVms?: HostVmCounts;
  /** The target's state: the value of the field that the validity table names. */
  targetState: FieldValue | undefined;
  /** The state of the target's entity that the validity table names, where it names one. */
  entityState?: FieldValue | undefined;
  requiresTypedName: boolean;
  /** The text that the User typed into the name field. */
  typedName: string;
  /** True after a reset until the User acknowledges the new state (Req 4.7). */
  stateChanged: boolean;
  /** Whether the confirm control is enabled. */
  confirmEnabled: boolean;
}

/** What the Rackwalk_Client does with a requested Operation. */
export type OperationRoute =
  | { action: "send"; request: OperationRequestBody }
  | { action: "confirm"; dialog: ConfirmationDialogState };

/** What closing the dialog yields: a request to send, or nothing to send. */
export type ConfirmationOutcome =
  | { action: "send"; request: OperationRequestBody }
  | { action: "discard" };

/** Counts the Host's VMs and those Running, from their Power_States in the hall data (Req 4.2). */
export function countHostVms(powerStates: Iterable<PowerState | undefined>): HostVmCounts {
  let total = 0;
  let running = 0;
  for (const state of powerStates) {
    total += 1;
    if (state === "Running") running += 1;
  }
  return { total, running };
}

/**
 * Routes a requested Operation. `hostVmPowerStates` are the Power_States of the VMs that the Host
 * runs, needed for Enter_Maintenance only.
 */
export function requestOperation(
  decl: OperationPublic,
  target: ConfirmationTarget,
  hostVmPowerStates: Iterable<PowerState | undefined> = [],
): OperationRoute {
  if (!decl.disruptive) {
    return { action: "send", request: { operation: decl.name, target: target.key } };
  }
  const isCompute = target.kind === COMPUTE_KINDS.vm || target.kind === COMPUTE_KINDS.host;
  const dialog: ConfirmationDialogState = {
    operation: decl.name,
    targetKey: target.key,
    targetKind: target.kind,
    targetName: target.name,
    location: target.location,
    impactStatement: impactText(decl, target),
    targetState: target.fields[decl.validity.stateField],
    requiresTypedName: decl.requiresTypedName,
    typedName: "",
    stateChanged: false,
    confirmEnabled: false,
  };
  if (isCompute) dialog.targetIdentifier = target.identifier;
  if (target.entity !== undefined) dialog.entityName = target.entity.name;
  if (decl.validity.entityState !== undefined) {
    dialog.entityState = target.entity?.fields[decl.validity.entityState.field];
  }
  if (isEnterMaintenance(decl)) dialog.hostVms = countHostVms(hostVmPowerStates);
  return { action: "confirm", dialog: withGate(dialog) };
}

/** Records the text that the User typed into the name field (Req 4.5). */
export function typeTargetName(
  dialog: ConfirmationDialogState,
  typed: string,
): ConfirmationDialogState {
  return withGate({ ...dialog, typedName: typed });
}

/**
 * Applies the current hall data of the target while the dialog is open. A change of the target's
 * state, or of the entity state that the validity table names, shows the new state, fills the
 * impact statement again, and resets the confirmation (Req 4.7, 4.9). The Enter_Maintenance
 * counts always follow the hall data.
 */
export function onStateChange(
  dialog: ConfirmationDialogState,
  decl: OperationPublic,
  target: ConfirmationTarget,
  hostVmPowerStates?: Iterable<PowerState | undefined>,
): ConfirmationDialogState {
  const next: ConfirmationDialogState = { ...dialog };
  if (hostVmPowerStates !== undefined && dialog.hostVms !== undefined) {
    next.hostVms = countHostVms(hostVmPowerStates);
  }
  const targetState = target.fields[decl.validity.stateField];
  const entityField = decl.validity.entityState?.field;
  const entityState = entityField === undefined ? undefined : target.entity?.fields[entityField];
  const changed =
    !sameValue(targetState, dialog.targetState) ||
    (entityField !== undefined && !sameValue(entityState, dialog.entityState));
  if (!changed) return next;
  next.targetState = targetState;
  if (entityField !== undefined) next.entityState = entityState;
  next.impactStatement = impactText(decl, target);
  next.typedName = "";
  next.stateChanged = !dialog.requiresTypedName;
  return withGate(next);
}

/** The User acknowledges the new state after a reset, which re-arms the confirm control. */
export function acknowledgeStateChange(dialog: ConfirmationDialogState): ConfirmationDialogState {
  return withGate({ ...dialog, stateChanged: false });
}

/**
 * The User activates the confirm control. Gives the request with the recorded confirmation while
 * the control is enabled (Req 4.8), and `undefined` while it is disabled.
 */
export function confirmOperation(dialog: ConfirmationDialogState): ConfirmationOutcome | undefined {
  if (!dialog.confirmEnabled) return undefined;
  return {
    action: "send",
    request: { operation: dialog.operation, target: dialog.targetKey, confirmed: true },
  };
}

/** The User cancels or dismisses the dialog: nothing goes to the Operation_Service (Req 4.4). */
export function cancelConfirmation(_dialog: ConfirmationDialogState): ConfirmationOutcome {
  return { action: "discard" };
}

function withGate(dialog: ConfirmationDialogState): ConfirmationDialogState {
  const typedOk = !dialog.requiresTypedName || dialog.typedName === dialog.targetName;
  return { ...dialog, confirmEnabled: typedOk && !dialog.stateChanged };
}

function isEnterMaintenance(decl: OperationPublic): boolean {
  return (decl.name as string) === COMPUTE_FEATURES.enterMaintenance;
}

function impactText(decl: OperationPublic, target: ConfirmationTarget): string {
  const statement = decl.impactStatement ?? "";
  const parts = parseImpactTemplate(statement);
  if (parts === undefined) return statement;
  return fillImpactTemplate(parts, {
    target: target.fields,
    ...(target.entity !== undefined ? { entity: target.entity.fields } : {}),
    groupEntities: target.groupEntities,
  });
}

function sameValue(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  return a === b;
}
