// Sessions for the server-level tests (access-and-audit tasks.md, task 7.2). `createTestSessions`
// builds a real SessionStore with a real AuditLog over an opened MemoryAuditOutput, and with
// collaborators that record the Session ends: the Cloud_Identities and the State_Sync sockets of a
// Session. `start` begins a Session of a given Role and returns the `cookie` header that a request
// or a socket sends, so a test reaches the routes behind the access gate (`src/auth/gate.ts`)
// without the sign-in routes. `startTestSession` does the same in any SessionStore, such as the
// `sessions` of a backend that `createBackend` wired (task 7.3).
//
// The store runs on the clock and timers that the test passes, the system ones by default. The
// sweeper is not started; a test that needs it calls `store.startSweeper()` and stops it again.

import type { Role } from "@rackwalk/contract";
import {
  type Clock,
  SYSTEM_CLOCK,
  SYSTEM_TIMERS,
  type Timers,
} from "../../src/adapters/runtime.js";
import { type AuditLog, createAuditLog } from "../../src/audit/audit-log.js";
import { SESSION_COOKIE_NAME } from "../../src/auth/gate.js";
import {
  type Session,
  type SessionKey,
  type SessionLimits,
  type SessionSockets,
  SessionStore,
  type UserIdentity,
} from "../../src/auth/session-store.js";
import { SecretText } from "../../src/config/secrets.js";
import { MemoryAuditOutput } from "./memory-audit-output.js";

/** The default limits: the Session_Idle_Timeout and Session_Max_Lifetime defaults (30 min, 12 h). */
export const TEST_SESSION_LIMITS: SessionLimits = Object.freeze({
  idleTimeout: 30 * 60_000,
  maxLifetime: 12 * 60 * 60_000,
});

/** The issuer of every test identity. */
export const TEST_ISSUER = "https://idp.test.invalid/realms/rackwalk";

/** The client IP address recorded at the start of a test Session. */
export const TEST_CLIENT_IP = "127.0.0.1";

export interface TestSessionsOptions {
  readonly clock?: Clock;
  readonly timers?: Timers;
  readonly limits?: SessionLimits;
  /**
   * The State_Sync sockets that a Session end closes, such as a `SessionClients`; the store calls
   * its `closeAll` after recording the key in `socketsClosed`. None by default.
   */
  readonly sockets?: SessionSockets;
}

export interface StartTestSessionOptions {
  /** The identity; a fresh one per Session by default. */
  readonly identity?: UserIdentity;
  /** The Identity_Provider groups kept in the Session. */
  readonly groups?: readonly string[];
  /** The client IP address recorded at the start. */
  readonly ip?: string;
}

export interface TestSession {
  /** The `cookie` header value, `__Host-rackwalk-session=<value>`. */
  readonly cookie: string;
  /** The Session cookie value itself. */
  readonly cookieValue: string;
  readonly session: Session;
}

export interface TestSessions {
  readonly store: SessionStore;
  readonly audit: AuditLog;
  /** The opened output of `audit`, which records every Audit_Entry line. */
  readonly output: MemoryAuditOutput;
  /** The Session keys whose Cloud_Identities were ended, in order. */
  readonly cloudIdentitiesEnded: readonly SessionKey[];
  /** The Session keys whose State_Sync sockets were closed, in order. */
  readonly socketsClosed: readonly SessionKey[];
  /** Starts a Session of `role` at the clock's time. */
  start(role: Role, options?: StartTestSessionOptions): TestSession;
}

/** The `cookie` header that carries a Session cookie value. */
export function sessionCookieHeader(cookieValue: string): string {
  return `${SESSION_COOKIE_NAME}=${cookieValue}`;
}

/** A SessionStore with an in-memory AuditLog for the server-level tests (file header). */
export async function createTestSessions(options: TestSessionsOptions = {}): Promise<TestSessions> {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const output = new MemoryAuditOutput();
  await output.open();
  const audit = createAuditLog({ output, clock });
  const cloudIdentitiesEnded: SessionKey[] = [];
  const socketsClosed: SessionKey[] = [];
  const store = new SessionStore({
    limits: options.limits ?? TEST_SESSION_LIMITS,
    clock,
    timers: options.timers ?? SYSTEM_TIMERS,
    audit,
    cloudIdentities: {
      async endSession(key) {
        cloudIdentitiesEnded.push(key);
      },
    },
    sockets: {
      closeAll(key) {
        socketsClosed.push(key);
        options.sockets?.closeAll(key);
      },
    },
  });

  return {
    store,
    audit,
    output,
    cloudIdentitiesEnded,
    socketsClosed,
    start(role, startOptions = {}) {
      return startTestSession(store, role, clock, startOptions);
    },
  };
}

let sessionCounter = 0;

/**
 * Starts a Session of `role` at the clock's time in any SessionStore, such as the one of a backend
 * that `createBackend` wired (`backend.sessions`), without the sign-in routes.
 */
export function startTestSession(
  store: Pick<SessionStore, "start">,
  role: Role,
  clock: Clock = SYSTEM_CLOCK,
  options: StartTestSessionOptions = {},
): TestSession {
  sessionCounter += 1;
  const counter = sessionCounter;
  const identity = options.identity ?? {
    issuer: TEST_ISSUER,
    subject: `test-subject-${counter}`,
    displayName: `Test ${role} ${counter}`,
  };
  const { cookieValue, session } = store.start({
    identity,
    groups: options.groups ?? [],
    role,
    idToken: new SecretText(`test-id-token-${counter}`),
    ip: options.ip ?? TEST_CLIENT_IP,
    now: clock.now(),
  });
  return { cookie: sessionCookieHeader(cookieValue), cookieValue, session };
}
