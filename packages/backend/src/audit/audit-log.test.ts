// Unit tests of the AuditLog queue (access-and-audit tasks.md, task 3.7; design.md, design choice
// 12; Req 4.6, 4.7, 4.8): a failed write is reported to the writer, the next write still lands, the
// problem names the event type and the error code only, and the AuditLog offers no read, update,
// or delete member.
import { describe, expect, it } from "vitest";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import type { AuditEvent } from "./audit-entry.js";
import { type AuditLogProblem, createAuditLog } from "./audit-log.js";

const NOW = Date.UTC(2026, 10, 28, 9, 14, 3, 512);
const CLOCK = { now: () => NOW };

const USER = {
  issuer: "https://login.example.com",
  subject: "subject-8d1f",
  displayName: "Ana Ruiz",
} as const;

const SIGN_IN_FAILED: AuditEvent = {
  type: "sign-in-failed",
  user: USER,
  clientIp: "10.2.0.17",
  failure: { kind: "error", message: "The account is locked at the Identity_Provider." },
};

const SIGN_OUT: AuditEvent = {
  type: "sign-out",
  user: USER,
  role: "Member",
  clientIp: "10.2.0.17",
};

async function openedOutput(): Promise<MemoryAuditOutput> {
  const output = new MemoryAuditOutput();
  await output.open();
  return output;
}

describe("AuditLog", () => {
  it("reports a write that the output rejects as failed, and the next write still lands (Req 4.8)", async () => {
    const output = (await openedOutput()).rejectNextWrites(1, "ENOSPC");
    const problems: AuditLogProblem[] = [];
    const log = createAuditLog({ output, clock: CLOCK, onProblem: (p) => problems.push(p) });

    const failed = await log.write(SIGN_IN_FAILED);
    const landed = await log.write(SIGN_OUT);

    expect(failed).toEqual({ ok: false });
    expect(landed.ok).toBe(true);
    expect(output.lines).toHaveLength(1);
    expect(output.entries[0]).toMatchObject({
      record: "rackwalk-audit",
      eventType: "sign-out",
      outcome: "Succeeded",
      id: landed.ok ? landed.id : undefined,
    });
    expect(problems).toHaveLength(1);
  });

  it("records the problem with the event type and the error code only (Req 4.8)", async () => {
    const output = (await openedOutput()).rejectNextWrites(1, "ENOSPC");
    const problems: AuditLogProblem[] = [];
    const log = createAuditLog({ output, clock: CLOCK, onProblem: (p) => problems.push(p) });

    await log.write(SIGN_IN_FAILED);

    expect(problems).toEqual([
      {
        kind: "audit-write-failed",
        eventType: "sign-in-failed",
        errorCode: "ENOSPC",
        problem: expect.any(String),
      },
    ]);
    const problem = problems[0];
    const text = JSON.stringify(problem);
    for (const fragment of [
      USER.subject,
      USER.issuer,
      USER.displayName,
      "10.2.0.17",
      "account is locked",
      "rackwalk-audit",
    ]) {
      expect(text).not.toContain(fragment);
    }
    expect(problem?.problem).toContain("sign-in-failed");
    expect(problem?.problem).toContain("ENOSPC");
  });

  it("writes the lines in the order of the write calls, each after the ones before (Req 4.6)", async () => {
    const output = await openedOutput();
    const log = createAuditLog({ output, clock: CLOCK });

    const results = await Promise.all([
      log.write(SIGN_OUT),
      log.write(SIGN_IN_FAILED),
      log.write(SIGN_OUT),
    ]);

    expect(results.every((result) => result.ok)).toBe(true);
    expect(output.entries.map((entry) => (entry as { eventType: string }).eventType)).toEqual([
      "sign-out",
      "sign-in-failed",
      "sign-out",
    ]);
    const ids = results.map((result) => (result.ok ? result.id : ""));
    expect(new Set(ids).size).toBe(3);
  });

  it("resolves a write as accepted only after the output took the line (Req 4.8)", async () => {
    const output = await openedOutput();
    const log = createAuditLog({ output, clock: CLOCK });

    const result = await log.write(SIGN_OUT);

    expect(result.ok).toBe(true);
    expect(output.lines).toHaveLength(1);
  });

  it("reports a write after close() as failed and closes the output (Req 4.8)", async () => {
    const output = await openedOutput();
    const problems: AuditLogProblem[] = [];
    const log = createAuditLog({ output, clock: CLOCK, onProblem: (p) => problems.push(p) });

    await log.close();

    expect(output.state).toBe("closed");
    await expect(log.write(SIGN_OUT)).resolves.toEqual({ ok: false });
    expect(problems).toMatchObject([{ eventType: "sign-out", errorCode: "AUDIT_LOG_CLOSED" }]);
    expect(output.attempts).toBe(0);
  });

  it("offers write and close only: no read, update, or delete member (Req 4.7)", async () => {
    const log = createAuditLog({ output: await openedOutput(), clock: CLOCK });

    expect(Object.isFrozen(log)).toBe(true);
    expect(Reflect.ownKeys(log).sort()).toEqual(["close", "write"]);
    expect(Object.getPrototypeOf(log)).toBe(Object.prototype);
    for (const member of [
      "read",
      "entries",
      "lines",
      "list",
      "find",
      "search",
      "export",
      "update",
      "replace",
      "delete",
      "remove",
      "clear",
      "truncate",
      "output",
      "queue",
    ]) {
      expect(member in log).toBe(false);
    }

    // The frozen object cannot be given such a member later.
    expect(() => {
      (log as unknown as Record<string, unknown>).delete = () => undefined;
    }).toThrow(TypeError);
  });
});
