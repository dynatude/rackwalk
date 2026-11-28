# Implementation Plan: administration

## Overview

This plan adds Cloud_Connection management, the AWS and Azure Production_Adapters, Layout_Definition and Topology_Definition files, the Administrator records, and the Audit_Entries of administration's changes to the existing workspace. hall-model, hall-view, and access-and-audit are built in `@rackwalk/contract`, `@rackwalk/backend`, and `@rackwalk/client`, so no task recreates a package, the Inventory_Service, the State_Sync, the access gate, the Audit_Log, or the Cloud_Identity vault. The tasks add the areas that the design names (`packages/backend/src/administration/`, `packages/backend/src/adapters/aws/`, `packages/backend/src/adapters/azure/`, the shared `packages/backend/src/adapters/production-adapter.ts`, the new contract modules, and `packages/client/src/admin/`) and change the existing modules that the design lists under "Backend, contract, and client changes this spec requires". Each task that changes an existing module also updates the existing tests that the change affects, so that they pass.

The order follows the design's split between pure cores and impure shells. The contract changes come first, then the Layout_Definition and Topology_Definition parsers and printers, then the credential cipher and the stores, then the startup checks and the changes to the hall-model and access-and-audit components. The Production_Adapters and their Cloud_Sign_In flows follow, tested against mocked SDK clients and an in-process fake authorization server, so no test reaches a real cloud. The AdministrationService, its HTTP routes, and the wiring in `createBackend` come next, and the client's admin Overlay_Panels come last.

administration is built before vm-operations (design, Overview). The tasks build and unit-test the `run` and `checkPermission` entries of the six VM Operations for AWS and Azure and the two Cloud_Sign_In flows, but no task attaches the entries to the Compute_Extension's Operation features or submits an Operation: vm-operations does that. No task imports or depends on vm-operations code.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`). `npm run build` runs before `npm run typecheck` and `npm test`, because both use the build output of the workspace packages that a package imports. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Add administration's types and schemas to the contract
  - [x] 1.1 Add the `saved` Secret_Reference variant
    - `packages/contract/src/connection.ts`: `SecretReference` gains `{ saved: string; env?: never; store?: never }`, and the two existing variants gain `saved?: never` (design choice 2, "SecretReference addition")
    - `packages/backend/src/config/secrets.ts`: `describeSecretReference` names a `saved` reference by its handle only; the base `SecretResolver` answers a `saved` reference as unreadable, because only the `SavedSecretResolver` of task 3.3 resolves it
    - Update `packages/backend/src/config/secrets.test.ts` and every exhaustive switch over `SecretReference` so that `npm run build` and the existing tests pass
    - _Requirements: 1.9, 1.13_
  - [x] 1.2 Add the three Operation-related Simulated_Adapter settings
    - `packages/contract/src/connection.ts`: `SimSettings` gains `operationDelay` (milliseconds), `operationFailurePercentage`, and `operationPermittedGroups` (Identity_Provider group names), all optional (design choice 19)
    - `packages/contract/src/schemas/backend-config.ts`: `simulatedSettingsConfigSchema` gains `operationDelaySeconds` (0 to 600 seconds), `operationFailurePercentage` (0 to 100), and `operationPermittedGroups` (a list of group names); `CORE_SETTING_RANGES` gains the Operation_Delay and Operation_Failure_Percentage ranges with their glossary names
    - `packages/backend/src/config/validate-config.ts`: the conversion from the configured settings to `SimSettings` carries the three values, the delay in milliseconds, and the range table of the Simulated_Adapter settings lists the two ranged ones
    - The Simulated_Adapter stores the values and reads none of them; vm-operations uses them
    - Update `packages/backend/test/support/arb/sim-settings.ts` so it generates the new values inside and outside their ranges, and update the existing schema and `validate-config` tests so they pass
    - _Requirements: 1.2, 1.12_
  - [x] 1.3 Add the credential key and the admin request schemas
    - `packages/contract/src/schemas/backend-config.ts`: `storageConfigSchema` gains the optional `credentialKey`, a `credentialConfigSchema` value, so a plain-text key becomes the `plain-text-credential` marker (design choice 1, "Backend_Configuration addition")
    - The same file: `adminCredentialsSchema` (records of plaintext secret values for `credentials` and `cloudSignIn.credentials`) and `adminConnectionRequestSchema`, which reuses `simulatedSettingsConfigSchema` and the `capabilityRemovals` and `excludedResourceTypes` sub-schemas of `connectionShape` and replaces the credential fields with `adminCredentialsSchema` (design choice 4)
    - Per adapter type, the credential and Cloud_Sign_In field names of design choice 18: for `aws`, `accessKeyId`, `secretAccessKey`, optional `sessionToken`, or `roleArn`, and the Cloud_Sign_In options `region`, `issuerUrl`, and `accountId` with the client secret as a Cloud_Sign_In secret; for `azure`, `tenantId`, `clientId`, `clientSecret`, and `subscriptionId`, an optional `endpoint` for a sovereign cloud, and the Cloud_Sign_In options `tenantId` and `clientId` with the app's client secret as a Cloud_Sign_In secret
    - A change request is partial: every field is optional, and an absent credential means "keep the stored one" (Req 1.3)
    - _Requirements: 1.1, 1.2, 1.3, 1.9, 1.12, 1.19_
  - [x] 1.4 Add the superseded-entry record and the admin wire types
    - `packages/contract/src/records.ts`: the `RecordedProblem` member `topology-entry-superseded` with the superseded entry's key and the Data_Hall (design choice 15); keep every exhaustive switch over `RecordedProblem` compiling
    - New `packages/contract/src/admin.ts`: the JSON shapes that the admin routes send and the client reads: `ConnectionView` (identifier, name, adapter type, endpoint, Simulated_Adapter settings, Capability_Set removals, excluded resource types, the presence of each credential and Cloud_Sign_In secret, the Cloud_Sign_In options, and whether the Cloud_Connection is defined in the Backend_Configuration), the upload result (valid with a token, or the errors), the test result, and the records response, whose backend-only problem members (`StoredLayoutProblem`, `StateSyncProblem`) are carried as a JSON type with their `kind`, keys, and problem text that the backend types satisfy
    - Compile-time checks at the end of `admin.ts`, as `connection.ts` makes, that every shape is JSON and that `ConnectionView` holds no field of a credential type
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 1.10, 1.17, 5.13_
  - [x] 1.5 Move the comment-tolerant JSON reader into the contract
    - New `packages/contract/src/json-text.ts`: move `stripJsonComments` from `packages/backend/src/config/load-config.ts` with the helper that turns an offset into a line and a column, so the contract parsers of tasks 2.1 and 2.2 read JSON with comments and report the line, column, and reason of a not-well-formed file
    - `load-config.ts` imports the moved names from `@rackwalk/contract` and keeps its behaviour, so `load-config.test.ts` passes unchanged
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 3.2, 5.3_
  - [x] 1.6 Write unit tests for the contract additions
    - `packages/contract/src/schemas/backend-config.test.ts` additions: the Operation_Delay of 601 seconds and the Operation_Failure_Percentage of 101 are out of range with the setting name, a plain-text `credentialKey` becomes the marker, and `adminConnectionRequestSchema` accepts plaintext values for AWS and Azure, rejects an unknown field, and accepts a partial change request
    - New `packages/contract/src/admin.test.ts`: a sample `ConnectionView` serializes without any credential field
    - New `packages/contract/src/json-text.test.ts`: comments are stripped, strings that hold `//` keep it, and an unterminated block comment reports its line and column
    - _Requirements: 1.2, 1.10, 1.12, 3.2_

- [x] 2. Implement the Layout_Definition and Topology_Definition parsers and printers
  - [x] 2.1 Implement the Layout_Parser and Layout_Printer
    - New `packages/contract/src/layout-definition-file.ts`: `layoutDefinitionFileSchema`, a strict Zod schema whose output is the existing `LayoutDefinition` of `layout.ts`; `parseLayoutDefinitionFile(text, declaredKinds)`, where `declaredKinds` holds the enabled Equipment_Kind and Rack_Kind names for the check of Req 3.22; `printLayoutDefinitionFile(definition)`; and `RACKWALK_LAYOUT_SCHEMA = z.toJSONSchema(layoutDefinitionFileSchema)`
    - The parser reports a not-well-formed file with line, column, and reason (through task 1.5), a schema violation with the field path and the rule, a missing Cloud_Connection identifier or Region name with the missing field, and an undeclared Equipment_Kind or Rack_Kind with the field path and the name; no error quotes the file
    - The printer writes exactly the fields the schema accepts, Rows, Racks, and entries in their given order
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 3.2, 3.3, 3.9, 3.18, 3.21, 3.22_
  - [x] 2.2 Implement the Topology_Parser and Topology_Printer
    - New `packages/contract/src/topology-definition-file.ts`: `TopologyDefinitionFile` and its entry types ("Topology_Definition file"), `topologyDefinitionFileSchema(declarations)` built from the enabled declarations' `topologyEntries` with each declared field's `valueType` and the fixed fields of Req 5.2, `parseTopologyDefinitionFile(text, declarations)`, `printTopologyDefinitionFile(file)`, `toTopologyItems(file)` (the contract `TopologyItem[]`), and `rackwalkTopologySchema(declarations)` through `z.toJSONSchema`
    - The parser reports a not-well-formed file, a schema or field-declaration violation, a missing Cloud_Connection identifier or Region name, an entry of an undeclared kind or of a kind that no declaration lists as a Topology_Definition entry, and an entity whose Region differs from the file's Region, each with the field path; the duplicate-key and reference checks are not here (task 2.3)
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6, 5.8, 5.16_
  - [x] 2.3 Implement the file checks that need the registry, the keys, or the Inventory
    - New `packages/backend/src/administration/records.ts`: the pure `checkLayoutFile(definition, registry, options)` for overlapping Rack_Slot ranges, several entries for one entity, a Rack without a Rack_Kind or whose Rack_Kind does not list the entry's Equipment_Kind, a range beyond the Rack_Kind's slot count, too many Racks in a Row or a Rack position beyond Racks_Per_Row, an Equipment_Kind taller than every Rack_Kind that lists it, and two Rows or two Racks at one position, returning the contract `LayoutFileError[]` with the names that each criterion asks for; the slot counts and Racks_Per_Row are those the Layout_Definition gives (`withLayoutDefinitionOptions` of `layout/options.ts`)
    - The same file: the pure `checkTopologyKeys(file)`, which keys every entity, Component, and Link entry with `entityKey`, `componentKey`, and `linkKey` of `core/keys.ts` and reports a shared key with both field paths, and the pure `checkTopologyReferences(file, reportedInventory)`, which reports each Component entity, Link Component, membership member, or Group_Entity that neither the file nor the reported Inventory holds, naming the entry and the missing identifier
    - _Requirements: 3.4, 3.5, 3.6, 3.7, 3.8, 3.23, 3.24, 5.7, 5.9_
  - [x] 2.4 Write the definition-file arbitraries
    - New `packages/backend/test/support/arb/definition-files.ts`: `arbLayoutDefinitionFile` and `arbTopologyDefinitionFile`, valid files over generated sets of enabled declarations that include the fixture Extension of `test/support/fixture-extension.ts`, so that every Equipment_Kind, Rack_Kind, and Topology_Definition entry kind appears, with comments, empty Rows and Racks, absent options, and unusual but valid strings
    - _Requirements: 3.10, 3.21, 5.17_
  - [x] 2.5 Write property test for the Layout_Definition file round trip
    - `packages/backend/test/layout-definition-file.round-trip.property.test.ts` (the contract package has no `fast-check` dependency, and the generators use the backend's registry), checking each printed file against `RACKWALK_LAYOUT_SCHEMA`
    - **Property 1: Layout_Definition file round trip (parse then print then parse)**
    - **Validates: Requirements 3.9, 3.10, 3.21**
  - [x] 2.6 Write property test for the Topology_Definition file round trip
    - `packages/backend/test/topology-definition-file.round-trip.property.test.ts`, checking each printed file against `rackwalkTopologySchema`
    - **Property 3: Topology_Definition file round trip (parse then print then parse)**
    - **Validates: Requirements 5.2, 5.16, 5.17**
  - [x] 2.7 Write unit tests for the parsers and the file checks
    - `packages/contract/src/layout-definition-file.test.ts` and `packages/contract/src/topology-definition-file.test.ts`: one case per parser error with its message shape, and the published schemas generate without error
    - `packages/backend/src/administration/records.file-checks.test.ts`: one case per error of `checkLayoutFile`, `checkTopologyKeys`, and `checkTopologyReferences`, naming what each criterion asks for
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.18, 3.22, 3.23, 3.24, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_

- [x] 3. Implement the credential cipher and the stores
  - [x] 3.1 Add the administration tables and methods to `Storage`
    - `packages/backend/src/storage/storage.ts` and `packages/backend/src/storage/sqlite-storage.ts`: the tables `saved_connection`, `saved_credential`, `used_connection_id`, `applied_layout_definition`, and `applied_topology_definition` of "SQLite tables", with methods to save, load, and delete saved Cloud_Connections and their ciphertexts, to record and check used identifiers, to save, load, and delete applied definitions per Data_Hall, and `deleteLayout(dataHallId)`
    - A row whose schema version or JSON this build cannot use reads as not found with a `stored-...-unreadable` problem, as `stored_layout` rows do, so a restart never throws on a stored row
    - The existing methods keep their shape; update every test double that implements `Storage` so that `npm run build` and the existing tests pass
    - _Requirements: 1.6, 1.7, 1.9, 1.17, 3.14, 5.14_
  - [x] 3.2 Implement the credential cipher
    - New `packages/backend/src/administration/credential-cipher.ts`: pure `encrypt(value, key)` and `decrypt(ciphertext, key)` with AES-256-GCM through `node:crypto`, a random 12-byte IV and the 16-byte tag stored with each ciphertext, a key of exactly 32 bytes, and a `decrypt` that fails on a wrong key or any change to the ciphertext, IV, or tag (design choice 1)
    - _Requirements: 1.9_
  - [x] 3.3 Implement the SavedSecretResolver
    - New `packages/backend/src/administration/saved-secret-resolver.ts`: wraps the base `SecretResolver`, resolves a `saved` reference by decrypting its `saved_credential` row into a `SecretValue` under the key that `storage.credentialKey` names, and delegates every `env` and `store` reference (design choice 2)
    - An unreadable key, a missing row, or a failed decryption is the same unreadable-Secret_Reference outcome as for every credential, so the Inventory_Service marks the Cloud_Connection Unavailable with a `secret-reference` error that names the reference only
    - _Requirements: 1.9, 1.13_
  - [x] 3.4 Implement the SavedConnectionStore and the identifier allocator
    - New `packages/backend/src/administration/saved-connection-store.ts`: persists a saved Cloud_Connection as a `ConnectionView` row plus one ciphertext per credential and Cloud_Sign_In secret, and gives back an ordinary `CloudConnection` whose `credentials` and `cloudSignIn.credentials` hold `saved` references
    - A change replaces only the ciphertexts of the fields present in the request and keeps the others (Req 1.3)
    - The allocator draws a version-4 UUID, retries while `used_connection_id` holds it, and records it before returning it; `recordUsed(ids)` inserts the Backend_Configuration identifiers idempotently (design choice 3)
    - _Requirements: 1.1, 1.2, 1.3, 1.9, 1.17, 1.19_
  - [x] 3.5 Implement the DefinitionStore
    - New `packages/backend/src/administration/definition-store.ts`: the uploaded Layout_Definitions and Topology_Definitions in memory under an opaque random token, each owned by the uploading Session, kept 30 minutes, at most 100 per kind with the oldest dropped first (design choice 6); `take(token, session)` answers expired, unknown, or another Session's token as not found
    - The applied definitions per Data_Hall in SQLite through task 3.1, at most one of each kind per Data_Hall, replacing the one in effect for that Data_Hall only (design choice 7); `layoutDefinitions(connectionId)` for the State_Sync and `topology(connectionId)`, the `TopologyItem[]` of the Cloud_Connection's applied Topology_Definitions through `toTopologyItems`, for the Inventory_Service
    - `removeConnection(connectionId)` drops every uploaded and applied definition that names a Data_Hall of the Cloud_Connection (design choice 8)
    - The clock comes from the `Clock` of `adapters/runtime.ts`
    - _Requirements: 1.6, 3.1, 3.14, 3.17, 5.1, 5.11, 5.12, 5.14_
  - [x] 3.6 Write the administration arbitraries
    - New `packages/backend/test/support/arb/admin.ts`: `arbCredentialValue` (including empty, long, and non-ASCII values), `arbKey` (32-byte keys, and wrong keys), `arbSavedConnection` with arbitrary credential and Cloud_Sign_In secret values for each adapter type, `arbCreateDeleteSequence` (creates, changes, and deletes, with Backend_Configuration identifiers mixed in), and `arbAdminStoreState` (saved Cloud_Connections, uploaded and applied definitions, and stored Layouts across several Cloud_Connections)
    - _Requirements: 1.6, 1.9, 1.10, 1.17_
  - [x] 3.7 Write property test for the credential cipher
    - `packages/backend/src/administration/credential-cipher.property.test.ts`, with tampered ciphertexts, IVs, and tags
    - **Property 5: Credential encryption round trip**
    - **Validates: Requirements 1.9**
  - [x] 3.8 Write property test for fresh identifiers
    - `packages/backend/src/administration/saved-connection-store.identifier.property.test.ts`, against an in-memory SQLite `Storage`
    - **Property 8: Every Cloud_Connection identifier is fresh and stable**
    - **Validates: Requirements 1.17**
  - [x] 3.9 Write unit tests for the stores
    - `packages/backend/src/storage/sqlite-storage.admin.test.ts`: each new table round-trips, an unusable row reads as not found with a problem, and `deleteLayout` removes one Data_Hall's Layout only
    - `packages/backend/src/administration/saved-secret-resolver.test.ts`: a `saved` reference decrypts, `env` and `store` references reach the base resolver, and an absent key, a missing row, and a tampered row each give the unreadable outcome naming the reference only
    - `packages/backend/src/administration/saved-connection-store.test.ts`: no column holds a credential in clear, and a change without a credential keeps the stored ciphertext
    - `packages/backend/src/administration/definition-store.test.ts` on the fake clock of `test/support/fake-runtime.ts`: a token expires after 30 minutes, the 101st upload drops the oldest, another Session's token is not found, applying replaces only the named Data_Hall's definition, and the applied definitions survive a reopen of the SQLite file
    - _Requirements: 1.3, 1.9, 1.13, 3.14, 3.17, 5.11, 5.14_

- [x] 4. Add the startup checks
  - [x] 4.1 Check the credential key and identifier collisions, and expose the simulation count check
    - `packages/backend/src/config/validate-config.ts`: the `plain-text-credential` fault names `storage.credentialKey` when the key is given as plain text; a new pure `connectionIdCollisionFaults(configured, saved)` that reports an `id-collision` fault naming the configured and the saved Cloud_Connection for each shared identifier, which task 12.1 calls after it opens the storage (design choice 3)
    - `packages/backend/src/extensions/validate-declarations.ts`: export `checkSimulationCounts(declarations, counts)`, a thin wrapper around the private `simulationCountFaults`, so the AdministrationService reuses the check of hall-model Req 1.28 (design choice 4)
    - _Requirements: 1.9, 1.12, 1.17_
  - [x] 4.2 Write unit tests for the startup checks
    - `validate-config.test.ts` additions: a plain-text `credentialKey` is a fault that names the setting without the value; `connectionIdCollisionFaults` reports both names for a shared identifier and nothing otherwise
    - `validate-declarations.test.ts` addition: `checkSimulationCounts` reports the Extension's name, the count's name, and the range for an out-of-range count
    - _Requirements: 1.9, 1.12, 1.17_

- [x] 5. Change the hall-model and access-and-audit components that administration reaches into
  - [x] 5.1 Make the coverage rule explicit for features without kinds or Operations
    - `packages/contract/src/extension.ts`: `ProviderSupport` gains the optional `features?: FeatureId[]`, and its doc comment states the rule of design choice 13
    - `packages/backend/src/adapters/provider-support.ts`: `coversFeature` takes the feature's `id` with its `kinds` and `operations`, and covers a feature with no kind and no Operation only where the Provider_Support lists its `id` in `features`; a feature with kinds or Operations is covered as before; replace the file comment's old rule, which named `host-maintenance` as covered by any Provider_Support
    - `packages/backend/src/adapters/provider-support.test.ts`: add an empty feature that a Provider_Support without `features` does not cover and that it covers once it lists the feature, a `features` entry for a feature with kinds that changes nothing, and a `providerCapabilitySet` test with the Compute_Extension and a stub `aws` Provider_Support that reads the VM kind only and lists no `features`, whose Capability_Set holds `virtual-machines` and none of `hosts`, `host-maintenance`, `enter-maintenance`, `exit-maintenance`, or the six VM Operation features; the existing expectations stay as they are
    - The Simulated_Adapter's `simulatedCapabilitySet` is unchanged and keeps every feature
    - _Requirements: 2.3, 2.4, 2.13_
  - [x] 5.2 Add `InventoryService.remove` and keep the superseded entries
    - `packages/backend/src/inventory/inventory-service.ts`: `remove(connectionId)` drops the entry, so `tick` and `recordedProblems` no longer serve it (design choice 17); the superseded `TopologyItem`s of each Cloud_Connection's last refresh are kept and returned by `recordedProblems` as `topology-entry-superseded` records (design choice 15)
    - Update `inventory-service.test.ts` where it lists the recorded problems, so it passes
    - _Requirements: 1.6, 5.13_
  - [x] 5.3 Add runtime add, remove, and replace to the RefreshScheduler
    - `packages/backend/src/sync/scheduler.ts`: `addConnection(scheduled)`, `removeConnection(connectionId)`, and `replaceConnection(scheduled)`, each starting or cancelling one Cloud_Connection's interval timer without disturbing the others; a removal while an attempt is in flight drops that attempt's result; before `start()` the calls change only the list that `start()` uses
    - Update `scheduler.test.ts` where it builds the scheduler, so it passes
    - _Requirements: 1.3, 1.6_
  - [x] 5.4 Apply one Layout_Definition per Data_Hall
    - `packages/backend/src/sync/world-state.ts`: `WorldSettings.layoutDefinition` becomes `layoutDefinitions: readonly LayoutDefinition[]`, at most one per Data_Hall (design choice 7)
    - `packages/backend/src/layout/map-layout.ts`: `MapLayoutInput.layoutDefinition` becomes `layoutDefinitions`, and the mapping selects for each Data_Hall the definition that names it, with that definition's option values from `withLayoutDefinitionOptions` of `layout/options.ts`; a Data_Hall without one maps as today
    - `packages/backend/src/backend.ts` passes `[]` until task 12.1 seeds the applied definitions
    - Update every reader of the old field so the existing tests and the bench pass: `test/support/sync-hall.ts`, `test/support/sync-sequence.ts`, `test/support/arb/layout.ts`, `bench/hall-data.perf.ts`, and the `world-state`, `state-sync`, `state-sync-timing`, `scheduler`, `project`, `diff`, `cascade`, `apply-refresh`, `connection-isolation`, and `map-layout.*` tests; the hall-model Layout_Definition property tests keep covering the mapping criteria
    - _Requirements: 3.13, 3.17, 3.20, 3.26, 3.27, 3.28_
  - [x] 5.5 Add the `applyDefinitions` step to the State_Sync
    - `packages/backend/src/sync/state-sync.ts`: `applyDefinitions(connectionId)`, a step of the new kind `definitions` that reads the applied Layout_Definitions through an injected `layoutDefinitions(connectionId)` source, swaps the entry's `WorldSettings` for one with them, re-maps and recomputes, and emits one State_Sync update; it makes no provider request
    - Update `state-sync.test.ts` where it builds the pipeline, so it passes
    - _Requirements: 3.13, 3.17_
  - [x] 5.6 Add administration's Audit_Entries
    - `packages/backend/src/audit/audit-entry.ts`: the ten `AdminAuditEventType`s and their `AuditEvent` members, each carrying the User identity, Role, client IP, target, and, for a `-failed` event, the reason; `AUDIT_OUTCOME_BY_EVENT` maps each success event to Accepted and each `-failed` event to Failed; `ACTION_BY_EVENT` widens its value type with the five change types (`create-cloud-connection`, `change-cloud-connection`, `delete-cloud-connection`, `apply-layout-definition`, `apply-topology-definition`), and a success and its `-failed` event map to the same action; `AuditTarget` gains the `data-hall` variant ("Audit_Entry additions")
    - The `IsJson<AuditEvent>` and `IsJson<AuditEntry>` checks keep passing
    - Update `test/support/arb/audit-events.ts` so `arbAuditEvent` also covers the new events, and keep the existing audit property and unit tests passing
    - _Requirements: 4.1, 4.3_
  - [x] 5.7 Write property test for administration's Audit_Entries
    - `packages/backend/src/audit/audit-entry.admin.property.test.ts`, over the new events of `arbAuditEvent` with the secret strings of the arbitrary
    - **Property 19: The Audit_Entry of an administration change records the action, target, and outcome**
    - **Validates: Requirements 4.1, 4.3**
  - [x] 5.8 Write unit tests for the changed components
    - `inventory-service.test.ts` additions: after `remove`, `tick` throws `RangeError` for the identifier and `recordedProblems` is empty; a reported item with a Topology_Definition entry's key gives one `topology-entry-superseded` record
    - `scheduler.test.ts` additions on the fake clock: an added Cloud_Connection refreshes on its interval, a removed one stops, a replaced one runs on the new interval, and the others keep their timers
    - New `packages/backend/src/layout/map-layout.per-hall.test.ts`: two Data_Halls of one Cloud_Connection, each with its own definition and options, and a third without one
    - `state-sync.test.ts` additions: `applyDefinitions` emits one update with the new Layout and reads no provider
    - _Requirements: 1.3, 1.6, 3.13, 3.17, 5.13_

- [x] 6. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement the AWS and Azure Production_Adapters
  - [x] 7.1 Add the provider SDK dependencies
    - `packages/backend/package.json` `dependencies`: `@aws-sdk/client-ec2`, `@aws-sdk/client-sso`, `@aws-sdk/client-sso-oidc`, `@azure/arm-compute`, `@azure/arm-resourcehealth`, `@azure/arm-authorization`, and `@azure/identity` at their current major versions; reading with a `roleArn` (design choice 18) needs STS `AssumeRole`, so add `@aws-sdk/client-sts` as well
    - Run `npm install` once, which updates the committed `package-lock.json`; every SDK is imported only by files under `src/adapters/aws/` and `src/adapters/azure/`
    - _Requirements: 2.1_
  - [x] 7.2 Implement the provider status and Power_State mappings
    - New `packages/backend/src/adapters/aws/status.ts` and `packages/backend/src/adapters/aws/power-state.ts`: pure functions from the EC2 instance state, the state reason, the instance status checks, and the scheduled events to the Power_State (Running, Stopped, Suspended for a stop with the hibernation reason, Pending for pending, stopping, and shutting-down, Unknown otherwise; a terminated instance is no VM) and to ok, warning, or fault, as the table of Requirement 2 gives
    - New `packages/backend/src/adapters/azure/status.ts` and `packages/backend/src/adapters/azure/power-state.ts`: the same from the ARM power-state code, the hibernation state, and the Resource Health availability state and reason type (Unavailable for a reason other than a customer action to fault, Degraded to warning, everything else, an undetermined status included, to ok)
    - _Requirements: 2.6, 2.15, 2.19, 2.20_
  - [x] 7.3 Implement the generic ProductionAdapter
    - New `packages/backend/src/adapters/production-adapter.ts`: the `ProviderClient` interface, the pure `zoneOrRegion(regionName, zone)` (the provider's zone or one Availability_Zone named after the Region), the pure `aggregatePermission(answers)` (Permitted only when every request is permitted, Refused when one is refused, Unknown otherwise or with no check), and the `ProductionAdapter` class of "ProductionAdapter (backend)"
    - `retrieveInventory` runs the Compute_Extension's reader first with an empty `ComputeItems`, forms the `ComputeItems` from the VMs it reports, runs every other enabled Extension's reader with them, and assembles the `RawInventory` with only the Regions and Availability_Zones of the reported entities and no Hosting_Association
    - A read that the provider refuses for lack of permission leaves out only that reader's items, completes the retrieval, and adds one `IncompleteRead` with the kind and, where the request reads one Region, the Region; an authentication error, a provider error, and a rate-limit response become the contract `AdapterFailure`s, and a thrown SDK error becomes a `ProviderFailure` without its message
    - `readOne` reads a VM through the client's `readOne` and an Extension Component or Link by re-reading its entity's kind through the owning Extension's reader
    - The class exposes no `subscribeChangeEvents`
    - _Requirements: 2.2, 2.4, 2.5, 2.10, 2.11, 2.13, 2.23, 2.24, 2.25_
  - [x] 7.4 Implement the AWS client
    - New `packages/backend/src/adapters/aws/client.ts`: `AwsClient` implements `ProviderClient` over the EC2 client, built from the Cloud_Connection's `CredentialSource` (an access key, or temporary credentials of `roleArn` through STS), used for read requests only
    - It lists the enabled Regions with `DescribeRegions`, reads instances with `DescribeInstances` and `DescribeInstanceStatus` per Region (including hibernation options, state reason, and scheduled events), authenticates with a read-only call, and classifies `UnauthorizedOperation` on a read as a refused read
    - The SDK clients reach `AwsClient` through a narrow injected interface (`{ send(command) }` per service), so tests pass a fake that answers per command and no test reaches AWS
    - _Requirements: 2.2, 2.7, 2.24, 2.25_
  - [x] 7.5 Implement the Azure client
    - New `packages/backend/src/adapters/azure/client.ts`: `AzureClient` implements `ProviderClient` over ARM, built from the Cloud_Connection's service principal through `@azure/identity`, at the public ARM endpoint unless the Cloud_Connection sets one, used for read requests only
    - It lists the subscription's virtual machines in one `Virtual Machines - List All` call with `statusOnly=true`, groups them by `location`, reads the Resource Health availability statuses, authenticates by acquiring an ARM token, and classifies an `AuthorizationFailed` read as a refused read
    - The ARM clients and the credential reach `AzureClient` through a narrow injected interface, so tests pass fakes and no test reaches Azure
    - _Requirements: 2.2, 2.7, 2.24, 2.25_
  - [x] 7.6 Add the Compute_Extension Provider_Supports with their VM readers
    - New `packages/backend/src/adapters/aws/compute-provider.ts` and `packages/backend/src/adapters/azure/compute-provider.ts`: `readAwsVms` and `readAzureVms`, which report each VM as a `RawVm` with its Region, the Availability_Zone through `zoneOrRegion`, the Power_State and status through task 7.2, `canSuspend` exactly when hibernation is enabled, and no Hosting_Association
    - `packages/backend/src/extensions/compute.ts`: `providerSupports.aws` and `providerSupports.azure`, each with one reader for the VM kind, an empty `operations` array, and no `features`; the declaration is unchanged
    - Update `extensions/compute.test.ts` where it checks `providerSupports`, so it passes
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.14, 2.15, 2.19, 2.20_
  - [x] 7.7 Implement the VM Operation entries for AWS and Azure
    - `aws/compute-provider.ts` and `azure/compute-provider.ts`: export `AWS_VM_OPERATION_ENTRIES` and `AZURE_VM_OPERATION_ENTRIES`, one `ProviderOperationSupport` each for Power_On, Power_Off, Force_Power_Off, Reboot, Suspend, and Resume with the requests of the Requirement 2 table; they are not added to `operations`, which vm-operations does when it declares the Operations (design choice 16)
    - Each `run` uses only the client of `ProviderOperationContext`, built from the User's Cloud_Identity, and returns the provider's request identifier where one is returned (the EC2 request id, the Azure async operation id)
    - Force_Power_Off on a Suspended VM rejects with the error that the provider powers off a suspended VM only after it is resumed and sends no request
    - The Azure Force_Power_Off and Suspend send the second request only after the first completes, mark the VM in a pending-transition set that `readAzureVms` reads, so the VM reports Pending until the second request ends, and reject with the provider's error where either request is refused or fails
    - Reboot reports accepted on AWS and completed on Azure when the restart request completes
    - Each `checkPermission` checks every request of the Operation: on AWS one `DryRun` per request (`DryRunOperation` permitted, `UnauthorizedOperation` refused), on Azure the caller's `actions` and `notActions` at the VM's scope through `Permissions - List For Resource`, combined through `aggregatePermission`; no check changes a resource
    - _Requirements: 2.3, 2.8, 2.10, 2.12, 2.16, 2.17, 2.18, 2.23_
  - [x] 7.8 Register the two Production_Adapters
    - New `packages/backend/src/adapters/aws/registration.ts` and `packages/backend/src/adapters/azure/registration.ts`: a `ProductionAdapterRegistration` with `changeEvents: false` and the `AdapterConstructor` from `productionAdapterConstructor`, which builds the provider client from the Cloud_Connection's credentials and the `ProductionAdapter`
    - New `packages/backend/src/adapters/production-adapters.ts`: `PRODUCTION_ADAPTER_CONSTRUCTORS` with `aws` and `azure`, which task 12.1 passes to `createBackend`; `DEFAULT_ADAPTER_CONSTRUCTORS` keeps the Simulated_Adapter only, so the existing tests are unchanged
    - _Requirements: 2.1, 2.3, 2.11_
  - [x] 7.9 Write the provider test support
    - New `packages/backend/test/support/mock-aws-client.ts` and `packages/backend/test/support/mock-azure-client.ts`: fakes of the injected SDK interfaces of tasks 7.4 and 7.5 that serve a given instance set, refuse chosen requests for lack of permission, fail authentication, and record every request
    - New `packages/backend/test/support/arb/provider.ts`: `arbProviderInstances` (with and without zones and hibernation, arbitrary power-state, reason, and status strings, across Regions), `arbReadOutcomes` (readable and refused kinds, with and without a Region), and `arbPermissionAnswers` (permitted, refused, or no answer per request)
    - _Requirements: 2.5, 2.6, 2.14, 2.19, 2.23, 2.25_
  - [x] 7.10 Write property test for the Production_Adapter's Capability_Set and Inventory
    - `packages/backend/src/adapters/production-adapter.capability.property.test.ts`, over `arbProviderInstances` and enabled Extension sets that include the fixture Extension with an added empty feature, listed or not in a stub Provider_Support's `features`
    - **Property 10: Production_Adapter reports no Host, no Hosting_Association, and no Host maintenance**
    - **Validates: Requirements 2.3, 2.4, 2.11**
  - [x] 7.11 Write property test for Availability_Zone defaulting
    - `packages/backend/test/production-zone.property.test.ts`, through both VM readers and `zoneOrRegion`
    - **Property 11: Availability_Zone defaulting**
    - **Validates: Requirements 2.5**
  - [x] 7.12 Write property test for the Power_State mapping
    - `packages/backend/test/production-power-state.property.test.ts`, over both providers' mappings with arbitrary strings
    - **Property 12: Power_State mapping is total and follows the table**
    - **Validates: Requirements 2.6, 2.15, 2.20**
  - [x] 7.13 Write property test for the status mapping
    - `packages/backend/test/production-status.property.test.ts`, over both providers' mappings
    - **Property 13: Status mapping follows the table**
    - **Validates: Requirements 2.19**
  - [x] 7.14 Write property test for suspendable VMs
    - `packages/backend/test/production-suspendable.property.test.ts`, through both VM readers
    - **Property 14: A VM is suspendable exactly when hibernation is enabled**
    - **Validates: Requirements 2.14**
  - [x] 7.15 Write property test for the reported Regions and zones
    - `packages/backend/src/adapters/production-adapter.regions.property.test.ts`, with a mocked `ProviderClient` and Extension readers that report entities in Regions without VMs
    - **Property 15: Reported Regions and zones are exactly those of the entities**
    - **Validates: Requirements 2.24**
  - [x] 7.16 Write property test for refused reads
    - `packages/backend/src/adapters/production-adapter.refused-read.property.test.ts`, over `arbReadOutcomes`
    - **Property 16: A refused read leaves out only its kind and records the gap**
    - **Validates: Requirements 2.25**
  - [x] 7.17 Write property test for the permission-check aggregation
    - `packages/backend/src/adapters/production-adapter.permission.property.test.ts`, over `arbPermissionAnswers`
    - **Property 17: The permission check is Permitted only when every request is permitted**
    - **Validates: Requirements 2.10, 2.23**
  - [x] 7.18 Write unit tests for the VM Operation entries
    - `packages/backend/src/adapters/aws/compute-provider.test.ts` and `packages/backend/src/adapters/azure/compute-provider.test.ts`, against the mocked clients: each Operation sends the table's requests with the Operation client and none with the read client; Force_Power_Off on a Suspended VM rejects with no request; the Azure two-request Operations send the second only after the first, report Pending until it ends, and reject on either failure; Reboot reports accepted on AWS and completed on Azure; `run` returns the request identifier; the permission checks answer Permitted, Refused, and Unknown and change no resource
    - _Requirements: 2.8, 2.10, 2.12, 2.16, 2.17, 2.18, 2.23_
  - [x] 7.19 Write unit tests for the adapter, the clients, and the registrations
    - `packages/backend/src/adapters/production-adapter.test.ts`: the reader order and the `ComputeItems` that the other readers receive, `readOne` for a VM and for an Extension Component, the failure classification, and a thrown SDK error without its message
    - `packages/backend/src/adapters/aws/client.test.ts` and `packages/backend/src/adapters/azure/client.test.ts`: Region enumeration, the requests per Region, authentication, and a refused read
    - `packages/backend/src/adapters/aws/registration.test.ts` and `packages/backend/src/adapters/azure/registration.test.ts`: the Capability_Set holds `virtual-machines` and none of `hosts`, `host-maintenance`, `enter-maintenance`, `exit-maintenance`, the six VM Operation features, or Change_Events
    - _Requirements: 2.2, 2.3, 2.4, 2.7, 2.11, 2.24, 2.25_

- [x] 8. Implement the AWS and Azure Cloud_Sign_In flows
  - [x] 8.1 Write the fake authorization server
    - New `packages/backend/test/support/fake-authorization-server.ts`: an in-process `node:http` server that plays IAM Identity Center (the OIDC `RegisterClient`, authorize, and `CreateToken` endpoints with PKCE S256 checking, and the SSO `ListAccountRoles` and `GetRoleCredentials` endpoints) and Microsoft Entra ID (the authorize and token endpoints with PKCE S256 checking, refresh, and an ARM scope check), configurable with roles per account, refused codes, and expiry times, and recording every request
    - _Requirements: 2.9, 2.21, 2.22_
  - [x] 8.2 Implement the AWS Cloud_Sign_In flow
    - New `packages/backend/src/adapters/aws/sign-in-flow.ts`: implements `CloudSignInFlow` of `auth/cloud-identity/flow.ts` as design choice 10 gives it: `begin` registers a public client, returns the `redirect` to the authorization endpoint with PKCE S256 and the pending identifier as `state`; `callback` exchanges the code, lists the User's roles for the Cloud_Connection's account, answers `connected` for one role, a `choose` step for several, and `failed` with the message that the User holds no role for that account for none; `choose` mints the role's temporary credentials with `GetRoleCredentials`
    - The Cloud_Identity name includes the role name; the credentials are `CloudCredentials`; `renew` uses the refresh token where one is present; the settings come from `CloudSignInContext.settings`, never from the read client
    - The provider endpoints come from an injected option, so tests point the flow at the fake server of task 8.1
    - _Requirements: 2.9, 2.21, 2.22_
  - [x] 8.3 Implement the Azure Cloud_Sign_In flow
    - New `packages/backend/src/adapters/azure/sign-in-flow.ts`: the authorization-code flow with PKCE against Microsoft Entra ID for `https://management.azure.com/.default` (design choice 11): `begin` returns the `redirect`, `callback` exchanges the code for the ARM access and refresh tokens and answers `connected` with `CloudCredentials` and a Cloud_Identity name from the token's user, and `renew` uses the refresh token
    - The authority host comes from an injected option, so tests point the flow at the fake server of task 8.1
    - New `packages/backend/src/adapters/production-adapters.ts` additions: `PRODUCTION_CLOUD_SIGN_IN_FLOWS` with the AWS and Azure flows, which task 12.1 passes to `createBackend`
    - _Requirements: 2.9_
  - [x] 8.4 Write the provider Cloud_Sign_In integration test
    - `packages/backend/test/provider-cloud-sign-in.integration.test.ts`, against the fake server of task 8.1: each flow's redirect carries PKCE S256 and the pending `state`; a single AWS role connects with the role in the name; several roles ask the User to choose (Req 2.21); no role fails with the message (Req 2.22); a refused code fails and leaves the vault unchanged; renewal uses the refresh token; and no `SessionInfo` or Cloud_Identity status response carries a token or a key
    - _Requirements: 2.9, 2.21, 2.22_

- [x] 9. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 10. Implement the AdministrationService
  - [x] 10.1 Implement Cloud_Connection management
    - New `packages/backend/src/administration/administration-service.ts`: `connections()` (the configured and saved Cloud_Connections as `ConnectionView`s with the identifier and no credential value), and `create`, `change`, `delete`, and `test` as "AdministrationService (backend)" and "What administration adds to the existing flows", item 2, give them
    - Create and change validate with `adminConnectionRequestSchema` and `checkSimulationCounts` and reject an out-of-range value with the setting, or the Extension and count names, and the range, before anything changes; they reject when no `storage.credentialKey` is readable and the request holds a credential
    - Create, change, and delete write the success Audit_Entry first and reject with the Audit_Log error and no change when the write fails; after the write they change the stores and the running components in the design's order (`InventoryService.register` or `remove`, `StateSync.addConnection` or `removeConnection`, `SearchService.load` or `removeConnection`, the scheduler's add, remove, or replace, `HallDataService.invalidateConnection`, the stores, and, for a delete, `Storage.deleteLayout` for each Data_Hall and `DefinitionStore.removeConnection`), roll back a partial change on failure, and write the `-failed` entry with the reason
    - After a create or change, one immediate `InventoryService.tick` fed to the pipeline as the scheduler does; then `authenticate()` raced against 30 seconds, reporting success, the provider error, or the provider-timeout error
    - Change and delete of a Backend_Configuration Cloud_Connection are rejected with the error that it is defined in the Backend_Configuration; a change keeps every credential the request leaves out
    - `test` builds a transient adapter, from the request's values for a new Cloud_Connection or from the held resolved credentials with the request's overrides for an existing one, authenticates within 30 seconds, and discards it, changing nothing (design choice 5)
    - The clock and timers come from `adapters/runtime.ts`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 1.10, 1.12, 1.17, 1.19, 4.1, 4.2, 4.3_
  - [x] 10.2 Implement the Layout_Definition actions
    - `administration-service.ts`: `uploadLayout(file, session)` runs `parseLayoutDefinitionFile` and `checkLayoutFile`, then the existing-Data_Hall check, and returns one result that is valid with a token from the `DefinitionStore` or lists the errors, changing no Layout
    - `applyLayout(token, session, actor)` answers an expired, unknown, or foreign token as not found, rejects a Data_Hall that no longer exists with the Cloud_Connection identifier and the Region name, writes the Audit_Entry first, puts the definition in effect for its Data_Hall in the `DefinitionStore`, calls `StateSync.applyDefinitions`, and writes the `-failed` entry on a later failure
    - `exportLayout(connectionId, regionName)` prints the result of the pure `layoutDefinitionOfDataHall(dataHall, options, declarations)`, which lists every option in effect, every Row in order with its position and Availability_Zone or none, every Rack in order with its position and Rack_Kind, empty ones included, and one entry per entity
    - _Requirements: 3.1, 3.11, 3.13, 3.17, 3.19, 4.1, 4.2, 4.3_
  - [x] 10.3 Implement the Topology_Definition actions
    - `administration-service.ts`: `uploadTopology(file, session)` runs `parseTopologyDefinitionFile` and `checkTopologyKeys`, then the existing-Data_Hall check, then `checkTopologyReferences` against the named Data_Hall's reported Inventory, and returns one result, changing no Inventory
    - `applyTopology(token, session, actor)` checks the token and the Data_Hall as `applyLayout` does, writes the Audit_Entry first, puts the definition in effect for its Data_Hall, and triggers one immediate refresh of the Cloud_Connection, so normalization merges the new items and records supersessions; a later failure writes the `-failed` entry
    - `exportTopology(connectionId, regionName)` prints every entry of the definition in effect whose kind an enabled declaration declares, superseded entries included
    - `records()`, which calls `collectRecords` of task 10.4 over the running components
    - _Requirements: 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 4.1, 4.2, 4.3, 5.1, 5.10, 5.11, 5.12, 5.13, 5.15, 5.18_
  - [x] 10.4 Implement the records collector
    - `packages/backend/src/administration/records.ts`: the `AdministratorRecord` union and `collectRecords(sources)`, which reads, per Cloud_Connection, the Inventory_Service's `recordedProblems` (with the `topology-entry-superseded` records), the WorldState's `health.unmatched` and `problems.layout`, the stored-Layout problems, and the State_Sync's `recordedProblems`, re-derives nothing, and leaves out `AuditLogProblem`s (design choice 15); the AdministrationService calls it from `records()` (task 10.3)
    - _Requirements: 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13_
  - [x] 10.5 Write property test for credential-free responses
    - `packages/backend/src/administration/administration-service.views.property.test.ts`, over `arbSavedConnection`, serializing the `ConnectionView`, the connection list, the upload and test results, and the records, and searching them for every generated value and ciphertext
    - **Property 6: No response carries a credential value**
    - **Validates: Requirements 1.10**
  - [x] 10.6 Write property test for the Simulated_Adapter ranges
    - `packages/backend/src/administration/administration-service.sim-settings.property.test.ts`, over `arbSimSettings` and simulation counts of the fixture Extension, inside and outside their ranges
    - **Property 7: Simulated_Adapter settings are accepted exactly when in range**
    - **Validates: Requirements 1.12**
  - [x] 10.7 Write property test for delete cleanup
    - `packages/backend/src/administration/administration-service.delete.property.test.ts`, over `arbAdminStoreState` against an in-memory SQLite `Storage` and stub running components
    - **Property 9: Deleting a Cloud_Connection removes exactly its own state**
    - **Validates: Requirements 1.6**
  - [x] 10.8 Write property test for the layout export round trip
    - `packages/backend/test/layout-export.round-trip.property.test.ts`, with hall-model's `arbInventory` and `arbLayout` and `mapLayout` as the oracle
    - **Property 2: Layout export applies back to the same Layout**
    - **Validates: Requirements 3.11, 3.12, 3.20**
  - [x] 10.9 Write property test for the topology export round trip
    - `packages/backend/test/topology-export.round-trip.property.test.ts`, with hall-model's `normalize` as the oracle
    - **Property 4: Topology export applies back to the same Inventory**
    - **Validates: Requirements 5.18, 5.19**
  - [x] 10.10 Write property test for the records collector
    - `packages/backend/src/administration/records.collect.property.test.ts`, with generated problems of every source in `packages/backend/test/support/arb/recorded-problems.ts`
    - **Property 18: Administrator records surface every recorded problem**
    - **Validates: Requirements 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13**
  - [x] 10.11 Write unit tests for the AdministrationService
    - `packages/backend/src/administration/administration-service.test.ts`, with `MemoryAuditOutput`, the fake clock, and the Simulated_Adapter: create, change, and delete persist and reach the running components; a change without a credential keeps it; a configured Cloud_Connection cannot be changed or deleted; `test` by identifier with overrides changes nothing; an authentication slower than 30 seconds reports the timeout; the Audit_Entry precedes every store write, a failed audit write leaves every store as before, and a failure after the write gives the `-failed` entry; an upload reports every error in one result; an apply with an expired or foreign token is not found; applying replaces only the named Data_Hall's definition
    - _Requirements: 1.3, 1.4, 1.5, 1.8, 3.1, 3.17, 3.19, 4.1, 4.2, 4.3, 5.1, 5.10, 5.11_

- [x] 11. Implement the admin HTTP routes
  - [x] 11.1 Implement the routes
    - New `packages/backend/src/administration/routes.ts`: the routes under `/api/admin/` for the connection list, create, change, delete, and test (`manage-cloud-connections`), Layout_Definition upload, apply, and export (`manage-layout-definitions`), Topology_Definition upload, apply, and export (`manage-topology-definitions`), and the records (`view-administrator-records`), each declaring `{ kind: "action", action }` for the access gate (design choice 9)
    - The routes parse the request, call the AdministrationService, and map the result: an upload is a 200 with the result; an out-of-range or invalid create or change is a 400 naming the setting and range; a change or delete of a configured Cloud_Connection is a 409; an apply naming no Data_Hall is a 404 with the identifier and Region name; an expired or unknown token is a 409 asking for a new upload; a failed audit write is a 503; an export is `application/json` with a `Content-Disposition` download name
    - `packages/backend/src/server/http-errors.ts`: the fixed-message bodies of these errors; every admin response carries `cache-control: no-store`, and no request body is logged
    - _Requirements: 1.1, 1.5, 1.8, 1.10, 1.12, 3.1, 3.11, 3.19, 4.2, 5.1, 5.10, 5.18_
  - [x] 11.2 Write unit tests for the routes
    - `packages/backend/src/administration/routes.test.ts` through Fastify's `inject` with `test/support/test-session.ts`: each route answers an Administrator and denies a Member with one `authorization-error` Audit_Entry; the status codes above; `no-store` on every response; the export headers; and no response body holds a credential value
    - _Requirements: 1.8, 1.10, 3.19, 4.2, 5.10_

- [x] 12. Wire administration into the Rackwalk_Backend
  - [x] 12.1 Add the startup steps and the wiring to `createBackend`
    - `packages/backend/src/backend.ts`: open the `SavedConnectionStore` and the `DefinitionStore` over `Storage`, resolve `storage.credentialKey`, build the `SavedSecretResolver` around the base resolver, record every Backend_Configuration identifier in `used_connection_id`, report `connectionIdCollisionFaults` through `startupFaultReport`, and pass the saved Cloud_Connections to `InventoryService.load` with the configured ones
    - Wire the Inventory_Service's `topology(connectionId)` to the `DefinitionStore`, seed each Cloud_Connection's `WorldSettings.layoutDefinitions` with its applied Layout_Definitions, give the State_Sync its `layoutDefinitions` source, build the AdministrationService, and register the routes of task 11.1 through `createServer`'s `routes`
    - `packages/backend/src/main.ts`: pass `PRODUCTION_ADAPTER_CONSTRUCTORS` with `DEFAULT_ADAPTER_CONSTRUCTORS` and `PRODUCTION_CLOUD_SIGN_IN_FLOWS` with the default flows, so a Backend_Configuration can name `aws` and `azure`
    - _Requirements: 1.7, 1.13, 1.17, 2.1, 3.14, 5.12, 5.14_
  - [x] 12.2 Add the credential key to the example Backend_Configuration
    - `packages/backend/config/example.simulated.json`: `storage.credentialKey` as an `env` Secret_Reference, with a comment saying that it holds 32 bytes in base64 and is needed only for saved Cloud_Connections with credentials
    - Update `example-config.test.ts` and `example.smoke.test.ts` so the example still passes `validateConfig` and starts without the variable set
    - _Requirements: 1.9_
  - [x] 12.3 Write the saved Cloud_Connection integration test
    - `packages/backend/test/saved-connections.integration.test.ts` on a started backend through `test/support/signed-in-backend.ts` with an Administrator: a saved row and a configured Cloud_Connection both load and refresh at startup; a create through the routes makes its Data_Halls appear in the `data-hall-list` without waiting for the Refresh_Interval; a change re-retrieves and a Refresh_Interval change replaces the timer; a delete removes the Data_Halls, the stored Layouts, and the definitions; a restart keeps the saved Cloud_Connection and its identifier; a configured identifier equal to a saved one stops startup with the `id-collision` fault naming both
    - _Requirements: 1.3, 1.6, 1.7, 1.17_
  - [x] 12.4 Write the definition apply integration test
    - `packages/backend/test/definition-apply.integration.test.ts`: applying a Layout_Definition delivers one State_Sync update with the new Layout; applying a Topology_Definition with the fixture Extension's entries delivers one update with the added items, and a reported item with an entry's key supersedes it and shows in the records; after a restart both stay in effect
    - _Requirements: 3.13, 3.14, 5.12, 5.13, 5.14, 5.15_
  - [x] 12.5 Write the administration audit integration test
    - `packages/backend/test/admin-audit.integration.test.ts`: each change writes its Accepted Audit_Entry before any store write; with `MemoryAuditOutput` rejecting, each change is a 503 and every store and the Inventory stay as before
    - _Requirements: 4.1, 4.2_
  - [x] 12.6 Write the Production_Adapter read integration test
    - `packages/backend/test/production-adapter-read.integration.test.ts`: through the factory with the mocked AWS and Azure clients, the Inventory holds VMs with their Regions and zones, no Hosts, the mapped status and Power_State, and an incomplete-data record for a refused read that the records route shows
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 2.6, 2.19, 2.20, 2.24, 2.25, 1.18_
  - [x] 12.7 Write the administration smoke test
    - `packages/backend/test/administration.smoke.test.ts`: the factory constructs `aws` and `azure` Production_Adapters with `PRODUCTION_ADAPTER_CONSTRUCTORS` and rejects an unregistered type; every admin route is registered with its Permission_Matrix action, so the gate's `onRoute` check passes at startup
    - _Requirements: 2.1_

- [x] 13. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 14. Implement the admin Overlay_Panels in the client
  - [x] 14.1 Add the admin requests to the transport
    - `packages/client/src/transport/backend-client.ts`: the admin requests over the existing `post`, `put`, and `delete` helpers, typed with the contract's `admin.ts` shapes, with uploads sent as the file text and exports read as text for a download
    - New `packages/client/src/admin/admin-api.ts`: thin functions per route that turn a 400, 404, 409, or 503 body into a message the panels show
    - _Requirements: 1.1, 1.5, 3.1, 3.11, 5.1, 5.18_
  - [x] 14.2 Implement the Cloud_Connection management panel
    - New `packages/client/src/admin/connection-form.ts`: the pure form model (fields per adapter type from design choice 18, the Simulated_Adapter settings with their ranges, the simulation counts of each enabled Extension, the excluded resource types, and the change request built from the changed fields only, so credentials left blank keep the stored ones)
    - New `packages/client/src/admin/ConnectionsPanel.tsx`: the list with each identifier and the credential presence only, create and change forms with the notice that every signed-in User sees everything that the credentials of the Cloud_Connection can read, a test control, delete with confirmation, the authentication result or error, and configured Cloud_Connections shown read-only
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.8, 1.10, 1.16, 1.17, 1.19_
  - [x] 14.3 Implement the Layout_Definition and Topology_Definition file panels
    - New `packages/client/src/admin/DefinitionFilesPanel.tsx`, used once per kind: an upload control that shows every reported error or that the file is valid, an apply control for a valid upload, and an export control per Data_Hall that downloads the file
    - _Requirements: 3.1, 3.11, 3.13, 5.1, 5.11, 5.18_
  - [x] 14.4 Implement the records panel
    - New `packages/client/src/admin/RecordsPanel.tsx`: the records grouped by Cloud_Connection, each with its source, kind, keys, and problem text, rendered generically from the JSON
    - _Requirements: 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13_
  - [x] 14.5 Show the admin panels to Administrators
    - `packages/client/src/app/Shell.tsx`: add the panels of tasks 14.2 to 14.4 among the Overlay_Panels only where `SessionInfo.permittedActions` holds their actions; they take part in the Overlay_Panel focus model of hall-view design choice 10 and announce results in the Screen_Reader_Live_Region
    - Update `bootstrap.test.ts` and `packages/client/test/app.integration.test.ts` where they list the Overlay_Panels, so they pass
    - _Requirements: 1.16_
  - [x] 14.6 Write DOM tests for the admin panels
    - `packages/client/src/admin/ConnectionsPanel.test.ts`, `DefinitionFilesPanel.test.ts`, and `RecordsPanel.test.ts` (`// @vitest-environment happy-dom`): the notice shows on create and change, the list shows identifiers and no credential value, configured Cloud_Connections offer no change or delete, upload errors and the apply control show, records list their fields, results reach the Screen_Reader_Live_Region, and each panel passes an `axe-core` check
    - _Requirements: 1.8, 1.10, 1.16, 1.17, 3.1, 5.1_
  - [x] 14.7 Write unit tests for the form model and the transport
    - `packages/client/src/admin/connection-form.test.ts`: a change request holds only the changed fields, blank credentials are left out, and out-of-range values are flagged with the range
    - `backend-client.test.ts` additions: each admin request uses the right method and path, and error bodies become messages
    - _Requirements: 1.2, 1.3, 1.12_

- [x] 15. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

## Notes

- Every task is required, including every property, unit, DOM, integration, and smoke test. The test support (the arbitraries of tasks 2.4, 3.6, and 7.9, the mocked SDK clients, and the fake authorization server of task 8.1) lives in `packages/backend/test/support/` and never reaches the build output.
- Each property test implements one design property, runs at least 100 fast-check iterations through the shared `vitest.setup.ts`, and is tagged `Feature: administration, Property {number}: {property text}`. A property of one backend source file sits next to it as `<name>.<topic>.property.test.ts`. A property that covers a contract module, both providers, or several modules sits in `packages/backend/test/`, because `@rackwalk/contract` has no `fast-check` dependency and the generators use the backend's registry and fixture Extension.
- Every new dependency is declared in the package that imports it: the AWS and Azure SDKs in the backend `dependencies` (task 7.1). No new devDependency is needed, because the fake authorization server uses `node:http`. No non-test `src/` file imports `vitest`, `fast-check`, `happy-dom`, or `axe-core`, and the pure cores (the parsers and printers, `checkLayoutFile`, `checkTopologyKeys`, `checkTopologyReferences`, the cipher, the mappings, `zoneOrRegion`, `aggregatePermission`, `collectRecords`, and `layoutDefinitionOfDataHall`) import no SDK, `fastify`, or SQLite.
- Task 7.1 adds `@aws-sdk/client-sts`, which the design's dependency list leaves out, because reading with a `roleArn` (design choice 18) needs STS `AssumeRole`.
- The VM Operation entries of task 7.7 and the flows of tasks 8.2 and 8.3 are unit-tested here and wired into the Operation_Service by vm-operations; until then the `operations` arrays stay empty, the Operation features stay out of both Capability_Sets, and a Production_Adapter only reads.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "1.5", "3.1", "3.2", "5.6"] },
    { "id": 1, "tasks": ["1.2", "1.4", "3.3", "5.1", "5.3", "5.7"] },
    { "id": 2, "tasks": ["1.6", "2.1", "3.4", "4.1", "5.2", "5.4"] },
    { "id": 3, "tasks": ["2.2", "3.6", "4.2", "5.5"] },
    { "id": 4, "tasks": ["2.3", "2.4", "3.5", "3.7", "3.8", "5.8"] },
    { "id": 5, "tasks": ["2.5", "2.6", "2.7", "3.9"] },
    { "id": 6, "tasks": ["6"] },
    { "id": 7, "tasks": ["7.1", "7.2", "7.3", "8.1"] },
    { "id": 8, "tasks": ["7.4", "7.5", "8.2"] },
    { "id": 9, "tasks": ["7.6", "7.9"] },
    { "id": 10, "tasks": ["7.7", "7.8"] },
    { "id": 11, "tasks": ["8.3", "7.10", "7.11", "7.12", "7.13", "7.14", "7.15", "7.16", "7.17", "7.18", "7.19"] },
    { "id": 12, "tasks": ["8.4"] },
    { "id": 13, "tasks": ["9"] },
    { "id": 14, "tasks": ["10.1", "10.4"] },
    { "id": 15, "tasks": ["10.2", "10.6", "10.7", "10.10"] },
    { "id": 16, "tasks": ["10.3", "10.8"] },
    { "id": 17, "tasks": ["10.5", "10.9", "10.11", "11.1"] },
    { "id": 18, "tasks": ["11.2", "12.1"] },
    { "id": 19, "tasks": ["12.2", "12.3", "12.4", "12.5", "12.6", "12.7"] },
    { "id": 20, "tasks": ["13"] },
    { "id": 21, "tasks": ["14.1"] },
    { "id": 22, "tasks": ["14.2", "14.3", "14.4"] },
    { "id": 23, "tasks": ["14.5", "14.6", "14.7"] },
    { "id": 24, "tasks": ["15"] }
  ]
}
```
