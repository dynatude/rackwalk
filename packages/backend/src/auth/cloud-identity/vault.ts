// The Cloud_Identity vault (access-and-audit design.md, design choice 11; "CloudSignInFlow, the
// vault, and the Cloud_Identity routes"; Req 3.2, 3.5, 3.6, 3.7, 3.8, 3.13, 3.14).
//
// The vault holds, per Session key and Cloud_Connection identifier, at most one record: a
// `connected` record with the credentials, the Cloud_Identity name that the provider reports, the
// time the credentials were issued, their expiry where they have one, and whether the provider
// renews them without the User; or an `expired` record with the name only.
//
// Pure core: `vaultReduce` folds one VaultEvent into a VaultState, `readCredentials` answers the
// isolation question of Req 3.13, and `renewAt` gives the renewal time (Req 3.7). None of them
// reads a clock or does I/O.
//
// Impure shell: `CloudIdentityVault` keeps the current VaultState, runs the renewal and expiry
// timers on the injected `Timers`, calls the flow's `renew` and `revoke`, and reports each
// connect, renewal failure, expiry, and removal to an injected listener, which the composition
// root turns into the Audit_Entry and the status push (task 9.1).
//
// The vault keeps everything in memory. It writes nothing to SQLite, a file, or a log (Req 3.14);
// a failed revocation or renewal reaches `onProblem` as an error code only, never a credential.
import type { CloudIdentityStatus, CloudSignInDescriptor, ConnectionId } from "@rackwalk/contract";
import type { Clock, Timers } from "../../adapters/runtime.js";
import type { SessionKey, UserId } from "../session-store.js";
import type { CloudCredentials } from "./credentials.js";

// ---------------------------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------------------------

// `UserId` (the JSON of `[issuer, subject]`) and `SessionKey` (the base64url SHA-256 of the
// Session cookie value) belong to `session-store.ts`; they are re-exported here, type-only, for
// the modules and tests that import them from the vault.
export type { SessionKey, UserId } from "../session-store.js";

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** The longest lead with which a renewable Cloud_Identity is renewed before its expiry: 5 minutes. */
export const RENEWAL_LEAD_MS = 5 * 60_000;

/** The wait before a failed renewal is tried again: 30 seconds. */
export const RENEWAL_RETRY_MS = 30_000;

/** The longest wait for the provider's revocation at a disconnect or a Session end: 5 seconds. */
export const REVOKE_TIMEOUT_MS = 5_000;

// ---------------------------------------------------------------------------------------------
// Pure core
// ---------------------------------------------------------------------------------------------

/** A Cloud_Identity whose credentials the vault holds. */
export interface ConnectedVaultRecord {
  readonly state: "connected";
  /** The name of the Cloud_Identity as the provider reports it (Req 3.2). */
  readonly identityName: string;
  readonly credentials: CloudCredentials;
  /** When the current credentials were issued, in epoch milliseconds. */
  readonly issuedAt: number;
  /** When the current credentials expire, in epoch milliseconds; absent where they do not. */
  readonly expiresAt?: number;
  /** Whether the provider renews the credentials without the User (Req 3.7). */
  readonly renewable: boolean;
}

/** A Cloud_Identity whose credentials expired without renewal; the vault holds no credentials. */
export interface ExpiredVaultRecord {
  readonly state: "expired";
  readonly identityName: string;
}

export type VaultRecord = ConnectedVaultRecord | ExpiredVaultRecord;

/** The records of one Session, and the User whom the Session belongs to. */
export interface VaultSessionEntry {
  readonly userId: UserId;
  readonly byConnection: ReadonlyMap<ConnectionId, VaultRecord>;
}

/** Every record of the vault, by Session key. A Session without records has no entry. */
export type VaultState = ReadonlyMap<SessionKey, VaultSessionEntry>;

/** The empty vault. */
export const EMPTY_VAULT_STATE: VaultState = new Map();

/** One change of the vault. */
export type VaultEvent =
  /** A Cloud_Sign_In completed (Req 3.2); replaces any record of the pair. */
  | {
      readonly kind: "connect";
      readonly key: SessionKey;
      readonly userId: UserId;
      readonly connectionId: ConnectionId;
      readonly record: ConnectedVaultRecord;
    }
  /** The provider renewed the credentials without the User (Req 3.7). */
  | {
      readonly kind: "renewed";
      readonly key: SessionKey;
      readonly connectionId: ConnectionId;
      readonly credentials: CloudCredentials;
      readonly issuedAt: number;
      readonly expiresAt: number;
    }
  /** The credentials expired without renewal (Req 3.8). */
  | { readonly kind: "expire"; readonly key: SessionKey; readonly connectionId: ConnectionId }
  /** The User disconnected the Cloud_Identity (Req 3.6). */
  | { readonly kind: "disconnect"; readonly key: SessionKey; readonly connectionId: ConnectionId }
  /** The Session ended (Req 3.6). */
  | { readonly kind: "end-session"; readonly key: SessionKey }
  /** A Cloud_Sign_In of the pair failed; no credentials of the pair stay readable (Property 7). */
  | {
      readonly kind: "sign-in-failed";
      readonly key: SessionKey;
      readonly connectionId: ConnectionId;
    };

function withRecord(
  state: VaultState,
  key: SessionKey,
  entry: VaultSessionEntry,
  connectionId: ConnectionId,
  record: VaultRecord | undefined,
): VaultState {
  const byConnection = new Map(entry.byConnection);
  if (record === undefined) byConnection.delete(connectionId);
  else byConnection.set(connectionId, record);
  const next = new Map(state);
  if (byConnection.size === 0) next.delete(key);
  else next.set(key, { userId: entry.userId, byConnection });
  return next;
}

/**
 * Folds one event into the vault state (pure; design choice 11). An event for a pair that holds no
 * record it applies to returns `state` itself, so an `expire` or a `disconnect` of an absent pair
 * changes nothing (Property 8). A `connect` for a Session key that already belongs to another User
 * is ignored, because a Session belongs to one User (Req 3.13).
 */
export function vaultReduce(state: VaultState, event: VaultEvent): VaultState {
  if (event.kind === "end-session") {
    if (!state.has(event.key)) return state;
    const next = new Map(state);
    next.delete(event.key);
    return next;
  }

  const entry = state.get(event.key);

  if (event.kind === "connect") {
    if (entry !== undefined && entry.userId !== event.userId) return state;
    const base: VaultSessionEntry = entry ?? { userId: event.userId, byConnection: new Map() };
    return withRecord(state, event.key, base, event.connectionId, event.record);
  }

  const record = entry?.byConnection.get(event.connectionId);
  if (entry === undefined || record === undefined) return state;

  switch (event.kind) {
    case "renewed":
      if (record.state !== "connected") return state;
      return withRecord(state, event.key, entry, event.connectionId, {
        ...record,
        credentials: event.credentials,
        issuedAt: event.issuedAt,
        expiresAt: event.expiresAt,
      });
    case "expire":
      if (record.state !== "connected") return state;
      return withRecord(state, event.key, entry, event.connectionId, {
        state: "expired",
        identityName: record.identityName,
      });
    case "disconnect":
      return withRecord(state, event.key, entry, event.connectionId, undefined);
    case "sign-in-failed":
      if (record.state !== "connected") return state;
      return withRecord(state, event.key, entry, event.connectionId, undefined);
  }
}

/**
 * The credentials that the vault gives for one Session, User, and Cloud_Connection: those of the
 * Session's `connected` record for that Cloud_Connection when the Session belongs to that User,
 * otherwise none (pure; Req 3.5, 3.13).
 */
export function readCredentials(
  state: VaultState,
  key: SessionKey,
  userId: UserId,
  connectionId: ConnectionId,
): CloudCredentials | undefined {
  const entry = state.get(key);
  if (entry === undefined || entry.userId !== userId) return undefined;
  const record = entry.byConnection.get(connectionId);
  return record?.state === "connected" ? record.credentials : undefined;
}

/**
 * When to renew credentials issued at `issuedAt` that expire at `expiresAt` (pure; Req 3.7):
 * `expiresAt - min(5 minutes, (expiresAt - issuedAt) / 2)`. For `issuedAt < expiresAt` the result
 * lies strictly between the two, so the renewal runs while the credentials are still valid.
 */
export function renewAt(issuedAt: number, expiresAt: number): number {
  return expiresAt - Math.min(RENEWAL_LEAD_MS, (expiresAt - issuedAt) / 2);
}

// ---------------------------------------------------------------------------------------------
// Collaborators of the shell
// ---------------------------------------------------------------------------------------------

/**
 * The step of a completed Cloud_Sign_In that the vault takes: the `connected` step of
 * `CloudSignInStep` (flow.ts).
 */
export interface VaultConnectedStep {
  readonly kind: "connected";
  readonly identityName: string;
  readonly credentials: CloudCredentials;
  readonly expiresAt?: number;
  readonly renewable: boolean;
}

/** The answer of a flow's renewal. */
export type VaultRenewal =
  | { readonly outcome: "ok"; readonly credentials: CloudCredentials; readonly expiresAt: number }
  | { readonly outcome: "failed"; readonly reason: string };

/**
 * The answer of a flow's `tokenFor` (keyless-connections design choice 9): an access token of the
 * asked scope, with the Cloud_Identity's credentials renewed where the provider rotated the
 * refresh token; or the provider's refusal, with its error code where it gave one.
 */
export type VaultScopedToken =
  | {
      readonly outcome: "ok";
      readonly token: string;
      /** When the token expires, in epoch milliseconds. */
      readonly expiresAt: number;
      /** The credentials with the rotated refresh token, to keep as a renewal. */
      readonly renewal?: { readonly credentials: CloudCredentials; readonly expiresAt: number };
    }
  | { readonly outcome: "failed"; readonly reason: string; readonly error?: string };

/** The part of a `CloudSignInFlow` (flow.ts) that the vault calls. */
export interface VaultFlow {
  renew?(credentials: CloudCredentials): Promise<VaultRenewal>;
  revoke?(credentials: CloudCredentials): Promise<void>;
  /** An access token of another `scope` for the Cloud_Identity, without the User. */
  tokenFor?(credentials: CloudCredentials, scope: string): Promise<VaultScopedToken>;
}

/** One Cloud_Connection, as the status of the Session's Cloud_Identities names it (Req 3.9). */
export interface VaultConnectionInfo {
  readonly connectionId: ConnectionId;
  readonly connectionName: string;
  /** The Cloud_Sign_In that the Cloud_Adapter offers; `null` where it offers none. */
  readonly signIn: CloudSignInDescriptor | null;
  /**
   * Set only for a Quick_Connect Cloud_Connection in the No_Reader state; the status passes it on
   * (keyless-connections design choice 8).
   */
  readonly noReader?: true;
}

/**
 * One Session that holds a connected Cloud_Identity for a Cloud_Connection, as `connectedOf`
 * lists it: no credential (keyless-connections design choice 7).
 */
export interface VaultConnectedSession {
  readonly key: SessionKey;
  readonly userId: UserId;
  readonly identityName: string;
  /** When the Cloud_Sign_In completed, in epoch milliseconds; a renewal does not change it. */
  readonly connectedAt: number;
}

/** Why a record left the vault. */
export type VaultRemovalCause = "disconnect" | "session-end";

/**
 * A change that the vault reports to its listener. None holds a credential; each names the
 * Session, the User, the Cloud_Connection, and the Cloud_Identity name.
 */
export type VaultNotice =
  | (VaultNoticeBase & { readonly kind: "connected" })
  /**
   * The vault holds renewed credentials of the pair: a renewal of the flow, or a rotated refresh
   * token kept by `tokenFor` (keyless-connections design choice 6: the readers shell runs the
   * Azure qualifying check again). The Cloud_Identity stays connected, so its status is unchanged.
   */
  | (VaultNoticeBase & { readonly kind: "renewed" })
  | (VaultNoticeBase & { readonly kind: "renewal-failed"; readonly reason: string })
  | (VaultNoticeBase & { readonly kind: "expired" })
  | (VaultNoticeBase & { readonly kind: "removed"; readonly cause: VaultRemovalCause });

export interface VaultNoticeBase {
  readonly key: SessionKey;
  readonly userId: UserId;
  readonly connectionId: ConnectionId;
  readonly identityName: string;
}

/** A problem that the vault records; none holds a credential, only an error code. */
export interface VaultProblem {
  /**
   * `revoke-failed`: the provider's revocation failed or took longer than 5 seconds; the
   * credentials were deleted regardless. `renew-threw`: the flow's renewal threw. `listener-threw`:
   * the listener threw. `session-owner-mismatch`: a connect named a Session of another User and
   * was ignored.
   */
  readonly kind: "revoke-failed" | "renew-threw" | "listener-threw" | "session-owner-mismatch";
  readonly connectionId: ConnectionId;
  readonly errorCode: string;
}

export interface CloudIdentityVaultOptions {
  readonly clock: Clock;
  readonly timers: Timers;
  /** The Cloud_Connections, in the order the status lists them. */
  readonly connections: () => readonly VaultConnectionInfo[];
  /** The Cloud_Sign_In flow of a Cloud_Connection, or none. */
  readonly flowFor: (connectionId: ConnectionId) => VaultFlow | undefined;
  /** Receives each connect, renewal, renewal failure, expiry, and removal. */
  readonly onNotice?: (notice: VaultNotice) => void;
  /** Receives every problem as it is recorded. */
  readonly onProblem?: (problem: VaultProblem) => void;
}

/** A short, secret-free description of a thrown value: its error code or name, never its message. */
function errorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
  }
  return "non-error-value";
}

/** The pending timers of one Session and Cloud_Connection. */
interface PairTimers {
  cancelRenewal: (() => void) | undefined;
  cancelExpiry: (() => void) | undefined;
}

// ---------------------------------------------------------------------------------------------
// Impure shell
// ---------------------------------------------------------------------------------------------

/**
 * The in-memory vault of Cloud_Identity credentials (design choice 11). Each call applies one
 * VaultEvent through `vaultReduce`; the shell adds the timers and the provider calls.
 */
export class CloudIdentityVault {
  readonly #clock: Clock;
  readonly #timers: Timers;
  readonly #connections: () => readonly VaultConnectionInfo[];
  readonly #flowFor: (connectionId: ConnectionId) => VaultFlow | undefined;
  readonly #onNotice: ((notice: VaultNotice) => void) | undefined;
  readonly #onProblem: ((problem: VaultProblem) => void) | undefined;
  #state: VaultState = EMPTY_VAULT_STATE;
  readonly #pending = new Map<string, PairTimers>();
  /** The connect time of each pair, by `JSON.stringify([key, connectionId])`. */
  readonly #connectedAt = new Map<string, number>();

  constructor(options: CloudIdentityVaultOptions) {
    this.#clock = options.clock;
    this.#timers = options.timers;
    this.#connections = options.connections;
    this.#flowFor = options.flowFor;
    this.#onNotice = options.onNotice;
    this.#onProblem = options.onProblem;
  }

  /**
   * The Cloud_Identity status of the Session for every Cloud_Connection (Req 3.9). It carries the
   * Cloud_Identity name and state only, no credential (Req 3.4).
   */
  status(key: SessionKey): CloudIdentityStatus[] {
    const entry = this.#state.get(key);
    return this.#connections().map((connection): CloudIdentityStatus => {
      const record = entry?.byConnection.get(connection.connectionId);
      const base = {
        connectionId: connection.connectionId,
        connectionName: connection.connectionName,
        signIn: connection.signIn,
      };
      const status: CloudIdentityStatus =
        record === undefined
          ? { ...base, state: "none" }
          : { ...base, state: record.state, identityName: record.identityName };
      return connection.noReader === true ? { ...status, noReader: true } : status;
    });
  }

  /**
   * Holds the credentials of a completed Cloud_Sign_In for the Session and Cloud_Connection
   * (Req 3.2), replacing and revoking any credentials the pair held, and schedules the renewal
   * (Req 3.7) and the expiry (Req 3.8). A Session key that belongs to another User is ignored.
   */
  connect(
    key: SessionKey,
    userId: UserId,
    connectionId: ConnectionId,
    step: VaultConnectedStep,
    now: number,
  ): void {
    const owner = this.#state.get(key)?.userId;
    if (owner !== undefined && owner !== userId) {
      this.#problem({ kind: "session-owner-mismatch", connectionId, errorCode: "owner-mismatch" });
      return;
    }
    const previous = this.#state.get(key)?.byConnection.get(connectionId);
    this.#cancelTimers(key, connectionId);
    const record: ConnectedVaultRecord = {
      state: "connected",
      identityName: step.identityName,
      credentials: step.credentials,
      issuedAt: now,
      ...(step.expiresAt === undefined ? {} : { expiresAt: step.expiresAt }),
      renewable: step.renewable,
    };
    this.#state = vaultReduce(this.#state, { kind: "connect", key, userId, connectionId, record });
    this.#connectedAt.set(JSON.stringify([key, connectionId]), now);
    this.#scheduleTimers(key, connectionId, record);
    if (previous?.state === "connected" && previous.credentials !== step.credentials) {
      void this.#revoke(connectionId, previous.credentials);
    }
    this.#notify({ kind: "connected", key, userId, connectionId, identityName: step.identityName });
  }

  /**
   * Deletes the Cloud_Identity of the Session for the Cloud_Connection and revokes its credentials
   * where the flow can, waiting at most 5 seconds (Req 3.6). Resolves once the revocation ended.
   */
  async disconnect(key: SessionKey, connectionId: ConnectionId): Promise<void> {
    const entry = this.#state.get(key);
    const record = entry?.byConnection.get(connectionId);
    if (entry === undefined || record === undefined) return;
    this.#cancelTimers(key, connectionId);
    this.#state = vaultReduce(this.#state, { kind: "disconnect", key, connectionId });
    this.#connectedAt.delete(JSON.stringify([key, connectionId]));
    this.#notify({
      kind: "removed",
      cause: "disconnect",
      key,
      userId: entry.userId,
      connectionId,
      identityName: record.identityName,
    });
    if (record.state === "connected") await this.#revoke(connectionId, record.credentials);
  }

  /**
   * Deletes every Cloud_Identity of the Session and revokes their credentials where the flows can,
   * each within 5 seconds (Req 3.6). Resolves once every revocation ended.
   */
  async endSession(key: SessionKey): Promise<void> {
    const entry = this.#state.get(key);
    if (entry === undefined) return;
    for (const connectionId of entry.byConnection.keys()) {
      this.#cancelTimers(key, connectionId);
      this.#connectedAt.delete(JSON.stringify([key, connectionId]));
    }
    this.#state = vaultReduce(this.#state, { kind: "end-session", key });
    const revocations: Promise<void>[] = [];
    for (const [connectionId, record] of entry.byConnection) {
      this.#notify({
        kind: "removed",
        cause: "session-end",
        key,
        userId: entry.userId,
        connectionId,
        identityName: record.identityName,
      });
      if (record.state === "connected") {
        revocations.push(this.#revoke(connectionId, record.credentials));
      }
    }
    await Promise.all(revocations);
  }

  /**
   * The credentials for the Operations and permission checks of `userId` on `connectionId`, or
   * none where the Session holds no connected Cloud_Identity for it or belongs to another User
   * (Req 3.5, 3.13).
   */
  credentialsFor(
    key: SessionKey,
    userId: UserId,
    connectionId: ConnectionId,
  ): CloudCredentials | undefined {
    return readCredentials(this.#state, key, userId, connectionId);
  }

  /**
   * The current credentials of the Session's connected Cloud_Identity for the Cloud_Connection, or
   * none (keyless-connections design choice 7). FOR THE READERS SHELL ONLY
   * (`inventory/quick-connect-readers.ts`), which reads a Quick_Connect Cloud_Connection under its
   * Reading_Cloud_Identity and asks here at each call, so that no credential is copied. It checks
   * no User; Operations and permission checks use `credentialsFor`, which does (Req 3.3).
   */
  readerCredentials(key: SessionKey, connectionId: ConnectionId): CloudCredentials | undefined {
    const record = this.#state.get(key)?.byConnection.get(connectionId);
    return record?.state === "connected" ? record.credentials : undefined;
  }

  /**
   * The Sessions that hold a connected Cloud_Identity for the Cloud_Connection, with their connect
   * times and no credential, ordered by connect time and then by Session key (design choice 7).
   */
  connectedOf(connectionId: ConnectionId): VaultConnectedSession[] {
    const sessions: VaultConnectedSession[] = [];
    for (const [key, entry] of this.#state) {
      const record = entry.byConnection.get(connectionId);
      if (record?.state !== "connected") continue;
      sessions.push({
        key,
        userId: entry.userId,
        identityName: record.identityName,
        connectedAt: this.#connectedAt.get(JSON.stringify([key, connectionId])) ?? record.issuedAt,
      });
    }
    return sessions.sort((a, b) =>
      a.connectedAt !== b.connectedAt
        ? a.connectedAt - b.connectedAt
        : a.key < b.key
          ? -1
          : a.key > b.key
            ? 1
            : 0,
    );
  }

  /**
   * An access token of `scope` for the Session's connected Cloud_Identity on the Cloud_Connection,
   * through the flow's `tokenFor` (keyless-connections design choice 9). Where the provider rotated
   * the refresh token, the vault keeps the rotated credentials as a renewal, provided the record
   * still holds the credentials that were asked with. The answer carries no credential.
   */
  async tokenFor(
    key: SessionKey,
    connectionId: ConnectionId,
    scope: string,
  ): Promise<VaultScopedToken> {
    const record = this.#state.get(key)?.byConnection.get(connectionId);
    if (record?.state !== "connected") {
      return { outcome: "failed", reason: "No Cloud_Identity is connected." };
    }
    const flow = this.#flowFor(connectionId);
    if (flow?.tokenFor === undefined) {
      return { outcome: "failed", reason: "The Cloud_Sign_In issues no token of another scope." };
    }
    const { credentials } = record;
    let result: VaultScopedToken;
    try {
      result = await flow.tokenFor(credentials, scope);
    } catch (error) {
      const code = errorCode(error);
      return { outcome: "failed", reason: `The token request failed with the error ${code}.` };
    }
    if (result.outcome !== "ok") return result;

    const { renewal } = result;
    if (renewal !== undefined && this.#connectedRecord(key, connectionId, credentials)) {
      this.#state = vaultReduce(this.#state, {
        kind: "renewed",
        key,
        connectionId,
        credentials: renewal.credentials,
        issuedAt: this.#clock.now(),
        expiresAt: renewal.expiresAt,
      });
      const renewed = this.#connectedRecord(key, connectionId, renewal.credentials);
      this.#cancelTimers(key, connectionId);
      if (renewed !== undefined) this.#scheduleTimers(key, connectionId, renewed);
      this.#notifyRenewed(key, connectionId, renewed);
    }
    return { outcome: "ok", token: result.token, expiresAt: result.expiresAt };
  }

  // -- timers -----------------------------------------------------------------------------------

  #pairTimers(key: SessionKey, connectionId: ConnectionId): PairTimers {
    const id = JSON.stringify([key, connectionId]);
    let timers = this.#pending.get(id);
    if (timers === undefined) {
      timers = { cancelRenewal: undefined, cancelExpiry: undefined };
      this.#pending.set(id, timers);
    }
    return timers;
  }

  #cancelTimers(key: SessionKey, connectionId: ConnectionId): void {
    const id = JSON.stringify([key, connectionId]);
    const timers = this.#pending.get(id);
    if (timers === undefined) return;
    timers.cancelRenewal?.();
    timers.cancelExpiry?.();
    this.#pending.delete(id);
  }

  #connectedRecord(
    key: SessionKey,
    connectionId: ConnectionId,
    credentials: CloudCredentials,
  ): ConnectedVaultRecord | undefined {
    const record = this.#state.get(key)?.byConnection.get(connectionId);
    return record?.state === "connected" && record.credentials === credentials ? record : undefined;
  }

  /** Schedules the expiry and, where the provider renews without the User, the renewal. */
  #scheduleTimers(key: SessionKey, connectionId: ConnectionId, record: ConnectedVaultRecord): void {
    const { expiresAt } = record;
    if (expiresAt === undefined) return;
    const timers = this.#pairTimers(key, connectionId);
    timers.cancelExpiry?.();
    timers.cancelExpiry = this.#timers.setTimeout(() => {
      timers.cancelExpiry = undefined;
      this.#expire(key, connectionId, record.credentials);
    }, expiresAt - this.#clock.now());
    if (record.renewable && record.issuedAt < expiresAt && this.#flowFor(connectionId)?.renew) {
      this.#scheduleRenewal(
        key,
        connectionId,
        record.credentials,
        renewAt(record.issuedAt, expiresAt),
      );
    }
  }

  #scheduleRenewal(
    key: SessionKey,
    connectionId: ConnectionId,
    credentials: CloudCredentials,
    at: number,
  ): void {
    const timers = this.#pairTimers(key, connectionId);
    timers.cancelRenewal?.();
    timers.cancelRenewal = this.#timers.setTimeout(() => {
      timers.cancelRenewal = undefined;
      void this.#renew(key, connectionId, credentials);
    }, at - this.#clock.now());
  }

  /** Marks a record that was not renewed as expired and deletes its credentials (Req 3.8). */
  #expire(key: SessionKey, connectionId: ConnectionId, credentials: CloudCredentials): void {
    const record = this.#connectedRecord(key, connectionId, credentials);
    if (record === undefined) return;
    const userId = this.#state.get(key)?.userId;
    this.#cancelTimers(key, connectionId);
    this.#state = vaultReduce(this.#state, { kind: "expire", key, connectionId });
    this.#connectedAt.delete(JSON.stringify([key, connectionId]));
    if (userId === undefined) return;
    this.#notify({ kind: "expired", key, userId, connectionId, identityName: record.identityName });
  }

  /** Renews the credentials; a failure is retried every 30 seconds until the expiry (Req 3.7). */
  async #renew(
    key: SessionKey,
    connectionId: ConnectionId,
    credentials: CloudCredentials,
  ): Promise<void> {
    const flow = this.#flowFor(connectionId);
    if (this.#connectedRecord(key, connectionId, credentials) === undefined) return;
    if (flow?.renew === undefined) return;

    let result: VaultRenewal;
    try {
      result = await flow.renew(credentials);
    } catch (error) {
      const code = errorCode(error);
      this.#problem({ kind: "renew-threw", connectionId, errorCode: code });
      result = { outcome: "failed", reason: `The renewal failed with the error ${code}.` };
    }

    // The record may have been disconnected, ended, expired, or replaced while the call ran.
    const current = this.#connectedRecord(key, connectionId, credentials);
    const userId = this.#state.get(key)?.userId;
    if (current === undefined || userId === undefined) return;

    if (result.outcome === "ok") {
      this.#state = vaultReduce(this.#state, {
        kind: "renewed",
        key,
        connectionId,
        credentials: result.credentials,
        issuedAt: this.#clock.now(),
        expiresAt: result.expiresAt,
      });
      const renewed = this.#connectedRecord(key, connectionId, result.credentials);
      this.#cancelTimers(key, connectionId);
      if (renewed !== undefined) this.#scheduleTimers(key, connectionId, renewed);
      this.#notifyRenewed(key, connectionId, renewed);
      return;
    }

    this.#notify({
      kind: "renewal-failed",
      key,
      userId,
      connectionId,
      identityName: current.identityName,
      reason: result.reason,
    });
    const retryAt = this.#clock.now() + RENEWAL_RETRY_MS;
    if (current.expiresAt !== undefined && retryAt < current.expiresAt) {
      this.#scheduleRenewal(key, connectionId, credentials, retryAt);
    }
  }

  // -- provider calls and reports ---------------------------------------------------------------

  /** Revokes deleted credentials where the flow can, waiting at most 5 seconds (Req 3.6). */
  async #revoke(connectionId: ConnectionId, credentials: CloudCredentials): Promise<void> {
    const flow = this.#flowFor(connectionId);
    if (flow?.revoke === undefined) return;
    let cancelTimeout: (() => void) | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      cancelTimeout = this.#timers.setTimeout(() => resolve("timeout"), REVOKE_TIMEOUT_MS);
    });
    try {
      const revocation = Promise.resolve()
        .then(() => flow.revoke?.(credentials))
        .then(() => "revoked" as const);
      const outcome = await Promise.race([revocation, timeout]);
      if (outcome === "timeout") {
        this.#problem({ kind: "revoke-failed", connectionId, errorCode: "timeout" });
      }
    } catch (error) {
      this.#problem({ kind: "revoke-failed", connectionId, errorCode: errorCode(error) });
    } finally {
      cancelTimeout?.();
    }
  }

  /** Reports renewed credentials that the pair now holds. */
  #notifyRenewed(
    key: SessionKey,
    connectionId: ConnectionId,
    renewed: ConnectedVaultRecord | undefined,
  ): void {
    const userId = this.#state.get(key)?.userId;
    if (renewed === undefined || userId === undefined) return;
    this.#notify({
      kind: "renewed",
      key,
      userId,
      connectionId,
      identityName: renewed.identityName,
    });
  }

  #notify(notice: VaultNotice): void {
    if (this.#onNotice === undefined) return;
    try {
      this.#onNotice(notice);
    } catch (error) {
      this.#problem({
        kind: "listener-threw",
        connectionId: notice.connectionId,
        errorCode: errorCode(error),
      });
    }
  }

  #problem(problem: VaultProblem): void {
    this.#onProblem?.(problem);
  }
}
