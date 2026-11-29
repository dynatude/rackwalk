// Feature: vm-operations, Property 2: Force_Power_Off ignores Component Operations and preempts everything on the VM
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  componentOperationsArb,
  forcePowerOffInputArb,
} from "../test/support/arb/force-power-off.js";
import { type ActiveOperationForDecision, decideOperationRequest } from "./operations.js";

describe("Property 2: Force_Power_Off ignores Component Operations and preempts everything on the VM", () => {
  /** **Validates: Requirements 3.8, 3.12, 3.23, 3.24** */
  it("decides alike with or without Component Operations and preempts the VM's Operations", () => {
    let accepted = 0;
    fc.assert(
      fc.property(
        forcePowerOffInputArb.chain((input) =>
          fc.tuple(
            fc.constant(input),
            componentOperationsArb(input.request.target),
            fc.integer({ min: 0, max: input.active.length }),
          ),
        ),
        ([input, componentOps, at]) => {
          const vm = input.request.target;
          const onComponent = (a: ActiveOperationForDecision) => a.entityKey === vm;
          const without = input.active.filter((a) => !onComponent(a));
          const withAdded = [
            ...input.active.slice(0, at),
            ...componentOps,
            ...input.active.slice(at),
          ];

          const base = decideOperationRequest({ ...input, active: without });
          for (const active of [input.active, withAdded]) {
            const decision = decideOperationRequest({ ...input, active });
            expect(decision.outcome).toBe(base.outcome);
            if (decision.outcome === "reject" && base.outcome === "reject") {
              expect(decision.rejection).toEqual(base.rejection);
            }
            if (decision.outcome === "accept") {
              const expected = active
                .filter((a) => a.target === vm || a.entityKey === vm)
                .map((a) => a.id);
              expect(decision.preempted).toEqual(expected);
            }
          }
          if (base.outcome === "accept") accepted += 1;
        },
      ),
      { numRuns: 200 },
    );
    // Guard against a vacuous run: some generated requests are accepted.
    expect(accepted).toBeGreaterThan(0);
  });
});
