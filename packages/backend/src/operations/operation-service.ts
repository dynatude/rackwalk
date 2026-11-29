// The Operation_Service (vm-operations design, "operations/", Request lifecycle, Error Handling).
// The impure shell around the pure decision (`decideOperationRequest`) and lifecycle
// (`operationReduce`): it accepts or rejects each Operation request, submits each accepted one
// under the requesting User's Cloud_Identity, tracks it to a terminal Operation_Status, keeps the
// active Operations in storage and in the State_Sync, and tells the submitting Session of every
// change. Time comes from the injected clock and timers only.
//
// Serial evaluation (Req 3.10, 3.16, 3.25). `request` runs synchronously from the decision to the
// start of the submission: the State_Sync's WorldState, the vault, and the storage are all
// synchronous, so no other request is evaluated between the decision and the recording of the
// accepted Operation, and each later request sees it among the active Operations.
//
// Acceptance. The record is stored first: a storage failure rejects the request (500) before any
// provider is contacted, so no untracked Operation reaches a provider. Then the Operations that a
// Force_Power_Off preempts fail with Conflict (Req 3.12, 3.24), the active Operations go to the
// State_Sync in one `operations` step, the Operation joins the Session list, and the submission
// starts without being awaited (Req 7.9: Operations never wait for a read pause).
//
// Tracking. Per Operation:
//   - 30 seconds without an answer to the submission → `no-response`, In_Progress (Req 7.2);
//   - while In_Progress on a Cloud_Connection without Change_Events, an on-demand read every
//     5 seconds (Req 5.20);
//   - the Operation_Timeout after entering In_Progress → an on-demand read, then Timed_Out when it
//     returns or after 30 seconds without a result, unless the read gave another terminal status
//     (Req 5.9);
//   - every State_Sync step (`onStep`) feeds `observed` with the provider-reported state, and asks
//     for an on-demand read of a target that the step removed (Req 5.4, 7.4);
//   - a not-found read fails the Operation with Not_Found, and for a Component target reads its
//     entity too (Req 7.4, 7.5).
// On every change of a record, the Session receives an `OperationUpdateMessage` (Req 5.22) and the
// stored row is updated, or deleted at a terminal status, when the active Operation also leaves the
// State_Sync, which removes the pending overlay (Req 5.8).
//
// Restart (Req 5.25). `start` loads the stored Operations, sets each to In_Progress with the
// Operation_Timeout counted from the restart, and tracks it without submitting it again. Tracking
// needs reads only, which use the Cloud_Connection's credentials; no credential is stored.
//
// Credentials. The submission and the permission checks use the credentials that the vault holds
// for the requesting Session, User, and Cloud_Connection, and no others (Req 6.1, 6.3, 6.4). No
// message, problem, or record holds a credential; `CloudCredentials` prints as `[redacted]`.
import { randomUUID } from "node:crypto";
import {
  type ActiveOperation,
  type ActiveOperationForDecision,
  CHANGE_EVENTS_FEATURE,
  type CloudAdapter,
  type CompletionReport,
  type Component,
  type ComponentKey,
  type ConnectionId,
  decideOperationRequest,
  type Entity,
  type EntityKey,
  type ErrorCategory,
  type FieldScalar,
  type FieldValue,
  type ItemKey,
  isSelfLoop,
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OpaqueCredentials,
  type OperationDecl,
  type OperationId,
  type OperationName,
  type OperationPermission,
  type OperationRejection,
  type OperationRequestBody,
  type OperationTarget,
  type OperationTargetInfo,
  type OperationUpdateMessage,
  operationInCapabilitySet,
  type PermissionsResponse,
  type ProviderId,
  type SessionOperation,
  type SubmitResult,
} from "@rackwalk/contract";
import type { Clock, Timers } from "../adapters/runtime.js";
import type { CloudIdentityVault } from "../auth/cloud-identity/vault.js";
import type { Session, SessionKey } from "../auth/session-store.js";
import { dataHallId, entityKey as entityKeyOf } from "../core/keys.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import type { OperationRecord, Storage } from "../storage/storage.js";
import { overlayRecord, overlaysOf } from "../sync/overlay.js";
import type { CurrentStateResult, StateSync } from "../sync/state-sync.js";
import type { WorldState } from "../sync/world-state.js";
import { isTerminal, type LifecycleEvent, operationReduce } from "./lifecycle.js";
import { PermissionCache } from "./permission-cache.js";
import { SessionOperations } from "./session-operations.js";

/** How long a submission may go without an answer before the Operation is In_Progress (Req 7.2). */
export const NO_RESPONSE_MS = 30_000;

/** The polling period of an In_Progress Operation without Change_Events (Req 5.20). */
export const POLL_INTERVAL_MS = 5_000;

/** How long the timeout read may take before the Operation is Timed_Out without it (Req 5.9). */
export const TIMEOUT_READ_GRACE_MS = 30_000;

/** At most this many targets are checked at the provider at a time (design, `permissions`). */
export const PERMISSION_CHECK_CONCURRENCY = 8;

/** The message of the Operations of a removed Cloud_Connection. */
export const CONNECTION_REMOVED_MESSAGE = "The Cloud_Connection was removed.";

/** The message of a 404 for a target that no Cloud_Connection reports (Error Handling). */
export const UNKNOWN_TARGET_MESSAGE = "The target is no longer reported.";

/** The message of a 404 for an Operation that no enabled declaration declares. */
export const UNKNOWN_OPERATION_MESSAGE = "No enabled Extension declares the Operation.";

/** The message of a 500 when the accepted Operation could not be stored (Error Handling). */
export const NOT_STORED_MESSAGE = "The Operation could not be recorded and was not submitted.";

/** The message of a 500 after `close`. */
export const STOPPED_MESSAGE = "The Operation_Service has stopped.";

/** The message of a submission that the Cloud_Adapter could not take. */
export const NO_ADAPTER_MESSAGE = "The Cloud_Adapter of the target offers no Operations.";

/** The message of a submission or completion that rejected instead of resolving. */
export const UNEXPECTED_FAILURE_MESSAGE = "The request to the Cloud_Adapter failed unexpectedly.";

/** The parts of a Session that the Operation_Service reads. */
export type OperationSession = Pick<Session, "key" | "userId" | "identity">;

/** The outcome of `request`, which the route maps to a status code (design choice 11). */
export type OperationRequestOutcome =
  /** 202: the Operation was accepted and its submission started. */
  | { readonly outcome: "accepted"; readonly operation: SessionOperation }
  /** 409: one or more acceptance checks failed; nothing was recorded or submitted. */
  | { readonly outcome: "rejected"; readonly rejection: OperationRejection }
  /** 404: the target is reported by no Cloud_Connection, or the Operation is declared by none. */
  | { readonly outcome: "not-found"; readonly message: string }
  /** 500: the accepted Operation could not be stored, or the service has stopped; nothing submitted. */
  | { readonly outcome: "error"; readonly message: string };

/** Sends a message to every open socket of a Session; `SessionClients` fits (task 7.2). */
export interface OperationUpdateSender {
  send(key: SessionKey, message: OperationUpdateMessage): void;
}

/** A problem that the Operation_Service records for Administrators; none holds a credential. */
export interface OperationServiceProblem {
  readonly kind: "row-not-saved" | "row-not-deleted" | "rows-not-loaded" | "state-sync-failed";
  readonly operationId?: OperationId;
  readonly operation?: OperationName;
  readonly target?: ItemKey;
  readonly problem: string;
}

export interface OperationServiceOptions {
  readonly clock: Clock;
  readonly timers: Timers;
  /** The enabled Extensions, whose declarations hold every Operation. */
  readonly registry: ExtensionRegistry;
  readonly stateSync: Pick<
    StateSync,
    "connectionIds" | "state" | "applyOperations" | "requestCurrentState"
  >;
  readonly storage: Pick<
    Storage,
    "saveActiveOperation" | "deleteActiveOperation" | "loadActiveOperations"
  >;
  readonly vault: Pick<CloudIdentityVault, "credentialsFor">;
  /** The Cloud_Adapter of a Cloud_Connection, for its Operations. */
  readonly adapterOf: (connectionId: ConnectionId) => Pick<CloudAdapter, "operations"> | undefined;
  readonly sessionClients: OperationUpdateSender;
  /** The Operation_Timeout in milliseconds (Req 5.21). */
  readonly operationTimeoutMs: number;
  /** The permission cache; a new one on the clock by default. */
  readonly permissionCache?: PermissionCache;
  /** The identifier of a new Operation; a random UUID by default. */
  readonly newId?: () => OperationId;
  /** Receives every problem as it is recorded, for example to log it. */
  readonly onProblem?: (problem: OperationServiceProblem) => void;
}

/** A target as the Inventory reports it: an entity, or a Component with its entity. */
type FoundItem =
  | { readonly category: "entity"; readonly item: Entity; readonly entity: Entity }
  | {
      readonly category: "component";
      readonly item: Component;
      readonly entity: Entity | undefined;
    };

/** One Submitted or In_Progress Operation that the service tracks. */
interface Tracked {
  record: OperationRecord;
  readonly connectionId: ConnectionId;
  /** The state field of the Operation's validity table; undefined for an undeclared Operation. */
  readonly stateField: string | undefined;
  /** The target's entity, for a Component target, once known. */
  entityKey: EntityKey | undefined;
  readonly componentTarget: boolean;
  cancelNoResponse: (() => void) | undefined;
  cancelPoll: (() => void) | undefined;
  cancelTimeout: (() => void) | undefined;
  cancelTimeoutGrace: (() => void) | undefined;
  /** The on-demand read of the target in flight, if any. */
  reading: Promise<void> | undefined;
  /** Whether the Operation_Timeout has passed. */
  timedOut: boolean;
}

const ITEM_INDEX = new WeakMap<WorldState["inventory"], Map<ItemKey, FoundItem>>();

/** The entities and Components of a WorldState by key, built once per Inventory. */
function itemIndexOf(state: WorldState): Map<ItemKey, FoundItem> {
  let index = ITEM_INDEX.get(state.inventory);
  if (index === undefined) {
    index = new Map();
    const entities = new Map<EntityKey, Entity>();
    for (const entity of state.inventory.entities) {
      entities.set(entity.key, entity);
      index.set(entity.key, { category: "entity", item: entity, entity });
    }
    for (const component of state.inventory.components) {
      index.set(component.key, {
        category: "component",
        item: component,
        entity: entities.get(component.entityKey),
      });
    }
    ITEM_INDEX.set(state.inventory, index);
  }
  return index;
}

function scalarOf(value: FieldValue | undefined): FieldScalar | null {
  return value === undefined || Array.isArray(value) ? null : value;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The SessionOperation that the Session list and the client receive: the record's projection. */
export function sessionOperationOf(record: OperationRecord): SessionOperation {
  const {
    sessionKey: _sessionKey,
    userId: _userId,
    submittedBy: _submittedBy,
    expected: _expected,
    selfLoop: _selfLoop,
    inProgressSince: _inProgressSince,
    ...operation
  } = record;
  return operation;
}

function activeOf(record: OperationRecord): ActiveOperation {
  return {
    id: record.id,
    operation: record.operation,
    target: record.target.key,
    submittedBy: record.submittedBy,
    startedAt: record.submittedAt,
  };
}

/** The target as a Cloud_Adapter receives it: provider-reported fields, no pending overlay. */
function operationTargetOf(found: FoundItem): OperationTarget {
  const entityProviderId: ProviderId | undefined =
    found.category === "component" ? found.entity?.providerId : undefined;
  return {
    kind: found.item.kind,
    providerId: found.item.providerId,
    ...(entityProviderId === undefined ? {} : { entityProviderId }),
    fields: found.item.fields,
  };
}

export class OperationService {
  readonly #clock: Clock;
  readonly #timers: Timers;
  readonly #registry: ExtensionRegistry;
  readonly #stateSync: OperationServiceOptions["stateSync"];
  readonly #storage: OperationServiceOptions["storage"];
  readonly #vault: OperationServiceOptions["vault"];
  readonly #adapterOf: OperationServiceOptions["adapterOf"];
  readonly #sessionClients: OperationUpdateSender;
  readonly #operationTimeoutMs: number;
  readonly #permissions: PermissionCache;
  readonly #newId: () => OperationId;
  readonly #onProblem: ((problem: OperationServiceProblem) => void) | undefined;
  readonly #sessionOperations = new SessionOperations();
  readonly #decls = new Map<OperationName, OperationDecl>();
  /** The Submitted and In_Progress Operations, in order of acceptance. */
  readonly #active = new Map<OperationId, Tracked>();
  /** Rows whose save (a record) or delete (null) failed, retried at the next change. */
  readonly #rowRetries = new Map<OperationId, OperationRecord | null>();
  #closed = false;

  constructor(options: OperationServiceOptions) {
    this.#clock = options.clock;
    this.#timers = options.timers;
    this.#registry = options.registry;
    this.#stateSync = options.stateSync;
    this.#storage = options.storage;
    this.#vault = options.vault;
    this.#adapterOf = options.adapterOf;
    this.#sessionClients = options.sessionClients;
    this.#operationTimeoutMs = options.operationTimeoutMs;
    this.#permissions = options.permissionCache ?? new PermissionCache(options.clock);
    this.#newId = options.newId ?? (() => randomUUID() as OperationId);
    this.#onProblem = options.onProblem;
    for (const { declaration } of options.registry.declarations) {
      for (const decl of declaration.operations) {
        this.#decls.set(decl.name, decl);
      }
    }
  }

  // -- requests ---------------------------------------------------------------------------------

  /**
   * Evaluates one Operation request and, on acceptance, records and submits it. Synchronous up to
   * the start of the submission (file header), so requests are evaluated in the order received.
   */
  request(session: OperationSession, body: OperationRequestBody): OperationRequestOutcome {
    if (this.#closed) return { outcome: "error", message: STOPPED_MESSAGE };
    const connectionId = this.#connectionOf(body.target);
    const state = connectionId === undefined ? undefined : this.#stateSync.state(connectionId);
    const found = state === undefined ? undefined : itemIndexOf(state).get(body.target);
    if (connectionId === undefined || state === undefined || found === undefined) {
      return { outcome: "not-found", message: UNKNOWN_TARGET_MESSAGE };
    }
    const decl = this.#decls.get(body.operation);
    if (decl === undefined) {
      return { outcome: "not-found", message: UNKNOWN_OPERATION_MESSAGE };
    }
    const credentials = this.#vault.credentialsFor(session.key, session.userId, connectionId);
    const overlays = overlayFieldsOf(state);
    const entity = found.entity;
    const decision = decideOperationRequest({
      request: body,
      decl,
      targetKind: found.item.kind,
      targetFields: overlays(found.item),
      ...(found.category === "component"
        ? {
            entityKey: found.item.entityKey,
            ...(entity === undefined ? {} : { entityFields: overlays(entity) }),
          }
        : {}),
      capabilitySet: state.capabilitySet,
      targetKindFeatures: this.#registry.kind(found.item.kind)?.features ?? [],
      hasCloudIdentity: credentials !== undefined,
      active: this.#activeForDecision(connectionId),
    });
    if (decision.outcome === "reject") {
      return { outcome: "rejected", rejection: decision.rejection };
    }
    if (credentials === undefined) {
      // The decision rejects a request without a Cloud_Identity; this keeps the types honest.
      return { outcome: "error", message: NOT_STORED_MESSAGE };
    }

    const now = this.#clock.now();
    const region = entity?.region;
    const target: OperationTargetInfo = {
      key: body.target,
      kind: found.item.kind,
      name: found.item.name,
      ...(found.category === "component" && entity !== undefined
        ? { entityName: entity.name }
        : {}),
      connectionId,
      dataHall: dataHallId(connectionId, region ?? ""),
    };
    const record: OperationRecord = {
      id: this.#newId(),
      operation: decl.name,
      target,
      status: "Submitted",
      submittedAt: now,
      sessionKey: session.key,
      userId: session.userId,
      submittedBy: session.identity.displayName,
      expected: decl.validity.expectedResult,
      selfLoop: isSelfLoop(decl),
    };
    // Stored before anything else happens, so no untracked Operation reaches a provider.
    try {
      this.#storage.saveActiveOperation(record);
    } catch (error) {
      this.#problem({
        kind: "row-not-saved",
        operationId: record.id,
        operation: record.operation,
        target: record.target.key,
        problem: `The accepted ${record.operation} of ${session.identity.displayName} on ${record.target.key} could not be stored (${describe(error)}).`,
      });
      return { outcome: "error", message: NOT_STORED_MESSAGE };
    }
    const tracked: Tracked = {
      record,
      connectionId,
      stateField: decl.validity.stateField,
      entityKey: found.category === "component" ? found.item.entityKey : undefined,
      componentTarget: found.category === "component",
      cancelNoResponse: undefined,
      cancelPoll: undefined,
      cancelTimeout: undefined,
      cancelTimeoutGrace: undefined,
      reading: undefined,
      timedOut: false,
    };
    this.#active.set(record.id, tracked);

    // Req 3.12, 3.24: the preempted Operations fail with Conflict.
    const removed: OperationId[] = [];
    for (const id of decision.preempted) {
      const other = this.#active.get(id);
      const event: LifecycleEvent = {
        kind: "preempted",
        by: { operation: decl.name, submittedBy: record.submittedBy },
      };
      if (other !== undefined && this.#apply(other, event)) removed.push(id);
    }
    this.#syncOperations(connectionId, { upsert: [activeOf(record)], remove: removed });
    this.#sessionOperations.add(session.key, sessionOperationOf(record));
    this.#send(record);

    void this.#submit(tracked, {
      operation: decl.name,
      target: operationTargetOf(found),
      credentials,
    });
    return { outcome: "accepted", operation: sessionOperationOf(record) };
  }

  /** The Session's Operations, newest first (Req 5.11, 5.23). */
  sessionOperations(sessionKey: SessionKey): SessionOperation[] {
    return this.#sessionOperations.list(sessionKey);
  }

  /** The Session ended: drops its list and its cached Operation_Permissions. */
  endSession(sessionKey: SessionKey): void {
    this.#sessionOperations.endSession(sessionKey);
    this.#permissions.endSession(sessionKey);
  }

  /** The vault reported `connected` for the pair: its Operation_Permissions are determined anew (Req 6.6). */
  cloudIdentityConnected(sessionKey: SessionKey, connectionId: ConnectionId): void {
    this.#permissions.connected(sessionKey, connectionId);
  }

  // -- permissions ------------------------------------------------------------------------------

  /**
   * The Operation_Permissions of the Session's Cloud_Identity for each target's Operations in the
   * Capability_Set (Req 6.4): from the cache where determined less than 5 minutes ago (Req 6.6),
   * else from the Cloud_Adapter, at most 8 targets at a time. A target that no Cloud_Connection
   * reports, or whose Cloud_Connection the Session holds no Cloud_Identity for, gets no answer.
   */
  async permissions(
    session: OperationSession,
    targets: readonly (EntityKey | ComponentKey)[],
  ): Promise<PermissionsResponse> {
    const unique = [...new Set(targets)];
    const results: PermissionsResponse["permissions"][] = unique.map(() => []);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        const target = unique[index];
        if (target === undefined) return;
        results[index] = await this.#permissionsOf(session, target);
      }
    };
    const workers = Math.min(PERMISSION_CHECK_CONCURRENCY, unique.length);
    await Promise.all(Array.from({ length: workers }, worker));
    return { permissions: results.flat() };
  }

  async #permissionsOf(
    session: OperationSession,
    target: EntityKey | ComponentKey,
  ): Promise<PermissionsResponse["permissions"]> {
    const connectionId = this.#connectionOf(target);
    const state = connectionId === undefined ? undefined : this.#stateSync.state(connectionId);
    const found = state === undefined ? undefined : itemIndexOf(state).get(target);
    if (connectionId === undefined || state === undefined || found === undefined) return [];
    const credentials = this.#vault.credentialsFor(session.key, session.userId, connectionId);
    if (credentials === undefined) return [];
    const features = this.#registry.kind(found.item.kind)?.features ?? [];
    const operations = [...this.#decls.values()]
      .filter(
        (decl) =>
          decl.targetKind === found.item.kind &&
          operationInCapabilitySet(decl, features, state.capabilitySet),
      )
      .map((decl) => decl.name);
    const answers = new Map<OperationName, OperationPermission>();
    const missing: OperationName[] = [];
    for (const operation of operations) {
      const cached = this.#permissions.get(session.key, connectionId, target, operation);
      if (cached === undefined) missing.push(operation);
      else answers.set(operation, cached);
    }
    if (missing.length > 0) {
      const adapter = this.#adapterOf(connectionId)?.operations;
      let checked: ReadonlyMap<OperationName, OperationPermission> | undefined;
      if (adapter !== undefined) {
        try {
          checked = await adapter.checkPermissions(
            operationTargetOf(found),
            missing,
            credentials as OpaqueCredentials,
          );
        } catch {
          checked = undefined;
        }
      }
      for (const operation of missing) {
        const permission = checked?.get(operation) ?? "Unknown";
        // Only an answer of the Cloud_Adapter is a determined Operation_Permission.
        if (checked !== undefined) {
          this.#permissions.set(session.key, connectionId, target, operation, permission);
        }
        answers.set(operation, permission);
      }
    }
    return operations.map((operation) => ({
      target,
      operation,
      permission: answers.get(operation) ?? "Unknown",
    }));
  }

  // -- State_Sync steps -------------------------------------------------------------------------

  /**
   * The State_Sync step listener (design choice 5): feeds each In_Progress Operation of the
   * Cloud_Connection the provider-reported state of its target (Req 5.4), and asks for an
   * on-demand read of a target that the step removed (Req 7.4).
   */
  onStep(connectionId: ConnectionId, state: WorldState): void {
    if (this.#closed) return;
    const index = itemIndexOf(state);
    for (const tracked of [...this.#active.values()]) {
      if (tracked.connectionId !== connectionId || tracked.record.status !== "In_Progress") {
        continue;
      }
      if (this.#active.get(tracked.record.id) !== tracked) continue;
      const found = index.get(tracked.record.target.key);
      if (found === undefined) {
        if (tracked.reading === undefined) void this.#read(tracked);
        continue;
      }
      if (tracked.componentTarget && found.category === "component") {
        tracked.entityKey = found.item.entityKey;
      }
      if (tracked.stateField !== undefined) {
        this.#step(tracked, { kind: "observed", state: found.item.fields[tracked.stateField] });
      }
    }
  }

  // -- lifecycle of the service -----------------------------------------------------------------

  /**
   * Loads the stored Operations and tracks each as In_Progress, with the Operation_Timeout counted
   * from now, without submitting it again (Req 5.25).
   */
  start(): void {
    if (this.#closed) return;
    let records: OperationRecord[];
    try {
      records = this.#storage.loadActiveOperations();
    } catch (error) {
      this.#problem({
        kind: "rows-not-loaded",
        problem: `The stored active Operations could not be loaded (${describe(error)}).`,
      });
      return;
    }
    const now = this.#clock.now();
    const upserts = new Map<ConnectionId, ActiveOperation[]>();
    for (const stored of records) {
      if (this.#active.has(stored.id) || isTerminal(stored.status)) continue;
      const record: OperationRecord = { ...stored, status: "In_Progress", inProgressSince: now };
      const connectionId = record.target.connectionId;
      const state = this.#stateSync.state(connectionId);
      const found = state === undefined ? undefined : itemIndexOf(state).get(record.target.key);
      const kind = this.#registry.kind(record.target.kind);
      const tracked: Tracked = {
        record,
        connectionId,
        stateField: this.#decls.get(record.operation)?.validity.stateField,
        entityKey: found?.category === "component" ? found.item.entityKey : undefined,
        componentTarget: kind?.category === "component",
        cancelNoResponse: undefined,
        cancelPoll: undefined,
        cancelTimeout: undefined,
        cancelTimeoutGrace: undefined,
        reading: undefined,
        timedOut: false,
      };
      this.#active.set(record.id, tracked);
      this.#saveRow(record);
      const list = upserts.get(connectionId) ?? [];
      list.push(activeOf(record));
      upserts.set(connectionId, list);
      this.#startTracking(tracked);
    }
    for (const [connectionId, upsert] of upserts) {
      this.#syncOperations(connectionId, { upsert });
    }
  }

  /**
   * The Cloud_Connection was removed: each of its active Operations fails with Not_Found and the
   * message "The Cloud_Connection was removed.".
   */
  removeConnection(connectionId: ConnectionId): void {
    const removed: OperationId[] = [];
    for (const tracked of [...this.#active.values()]) {
      if (tracked.connectionId !== connectionId) continue;
      const event: LifecycleEvent = {
        kind: "failed",
        category: "Not_Found",
        message: CONNECTION_REMOVED_MESSAGE,
      };
      if (this.#apply(tracked, event)) removed.push(tracked.record.id);
    }
    if (removed.length > 0 && this.#stateSync.state(connectionId) !== undefined) {
      this.#syncOperations(connectionId, { remove: removed });
    }
  }

  /**
   * Stops every timer and all tracking. The stored rows stay, so a restart continues tracking
   * (Req 5.25). Later calls of `request` answer with an error.
   */
  close(): void {
    this.#closed = true;
    for (const tracked of this.#active.values()) this.#cancelTimers(tracked);
    this.#active.clear();
  }

  // -- submission -------------------------------------------------------------------------------

  async #submit(
    tracked: Tracked,
    request: { operation: OperationName; target: OperationTarget; credentials: OpaqueCredentials },
  ): Promise<void> {
    tracked.cancelNoResponse = this.#timers.setTimeout(() => {
      tracked.cancelNoResponse = undefined;
      this.#step(tracked, { kind: "no-response" });
    }, NO_RESPONSE_MS);
    const adapter = this.#adapterOf(tracked.connectionId)?.operations;
    let result: SubmitResult;
    if (adapter === undefined) {
      await Promise.resolve();
      result = { outcome: "failed", category: "Provider_Error", message: NO_ADAPTER_MESSAGE };
    } else {
      try {
        // The requesting User's Cloud_Identity only, never the Cloud_Connection's (Req 6.1).
        result = await adapter.submit(request);
      } catch {
        result = failure("Provider_Error", UNEXPECTED_FAILURE_MESSAGE);
      }
    }
    tracked.cancelNoResponse?.();
    tracked.cancelNoResponse = undefined;
    if (result.outcome === "failed") {
      this.#step(tracked, { kind: "failed", category: result.category, message: result.message });
      return;
    }
    this.#step(tracked, {
      kind: "acknowledged",
      ...(result.requestId === undefined ? {} : { requestId: result.requestId }),
    });
    let report: CompletionReport;
    try {
      report = await result.completion;
    } catch {
      report = failure("Provider_Error", UNEXPECTED_FAILURE_MESSAGE);
    }
    if (report.outcome === "failed") {
      this.#step(tracked, { kind: "failed", category: report.category, message: report.message });
    } else {
      this.#step(tracked, { kind: "completion", completion: report.outcome });
    }
  }

  // -- tracking ---------------------------------------------------------------------------------

  /** Starts the timers of an Operation that entered In_Progress. */
  #startTracking(tracked: Tracked): void {
    const since = tracked.record.inProgressSince ?? this.#clock.now();
    tracked.cancelTimeout = this.#timers.setTimeout(
      () => {
        tracked.cancelTimeout = undefined;
        this.#onTimeout(tracked);
      },
      since + this.#operationTimeoutMs - this.#clock.now(),
    );
    const capabilitySet = this.#stateSync.state(tracked.connectionId)?.capabilitySet;
    if (capabilitySet === undefined || !capabilitySet.includes(CHANGE_EVENTS_FEATURE)) {
      this.#schedulePoll(tracked);
    }
  }

  /** Req 5.20: an on-demand read at least once every 5 seconds while In_Progress. */
  #schedulePoll(tracked: Tracked): void {
    tracked.cancelPoll = this.#timers.setTimeout(() => {
      tracked.cancelPoll = undefined;
      if (!this.#isActive(tracked)) return;
      if (tracked.reading === undefined) void this.#read(tracked);
      this.#schedulePoll(tracked);
    }, POLL_INTERVAL_MS);
  }

  /** Req 5.9: the timeout read, then Timed_Out when it returns or after 30 seconds. */
  #onTimeout(tracked: Tracked): void {
    if (!this.#isActive(tracked)) return;
    tracked.timedOut = true;
    tracked.cancelTimeoutGrace = this.#timers.setTimeout(() => {
      tracked.cancelTimeoutGrace = undefined;
      this.#timeOut(tracked);
    }, TIMEOUT_READ_GRACE_MS);
    const pending = tracked.reading ?? Promise.resolve();
    // A read that started before the timeout is awaited, then the timeout read itself runs.
    void pending.then(() => this.#read(tracked)).then(() => this.#timeOut(tracked));
  }

  #timeOut(tracked: Tracked): void {
    if (!this.#isActive(tracked)) return;
    const state = this.#stateSync.state(tracked.connectionId);
    const found =
      state === undefined ? undefined : itemIndexOf(state).get(tracked.record.target.key);
    const latest =
      found === undefined || tracked.stateField === undefined
        ? null
        : scalarOf(found.item.fields[tracked.stateField]);
    this.#step(tracked, { kind: "timed-out", latestState: latest });
  }

  /**
   * One on-demand read of the target (hall-model Req 8.16 to 8.18). A found result reaches the
   * Operation through `onStep`; a not-found result fails it with Not_Found and, for a Component
   * target, reads its entity (Req 7.4, 7.5). A failed read leaves the Operation as it is.
   */
  #read(tracked: Tracked): Promise<void> {
    if (!this.#isActive(tracked)) return Promise.resolve();
    if (tracked.reading !== undefined) return tracked.reading;
    const reading = (async () => {
      let result: CurrentStateResult;
      try {
        result = await this.#stateSync.requestCurrentState(tracked.record.target.key);
      } catch {
        return;
      }
      if (result.outcome !== "applied") return;
      if (result.result.result === "not-found") {
        const entityKey = tracked.entityKey;
        this.#step(tracked, { kind: "not-found" });
        if (tracked.componentTarget && entityKey !== undefined) {
          void this.#stateSync.requestCurrentState(entityKey).catch(() => undefined);
        }
      }
    })().finally(() => {
      if (tracked.reading === reading) tracked.reading = undefined;
    });
    tracked.reading = reading;
    return reading;
  }

  // -- record changes ---------------------------------------------------------------------------

  /** Applies one event and, at a terminal status, removes the active Operation from the State_Sync. */
  #step(tracked: Tracked, event: LifecycleEvent): void {
    if (this.#apply(tracked, event)) {
      this.#syncOperations(tracked.connectionId, { remove: [tracked.record.id] });
    }
  }

  /**
   * Applies one event to a tracked Operation: stores or deletes its row, updates the Session list,
   * and sends the Session the change. Returns whether the Operation became terminal; the caller
   * removes it from the State_Sync.
   */
  #apply(tracked: Tracked, event: LifecycleEvent): boolean {
    if (this.#closed || !this.#isActive(tracked)) return false;
    const before = tracked.record;
    const after = operationReduce(before, event, this.#clock.now());
    if (after === before) return false;
    tracked.record = after;
    this.#retryRows();
    const terminal = isTerminal(after.status);
    if (terminal) {
      this.#cancelTimers(tracked);
      this.#active.delete(after.id);
      this.#deleteRow(after);
      if (after.status === "Failed" && after.errorCategory === "Authorization") {
        // Req 7.6: the provider refused the Cloud_Identity.
        this.#permissions.set(
          after.sessionKey,
          tracked.connectionId,
          after.target.key,
          after.operation,
          "Refused",
        );
      }
    } else {
      this.#saveRow(after);
      if (before.status === "Submitted" && after.status === "In_Progress") {
        this.#startTracking(tracked);
      }
    }
    this.#sessionOperations.update(after.sessionKey, sessionOperationOf(after));
    // Each status change (Req 5.22), and a request identifier that arrives after `no-response`
    // (Req 6.8). A completion recorded on an In_Progress Operation reaches the client with the
    // terminal status.
    if (after.status !== before.status || after.requestId !== before.requestId) {
      this.#send(after);
    }
    return terminal;
  }

  #send(record: OperationRecord): void {
    try {
      this.#sessionClients.send(record.sessionKey, {
        type: OPERATION_UPDATE_MESSAGE_TYPE,
        operation: sessionOperationOf(record),
      });
    } catch {
      // A failing socket is left to its own close handler.
    }
  }

  #syncOperations(
    connectionId: ConnectionId,
    change: { upsert?: ActiveOperation[]; remove?: OperationId[] },
  ): void {
    try {
      this.#stateSync.applyOperations(connectionId, change);
    } catch (error) {
      this.#problem({
        kind: "state-sync-failed",
        problem: `The active Operations of ${connectionId} could not be applied (${describe(error)}).`,
      });
    }
  }

  #saveRow(record: OperationRecord): void {
    try {
      this.#storage.saveActiveOperation(record);
      this.#rowRetries.delete(record.id);
    } catch (error) {
      this.#rowRetries.set(record.id, record);
      this.#rowProblem("row-not-saved", record, error);
    }
  }

  #deleteRow(record: OperationRecord): void {
    try {
      this.#storage.deleteActiveOperation(record.id);
      this.#rowRetries.delete(record.id);
    } catch (error) {
      this.#rowRetries.set(record.id, null);
      this.#rowProblem("row-not-deleted", record, error);
    }
  }

  /** Retries the rows whose last save or delete failed (Error Handling, "Storage failure"). */
  #retryRows(): void {
    for (const [id, record] of [...this.#rowRetries]) {
      try {
        if (record === null) this.#storage.deleteActiveOperation(id);
        else this.#storage.saveActiveOperation(record);
        this.#rowRetries.delete(id);
      } catch {
        // Recorded when it first failed; tried again at the next change.
      }
    }
  }

  #rowProblem(
    kind: "row-not-saved" | "row-not-deleted",
    record: OperationRecord,
    error: unknown,
  ): void {
    const action = kind === "row-not-saved" ? "stored" : "deleted";
    this.#problem({
      kind,
      operationId: record.id,
      operation: record.operation,
      target: record.target.key,
      problem: `The stored row of the ${record.operation} of ${record.submittedBy} on ${record.target.key} (${record.status}) could not be ${action} (${describe(error)}).`,
    });
  }

  #problem(problem: OperationServiceProblem): void {
    try {
      this.#onProblem?.(problem);
    } catch {
      // A failing problem listener changes nothing.
    }
  }

  // -- helpers ----------------------------------------------------------------------------------

  #isActive(tracked: Tracked): boolean {
    return !this.#closed && this.#active.get(tracked.record.id) === tracked;
  }

  #cancelTimers(tracked: Tracked): void {
    tracked.cancelNoResponse?.();
    tracked.cancelPoll?.();
    tracked.cancelTimeout?.();
    tracked.cancelTimeoutGrace?.();
    tracked.cancelNoResponse = undefined;
    tracked.cancelPoll = undefined;
    tracked.cancelTimeout = undefined;
    tracked.cancelTimeoutGrace = undefined;
  }

  /** The Cloud_Connection whose keys start like this key (`core/keys.ts`). */
  #connectionOf(key: ItemKey): ConnectionId | undefined {
    for (const connectionId of this.#stateSync.connectionIds) {
      if (key.startsWith(entityKeyOf(connectionId, "" as ProviderId))) return connectionId;
    }
    return undefined;
  }

  /** The active Operations of a Cloud_Connection as the decision reads them. */
  #activeForDecision(connectionId: ConnectionId): ActiveOperationForDecision[] {
    const state = this.#stateSync.state(connectionId);
    const result: ActiveOperationForDecision[] = [];
    for (const tracked of this.#active.values()) {
      if (tracked.connectionId !== connectionId) continue;
      if (tracked.componentTarget && tracked.entityKey === undefined && state !== undefined) {
        const found = itemIndexOf(state).get(tracked.record.target.key);
        if (found?.category === "component") tracked.entityKey = found.item.entityKey;
      }
      const conflictsWith = this.#decls.get(tracked.record.operation)?.conflictsWith;
      result.push({
        id: tracked.record.id,
        operation: tracked.record.operation,
        target: tracked.record.target.key,
        targetName: tracked.record.target.name,
        ...(tracked.entityKey === undefined ? {} : { entityKey: tracked.entityKey }),
        ...(conflictsWith === undefined ? {} : { conflictsWith }),
        submittedBy: tracked.record.submittedBy,
      });
    }
    return result;
  }
}

function failure(
  category: ErrorCategory,
  message: string,
): { outcome: "failed"; category: ErrorCategory; message: string } {
  return { outcome: "failed", category, message };
}

/** The fields of an entity or Component with the WorldState's pending overlay applied. */
function overlayFieldsOf(state: WorldState): (record: Entity | Component) => Entity["fields"] {
  const overlays = overlaysOf(state);
  return (record) => overlayRecord(record, overlays).fields;
}
