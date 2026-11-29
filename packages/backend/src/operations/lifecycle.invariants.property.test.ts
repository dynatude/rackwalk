// Feature: vm-operations, Property 5: Operation_Status lifecycle invariants
//
// For any Operation record and any sequence of lifecycle events, every status change of
// `operationReduce` is Submitted→In_Progress, Submitted→Failed, or In_Progress→Succeeded, Failed,
// or Timed_Out; a terminal record is returned unchanged; a record has exactly one Error_Category
// when Failed or Timed_Out, the Timeout category when Timed_Out, and none otherwise.
//
// **Validates: Requirements 5.3, 7.2, 7.3**
import type { OperationStatus } from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbLifecycleCase, LIFECYCLE_T0 } from "../../test/support/arb/lifecycle-invariants.js";
import { isTerminal, type OperationRecord, operationReduce } from "./lifecycle.js";

const ALLOWED_CHANGES: ReadonlySet<string> = new Set([
  "Submitted->In_Progress",
  "Submitted->Failed",
  "In_Progress->Succeeded",
  "In_Progress->Failed",
  "In_Progress->Timed_Out",
]);

function expectErrorCategoryInvariant(record: OperationRecord): void {
  const status: OperationStatus = record.status;
  if (status === "Timed_Out") {
    expect(record.errorCategory).toBe("Timeout");
  } else if (status === "Failed") {
    expect(record.errorCategory).toBeDefined();
  } else {
    expect("errorCategory" in record).toBe(false);
  }
}

describe("Property 5: Operation_Status lifecycle invariants", () => {
  it("changes status only along the allowed edges, keeps terminal records, and sets one Error_Category exactly for Failed and Timed_Out", () => {
    fc.assert(
      fc.property(arbLifecycleCase, ({ record, events }) => {
        let current = record;
        expectErrorCategoryInvariant(current);
        events.forEach((event, index) => {
          const next = operationReduce(current, event, LIFECYCLE_T0 + 10 + index);
          if (isTerminal(current.status)) {
            expect(next).toBe(current);
          } else if (next.status !== current.status) {
            expect(ALLOWED_CHANGES.has(`${current.status}->${next.status}`)).toBe(true);
          }
          expectErrorCategoryInvariant(next);
          current = next;
        });
      }),
      { numRuns: 200 },
    );
  });
});
