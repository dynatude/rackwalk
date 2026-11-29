// Feature: vm-operations, Property 4: Offered Operations follow the offer rule and agree with the backend
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { offerCaseArb } from "../test/support/arb/offer.js";
import type { FieldScalar, FieldValue } from "./inventory.js";
import type { FeatureId } from "./keys.js";
import { decideOperationRequest, type OfferInput, offerOperation } from "./operations.js";

const HOST_OPERATIONS = ["Enter_Maintenance", "Exit_Maintenance"];

const listed = (states: readonly FieldScalar[], state: FieldValue | undefined): boolean =>
  state !== undefined && !Array.isArray(state) && states.includes(state);

/** The reference model of the offer rule's parts (Req 2.3, 2.9, 3.11, 3.27). */
function model(input: OfferInput) {
  const { decl, capabilitySet: cs } = input;
  const inCapabilitySet =
    cs.includes(decl.feature) &&
    input.targetKindFeatures.some((f) => cs.includes(f)) &&
    (!HOST_OPERATIONS.includes(decl.name) || cs.includes("host-maintenance" as FeatureId));
  const suspendable = decl.name !== "Suspend" || input.targetFields.canSuspend === true;
  const entityReq = decl.validity.entityState;
  const valid =
    listed(decl.validity.validFrom, input.targetFields[decl.validity.stateField]) &&
    (entityReq === undefined || listed(entityReq.validFrom, input.entityFields?.[entityReq.field]));
  return { available: inCapabilitySet && suspendable && valid };
}

describe("Property 4: Offered Operations follow the offer rule and agree with the backend", () => {
  /** **Validates: Requirements 2.3, 2.9** */
  it("offers exactly by the rule, and the backend accepts an offered request but for blocking", () => {
    fc.assert(
      fc.property(offerCaseArb, ({ offer, decision }) => {
        const status = offerOperation(offer);
        const { available } = model(offer);
        const permitted = offer.permission === "Permitted" || offer.permission === "Unknown";

        // A non-suspendable VM's Suspend is hidden even when Refused; undetermined is hidden.
        const expected =
          available && offer.hasCloudIdentity && permitted
            ? "offered"
            : available && offer.permission === "Refused"
              ? "not-permitted"
              : "hidden";
        expect(status).toBe(expected);

        if (status === "offered") {
          const result = decideOperationRequest(decision);
          if (result.outcome === "reject") {
            for (const failure of result.rejection.failures) {
              expect(["blocked", "conflict"]).toContain(failure.check);
            }
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});
