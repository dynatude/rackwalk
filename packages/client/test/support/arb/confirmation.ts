// fast-check arbitraries for the Confirmation_Dialog model (vm-operations tasks.md, task 9.7;
// design.md, Property 17).
//
// `arbConfirmationScenario` draws one Operation declaration, one target, and a sequence of User
// and hall-data steps on an open dialog: typed strings, state changes of the target (and of the
// target's entity, where the validity table names an entity state), acknowledgements of a changed
// state, and attempts to confirm. Typed strings cluster around the target name (exact, case
// changed, padded, cut short, empty), and state values come from small pools, so exact matches and
// "changes" to the same value come up often.
import type {
  ComponentKey,
  EntityKey,
  FeatureId,
  FieldScalar,
  KindName,
  OperationName,
  OperationPublic,
} from "@rackwalk/contract";
import { COMPUTE_FEATURES, COMPUTE_KINDS } from "@rackwalk/contract";
import fc from "fast-check";
import type { ConfirmationTarget } from "../../../src/operations/confirmation-model.js";

export type ConfirmationStep =
  | { readonly kind: "type"; readonly text: string }
  | {
      readonly kind: "state";
      readonly targetState: FieldScalar;
      readonly entityState: FieldScalar;
      /** A field that the validity table does not name; changing it alone resets nothing. */
      readonly unrelated: string;
    }
  | { readonly kind: "ack" }
  | { readonly kind: "confirm" };

export interface ConfirmationScenario {
  readonly decl: OperationPublic;
  readonly target: ConfirmationTarget;
  readonly steps: readonly ConfirmationStep[];
}

const VIRTUAL_INTERFACE = "Virtual_Interface" as KindName;
const TARGET_STATES: readonly FieldScalar[] = ["Running", "Stopped", "Pending", true, false];
const ENTITY_STATES: readonly FieldScalar[] = ["Running", "Stopped", "Suspended"];
const LOCATION = { dataHall: "eu-west-1", row: "Row 1", rack: "Rack 3", rackSlots: [5] };

/** Strings near `name`, and some unrelated ones. */
export function arbTypedText(name: string): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: 4, arbitrary: fc.constant(name) },
    fc.constant(name.toUpperCase()),
    fc.constant(name.toLowerCase()),
    fc.constant(`${name} `),
    fc.constant(` ${name}`),
    fc.constant(name.slice(0, -1)),
    fc.constant(""),
    fc.string({ maxLength: 12 }),
  );
}

interface DeclShape {
  disruptive: boolean;
  requiresTypedName: boolean;
  componentTarget: boolean;
  withEntityState: boolean;
}

function buildDecl(shape: DeclShape): OperationPublic {
  const common = {
    name: "Test_Operation" as OperationName,
    targetKind: shape.componentTarget ? VIRTUAL_INTERFACE : COMPUTE_KINDS.vm,
    validity: {
      stateField: "state",
      validFrom: ["Running"] as FieldScalar[],
      expectedResult: "Stopped" as FieldScalar,
      ...(shape.componentTarget && shape.withEntityState
        ? { entityState: { field: "powerState", validFrom: ["Running"] as FieldScalar[] } }
        : {}),
    },
    feature: (shape.componentTarget
      ? "network-interfaces"
      : COMPUTE_FEATURES.powerOff) as FeatureId,
  };
  return shape.disruptive
    ? {
        ...common,
        disruptive: true,
        requiresTypedName: shape.requiresTypedName,
        impactStatement: "The target stops passing traffic.",
      }
    : { ...common, disruptive: false };
}

function buildTarget(
  componentTarget: boolean,
  name: string,
  state: FieldScalar,
  entityState: FieldScalar,
): ConfirmationTarget {
  return {
    key: (componentTarget ? "c1:vif:eni-1" : "c1:vm:i-1") as EntityKey | ComponentKey,
    kind: componentTarget ? VIRTUAL_INTERFACE : COMPUTE_KINDS.vm,
    name,
    identifier: "i-1",
    fields: { state, other: "a" },
    ...(componentTarget ? { entity: { name: "web-01", fields: { powerState: entityState } } } : {}),
    groupEntities: [],
    location: LOCATION,
  };
}

/** The target as the hall data shows it after one `state` step. */
export function targetAfter(
  scenario: ConfirmationScenario,
  step: Extract<ConfirmationStep, { kind: "state" }>,
): ConfirmationTarget {
  const base = scenario.target;
  return {
    ...base,
    fields: { state: step.targetState, other: step.unrelated },
    ...(base.entity !== undefined
      ? { entity: { name: base.entity.name, fields: { powerState: step.entityState } } }
      : {}),
  };
}

export const arbConfirmationScenario: fc.Arbitrary<ConfirmationScenario> = fc
  .record({
    disruptive: fc.boolean(),
    requiresTypedName: fc.boolean(),
    componentTarget: fc.boolean(),
    withEntityState: fc.boolean(),
    name: fc.string({ minLength: 1, maxLength: 12 }),
    state: fc.constantFrom(...TARGET_STATES),
    entityState: fc.constantFrom(...ENTITY_STATES),
  })
  .chain((shape) => {
    const step: fc.Arbitrary<ConfirmationStep> = fc.oneof(
      {
        weight: 3,
        arbitrary: arbTypedText(shape.name).map((text) => ({ kind: "type", text }) as const),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("state" as const),
          targetState: fc.constantFrom(...TARGET_STATES),
          entityState: fc.constantFrom(...ENTITY_STATES),
          unrelated: fc.constantFrom("a", "b"),
        }),
      },
      { weight: 1, arbitrary: fc.constant({ kind: "ack" } as const) },
      { weight: 2, arbitrary: fc.constant({ kind: "confirm" } as const) },
    );
    return fc.array(step, { maxLength: 25 }).map((steps) => ({
      decl: buildDecl(shape),
      target: buildTarget(shape.componentTarget, shape.name, shape.state, shape.entityState),
      steps,
    }));
  });
