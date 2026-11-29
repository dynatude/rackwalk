# Implementation Plan: vm-operations

## Overview

This plan adds Operations to the existing workspace. hall-model, hall-view, access-and-audit, and administration are built, so no task recreates a package, the State_Sync, the Cloud_Identity vault, or the AWS and Azure Provider_Support entries; the tasks change the modules that the design's table "Already in the code" lists and add the new modules that "Components and Interfaces" names. Each task that changes an existing module also updates the existing tests that the change affects, so that they pass.

The order follows the design's split between pure core and impure shell: contract changes and pure decision functions first, then the Compute_Extension declarations and the declaration validator, then the State_Sync overlay, the adapters, the `OperationService`, routes and wiring, and the client last.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build`, `npm run typecheck`, `npm test`, `npm run lint`, with build before typecheck and test. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

Test placement: unit and property tests sit next to their source in `src/`; cross-module tests go in the package's `test/`; shared arbitraries go in `test/support/`. The first property task in a package creates `test/support/arb/operations.ts`; later tasks import from it and put new shared arbitraries in a new file under `test/support/arb/`, so that parallel tasks do not edit the same file. Each property test runs at least 100 iterations and carries the tag `Feature: vm-operations, Property <n>: <title>`.

## Tasks

- [x] 1. Contract changes and the pure decision core
  - [x] 1.1 Change `OperationDecl` and `ProviderOperationContext`
    - `packages/contract/src/extension.ts`: `OperationDeclCommon.pendingValue` becomes optional; `ProviderOperationContext` gains `accepted?(requestId?: string): void` (design choices 2, 3)
    - `packages/backend/src/extensions/registry.ts`: project `pendingValue` into `OperationPublic` only where present (`exactOptionalPropertyTypes`)
    - Update `extension.test.ts` and `registry.test.ts` and every reader of `pendingValue` so the build and existing tests pass
    - _Requirements: 3.17, 5.13, 5.15_
  - [x] 1.2 Add the adapter operation interface, wire messages, routes, and Operation_Timeout setting
    - `contract/src/adapter.ts`: `OpaqueCredentials`, `AdapterOperationRequest`, `CompletionReport`, `SubmitResult`, `AdapterOperations`, and optional `CloudAdapter.operations`
    - `contract/src/wire.ts`: `LayoutAndState.operations`, the `operation` and `operation-ended` `HallChange` members in the design's order, `OperationUpdateMessage` with `isOperationUpdateMessage`; `contract/src/access.ts`: `OPERATION_ROUTES`
    - `contract/src/schemas/backend-config.ts`: `CORE_SETTING_RANGES.operationTimeout` and `operationTimeoutSeconds`; carry it through `backend/src/config/validate-config.ts`
    - Keep every exhaustive switch over `HallChange` and server messages compiling (backend and client)
    - _Requirements: 5.17, 5.19, 5.21, 5.22, 6.1, 7.9_
  - [x] 1.3 Implement `operations.ts` and `compute-operation-rules.ts`
    - New `contract/src/operations.ts`: the wire types of Data Models, `operationInCapabilitySet`, `validFor`, `isSelfLoop`, `decideOperationRequest` (all failed checks, design choice 6; `preempted` for Force_Power_Off), `offerOperation`
    - New `contract/src/compute-operation-rules.ts` (design choice 1); export both from `contract/src/index.ts`
    - _Requirements: 2.3, 2.9, 3.1, 3.4, 3.5, 3.7, 3.8, 3.9, 3.11, 3.12, 3.13, 3.14, 3.15, 3.18, 3.19, 3.20, 3.21, 3.22, 3.23, 3.24, 3.26, 3.27, 4.8, 6.2_
  - [x]* 1.4 Write property test for the acceptance decision
    - **Property 1: Acceptance decision matches the reference model**
    - Compare against a reference restatement in the test, not the implementation's helpers; create `packages/contract/test/support/arb/operations.ts`
    - **Validates: Requirements 3.1, 3.4, 3.5, 3.7, 3.8, 3.9, 3.11, 3.13, 3.14, 3.15, 3.18, 3.19, 3.20, 3.21, 3.22, 3.26, 3.27, 4.8, 6.2**
  - [x]* 1.5 Write property test for Force_Power_Off
    - **Property 2: Force_Power_Off ignores Component Operations and preempts everything on the VM**
    - **Validates: Requirements 3.8, 3.12, 3.23, 3.24**
  - [x]* 1.6 Write property test for offering
    - **Property 4: Offered Operations follow the offer rule and agree with the backend**
    - **Validates: Requirements 2.3, 2.9**
  - [x] 1.7 Implement the impact statement template
    - `parseImpactTemplate` and `fillImpactTemplate` in `contract/src/operations.ts`, with "not reported" for unreported values
    - _Requirements: 4.1, 4.9_
  - [x]* 1.8 Write property test for impact templates
    - **Property 18: Impact statement templates**
    - **Validates: Requirements 4.9**
  - [x]* 1.9 Write unit tests for the Operation_Timeout setting
    - Default 300; 10 and 3,600 accepted; 9 and 3,601 rejected
    - _Requirements: 5.21_

- [x] 2. Compute_Extension Operations, declaration validation, and provider entries
  - [x] 2.1 Declare the eight Compute Operations
    - `backend/src/extensions/compute.ts`: the design's table of Operations, features, impact statements, typed-name flags, and `simulation.operationChanges`; attach `AWS_VM_OPERATION_ENTRIES` and `AZURE_VM_OPERATION_ENTRIES` to `awsCompute.operations` and `azureCompute.operations`
    - Update the Compute_Extension tests and snapshots that the declared Operations change
    - _Requirements: 3.1, 3.2, 3.3, 3.11, 3.26, 4.1, 4.5_
  - [x] 2.2 Add the Operation checks to the declaration validator
    - `backend/src/extensions/validate-declarations.ts`: target kind, state field, `entityState` and `conflictsWith` only on Component_Kind targets, declared feature, `pendingValue` required outside the Compute_Extension, impact statement parses and names declared fields, unique Operation names; failures are startup faults
    - _Requirements: 3.17_
  - [x]* 2.3 Write property test for declaration validation
    - **Property 21: Operation declarations are validated and projected unchanged**
    - **Validates: Requirements 3.17**
  - [x] 2.4 Make the Azure entries call `accepted`
    - `backend/src/adapters/azure/compute-provider.ts`: each `run` calls `context.accepted(asyncOperationId)` on the 202 of its first ARM request, then resolves on completion; the AWS entries stay unchanged, because their resolution is the acknowledgement (design choice 3)
    - Update the existing Azure entry tests
    - _Requirements: 5.13, 6.8_
  - [x]* 2.5 Write unit tests for the provider entries
    - Power_Off sends a graceful and Force_Power_Off an immediate request on AWS and Azure; Azure calls `accepted` once, before completion
    - _Requirements: 3.2, 3.3, 5.13_

- [x] 3. Pending overlay and active Operations in the State_Sync
  - [x] 3.1 Implement the overlay and the `applyOperations` step
    - `backend/src/sync/world-state.ts` gains `operations`; new `sync/overlay.ts` and `sync/apply-operations.ts`; `diff.ts` and `hall-data-service.ts` project overlaid records and `LayoutAndState.operations`
    - `StateSync` gains `applyOperations(connectionId, change)`, the step kind `operations`, and the `onStep` listener option (design choices 4, 5); `WorldState.inventory` keeps provider values only
    - _Requirements: 5.8, 5.15, 5.16, 5.17_
  - [x]* 3.2 Write property test for the pending overlay
    - **Property 7: The pending overlay**
    - Create `packages/backend/test/support/arb/operations.ts`
    - **Validates: Requirements 5.8, 5.15**
  - [x]* 3.3 Write property test for refresh idempotence with overlays
    - **Property 8: Refresh idempotence and convergence exclude the overlay**
    - **Validates: Requirements 5.16**
  - [x]* 3.4 Write property test for active Operations in hall data
    - **Property 9: Active Operations in the hall data**
    - **Validates: Requirements 5.17**

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Adapter operations
  - [x] 5.1 Implement simulated Operations
    - New `backend/src/adapters/simulated/simulated-operations.ts` and wire it as the Simulated_Adapter's `operations`: permission rule from `operationPermittedGroups` and `simulatedCloudIdentityOf`, `sim-<n>` request identifiers, Operation_Delay with injected timers, one `pure-rand` draw per Operation against the Operation_Failure_Percentage, the declared `SimulatedOperationChange` and a Change_Event on success; defaults of design choice 10
    - Every generated VM has `canSuspend` true where Suspend is in the Capability_Set
    - _Requirements: 1.1, 1.2, 1.3, 6.7_
  - [x]* 5.2 Write property test for the simulated permission rule
    - **Property 15: Simulated permission rule**
    - **Validates: Requirements 1.2**
  - [x]* 5.3 Write property test for simulated delay and failures
    - **Property 16: Simulated delay and failure percentage**
    - **Validates: Requirements 1.1**
  - [x]* 5.4 Write unit tests for the Simulated_Adapter
    - Generated VMs can be suspended; a permission check changes no generated data
    - _Requirements: 1.3, 6.7_
  - [x] 5.5 Implement Production_Adapter operations
    - `backend/src/adapters/production-adapter.ts`: `operations` built from enabled Provider_Support entries; `submit` passes the `accepted` callback and returns one `SubmitResult` with `completion`; `checkPermissions` answers Unknown where an entry has no check; not routed through the `ReadGate`
    - `ProductionAdapterInput.operationClientFor` and `ProviderClient.classifyOperationError` in the AWS and Azure registrations, per the Error Handling table
    - _Requirements: 5.13, 5.19, 6.1, 6.4, 6.7, 7.1, 7.6, 7.7, 7.9, 7.10_
  - [x]* 5.6 Write unit tests for Production_Adapter operations
    - Each listed AWS and Azure error code maps to its Error_Category; acknowledgement with and without `accepted`; Operations proceed during a read pause
    - _Requirements: 7.6, 7.7, 7.9, 7.10_

- [x] 6. Operation_Service
  - [x] 6.1 Implement the lifecycle reducer
    - New `backend/src/operations/lifecycle.ts`: `operationReduce` with the `LifecycleEvent`s of Data Models
    - _Requirements: 3.12, 3.24, 5.3, 5.4, 5.6, 5.9, 5.13, 5.14, 5.18, 7.1, 7.2, 7.3, 7.4_
  - [x]* 6.2 Write property test for lifecycle invariants
    - **Property 5: Operation_Status lifecycle invariants**
    - **Validates: Requirements 5.3, 7.2, 7.3**
  - [x]* 6.3 Write property test for lifecycle outcomes
    - **Property 6: Lifecycle outcomes match the events**
    - **Validates: Requirements 3.12, 5.4, 5.6, 5.13, 5.14, 5.18, 7.1, 7.4**
  - [x] 6.4 Implement the permission cache and the Session list
    - New `operations/permission-cache.ts` (5-minute expiry, injected clock, cleared on `connected` and Session end) and `operations/session-operations.ts` (newest first, capped at 1,000)
    - _Requirements: 5.11, 6.6, 7.6_
  - [x]* 6.5 Write property test for permission cache freshness
    - **Property 12: Permission cache freshness**
    - **Validates: Requirements 6.6**
  - [x] 6.6 Persist active Operations
    - `Storage` gains `saveActiveOperation`, `deleteActiveOperation`, `loadActiveOperations`; move `OperationRecord` to `storage.ts`; add the `active_operations` table through the schema migration of `sqlite-storage.ts`; no credentials stored
    - _Requirements: 5.24_
  - [x]* 6.7 Write property test for persistence
    - **Property 14: Active Operations persist**
    - In-memory SQLite through `sqlite-storage.ts`
    - **Validates: Requirements 5.24**
  - [x] 6.8 Implement the `OperationService`
    - New `operations/operation-service.ts` with the methods and timers of the design: synchronous `request` up to submission (decide, record Submitted, preempt, save, `applyOperations`, Session list), `submit` with the vault's credentials only, `onStep`, `permissions` (8 targets at a time), `sessionOperations`, `endSession`, `removeConnection`, `start` (loads stored Operations as In_Progress and tracks them without resubmitting), `close`
    - 30 s no-response, 5 s polling without Change_Events, Operation_Timeout with its final read; on-demand read of the entity on a Component not-found; storage failure on acceptance rejects with 500 before submission
    - `OperationUpdateMessage` to the Session on each status change; logs never hold credentials
    - _Requirements: 3.6, 3.10, 3.12, 3.16, 3.24, 3.25, 5.4, 5.8, 5.9, 5.12, 5.13, 5.18, 5.19, 5.20, 5.22, 5.24, 5.25, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 7.2, 7.4, 7.5, 7.6_
  - [x]* 6.9 Write property test for serial evaluation
    - **Property 3: Requests are evaluated one at a time in the order received**
    - **Validates: Requirements 3.10, 3.16, 3.25**
  - [x]* 6.10 Write property test for credentials of submissions
    - **Property 10: Operations use only the requester's Cloud_Identity**
    - **Validates: Requirements 6.1, 6.3**
  - [x]* 6.11 Write property test for permission check coverage
    - **Property 11: Permission checks cover the Operations in the Capability_Set**
    - **Validates: Requirements 6.4**
  - [x]* 6.12 Write property test for the Session list
    - **Property 13: The Session's Operation list**
    - **Validates: Requirements 5.11**
  - [x]* 6.13 Write unit tests for the `OperationService` with fake timers
    - The timer, timeout-read, Component not-found, read-pause, and every-socket cases of the design's Testing Strategy
    - _Requirements: 5.9, 5.20, 5.22, 7.2, 7.5, 7.9_

- [x] 7. Routes and backend wiring
  - [x] 7.1 Implement the Operation routes
    - New `operations/routes.ts`: `POST /api/operations`, `GET /api/operations`, `POST /api/operations/permissions` with Zod strict bodies, the status codes of design choice 11, action `use-cloud-identity`
    - _Requirements: 3.6, 5.12, 5.23, 6.2, 6.4_
  - [x] 7.2 Wire the `OperationService` into the backend
    - `auth/session-clients.ts` adds `OperationUpdateMessage`; `SessionStore` calls `endSession`; the vault's `connected` notice clears the permission cache; Cloud_Connection removal calls `removeConnection`
    - `main.ts`/`backend.ts`: construct after the vault and the State_Sync, pass as the step listener, register routes after the access gate, `start()` before listening, `close()` on shutdown
    - _Requirements: 5.22, 5.25, 6.6_
  - [x]* 7.3 Write route tests
    - A request that skips client checks is validated; `GET /api/operations` after reconnect; permissions without a Cloud_Identity; 400, 404, 409 bodies
    - _Requirements: 3.6, 5.23, 6.2_
  - [x]* 7.4 Write backend integration tests
    - `packages/backend/test/operations.integration.test.ts`: on the Simulated_Adapter, Power_On, Reboot, an Extension Operation of a fixture Extension on a Component, a failure at Operation_Failure_Percentage 100, and Enter_Maintenance through the routes and the State_Sync socket; a restart that loads a Submitted Operation and tracks it to its outcome without resubmitting
    - _Requirements: 1.1, 3.17, 5.4, 5.17, 5.18, 5.22, 5.25_

- [x] 8. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Client
  - [x] 9.1 Carry Operations in client hall data
    - `client/src/transport/backend-client.ts` accepts the new `HallChange` members and `OperationUpdateMessage`; `client/src/state/apply-hall-part.ts` keeps the active Operations of `LayoutAndState.operations` and applies `operation` and `operation-ended`
    - _Requirements: 5.2, 5.17_
  - [x] 9.2 Implement `operations/operations-api.ts`
    - The three routes; an optimistic Pending overlay set on the 202 and cleared when the hall data carries the Operation or it ends
    - _Requirements: 4.3, 5.1, 5.23_
  - [x] 9.3 Implement `operations/operations-store.ts`
    - Reduced from `GET /api/operations` on load and reconnect and from each `OperationUpdateMessage`; one notification per Operation on its first terminal status
    - _Requirements: 5.5, 5.7, 5.10, 5.11, 5.22, 5.23, 5.26, 6.8_
  - [x]* 9.4 Write property test for notification content
    - **Property 20: Operation notification content**
    - **Validates: Requirements 5.5, 5.7, 5.10, 5.26**
  - [x] 9.5 Implement `operations/permissions.ts`
    - Requests permissions when a panel enters Interactive_Mode or details open, and every 5 minutes while open
    - _Requirements: 6.5_
  - [x] 9.6 Implement `operations/confirmation-model.ts`
    - Dialog content, Enter_Maintenance counts, typed-name gate, `onStateChange` reset, filled impact statement; non-disruptive Operations skip it; cancel discards
    - _Requirements: 4.1, 4.2, 4.4, 4.5, 4.6, 4.7, 4.9_
  - [x]* 9.7 Write property test for dialog gating
    - **Property 17: Confirmation_Dialog gating**
    - **Validates: Requirements 4.5, 4.6, 4.7**
  - [x]* 9.8 Write property test for Enter_Maintenance counts
    - **Property 19: Enter_Maintenance counts**
    - **Validates: Requirements 4.2**
  - [x] 9.9 Add Operation controls to panels and details
    - `panels/panel-model.ts`, `panels/InteractivePanel.tsx`, `overlays/EntityDetailsPanel.tsx`: offered and not-permitted entries from `offerOperation`, Cloud_Identity name, Cloud_Sign_In control where no Cloud_Identity exists or after an Authentication failure, name and elapsed time of active Operations
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 5.2, 7.8_
  - [x] 9.10 Place Component Operation controls in the focus order
    - `a11y/focus-order.ts`: after the Component and its Links, before the next Component
    - _Requirements: 8.2_
  - [x]* 9.11 Write property test for the focus order
    - **Property 22: Focus order of Component Operation controls**
    - **Validates: Requirements 8.2**
  - [x] 9.12 Add the dialog and Notification_Center views and wire the client
    - `overlays/ConfirmationDialog.tsx` (focus trap, Escape cancels, focus returns) and `overlays/NotificationCenter.tsx` (notifications, Operation list with request identifiers); wire the store, API, and permissions into `app/bootstrap.ts`
    - _Requirements: 4.3, 4.4, 5.11, 6.8, 8.1, 8.3_
  - [x]* 9.13 Write client unit tests
    - Panel lists on Front_Panels, Rear_Panels, and Component details; Cloud_Sign_In control and Cloud_Identity name; dialog content for VM, Host, and Extension Operations; confirm submits, cancel discards; Pending within 500 ms of the 202; request identifier in the list; keyboard-only use of controls, dialog, and Cloud_Sign_In
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 2.6, 2.7, 2.8, 4.1, 4.3, 4.4, 4.9, 5.1, 5.2, 6.8, 8.1, 8.3_

- [x] 10. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each; ensure all pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- The fallback-view spec reuses `offerOperation`, `confirmation-model.ts`, and `operations-store.ts`; no task here builds Fallback_View entries.
- The provider-side permission checks against real accounts are not covered here (design, Testing Strategy).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.9", "2.4"] },
    { "id": 2, "tasks": ["1.7", "2.1", "2.5", "3.1"] },
    { "id": 3, "tasks": ["1.4", "2.2", "3.2"] },
    { "id": 4, "tasks": ["1.5", "1.6", "1.8", "2.3", "3.3", "3.4"] },
    { "id": 5, "tasks": ["4"] },
    { "id": 6, "tasks": ["5.1", "5.5", "6.1", "6.4", "6.6"] },
    { "id": 7, "tasks": ["5.2", "5.3", "5.4", "5.6", "6.2", "6.3", "6.5", "6.7", "6.8"] },
    { "id": 8, "tasks": ["6.9", "6.10", "6.11", "6.12", "6.13", "7.1"] },
    { "id": 9, "tasks": ["7.2", "7.3"] },
    { "id": 10, "tasks": ["7.4"] },
    { "id": 11, "tasks": ["8"] },
    { "id": 12, "tasks": ["9.1", "9.2", "9.3", "9.5", "9.6", "9.10"] },
    { "id": 13, "tasks": ["9.4", "9.7", "9.8", "9.9", "9.11"] },
    { "id": 14, "tasks": ["9.12"] },
    { "id": 15, "tasks": ["9.13"] },
    { "id": 16, "tasks": ["10"] }
  ]
}
```
