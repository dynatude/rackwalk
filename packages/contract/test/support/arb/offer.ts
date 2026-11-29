// fast-check arbitraries for offering Operations (vm-operations design, Property 4). Each case
// pairs an `OfferInput` with the `DecisionInput` of the same request, confirmed, so that the
// offer can be compared with the backend's acceptance decision.
import fc from "fast-check";
import type { OperationPermission } from "../../../src/extension.js";
import type { DecidableOperation, DecisionInput, OfferInput } from "../../../src/operations.js";
import { decisionInputArb } from "./operations.js";

export interface OfferCase {
  offer: OfferInput;
  /** The same request as `offer`, with `confirmed` set. */
  decision: DecisionInput & { decl: DecidableOperation };
}

/** The Operation_Permission: absent until determined, or one of the provider's answers. */
export const permissionArb: fc.Arbitrary<OperationPermission | undefined> = fc.option(
  fc.constantFrom<OperationPermission>("Permitted", "Refused", "Unknown"),
  { nil: undefined, freq: 4 },
);

export const offerCaseArb: fc.Arbitrary<OfferCase> = fc
  .tuple(
    // Offering always has the declaration of the target's kind.
    decisionInputArb.filter(
      (input): input is DecisionInput & { decl: DecidableOperation } =>
        input.decl !== undefined && input.decl.targetKind === input.targetKind,
    ),
    permissionArb,
  )
  .map(([input, permission]): OfferCase => {
    const decision = { ...input, request: { ...input.request, confirmed: true as const } };
    const offer: OfferInput = {
      decl: input.decl,
      targetFields: input.targetFields,
      ...(input.entityFields === undefined ? {} : { entityFields: input.entityFields }),
      capabilitySet: input.capabilitySet,
      targetKindFeatures: input.targetKindFeatures,
      hasCloudIdentity: input.hasCloudIdentity,
      ...(permission === undefined ? {} : { permission }),
    };
    return { offer, decision };
  });
