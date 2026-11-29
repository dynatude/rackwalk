// Feature: vm-operations, Property 1: Acceptance decision matches the reference model
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decisionInputArb } from "../test/support/arb/operations.js";
import type { FieldScalar, FieldValue } from "./inventory.js";
import {
  type ActiveOperationForDecision,
  type Decision,
  type DecisionInput,
  decideOperationRequest,
  type OperationCheckFailure,
} from "./operations.js";

// A direct restatement of the acceptance checks of vm-operations Req 3, 4.8, and 6.2, in the order
// of the design's decision table. It uses no helper of the implementation.

const scalar = (value: FieldValue | undefined): FieldScalar | null =>
  value === undefined || Array.isArray(value) ? null : value;

const listed = (states: readonly FieldScalar[], value: FieldValue | undefined): boolean => {
  const state = scalar(value);
  return state !== null && states.includes(state);
};

const by = (active: ActiveOperationForDecision) => ({
  id: active.id,
  operation: active.operation,
  target: active.target,
  targetName: active.targetName,
  submittedBy: active.submittedBy,
});

function referenceDecision(input: DecisionInput): Decision["outcome"] | OperationCheckFailure[] {
  const { request, decl } = input;
  // An unknown Operation, or one not declared for the target's kind, is only unsupported.
  if (decl === undefined || decl.targetKind !== input.targetKind) return [{ check: "unsupported" }];

  const failures: OperationCheckFailure[] = [];
  const has = (feature: string) => input.capabilitySet.some((f) => f === feature);
  const hostOperation = decl.name === "Enter_Maintenance" || decl.name === "Exit_Maintenance";
  // Req 3.7, 3.26: the Operation's feature and a feature of the target kind; Req 3.11.
  const supported =
    has(decl.feature) &&
    input.targetKindFeatures.some(has) &&
    (!hostOperation || has("host-maintenance"));
  if (!supported) failures.push({ check: "unsupported" });
  // Req 3.27
  if (decl.name === "Suspend" && input.targetFields.canSuspend !== true) {
    failures.push({ check: "cannot-suspend" });
  }
  // Req 6.2
  if (!input.hasCloudIdentity) failures.push({ check: "no-cloud-identity" });
  // Req 4.8
  if (decl.disruptive && request.confirmed !== true) failures.push({ check: "unconfirmed" });
  // Req 3.4, 3.13, 3.19
  const { stateField, validFrom, entityState } = decl.validity;
  const targetValue = input.targetFields[stateField];
  const entityValue =
    entityState === undefined ? undefined : input.entityFields?.[entityState.field];
  const valid =
    listed(validFrom, targetValue) &&
    (entityState === undefined || listed(entityState.validFrom, entityValue));
  if (!valid) {
    failures.push(
      entityState === undefined
        ? { check: "invalid-state", currentState: scalar(targetValue) }
        : {
            check: "invalid-state",
            currentState: scalar(targetValue),
            entityState: scalar(entityValue),
          },
    );
  }

  const force = decl.name === "Force_Power_Off";
  const onVm = input.targetKind === "VM";
  // Req 3.8, 3.9 on a VM: an active Force_Power_Off blocks everything, any other active
  // Operation blocks everything but Force_Power_Off. Req 3.14: on any other target, all block.
  for (const active of input.active) {
    if (active.target !== request.target) continue;
    if (!onVm || active.operation === "Force_Power_Off" || !force) {
      failures.push({ check: "blocked", by: by(active) });
    }
  }
  // Req 3.21, 3.22; Req 3.23: Force_Power_Off is never in conflict with Component Operations.
  if (!force) {
    for (const active of input.active) {
      const componentRequestConflicts =
        input.entityKey !== undefined &&
        active.target === input.entityKey &&
        (decl.conflictsWith ?? []).includes(active.operation);
      const entityRequestConflicts =
        active.entityKey === request.target && (active.conflictsWith ?? []).includes(decl.name);
      if (componentRequestConflicts || entityRequestConflicts) {
        failures.push({ check: "conflict", by: by(active) });
      }
    }
  }
  return failures.length === 0 ? "accept" : failures;
}

function referencePreempted(input: DecisionInput): string[] {
  // Req 3.12, 3.24: an accepted Force_Power_Off preempts everything on the VM and its Components.
  if (input.request.operation !== "Force_Power_Off") return [];
  return input.active
    .filter((a) => a.target === input.request.target || a.entityKey === input.request.target)
    .map((a) => a.id);
}

describe("decideOperationRequest", () => {
  it("accepts exactly when the reference model finds no failed check, and rejects with exactly the failed checks", () => {
    // **Validates: Requirements 3.1, 3.4, 3.5, 3.7, 3.8, 3.9, 3.11, 3.13, 3.14, 3.15, 3.18, 3.19, 3.20, 3.21, 3.22, 3.26, 3.27, 4.8, 6.2**
    const seen = { accept: 0, reject: 0 };
    fc.assert(
      fc.property(decisionInputArb, (input) => {
        const decision = decideOperationRequest(input);
        const expected = referenceDecision(input);
        seen[decision.outcome] += 1;
        if (expected === "accept") {
          expect(decision).toEqual({ outcome: "accept", preempted: referencePreempted(input) });
        } else {
          expect(decision.outcome).toBe("reject");
          if (decision.outcome === "reject") {
            expect(decision.rejection.failures).toEqual(expected);
            expect(decision.rejection.message.length).toBeGreaterThan(0);
          }
        }
      }),
      { numRuns: 300 },
    );
    // The generator reaches both outcomes, so the property is not vacuous.
    expect(seen.accept).toBeGreaterThan(0);
    expect(seen.reject).toBeGreaterThan(0);
  });
});
