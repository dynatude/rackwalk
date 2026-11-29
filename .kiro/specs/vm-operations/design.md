# Design Document: vm-operations

## Overview

vm-operations adds Operations to Rackwalk: the VM and Host Operations of the Compute_Extension, the Operations that other Extensions declare, and the way the Rackwalk_Backend validates, submits under the requesting User's Cloud_Identity, tracks, persists, and reports each one. The Rackwalk_Client gains Operation controls on Front_Panels, Rear_Panels, and Component details, the Confirmation_Dialog, Operation progress, and the Operation notifications and list in the Notification_Center.

Most of the ground is already laid by earlier specs, and this design reuses it:

| Already in the code | Where | What vm-operations does with it |
|---|---|---|
| `OperationDecl`, `OperationValidityTable`, `OperationPublic`, `OperationPermission`, `ProviderOperationSupport`, `SimulatedOperationChange` | `contract/src/extension.ts` | Uses them as the one model of every Operation, the Compute_Extension's included. Two small changes (design choice 2). |
| `COMPUTE_FEATURES` with one feature per VM and Host Operation | `contract/src/capability.ts` | Assigns each Compute Operation to its feature. |
| Compute_Extension declaration with `operations: []` | `backend/src/extensions/compute.ts` | Declares the eight Operations, their simulated changes, and wires the AWS and Azure entries. |
| `AWS_VM_OPERATION_ENTRIES`, `AZURE_VM_OPERATION_ENTRIES`, `aggregatePermission` | `backend/src/adapters/{aws,azure}/compute-provider.ts`, `production-adapter.ts` | Attaches them to the Provider_Supports (administration design choice 16) and calls them through a new adapter operation interface. |
| `CloudIdentityVault.credentialsFor`, `simulatedCloudIdentityOf` | `backend/src/auth/cloud-identity/` | The only source of the credentials of an Operation and of the simulated permission rule. |
| `SimSettings.operationDelay`, `operationFailurePercentage`, `operationPermittedGroups` | `contract/src/connection.ts` | The Simulated_Adapter reads them (administration design choice 19). |
| `StateSync.requestCurrentState`, `WorldState.inventory` (provider values only) | `backend/src/sync/` | The on-demand read of a target, and the provider-reported state from which outcomes are decided. |
| `SessionClients.send`, `UpdateHub`, `HallPart` | `backend/src/auth/session-clients.ts`, `sync/hub.ts`, `contract/src/wire.ts` | Carry Operation results to the submitting Session and active Operations to every viewer of a Data_Hall. |

### Research findings that shape the design

- **Provider error codes.** EC2 reports permission refusals as `UnauthorizedOperation`, expired or invalid credentials as `AuthFailure` or `ExpiredToken`, throttling as `RequestLimitExceeded`, a missing instance as `InvalidInstanceID.NotFound`, and a wrong instance state as `IncorrectInstanceState` ([EC2 API error codes](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/errors-overview.html)). ARM answers throttling with HTTP 429 and a `Retry-After` header ([ARM throttling](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/request-limits-and-throttling)), refusals with 403 `AuthorizationFailed`, expired tokens with 401 `ExpiredAuthenticationToken` or `InvalidAuthenticationToken`, a missing resource with 404 `ResourceNotFound`, and a conflicting operation with 409 `Conflict` or `OperationNotAllowed` ([ARM common errors](https://learn.microsoft.com/en-us/azure/azure-resource-manager/troubleshooting/common-deployment-errors)). These codes give the Error_Category mapping in Error Handling. Content was rephrased for compliance with licensing restrictions.
- **Azure long-running operations.** ARM answers a VM action with 202 and an `Azure-AsyncOperation` URL and completes later, so the existing Azure entries resolve only on completion. The Operation_Service needs the acceptance separately to move to In_Progress (Req 5.13), which design choice 3 adds.
- **Serial evaluation.** Node.js runs each request handler to its first `await` without interruption, and `better-sqlite3` and `CloudIdentityVault.credentialsFor` are synchronous. The whole acceptance decision and its recording therefore run in one synchronous section, which gives the "one at a time in the order received" behavior of Req 3.10, 3.16, and 3.25 without a lock.

## Architecture

```mermaid
flowchart LR
  subgraph Client[Rackwalk_Client]
    Panels[Front/Rear panels<br/>Component details] --> Offer[offerOperation<br/>contract]
    Panels --> Dialog[Confirmation_Dialog model]
    Dialog --> OpsApi[operations-api]
    OpsStore[operations-store] --> NC[Notification_Center]
  end
  subgraph Backend[Rackwalk_Backend]
    Routes[operations routes] --> OS[Operation_Service]
    OS --> Decide[decideOperationRequest<br/>contract, pure]
    OS --> Life[operationReduce<br/>pure]
    OS --> Vault[CloudIdentityVault]
    OS --> Perm[PermissionCache]
    OS --> Store[(SQLite active_operations)]
    OS --> SS[StateSync.applyOperations<br/>requestCurrentState]
    OS --> Adapter[CloudAdapter.operations]
    SS --> Hub[UpdateHub]
    OS --> SC[SessionClients.send]
  end
  OpsApi -- POST /api/operations --> Routes
  Panels -- POST /api/operations/permissions --> Routes
  Hub -- HallPart: operation, pending records --> Client
  SC -- operation-update --> OpsStore
  Adapter --> Sim[Simulated_Adapter]
  Adapter --> Prod[Production_Adapter<br/>Provider_Support entries]
```

### Request lifecycle

```mermaid
sequenceDiagram
  participant C as Rackwalk_Client
  participant R as operations route
  participant O as Operation_Service
  participant S as StateSync
  participant A as Cloud_Adapter
  C->>R: POST /api/operations {operation, target, confirmed}
  R->>O: request(session, body)
  Note over O: synchronous: decide, record Submitted,<br/>preempt, persist, applyOperations
  O->>S: applyOperations(upsert active op)
  S-->>C: HallPart (operation + pending record) to every viewer
  O-->>R: 202 SessionOperation (or 409 OperationRejection)
  O->>A: submit(target, credentials of the User's Cloud_Identity)
  A-->>O: accepted (requestId) / failure
  O-->>C: operation-update In_Progress (Session sockets)
  loop until terminal
    S-->>O: step listener: provider-reported state of tracked targets
    O->>S: requestCurrentState (5 s poll without Change_Events, at timeout)
    A-->>O: completion report (completed / accepted / failed)
  end
  O->>S: applyOperations(remove)
  O-->>C: operation-update terminal (every socket of the Session)
```

### Design choices

1. **The Compute Operations are ordinary `OperationDecl`s.** The Compute_Extension declares Power_On to Exit_Maintenance as `OperationDecl`s in `compute.ts`, so one validator, one decision function, one lifecycle, and one client model serve every Operation (Extension model: "Rackwalk has no kinds of its own"). The VM table and Host table of Req 3 become the validity tables of those declarations. The rules that the requirements state only for named Compute Operations live in one contract module, `compute-operation-rules.ts`: Force_Power_Off preempts and is never blocked by Component Operations (Req 3.8, 3.12, 3.23, 3.24), Suspend needs `canSuspend` (Req 3.27), and the Host Operations need `host-maintenance` in the Capability_Set (Req 3.11). Hard-coding these by name, instead of adding declared flags to `OperationDecl`, keeps the Extension model unchanged (YAGNI); no other Extension needs them.
2. **Two contract changes to `OperationDecl`.** `pendingValue` becomes optional: the Host Operations have none, because Req 5.15 overlays only VMs and Extension Operation targets. The declaration validator requires it for every Operation of every declaration other than the Compute_Extension's (Req 3.17). `ProviderOperationContext` gains an optional `accepted(requestId?)` callback (design choice 3).
3. **Acknowledgement separate from completion.** A Provider_Support entry that waits for completion, such as the Azure entries, calls `context.accepted(requestId)` when the provider accepts the request. Where an entry never calls it, the resolution of `run` is the acknowledgement. The Production_Adapter turns both into one `SubmitResult` with a `completion` promise. The Azure entries are changed to call `accepted` on the 202 of their first request.
4. **Pending is an overlay, derived from the active Operations.** `WorldState` gains `operations: ReadonlyMap<OperationId, ActiveOperation>`. The pending overlay of each target (Req 5.15) is derived from it and the declarations, never stored, and is applied only when the State_Sync projects records to the wire (Layout and state, and `diff`). `WorldState.inventory` keeps provider values only (hall-model decisions item 20), so the idempotence and convergence of hall-model Req 5.4 and 5.5 hold for those values unchanged (Req 5.16), and Health_States are computed from provider values. The acceptance check reads the overlaid state (Req 3, Validity check); the Provider_Support entries receive provider values, so that the Force_Power_Off entry sees a Suspended VM as Suspended (administration Req 2.16).
5. **Outcomes come from a step listener, not from emitted changes.** While a target is overlaid, a provider change of its state produces no wire change, so the emitted update cannot tell the Operation_Service anything. The State_Sync calls an `onStep(connectionId, state)` listener after every step, and the Operation_Service compares the provider-reported state of each tracked target with the expected result (Req 5.4). The number of active Operations is small, and each lookup goes through a key index, so this costs little per step.
6. **One rejection lists every failed check.** `decideOperationRequest` returns all failed acceptance checks, not the first one. A Power_On requested during a Power_Off fails both the validity check (Pending) and the blocking check, and Req 3.4 and 3.8 each ask for their own content in the error; one rejection with both satisfies both. Only an unknown Operation or target stops the evaluation early.
7. **The confirmation is a flag, not a state snapshot.** A Disruptive_Operation request carries `confirmed: true` (Req 4.8). The backend adds no check that the confirmed state still holds, because the acceptance checks are a closed list; the validity check already rejects a request whose target changed into an invalid state. The typed-name rule (Req 4.5) is client-only, as the criterion places it on the dialog.
8. **Operation lists per Session in memory, active Operations in SQLite.** The list of Req 5.11 and 5.23 lives with the Session and ends with it. The SessionStore is in memory, so a restart ends every Session; the `active_operations` table keeps what Req 5.24 needs to continue tracking (Req 5.25), and the terminal result of an Operation whose Session ended goes to no Rackwalk_Client.
9. **Permission cache per Session and Cloud_Connection.** A Session holds at most one Cloud_Identity per Cloud_Connection, so `(SessionKey, ConnectionId, ItemKey, OperationName)` identifies the Cloud_Identity's Operation_Permission. Entries expire after 5 minutes and are dropped when the vault reports `connected` for the pair or the Session ends (Req 6.6). Req 7.6 writes Refused into it.
10. **Simulated defaults.** Where the Simulated_Adapter settings set none, the Operation_Delay is 3 seconds, so that Pending is visible in demonstrations, the Operation_Failure_Percentage is 0, and every User's simulated Cloud_Identity is permitted (Req 1.2). The glossary gives no default; these can be changed in review.
11. **HTTP status of rejections.** Every acceptance-check rejection is a 409 with an `OperationRejection` body, a malformed body is a 400, and an unknown target or Operation is a 404. The route declares the action `use-cloud-identity`, which the Permission_Matrix permits for every Role (access-and-audit Req 2.4).

## Components and Interfaces

### Contract (`packages/contract/src`)

**`operations.ts` (new).** Wire types (Data Models) and the pure functions that the backend and the client share:

```ts
/** Whether an Operation is in a Capability_Set for a target kind (Req 2.3, 3.7, 3.11, 3.26). */
export function operationInCapabilitySet(
  decl: OperationPublic, targetKindFeatures: readonly FeatureId[], capabilitySet: CapabilitySet,
): boolean;

/** The validity check against the overlaid state (Req 3.4, 3.13, 3.19; validity tables). */
export function validFor(
  decl: OperationPublic, targetState: FieldValue | undefined, entityState: FieldValue | undefined,
): boolean;

/** Whether the expected result is also a valid-from state, as for Reboot (Req 5.18). */
export function isSelfLoop(decl: OperationPublic): boolean;

/** All failed acceptance checks of one request, or the Operations that an acceptance preempts. */
export function decideOperationRequest(input: DecisionInput): Decision;

/** offered | not-permitted | hidden, for one Operation on one target (Req 2.3, 2.9). */
export function offerOperation(input: OfferInput): OfferStatus;

/** Parses an impact template: text and {target.f}, {entity.f}, {groupEntities} placeholders. */
export function parseImpactTemplate(template: string): ImpactTemplatePart[] | undefined;
/** Fills it; an unreported value becomes "not reported" (Req 4.9). */
export function fillImpactTemplate(parts: ImpactTemplatePart[], values: ImpactValues): string;
```

`DecisionInput` holds the request, the declaration (or none), the target's kind, overlaid fields, the entity key and overlaid entity fields for a Component target, the Capability_Set, the target kind's features, whether the Session holds a Cloud_Identity with valid credentials, the active Operations of the Cloud_Connection (each with target, entity key, Operation name, `conflictsWith`, submitter), and the declarations by name. `Decision` is `{ outcome: "accept"; preempted: OperationId[] }` or `{ outcome: "reject"; rejection: OperationRejection }`.

The checks of `decideOperationRequest`, each producing an `OperationCheckFailure` when it fails:

| Check | Failure | Criteria |
|---|---|---|
| Capability_Set, including target kind feature and Compute rules (Host Operations need `host-maintenance`) | `unsupported` naming the Operation | 3.7, 3.11, 3.26 |
| Suspend on a VM whose `canSuspend` is not true | `cannot-suspend` | 3.27 |
| Cloud_Identity with valid credentials | `no-cloud-identity`, asking the User to sign in at the provider | 6.2 |
| Disruptive and not `confirmed` | `unconfirmed` | 4.8 |
| Validity against overlaid target and entity state | `invalid-state` with `currentState` and, where named, `entityState` | 3.4, 3.13, 3.19 |
| Same-target block: on a VM, any active Force_Power_Off blocks everything, any other active Operation blocks everything but Force_Power_Off; on any other target, any active Operation blocks | `blocked` naming the active Operation and its submitter | 3.8, 3.9, 3.10, 3.14, 3.16 |
| Conflicts: a Component request whose `conflictsWith` lists an active Operation on the entity; an entity request (not Force_Power_Off) listed in the `conflictsWith` of an active Operation on one of its Components | `conflict` naming the Operation, its target (entity or Component), and its submitter | 3.21, 3.22, 3.23, 3.25 |

On acceptance of a Force_Power_Off, `preempted` lists every active Operation on the VM and on its Components (Req 3.12, 3.24).

`OfferInput` holds the same declaration, target state, Capability_Set, and features, whether the Session holds a Cloud_Identity, and the Operation_Permission, which is absent until determined. `offerOperation` returns `offered` exactly when the Operation is in the Capability_Set, the Cloud_Identity exists, the permission is Permitted or Unknown, and `validFor` and the Suspend rule hold (Req 2.3); `not-permitted` when the permission is Refused and the Operation is in the Capability_Set and valid (Req 2.9); `hidden` otherwise. Blocking and confirmation are not part of offering.

**`compute-operation-rules.ts` (new).** `FORCE_POWER_OFF`, `SUSPEND`, `HOST_OPERATIONS`, and the predicates `isForcePowerOff`, `needsSuspendable`, `extraFeaturesOf(operation)` that `decideOperationRequest` and `offerOperation` call (design choice 1).

**`extension.ts`.** `OperationDeclCommon.pendingValue` becomes optional; `ProviderOperationContext` gains `accepted?(requestId?: string): void` (design choice 2).

**`adapter.ts`.** `CloudAdapter` gains an optional `operations` member, present exactly where the Capability_Set holds an Operation:

```ts
export interface OpaqueCredentials { reveal(): unknown }   // CloudCredentials fits structurally

export interface AdapterOperationRequest {
  operation: OperationName;
  target: OperationTarget;            // provider-reported fields, not overlaid (design choice 4)
  credentials: OpaqueCredentials;     // the requesting User's Cloud_Identity only (Req 6.1)
}

export type CompletionReport =
  | { outcome: "completed" | "accepted" }                 // Req 5.19: which of the two
  | { outcome: "failed"; category: ErrorCategory; message: string };

export type SubmitResult =
  | { outcome: "accepted"; requestId?: string; completion: Promise<CompletionReport> }
  | { outcome: "failed"; category: ErrorCategory; message: string };

export interface AdapterOperations {
  submit(request: AdapterOperationRequest): Promise<SubmitResult>;
  /** One answer per Operation; changes no resource at the provider (Req 6.4, 6.7). */
  checkPermissions(
    target: OperationTarget, operations: readonly OperationName[], credentials: OpaqueCredentials,
  ): Promise<ReadonlyMap<OperationName, OperationPermission>>;
}
```

`submit` and `checkPermissions` never reject; a failure resolves with its category. Operations are not routed through the `ReadGate`, so a read pause after a rate-limit response does not delay them (Req 7.9).

**`wire.ts` and `access.ts`.** `LayoutAndState` gains `operations: ActiveOperation[]`; `HallChange` gains `{ change: "operation"; operation: ActiveOperation }` and `{ change: "operation-ended"; id: OperationId }`, listed after record additions and replacements and before removals. `StateSyncServerMessage` gains `OperationUpdateMessage` with the guard `isOperationUpdateMessage`. `OPERATION_ROUTES` holds `operations: "/api/operations"` and `permissions: "/api/operations/permissions"`.

**`schemas/backend-config.ts`.** `CORE_SETTING_RANGES.operationTimeout` (`Operation_Timeout`, 10 to 3,600, whole seconds, default 300) and `backendConfigSchema.operationTimeoutSeconds` (Req 5.21).

### Backend (`packages/backend/src`)

**`extensions/compute.ts`.** Declares the eight Operations, each assigned to the feature of its name, with target kind VM or Host:

| Operation | State field | Valid from | Expected | Pending | Disruptive | Typed name |
|---|---|---|---|---|---|---|
| Power_On | `powerState` | Stopped | Running | Pending | no | |
| Power_Off | `powerState` | Running | Stopped | Pending | yes | no |
| Force_Power_Off | `powerState` | Running, Suspended, Pending | Stopped | Pending | yes | yes |
| Reboot | `powerState` | Running | Running | Pending | yes | no |
| Suspend | `powerState` | Running | Suspended | Pending | yes | no |
| Resume | `powerState` | Suspended | Running | Pending | no | |
| Enter_Maintenance | `maintenanceMode` | false | true | none | yes | yes |
| Exit_Maintenance | `maintenanceMode` | true | false | none | no | |

Each Disruptive_Operation has a fixed impact statement, such as "The guest operating system shuts down and every workload on the VM stops." for Power_Off and "The provider stops placing new VMs on the Host." for Enter_Maintenance (Req 4.1). `simulation.operationChanges` sets `powerState` (and `lastPowerChange`) or `maintenanceMode` to the expected result. `awsCompute.operations` and `azureCompute.operations` become `AWS_VM_OPERATION_ENTRIES` and `AZURE_VM_OPERATION_ENTRIES`; no production entry covers a Host Operation, because neither provider reports Hosts.

**`extensions/validate-declarations.ts`.** Adds the Operation checks: the target kind is an entity kind or Component_Kind of an enabled declaration; `validity.stateField` is a field of the target kind; `entityState` and `conflictsWith` appear only for a Component_Kind target and name a field or Operations of an entity kind that the Component_Kind belongs to; the feature is declared; `pendingValue` is present outside the Compute_Extension (design choice 2); `impactStatement` parses with `parseImpactTemplate` and names declared fields only; Operation names are unique across declarations. A failure is a startup fault like the other declaration checks.

**`operations/` (new folder).**

- `lifecycle.ts`: the pure reducer `operationReduce(record, event, now): OperationRecord` (Data Models). It changes the status only along Submitted→In_Progress, Submitted→Failed, In_Progress→Succeeded/Failed/Timed_Out, and returns a terminal record unchanged (Req 5.3).
- `operation-service.ts`: the `OperationService` shell. Methods:
  - `request(session, body): SessionOperation | OperationRejection` runs synchronously up to the submission: builds `DecisionInput` from `stateSync.state(connectionId)` with overlays, `vault.credentialsFor`, and its own active index; on acceptance creates the record (Submitted, Req 5.12), applies `preempted` events, saves to storage, calls `stateSync.applyOperations`, appends to the Session list, then starts `submit` without awaiting it.
  - `onStep(connectionId, state)`: for each tracked In_Progress target, feeds `observed` with the provider-reported state; for a tracked target that the step removed, requests an on-demand read.
  - `permissions(session, targets)`: answers from `PermissionCache` and asks `adapter.operations.checkPermissions` for the missing pairs, at most 8 targets at a time, for the Operations of each target's kind that are in the Capability_Set (Req 6.4, 6.5).
  - `sessionOperations(sessionKey)`, `endSession(sessionKey)`, `removeConnection(connectionId)` (ends the connection's active Operations as Failed, Not_Found, "The Cloud_Connection was removed."), `start()` (loads `active_operations`, Req 5.25), and `close()`.
  - Timers per Operation: 30 s without response → `no-response` (Req 7.2); every 5 s while In_Progress without `change-events` → on-demand read (Req 5.20); Operation_Timeout from entering In_Progress → on-demand read, then `timed-out` when the read returns or after 30 s (Req 5.9).
  - On every status change, sends `OperationUpdateMessage` to the Session through `SessionClients.send` (Req 5.22) and updates or deletes the `active_operations` row; at a terminal status, calls `applyOperations` to remove the active Operation, which removes the overlay (Req 5.8).
- `permission-cache.ts`: the cache of design choice 9, with an injected clock.
- `session-operations.ts`: the per-Session list, newest first, capped at 1,000 entries per Session.
- `routes.ts`: `POST /api/operations` (202 `SessionOperation`, 409 `OperationRejection`, 404, 400), `GET /api/operations` (`SessionOperationsResponse`, Req 5.23), `POST /api/operations/permissions` (`PermissionsResponse`, at most 200 targets). Bodies are validated with Zod strict schemas from the contract.

**`sync/`.** `world-state.ts` gains `operations`; `apply-operations.ts` (new) is the pure step `applyOperations(state, { upsert, remove })`, which returns the new state and the `operation`/`operation-ended` changes and the replacement of each entity or Component record whose overlaid value changed. `overlay.ts` (new) holds `pendingOverlays(operations, declarations)` and `overlayRecord(record, overlays)`; `diff.ts` and `hall-data-service.ts` compare and project overlaid records. `StateSync` gains `applyOperations(connectionId, change)`, the step kind `operations`, and the `onStep` listener option.

**`adapters/simulated/`.** `simulated-operations.ts` (new) implements `AdapterOperations` for the Simulated_Adapter:
- `checkPermissions`: Permitted for every Operation where `operationPermittedGroups` is absent or empty or shares a group with the groups that `simulatedCloudIdentityOf(credentials)` carries, Refused otherwise; Unknown for credentials that are no simulated credentials (Req 1.2).
- `submit`: a refused identity resolves `failed`, Authorization; an unknown target resolves `failed`, Not_Found; otherwise `accepted` with request identifier `sim-<n>` at once. After the Operation_Delay (injected timers), one draw from the connection's `pure-rand` stream decides failure against the Operation_Failure_Percentage (Req 1.1): a failure resolves `failed`, Provider_Error, "Simulated provider error"; a success applies the declared `SimulatedOperationChange` to the generated data, emits a Change_Event where subscribed, and resolves `completed`.

**`adapters/production-adapter.ts`.** Gains `operations`, built from the enabled Provider_Supports' `operations` entries by name. `ProductionAdapterInput` gains `operationClientFor(credentials: OpaqueCredentials): unknown`, which the AWS and Azure registrations implement with the Cloud_Identity's temporary credentials or token, and `ProviderClient` gains `classifyOperationError(error): { category; message }`. `submit` calls the entry's `run` with the operation client and the `accepted` callback (design choice 3); `checkPermissions` calls each entry's `checkPermission`, or answers Unknown where an entry has none.

**`auth/`.** `SessionClients.SessionMessage` adds `OperationUpdateMessage`. `SessionStore` calls `operations.endSession(key)` when a Session ends, beside the vault. The vault's `connected` notice also clears the permission cache for the pair.

**`main.ts` / `backend.ts`.** Constructs the `OperationService` after the vault and the State_Sync, passes it as the State_Sync step listener, registers the routes after the access gate, and starts it before the server listens.

### Client (`packages/client/src`)

- `operations/operations-api.ts`: the three routes; on a 202, sets an optimistic overlay of the target's state to Pending or the pending value at once, so the Front_Panel shows it within 500 ms (Req 5.1). The overlay clears when the hall data carries the active Operation or the Operation ends.
- `operations/operations-store.ts`: the Session's Operation list, reduced from `GET /api/operations` on load and reconnect (Req 5.23) and from each `OperationUpdateMessage`. It raises a success, failure, or timeout notification once per Operation, on the first terminal status it learns (Req 5.5, 5.7, 5.10), stating "accepted, no completion reported" where `completion` is `accepted` (Req 5.26).
- `operations/permissions.ts`: asks for the Operation_Permissions of the targets shown when a panel enters Interactive_Mode or details open, and again every 5 minutes while they stay open (Req 6.5).
- `operations/confirmation-model.ts`: the dialog state: Operation name, target kind, name, and identifier, entity name, Data_Hall, Row, Rack, and Rack_Slots, the filled impact statement, for Enter_Maintenance the count of the Host's VMs and of those Running from the Hosting_Associations in the hall data (Req 4.1, 4.2, 4.9), the typed-name gate (Req 4.5), and `onStateChange`, which shows the new state, refills the placeholders, and resets the confirmation (Req 4.7). Non-disruptive Operations skip it (Req 4.6); cancel or dismiss discards the request (Req 4.4).
- `panels/panel-model.ts`, `panels/InteractivePanel.tsx`, `overlays/EntityDetailsPanel.tsx`: list each Operation that `offerOperation` returns as `offered` as a control and each `not-permitted` one as a disabled entry with "Not permitted by the provider" (Req 2.1, 2.2, 2.4 to 2.6, 2.9); show the Cloud_Identity name where Operations are offered (Req 2.8) and the Cloud_Sign_In control where no Cloud_Identity exists or an Operation failed with Authentication (Req 2.7, 7.8); show the name and elapsed time of each active Operation on the target from `LayoutAndState.operations` (Req 5.2).
- `overlays/ConfirmationDialog.tsx`: a modal dialog with focus trap, Escape to cancel, and focus returned to the invoking control.
- `overlays/NotificationCenter.tsx`: the Operation notifications and the list of Req 5.11, with the request identifier (Req 6.8).
- `a11y/focus-order.ts`: places the Operation controls of a Component after the Component and the Links that follow it, before the next Component (Req 8.2); every Operation control and the Cloud_Sign_In control are buttons reachable by Tab and activated by Enter or Space (Req 8.1, 8.3).

The fallback-view spec reuses `offerOperation`, `confirmation-model.ts`, and `operations-store.ts`.

## Data Models

### Contract wire types

```ts
export type OperationId = Brand<string, "OperationId">;            // random UUID
export type OperationStatus = "Submitted" | "In_Progress" | "Succeeded" | "Failed" | "Timed_Out";
export type ErrorCategory =
  | "Authentication" | "Authorization" | "Not_Found" | "Conflict"
  | "Rate_Limited" | "Timeout" | "Provider_Error";

/** A Submitted or In_Progress Operation in the hall data of its target's Data_Hall (Req 5.17). */
export interface ActiveOperation {
  id: OperationId;
  operation: OperationName;
  target: EntityKey | ComponentKey;
  submittedBy: string;          // the submitting User's displayed name
  startedAt: number;            // epoch ms of acceptance
}

/** The names that notifications and the list show, captured at acceptance. */
export interface OperationTargetInfo {
  key: EntityKey | ComponentKey;
  kind: KindName;
  name: string;
  entityName?: string;          // for a Component target
  connectionId: ConnectionId;
  dataHall: DataHallId;
}

/** One Operation in the submitting Session's list (Req 5.11). */
export interface SessionOperation {
  id: OperationId;
  operation: OperationName;
  target: OperationTargetInfo;
  status: OperationStatus;
  submittedAt: number;
  completedAt?: number;
  errorCategory?: ErrorCategory;   // exactly for Failed and Timed_Out (Req 7.3)
  message?: string;                // provider error or Operation_Service message
  requestId?: string;              // Req 6.8
  completion?: "accepted" | "completed";
  latestState?: FieldScalar;       // the latest provider-reported state at Timed_Out (Req 5.10)
}

export interface OperationRequestBody {
  operation: OperationName;
  target: EntityKey | ComponentKey;
  confirmed?: true;
}

export type OperationCheckFailure =
  | { check: "unsupported" }
  | { check: "cannot-suspend" }
  | { check: "no-cloud-identity" }
  | { check: "unconfirmed" }
  | { check: "invalid-state"; currentState: FieldScalar | null; entityState?: FieldScalar | null }
  | { check: "blocked" | "conflict"; by: { id: OperationId; operation: OperationName;
        target: EntityKey | ComponentKey; targetName: string; submittedBy: string } };

export interface OperationRejection {
  failures: OperationCheckFailure[];   // every failed check (design choice 6)
  message: string;                     // one sentence per failure
}

export interface PermissionsRequestBody { targets: (EntityKey | ComponentKey)[] }   // 1..200
export interface PermissionsResponse {
  permissions: { target: EntityKey | ComponentKey; operation: OperationName;
                 permission: OperationPermission }[];
}
export interface SessionOperationsResponse { operations: SessionOperation[] }
export interface OperationUpdateMessage { type: "operation-update"; operation: SessionOperation }
```

### Backend records

```ts
/** The Operation_Service's record; the SessionOperation is its projection. */
interface OperationRecord extends SessionOperation {
  sessionKey: SessionKey;
  userId: UserId;
  submittedBy: string;
  expected: FieldScalar;          // validity.expectedResult
  selfLoop: boolean;              // isSelfLoop(decl), Req 5.18
  inProgressSince?: number;       // start of the Operation_Timeout
}

type LifecycleEvent =
  | { kind: "acknowledged"; requestId?: string }                 // Req 5.13
  | { kind: "no-response" }                                      // Req 7.2
  | { kind: "failed"; category: ErrorCategory; message: string } // Req 5.6, 5.14, 7.1, 7.6, 7.7, 7.10
  | { kind: "observed"; state: FieldValue | undefined }          // Req 5.4
  | { kind: "not-found" }                                        // Req 7.4
  | { kind: "completion"; completion: "accepted" | "completed" } // Req 5.18, 5.19
  | { kind: "preempted"; by: { operation: OperationName; submittedBy: string } } // Req 3.12, 3.24
  | { kind: "timed-out"; latestState: FieldScalar | null };      // Req 5.9
```

`observed` succeeds an In_Progress, non-self-loop record whose state equals `expected`; `completion` succeeds an In_Progress self-loop record and records `completion` on any record; `not-found` fails with Not_Found; `preempted` fails with Conflict and the message "Replaced by Force_Power_Off of <User>."; `timed-out` sets Timed_Out with the Timeout category. When `acknowledged` arrives for a record that is already In_Progress through `no-response`, only the request identifier is recorded. Each `failed` and `timed-out` sets exactly one Error_Category (Req 7.3).

### Storage

`Storage` gains `saveActiveOperation(record: OperationRecord)`, `deleteActiveOperation(id)`, and `loadActiveOperations(): OperationRecord[]`, with `OperationRecord` moved to `storage.ts` as a JSON type. The SQLite table, added through the storage's schema migration:

```sql
CREATE TABLE active_operations (
  id            TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  record_json   TEXT NOT NULL      -- OperationRecord without credentials (Req 5.24)
);
```

A row exists exactly while its Operation is Submitted or In_Progress. No credential is stored: after a restart, tracking needs only reads, which use the Cloud_Connection's credentials (Req 5.25).

### Configuration

`operationTimeoutSeconds` at the top level of the Backend_Configuration (Req 5.21). The Simulated_Adapter settings `operationDelaySeconds`, `operationFailurePercentage`, and `operationPermittedGroups` already exist; their defaults are those of design choice 10.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The properties target the pure core: `decideOperationRequest`, `offerOperation`, `operationReduce`, the overlay and `applyOperations` step, the permission cache, the confirmation model, the impact template, and the focus order. The `OperationService` properties run it with a fake clock, fake timers, an in-memory storage, a fake vault, and a recording fake adapter. Each property comes from the prework analysis; criteria that only restate another property's content, such as Req 3.1, 3.4, and 3.7, are folded into it.

### Property 1: Acceptance decision matches the reference model

*For any* generated set of Operation declarations (Compute and Extension, on entity and Component targets), target state and entity state (including Pending and pending values from active Operations), Capability_Set, target kind features, `canSuspend` value, Cloud_Identity presence, confirmation flag, and set of active Operations on the Cloud_Connection, `decideOperationRequest` accepts exactly when a direct restatement of the five acceptance checks finds no failure, and a rejection's `failures` equal the set of checks that the restatement finds failed: `invalid-state` with the current target state and, where the validity table names one, the entity state; `unsupported`; `cannot-suspend`; `no-cloud-identity`; `unconfirmed`; and `blocked` or `conflict` naming the active Operation, its target, and its submitter.

**Validates: Requirements 3.1, 3.4, 3.5, 3.7, 3.8, 3.9, 3.11, 3.13, 3.14, 3.15, 3.18, 3.19, 3.20, 3.21, 3.22, 3.26, 3.27, 4.8, 6.2**

### Property 2: Force_Power_Off ignores Component Operations and preempts everything on the VM

*For any* VM, request for Force_Power_Off, and set of active Operations, the decision is the same after adding or removing any active Extension Operations on Components of the VM, and an accepting decision's `preempted` equals the active Operations on the VM and on its Components.

**Validates: Requirements 3.8, 3.12, 3.23, 3.24**

### Property 3: Requests are evaluated one at a time in the order received

*For any* sequence of Operation requests from several Users for the same targets, entities, and Components, the `OperationService` decisions equal folding `decideOperationRequest` over the sequence, where each accepted request adds its Operation to the active set and each preempted Operation leaves it; every `blocked` or `conflict` failure names an Operation accepted from an earlier request and the User who submitted it.

**Validates: Requirements 3.10, 3.16, 3.25**

### Property 4: Offered Operations follow the offer rule and agree with the backend

*For any* declaration, target and entity state, Capability_Set, kind features, `canSuspend`, Cloud_Identity presence, and Operation_Permission (absent, Permitted, Refused, Unknown), `offerOperation` returns `offered` exactly when the Operation is in the Capability_Set, the Cloud_Identity exists, the permission is Permitted or Unknown, and the Operation is valid and, for Suspend, the VM can be suspended; it returns `not-permitted` exactly when the permission is Refused and the Operation is in the Capability_Set and valid. Whenever it returns `offered`, `decideOperationRequest` on the same inputs with `confirmed` set fails at most the `blocked` and `conflict` checks.

**Validates: Requirements 2.3, 2.9**

### Property 5: Operation_Status lifecycle invariants

*For any* Operation record and any sequence of lifecycle events, every status change of `operationReduce` is Submitted→In_Progress, Submitted→Failed, or In_Progress→Succeeded, Failed, or Timed_Out; a terminal record is returned unchanged; a record has exactly one Error_Category when Failed or Timed_Out, the Timeout category when Timed_Out, and none otherwise.

**Validates: Requirements 5.3, 7.2, 7.3**

### Property 6: Lifecycle outcomes match the events

*For any* record and event: `acknowledged` and `no-response` move a Submitted record to In_Progress; `failed` gives Failed with the event's category and message; `observed` of the expected state gives Succeeded for an In_Progress record that is no self-loop and changes nothing else; `completion` gives Succeeded for an In_Progress self-loop record; `not-found` gives Failed with Not_Found; `preempted` gives Failed with Conflict and a message naming Force_Power_Off and its submitter; and no event other than those listed leads to a terminal status.

**Validates: Requirements 3.12, 5.4, 5.6, 5.13, 5.14, 5.18, 7.1, 7.4**

### Property 7: The pending overlay

*For any* WorldState and set of active Operations, the projected records show the pending value of the Operation's declaration in the declared state field of each target with an active Operation that declares one, and the provider-reported values of every other field and of every other record; after the active Operation is removed, the projected record equals the provider-reported record.

**Validates: Requirements 5.8, 5.15**

### Property 8: Refresh idempotence and convergence exclude the overlay

*For any* WorldState with active Operations and any full refresh or Change_Event batch, applying it twice gives the same state as applying it once, and the state with its active Operations removed equals the result of the same steps on the state that never had them.

**Validates: Requirements 5.16**

### Property 9: Active Operations in the hall data

*For any* WorldState and sequence of `applyOperations` steps, the `operations` of each Data_Hall's Layout and state are exactly the active Operations whose targets lie in that Data_Hall, and applying the emitted `HallPart` changes in order to the previous Layout and state gives the new Layout and state.

**Validates: Requirements 5.17**

### Property 10: Operations use only the requester's Cloud_Identity

*For any* set of Sessions, Users, Cloud_Connections, connected Cloud_Identities, and accepted requests, every `submit` call of the fake adapter carries the credentials that the vault holds for the requesting Session, User, and the target's Cloud_Connection, and no other credentials.

**Validates: Requirements 6.1, 6.3**

### Property 11: Permission checks cover the Operations in the Capability_Set

*For any* declarations, Capability_Set, and target, the Operations that the `OperationService` passes to `checkPermissions` are exactly the Operations whose target kind is the target's kind and that are in the Capability_Set, and the response holds one answer for each of them, Unknown where the adapter gives none.

**Validates: Requirements 6.4**

### Property 12: Permission cache freshness

*For any* sequence of determinations, lookups, `connected` notices, and Session ends at increasing times, a lookup returns a cached Operation_Permission exactly when it was determined less than 5 minutes before and no `connected` notice for the same Session and Cloud_Connection and no Session end came after it.

**Validates: Requirements 6.6**

### Property 13: The Session's Operation list

*For any* sequence of accepted and rejected requests from several Sessions, the list of each Session holds exactly the accepted Operations of that Session, each with the latest status of its record.

**Validates: Requirements 5.11**

### Property 14: Active Operations persist

*For any* Operation record, `saveActiveOperation` then `loadActiveOperations` returns an equal record, and after any sequence of saves and deletes, `loadActiveOperations` returns exactly the records saved and not deleted since.

**Validates: Requirements 5.24**

### Property 15: Simulated permission rule

*For any* User groups and `operationPermittedGroups` setting, the Simulated_Adapter answers Permitted for every Operation exactly when the setting is absent or empty or shares a group with the User's groups, and Refused otherwise.

**Validates: Requirements 1.2**

### Property 16: Simulated delay and failure percentage

*For any* seed, Operation_Delay, and Operation, a simulated Operation's completion resolves no earlier than the Operation_Delay after submission; with Operation_Failure_Percentage 0 no Operation fails, with 100 every Operation fails, and for any percentage the same seed gives the same outcomes.

**Validates: Requirements 1.1**

### Property 17: Confirmation_Dialog gating

*For any* declaration, target name, sequence of typed strings, and state changes: the dialog opens exactly for Disruptive_Operations; the confirm control is enabled exactly when the declaration requires no typed name or the last typed string equals the target name; and every state change of the target, or of the entity state that the validity table names, shows the new state and disables the confirm control until the User confirms again.

**Validates: Requirements 4.5, 4.6, 4.7**

### Property 18: Impact statement templates

*For any* template of text and placeholders, printing the parsed template gives the original text, and filling it gives the text with each placeholder replaced by the value from the hall data, or by "not reported" where no value is reported, and every other character unchanged.

**Validates: Requirements 4.9**

### Property 19: Enter_Maintenance counts

*For any* hall data, the Enter_Maintenance dialog of a Host shows the number of VMs whose Hosting_Association names the Host and the number of those whose Power_State is Running.

**Validates: Requirements 4.2**

### Property 20: Operation notification content

*For any* SessionOperation that reaches Succeeded, Failed, or Timed_Out, the notification names the Operation, the target's kind and name, and, for a Component target, the entity's name; a failure notification also names the Error_Category and the message; a timeout notification names the latest reported state; and a success with `completion` accepted states that the provider accepted the Operation and reports no completion.

**Validates: Requirements 5.5, 5.7, 5.10, 5.26**

### Property 21: Operation declarations are validated and projected unchanged

*For any* generated valid Extension_Declaration with Operations, the validator accepts it and the `OperationPublic` of each Operation holds its target kind, validity table, pending value, disruptive flag, typed-name flag, impact statement, and feature unchanged; *for any* single mutation that breaks a rule of the validator (unknown target kind or state field, `entityState` or `conflictsWith` on an entity target, missing pending value outside the Compute_Extension, unparsable impact statement, duplicate Operation name), the validator rejects the declaration.

**Validates: Requirements 3.17**

### Property 22: Focus order of Component Operation controls

*For any* panel with Components, Links, and Operation controls, the focus order places each Component's Operation controls after the Component and after the Links that hall-view places directly after it, and before the next Component.

**Validates: Requirements 8.2**

## Error Handling

### Rejections of requests

| Failure | HTTP | Client shows |
|---|---|---|
| Malformed body, more than 200 permission targets | 400 | Generic error |
| Unknown target key or Operation name | 404 | "The target is no longer reported." |
| Any acceptance check (`OperationRejection`) | 409 | The `message`; for `no-cloud-identity`, the Cloud_Sign_In control |
| No Session | 401 (access gate) | Sign-in |

A rejection creates no Operation, contacts no Cloud_Adapter (Req 6.2), and is not in the Session list.

### Failures of accepted Operations

The Error_Category comes from the adapter's classification; the Operation_Service never retries (Req 7.1).

| Source | Authentication | Authorization | Not_Found | Conflict | Rate_Limited | Provider_Error |
|---|---|---|---|---|---|---|
| AWS (EC2 error code) | `AuthFailure`, `ExpiredToken`, `RequestExpired` | `UnauthorizedOperation` | `InvalidInstanceID.NotFound`, `InvalidInstanceID.Malformed`, `InvalidVmTargetError` | `IncorrectInstanceState`, `SuspendedPowerOffError` | `RequestLimitExceeded`, `Throttling` | any other |
| Azure (ARM status and code) | 401, `ExpiredAuthenticationToken`, `InvalidAuthenticationToken` | 403 `AuthorizationFailed` | 404 `ResourceNotFound`, `InvalidVmTargetError` | 409 `Conflict`, `OperationNotAllowed`, `SuspendedPowerOffError` | 429 | any other |
| Simulated | | identity not permitted | unknown target | | | simulated failure |
| Operation_Service | | | not-found read (Req 7.4), Cloud_Connection removed | preempted by Force_Power_Off (Req 3.12, 3.24) | | |

- **Authorization** also writes Refused into the permission cache (Req 7.6), so the control turns into "not permitted" on the next permission answer.
- **Authentication** makes the failure notification and the panel show the Cloud_Sign_In control of the Cloud_Connection (Req 7.8).
- **No response within 30 seconds** moves the Operation to In_Progress without a category; a later failure answer still fails it (Req 7.2).
- **Timed_Out** always has the Timeout category (Req 7.3); the message names the latest reported state.
- **Not-found of a Component target** also requests an on-demand read of its entity (Req 7.5).
- **Read failure during tracking** (the on-demand read answers `read-failed`) leaves the Operation as it is; the next poll, refresh, or the timeout decides it.
- **Storage failure** when saving an accepted Operation rejects the request with 500 before submission, so no untracked Operation reaches a provider. A failure to update or delete a row is recorded as a problem for Administrators, without credential values, and retried at the next status change.
- **Messages and logs** name the Operation, target key, Session's User, and Error_Category; they never hold credentials (tech steering), and `CloudCredentials` prints as `[redacted]`.

## Testing Strategy

The work follows the tech steering: Vitest 4 and fast-check 4, `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint`, never in watch mode. Unit and property tests sit next to their source files; tests across modules go in `packages/backend/test/`, and shared arbitraries in `test/support/` (for example `test/support/arb/operations.ts` for declarations, states, active Operation sets, and request sequences).

### Property-based tests

- One fast-check test per property above, each with at least 100 runs (`{ numRuns: 100 }` or more), tagged in a comment as `Feature: vm-operations, Property <n>: <title>`.
- Contract properties (1, 2, 4, 18) live in `packages/contract/src/operations.*.property.test.ts`; backend properties (3, 5 to 16, 21) next to `operations/`, `sync/`, `adapters/simulated/`, `storage/`, and `extensions/`; client properties (17, 19, 20, 22) next to their client modules.
- Property 1 compares against a reference restatement written in the test, not against the implementation's helpers, so a shared mistake does not pass unnoticed.
- Property 14 runs against an in-memory SQLite database through `sqlite-storage.ts`.

### Example and integration tests

- **Provider entries:** Power_Off sends a graceful request and Force_Power_Off an immediate one on each provider (Req 3.2, 3.3); the Azure entries call `accepted` on the 202 (design choice 3); error classification follows the Error Handling table for each listed code (Req 7.6, 7.7, 7.10).
- **Operation_Service with fake timers:** 30 s without response (Req 7.2); 5 s polling without Change_Events (Req 5.20); timeout read that answers the expected state, not-found, another state, or nothing for 30 s (Req 5.9); Component not-found reads the entity (Req 7.5); submit during a read pause (Req 7.9); terminal status sent to every socket of the Session (Req 5.22).
- **Restart:** an Operation stored as Submitted is loaded as In_Progress, tracked to its outcome, and never submitted again (Req 5.25).
- **Routes:** a request that skips the client checks is validated in the backend (Req 3.6); `GET /api/operations` after reconnect (Req 5.23); the permissions route for a Session without a Cloud_Identity.
- **Config:** `operationTimeoutSeconds` defaults to 300 and rejects 9 and 3,601 (Req 5.21).
- **Simulated_Adapter:** every generated VM has `canSuspend` where Suspend is in the Capability_Set (Req 1.3); a permission check changes no generated data (Req 6.7).
- **Client:** panel models list the offered Operations on Front_Panels, Rear_Panels, and Component details (Req 2.1, 2.2, 2.4 to 2.6); the Cloud_Sign_In control and the Cloud_Identity name (Req 2.7, 2.8); dialog content for VM, Host, and Extension Operations (Req 4.1, 4.9); confirm submits and cancel discards (Req 4.3, 4.4); the optimistic Pending within 500 ms of the 202 (Req 5.1); name and elapsed time of active Operations (Req 5.2); the request identifier in the list (Req 6.8); keyboard-only operation of Operation controls, the dialog, and the Cloud_Sign_In control (Req 8.1, 8.3).
- **End to end:** a backend integration test on the Simulated_Adapter runs Power_On, Reboot, an Extension Operation of a test fixture Extension on a Component, a failure at Operation_Failure_Percentage 100, and an Enter_Maintenance through the routes and the State_Sync socket.

### Not covered by automated tests

The provider-side behavior of the permission checks (Req 6.7 on AWS `DryRun` and Azure `Permissions - List For Resource`) and of the provider's records is the provider's; administration's integration tests against real accounts cover them where an account is available.
