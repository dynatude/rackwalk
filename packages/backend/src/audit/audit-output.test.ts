// Unit tests of the audit outputs (access-and-audit tasks.md, task 3.7; design.md, design choice
// 12; Req 4.6, 4.8, 5.6): the file output appends after the lines already written, also across a
// reopen, accepts a line only once `datasync()` resolved, and rejects `open()` for a file that
// cannot be opened; the standard output reports a write as failed when the write callback reports
// an error.
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIT_OUTPUT_ERROR_CODES,
  type AuditFileHandle,
  AuditOutputError,
  FileAuditOutput,
  StdoutAuditOutput,
} from "./audit-output.js";

const LINE_1 = '{"record":"rackwalk-audit","n":1}\n';
const LINE_2 = '{"record":"rackwalk-audit","n":2}\n';
const LINE_3 = '{"record":"rackwalk-audit","n":3}\n';

/** A promise that the test settles by hand. */
function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
} {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Whether `promise` has settled after the pending microtasks and I/O callbacks ran. */
async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  return settled;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

describe("FileAuditOutput", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "rackwalk-audit-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("appends after the lines already in the file and keeps them after a reopen (Req 4.6)", async () => {
    const path = join(directory, "audit.jsonl");
    await writeFile(path, LINE_1, "utf8");

    const first = new FileAuditOutput({ path });
    await first.open();
    await first.append(LINE_2);
    await first.close();

    const second = new FileAuditOutput({ path });
    await second.open();
    await second.append(LINE_3);
    await second.close();

    expect(await readFile(path, "utf8")).toBe(LINE_1 + LINE_2 + LINE_3);
  });

  it("creates the file where it does not exist yet", async () => {
    const path = join(directory, "new.jsonl");
    const output = new FileAuditOutput({ path });
    await output.open();
    await output.append(LINE_1);
    await output.close();

    expect(await readFile(path, "utf8")).toBe(LINE_1);
  });

  it("accepts a line only after datasync() resolved (Req 4.8)", async () => {
    const calls: string[] = [];
    const sync = deferred();
    const handle: AuditFileHandle = {
      appendFile: async (data) => {
        calls.push(`appendFile:${data}`);
      },
      datasync: () => {
        calls.push("datasync");
        return sync.promise;
      },
      close: async () => {
        calls.push("close");
      },
    };
    const openFile = vi.fn(async () => handle);
    const output = new FileAuditOutput({ path: join(directory, "audit.jsonl"), openFile });
    await output.open();
    expect(openFile).toHaveBeenCalledWith(join(directory, "audit.jsonl"), "a");

    const accepted = output.append(LINE_1);
    expect(await hasSettled(accepted)).toBe(false);
    expect(calls).toEqual([`appendFile:${LINE_1}`, "datasync"]);

    sync.resolve();
    await expect(accepted).resolves.toBeUndefined();
    await output.close();
    expect(calls.at(-1)).toBe("close");
  });

  it("reports the write as failed when datasync() fails, with the error code only (Req 4.8)", async () => {
    const handle: AuditFileHandle = {
      appendFile: async () => undefined,
      datasync: async () => {
        throw Object.assign(new Error(`EIO: i/o error, fsync '${directory}'`), { code: "EIO" });
      },
      close: async () => undefined,
    };
    const output = new FileAuditOutput({
      path: join(directory, "audit.jsonl"),
      openFile: async () => handle,
    });
    await output.open();

    const error = await rejection(output.append(LINE_1));
    expect(error).toBeInstanceOf(AuditOutputError);
    expect(error).toMatchObject({ code: "EIO", operation: "append" });
    expect((error as Error).message).not.toContain(directory);
    await output.close();
  });

  it("writes through the real file handle and syncs it (Req 4.8)", async () => {
    const path = join(directory, "audit.jsonl");
    const synced: string[] = [];
    const output = new FileAuditOutput({
      path,
      openFile: async (target, flags) => {
        const real = await open(target, flags);
        return {
          appendFile: (data, options) => real.appendFile(data, options),
          datasync: async () => {
            await real.datasync();
            synced.push(await readFile(path, "utf8"));
          },
          close: () => real.close(),
        };
      },
    });
    await output.open();
    await output.append(LINE_1);
    await output.append(LINE_2);
    await output.close();

    expect(synced).toEqual([LINE_1, LINE_1 + LINE_2]);
  });

  it("rejects open() for a file that cannot be opened, naming the code and not the path (Req 5.6)", async () => {
    const path = join(directory, "missing", "audit.jsonl");
    const output = new FileAuditOutput({ path });

    const error = await rejection(output.open());
    expect(error).toBeInstanceOf(AuditOutputError);
    expect(error).toMatchObject({ code: "ENOENT", operation: "open" });
    expect((error as Error).message).not.toContain(directory);

    await expect(output.append(LINE_1)).rejects.toMatchObject({
      code: AUDIT_OUTPUT_ERROR_CODES.notOpen,
    });
  });

  it("rejects an append after close() (Req 4.8)", async () => {
    const output = new FileAuditOutput({ path: join(directory, "audit.jsonl") });
    await output.open();
    await output.close();

    await expect(output.append(LINE_1)).rejects.toMatchObject({
      code: AUDIT_OUTPUT_ERROR_CODES.notOpen,
      operation: "append",
    });
  });
});

describe("StdoutAuditOutput", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Replaces `process.stdout.write` with one that calls its callback with `error`. */
  function stubStdoutWrite(error: Error | undefined): string[] {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string,
      _encoding: unknown,
      callback?: (error?: Error | null) => void,
    ) => {
      written.push(chunk);
      setImmediate(() => callback?.(error));
      return true;
    }) as typeof process.stdout.write);
    return written;
  }

  it("reports a write as failed when the process.stdout.write callback reports an error (Req 4.8)", async () => {
    const written = stubStdoutWrite(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    const output = new StdoutAuditOutput();
    await output.open();

    const error = await rejection(output.append(LINE_1));
    expect(written).toEqual([LINE_1]);
    expect(error).toBeInstanceOf(AuditOutputError);
    expect(error).toMatchObject({ code: "EPIPE", operation: "append" });
    await output.close();
  });

  it("accepts a write when the process.stdout.write callback reports no error (Req 4.8)", async () => {
    const written = stubStdoutWrite(undefined);
    const output = new StdoutAuditOutput();
    await output.open();

    await expect(output.append(LINE_1)).resolves.toBeUndefined();
    expect(written).toEqual([LINE_1]);
    await output.close();
  });

  it("rejects open() when the standard output is not writable (Req 5.6)", async () => {
    const output = new StdoutAuditOutput({ writable: false, write: () => true });

    await expect(output.open()).rejects.toMatchObject({
      code: AUDIT_OUTPUT_ERROR_CODES.stdoutNotWritable,
      operation: "open",
    });
  });
});
