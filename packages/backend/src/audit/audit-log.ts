// The Audit_Log (access-and-audit design.md, design choices 12 and 13; Components, "AuditLog and its
// output").
//
// A Rackwalk_Backend component reports an AuditEvent through `write`. The AuditLog draws the entry
// identifier (`crypto.randomUUID()`, design choice 13), reads the time from its Clock, builds the
// Audit_Entry with `buildAuditEntry`, and appends its line to the AuditOutput.
//
// Rules:
// - Every write passes through one promise queue, so the lines reach the output in the order of the
//   `write` calls, each after the lines already written (Req 4.6). The entry is built when `write`
//   is called, so its timestamp is the time of the event, not of the append.
// - `write` resolves `{ ok: true, id }` only after the output accepted the line, and `{ ok: false }`
//   otherwise (Req 4.8). It never rejects. A failure is recorded as an `audit-write-failed` problem
//   that names the event type and the error code only, never the line, and the queue goes on with
//   the next record.
// - The AuditLog offers `write` and `close` only: no read, change, or removal of a written entry
//   (Req 4.7). It keeps no copy of an entry.
// - The AuditLog does not open its output. The startup step of `createBackend` opens it, so that an
//   output that cannot be written stops startup as `audit-output-unwritable` (design choice 19,
//   Req 5.6); test helpers open their MemoryAuditOutput the same way before they build the AuditLog.
//   `close` waits for the queued writes and then closes the output (design choice 20).
import { randomUUID } from "node:crypto";
import type { Clock } from "../adapters/runtime.js";
import { SYSTEM_CLOCK } from "../adapters/runtime.js";
import {
  type AuditEntryId,
  type AuditEvent,
  type AuditEventType,
  auditEntryId,
  auditLine,
  buildAuditEntry,
} from "./audit-entry.js";
import { type AuditOutput, toAuditOutputError } from "./audit-output.js";

/** The result of one write (Req 4.8). */
export type AuditWriteResult =
  | { readonly ok: true; readonly id: AuditEntryId }
  | { readonly ok: false };

/** The codes that the AuditLog sets itself; an output failure keeps the output's code. */
export const AUDIT_LOG_ERROR_CODES = Object.freeze({
  /** `write` after `close`. */
  closed: "AUDIT_LOG_CLOSED",
  /** The entry could not be built, for example because the clock gave no valid time. */
  entryInvalid: "AUDIT_ENTRY_INVALID",
} as const);

/** A write that the audit output did not accept. Names the event type and the error code only. */
export interface AuditWriteFailedProblem {
  readonly kind: "audit-write-failed";
  readonly eventType: AuditEventType;
  readonly errorCode: string;
  readonly problem: string;
}

/** Every problem that the AuditLog records. */
export type AuditLogProblem = AuditWriteFailedProblem;

export interface AuditLogOptions {
  /** The output, already opened by the caller (design choice 19). */
  readonly output: AuditOutput;
  /** The time of each entry; the system clock by default. */
  readonly clock?: Clock;
  /** Draws each entry identifier; `crypto.randomUUID` by default. Must give lower-case UUID v4. */
  readonly randomId?: () => string;
  /** Receives every problem as it is recorded, for example to log it. */
  readonly onProblem?: (problem: AuditLogProblem) => void;
}

/** The append-only Audit_Log: `write` and `close`, nothing else (Req 4.6, 4.7, 4.8). */
export interface AuditLog {
  /**
   * Records one Audit_Entry for `event`. Resolves `{ ok: true, id }` after the output accepted the
   * line, and `{ ok: false }` where it did not; never rejects (Req 4.8).
   */
  write(event: AuditEvent): Promise<AuditWriteResult>;
  /** Waits for the writes already made, then closes the output. Later writes resolve `{ ok: false }`. */
  close(): Promise<void>;
}

/**
 * The AuditLog over `options.output`. The returned object is frozen and has the members `write`
 * and `close` only, so no caller can reach the queue or the output through it (Req 4.7).
 */
export function createAuditLog(options: AuditLogOptions): AuditLog {
  const queue = new AuditQueue(options);
  return Object.freeze({
    write: (event: AuditEvent) => queue.write(event),
    close: () => queue.close(),
  });
}

class AuditQueue {
  readonly #output: AuditOutput;
  readonly #clock: Clock;
  readonly #randomId: () => string;
  readonly #onProblem: ((problem: AuditLogProblem) => void) | undefined;
  /** The tail of the queue; it never rejects, so one failed write does not stop the next. */
  #tail: Promise<unknown> = Promise.resolve();
  #closing: Promise<void> | undefined;

  constructor(options: AuditLogOptions) {
    this.#output = options.output;
    this.#clock = options.clock ?? SYSTEM_CLOCK;
    this.#randomId = options.randomId ?? randomUUID;
    this.#onProblem = options.onProblem;
  }

  write(event: AuditEvent): Promise<AuditWriteResult> {
    if (this.#closing !== undefined) {
      this.#failed(event.type, AUDIT_LOG_ERROR_CODES.closed);
      return Promise.resolve({ ok: false });
    }

    let id: AuditEntryId;
    let line: string;
    try {
      id = auditEntryId(this.#randomId());
      line = auditLine(buildAuditEntry(event, id, this.#clock.now()));
    } catch {
      this.#failed(event.type, AUDIT_LOG_ERROR_CODES.entryInvalid);
      return Promise.resolve({ ok: false });
    }

    const result = this.#tail.then(async (): Promise<AuditWriteResult> => {
      try {
        await this.#output.append(line);
        return { ok: true, id };
      } catch (cause) {
        this.#failed(event.type, toAuditOutputError("append", cause).code);
        return { ok: false };
      }
    });
    this.#tail = result;
    return result;
  }

  /** Calling it again returns the same promise. */
  close(): Promise<void> {
    if (this.#closing === undefined) {
      const tail = this.#tail;
      this.#closing = tail.then(() => this.#output.close());
    }
    return this.#closing;
  }

  #failed(eventType: AuditEventType, errorCode: string): void {
    const problem: AuditWriteFailedProblem = {
      kind: "audit-write-failed",
      eventType,
      errorCode,
      problem: `An Audit_Entry of the event type ${eventType} could not be written (${errorCode}).`,
    };
    try {
      this.#onProblem?.(problem);
    } catch {
      // A listener that throws must not stop the queue or turn a result into a rejection.
    }
  }
}
