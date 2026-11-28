// Unit tests of the SessionStore (access-and-audit tasks.md, task 4.10; design.md, design choices
// 2, 5, and 20; Req 1.7, 1.8, 1.13, 1.14, 4.1): the store keeps only the hash of the cookie value;
// two sign-ins give two Session identifiers; `end` writes its Audit_Entry before it deletes the
// record, ends the Cloud_Identities, and closes the sockets; a failed audit write still ends the
// Session; the sweeper ends an idle Session and a Session at its maximum lifetime with Timed_Out
// entries that carry the last client IP address; and `endAll` writes one `session-end` entry per
// Session.
import { describe, expect, it } from "vitest";
import { FakeTime } from "../../test/support/fake-runtime.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import type { AuditEvent } from "../audit/audit-entry.js";
import { type AuditLog, createAuditLog } from "../audit/audit-log.js";
import { SecretText } from "../config/secrets.js";
import {
  type SessionKey,
  type SessionLimits,
  SessionStore,
  type SessionStoreProblem,
  sessionKeyOf,
  type UserIdentity,
} from "./session-store.js";

const LIMITS: SessionLimits = { idleTimeout: 30_000, maxLifetime: 100_000 };

const ANA: UserIdentity = {
  issuer: "https://login.example.com",
  subject: "subject-ana",
  displayName: "Ana Ruiz",
};
const BEN: UserIdentity = {
  issuer: "https://login.example.com",
  subject: "subject-ben",
  displayName: "Ben Okafor",
};

interface AuditRecord {
  eventType: string;
  user: { identity: { issuer: string; subject: string } | "unknown"; displayName?: string };
  role: string | null;
  clientIp: string | null;
  action: string;
  outcome: string;
  reason?: string;
}

/** A store on fake time with a real AuditLog over a MemoryAuditOutput and recording fakes. */
async function harness(options: { start?: number } = {}) {
  const time = new FakeTime(options.start ?? 0);
  const output = new MemoryAuditOutput();
  await output.open();
  const log: AuditLog = createAuditLog({ output, clock: time });

  const calls: string[] = [];
  const vaultEnded: SessionKey[] = [];
  const socketsClosed: SessionKey[] = [];
  const pendingEnded: SessionKey[] = [];
  const problems: SessionStoreProblem[] = [];
  /** Runs while an audit write is in flight, before it resolves. */
  let duringAuditWrite: (() => void) | undefined;

  let counter = 0;
  const store = new SessionStore({
    limits: LIMITS,
    clock: time,
    timers: time,
    audit: {
      async write(event: AuditEvent) {
        calls.push(`audit:start:${event.type}`);
        duringAuditWrite?.();
        const result = await log.write(event);
        calls.push(`audit:done:${event.type}`);
        return result;
      },
    },
    cloudIdentities: {
      async endSession(key) {
        calls.push("vault");
        vaultEnded.push(key);
      },
    },
    pendingCloudSignIns: {
      endSession(key) {
        calls.push("pending");
        pendingEnded.push(key);
      },
    },
    sockets: {
      closeAll(key) {
        calls.push("sockets");
        socketsClosed.push(key);
      },
    },
    // Distinct, known random values, so the tests know every cookie value the store drew.
    randomBytes: (size) => {
      counter += 1;
      return Buffer.alloc(size, counter);
    },
    onProblem: (problem) => problems.push(problem),
  });

  const entries = () => output.entries as AuditRecord[];
  const setDuringAuditWrite = (run: (() => void) | undefined) => {
    duringAuditWrite = run;
  };
  return {
    time,
    output,
    store,
    calls,
    vaultEnded,
    socketsClosed,
    pendingEnded,
    problems,
    entries,
    setDuringAuditWrite,
  };
}

function signIn(
  store: SessionStore,
  identity: UserIdentity,
  now: number,
  ip = "10.2.0.17",
  role: "Member" | "Administrator" = "Member",
) {
  return store.start({
    identity,
    groups: ["rackwalk-users"],
    role,
    idToken: new SecretText("id-token-value"),
    ip,
    now,
  });
}

/** Lets the queued promise jobs and the audit writes of an ended Session run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("SessionStore.start", () => {
  it("keeps only the hash of the cookie value (design choice 2)", async () => {
    const { store } = await harness();
    const { cookieValue, session } = signIn(store, ANA, 0);

    // 32 random bytes, base64url-encoded.
    expect(Buffer.from(cookieValue, "base64url")).toHaveLength(32);
    expect(session.key).toBe(sessionKeyOf(cookieValue));
    expect(session.key).not.toBe(cookieValue);
    expect(session.tag).not.toBe(cookieValue);
    expect(Buffer.from(session.tag, "base64url")).toHaveLength(16);

    // Neither the Session record nor anything the store gives out holds the cookie value.
    const found = store.lookup(cookieValue, 1);
    expect(found).toBeDefined();
    expect(JSON.stringify(found)).not.toContain(cookieValue);
    expect(JSON.stringify(session)).not.toContain(cookieValue);
    expect(Object.values(session)).not.toContain(cookieValue);

    // The stored key is the hash; presenting the hash as a cookie finds nothing.
    expect(store.lookup(session.key, 1)).toBeUndefined();
  });

  it("gives two sign-ins of the same User two Session identifiers and two cookies", async () => {
    const { store } = await harness();
    const first = signIn(store, ANA, 0);
    const second = signIn(store, ANA, 0);

    expect(second.cookieValue).not.toBe(first.cookieValue);
    expect(second.session.key).not.toBe(first.session.key);
    expect(second.session.tag).not.toBe(first.session.tag);
    expect(second.session.userId).toBe(first.session.userId);
    expect(store.size).toBe(2);
    expect(store.lookup(first.cookieValue, 1)?.key).toBe(first.session.key);
    expect(store.lookup(second.cookieValue, 1)?.key).toBe(second.session.key);
  });
});

describe("SessionStore.end", () => {
  it("writes the Audit_Entry before it deletes the record, then ends the Cloud_Identities and closes the sockets (Req 1.8, 1.13, 4.1)", async () => {
    const h = await harness();
    const { cookieValue, session } = signIn(h.store, ANA, 0, "10.2.0.17");
    h.store.recordRequest(session.key, "10.2.0.42");

    const seenDuringWrite: { found: boolean; size: number }[] = [];
    h.setDuringAuditWrite(() => {
      seenDuringWrite.push({
        found: h.store.lookup(cookieValue, 5) !== undefined,
        size: h.store.size,
      });
    });

    const ending = h.store.end(session.key, "sign-out", 5);
    // Ending the same Session again while it ends returns the same promise.
    expect(h.store.end(session.key, "sign-out", 5)).toBe(ending);
    await ending;

    // The steps ran in the order of design choice 5.
    expect(h.calls).toEqual([
      "audit:start:sign-out",
      "audit:done:sign-out",
      "vault",
      "pending",
      "sockets",
    ]);
    // While the entry was written, the ending Session was already hidden from lookups.
    expect(seenDuringWrite).toEqual([{ found: false, size: 0 }]);

    // The entry was built from the record, so the record was still there when it was written.
    expect(h.entries()).toEqual([
      expect.objectContaining({
        eventType: "sign-out",
        user: {
          identity: { issuer: ANA.issuer, subject: ANA.subject },
          displayName: ANA.displayName,
        },
        role: "Member",
        clientIp: "10.2.0.42",
        outcome: "Succeeded",
      }),
    ]);
    expect(h.vaultEnded).toEqual([session.key]);
    expect(h.pendingEnded).toEqual([session.key]);
    expect(h.socketsClosed).toEqual([session.key]);

    // The record is deleted: the cookie no longer finds a Session, and a later end does nothing.
    expect(h.store.lookup(cookieValue, 6)).toBeUndefined();
    expect(h.store.size).toBe(0);
    await h.store.end(session.key, "sign-out", 7);
    expect(h.output.lines).toHaveLength(1);
    expect(h.problems).toEqual([]);
  });

  it("still ends the Session when the audit write fails (Req 4.8)", async () => {
    const h = await harness();
    const { cookieValue, session } = signIn(h.store, ANA, 0);
    h.output.rejectNextWrites(1, "ENOSPC");

    await h.store.end(session.key, "sign-out", 5);

    expect(h.output.lines).toHaveLength(0);
    expect(h.store.lookup(cookieValue, 6)).toBeUndefined();
    expect(h.store.size).toBe(0);
    expect(h.vaultEnded).toEqual([session.key]);
    expect(h.socketsClosed).toEqual([session.key]);
    expect(h.problems).toEqual([
      { kind: "session-end-audit-failed", cause: "sign-out", problem: expect.any(String) },
    ]);
    expect(JSON.stringify(h.problems)).not.toContain(cookieValue);
  });

  it("leaves the other Sessions open", async () => {
    const h = await harness();
    const ana = signIn(h.store, ANA, 0);
    const ben = signIn(h.store, BEN, 0);

    await h.store.end(ana.session.key, "sign-out", 5);

    expect(h.store.lookup(ana.cookieValue, 6)).toBeUndefined();
    expect(h.store.lookup(ben.cookieValue, 6)?.key).toBe(ben.session.key);
    expect(h.vaultEnded).toEqual([ana.session.key]);
    expect(h.socketsClosed).toEqual([ana.session.key]);
  });
});

describe("SessionStore sweeper", () => {
  it("ends an idle Session and a Session at its maximum lifetime with Timed_Out entries carrying the last client IP address (Req 1.7, 1.13, 1.14, 4.1)", async () => {
    const h = await harness();
    const idle = signIn(h.store, ANA, 0, "10.0.0.1");
    const busy = signIn(h.store, BEN, 0, "10.0.0.2", "Administrator");
    h.store.recordRequest(idle.session.key, "10.0.0.9");
    h.store.recordRequest(busy.session.key, "10.0.0.8");
    h.store.startSweeper();

    // Ben reports activity every 20 s; Ana reports none.
    for (const at of [20_000, 40_000, 60_000, 80_000]) {
      h.time.advanceTo(at);
      expect(h.store.recordActivity(busy.session.key, at)).toBe(true);
      await settle();
    }

    // Ana's Session ended by the Session_Idle_Timeout, found by the sweeper without any request.
    expect(h.entries()).toEqual([
      expect.objectContaining({
        eventType: "session-timeout",
        user: expect.objectContaining({ displayName: ANA.displayName }),
        role: "Member",
        clientIp: "10.0.0.9",
        outcome: "Timed_Out",
        reason: "No User activity was reported within the Session_Idle_Timeout.",
      }),
    ]);
    expect(h.vaultEnded).toEqual([idle.session.key]);
    expect(h.socketsClosed).toEqual([idle.session.key]);
    expect(h.store.lookup(busy.cookieValue, h.time.now())?.key).toBe(busy.session.key);

    // Activity keeps Ben's idle deadline at 110 s, but the Session_Max_Lifetime ends it at 100 s.
    h.time.advanceTo(99_999);
    await settle();
    expect(h.output.lines).toHaveLength(1);
    h.time.advanceTo(100_000);
    await settle();

    expect(h.entries()[1]).toEqual(
      expect.objectContaining({
        eventType: "session-timeout",
        user: expect.objectContaining({ displayName: BEN.displayName }),
        role: "Administrator",
        clientIp: "10.0.0.8",
        outcome: "Timed_Out",
        reason: "The Session reached the Session_Max_Lifetime.",
      }),
    );
    expect(h.output.lines).toHaveLength(2);
    expect(h.vaultEnded).toEqual([idle.session.key, busy.session.key]);
    expect(h.socketsClosed).toEqual([idle.session.key, busy.session.key]);
    expect(h.store.size).toBe(0);

    h.store.stopSweeper();
    expect(h.time.pendingTimers()).toBe(0);
  });

  it("sweep(now) ends only the Sessions whose deadline has passed", async () => {
    const h = await harness();
    const early = signIn(h.store, ANA, 0);
    const late = signIn(h.store, BEN, 10_000);

    await h.store.sweep(30_000);

    expect(h.vaultEnded).toEqual([early.session.key]);
    expect(h.store.lookup(late.cookieValue, 30_000)?.key).toBe(late.session.key);
    expect(h.entries().map((entry) => entry.reason)).toEqual([
      "No User activity was reported within the Session_Idle_Timeout.",
    ]);
  });
});

describe("SessionStore.endAll", () => {
  it("writes one session-end entry per Session and ends every Session (design choice 20)", async () => {
    const h = await harness();
    const sessions = [
      signIn(h.store, ANA, 0, "10.0.0.1"),
      signIn(h.store, BEN, 0, "10.0.0.2"),
      signIn(h.store, ANA, 0, "10.0.0.3"),
    ];

    await h.store.endAll("backend-stopped", 5);

    const entries = h.entries();
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        eventType: "session-end",
        outcome: "Succeeded",
        reason: "The Rackwalk_Backend stopped.",
      });
    }
    expect(entries.map((entry) => entry.clientIp).sort()).toEqual([
      "10.0.0.1",
      "10.0.0.2",
      "10.0.0.3",
    ]);
    const keys = sessions.map(({ session }) => session.key).sort();
    expect([...h.vaultEnded].sort()).toEqual(keys);
    expect([...h.socketsClosed].sort()).toEqual(keys);
    expect(h.store.size).toBe(0);
    for (const { cookieValue } of sessions) {
      expect(h.store.lookup(cookieValue, 6)).toBeUndefined();
    }
  });
});
