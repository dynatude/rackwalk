// fast-check arbitraries for the Operation acceptance decision (vm-operations design, Property 1).
// The universe of targets is small, so that generated active Operations often share a target, an
// entity, or a Component with the request.
import fc from "fast-check";
import type { FieldScalar, FieldValue, FieldValues } from "../../../src/inventory.js";
import type {
  ComponentKey,
  EntityKey,
  FeatureId,
  KindName,
  OperationName,
} from "../../../src/keys.js";
import type {
  ActiveOperationForDecision,
  DecidableOperation,
  DecisionInput,
  OperationId,
} from "../../../src/operations.js";

/** One possible target of a request or of an active Operation. */
export interface DecisionTarget {
  key: EntityKey | ComponentKey;
  kind: KindName;
  name: string;
  /** Present exactly for a Component. */
  entityKey?: EntityKey;
}

const kind = (name: string) => name as KindName;
const entity = (key: string, kindName: string): DecisionTarget => ({
  key: key as EntityKey,
  kind: kind(kindName),
  name: key.slice(4),
});
const component = (key: string, kindName: string, entityKey: string): DecisionTarget => ({
  key: key as ComponentKey,
  kind: kind(kindName),
  name: key.slice(4),
  entityKey: entityKey as EntityKey,
});

export const DECISION_TARGETS: readonly DecisionTarget[] = [
  entity("sim:vm-1", "VM"),
  entity("sim:vm-2", "VM"),
  entity("sim:host-1", "Host"),
  entity("sim:switch-1", "Switch"),
  component("sim:vm-1/nic-0", "Virtual_Interface", "sim:vm-1"),
  component("sim:vm-1/nic-1", "Virtual_Interface", "sim:vm-1"),
  component("sim:vm-2/nic-0", "Virtual_Interface", "sim:vm-2"),
  component("sim:host-1/port-0", "Network_Port", "sim:host-1"),
];

const ALL_KINDS: readonly KindName[] = [...new Set(DECISION_TARGETS.map((t) => t.kind))];
const COMPONENT_KINDS: readonly KindName[] = [
  ...new Set(DECISION_TARGETS.filter((t) => t.entityKey !== undefined).map((t) => t.kind)),
];

/** The Compute Operations with the kind each targets (the Compute_Extension's declarations). */
const COMPUTE_OPERATIONS: Readonly<Record<string, KindName>> = {
  Power_On: kind("VM"),
  Power_Off: kind("VM"),
  Force_Power_Off: kind("VM"),
  Reboot: kind("VM"),
  Suspend: kind("VM"),
  Resume: kind("VM"),
  Enter_Maintenance: kind("Host"),
  Exit_Maintenance: kind("Host"),
};
const EXTENSION_OPERATIONS = [
  "Connect_Interface",
  "Disconnect_Interface",
  "Reset_Port",
  "Restart_Switch",
];
/** A name that no generated declaration has. */
export const UNKNOWN_OPERATION = "Frobnicate" as OperationName;

export const OPERATION_NAMES: readonly OperationName[] = [
  ...Object.keys(COMPUTE_OPERATIONS),
  ...EXTENSION_OPERATIONS,
] as OperationName[];

export const FEATURES: readonly FeatureId[] = [
  ...Object.keys(COMPUTE_OPERATIONS),
  "hosts",
  "vms",
  "host-maintenance",
  "interface-operations",
  "switches",
  "network-interfaces",
] as FeatureId[];

const STATE_FIELDS = ["powerState", "connectionState", "maintenanceMode", "state"];
const FIELD_NAMES = [...STATE_FIELDS, "canSuspend"];
const STATE_VALUES: readonly FieldScalar[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
  "Connected",
  "Disconnected",
  true,
  false,
  "true",
  0,
];

const scalarArb: fc.Arbitrary<FieldScalar> = fc.constantFrom(...STATE_VALUES);
const valueArb: fc.Arbitrary<FieldValue> = fc.oneof(
  { weight: 4, arbitrary: scalarArb },
  { weight: 1, arbitrary: fc.array(scalarArb, { maxLength: 2 }) },
);
const fieldsArb: fc.Arbitrary<FieldValues> = fc.dictionary(
  fc.constantFrom(...FIELD_NAMES),
  valueArb,
  { maxKeys: FIELD_NAMES.length, noNullPrototype: true },
);

/** The fields of an item, often with the named state field set to one of the listed states. */
function fieldsWith(field: string, states: readonly FieldScalar[]): fc.Arbitrary<FieldValues> {
  const listed = states.length > 0 ? fc.constantFrom(...states) : valueArb;
  return fc
    .tuple(fieldsArb, fc.option(listed, { freq: 2 }))
    .map(([fields, state]) => (state === null ? fields : { ...fields, [field]: state }));
}

function declArb(name: OperationName, targetKind: KindName): fc.Arbitrary<DecidableOperation> {
  const onComponent = COMPONENT_KINDS.includes(targetKind);
  return fc
    .record({
      stateField: fc.constantFrom(...STATE_FIELDS),
      validFrom: fc.subarray([...STATE_VALUES], { minLength: 1, maxLength: 4 }),
      expectedResult: scalarArb,
      entityState: onComponent
        ? fc.option(
            fc.record({
              field: fc.constantFrom("powerState", "maintenanceMode"),
              validFrom: fc.subarray([...STATE_VALUES], { minLength: 1, maxLength: 4 }),
            }),
          )
        : fc.constant(null),
      pendingValue: fc.option(scalarArb),
      feature: fc.constantFrom(...FEATURES),
      disruptive: fc.boolean(),
      requiresTypedName: fc.boolean(),
      conflictsWith: onComponent ? fc.option(fc.subarray([...OPERATION_NAMES])) : fc.constant(null),
    })
    .map((r) => {
      const common = {
        name,
        targetKind,
        validity: {
          stateField: r.stateField,
          validFrom: r.validFrom,
          expectedResult: r.expectedResult,
          ...(r.entityState === null ? {} : { entityState: r.entityState }),
        },
        ...(r.pendingValue === null ? {} : { pendingValue: r.pendingValue }),
        feature: r.feature,
        ...(r.conflictsWith === null ? {} : { conflictsWith: r.conflictsWith }),
      };
      return r.disruptive
        ? {
            ...common,
            disruptive: true as const,
            requiresTypedName: r.requiresTypedName,
            impactStatement: "Stops the workload.",
          }
        : { ...common, disruptive: false as const };
    });
}

function targetArb(declKind: KindName | undefined): fc.Arbitrary<DecisionTarget> {
  const any = fc.constantFrom(...DECISION_TARGETS);
  const matching = DECISION_TARGETS.filter((t) => t.kind === declKind);
  if (matching.length === 0) return any;
  return fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...matching) },
    { weight: 1, arbitrary: any },
  );
}

const activesArb: fc.Arbitrary<ActiveOperationForDecision[]> = fc
  .array(
    fc.record({
      target: fc.constantFrom(...DECISION_TARGETS),
      operation: fc.constantFrom(...OPERATION_NAMES),
      submittedBy: fc.constantFrom("Ada", "Grace", "Linus"),
      conflictsWith: fc.option(fc.subarray([...OPERATION_NAMES])),
    }),
    { maxLength: 4 },
  )
  .map((items) =>
    items.map((item, index) => ({
      id: `op-${index}` as OperationId,
      operation: item.operation,
      target: item.target.key,
      targetName: item.target.name,
      ...(item.target.entityKey === undefined ? {} : { entityKey: item.target.entityKey }),
      ...(item.target.entityKey === undefined || item.conflictsWith === null
        ? {}
        : { conflictsWith: item.conflictsWith }),
      submittedBy: item.submittedBy,
    })),
  );

/**
 * A request with its declaration (none for an unknown Operation, and possibly one for another
 * kind than the target's), the overlaid target and entity fields, the Capability_Set, the target
 * kind's features, the Cloud_Identity, the confirmation, and the active Operations.
 */
export const decisionInputArb: fc.Arbitrary<DecisionInput> = fc
  .constantFrom(...OPERATION_NAMES, UNKNOWN_OPERATION)
  .chain((operation) => {
    const computeKind = COMPUTE_OPERATIONS[operation];
    const declKind: fc.Arbitrary<KindName | undefined> =
      operation === UNKNOWN_OPERATION
        ? fc.constant(undefined)
        : computeKind !== undefined
          ? fc.constant(computeKind)
          : fc.constantFrom(...ALL_KINDS);
    return declKind.chain((k) =>
      fc.record({
        operation: fc.constant(operation),
        decl: k === undefined ? fc.constant(undefined) : declArb(operation, k),
        target: targetArb(k),
      }),
    );
  })
  .chain(({ operation, decl, target }) =>
    fc
      .record({
        targetFields: fieldsWith(
          decl?.validity.stateField ?? "state",
          decl?.validity.validFrom ?? [],
        ),
        entityFields: fieldsWith(
          decl?.validity.entityState?.field ?? "powerState",
          decl?.validity.entityState?.validFrom ?? [],
        ),
        capabilitySet: fc.subarray([...FEATURES]),
        targetKindFeatures: fc.subarray([...FEATURES], { minLength: 1, maxLength: 3 }),
        fullCapability: fc.boolean(),
        hasCloudIdentity: fc.oneof(
          { weight: 4, arbitrary: fc.constant(true) },
          { weight: 1, arbitrary: fc.constant(false) },
        ),
        confirmed: fc.oneof(
          { weight: 4, arbitrary: fc.constant(true) },
          { weight: 1, arbitrary: fc.constant(false) },
        ),
        active: fc.oneof(fc.constant([]), activesArb),
      })
      .map((r): DecisionInput => {
        // Often grant everything the declaration needs, so that accepting decisions are common.
        const granted: FeatureId[] =
          r.fullCapability && decl !== undefined
            ? [decl.feature, ...r.targetKindFeatures, "host-maintenance" as FeatureId]
            : [];
        return {
          request: {
            operation,
            target: target.key,
            ...(r.confirmed ? { confirmed: true as const } : {}),
          },
          decl,
          targetKind: target.kind,
          targetFields: r.targetFields,
          ...(target.entityKey === undefined
            ? {}
            : { entityKey: target.entityKey, entityFields: r.entityFields }),
          capabilitySet: [...new Set([...r.capabilitySet, ...granted])],
          targetKindFeatures: r.targetKindFeatures,
          hasCloudIdentity: r.hasCloudIdentity,
          active: r.active,
        };
      }),
  );
