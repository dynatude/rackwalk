// An AuditOutput in memory for tests and the benchmark (access-and-audit design.md, "AuditLog and
// its output"). It behaves like the real outputs of `src/audit/audit-output.ts`: `append` rejects
// before `open()` and after `close()`, rejects a line that is not one JSON Lines record, keeps the
// lines in call order, and resolves only after it recorded the line. A test can tell it to fail at
// `open()` or to reject the next appends, each with an error code, as a full disk or a closed
// standard output would.
import {
  AUDIT_OUTPUT_ERROR_CODES,
  type AuditOutput,
  AuditOutputError,
} from "../../src/audit/audit-output.js";

/** The code of a rejection that a test asked for, where it names none. */
export const MEMORY_AUDIT_REJECTION_CODE = "EIO";

export class MemoryAuditOutput implements AuditOutput {
  readonly #lines: string[] = [];
  #state: "new" | "open" | "closed" = "new";
  #openFailure: string | undefined;
  #rejections: string[] = [];
  #attempts = 0;

  /** The accepted lines, in the order in which they were appended. */
  get lines(): readonly string[] {
    return this.#lines;
  }

  /** The accepted lines parsed as JSON, for checks on the recorded Audit_Entries. */
  get entries(): unknown[] {
    return this.#lines.map((line) => JSON.parse(line) as unknown);
  }

  /** The number of `append` calls, accepted or rejected. */
  get attempts(): number {
    return this.#attempts;
  }

  get state(): "new" | "open" | "closed" {
    return this.#state;
  }

  /** Makes the next `open()` reject with `code`, as an audit file that cannot be opened would. */
  failOpen(code = "EACCES"): this {
    this.#openFailure = code;
    return this;
  }

  /** Makes the next `count` appends reject with `code`, without recording their lines. */
  rejectNextWrites(count = 1, code = MEMORY_AUDIT_REJECTION_CODE): this {
    for (let index = 0; index < count; index += 1) {
      this.#rejections.push(code);
    }
    return this;
  }

  /** Accepts every append from now on again. */
  acceptWrites(): this {
    this.#rejections = [];
    return this;
  }

  async open(): Promise<void> {
    if (this.#state !== "new") {
      throw new AuditOutputError("open", AUDIT_OUTPUT_ERROR_CODES.failed);
    }
    const failure = this.#openFailure;
    if (failure !== undefined) {
      this.#openFailure = undefined;
      throw new AuditOutputError("open", failure);
    }
    this.#state = "open";
  }

  async append(line: string): Promise<void> {
    this.#attempts += 1;
    if (this.#state !== "open") {
      throw new AuditOutputError("append", AUDIT_OUTPUT_ERROR_CODES.notOpen);
    }
    const body = line.slice(0, -1);
    if (body.length === 0 || !line.endsWith("\n") || /[\r\n\u2028\u2029]/.test(body)) {
      throw new AuditOutputError("append", AUDIT_OUTPUT_ERROR_CODES.invalidLine);
    }
    const rejection = this.#rejections.shift();
    if (rejection !== undefined) {
      throw new AuditOutputError("append", rejection);
    }
    this.#lines.push(line);
  }

  async close(): Promise<void> {
    this.#state = "closed";
  }
}
