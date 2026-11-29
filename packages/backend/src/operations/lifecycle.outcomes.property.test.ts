// Feature: vm-operations, Property 6: Lifecycle outcomes match the events
//
// For any record and event: `acknowledged` and `no-response` move a Submitted record to
// In_Progress; `failed` gives Failed with the event's category and message; `observed` of the
// expected state gives Succeeded for an In_Progress record that is no self-loop and changes nothing
// else; `completion` gives Succeeded for an In_Progress self-loop record; `not-found` gives Failed
// with Not_Found; `preempted` gives Failed with Conflict and a message naming Force_Power_Off and
// its submitter; and no event other than those listed leads to a terminal status.
//
// **Validates: Requirements 3.12, 5.4, 5.6, 5.13, 5.14, 5.18, 7.1, 7.4**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbAcknowledged,
  arbActiveRecord,
  arbCompletion,
  arbFailed,
  arbListedEvent,
  arbPreempted,
  arbTime,
} from "../../test/support/arb/lifecycle.js";
import { isTerminal, NOT_FOUND_MESSAGE, operationReduce } from "./lifecycle.js";

const RUNS = { numRuns: 200 };

describe("Feature: vm-operations, Property 6: Lifecycle outcomes match the events", () => {
  it("acknowledged and no-response move a Submitted record to In_Progress (Req 5.13)", () => {
    fc.assert(
      fc.property(
        arbActiveRecord({ status: "Submitted" }),
        fc.oneof(arbAcknowledged(), fc.constant({ kind: "no-response" as const })),
        arbTime(),
        (record, event, now) => {
          const next = operationReduce(record, event, now);
          expect(next.status).toBe("In_Progress");
          expect(next.inProgressSince).toBe(now);
          expect(next.errorCategory).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("failed gives Failed with the event's category and message (Req 5.6, 5.14, 7.1)", () => {
    fc.assert(
      fc.property(arbActiveRecord(), arbFailed(), arbTime(), (record, event, now) => {
        const next = operationReduce(record, event, now);
        expect(next.status).toBe("Failed");
        expect(next.errorCategory).toBe(event.category);
        expect(next.message).toBe(event.message);
        expect(next.completedAt).toBe(now);
      }),
      RUNS,
    );
  });

  it("observed of the expected state succeeds a non-self-loop In_Progress record and changes nothing else (Req 5.4)", () => {
    fc.assert(
      fc.property(
        arbActiveRecord({ status: "In_Progress", selfLoop: false }),
        arbTime(),
        (record, now) => {
          const next = operationReduce(record, { kind: "observed", state: record.expected }, now);
          expect(next).toEqual({ ...record, status: "Succeeded", completedAt: now });
        },
      ),
      RUNS,
    );
  });

  it("completion succeeds an In_Progress self-loop record (Req 5.18)", () => {
    fc.assert(
      fc.property(
        arbActiveRecord({ status: "In_Progress", selfLoop: true }),
        arbCompletion(),
        arbTime(),
        (record, event, now) => {
          const next = operationReduce(record, event, now);
          expect(next.status).toBe("Succeeded");
          expect(next.completedAt).toBe(now);
          expect(next.completion).toBe(event.completion);
          expect(next.errorCategory).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("not-found gives Failed with Not_Found (Req 7.4)", () => {
    fc.assert(
      fc.property(arbActiveRecord(), arbTime(), (record, now) => {
        const next = operationReduce(record, { kind: "not-found" }, now);
        expect(next.status).toBe("Failed");
        expect(next.errorCategory).toBe("Not_Found");
        expect(next.message).toBe(NOT_FOUND_MESSAGE);
      }),
      RUNS,
    );
  });

  it("preempted gives Failed with Conflict, naming Force_Power_Off and its submitter (Req 3.12)", () => {
    fc.assert(
      fc.property(arbActiveRecord(), arbPreempted(), arbTime(), (record, event, now) => {
        const next = operationReduce(record, event, now);
        expect(next.status).toBe("Failed");
        expect(next.errorCategory).toBe("Conflict");
        expect(next.message).toContain("Force_Power_Off");
        expect(next.message).toContain(event.by.submittedBy);
      }),
      RUNS,
    );
  });

  it("no other listed event leads to a terminal status", () => {
    fc.assert(
      fc.property(arbActiveRecord(), arbListedEvent(), arbTime(), (record, event, now) => {
        const inProgress = record.status === "In_Progress";
        const terminating =
          event.kind === "failed" ||
          event.kind === "not-found" ||
          event.kind === "preempted" ||
          (event.kind === "observed" &&
            inProgress &&
            !record.selfLoop &&
            event.state === record.expected) ||
          (event.kind === "completion" && inProgress && record.selfLoop);
        expect(isTerminal(operationReduce(record, event, now).status)).toBe(terminating);
      }),
      RUNS,
    );
  });
});
