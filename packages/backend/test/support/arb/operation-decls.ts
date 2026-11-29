// Arbitraries of valid Operation declarations (vm-operations tasks.md, task 2.3; Property 21;
// Req 3.17).
//
// `arbFixtureWithOperations` gives a copy of the fixture Extension's declaration whose Operations
// are generated and valid beside the Compute_Extension: each targets an entity kind or a
// Component_Kind of the fixture, names a declared state field, carries a pending value, and is
// assigned to a declared Capability_Set feature, which lists it. An Operation on a Component_Kind
// may name a state of its target's entity and conflict with Operations on that entity's kind; a
// Disruptive_Operation has an impact statement whose placeholders name declared fields. What the
// generator reads about the kinds comes from the two declarations, not from copied names.
import type {
  ExtensionDeclaration,
  FeatureId,
  FieldScalar,
  KindName,
  OperationDecl,
  OperationName,
} from "@rackwalk/contract";
import fc from "fast-check";
import { computeExtension } from "../../../src/extensions/compute.js";
import { fixtureDeclaration } from "../fixture-extension.js";

/** The declarations that the generated fixture Operations are valid beside. */
export const OPERATION_BASE_DECLARATIONS: readonly ExtensionDeclaration[] = [
  computeExtension.declaration,
  fixtureDeclaration,
];

/** What the generator may name for an Operation on one target kind. */
interface TargetInfo {
  readonly kind: KindName;
  readonly fields: readonly string[];
  /** For a Component_Kind: the fields of the entity kinds that it belongs to. */
  readonly entityFields?: readonly string[];
  /** For a Component_Kind: the Operations on the entity kinds that it belongs to. */
  readonly entityOperations?: readonly OperationName[];
}

function targetsOf(declarations: readonly ExtensionDeclaration[]): TargetInfo[] {
  const entities = declarations.flatMap((declaration) => declaration.entityKinds);
  const equipment = declarations.flatMap((declaration) => declaration.equipmentKinds);
  const operations = declarations.flatMap((declaration) => declaration.operations);
  const fieldsOf = (kind: KindName) =>
    entities.find(({ name }) => name === kind)?.fields.map(({ name }) => name) ?? [];

  const targets: TargetInfo[] = fixtureDeclaration.entityKinds.map((kind) => ({
    kind: kind.name,
    fields: kind.fields.map(({ name }) => name),
  }));
  for (const component of fixtureDeclaration.componentKinds) {
    const entityKinds = component.equipmentKinds.flatMap((name) =>
      equipment.filter((decl) => decl.name === name).map(({ entityKind }) => entityKind),
    );
    targets.push({
      kind: component.name,
      fields: component.fields.map(({ name }) => name),
      entityFields: [...new Set(entityKinds.flatMap(fieldsOf))],
      entityOperations: operations
        .filter(({ targetKind }) => entityKinds.includes(targetKind))
        .map(({ name }) => name),
    });
  }
  return targets.filter(({ fields }) => fields.length > 0);
}

const TARGETS = targetsOf(OPERATION_BASE_DECLARATIONS);
const FEATURES: readonly FeatureId[] = fixtureDeclaration.capabilityFeatures.map(({ id }) => id);

/** A finite field scalar. */
export const arbFieldScalar: fc.Arbitrary<FieldScalar> = fc.oneof(
  fc.string({ maxLength: 8 }),
  fc.integer({ min: -1_000, max: 1_000 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.boolean(),
);

const arbText = fc.stringMatching(/^[A-Za-z .,]{0,10}$/);

/** An impact statement whose placeholders name fields of the target and, for a Component, its entity. */
function arbImpactStatement(target: TargetInfo): fc.Arbitrary<string> {
  const placeholders: fc.Arbitrary<string>[] = [
    fc.constantFrom(...target.fields).map((field) => `{target.${field}}`),
    fc.constant("{groupEntities}"),
  ];
  if (target.entityFields !== undefined && target.entityFields.length > 0) {
    placeholders.push(fc.constantFrom(...target.entityFields).map((field) => `{entity.${field}}`));
  }
  return fc
    .array(fc.oneof(arbText, ...placeholders), { maxLength: 5 })
    .map((parts) => parts.join(""));
}

function arbOperation(name: OperationName, target: TargetInfo): fc.Arbitrary<OperationDecl> {
  const entityFields = target.entityFields ?? [];
  const entityOperations = target.entityOperations ?? [];
  const isComponent = target.entityFields !== undefined;
  return fc
    .record({
      stateField: fc.constantFrom(...target.fields),
      validFrom: fc.array(arbFieldScalar, { maxLength: 4 }),
      expectedResult: arbFieldScalar,
      entityState:
        isComponent && entityFields.length > 0
          ? fc.option(
              fc.record({
                field: fc.constantFrom(...entityFields),
                validFrom: fc.array(arbFieldScalar, { maxLength: 3 }),
              }),
              { nil: undefined },
            )
          : fc.constant(undefined),
      conflictsWith:
        isComponent && entityOperations.length > 0
          ? fc.option(fc.subarray([...entityOperations]), { nil: undefined })
          : fc.constant(undefined),
      pendingValue: arbFieldScalar,
      feature: fc.constantFrom(...FEATURES),
      confirmation: fc.option(
        fc.record({ requiresTypedName: fc.boolean(), impactStatement: arbImpactStatement(target) }),
        { nil: undefined },
      ),
    })
    .map((drawn): OperationDecl => {
      const common = {
        name,
        targetKind: target.kind,
        validity: {
          stateField: drawn.stateField,
          validFrom: drawn.validFrom,
          expectedResult: drawn.expectedResult,
          ...(drawn.entityState !== undefined ? { entityState: drawn.entityState } : {}),
        },
        pendingValue: drawn.pendingValue,
        feature: drawn.feature,
        ...(drawn.conflictsWith !== undefined ? { conflictsWith: drawn.conflictsWith } : {}),
      };
      return drawn.confirmation === undefined
        ? { ...common, disruptive: false }
        : { ...common, disruptive: true, ...drawn.confirmation };
    });
}

/**
 * A copy of the fixture's declaration with 1 to `maxOperations` generated valid Operations in
 * place of its own, each listed under the Capability_Set feature it names.
 */
export function arbFixtureWithOperations(maxOperations = 6): fc.Arbitrary<ExtensionDeclaration> {
  return fc
    .array(fc.constantFrom(...TARGETS), { minLength: 1, maxLength: maxOperations })
    .chain((targets) =>
      fc.tuple(
        ...targets.map((target, index) =>
          arbOperation(`Generated_Operation_${index}` as OperationName, target),
        ),
      ),
    )
    .map((operations) => {
      const declaration = structuredClone(fixtureDeclaration);
      declaration.operations = operations;
      declaration.capabilityFeatures = declaration.capabilityFeatures.map((feature) => ({
        ...feature,
        operations: operations
          .filter((operation) => operation.feature === feature.id)
          .map(({ name }) => name),
      }));
      return declaration;
    });
}
