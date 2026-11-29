// The SessionStore, the Session deadline, and the sweeper (access-and-audit design.md, design
// choices 2, 5, and 20; "SessionStore and the sweeper"; Data Models, "Backend: Session, identity,
// and vault records"; Req 1.3, 1.7, 1.8, 1.13, 1.14, 3.6, 4.1).
//
// A Session is an in-memory record. At sign-in `start` draws 32 random bytes for the cookie value
// and a separate random `tag`, and keys the record by the base64url SHA-256 of the cookie value.
// The store keeps only that hash, so a memory dump holds no usable cookie value, and every sign-in
// gets a new Session identifier (no session fixation). The cookie value leaves the store once, as
// the return value of `start`.
//
// Pure core: `sessionDeadline` is the earlier of the idle deadline (`lastActivityAt +
// idleTimeout`) and the maximum-lifetime deadline (`startedAt + maxLifetime`); `timeoutCause` says
// which of the two ends the Session. `lastActivityAt` starts at `startedAt` and moves only with an
// activity report (Req 1.7, 1.12, 1.14).
//
// Shell: `lookup` ends a Session whose deadline has passed and finds nothing for it, the sweeper
// ends every Session past its deadline once a second even when no request arrives, and `endAll`
// ends every Session when the Rackwalk_Backend stops (design choice 20). Ending a Session, by any
// cause, runs the steps of design choice 5 through narrow injected collaborators:
//   1. write the Audit_Entry: `session-timeout` (Timed_Out) for the two timeouts, `sign-out`
//      (Succeeded), or `session-end` (Succeeded, "The Rackwalk_Backend stopped.") for a stop;
//      a failed write is reported to `onProblem` and the Session still ends (Req 4.1, 4.8);
//   2. delete the Session record, which invalidates the cookie (Req 1.8);
//   3. end the Session's Cloud_Identities, which deletes their credentials and revokes them where
//      the provider can (Req 3.6), and drop its pending Cloud_Sign_Ins;
//   4. close the Session's State_Sync sockets with the close code 4401 (Req 1.13).
// A Session that is ending is no longer found by `lookup`, so a request that arrives during the
// audit write is already unauthenticated. The sockets are closed without waiting for the
// provider's revocation, which can take up to 5 seconds, so they close within the 5 seconds of
// Req 1.13.
//
// The clock and the timers come from `adapters/runtime.ts`, so tests run on fake time.
import { createHash, randomBytes } from "node:crypto";
import type { Brand, Role } from "@rackwalk/contract";
import type { Clock, Timers } from "../adapters/runtime.js";
import type { AuditEvent } from "../audit/audit-entry.js";
import type { AuditWriteResult } from "../audit/audit-log.js";
import type { SecretText } from "../config/secrets.js";

// ---------------------------------------------------------------------------------------------
// Identifiers and records
// ---------------------------------------------------------------------------------------------

/** The identity of a User: the JSON of `[issuer, subject]`, which is unambiguous. */
export type UserId = Brand<string, "UserId">;

/** The key of a Session: the base64url SHA-256 of the Session cookie value (design choice 2). */
export type SessionKey = Brand<string, "SessionKey">;

/** A User as the Identity_Provider confirmed them at sign-in. */
export interface UserIdentity {
  readonly issuer: string;
  readonly subject: string;
  /** The displayed name, from the first present claim of `displayNameClaims`. */
  readonly displayName: string;
}

/** One Session (design.md, Data Models). Times are epoch milliseconds. */
export interface Session {
  readonly key: SessionKey;
  /** A second random value of the Session, never the cookie and not usable as one. */
  readonly tag: string;
  readonly userId: UserId;
  readonly identity: UserIdentity;
  /** The Identity_Provider groups read at sign-in (Req 1.3); never sent to a client. */
  readonly groups: readonly string[];
  readonly role: Role;
  readonly startedAt: number;
  /** Starts at `startedAt`; moves only with an activity report (Req 1.7, 1.12). */
  readonly lastActivityAt: number;
  /** The client IP address of the Session's most recent request (design choice 13). */
  readonly lastRequestIp: string;
  /** The ID token, only for the end-session URL at sign-out. */
  readonly idToken: SecretText;
}

/** The two Session limits in milliseconds: the Session_Idle_Timeout and Session_Max_Lifetime. */
export interface SessionLimits {
  readonly idleTimeout: number;
  readonly maxLifetime: number;
}

/** Why a Session ends. */
export type SessionEndCause = "sign-out" | "idle-timeout" | "max-lifetime" | "backend-stopped";

/** The UserId of an identity: the JSON of `[issuer, subject]`. */
export function userIdOf(identity: Pick<UserIdentity, "issuer" | "subject">): UserId {
  return JSON.stringify([identity.issuer, identity.subject]) as UserId;
}

/** The SessionKey of a cookie value: the base64url SHA-256 of its UTF-8 bytes. */
export function sessionKeyOf(cookieValue: string): SessionKey {
  return createHash("sha256").update(cookieValue, "utf8").digest("base64url") as SessionKey;
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The random bytes of the Session cookie value (design choice 2). */
export const SESSION_COOKIE_BYTES = 32;

/** The random bytes of the Session tag. */
export const SESSION_TAG_BYTES = 16;

/** The period of the sweeper: 1 second (design choice 5). */
export const SESSION_SWEEP_INTERVAL_MS = 1_000;

/**
 * The longest cookie value that `lookup` hashes. A value that `start` returns is 43 characters;
 * anything much longer cannot be a Session cookie and is not hashed.
 */
const MAX_COOKIE_VALUE_LENGTH = 128;

// ---------------------------------------------------------------------------------------------
// Pure core
// ---------------------------------------------------------------------------------------------

/**
 * The time at which the Session ends: the earlier of `lastActivityAt + idleTimeout` and
 * `startedAt + maxLifetime` (pure; design choice 5, Req 1.7, 1.14). A lookup at or after this
 * time finds no Session.
 */
export function sessionDeadline(
  session: Pick<Session, "startedAt" | "lastActivityAt">,
  limits: SessionLimits,
): number {
  return Math.min(
    session.lastActivityAt + limits.idleTimeout,
    session.startedAt + limits.maxLifetime,
  );
}

/**
 * Which limit sets the deadline (pure): `idle-timeout` where the idle deadline comes first,
 * otherwise `max-lifetime`, which also wins a tie.
 */
export function timeoutCause(
  session: Pick<Session, "startedAt" | "lastActivityAt">,
  limits: SessionLimits,
): "idle-timeout" | "max-lifetime" {
  return session.lastActivityAt + limits.idleTimeout < session.startedAt + limits.maxLifetime
    ? "idle-timeout"
    : "max-lifetime";
}

// ---------------------------------------------------------------------------------------------
// Collaborators
// ---------------------------------------------------------------------------------------------

/** The part of the AuditLog that the store writes to. */
export interface SessionAuditWriter {
  write(event: AuditEvent): Promise<AuditWriteResult>;
}

/** The part of the CloudIdentityVault that the store calls when a Session ends (Req 3.6). */
export interface SessionCloudIdentities {
  /** Deletes the Session's credentials at once; resolves once the revocations ended. */
  endSession(key: SessionKey): Promise<void>;
}

/** The part of the PendingCloudSignInStore that the store calls when a Session ends. */
export interface SessionPendingCloudSignIns {
  endSession(key: SessionKey): void;
}

/**
 * The part of the Operation_Service that the store calls when a Session ends: it drops the
 * Session's Operation list and cached Operation_Permissions (vm-operations design, "auth/").
 */
export interface SessionOperationsEnder {
  endSession(key: SessionKey): void;
}

/** The part of SessionClients that the store calls when a Session ends (Req 1.13). */
export interface SessionSockets {
  /** Unregisters each socket of the Session from the hub and closes it with 4401. */
  closeAll(key: SessionKey): void;
}

/** A step of a Session end that failed; the other steps ran regardless. Holds no secret. */
export type SessionStoreProblem =
  | {
      readonly kind: "session-end-audit-failed";
      readonly cause: SessionEndCause;
      readonly problem: string;
    }
  | {
      readonly kind: "session-end-step-failed";
      readonly step: "cloud-identities" | "pending-cloud-sign-ins" | "operations" | "sockets";
      readonly cause: SessionEndCause;
      readonly errorCode: string;
      readonly problem: string;
    }
  | { readonly kind: "sweep-failed"; readonly errorCode: string; readonly problem: string };

export interface SessionStoreOptions {
  readonly limits: SessionLimits;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly audit: SessionAuditWriter;
  readonly cloudIdentities: SessionCloudIdentities;
  readonly sockets: SessionSockets;
  /** The pending Cloud_Sign_Ins, dropped for an ended Session; none by default. */
  readonly pendingCloudSignIns?: SessionPendingCloudSignIns;
  /** The Operation_Service, told of every ended Session; none by default. */
  readonly operations?: SessionOperationsEnder;
  /** Draws random bytes; `crypto.randomBytes` by default. */
  readonly randomBytes?: (size: number) => Buffer;
  /** Receives every problem as it is recorded, for example to log it. */
  readonly onProblem?: (problem: SessionStoreProblem) => void;
}

/** What `start` takes: the confirmed sign-in and the assigned Role (Req 1.3). */
export interface SessionStartInput {
  readonly identity: UserIdentity;
  readonly groups: readonly string[];
  readonly role: Role;
  readonly idToken: SecretText;
  readonly ip: string;
  readonly now: number;
}

/** What `start` returns: the cookie value, given out once, and the new Session. */
export interface SessionStartResult {
  readonly cookieValue: string;
  readonly session: Session;
}

// ---------------------------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------------------------

type StoredSession = { -readonly [K in keyof Session]: Session[K] };

/** A short, secret-free description of a thrown value: its error code or name, never its message. */
function errorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
  }
  return "non-error-value";
}

function checkLimits(limits: SessionLimits): void {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`The Session limit ${name} must be a positive whole number of ms.`);
    }
  }
}

/** The in-memory Sessions of the Rackwalk_Backend (design choices 2, 5, and 20). */
export class SessionStore {
  readonly #limits: SessionLimits;
  readonly #clock: Clock;
  readonly #timers: Timers;
  readonly #audit: SessionAuditWriter;
  readonly #cloudIdentities: SessionCloudIdentities;
  readonly #sockets: SessionSockets;
  readonly #pendingCloudSignIns: SessionPendingCloudSignIns | undefined;
  readonly #operations: SessionOperationsEnder | undefined;
  readonly #randomBytes: (size: number) => Buffer;
  readonly #onProblem: ((problem: SessionStoreProblem) => void) | undefined;
  /** The open Sessions by key; a Session that is ending stays here until its record is deleted. */
  readonly #sessions = new Map<SessionKey, StoredSession>();
  /** The Sessions that are ending, with the promise of their end. */
  readonly #ending = new Map<SessionKey, Promise<void>>();
  #cancelSweep: (() => void) | undefined;

  constructor(options: SessionStoreOptions) {
    checkLimits(options.limits);
    this.#limits = Object.freeze({ ...options.limits });
    this.#clock = options.clock;
    this.#timers = options.timers;
    this.#audit = options.audit;
    this.#cloudIdentities = options.cloudIdentities;
    this.#sockets = options.sockets;
    this.#pendingCloudSignIns = options.pendingCloudSignIns;
    this.#operations = options.operations;
    this.#randomBytes = options.randomBytes ?? randomBytes;
    this.#onProblem = options.onProblem;
  }

  /** The Session limits in milliseconds. */
  get limits(): SessionLimits {
    return this.#limits;
  }

  /** The number of open Sessions, without those that are ending. */
  get size(): number {
    return this.#sessions.size - this.#ending.size;
  }

  /**
   * Starts a Session for a confirmed sign-in (Req 1.3) with a new Session identifier, and returns
   * the cookie value, which the store does not keep (design choice 2).
   */
  start(input: SessionStartInput): SessionStartResult {
    let cookieValue = this.#newRandom(SESSION_COOKIE_BYTES);
    let key = sessionKeyOf(cookieValue);
    while (this.#sessions.has(key)) {
      cookieValue = this.#newRandom(SESSION_COOKIE_BYTES);
      key = sessionKeyOf(cookieValue);
    }
    const stored: StoredSession = {
      key,
      tag: this.#newRandom(SESSION_TAG_BYTES),
      userId: userIdOf(input.identity),
      identity: Object.freeze({
        issuer: input.identity.issuer,
        subject: input.identity.subject,
        displayName: input.identity.displayName,
      }),
      groups: Object.freeze([...input.groups]),
      role: input.role,
      startedAt: input.now,
      lastActivityAt: input.now,
      lastRequestIp: input.ip,
      idToken: input.idToken,
    };
    this.#sessions.set(key, stored);
    return { cookieValue, session: snapshot(stored) };
  }

  /**
   * The Session of a cookie value, or none where the value names no open Session. A Session whose
   * deadline has passed (`now` at or after it) is ended with its timeout cause and not found
   * (Req 1.7, 1.14).
   */
  lookup(cookieValue: string | undefined, now: number): Session | undefined {
    if (cookieValue === undefined || cookieValue.length === 0) return undefined;
    if (cookieValue.length > MAX_COOKIE_VALUE_LENGTH) return undefined;
    const stored = this.#live(sessionKeyOf(cookieValue), now);
    return stored === undefined ? undefined : snapshot(stored);
  }

  /**
   * Records a User activity report received at `now` (Req 1.7, 1.12): moves `lastActivityAt`
   * forward and nothing else, so the maximum lifetime stays where it was (Req 1.14). Returns false
   * where the Session is not open, including one whose deadline passed before the report.
   */
  recordActivity(key: SessionKey, now: number): boolean {
    const stored = this.#live(key, now);
    if (stored === undefined) return false;
    stored.lastActivityAt = Math.max(stored.lastActivityAt, now);
    return true;
  }

  /**
   * The Session of a key as it stands, without applying its deadline and without ending it, or
   * none where the store holds no record for the key; a Session that is ending is still found
   * until its record is deleted. For the Audit_Entry of an event that no request causes, such as
   * the expiry of a Cloud_Identity, which names the Session's User, Role, and most recent client
   * IP address (design choice 13). Access decisions use `lookup`, never this.
   */
  peek(key: SessionKey): Session | undefined {
    const stored = this.#sessions.get(key);
    return stored === undefined ? undefined : snapshot(stored);
  }

  /** Keeps the client IP address of the Session's most recent request (design choice 13). */
  recordRequest(key: SessionKey, ip: string): void {
    if (this.#ending.has(key)) return;
    const stored = this.#sessions.get(key);
    if (stored !== undefined) stored.lastRequestIp = ip;
  }

  /**
   * Ends a Session (design choice 5): writes its Audit_Entry, deletes the record, ends its
   * Cloud_Identities and pending Cloud_Sign_Ins, and closes its State_Sync sockets. Resolves once
   * every step ended, including the provider's revocations. Ending a Session that is already
   * ending returns the same promise; ending an unknown key does nothing. `_now` is the time of the
   * end; the Audit_Entry takes its time from the AuditLog's clock.
   */
  end(key: SessionKey, cause: SessionEndCause, _now: number): Promise<void> {
    const ending = this.#ending.get(key);
    if (ending !== undefined) return ending;
    const stored = this.#sessions.get(key);
    if (stored === undefined) return Promise.resolve();
    // Mark the Session as ending before the first step runs, so that neither the audit writer
    // nor anything it calls synchronously finds the Session or starts a second end.
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      started = resolve;
    });
    const promise = gate
      .then(() => this.#runEnd(stored, cause))
      .finally(() => {
        this.#ending.delete(key);
      });
    this.#ending.set(key, promise);
    started();
    return promise;
  }

  /** Ends every Session whose deadline is at or before `now` (design choice 5). */
  async sweep(now: number): Promise<void> {
    const ends: Promise<void>[] = [];
    for (const stored of this.#sessions.values()) {
      if (this.#ending.has(stored.key)) continue;
      if (now >= sessionDeadline(stored, this.#limits)) {
        ends.push(this.end(stored.key, timeoutCause(stored, this.#limits), now));
      }
    }
    await Promise.all(ends);
  }

  /** Ends every open Session because the Rackwalk_Backend stops (design choice 20). */
  async endAll(cause: "backend-stopped", now: number): Promise<void> {
    const ends: Promise<void>[] = [];
    for (const key of [...this.#sessions.keys()]) ends.push(this.end(key, cause, now));
    await Promise.all(ends);
  }

  /**
   * Starts the sweeper, which calls `sweep` with the clock's time once a second (design choice
   * 5). Starting it again while it runs does nothing. Returns the function that stops it.
   */
  startSweeper(): () => void {
    if (this.#cancelSweep === undefined) this.#scheduleSweep();
    return () => this.stopSweeper();
  }

  /** Stops the sweeper. */
  stopSweeper(): void {
    this.#cancelSweep?.();
    this.#cancelSweep = undefined;
  }

  // -- internals --------------------------------------------------------------------------------

  #newRandom(size: number): string {
    return this.#randomBytes(size).toString("base64url");
  }

  /** The open, not ending Session of `key`; ends it and gives none where its deadline passed. */
  #live(key: SessionKey, now: number): StoredSession | undefined {
    if (this.#ending.has(key)) return undefined;
    const stored = this.#sessions.get(key);
    if (stored === undefined) return undefined;
    if (now >= sessionDeadline(stored, this.#limits)) {
      void this.end(key, timeoutCause(stored, this.#limits), now);
      return undefined;
    }
    return stored;
  }

  #scheduleSweep(): void {
    this.#cancelSweep = this.#timers.setTimeout(() => {
      this.#cancelSweep = undefined;
      this.sweep(this.#clock.now()).catch((error: unknown) => {
        const code = errorCode(error);
        this.#problem({
          kind: "sweep-failed",
          errorCode: code,
          problem: `The Session sweep failed (${code}).`,
        });
      });
      this.#scheduleSweep();
    }, SESSION_SWEEP_INTERVAL_MS);
  }

  async #runEnd(stored: StoredSession, cause: SessionEndCause): Promise<void> {
    const { key } = stored;

    // 1. The Audit_Entry, before the record is deleted (Req 4.1).
    let written = false;
    try {
      written = (await this.#audit.write(endEvent(stored, cause))).ok;
    } catch {
      written = false;
    }
    if (!written) {
      this.#problem({
        kind: "session-end-audit-failed",
        cause,
        problem: `The Audit_Entry of a Session end (${cause}) could not be written; the Session ended regardless.`,
      });
    }

    // 2. The record, which invalidates the cookie (Req 1.8).
    this.#sessions.delete(key);

    // 3. The Cloud_Identities (Req 3.6). The vault deletes the credentials before its first await,
    //    so the sockets below close without waiting for the provider's revocation.
    let revocations: Promise<void> = Promise.resolve();
    try {
      revocations = this.#cloudIdentities.endSession(key).catch((error: unknown) => {
        this.#stepFailed("cloud-identities", cause, error);
      });
    } catch (error) {
      this.#stepFailed("cloud-identities", cause, error);
    }
    try {
      this.#pendingCloudSignIns?.endSession(key);
    } catch (error) {
      this.#stepFailed("pending-cloud-sign-ins", cause, error);
    }
    try {
      this.#operations?.endSession(key);
    } catch (error) {
      this.#stepFailed("operations", cause, error);
    }

    // 4. The State_Sync sockets, closed with 4401 (Req 1.13).
    try {
      this.#sockets.closeAll(key);
    } catch (error) {
      this.#stepFailed("sockets", cause, error);
    }

    await revocations;
  }

  #stepFailed(
    step: "cloud-identities" | "pending-cloud-sign-ins" | "operations" | "sockets",
    cause: SessionEndCause,
    error: unknown,
  ): void {
    const code = errorCode(error);
    this.#problem({
      kind: "session-end-step-failed",
      step,
      cause,
      errorCode: code,
      problem: `The step ${step} of a Session end (${cause}) failed (${code}).`,
    });
  }

  #problem(problem: SessionStoreProblem): void {
    try {
      this.#onProblem?.(problem);
    } catch {
      // A listener that throws must not stop a Session end.
    }
  }
}

/** A frozen copy of a stored Session, so callers never see later changes or change the record. */
function snapshot(stored: StoredSession): Session {
  return Object.freeze({ ...stored });
}

/** The AuditEvent of a Session end (Req 4.1; design choices 5 and 20). */
function endEvent(stored: StoredSession, cause: SessionEndCause): AuditEvent {
  const base = {
    user: stored.identity,
    role: stored.role,
    clientIp: stored.lastRequestIp,
  };
  switch (cause) {
    case "sign-out":
      return { ...base, type: "sign-out" };
    case "idle-timeout":
    case "max-lifetime":
      return { ...base, type: "session-timeout", cause };
    case "backend-stopped":
      return { ...base, type: "session-end", cause };
  }
}
