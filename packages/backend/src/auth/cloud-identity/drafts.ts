// The ConnectionDraftStore (keyless-connections design choice 5; Req 2.6, 2.7, 2.8, 2.19, 3.8).
//
// A ConnectionDraft is a Cloud_Connection that an Administrator is creating and that has no saved
// row yet. It holds the identifier allocated for it, the name, the Connection_Kind, the values of
// the create-draft request, and, after its Cloud_Sign_In, either the Cloud_Identity of a
// `setup-aws` or `setup-azure` sign-in with the account and role or the tenant and subscription
// chosen, or the result of a `verify-azure` ownership check.
//
// Drafts belong to the Session that created them: a lookup from another Session finds nothing.
// They live 10 minutes from creation, number at most 100 with the oldest dropped first, and are
// dropped with their Cloud_Identity revoked where the flow can when they expire, when the limit
// drops them, or when the Session ends. `take` hands a draft over, with its Cloud_Identity, to the
// save that consumes it and revokes nothing. Revocation waits at most 5 seconds, as the vault's
// does. A draft that is never saved leaves its identifier used, as a deleted Cloud_Connection
// does; the store allocates no Cloud_Connection identifiers itself.
//
// The store keeps everything in memory and logs nothing; the credentials stay wrapped in
// `CloudCredentials`, and a problem carries an error code only (Req 3.14).
import { randomBytes } from "node:crypto";
import type { CloudConnection } from "@rackwalk/contract";
import type { Clock, Timers } from "../../adapters/runtime.js";
import type { SessionKey } from "../session-store.js";
import type { CloudCredentials } from "./credentials.js";
import type { CloudSignInDraft, CloudSignInSelection } from "./flow.js";
import { REVOKE_TIMEOUT_MS, type VaultFlow } from "./vault.js";

/** How long a ConnectionDraft lives from its creation: 10 minutes. */
export const CONNECTION_DRAFT_TTL_MS = 10 * 60_000;

/** The most ConnectionDrafts at a time; beyond it the oldest is dropped first. */
export const MAX_CONNECTION_DRAFTS = 100;

/** The random bytes of a draft identifier, sent base64url-encoded. */
const DRAFT_ID_BYTES = 32;

/** The values of the create-draft request, with the allocated Cloud_Connection identifier. */
export type ConnectionDraftRequest = Omit<CloudSignInDraft, "draftId"> & {
  readonly adapterType: CloudConnection["adapterType"];
  readonly name: string;
};

/** The Cloud_Identity of a draft's `setup-aws` or `setup-azure` sign-in. */
export interface DraftCloudIdentity {
  readonly identityName: string;
  readonly credentials: CloudCredentials;
  /** When the credentials expire, in epoch milliseconds; absent where they do not. */
  readonly expiresAt?: number;
  readonly renewable: boolean;
}

/** What a draft's Cloud_Sign_In found. */
export type ConnectionDraftResult =
  /** A `setup-aws` or `setup-azure` sign-in: its Cloud_Identity and what the User chose. */
  | {
      readonly kind: "setup";
      readonly identity: DraftCloudIdentity;
      readonly selection: CloudSignInSelection;
    }
  /** A passed `verify-azure` ownership check: the tenant and subscription it read. */
  | {
      readonly kind: "ownership";
      readonly tenantId: string;
      readonly subscriptionId: string;
      readonly identityName: string;
    };

/** One ConnectionDraft. */
export type ConnectionDraft = CloudSignInDraft &
  ConnectionDraftRequest & {
    /** The Session that created the draft and the only one that can find it. */
    readonly sessionKey: SessionKey;
    /** When the draft was created, in epoch milliseconds. */
    readonly createdAt: number;
    /** What the draft's latest Cloud_Sign_In found; absent until one completes. */
    readonly result?: ConnectionDraftResult;
  };

/** A problem that the store records; it carries an error code only, no credential. */
export interface ConnectionDraftProblem {
  /** The provider's revocation failed or took longer than 5 seconds; the draft is gone anyway. */
  readonly kind: "revoke-failed";
  readonly connectionId: CloudSignInDraft["connectionId"];
  readonly errorCode: string;
}

export interface ConnectionDraftStoreOptions {
  readonly clock: Clock;
  readonly timers: Timers;
  /** The flow that can revoke the Cloud_Identity of a draft, or none. */
  readonly flowFor: (draft: ConnectionDraft) => VaultFlow | undefined;
  /** Receives every problem as it is recorded. */
  readonly onProblem?: (problem: ConnectionDraftProblem) => void;
  /** Draws the random bytes of an identifier; `crypto.randomBytes` by default. */
  readonly randomBytes?: (size: number) => Buffer;
}

/** A short, secret-free description of a thrown value: its error code or name, never its message. */
function errorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : error.name;
  }
  return "non-error-value";
}

/** The ConnectionDrafts, in memory (design choice 5). */
export class ConnectionDraftStore {
  readonly #clock: Clock;
  readonly #timers: Timers;
  readonly #flowFor: (draft: ConnectionDraft) => VaultFlow | undefined;
  readonly #onProblem: ((problem: ConnectionDraftProblem) => void) | undefined;
  readonly #randomBytes: (size: number) => Buffer;
  /** By identifier, in the order of creation (Map insertion order). */
  readonly #drafts = new Map<string, ConnectionDraft>();
  /** The expiry timer of each draft. */
  readonly #expiry = new Map<string, () => void>();

  constructor(options: ConnectionDraftStoreOptions) {
    this.#clock = options.clock;
    this.#timers = options.timers;
    this.#flowFor = options.flowFor;
    this.#onProblem = options.onProblem;
    this.#randomBytes = options.randomBytes ?? randomBytes;
  }

  /** The number of drafts that have not expired. */
  get size(): number {
    this.#dropExpired(this.#clock.now());
    return this.#drafts.size;
  }

  /**
   * Creates a draft for the Session and returns it. Where 100 drafts exist, the oldest is dropped
   * first, with its Cloud_Identity revoked where the flow can.
   */
  open(sessionKey: SessionKey, request: ConnectionDraftRequest): ConnectionDraft {
    const now = this.#clock.now();
    this.#dropExpired(now);
    while (this.#drafts.size >= MAX_CONNECTION_DRAFTS) {
      const oldest = this.#drafts.keys().next();
      if (oldest.done === true) break;
      this.#drop(oldest.value);
    }
    let draftId = this.#newId();
    while (this.#drafts.has(draftId)) draftId = this.#newId();
    const draft: ConnectionDraft = { ...request, draftId, sessionKey, createdAt: now };
    this.#drafts.set(draftId, draft);
    this.#expiry.set(
      draftId,
      this.#timers.setTimeout(() => {
        this.#expiry.delete(draftId);
        this.#drop(draftId);
      }, CONNECTION_DRAFT_TTL_MS),
    );
    return draft;
  }

  /**
   * The Session's draft `draftId`, or none where it does not exist, has expired, or belongs to
   * another Session.
   */
  find(sessionKey: SessionKey, draftId: string): ConnectionDraft | undefined {
    const draft = this.#drafts.get(draftId);
    if (draft === undefined) return undefined;
    if (this.#isExpired(draft, this.#clock.now())) {
      this.#drop(draftId);
      return undefined;
    }
    return draft.sessionKey === sessionKey ? draft : undefined;
  }

  /**
   * Keeps what the Session's draft's Cloud_Sign_In found. A Cloud_Identity that the draft held
   * before is revoked where the flow can, since the new result replaces it. The draft keeps its
   * creation time. Returns the updated draft, or none where `find` finds nothing.
   */
  complete(
    sessionKey: SessionKey,
    draftId: string,
    result: ConnectionDraftResult,
  ): ConnectionDraft | undefined {
    const draft = this.find(sessionKey, draftId);
    if (draft === undefined) return undefined;
    const updated: ConnectionDraft = { ...draft, result };
    this.#drafts.set(draftId, updated);
    const previous = identityOf(draft);
    if (previous !== undefined && previous.credentials !== identityOf(updated)?.credentials) {
      void this.#revoke(draft, previous.credentials);
    }
    return updated;
  }

  /**
   * Removes and returns the Session's draft `draftId`, or none where `find` finds nothing. The
   * caller takes over the draft's Cloud_Identity; nothing is revoked.
   */
  take(sessionKey: SessionKey, draftId: string): ConnectionDraft | undefined {
    const draft = this.find(sessionKey, draftId);
    if (draft === undefined) return undefined;
    this.#remove(draftId);
    return draft;
  }

  /**
   * Drops every draft of an ended Session and revokes their Cloud_Identities where the flows can,
   * each within 5 seconds. Resolves once every revocation ended.
   */
  async endSession(sessionKey: SessionKey): Promise<void> {
    const revocations: Promise<void>[] = [];
    for (const [draftId, draft] of this.#drafts) {
      if (draft.sessionKey === sessionKey) revocations.push(this.#drop(draftId));
    }
    await Promise.all(revocations);
  }

  #newId(): string {
    return this.#randomBytes(DRAFT_ID_BYTES).toString("base64url");
  }

  #isExpired(draft: ConnectionDraft, now: number): boolean {
    return now - draft.createdAt >= CONNECTION_DRAFT_TTL_MS;
  }

  #dropExpired(now: number): void {
    for (const [draftId, draft] of this.#drafts) {
      if (this.#isExpired(draft, now)) this.#drop(draftId);
    }
  }

  /** Removes a draft and its expiry timer, revoking nothing; returns what was removed. */
  #remove(draftId: string): ConnectionDraft | undefined {
    const draft = this.#drafts.get(draftId);
    this.#drafts.delete(draftId);
    this.#expiry.get(draftId)?.();
    this.#expiry.delete(draftId);
    return draft;
  }

  /** Removes a draft and revokes its Cloud_Identity where the flow can. */
  #drop(draftId: string): Promise<void> {
    const draft = this.#remove(draftId);
    const identity = draft === undefined ? undefined : identityOf(draft);
    if (draft === undefined || identity === undefined) return Promise.resolve();
    return this.#revoke(draft, identity.credentials);
  }

  /** Revokes credentials where the flow can, waiting at most 5 seconds; never rejects. */
  async #revoke(draft: ConnectionDraft, credentials: CloudCredentials): Promise<void> {
    const flow = this.#flowFor(draft);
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
      if (outcome === "timeout") this.#problem(draft, "timeout");
    } catch (error) {
      this.#problem(draft, errorCode(error));
    } finally {
      cancelTimeout?.();
    }
  }

  #problem(draft: ConnectionDraft, code: string): void {
    try {
      this.#onProblem?.({
        kind: "revoke-failed",
        connectionId: draft.connectionId,
        errorCode: code,
      });
    } catch {
      // A throwing listener changes nothing about the draft, which is gone already.
    }
  }
}

/** The Cloud_Identity that a draft holds, from a `setup` result. */
function identityOf(draft: ConnectionDraft): DraftCloudIdentity | undefined {
  return draft.result?.kind === "setup" ? draft.result.identity : undefined;
}
