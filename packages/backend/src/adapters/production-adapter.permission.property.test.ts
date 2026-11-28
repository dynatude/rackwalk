// Feature: administration, Property 17: The permission check is Permitted only when every request
// is permitted.
// For all sets of per-request permission answers for one Operation on one target, the aggregate
// Operation_Permission is Permitted exactly when every request is permitted, Refused when at least
// one request is refused, and Unknown when no request is refused and at least one gives no answer
// or no check is made.
//
// **Validates: Requirements 2.10, 2.23**
//
// Each case draws the answers of one permission check from `arbPermissionAnswers`: one
// Operation_Permission per request, an empty list for a check that covers no request, or
// `undefined` where no check is made. Both of the last two are no check of any request, so the
// aggregate is Unknown. The answers are also shuffled, because the aggregate does not depend on the
// order in which the requests are answered.
import type { OperationPermission } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbPermissionAnswers } from "../../test/support/arb/provider.js";
import { aggregatePermission } from "./production-adapter.js";

/** The aggregate that Property 17 states, written from the property text. */
function expectedPermission(
  answers: readonly OperationPermission[] | undefined,
): OperationPermission {
  if (answers === undefined || answers.length === 0) {
    return "Unknown";
  }
  if (answers.some((answer) => answer === "Refused")) {
    return "Refused";
  }
  if (answers.some((answer) => answer === "Unknown")) {
    return "Unknown";
  }
  return "Permitted";
}

describe("Property 17: the permission check is Permitted only when every request is permitted", () => {
  it("aggregates the per-request answers as the property states", () => {
    fc.assert(
      fc.property(arbPermissionAnswers(), (answers) => {
        const aggregate = aggregatePermission(answers);
        expect(aggregate).toBe(expectedPermission(answers));

        const checked = answers !== undefined && answers.length > 0;
        const everyPermitted = checked && answers.every((answer) => answer === "Permitted");
        expect(aggregate === "Permitted").toBe(everyPermitted);
        expect(aggregate === "Refused").toBe(answers?.includes("Refused") ?? false);
      }),
      { numRuns: 200 },
    );
  });

  it("does not depend on the order of the answers", () => {
    const arbAnswersAndOrder = arbPermissionAnswers().chain((answers) =>
      fc.tuple(
        fc.constant(answers),
        answers === undefined
          ? fc.constant(undefined)
          : fc.shuffledSubarray([...answers], {
              minLength: answers.length,
              maxLength: answers.length,
            }),
      ),
    );
    fc.assert(
      fc.property(arbAnswersAndOrder, ([answers, shuffled]) => {
        expect(aggregatePermission(shuffled)).toBe(aggregatePermission(answers));
      }),
      { numRuns: 100 },
    );
  });
});
