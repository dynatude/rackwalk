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
//
// keyless-connections design choice 2 adds the `device` step, on which the backend polls the
// provider through `poll` (the AWS device authorization grant), and design choice 5 adds the
// purposes of a Cloud_Sign_In: `connect` connects a Cloud_Identity of a Cloud_Connection, and
// `setup-aws`, `setup-azure`, and `verify-azure` run for a ConnectionDraft, whose `connected` step
// carries the `selection` that the draft keeps. A pending sign-in names its target, a
// Cloud_Connection or a draft, and keeps the client IP address of the start request, for the
// Audit_Entries that the DevicePoller writes without a request.
import { randomBytes } from "node:crypto";
import type {
  CloudConnection,
  CloudSignInDescriptor,
  ConnectionId,
  ConnectionKind,
} from "@rackwalk/contract";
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

/**
 * Why a Cloud_Sign_In runs (keyless-connections design choice 5): `connect` connects a
 * Cloud_Identity of a Cloud_Connection into the vault; `setup-aws` and `setup-azure` find the
 * account and role, or the tenant and subscription, of a ConnectionDraft; `verify-azure` checks
 * that the Administrator can see the draft's Azure subscription.
 */
export type CloudSignInPurpose = "connect" | "setup-aws" | "setup-azure" | "verify-azure";

export const CLOUD_SIGN_IN_PURPOSES: readonly CloudSignInPurpose[] = Object.freeze([
  "connect",
  "setup-aws",
  "setup-azure",
  "verify-azure",
]);

/**
 * The ConnectionDraft that a Cloud_Sign_In of a draft purpose runs for: the values of the
 * create-draft request (keyless-connections design choice 5). No value is a secret.
 */
export interface CloudSignInDraft {
  readonly draftId: string;
  /** The identifier allocated for the Cloud_Connection that the draft creates. */
  readonly connectionId: ConnectionId;
  readonly connectionKind: ConnectionKind;
  /** AWS: the Region of IAM Identity Center. */
  readonly region?: string;
  /** AWS: the IAM Identity Center issuer URL. */
  readonly issuerUrl?: string;
  /** Azure: the tenant of the subscription (`verify-azure`). */
  readonly tenantId?: string;
  /** Azure: the subscription that the Cloud_Connection reads (`verify-azure`). */
  readonly subscriptionId?: string;
}

/** What a flow receives at each step. */
export interface CloudSignInContext {
  /** Why the Cloud_Sign_In runs (keyless-connections design choice 5). */
  readonly purpose: CloudSignInPurpose;
  /** The ConnectionDraft of a `setup-aws`, `setup-azure`, or `verify-azure` sign-in. */
  readonly draft?: CloudSignInDraft;
  /**
   * The Cloud_Connection whose Cloud_Identity the User connects; for a draft, the Cloud_Connection
   * as the draft would create it.
   */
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

/**
 * What a Cloud_Sign_In of a draft purpose found (keyless-connections design choice 5): the AWS
 * account and role of `setup-aws`, or the Azure tenant and subscription of `setup-azure` with
 * whether the sign-in can read the whole subscription (design choice 6).
 */
export type CloudSignInSelection =
  | { readonly accountId: string; readonly roleName: string }
  | { readonly tenantId: string; readonly subscriptionId: string; readonly qualifies: boolean };

/**
 * The `connected` step: the vault takes it as it is (Req 3.2). A sign-in of a draft purpose adds
 * the `selection`, which the draft keeps instead of the vault.
 */
export type CloudSignInConnectedStep = VaultConnectedStep & {
  readonly selection?: CloudSignInSelection;
};

/**
 * The `device` step (keyless-connections design choice 2): the User approves the sign-in at `url`
 * with `userCode`, and the backend calls `poll` every `intervalMs` until `expiresAt` (epoch
 * milliseconds). The flow state never leaves the backend.
 */
export interface CloudSignInDeviceStep {
  readonly kind: "device";
  readonly url: string;
  readonly userCode: string;
  readonly intervalMs: number;
  readonly expiresAt: number;
  readonly flowState: unknown;
}

/** One step of a Cloud_Sign_In. */
export type CloudSignInStep =
  /** Send the popup to the provider's sign-in at `url`. */
  | { readonly kind: "redirect"; readonly url: string; readonly flowState: unknown }
  /** Send the popup to the provider's approval page, and poll until the User approves. */
  | CloudSignInDeviceStep
  /** Let the User pick one of several roles at the provider (decisions item 35). */
  | {
      readonly kind: "choose";
      readonly choices: readonly { readonly id: string; readonly label: string }[];
      readonly flowState: unknown;
    }
  /** The Cloud_Identity is connected (Req 3.2). */
  | CloudSignInConnectedStep
  /**
   * The Cloud_Sign_In failed or was cancelled, with the provider's reason (Req 3.11). Where the
   * provider answered that the tenant requires admin consent, `adminConsentUrl` is the link at
   * which it is given (keyless-connections design choice 13); where a `verify-azure` check failed,
   * `errorCode` is the provider's error code (design choice 5), and `identityName` the
   * Cloud_Identity that made the check, for the `azure-ownership-check-failed` Audit_Entry.
   */
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly adminConsentUrl?: string;
      readonly errorCode?: string;
      readonly identityName?: string;
    };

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
  /**
   * Asks the provider once more whether the User approved a `device` step, with that step's
   * `flowState`. Present where a step of the flow can be `device`.
   */
  poll?(ctx: CloudSignInContext, flowState: unknown): Promise<CloudSignInStep>;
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

/** What a pending Cloud_Sign_In runs for: a Cloud_Connection or a ConnectionDraft. */
export type PendingCloudSignInTarget =
  | { readonly kind: "connection"; readonly connectionId: ConnectionId }
  | { readonly kind: "draft"; readonly draftId: string };

/** What a pending Cloud_Sign_In keeps of the `device` step it waits on, besides the flow state. */
export interface PendingDeviceStep {
  readonly userCode: string;
  /** The current wait between two polls, in milliseconds. */
  readonly intervalMs: number;
  /** When the approval at the provider expires, in epoch milliseconds. */
  readonly expiresAt: number;
}

/** One started Cloud_Sign_In. */
export interface PendingCloudSignIn {
  /** The unguessable identifier, carried as the OAuth `state` and in the `choose` form. */
  readonly id: string;
  /** The Session that started the Cloud_Sign_In and the only one that can find it. */
  readonly sessionKey: SessionKey;
  /** The Cloud_Connection's identifier; for a draft, the one allocated for it. */
  readonly connectionId: ConnectionId;
  /** The Cloud_Connection or the ConnectionDraft that the Cloud_Sign_In runs for. */
  readonly target: PendingCloudSignInTarget;
  /** The client IP address of the start request, for the DevicePoller's Audit_Entries. */
  readonly clientIp?: string;
  /** What the flow keeps between steps; `undefined` until a step gives one. */
  readonly flowState: unknown;
  /** The `device` step that the Cloud_Sign_In waits on; absent after any other step. */
  readonly device?: PendingDeviceStep;
  /** When the Cloud_Sign_In started, in epoch milliseconds. */
  readonly createdAt: number;
}

/** The optional parts of a new pending Cloud_Sign_In. */
export interface PendingCloudSignInOpenOptions {
  /** The ConnectionDraft that the Cloud_Sign_In runs for; a Cloud_Connection where absent. */
  readonly draftId?: string;
  /** The client IP address of the start request. */
  readonly clientIp?: string;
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
   * Starts a pending sign-in for the Session and Cloud_Connection and returns it; with
   * `options.draftId`, for that ConnectionDraft, whose allocated identifier is `connectionId`.
   * Where 1,000 are pending, the oldest is dropped first.
   */
  open(
    sessionKey: SessionKey,
    connectionId: ConnectionId,
    options: PendingCloudSignInOpenOptions = {},
  ): PendingCloudSignIn {
    const now = this.#clock.now();
    this.#dropExpired(now);
    while (this.#pending.size >= MAX_PENDING_CLOUD_SIGN_INS) {
      const oldest = this.#pending.keys().next();
      if (oldest.done === true) break;
      this.#pending.delete(oldest.value);
    }
    let id = this.#newId();
    while (this.#pending.has(id)) id = this.#newId();
    const target: PendingCloudSignInTarget =
      options.draftId === undefined
        ? { kind: "connection", connectionId }
        : { kind: "draft", draftId: options.draftId };
    const pending: PendingCloudSignIn = {
      id,
      sessionKey,
      connectionId,
      target,
      ...(options.clientIp === undefined ? {} : { clientIp: options.clientIp }),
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
   * Keeps the flow's state of the Session's pending sign-in `id` for its next step, with the
   * `device` step that it waits on where there is one (any earlier one is dropped). The pending
   * sign-in keeps its creation time, so the 10 minutes count from the start. Returns false where
   * `find` finds nothing.
   */
  update(
    sessionKey: SessionKey,
    id: string,
    flowState: unknown,
    device?: PendingDeviceStep,
  ): boolean {
    const pending = this.find(sessionKey, id);
    if (pending === undefined) return false;
    const { device: _previous, ...rest } = pending;
    this.#pending.set(
      id,
      device === undefined ? { ...rest, flowState } : { ...rest, flowState, device },
    );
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
