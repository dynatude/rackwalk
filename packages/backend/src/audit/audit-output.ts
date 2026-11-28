// The audit outputs (access-and-audit design.md, design choice 12; Components, "AuditLog and its
// output").
//
// An AuditOutput takes the lines that `auditLine` builds, one JSON Lines record each, and appends
// them after the records already written (Req 4.6). `append` resolves only once the output has
// accepted the line and rejects otherwise (Req 4.8), and `open` rejects when the output cannot be
// written at startup (Req 5.6). The AuditLog (task 3.3) puts its one ordered queue in front of the
// output; each output also keeps its own appends in call order, so the record order holds even for
// a caller without the queue.
//
// - FileAuditOutput opens its file once, at `open()`, with the flags `a` (append, create), writes
//   each line through the file handle, and accepts it when `datasync()` resolves. Log rotation works
//   with `copytruncate`, because every write appends at the end of the file.
// - StdoutAuditOutput writes each line to the standard output and accepts it when the write
//   callback reports no error. Each line carries `"record": "rackwalk-audit"`, so a collector can
//   tell it from the server's log lines. Closing it does not close the standard output.
//
// Every failure is an AuditOutputError that carries an error code, such as `ENOSPC` or
// `AUDIT_OUTPUT_NOT_OPEN`, and the operation that failed, and whose message names neither the line
// nor the file path, so the AuditLog can record "event type and error code only".
import { open as openFile } from "node:fs/promises";

// ---------------------------------------------------------------------------------------------
// Interface and errors
// ---------------------------------------------------------------------------------------------

/** Where the Audit_Log writes its records (Req 4.6, 4.8, 5.6). Offers no read, change, or removal. */
export interface AuditOutput {
  /** Makes the output ready for writing; rejects with an AuditOutputError where it cannot be written. */
  open(): Promise<void>;
  /**
   * Appends one line, which ends in its only `\n`, after the lines already written. Resolves after
   * the output accepted the line and rejects with an AuditOutputError otherwise.
   */
  append(line: string): Promise<void>;
  /** Waits for the appends already made, then releases the output. Later appends reject. */
  close(): Promise<void>;
}

/** The step of an AuditOutput that failed. */
export type AuditOutputOperation = "open" | "append" | "close";

/** The codes that the outputs set themselves; a system error keeps its own code, such as `ENOSPC`. */
export const AUDIT_OUTPUT_ERROR_CODES = Object.freeze({
  /** `append` before `open` resolved, or after `close`. */
  notOpen: "AUDIT_OUTPUT_NOT_OPEN",
  /** A line that is empty, does not end in `\n`, or holds another line break. */
  invalidLine: "AUDIT_LINE_INVALID",
  /** The standard output cannot be written to. */
  stdoutNotWritable: "AUDIT_STDOUT_NOT_WRITABLE",
  /** A failure that gave no code of its own. */
  failed: "AUDIT_OUTPUT_FAILED",
} as const);

/**
 * A failure of an AuditOutput. The message and the fields name the operation and the error code
 * only, never the line or a path, so the error can be logged as it is.
 */
export class AuditOutputError extends Error {
  readonly code: string;
  readonly operation: AuditOutputOperation;

  constructor(operation: AuditOutputOperation, code: string) {
    super(`The audit output could not ${OPERATION_TEXT[operation]} (${code}).`);
    this.name = "AuditOutputError";
    this.code = code;
    this.operation = operation;
  }
}

const OPERATION_TEXT: Readonly<Record<AuditOutputOperation, string>> = Object.freeze({
  open: "be opened for writing",
  append: "accept the record",
  close: "be closed",
});

/** The AuditOutputError of a thrown value, keeping the code of a system error and nothing else. */
export function toAuditOutputError(
  operation: AuditOutputOperation,
  cause: unknown,
): AuditOutputError {
  if (cause instanceof AuditOutputError) {
    return cause;
  }
  return new AuditOutputError(operation, errorCodeOf(cause) ?? AUDIT_OUTPUT_ERROR_CODES.failed);
}

/** The code of a system error, such as `ENOENT`; never its message, which names paths. */
function errorCodeOf(cause: unknown): string | undefined {
  if (typeof cause === "object" && cause !== null && "code" in cause) {
    const { code } = cause;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code)) {
      return code;
    }
  }
  return undefined;
}

/** Rejects a line that is not exactly one JSON Lines record: non-empty, one `\n`, at the end. */
function checkLine(line: string): void {
  const body = line.slice(0, -1);
  if (body.length === 0 || !line.endsWith("\n") || /[\r\n\u2028\u2029]/.test(body)) {
    throw new AuditOutputError("append", AUDIT_OUTPUT_ERROR_CODES.invalidLine);
  }
}

// ---------------------------------------------------------------------------------------------
// Ordered appends
// ---------------------------------------------------------------------------------------------

/**
 * Runs the writes of one output one after another, in call order. A failed write does not stop the
 * writes after it.
 */
class AppendChain {
  #tail: Promise<void> = Promise.resolve();

  run(write: () => Promise<void>): Promise<void> {
    const result = this.#tail.then(write);
    // The chain goes on after a failure; the caller still sees the rejection through `result`.
    this.#tail = result.catch(() => undefined);
    return result;
  }

  /** Resolves once every write started so far has settled. */
  settled(): Promise<void> {
    return this.#tail;
  }
}

// ---------------------------------------------------------------------------------------------
// File output
// ---------------------------------------------------------------------------------------------

/** The part of `node:fs/promises`' FileHandle that FileAuditOutput uses. */
export interface AuditFileHandle {
  appendFile(data: string, options: { encoding: "utf8" }): Promise<void>;
  datasync(): Promise<void>;
  close(): Promise<void>;
}

/** Opens `path` with `flags`; `node:fs/promises`' `open` by default. Tests inject their own. */
export type OpenAuditFile = (path: string, flags: "a") => Promise<AuditFileHandle>;

export interface FileAuditOutputOptions {
  /** The audit file, as `audit.output.file` names it, resolved by the caller. */
  readonly path: string;
  readonly openFile?: OpenAuditFile;
}

/** The audit output to a JSON Lines file that the Rackwalk_Backend appends to (design choice 12). */
export class FileAuditOutput implements AuditOutput {
  readonly #path: string;
  readonly #openFile: OpenAuditFile;
  readonly #chain = new AppendChain();
  #handle: AuditFileHandle | undefined;
  #state: "new" | "opening" | "open" | "closed" = "new";

  constructor(options: FileAuditOutputOptions) {
    this.#path = options.path;
    this.#openFile = options.openFile ?? openFile;
  }

  async open(): Promise<void> {
    if (this.#state !== "new") {
      throw new AuditOutputError("open", AUDIT_OUTPUT_ERROR_CODES.failed);
    }
    this.#state = "opening";
    try {
      this.#handle = await this.#openFile(this.#path, "a");
      this.#state = "open";
    } catch (cause) {
      this.#state = "new";
      throw toAuditOutputError("open", cause);
    }
  }

  append(line: string): Promise<void> {
    // The state is read when the append is made, so an append made before `close()` is still
    // written: `close()` waits for it before it closes the handle.
    const handle = this.#handle;
    if (this.#state !== "open" || handle === undefined) {
      return Promise.reject(new AuditOutputError("append", AUDIT_OUTPUT_ERROR_CODES.notOpen));
    }
    try {
      checkLine(line);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#chain.run(async () => {
      try {
        await handle.appendFile(line, { encoding: "utf8" });
        // The record counts as accepted only once the data reached the storage device (Req 4.8).
        await handle.datasync();
      } catch (cause) {
        throw toAuditOutputError("append", cause);
      }
    });
  }

  async close(): Promise<void> {
    if (this.#state === "closed") {
      return;
    }
    const handle = this.#handle;
    this.#state = "closed";
    await this.#chain.settled();
    this.#handle = undefined;
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch (cause) {
        throw toAuditOutputError("close", cause);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Standard output
// ---------------------------------------------------------------------------------------------

/** The part of a writable stream that StdoutAuditOutput uses; `process.stdout` by default. */
export interface AuditStream {
  readonly writable: boolean;
  write(chunk: string, encoding: "utf8", callback: (error?: Error | null) => void): boolean;
}

/** The audit output to the standard output, beside the server's log lines (design choice 12). */
export class StdoutAuditOutput implements AuditOutput {
  readonly #stream: AuditStream;
  readonly #chain = new AppendChain();
  #state: "new" | "open" | "closed" = "new";

  constructor(stream: AuditStream = process.stdout) {
    this.#stream = stream;
  }

  async open(): Promise<void> {
    if (this.#state !== "new") {
      throw new AuditOutputError("open", AUDIT_OUTPUT_ERROR_CODES.failed);
    }
    if (!this.#stream.writable) {
      throw new AuditOutputError("open", AUDIT_OUTPUT_ERROR_CODES.stdoutNotWritable);
    }
    this.#state = "open";
  }

  append(line: string): Promise<void> {
    // Read when the append is made, as for FileAuditOutput.
    if (this.#state !== "open") {
      return Promise.reject(new AuditOutputError("append", AUDIT_OUTPUT_ERROR_CODES.notOpen));
    }
    try {
      checkLine(line);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#chain.run(
      () =>
        new Promise<void>((resolve, reject) => {
          try {
            // The callback runs once the stream handed the data on, or with the error that kept it.
            this.#stream.write(line, "utf8", (error) => {
              if (error === undefined || error === null) {
                resolve();
              } else {
                reject(toAuditOutputError("append", error));
              }
            });
          } catch (cause) {
            reject(toAuditOutputError("append", cause));
          }
        }),
    );
  }

  /** Waits for the appends already made. The standard output itself stays open for the log. */
  async close(): Promise<void> {
    if (this.#state === "closed") {
      return;
    }
    this.#state = "closed";
    await this.#chain.settled();
  }
}
