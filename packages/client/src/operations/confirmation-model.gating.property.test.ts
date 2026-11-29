// Feature: vm-operations, Property 17: Confirmation_Dialog gating
// **Validates: Requirements 4.5, 4.6, 4.7**
import type { FieldScalar } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbConfirmationScenario, targetAfter } from "../../test/support/arb/confirmation.js";
import {
  acknowledgeStateChange,
  cancelConfirmation,
  confirmOperation,
  onStateChange,
  requestOperation,
  typeTargetName,
} from "./confirmation-model.js";

describe("Property 17: Confirmation_Dialog gating", () => {
  it("opens exactly for Disruptive_Operations, gates confirm on the typed name, and resets on state changes", () => {
    fc.assert(
      fc.property(arbConfirmationScenario, (scenario) => {
        const { decl, target } = scenario;
        const route = requestOperation(decl, target);

        // Req 4.6: a non-disruptive Operation goes straight to the Operation_Service.
        if (!decl.disruptive) {
          expect(route).toEqual({
            action: "send",
            request: { operation: decl.name, target: target.key },
          });
          return;
        }
        expect(route.action).toBe("confirm");
        if (route.action !== "confirm") return;

        // The reference model of the gate.
        const entityField = decl.validity.entityState?.field;
        let typed = "";
        let awaitingAck = false;
        let shownState: FieldScalar | undefined = target.fields.state as FieldScalar;
        let shownEntity = target.entity?.fields.powerState as FieldScalar | undefined;
        const expectedEnabled = () =>
          (!decl.requiresTypedName || typed === target.name) && !awaitingAck;

        let dialog = route.dialog;
        expect(dialog.confirmEnabled).toBe(expectedEnabled());

        for (const step of scenario.steps) {
          switch (step.kind) {
            case "type":
              dialog = typeTargetName(dialog, step.text);
              typed = step.text;
              break;
            case "state": {
              const changed =
                step.targetState !== shownState ||
                (entityField !== undefined && step.entityState !== shownEntity);
              dialog = onStateChange(dialog, decl, targetAfter(scenario, step));
              if (changed) {
                // Req 4.7: the new state shows and the confirm control is disabled.
                shownState = step.targetState;
                if (entityField !== undefined) shownEntity = step.entityState;
                typed = "";
                awaitingAck = !decl.requiresTypedName;
                expect(dialog.confirmEnabled).toBe(false);
              }
              expect(dialog.targetState).toBe(shownState);
              if (entityField !== undefined) expect(dialog.entityState).toBe(shownEntity);
              break;
            }
            case "ack":
              dialog = acknowledgeStateChange(dialog);
              awaitingAck = false;
              break;
            case "confirm": {
              const outcome = confirmOperation(dialog);
              if (expectedEnabled()) {
                expect(outcome).toEqual({
                  action: "send",
                  request: { operation: decl.name, target: target.key, confirmed: true },
                });
              } else {
                expect(outcome).toBeUndefined();
              }
              break;
            }
          }
          // Req 4.5, 4.7: the confirm control is enabled exactly as the model says.
          expect(dialog.confirmEnabled).toBe(expectedEnabled());
        }

        // Req 4.4: cancelling never sends anything.
        expect(cancelConfirmation(dialog)).toEqual({ action: "discard" });
      }),
      { numRuns: 200 },
    );
  });
});
