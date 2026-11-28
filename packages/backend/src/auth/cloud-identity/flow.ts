// The Cloud_Sign_In flow interface and the pending sign-in store (access-and-audit design.md,
// design choice 10; "CloudSignInFlow, the vault, and the Cloud_Identity routes"; Req 3.2, 3.3,
// 3.11, 3.12).
//
// A CloudSignInFlow is how one Cloud_Adapter type lets a User connect a Cloud_Identity: the User
// signs in at the provider and enters no provider password, key, or token into Rackwalk
// (Req 3.3). It is a backend interface, not part of the contract's CloudAdapter, because it
// handles secrets: the resolved secrets of the Cloud_Sign_In settings (Req 3.12) and the
// credentials of the Cloud_Identity. The adapter factory gives each Cloud_Connection at most one
// flow beside its Cloud_Adapter (task 5.4).
//
// A flow answers with steps. `redirect` sends the popup to the provider, carrying the pending
// identifier as the OAuth `state`; `choose` lets the User pick one of several roles at the
// provider; `connected` hands over the credentials, the Cloud_Identity name as the provider
// reports it, the expiry where there is one, and whether the provider renews without the User;
// `failed` carries the provider's reason (Req 3.11). A flow keeps whatever it needs between steps
// in `flowState`, which the pending sign-in store holds for it.
//
// The pending sign-in store keeps each started Cloud_Sign_In for 10 minutes, at most 1,000 at a
// time with the oldest dropped first. Each pending sign-in belongs to the Session that started
// it: a lookup from another Session finds nothing, so a callback that reaches another Session's
// browser connects nothing there. The identifiers are 32 random bytes, so they cannot be guessed.
// The store keeps everything in memory and logs nothing.
import { randomBytes } from "node:crypto";
import type { CloudConnection, CloudSignInDescriptor, ConnectionId } from "@rackwalk/contract";
import type { Clock } from "../../adapters/runtime.js";
import type { ResolvedCloudSignInSettings } from "./sign-in-settings.js";
import type { SessionKey, VaultConnectedStep, VaultFlow } from "./vault.js";

export type { ResolvedCloudSignInSettings } from "./sign-in-settings.js";

// ---------------------------------------------------------------------------------------------
// The flow interface
// ---------------------------------------------------------------------------------------------

/**
 * The User who runs a Cloud_Sign_In, as the Identity_Provider confirmed them at sign-in. A
 * `UserIdentity` of the SessionStore is assignable.
 */
export interface CloudSignInUserIdentity {
  readonly issuer: string;
  readonly subject: string;
  /** The displayed name, from the first present claim of `displayNameClaims`. */
  readonly displayName: string;
}

/** What a flow receives at each step. */
export interface CloudSignInContext {
  /** The Cloud_Connection whose Cloud_Identity the User connects. */
  readonly connection: CloudConnection;
  /** The Cloud_Sign_In settings with every secret resolved as a SecretValue (Req 3.12). */
  readonly settings: ResolvedCloudSignInSettings;
  /** The User who runs the Cloud_Sign_In. */
  readonly user: CloudSignInUserIdentity;
  /** The User's Identity_Provider groups, read at sign-in; never sent to a client. */
  readonly groups: readonly string[];
  /** The pending sign-in's identifier, which a `redirect` step carries as the OAuth `state`. */
  readonly pendingId: string;
  /** The absolute URL of the Cloud_Sign_In callback route, for the provider's redirect. */
  readonly callbackUrl: string;
}

/** The `connected` step: the vault takes it as it is (Req 3.2). */
export type CloudSignInConnectedStep = VaultConnectedStep;

/** One step of a Cloud_Sign_In. */
export type CloudSignInStep =
  /** Send the popup to the provider's sign-in at `url`. */
  | { readonly kind: "redirect"; readonly url: string; readonly flowState: unknown }
  /** Let the User pick one of several roles at the provider (decisions item 35). */
  | {
      readonly kind: "choose";
      readonly choices: readonly { readonly id: string; readonly label: string }[];
      readonly flowState: unknown;
    }
  /** The Cloud_Identity is connected (Req 3.2). */
  | CloudSignInConnectedStep
  /** The Cloud_Sign_In failed or was cancelled, with the provider's reason (Req 3.11). */
  | { readonly kind: "failed"; readonly reason: string };

/**
 * The Cloud_Sign_In of one Cloud_Adapter type (design choice 10). `renew` and `revoke`, which the
 * vault calls, are present where the provider offers them (Req 3.6, 3.7).
 */
export interface CloudSignInFlow extends VaultFlow {
  /** The Cloud_Sign_In that the Cloud_Adapter names for Rackwalk_Clients. */
  readonly descriptor: CloudSignInDescriptor;
  /** Starts the Cloud_Sign_In. */
  begin(ctx: CloudSignInContext): Promise<CloudSignInStep>;
  /** Continues after the provider redirected back to the callback route with `query`. */
  callback(
    ctx: CloudSignInContext,
    flowState: unknown,
    query: URLSearchParams,
  ): Promise<CloudSignInStep>;
  /** Continues after the User picked `choiceId` from a `choose` step. */
  choose?(ctx: CloudSignInContext, flowState: unknown, choiceId: string): Promise<CloudSignInStep>;
}

// ---------------------------------------------------------------------------------------------
// The pending sign-in store
// ---------------------------------------------------------------------------------------------

/** How long a started Cloud_Sign_In stays pending: 10 minutes. */
export const PENDING_CLOUD_SIGN_IN_TTL_MS = 10 * 60_000;

/** The most Cloud_Sign_Ins pending at a time; beyond it the oldest is dropped. */
export const MAX_PENDING_CLOUD_SIGN_INS = 1_000;

/** The random bytes of a pending identifier, sent base64url-encoded. */
const PENDING_ID_BYTES = 32;

/** One started Cloud_Sign_In. */
export interface PendingCloudSignIn {
  /** The unguessable identifier, carried as the OAuth `state` and in the `choose` form. */
  readonly id: string;
  /** The Session that started the Cloud_Sign_In and the only one that can find it. */
  readonly sessionKey: SessionKey;
  readonly connectionId: ConnectionId;
  /** What the flow keeps between steps; `undefined` until a step gives one. */
  readonly flowState: unknown;
  /** When the Cloud_Sign_In started, in epoch milliseconds. */
  readonly createdAt: number;
}

export interface PendingCloudSignInStoreOptions {
  readonly clock: Clock;
  /** Draws the random bytes of an identifier; `crypto.randomBytes` by default. */
  readonly randomBytes?: (size: number) => Buffer;
}

/**
 * The started Cloud_Sign_Ins, in memory (design choice 10). Every lookup takes the requesting
 * Session's key and finds nothing for another Session's pending sign-in. A pending sign-in that is
 * 10 minutes old is gone.
 */
export class PendingCloudSignInStore {
  readonly #clock: Clock;
  readonly #randomBytes: (size: number) => Buffer;
  /** By identifier, in the order of creation (Map insertion order). */
  readonly #pending = new Map<string, PendingCloudSignIn>();

  constructor(options: PendingCloudSignInStoreOptions) {
    this.#clock = options.clock;
    this.#randomBytes = options.randomBytes ?? randomBytes;
  }

  /** The number of pending sign-ins that have not expired. */
  get size(): number {
    this.#dropExpired(this.#clock.now());
    return this.#pending.size;
  }

  /**
   * Starts a pending sign-in for the Session and Cloud_Connection and returns it. Where 1,000 are
   * pending, the oldest is dropped first.
   */
  open(sessionKey: SessionKey, connectionId: ConnectionId): PendingCloudSignIn {
    const now = this.#clock.now();
    this.#dropExpired(now);
    while (this.#pending.size >= MAX_PENDING_CLOUD_SIGN_INS) {
      const oldest = this.#pending.keys().next();
      if (oldest.done === true) break;
      this.#pending.delete(oldest.value);
    }
    let id = this.#newId();
    while (this.#pending.has(id)) id = this.#newId();
    const pending: PendingCloudSignIn = {
      id,
      sessionKey,
      connectionId,
      flowState: undefined,
      createdAt: now,
    };
    this.#pending.set(id, pending);
    return pending;
  }

  /**
   * The pending sign-in `id` of the Session, or none where it does not exist, has expired, or
   * belongs to another Session.
   */
  find(sessionKey: SessionKey, id: string): PendingCloudSignIn | undefined {
    const pending = this.#pending.get(id);
    if (pending === undefined) return undefined;
    if (this.#isExpired(pending, this.#clock.now())) {
      this.#pending.delete(id);
      return undefined;
    }
    return pending.sessionKey === sessionKey ? pending : undefined;
  }

  /**
   * Keeps the flow's state of the Session's pending sign-in `id` for its next step. The pending
   * sign-in keeps its creation time, so the 10 minutes count from the start. Returns false where
   * `find` finds nothing.
   */
  update(sessionKey: SessionKey, id: string, flowState: unknown): boolean {
    const pending = this.find(sessionKey, id);
    if (pending === undefined) return false;
    this.#pending.set(id, { ...pending, flowState });
    return true;
  }

  /** Removes and returns the Session's pending sign-in `id`, or none where `find` finds nothing. */
  take(sessionKey: SessionKey, id: string): PendingCloudSignIn | undefined {
    const pending = this.find(sessionKey, id);
    if (pending !== undefined) this.#pending.delete(id);
    return pending;
  }

  /** Drops every pending sign-in of an ended Session. */
  endSession(sessionKey: SessionKey): void {
    for (const [id, pending] of this.#pending) {
      if (pending.sessionKey === sessionKey) this.#pending.delete(id);
    }
  }

  #newId(): string {
    return this.#randomBytes(PENDING_ID_BYTES).toString("base64url");
  }

  #isExpired(pending: PendingCloudSignIn, now: number): boolean {
    return now - pending.createdAt >= PENDING_CLOUD_SIGN_IN_TTL_MS;
  }

  /** Drops every expired pending sign-in (at most 1,000 to look at). */
  #dropExpired(now: number): void {
    for (const [id, pending] of this.#pending) {
      if (this.#isExpired(pending, now)) this.#pending.delete(id);
    }
  }
}
