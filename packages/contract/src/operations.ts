// The Operation wire types that the Rackwalk_Backend and the Rackwalk_Client share (vm-operations
// design, Data Models, "Contract wire types"). Every type here is JSON data; compile-time checks at
// the end of this file keep it so.
import type { CapabilitySet } from "./capability.js";
import {
  CAN_SUSPEND_FIELD,
  extraFeaturesOf,
  isForcePowerOff,
  isVmKind,
  needsSuspendable,
} from "./compute-operation-rules.js";
import type { OperationPermission, OperationPublic } from "./extension.js";
import type { FieldScalar, FieldValue, FieldValues } from "./inventory.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type {
  Brand,
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  FeatureId,
  KindName,
  OperationName,
} from "./keys.js";

/** The identifier of one requested Operation: a random UUID. */
export type OperationId = Brand<string, "OperationId">;

/** The Operation_Status. Succeeded, Failed, and Timed_Out are terminal. */
export type OperationStatus = "Submitted" | "In_Progress" | "Succeeded" | "Failed" | "Timed_Out";

/** The Error_Category of an Operation failure (Req 7.3). */
export type ErrorCategory =
  | "Authentication"
  | "Authorization"
  | "Not_Found"
  | "Conflict"
  | "Rate_Limited"
  | "Timeout"
  | "Provider_Error";

/** A Submitted or In_Progress Operation in the hall data of its target's Data_Hall (Req 5.17). */
export interface ActiveOperation {
  id: OperationId;
  operation: OperationName;
  target: EntityKey | ComponentKey;
  /** The submitting User's displayed name. */
  submittedBy: string;
  /** Epoch milliseconds of acceptance. */
  startedAt: number;
}

/** The names that notifications and the list show, captured at acceptance. */
export interface OperationTargetInfo {
  key: EntityKey | ComponentKey;
  kind: KindName;
  name: string;
  /** The name of the entity, for a Component target. */
  entityName?: string;
  connectionId: ConnectionId;
  dataHall: DataHallId;
}

/** One Operation in the submitting Session's list (Req 5.11). */
export interface SessionOperation {
  id: OperationId;
  operation: OperationName;
  target: OperationTargetInfo;
  status: OperationStatus;
  submittedAt: number;
  completedAt?: number;
  /** Present exactly for Failed and Timed_Out (Req 7.3). */
  errorCategory?: ErrorCategory;
  /** The provider error or the Operation_Service message. */
  message?: string;
  /** The provider's request identifier (Req 6.8). */
  requestId?: string;
  /** Whether the provider reported the Operation completed or only accepted (Req 5.19). */
  completion?: "accepted" | "completed";
  /** The latest provider-reported state at Timed_Out (Req 5.10). */
  latestState?: FieldScalar;
}

/** The `type` of the OperationUpdateMessage. */
export const OPERATION_UPDATE_MESSAGE_TYPE = "operation-update";

/**
 * The server-to-client message on the State_Sync WebSocket that carries a status change of one
 * Operation to the submitting Session only (Req 5.22).
 */
export interface OperationUpdateMessage {
  type: typeof OPERATION_UPDATE_MESSAGE_TYPE;
  operation: SessionOperation;
}

/** The body of a request for one Operation (POST `OPERATION_ROUTES.operations`). */
export interface OperationRequestBody {
  operation: OperationName;
  target: EntityKey | ComponentKey;
  /** The recorded User confirmation of a Disruptive_Operation (Req 4.8). */
  confirmed?: true;
}

/** The active Operation that a `blocked` or `conflict` failure names (Req 3.8 to 3.10, 3.21, 3.22). */
export interface BlockingOperation {
  id: OperationId;
  operation: OperationName;
  target: EntityKey | ComponentKey;
  targetName: string;
  submittedBy: string;
}

/** One failed acceptance check of an Operation request (vm-operations Req 3). */
export type OperationCheckFailure =
  | { check: "unsupported" }
  | { check: "cannot-suspend" }
  | { check: "no-cloud-identity" }
  | { check: "unconfirmed" }
  | { check: "invalid-state"; currentState: FieldScalar | null; entityState?: FieldScalar | null }
  | { check: "blocked" | "conflict"; by: BlockingOperation };

/** The 409 body of a rejected Operation request. */
export interface OperationRejection {
  /** Every failed check (design choice 6). */
  failures: OperationCheckFailure[];
  /** One sentence per failure. */
  message: string;
}

/** The body of a permission request (POST `OPERATION_ROUTES.permissions`): 1 to 200 targets. */
export interface PermissionsRequestBody {
  targets: (EntityKey | ComponentKey)[];
}

export interface PermissionsResponse {
  permissions: {
    target: EntityKey | ComponentKey;
    operation: OperationName;
    permission: OperationPermission;
  }[];
}

/** The Session's Operations (GET `OPERATION_ROUTES.operations`, Req 5.23). */
export interface SessionOperationsResponse {
  operations: SessionOperation[];
}

// ---------------------------------------------------------------------------------------------
// The pure decision core that the Rackwalk_Backend and the Rackwalk_Client share
// ---------------------------------------------------------------------------------------------

/**
 * The declaration of the requested Operation as the decision reads it. A backend `OperationDecl`
 * fits, and so does an `OperationPublic`, which carries no `conflictsWith`.
 */
export type DecidableOperation = OperationPublic & { conflictsWith?: readonly OperationName[] };

/** One Submitted or In_Progress Operation of the Cloud_Connection, as the decision reads it. */
export interface ActiveOperationForDecision {
  id: OperationId;
  operation: OperationName;
  target: EntityKey | ComponentKey;
  /** The display name of the target, for the error of a rejected request. */
  targetName: string;
  /** The target's entity, present exactly for a Component target. */
  entityKey?: EntityKey;
  /** The Operations on the entity with which this Component Operation conflicts. */
  conflictsWith?: readonly OperationName[];
  submittedBy: string;
}

export interface DecisionInput {
  request: OperationRequestBody;
  /** The declaration of the requested Operation, or none for an unknown Operation. */
  decl: DecidableOperation | undefined;
  /** The kind of the target. */
  targetKind: KindName;
  /** The target's fields with the pending overlay applied (design choice 4). */
  targetFields: FieldValues;
  /** The target's entity, for a Component target. */
  entityKey?: EntityKey;
  /** The entity's fields with the pending overlay applied, for a Component target. */
  entityFields?: FieldValues;
  capabilitySet: CapabilitySet;
  /** The features to which the declarations assign the target kind. */
  targetKindFeatures: readonly FeatureId[];
  /** Whether the Session holds a Cloud_Identity with valid credentials for the Cloud_Connection. */
  hasCloudIdentity: boolean;
  /** The Submitted and In_Progress Operations of the Cloud_Connection. */
  active: readonly ActiveOperationForDecision[];
}

export type Decision =
  | { outcome: "accept"; preempted: OperationId[] }
  | { outcome: "reject"; rejection: OperationRejection };

/**
 * Whether an Operation is in a Capability_Set for a target kind: the Operation's feature, a
 * feature of the target kind, and the Compute rules' extra features (Req 2.3, 3.7, 3.11, 3.26).
 */
export function operationInCapabilitySet(
  decl: OperationPublic,
  targetKindFeatures: readonly FeatureId[],
  capabilitySet: CapabilitySet,
): boolean {
  return (
    capabilitySet.includes(decl.feature) &&
    targetKindFeatures.some((feature) => capabilitySet.includes(feature)) &&
    extraFeaturesOf(decl.name).every((feature) => capabilitySet.includes(feature))
  );
}

/** The validity check against the overlaid state (Req 3.4, 3.13, 3.19; validity tables). */
export function validFor(
  decl: OperationPublic,
  targetState: FieldValue | undefined,
  entityState: FieldValue | undefined,
): boolean {
  const { validFrom, entityState: entityRequirement } = decl.validity;
  if (!isListed(validFrom, targetState)) return false;
  return entityRequirement === undefined || isListed(entityRequirement.validFrom, entityState);
}

/** Whether the expected result is also a valid-from state, as for Reboot (Req 5.18). */
export function isSelfLoop(decl: OperationPublic): boolean {
  return decl.validity.validFrom.includes(decl.validity.expectedResult);
}

/** All failed acceptance checks of one request, or the Operations that an acceptance preempts. */
export function decideOperationRequest(input: DecisionInput): Decision {
  const { request, decl } = input;
  // An unknown Operation, or one declared for another kind, stops the evaluation (design choice 6).
  if (
    decl === undefined ||
    decl.name !== request.operation ||
    decl.targetKind !== input.targetKind
  ) {
    return reject([{ check: "unsupported" }], request.operation);
  }
  const failures: OperationCheckFailure[] = [];
  if (!operationInCapabilitySet(decl, input.targetKindFeatures, input.capabilitySet)) {
    failures.push({ check: "unsupported" });
  }
  if (!suspendRuleHolds(decl, input.targetFields)) failures.push({ check: "cannot-suspend" });
  if (!input.hasCloudIdentity) failures.push({ check: "no-cloud-identity" });
  if (decl.disruptive && request.confirmed !== true) failures.push({ check: "unconfirmed" });

  const targetState = input.targetFields[decl.validity.stateField];
  const entityField = decl.validity.entityState?.field;
  const entityState = entityField === undefined ? undefined : input.entityFields?.[entityField];
  if (!validFor(decl, targetState, entityState)) {
    failures.push({
      check: "invalid-state",
      currentState: scalarOrNull(targetState),
      ...(entityField === undefined ? {} : { entityState: scalarOrNull(entityState) }),
    });
  }

  const forcePowerOff = isForcePowerOff(decl.name);
  const onVm = isVmKind(input.targetKind);
  for (const active of input.active) {
    if (active.target !== request.target) continue;
    // Req 3.8 and 3.9 on a VM; Req 3.14 on every other target.
    const blocks = !onVm || isForcePowerOff(active.operation) || !forcePowerOff;
    if (blocks) failures.push({ check: "blocked", by: blockingOf(active) });
  }
  if (!forcePowerOff) {
    for (const active of input.active) {
      // Req 3.21: this Component request conflicts with an Operation on its entity.
      const onEntity =
        input.entityKey !== undefined &&
        active.target === input.entityKey &&
        (decl.conflictsWith?.includes(active.operation) ?? false);
      // Req 3.22: an Operation on a Component of this entity conflicts with this entity request.
      const onComponent =
        active.entityKey !== undefined &&
        active.entityKey === request.target &&
        (active.conflictsWith?.includes(decl.name) ?? false);
      if (onEntity || onComponent) failures.push({ check: "conflict", by: blockingOf(active) });
    }
  }

  if (failures.length > 0) return reject(failures, decl.name);
  // Req 3.12 and 3.24: a Force_Power_Off preempts every Operation on the VM and its Components.
  const preempted = forcePowerOff
    ? input.active
        .filter((active) => active.target === request.target || active.entityKey === request.target)
        .map((active) => active.id)
    : [];
  return { outcome: "accept", preempted };
}

/** The offer status of one Operation on one target (Req 2.3, 2.9). */
export type OfferStatus = "offered" | "not-permitted" | "hidden";

export interface OfferInput {
  decl: OperationPublic;
  /** The target's fields as the hall data shows them. */
  targetFields: FieldValues;
  /** The entity's fields, for a Component target. */
  entityFields?: FieldValues;
  capabilitySet: CapabilitySet;
  targetKindFeatures: readonly FeatureId[];
  hasCloudIdentity: boolean;
  /** Absent until the Operation_Permission is determined. */
  permission?: OperationPermission;
}

/**
 * `offered` when the Operation is in the Capability_Set (with the Suspend rule), the Cloud_Identity
 * exists, the permission is Permitted or Unknown, and the Operation is valid (Req 2.3);
 * `not-permitted` when the permission is Refused and the Operation is in the Capability_Set and
 * valid (Req 2.9); `hidden` otherwise. Blocking and confirmation are not part of offering.
 */
export function offerOperation(input: OfferInput): OfferStatus {
  const { decl } = input;
  const entityField = decl.validity.entityState?.field;
  const available =
    operationInCapabilitySet(decl, input.targetKindFeatures, input.capabilitySet) &&
    suspendRuleHolds(decl, input.targetFields) &&
    validFor(
      decl,
      input.targetFields[decl.validity.stateField],
      entityField === undefined ? undefined : input.entityFields?.[entityField],
    );
  if (!available) return "hidden";
  if (input.permission === "Refused") return "not-permitted";
  const permitted = input.permission === "Permitted" || input.permission === "Unknown";
  return permitted && input.hasCloudIdentity ? "offered" : "hidden";
}

function isListed(states: readonly FieldScalar[], state: FieldValue | undefined): boolean {
  return state !== undefined && !Array.isArray(state) && states.includes(state);
}

function suspendRuleHolds(decl: OperationPublic, targetFields: FieldValues): boolean {
  return !needsSuspendable(decl.name) || targetFields[CAN_SUSPEND_FIELD] === true;
}

function scalarOrNull(value: FieldValue | undefined): FieldScalar | null {
  return value === undefined || Array.isArray(value) ? null : value;
}

function blockingOf(active: ActiveOperationForDecision): BlockingOperation {
  return {
    id: active.id,
    operation: active.operation,
    target: active.target,
    targetName: active.targetName,
    submittedBy: active.submittedBy,
  };
}

function reject(failures: OperationCheckFailure[], operation: OperationName): Decision {
  return {
    outcome: "reject",
    rejection: { failures, message: failures.map((f) => sentenceOf(f, operation)).join(" ") },
  };
}

function shown(value: FieldScalar | null | undefined): string {
  return value === null || value === undefined ? "not reported" : String(value);
}

function sentenceOf(failure: OperationCheckFailure, operation: OperationName): string {
  switch (failure.check) {
    case "unsupported":
      return `${operation} is not supported for this target.`;
    case "cannot-suspend":
      return "The VM cannot be suspended.";
    case "no-cloud-identity":
      return "Sign in at the provider to connect a cloud identity for this Cloud_Connection.";
    case "unconfirmed":
      return `${operation} is a Disruptive_Operation and needs a confirmation.`;
    case "invalid-state": {
      const entity =
        "entityState" in failure ? `, and the entity's state is ${shown(failure.entityState)}` : "";
      return `${operation} is not valid: the current state is ${shown(failure.currentState)}${entity}.`;
    }
    case "blocked":
      return `${failure.by.operation} by ${failure.by.submittedBy} is in progress on ${failure.by.targetName}.`;
    case "conflict":
      return `${failure.by.operation} by ${failure.by.submittedBy} on ${failure.by.targetName} conflicts with ${operation}.`;
  }
}

// ---------------------------------------------------------------------------------------------
// The impact statement template (Req 4.1, 4.9; decisions item 31)
// ---------------------------------------------------------------------------------------------

/** The text that stands for a value that the hall data does not report (Req 4.9). */
export const NOT_REPORTED = "not reported";

/**
 * One part of a parsed impact statement: literal text, a field of the target, a field of the
 * target's entity, or the names of the Group_Entities of which the target is a member.
 */
export type ImpactTemplatePart =
  | { kind: "text"; text: string }
  | { kind: "target"; field: string }
  | { kind: "entity"; field: string }
  | { kind: "groupEntities" };

/** The current values from the hall data that fill an impact statement. */
export interface ImpactValues {
  /** The target's fields. */
  target: FieldValues;
  /** The fields of the target's entity, for a Component target. */
  entity?: FieldValues;
  /** The names of the Group_Entities of which the target is a member. */
  groupEntities: readonly string[];
}

const PLACEHOLDER = /\{([^{}]*)\}/g;
const FIELD_PLACEHOLDER = /^(target|entity)\.([^{}]+)$/;

/**
 * Parses an impact template: text and `{target.<field>}`, `{entity.<field>}`, and
 * `{groupEntities}` placeholders. Returns `undefined` for an unknown placeholder or a stray brace.
 * Text parts are never empty and never adjacent.
 */
export function parseImpactTemplate(template: string): ImpactTemplatePart[] | undefined {
  const parts: ImpactTemplatePart[] = [];
  let from = 0;
  const pushText = (text: string): boolean => {
    if (text.includes("{") || text.includes("}")) return false;
    if (text.length > 0) parts.push({ kind: "text", text });
    return true;
  };
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (!pushText(template.slice(from, match.index))) return undefined;
    const body = match[1] ?? "";
    if (body === "groupEntities") {
      parts.push({ kind: "groupEntities" });
    } else {
      const field = FIELD_PLACEHOLDER.exec(body);
      const scope = field?.[1];
      const name = field?.[2];
      if ((scope !== "target" && scope !== "entity") || name === undefined) return undefined;
      parts.push({ kind: scope, field: name });
    }
    from = match.index + match[0].length;
  }
  return pushText(template.slice(from)) ? parts : undefined;
}

/** Writes parsed parts back as template text; the inverse of `parseImpactTemplate`. */
export function printImpactTemplate(parts: readonly ImpactTemplatePart[]): string {
  return parts
    .map((part) => {
      switch (part.kind) {
        case "text":
          return part.text;
        case "groupEntities":
          return "{groupEntities}";
        default:
          return `{${part.kind}.${part.field}}`;
      }
    })
    .join("");
}

/**
 * Fills a parsed template with the current values from the hall data. A field that is absent, a
 * list that is empty, and a target that belongs to no Group_Entity become "not reported" (Req 4.9;
 * decisions item 31). A list value is joined with ", ".
 */
export function fillImpactTemplate(
  parts: readonly ImpactTemplatePart[],
  values: ImpactValues,
): string {
  return parts.map((part) => filledPart(part, values)).join("");
}

function filledPart(part: ImpactTemplatePart, values: ImpactValues): string {
  switch (part.kind) {
    case "text":
      return part.text;
    case "groupEntities":
      return listText(values.groupEntities);
    case "target":
      return valueText(ownField(values.target, part.field));
    case "entity":
      return valueText(ownField(values.entity, part.field));
  }
}

/** The item's own field, so that a name such as `constructor` never reads the prototype. */
function ownField(fields: FieldValues | undefined, field: string): FieldValue | undefined {
  return fields !== undefined && Object.hasOwn(fields, field) ? fields[field] : undefined;
}

function valueText(value: FieldValue | undefined): string {
  if (value === undefined) return NOT_REPORTED;
  return Array.isArray(value) ? listText(value) : String(value);
}

function listText(values: readonly FieldScalar[]): string {
  return values.length === 0 ? NOT_REPORTED : values.map(String).join(", ");
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ActiveOperationIsJson = ExpectTrue<IsJson<ActiveOperation>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type OperationUpdateIsJson = ExpectTrue<IsJson<OperationUpdateMessage>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type OperationRejectionIsJson = ExpectTrue<IsJson<OperationRejection>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type PermissionsResponseIsJson = ExpectTrue<IsJson<PermissionsResponse>>;
