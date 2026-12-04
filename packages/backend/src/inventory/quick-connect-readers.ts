// The readers shell of Quick_Connect Cloud_Connections (keyless-connections design.md, design
// choices 6, 7, and 15; criteria 2.11, 2.23, 3.3, 3.8).
//
// The shell keeps the ReaderState of `reading-identities.ts` current from the vault's notices,
// which the composition root fans out to it beside the existing listener:
// - `connected`: the Cloud_Identity becomes a candidate. The AWS qualifying check runs at once over
//   the account and role that the credentials name. The Azure check reads the
//   `Microsoft.Authorization/permissions` answer at the saved subscription with the Cloud_Identity's
//   own token; the candidate counts as not qualifying until the answer is in, and the answer is
//   kept with the reader entry.
// - `renewed`: the Azure check runs again with the renewed token; an AWS renewal changes nothing
//   but the credentials, which the source reads at each call.
// - `expired` and `removed`: the candidate goes.
// `connectionRemoved` ends the reading of a deleted Cloud_Connection.
//
// The read sources (`ReaderSources` of `adapters/factory.ts`) ask the vault for the
// Reading_Cloud_Identity's current credentials at each call through `readerCredentials`, so no
// credential is copied and a reader's credentials leave memory with its owner's Session
// (criterion 3.8). Operations keep using `credentialsFor`, which this module never calls
// (criterion 3.3). On a change of reader the shell tells the sources' subscribers, so that the
// provider clients drop their cached credentials and SDK clients, calls `onReaderChanged`, and
// writes `cloud-connection-reader-stopped` and then `cloud-connection-reader-started` with the
// owner's identity fields from the SessionStore (criterion 2.23). A failed audit write is reported
// by its event type only, and reading goes on.
import type { CloudConnection, ConnectionId } from "@rackwalk/contract";
import { AwsCloudCredentials } from "../adapters/aws/sign-in-flow.js";
import {
  AZURE_METRICS_SCOPE,
  AzureMetricsTokenRefusedError,
  azureScopedTokenRefusal,
} from "../adapters/azure/client.js";
import type { AzurePermission } from "../adapters/azure/compute-provider.js";
import { azureOperationClient } from "../adapters/azure/operation-client.js";
import { AzureCloudCredentials } from "../adapters/azure/sign-in-flow.js";
import type {
  ReaderCredentialSource,
  ReaderSources,
  ReaderTokenCredential,
} from "../adapters/factory.js";
import type { Clock, Timers } from "../adapters/runtime.js";
import type { AuditEvent, ReaderStopCause } from "../audit/audit-entry.js";
import type { AuditWriteResult } from "../audit/audit-log.js";
import type { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import type { CloudIdentityVault, VaultNotice } from "../auth/cloud-identity/vault.js";
import type { Session, SessionKey } from "../auth/session-store.js";
import { SecretValue } from "../config/secrets.js";
import { isQualifyingCloudIdentity, type KeptSubscriptionPermissions } from "./qualifying.js";
import {
  EMPTY_READER_STATE,
  type ReaderCandidate,
  type ReaderEvent,
  type ReaderState,
  readerOf,
  readerReduce,
} from "./reading-identities.js";

/** The part of the vault that the shell reads; never `credentialsFor` (criterion 3.3). */
export type ReadersVault = Pick<
  CloudIdentityVault,
  "readerCredentials" | "connectedOf" | "tokenFor"
>;

/** The identity fields of a Session that the reading Audit_Entries carry. */
type OwnerFields = Pick<Session, "userId" | "identity" | "role" | "lastRequestIp">;

/** The part of the SessionStore that the shell reads. */
export interface ReadersSessions {
  peek(key: SessionKey): OwnerFields | undefined;
}

/** The part of the AuditLog that the shell writes to. */
export interface ReadersAudit {
  write(event: AuditEvent): Promise<AuditWriteResult>;
}

/** Reads the permissions of an Azure Cloud_Identity at its saved subscription, with its token. */
export type ReadSubscriptionPermissions = (
  connection: CloudConnection,
  credentials: CloudCredentials,
  subscriptionId: string,
) => Promise<readonly AzurePermission[]>;

/** A reading Audit_Entry that was not written; names the event type only. */
export interface QuickConnectReadersProblem {
  readonly kind: "reader-audit-unwritten";
  readonly eventType: "cloud-connection-reader-started" | "cloud-connection-reader-stopped";
  readonly connectionId: ConnectionId;
  readonly problem: string;
}

export interface QuickConnectReadersOptions {
  readonly vault: ReadersVault;
  readonly sessions: ReadersSessions;
  readonly audit: ReadersAudit;
  /** The registered Cloud_Connection, or none. */
  readonly connection: (connectionId: ConnectionId) => CloudConnection | undefined;
  /** Default: the `Microsoft.Authorization/permissions` read of `azureOperationClient`. */
  readonly readSubscriptionPermissions?: ReadSubscriptionPermissions;
  /** Needed by the default `readSubscriptionPermissions`. */
  readonly runtime?: { readonly clock: Clock; readonly timers: Timers };
  /**
   * The ARM endpoint of the default `readSubscriptionPermissions` in place of the
   * Cloud_Connection's own, such as a test's fake ARM; the Cloud_Connection's by default.
   */
  readonly armEndpoint?: string;
  /** Called at each change of reader: `InventoryService.readerChanged` (design choice 7). */
  readonly onReaderChanged?: (connectionId: ConnectionId) => void;
  readonly onProblem?: (problem: QuickConnectReadersProblem) => void;
}

/** The default permission read: through the operation client, with the Cloud_Identity's token. */
function defaultPermissionRead(
  runtime: QuickConnectReadersOptions["runtime"],
  armEndpoint: string | undefined,
): ReadSubscriptionPermissions {
  return async (connection, credentials, subscriptionId) => {
    if (runtime === undefined) return [];
    const client = azureOperationClient(credentials, {
      endpoint: armEndpoint ?? connection.endpoint,
      clock: runtime.clock,
      timers: runtime.timers,
    });
    return client.permissionsForResource(`/subscriptions/${subscriptionId}`);
  };
}

function textOption(connection: CloudConnection, name: string): string | undefined {
  const value = connection.cloudSignIn?.options[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function pairId(connectionId: ConnectionId, key: SessionKey): string {
  return JSON.stringify([connectionId, key]);
}

/** The cause of a stop of reading, by the event that took the reader away. */
function stopCauseOf(event: ReaderEvent): ReaderStopCause {
  switch (event.kind) {
    case "end-session":
      return "session-ended";
    case "disconnect":
    case "connect":
      return "cloud-identity-disconnected";
    case "expire":
    case "renew":
      return "cloud-identity-expired";
  }
}

/** The Reading_Cloud_Identity of each Quick_Connect Cloud_Connection and its read sources. */
export class QuickConnectReaders implements ReaderSources {
  readonly #vault: ReadersVault;
  readonly #sessions: ReadersSessions;
  readonly #audit: ReadersAudit;
  readonly #connection: (connectionId: ConnectionId) => CloudConnection | undefined;
  readonly #readPermissions: ReadSubscriptionPermissions;
  readonly #onReaderChanged: ((connectionId: ConnectionId) => void) | undefined;
  readonly #onProblem: ((problem: QuickConnectReadersProblem) => void) | undefined;
  #state: ReaderState = EMPTY_READER_STATE;
  readonly #listeners = new Map<ConnectionId, Set<() => void>>();
  /** The identity fields of each owner, last read from the SessionStore. */
  readonly #owners = new Map<SessionKey, OwnerFields>();
  /** The name of each Cloud_Connection with candidates, for the entries after its deletion. */
  readonly #names = new Map<ConnectionId, string>();
  /** The kept Azure permission answer of each candidate, by `pairId`. */
  readonly #kept = new Map<string, KeptSubscriptionPermissions>();
  /** The number of the latest Azure check of each candidate; an older answer is dropped. */
  readonly #checks = new Map<string, number>();
  #nextCheck = 0;
  /** The AWS values of each credentials object: derived, gone with the credentials. */
  readonly #awsValues = new WeakMap<CloudCredentials, Readonly<Record<string, SecretValue>>>();
  readonly #awsSources = new Map<ConnectionId, ReaderCredentialSource>();
  readonly #azureCredentials = new Map<ConnectionId, ReaderTokenCredential>();

  constructor(options: QuickConnectReadersOptions) {
    this.#vault = options.vault;
    this.#sessions = options.sessions;
    this.#audit = options.audit;
    this.#connection = options.connection;
    this.#readPermissions =
      options.readSubscriptionPermissions ??
      defaultPermissionRead(options.runtime, options.armEndpoint);
    this.#onReaderChanged = options.onReaderChanged;
    this.#onProblem = options.onProblem;
  }

  /** The Reading_Cloud_Identity of the Cloud_Connection; none in the No_Reader state. */
  reader(connectionId: ConnectionId): ReaderCandidate | undefined {
    return readerOf(this.#state, connectionId);
  }

  /** Folds one vault notice into the reader selection. */
  onNotice(notice: VaultNotice): void {
    const connection = this.#connection(notice.connectionId);
    if (connection?.connectionKind !== "quick-connect") return;
    this.#names.set(connection.id, connection.name);
    const { key, connectionId } = notice;
    const id = pairId(connectionId, key);
    switch (notice.kind) {
      case "connected": {
        const owner = this.#sessions.peek(key);
        if (owner !== undefined) this.#owners.set(key, owner);
        const connected = this.#vault.connectedOf(connectionId).find((entry) => entry.key === key);
        if (connected === undefined) return;
        const azure = connection.adapterType === "azure";
        // A new sign-in of the same Azure Cloud_Identity keeps its outcome until the check is in;
        // any other Azure Cloud_Identity does not qualify before its first answer.
        const prior = this.#state.get(connectionId)?.candidates.get(key);
        const sameIdentity = prior?.identityName === notice.identityName;
        if (!azure || !sameIdentity) this.#forget(id);
        this.#apply({
          kind: "connect",
          connectionId,
          key,
          userId: notice.userId,
          identityName: notice.identityName,
          connectedAt: connected.connectedAt,
          qualifies: azure
            ? sameIdentity && (prior?.qualifies ?? false)
            : this.#qualifiesNow(connection, key),
        });
        if (azure) void this.#checkAzure(connection, key);
        return;
      }
      case "renewed":
        if (connection.adapterType === "azure") void this.#checkAzure(connection, key);
        else
          this.#apply({
            kind: "renew",
            connectionId,
            key,
            qualifies: this.#qualifiesNow(connection, key),
          });
        return;
      case "renewal-failed":
        return;
      case "expired":
        this.#forget(id);
        this.#apply({ kind: "expire", connectionId, key });
        return;
      case "removed":
        this.#forget(id);
        this.#apply(
          notice.cause === "session-end"
            ? { kind: "end-session", key }
            : { kind: "disconnect", connectionId, key },
        );
        return;
    }
  }

  /** Ends the reading of a deleted Cloud_Connection. */
  connectionRemoved(connectionId: ConnectionId): void {
    const before = readerOf(this.#state, connectionId);
    const readers = this.#state.get(connectionId);
    if (readers !== undefined) {
      for (const key of readers.candidates.keys()) this.#forget(pairId(connectionId, key));
      const next = new Map(this.#state);
      next.delete(connectionId);
      this.#state = next;
    }
    if (before !== undefined) {
      this.#announce(connectionId);
      this.#write(
        "cloud-connection-reader-stopped",
        connectionId,
        before,
        "cloud-connection-deleted",
      );
    }
    this.#listeners.delete(connectionId);
    this.#names.delete(connectionId);
    this.#awsSources.delete(connectionId);
    this.#azureCredentials.delete(connectionId);
  }

  // -- read sources -----------------------------------------------------------------------------

  aws(connectionId: ConnectionId): ReaderCredentialSource {
    let source = this.#awsSources.get(connectionId);
    if (source === undefined) {
      source = Object.freeze({
        current: () => this.#awsValuesOf(connectionId),
        subscribe: (listener: () => void) => this.#subscribe(connectionId, listener),
      });
      this.#awsSources.set(connectionId, source);
    }
    return source;
  }

  azure(connectionId: ConnectionId): ReaderTokenCredential {
    let credential = this.#azureCredentials.get(connectionId);
    if (credential === undefined) {
      credential = Object.freeze({
        getToken: (scopes: string | string[]) => this.#azureToken(connectionId, scopes),
        subscribe: (listener: () => void) => this.#subscribe(connectionId, listener),
      });
      this.#azureCredentials.set(connectionId, credential);
    }
    return credential;
  }

  #subscribe(connectionId: ConnectionId, listener: () => void): () => void {
    let listeners = this.#listeners.get(connectionId);
    if (listeners === undefined) {
      listeners = new Set();
      this.#listeners.set(connectionId, listeners);
    }
    listeners.add(listener);
    return () => {
      this.#listeners.get(connectionId)?.delete(listener);
    };
  }

  /** The reader's current credentials, asked of the vault at each call. */
  #readerCredentials(connectionId: ConnectionId): CloudCredentials | undefined {
    const reader = readerOf(this.#state, connectionId);
    return reader === undefined
      ? undefined
      : this.#vault.readerCredentials(reader.key, connectionId);
  }

  #awsValuesOf(connectionId: ConnectionId): Readonly<Record<string, SecretValue>> | undefined {
    const credentials = this.#readerCredentials(connectionId);
    if (!(credentials instanceof AwsCloudCredentials)) return undefined;
    let values = this.#awsValues.get(credentials);
    if (values === undefined) {
      const role = credentials.reveal().roleCredentials;
      values = Object.freeze({
        accessKeyId: new SecretValue(role.accessKeyId),
        secretAccessKey: new SecretValue(role.secretAccessKey),
        sessionToken: new SecretValue(role.sessionToken),
      });
      this.#awsValues.set(credentials, values);
    }
    return values;
  }

  async #azureToken(
    connectionId: ConnectionId,
    scopes: string | string[],
  ): Promise<{ token: string; expiresOnTimestamp: number } | null> {
    const reader = readerOf(this.#state, connectionId);
    const credentials = this.#readerCredentials(connectionId);
    if (reader === undefined || !(credentials instanceof AzureCloudCredentials)) return null;
    const identity = credentials.reveal();
    const asked = typeof scopes === "string" ? [scopes] : scopes;
    const issued = identity.scope.split(" ");
    if (asked.length > 0 && asked.every((scope) => issued.includes(scope))) {
      return {
        token: identity.accessToken.token,
        expiresOnTimestamp: identity.accessToken.expiresAt,
      };
    }
    const scope = asked[0];
    if (scope === undefined) return null;
    const answer = await this.#vault.tokenFor(reader.key, connectionId, scope);
    if (answer.outcome === "ok") {
      return { token: answer.token, expiresOnTimestamp: answer.expiresAt };
    }
    // Entra ID refuses the metrics token: the client keeps the refusal until the reader changes
    // (design choice 9).
    const refusal = scope === AZURE_METRICS_SCOPE ? azureScopedTokenRefusal(answer) : undefined;
    if (refusal !== undefined) {
      throw new AzureMetricsTokenRefusedError(reader.identityName, refusal);
    }
    return null;
  }

  // -- qualifying checks ------------------------------------------------------------------------

  /** The qualifying check over what the vault holds now; Azure with its kept answer. */
  #qualifiesNow(connection: CloudConnection, key: SessionKey): boolean {
    const credentials = this.#vault.readerCredentials(key, connection.id);
    if (credentials instanceof AwsCloudCredentials) {
      const { accountId, roleName } = credentials.reveal();
      return isQualifyingCloudIdentity(connection, { provider: "aws", accountId, roleName });
    }
    if (credentials instanceof AzureCloudCredentials) {
      return isQualifyingCloudIdentity(connection, {
        provider: "azure",
        tenantId: credentials.reveal().tenantId,
        permissions: this.#kept.get(pairId(connection.id, key)),
      });
    }
    return false;
  }

  /** Reads the permissions at the saved subscription with the Cloud_Identity's own token. */
  async #checkAzure(connection: CloudConnection, key: SessionKey): Promise<void> {
    const id = pairId(connection.id, key);
    const number = ++this.#nextCheck;
    this.#checks.set(id, number);
    const credentials = this.#vault.readerCredentials(key, connection.id);
    const subscriptionId = textOption(connection, "subscriptionId");
    let kept: KeptSubscriptionPermissions | undefined;
    if (credentials instanceof AzureCloudCredentials && subscriptionId !== undefined) {
      try {
        const permissions = await this.#readPermissions(connection, credentials, subscriptionId);
        kept = { subscriptionId, permissions };
      } catch {
        kept = undefined;
      }
    }
    // A newer check, a new sign-in, or the end of the candidate replaced this one.
    if (this.#checks.get(id) !== number) return;
    if (kept === undefined) this.#kept.delete(id);
    else this.#kept.set(id, kept);
    this.#apply({
      kind: "renew",
      connectionId: connection.id,
      key,
      qualifies: this.#qualifiesNow(connection, key),
    });
  }

  #forget(id: string): void {
    this.#kept.delete(id);
    this.#checks.delete(id);
  }

  // -- changes of reader ------------------------------------------------------------------------

  #apply(event: ReaderEvent): void {
    const before = this.#state;
    this.#state = readerReduce(before, event);
    const connectionIds = event.kind === "end-session" ? [...before.keys()] : [event.connectionId];
    for (const connectionId of connectionIds) {
      const previous = readerOf(before, connectionId);
      const next = readerOf(this.#state, connectionId);
      if (previous?.key === next?.key && previous?.identityName === next?.identityName) continue;
      this.#announce(connectionId);
      this.#onReaderChanged?.(connectionId);
      if (previous !== undefined) {
        this.#write("cloud-connection-reader-stopped", connectionId, previous, stopCauseOf(event));
      }
      if (next !== undefined) this.#write("cloud-connection-reader-started", connectionId, next);
    }
    if (event.kind === "end-session") this.#owners.delete(event.key);
  }

  /** Tells the sources' subscribers, so that the provider clients drop their caches. */
  #announce(connectionId: ConnectionId): void {
    for (const listener of [...(this.#listeners.get(connectionId) ?? [])]) listener();
  }

  #write(
    type: QuickConnectReadersProblem["eventType"],
    connectionId: ConnectionId,
    reader: ReaderCandidate,
    cause?: ReaderStopCause,
  ): void {
    const unwritten = (why: string): void =>
      this.#onProblem?.({
        kind: "reader-audit-unwritten",
        eventType: type,
        connectionId,
        problem: `The Audit_Entry ${type} was not written: ${why}.`,
      });
    const peeked = this.#sessions.peek(reader.key);
    if (peeked !== undefined && peeked.userId === reader.userId) {
      this.#owners.set(reader.key, peeked);
    }
    const owner = this.#owners.get(reader.key);
    const name = this.#connection(connectionId)?.name ?? this.#names.get(connectionId);
    if (owner === undefined || owner.userId !== reader.userId || name === undefined) {
      unwritten("its Session or Cloud_Connection is no longer known");
      return;
    }
    const base = {
      user: owner.identity,
      role: owner.role,
      clientIp: owner.lastRequestIp,
      connection: { id: connectionId, name },
      cloudIdentity: reader.identityName,
    };
    const event: AuditEvent =
      type === "cloud-connection-reader-started"
        ? { type, ...base }
        : { type, ...base, cause: cause ?? "cloud-identity-disconnected" };
    void this.#audit.write(event).then(
      (result) => {
        if (!result.ok) unwritten("the audit output did not accept it");
      },
      () => unwritten("the audit output did not accept it"),
    );
  }
}
