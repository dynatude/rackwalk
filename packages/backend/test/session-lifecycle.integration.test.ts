// Integration test of the Session lifecycle (access-and-audit tasks.md, task 9.5; Req 1.7, 1.8,
// 1.12, 1.13, 1.14, 3.6, 4.1). The whole backend runs in-process through `createBackend` behind the
// access gate, with one small seeded simulated Cloud_Connection, the fake Identity_Provider, and a
// MemoryAuditOutput (`test/support/signed-in-backend.ts`). The Session_Idle_Timeout is 5 minutes
// and the Session_Max_Lifetime 1 hour, the smallest values of their ranges.
//
// The Session sweeper, the Session deadlines, the adapters, the State_Sync, and the scheduler run
// on one fake clock with fake timers (`test/support/fake-runtime.ts`), which only the test moves,
// so the deadlines are exact. HTTP and the State_Sync socket run on real time, and the test waits
// on real events only (a registered socket, a closed socket), never a fixed sleep.
//
// Each test signs a User in through the sign-in routes, connects the User's simulated
// Cloud_Identity through the Cloud_Sign_In start route, and opens a State_Sync socket. Then:
// - activity reports (`POST /api/session/activity`) every 4 minutes keep the Session open well past
//   the Session_Idle_Timeout, while other requests do not count as activity (Req 1.7, 1.12);
// - without activity reports the sweeper ends the Session at the Session_Idle_Timeout: its socket
//   closes with 4401 within 5 seconds of the deadline, the next request is a 401, a
//   `session-timeout` Audit_Entry with the outcome Timed_Out is written, and the Cloud_Identity
//   credentials are deleted (Req 1.7, 1.13, 3.6, 4.1);
// - the Session_Max_Lifetime ends a Session despite activity reports, with the same effects
//   (Req 1.14, 1.13, 3.6, 4.1);
// - sign-out ends the Session at once, without the clock moving, with a `sign-out` Audit_Entry
//   with the outcome Succeeded (Req 1.8, 1.13, 3.6, 4.1).
import { once } from "node:events";
import {
  ACCESS_ROUTES,
  AUTH_PATHS,
  type ConnectionId,
  SESSION_ENDED_CLOSE_CODE,
  type SessionInfo,
  STATE_SYNC_PATH,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { sessionKeyOf, userIdOf } from "../src/auth/session-store.js";
import type { Backend, BackendProblem } from "../src/backend.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import { TEST_ACCESS_CONFIG, TEST_AUDIT_CONFIG } from "./support/access-config.js";
import { type FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import type { MemoryAuditOutput } from "./support/memory-audit-output.js";
import { createSignedInBackend, type SignedInUser } from "./support/signed-in-backend.js";

/** The fake clock's time at startup: 2026-11-28T09:00:00Z. */
const START = Date.UTC(2026, 10, 28, 9, 0, 0);
const MINUTE = 60_000;
const IDLE_TIMEOUT_MINUTES = 5;
const MAX_LIFETIME_HOURS = 1;
const IDLE_TIMEOUT = IDLE_TIMEOUT_MINUTES * MINUTE;
const MAX_LIFETIME = MAX_LIFETIME_HOURS * 60 * MINUTE;
/** Req 1.13: the sockets of an ended Session close within 5 seconds. */
const CLOSE_WITHIN_MS = 5_000;
/** The interval between the activity reports of a busy User, well inside the idle timeout. */
const ACTIVITY_EVERY = 4 * MINUTE;

const LAB = "lab" as ConnectionId;

const CONFIG = {
  access: {
    ...TEST_ACCESS_CONFIG,
    sessionIdleTimeoutMinutes: IDLE_TIMEOUT_MINUTES,
    sessionMaxLifetimeHours: MAX_LIFETIME_HOURS,
  },
  audit: TEST_AUDIT_CONFIG,
  // The longest Refresh_Interval, so moving the fake clock through an hour runs few refreshes.
  refreshIntervalSeconds: 300,
  storage: { sqlitePath: ":memory:" },
  cloudConnections: [
    {
      id: LAB,
      name: "Lab",
      adapterType: "simulated",
      simulated: {
        seed: 9_005,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 2,
      },
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

interface Run {
  readonly backend: Backend;
  readonly url: string;
  readonly time: FakeTime;
  readonly audit: MemoryAuditOutput;
  readonly problems: BackendProblem[];
  readonly signIn: (role: "Member" | "Administrator") => Promise<SignedInUser>;
}

const backends: Backend[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  for (const backend of backends.splice(0)) {
    await backend.stop();
  }
});

async function started(): Promise<Run> {
  const { time, ticker } = fakeAdapterRuntime(START);
  const problems: BackendProblem[] = [];
  const signedIn = await createSignedInBackend(CONFIG, EXTENSION_MODULES, time, {
    timers: time,
    ticker,
    env: {},
    listen: { host: "127.0.0.1", port: 0 },
    onProblem: (problem) => problems.push(problem),
  });
  backends.push(signedIn.backend);
  const { url } = await signedIn.start();
  await flush();
  return {
    backend: signedIn.backend,
    url,
    time,
    audit: signedIn.auditOutput,
    problems,
    signIn: (role) => signedIn.signIn(role),
  };
}

/** Lets every settled refresh attempt and Session end be handled while the fake clock stands still. */
async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((done) => setImmediate(done));
  }
}

/** Moves the fake clock to `target` in steps of at most `step`, flushing after each step. */
async function advanceTo(time: FakeTime, target: number, step = 10_000): Promise<void> {
  while (time.now() < target) {
    time.advance(Math.min(step, target - time.now()));
    await flush();
  }
}

/** Waits, on real time, until the condition holds; fails after `timeoutMs`. */
async function until(condition: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting until ${what}.`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

// ---------------------------------------------------------------------------------------------
// Requests of a signed-in User
// ---------------------------------------------------------------------------------------------

/** `POST /api/session/activity` with the Session cookie and the expected Origin. */
async function reportActivity(run: Run, user: SignedInUser): Promise<number> {
  const response = await fetch(`${run.url}${ACCESS_ROUTES.activity}`, {
    method: "POST",
    headers: user.headers,
  });
  await response.arrayBuffer();
  return response.status;
}

/** `GET /api/session`: the status, and the SessionInfo where the answer is 200. */
async function sessionInfo(
  run: Run,
  user: SignedInUser,
): Promise<{ status: number; info?: SessionInfo }> {
  const response = await fetch(`${run.url}${ACCESS_ROUTES.session}`, {
    headers: { cookie: user.cookie },
  });
  if (response.status !== 200) {
    await response.arrayBuffer();
    return { status: response.status };
  }
  return { status: 200, info: (await response.json()) as SessionInfo };
}

/** The credentials that the vault would give the Operation_Service for the User and Lab. */
function credentialsOf(run: Run, user: SignedInUser) {
  return run.backend.vault.credentialsFor(
    sessionKeyOf(user.cookieValue),
    userIdOf(user.identity),
    LAB,
  );
}

/** Connects the User's simulated Cloud_Identity of Lab through the Cloud_Sign_In start route. */
async function connectCloudIdentity(run: Run, user: SignedInUser): Promise<void> {
  const path = AUTH_PATHS.cloudSignInStart.replace(":connectionId", encodeURIComponent(LAB));
  const response = await fetch(`${run.url}${path}`, {
    headers: { cookie: user.cookie },
    redirect: "manual",
  });
  await response.arrayBuffer();
  expect(response.status).toBe(200);
  expect(credentialsOf(run, user)).toBeDefined();
  const { info } = await sessionInfo(run, user);
  expect(info?.cloudIdentities.find(({ connectionId }) => connectionId === LAB)).toMatchObject({
    state: "connected",
    identityName: `Simulated identity of ${user.identity.displayName}`,
  });
}

interface OpenSocket {
  readonly socket: WebSocket;
  /** Resolves with the close code once the socket closes. */
  readonly closed: Promise<number>;
  isOpen(): boolean;
}

/** Opens a State_Sync socket of the User and waits until the hub registered it. */
async function openSocket(run: Run, user: SignedInUser): Promise<OpenSocket> {
  const before = run.backend.hub.clientCount;
  const socket = new WebSocket(`${run.url.replace(/^http/, "ws")}${STATE_SYNC_PATH}`, {
    headers: user.headers,
  });
  sockets.push(socket);
  let open = true;
  const closed = once(socket, "close").then(([code]) => {
    open = false;
    return code as number;
  });
  await once(socket, "open");
  await until(() => run.backend.hub.clientCount === before + 1, "the hub registered the socket");
  return { socket, closed, isOpen: () => open && socket.readyState === WebSocket.OPEN };
}

/** The close code of the socket, which must close within 5 seconds of real time (Req 1.13). */
async function closedWithin5Seconds(open: OpenSocket): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, fail) => {
    timer = setTimeout(
      () => fail(new Error("The socket of the ended Session did not close within 5 seconds.")),
      CLOSE_WITHIN_MS,
    );
  });
  try {
    return await Promise.race([open.closed, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The recorded Audit_Entries of the User's Session ends. */
function endEntriesOf(run: Run, user: SignedInUser): Record<string, unknown>[] {
  return (run.audit.entries as Record<string, unknown>[]).filter((entry) => {
    const type = entry.eventType;
    const subject = (entry.user as { identity?: { subject?: string } } | undefined)?.identity
      ?.subject;
    return (
      subject === user.identity.subject &&
      (type === "sign-out" || type === "session-timeout" || type === "session-end")
    );
  });
}

/** The fields that every Session-end entry of the User carries. */
function sessionEndFields(user: SignedInUser) {
  return {
    record: "rackwalk-audit",
    user: {
      identity: { issuer: user.identity.issuer, subject: user.identity.subject },
      displayName: user.identity.displayName,
    },
    role: user.role,
    action: expect.any(String),
    clientIp: expect.any(String),
    id: expect.any(String),
    timestamp: expect.any(String),
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

const TEST_TIMEOUT_MS = 60_000;

describe("the Session lifecycle on a started backend", () => {
  it(
    "Req 1.7, 1.12: activity reports keep a Session open past the Session_Idle_Timeout",
    async () => {
      const run = await started();
      const user = await run.signIn("Member");
      await connectCloudIdentity(run, user);
      const socket = await openSocket(run, user);

      // Three idle timeouts long, with an activity report every 4 minutes.
      const end = START + 3 * IDLE_TIMEOUT;
      while (run.time.now() + ACTIVITY_EVERY <= end) {
        await advanceTo(run.time, run.time.now() + ACTIVITY_EVERY);
        expect(await reportActivity(run, user)).toBe(204);
      }
      await advanceTo(run.time, end);
      expect(run.time.now()).toBeGreaterThan(START + IDLE_TIMEOUT);

      expect((await sessionInfo(run, user)).status).toBe(200);
      expect(socket.isOpen()).toBe(true);
      expect(credentialsOf(run, user)).toBeDefined();
      expect(run.backend.sessions.size).toBe(1);
      expect(endEntriesOf(run, user)).toEqual([]);
      expect(run.problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 1.7, 1.13, 3.6, 4.1: without activity reports the Session ends at the Session_Idle_Timeout, its socket closes with 4401 within 5 seconds, and the next request is a 401",
    async () => {
      const run = await started();
      const user = await run.signIn("Member");
      // Signing in moves no fake time, so the Session started at START.
      expect(run.time.now()).toBe(START);
      await connectCloudIdentity(run, user);
      const socket = await openSocket(run, user);
      const deadline = START + IDLE_TIMEOUT;

      // Just before the deadline the Session is open. Requests other than activity reports do
      // not count as User activity, so this request does not move the deadline.
      await advanceTo(run.time, deadline - 1);
      expect((await sessionInfo(run, user)).status).toBe(200);
      expect(socket.isOpen()).toBe(true);
      expect(endEntriesOf(run, user)).toEqual([]);

      // The sweeper runs once a second and ends the Session without any request (Req 1.13).
      await advanceTo(run.time, deadline + 1_000, 1_000);
      expect(await closedWithin5Seconds(socket)).toBe(SESSION_ENDED_CLOSE_CODE);
      expect(run.time.now() - deadline).toBeLessThanOrEqual(CLOSE_WITHIN_MS);
      expect(run.backend.hub.clientCount).toBe(0);
      expect(run.backend.sessions.size).toBe(0);

      // The Session is gone: the next request and the next activity report are 401s.
      expect((await sessionInfo(run, user)).status).toBe(401);
      expect(await reportActivity(run, user)).toBe(401);
      // Req 3.6: the Cloud_Identity credentials of the Session are deleted.
      expect(credentialsOf(run, user)).toBeUndefined();
      // Req 4.1: one Audit_Entry of the timeout, Timed_Out.
      expect(endEntriesOf(run, user)).toEqual([
        {
          ...sessionEndFields(user),
          eventType: "session-timeout",
          outcome: "Timed_Out",
          reason: "No User activity was reported within the Session_Idle_Timeout.",
        },
      ]);
      expect(run.problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 1.14, 1.13, 3.6, 4.1: the Session_Max_Lifetime ends a Session despite activity reports",
    async () => {
      const run = await started();
      const user = await run.signIn("Administrator");
      await connectCloudIdentity(run, user);
      const socket = await openSocket(run, user);
      const deadline = START + MAX_LIFETIME;

      // Activity every 4 minutes up to the last report before the maximum lifetime, so the idle
      // deadline always lies after the maximum-lifetime deadline.
      while (run.time.now() + ACTIVITY_EVERY < deadline) {
        await advanceTo(run.time, run.time.now() + ACTIVITY_EVERY);
        expect(await reportActivity(run, user)).toBe(204);
      }
      await advanceTo(run.time, deadline - 1_000);
      expect((await sessionInfo(run, user)).status).toBe(200);
      expect(await reportActivity(run, user)).toBe(204);
      expect(socket.isOpen()).toBe(true);
      expect(endEntriesOf(run, user)).toEqual([]);

      await advanceTo(run.time, deadline + 1_000, 1_000);
      expect(await closedWithin5Seconds(socket)).toBe(SESSION_ENDED_CLOSE_CODE);
      expect(run.time.now() - deadline).toBeLessThanOrEqual(CLOSE_WITHIN_MS);
      expect(run.backend.sessions.size).toBe(0);

      expect(await reportActivity(run, user)).toBe(401);
      expect((await sessionInfo(run, user)).status).toBe(401);
      expect(credentialsOf(run, user)).toBeUndefined();
      expect(endEntriesOf(run, user)).toEqual([
        {
          ...sessionEndFields(user),
          eventType: "session-timeout",
          outcome: "Timed_Out",
          reason: "The Session reached the Session_Max_Lifetime.",
        },
      ]);
      expect(run.problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "Req 1.8, 1.13, 3.6, 4.1: sign-out ends the Session at once",
    async () => {
      const run = await started();
      const user = await run.signIn("Member");
      // A second User's Session stays open when the first signs out.
      const other = await run.signIn("Member");
      await connectCloudIdentity(run, user);
      await connectCloudIdentity(run, other);
      const socket = await openSocket(run, user);
      const otherSocket = await openSocket(run, other);

      const response = await fetch(`${run.url}${AUTH_PATHS.signOut}`, {
        method: "POST",
        headers: user.headers,
      });
      expect(response.status).toBe(200);
      expect(((await response.json()) as { redirectTo: string }).redirectTo).toBe(
        AUTH_PATHS.signedOut,
      );

      // Without the fake clock moving: the socket closes with 4401, and the cookie is invalid.
      expect(await closedWithin5Seconds(socket)).toBe(SESSION_ENDED_CLOSE_CODE);
      expect(run.time.now()).toBe(START);
      expect((await sessionInfo(run, user)).status).toBe(401);
      expect(await reportActivity(run, user)).toBe(401);
      expect(credentialsOf(run, user)).toBeUndefined();
      expect(endEntriesOf(run, user)).toEqual([
        { ...sessionEndFields(user), eventType: "sign-out", outcome: "Succeeded" },
      ]);

      // The other User's Session, socket, and Cloud_Identity are untouched.
      expect((await sessionInfo(run, other)).status).toBe(200);
      expect(otherSocket.isOpen()).toBe(true);
      expect(credentialsOf(run, other)).toBeDefined();
      expect(endEntriesOf(run, other)).toEqual([]);
      expect(run.backend.sessions.size).toBe(1);
      expect(run.problems).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
