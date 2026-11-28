// Feature: access-and-audit, Property 13: The audit output is append-only and ordered.
// For all sequences of audit writes against a memory output, the output holds exactly one line per
// accepted write, in the order the writes were made, each a well-formed JSON object terminated by a
// newline; a write resolves as accepted only after the output has taken its line and as failed when
// the output rejects it; and no operation changes or removes a line already written.
//
// **Validates: Requirements 4.6, 4.7, 4.8**
//
// A run is a sequence of batches. The writes of one batch are made at once, without waiting, and
// the run waits for them before the next batch, so both concurrent and one-by-one writes occur.
// The clock moves between batches. The output is a MemoryAuditOutput whose appends follow a
// generated plan, indexed by the append attempt: some appends are rejected with a generated error
// code (through `rejectNextWrites`), and each append first waits for a generated number of
// microtasks or one macrotask, so that an AuditLog that did not queue its writes, or that reported
// a write before the output took it, would be caught. The identifiers come from a generated list of
// UUIDs, so the line that each write must produce is known in advance from `buildAuditEntry`. The
// run ends with `close`, after which a further write must fail and leave the lines unchanged.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arbAuditEvent } from "../../test/support/arb/audit-events.js";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { type AuditEvent, auditEntryId, auditLine, buildAuditEntry } from "./audit-entry.js";
import {
  AUDIT_LOG_ERROR_CODES,
  type AuditLogProblem,
  type AuditWriteResult,
  createAuditLog,
} from "./audit-log.js";

// ---------------------------------------------------------------------------------------------
// The planned output
// ---------------------------------------------------------------------------------------------

/** How long an append waits before it reaches the memory output: microtasks, or one macrotask. */
type Delay = 0 | 1 | 2 | "macrotask";

/** What the output does with one append attempt. */
interface AppendPlan {
  /** The error code with which the output rejects the append, or undefined to accept it. */
  readonly rejection: string | undefined;
  readonly delay: Delay;
}

async function pause(delay: Delay): Promise<void> {
  if (delay === "macrotask") {
    await new Promise<void>((resolve) => setImmediate(resolve));
    return;
  }
  for (let index = 0; index < delay; index += 1) {
    await Promise.resolve();
  }
}

/** A MemoryAuditOutput whose n-th append attempt follows the n-th entry of a plan. */
class PlannedAuditOutput extends MemoryAuditOutput {
  readonly #plan: readonly AppendPlan[];

  constructor(plan: readonly AppendPlan[]) {
    super();
    this.#plan = plan;
  }

  override async append(line: string): Promise<void> {
    const step = this.#plan[this.attempts];
    await pause(step?.delay ?? 0);
    if (step?.rejection !== undefined) {
      this.rejectNextWrites(1, step.rejection);
    }
    return super.append(line);
  }
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

interface PlannedWrite {
  readonly event: AuditEvent;
  readonly plan: AppendPlan;
}

interface Batch {
  /** How far the clock moves before the batch. */
  readonly advanceMs: number;
  readonly writes: readonly PlannedWrite[];
}

const arbRejection: fc.Arbitrary<string | undefined> = fc.option(
  fc.constantFrom("EIO", "ENOSPC", "EPIPE", "EBADF", "EDQUOT"),
  { nil: undefined, freq: 2 },
);

const arbDelay: fc.Arbitrary<Delay> = fc.constantFrom<Delay>(0, 1, 2, "macrotask");

const arbPlannedWrite: fc.Arbitrary<PlannedWrite> = fc.record({
  event: arbAuditEvent(),
  plan: fc.record({ rejection: arbRejection, delay: arbDelay }),
});

const arbBatch: fc.Arbitrary<Batch> = fc.record({
  advanceMs: fc.integer({ min: 0, max: 3_600_000 }),
  writes: fc.array(arbPlannedWrite, { minLength: 1, maxLength: 6 }),
});

/** Times from 2000 to 2090, so every time of a run has a four-digit year. */
const arbStart = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2090, 0, 1) });

/** The batches of a run, its start time, and one distinct UUID v4 per write. */
const arbRun = fc
  .tuple(arbStart, fc.array(arbBatch, { minLength: 1, maxLength: 5 }))
  .chain(([start, batches]) => {
    const count = batches.reduce((sum, batch) => sum + batch.writes.length, 0);
    return fc
      .uniqueArray(fc.uuid({ version: 4 }), { minLength: count, maxLength: count })
      .map((ids) => ({ start, batches, ids }));
  });

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

interface Observed {
  readonly result: AuditWriteResult;
  /** The output's lines at the moment the write resolved. */
  readonly linesAtResolve: readonly string[];
}

describe("Feature: access-and-audit, Property 13: The audit output is append-only and ordered", () => {
  it("keeps one line per accepted write, in write order, reports each write after the output decided, and never changes a written line", async () => {
    await fc.assert(
      fc.asyncProperty(arbRun, async ({ start, batches, ids }) => {
        const plan = batches.flatMap((batch) => batch.writes.map((write) => write.plan));
        const output = new PlannedAuditOutput(plan);
        await output.open();

        const clock = new FakeTime(start);
        let nextId = 0;
        const problems: AuditLogProblem[] = [];
        const log = createAuditLog({
          output,
          clock,
          randomId: () => {
            const id = ids[nextId];
            nextId += 1;
            if (id === undefined) {
              throw new Error("The run drew more identifiers than it has writes.");
            }
            return id;
          },
          onProblem: (problem) => problems.push(problem),
        });

        // The AuditLog offers write and close only (Req 4.7).
        expect(Object.keys(log).sort()).toStrictEqual(["close", "write"]);
        expect(Object.isFrozen(log)).toBe(true);

        const expectedLines: string[] = [];
        const expectedProblems: { eventType: string; errorCode: string }[] = [];
        let writeIndex = 0;

        for (const batch of batches) {
          clock.advance(batch.advanceMs);
          const before = [...output.lines];

          const pending = batch.writes.map((write) => {
            const id = ids[writeIndex] ?? "";
            writeIndex += 1;
            // The entry is built at the call, with the clock's time then.
            const line = auditLine(buildAuditEntry(write.event, auditEntryId(id), clock.now()));
            const observed = log
              .write(write.event)
              .then((result): Observed => ({ result, linesAtResolve: [...output.lines] }));
            return { write, id, line, observed };
          });

          for (const { write, id, line, observed } of pending) {
            const { result, linesAtResolve } = await observed;
            if (write.plan.rejection === undefined) {
              // Accepted only after the output took the line, at its place in write order (Req 4.8).
              expect(result).toStrictEqual({ ok: true, id });
              expect(linesAtResolve[expectedLines.length]).toBe(line);
              expectedLines.push(line);
            } else {
              // Failed when the output rejected it, and its line is not in the output (Req 4.8).
              expect(result).toStrictEqual({ ok: false });
              expect(linesAtResolve).not.toContain(line);
              expectedProblems.push({
                eventType: write.event.type,
                errorCode: write.plan.rejection,
              });
            }
          }

          // The lines written before the batch are unchanged, and the batch only appended (Req 4.6, 4.7).
          expect(output.lines.slice(0, before.length)).toStrictEqual(before);
          expect(output.lines).toStrictEqual(expectedLines);
        }

        // One append per write: no retry, no skipped record; a failure did not stop later writes.
        expect(output.attempts).toBe(writeIndex);

        // Each line is one well-formed JSON object terminated by a newline.
        for (const line of output.lines) {
          expect(line.endsWith("\n")).toBe(true);
          const body = line.slice(0, -1);
          expect(/[\n\r\u2028\u2029]/.test(body)).toBe(false);
          const parsed: unknown = JSON.parse(body);
          expect(typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)).toBe(
            true,
          );
        }

        // After close, a write fails and the written lines stay as they were.
        await log.close();
        expect(output.state).toBe("closed");
        const lateEvent = batches[0]?.writes[0]?.event;
        if (lateEvent !== undefined) {
          expect(await log.write(lateEvent)).toStrictEqual({ ok: false });
          expectedProblems.push({
            eventType: lateEvent.type,
            errorCode: AUDIT_LOG_ERROR_CODES.closed,
          });
        }
        expect(output.lines).toStrictEqual(expectedLines);
        expect(output.attempts).toBe(writeIndex);

        // Each failed write was recorded as a problem with its event type and error code only.
        expect(
          problems.map(({ kind, eventType, errorCode }) => ({ kind, eventType, errorCode })),
        ).toStrictEqual(
          expectedProblems.map((problem) => ({ kind: "audit-write-failed", ...problem })),
        );
      }),
      { numRuns: 150 },
    );
  });
});
