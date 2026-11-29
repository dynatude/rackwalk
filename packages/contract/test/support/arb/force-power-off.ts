// fast-check arbitraries for Force_Power_Off decisions (vm-operations design, Property 2).
import fc from "fast-check";
import type { OperationName } from "../../../src/keys.js";
import type {
  ActiveOperationForDecision,
  DecisionInput,
  OperationId,
} from "../../../src/operations.js";
import { DECISION_TARGETS, decisionInputArb, OPERATION_NAMES } from "./operations.js";

const FORCE_POWER_OFF = "Force_Power_Off" as OperationName;
const EXTENSION_OPERATIONS = [
  "Connect_Interface",
  "Disconnect_Interface",
  "Reset_Port",
  "Restart_Switch",
] as OperationName[];

/** A decision input for a Force_Power_Off request on a VM, with its declaration for the VM kind. */
export const forcePowerOffInputArb: fc.Arbitrary<DecisionInput> = decisionInputArb.filter(
  (input) =>
    input.request.operation === FORCE_POWER_OFF &&
    input.decl !== undefined &&
    input.decl.targetKind === input.targetKind &&
    input.targetKind === "VM",
);

/**
 * Active Extension Operations on the Components of the given VM, each with an id that no
 * `decisionInputArb` active Operation has, and often with a conflict on the VM's Operations.
 */
export function componentOperationsArb(
  vm: DecisionInput["request"]["target"],
): fc.Arbitrary<ActiveOperationForDecision[]> {
  const components = DECISION_TARGETS.filter((t) => t.entityKey === vm);
  if (components.length === 0) return fc.constant([]);
  return fc
    .array(
      fc.record({
        target: fc.constantFrom(...components),
        operation: fc.constantFrom(...EXTENSION_OPERATIONS),
        submittedBy: fc.constantFrom("Ada", "Grace", "Linus"),
        conflictsWith: fc.option(fc.subarray([FORCE_POWER_OFF, ...OPERATION_NAMES])),
      }),
      { minLength: 1, maxLength: 4 },
    )
    .map((items) =>
      items.map((item, index) => ({
        id: `component-op-${index}` as OperationId,
        operation: item.operation,
        target: item.target.key,
        targetName: item.target.name,
        ...(item.target.entityKey === undefined ? {} : { entityKey: item.target.entityKey }),
        ...(item.conflictsWith === null ? {} : { conflictsWith: item.conflictsWith }),
        submittedBy: item.submittedBy,
      })),
    );
}
