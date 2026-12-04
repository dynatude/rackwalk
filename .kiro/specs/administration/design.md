# Design Document: administration

## Overview

administration is the fifth Rackwalk spec. It lets Administrators connect Rackwalk to clouds, arrange the Data_Halls, and see the problems that Rackwalk records, and it brings the Production_Adapters for AWS and Azure. It builds on hall-model (the Cloud_Adapter boundary, the Inventory_Service, the Layout_Mapper, the State_Sync, the Extension model, and the `Storage` interface), on hall-view (the Overlay_Panels and the client transport), and on access-and-audit (the Roles and the Permission_Matrix gate, the Cloud_Identity vault, the Cloud_Sign_In machinery, and the Audit_Log).

It adds a new `src/administration/` area and two Production_Adapter areas (`src/adapters/aws/`, `src/adapters/azure/`) to `@rackwalk/backend`, two Cloud_Sign_In flows, Provider_Supports on the Compute_Extension module, new shared parsers/printers and two published JSON schemas in `@rackwalk/contract`, new `Storage` tables, and new Overlay_Panels in `@rackwalk/client`. It changes the existing modules only where administration must reach into them: the `State_Sync` (to re-map with a new applied Layout_Definition and to re-normalize with a new Topology_Definition), the `WorldSettings` (one applied Layout_Definition per Data_Hall in place of one per Cloud_Connection), the `AuditEvent` union (administration's event types), the composition root (`backend.ts`, to load saved Cloud_Connections and wire the AdministrationService), and the `Storage` interface.

This spec is built before vm-operations, which the spec map allows (administration builds on hall-view and access-and-audit, not on vm-operations). The design therefore separates what works now from what takes effect only once vm-operations is built:

- **Works with this spec:** Cloud_Connection management (create, change, delete, test), the Production_Adapters' reads (VMs, status, Power_State, Regions and zones, incomplete-read records), Layout_Definition and Topology_Definition files (upload, apply, export, round trips), showing Administrators the recorded problems, the Audit_Entries of administration's changes, and connecting a Cloud_Identity for a Production_Adapter through its Cloud_Sign_In flow.
- **Designed and unit-tested here, wired in by vm-operations:** the provider side of each VM Operation — the `run` and `checkPermission` of the AWS and Azure `ProviderOperationSupport` entries (contract `extension.ts`) — and the Cloud_Sign_In flows that mint the `CloudCredentials` the Operation_Service uses. administration owns these because Requirements 2.8, 2.10, 2.12, 2.16, 2.17, 2.18, and 2.23 are administration requirements. vm-operations declares the Operations in the Compute_Extension's Operation features and attaches administration's entries to the two Provider_Supports; until it does, the Compute_Extension's Operation features carry no Operation, and the `ProviderSupport.operations` arrays stay empty, so those features are absent from the AWS and Azure Capability_Sets (design choice 13 states the coverage rule). Until vm-operations submits Operations, a Production_Adapter only reads from the provider, and no Operation control is offered.

The design rests on five ideas:

1. **Saved Cloud_Connections go the same path as configured ones.** The Inventory_Service already loads, registers, re-registers, and refreshes a `CloudConnection` whose credentials are `Secret_Reference`s (`inventory-service.ts`). A saved Cloud_Connection is an ordinary `CloudConnection` whose credential references name an encrypted row of a new store, resolved by a `SecretResolver` that administration wraps around the base one. So `InventoryService.register` and `InventoryService.load` carry saved and configured Cloud_Connections through one path, and nothing in the Inventory_Service special-cases a saved one.

2. **A Production_Adapter is one generic `CloudAdapter` driven by the Provider_Supports.** The provider-specific parts sit in a provider *client* (built from the Cloud_Connection's credentials for reads) and in the `ProviderSupport` of each Extension for the adapter type, the Compute_Extension's among them (`providerSupports.aws`, `providerSupports.azure`). `ProductionAdapter` reads the VMs through the Compute_Extension's Provider_Support, forms the `ComputeItems`, runs every other enabled Extension's readers, assembles the `RawInventory`, and classifies provider errors. AWS and Azure differ only in their client and in those Provider_Supports, so `providerCapabilitySet` and `productionAdapterConstructor` (both already in `adapters/provider-support.ts`) give each adapter exactly the Capability_Set its Provider_Supports cover (Req 2, criteria 3, 10, 13).

3. **Pure parsers and printers, validated by Zod, published as JSON schemas.** The Layout_Parser, Layout_Printer, Topology_Parser, and Topology_Printer are pure functions over a Zod schema. `z.toJSONSchema` turns the layout schema into the published "Rackwalk layout schema" and the per-declaration topology schema into the published "Rackwalk topology schema". The round-trip properties (Req 3, criteria 10, 12; Req 5, criteria 17, 19) hold by construction because parse and print are inverse over the schema, and the Layout_Mapper and the Inventory_Service of hall-model do the placement and the merge.

4. **Upload and apply are separate steps; what is in effect is durable.** An upload parses and validates a file and reports the result, changing no Layout and no Inventory (Req 3.1, 5.1). A valid uploaded definition waits in memory with a time-to-live. Applying it is a separate action that writes an Audit_Entry first, puts the definition in effect, persists it, and delivers the change at the next State_Sync update (Req 3.13, 5.15). The definitions in effect survive a restart in SQLite (Req 3.14, 5.14).

5. **Pure cores, impure shells, as in the earlier specs.** The parsers, printers, the status and Power_State mappings, the permission-check aggregation, the credential encryption, and the record aggregation are pure. The provider I/O, the SQLite store, the audit writes, and the HTTP routes are thin shells around them.

### Scope and non-goals

In scope: everything in `requirements.md` Requirements 1 to 5, and the AWS and Azure Production_Adapters' read side and their Cloud_Sign_In and permission-check machinery.

Out of scope here, owned by other specs: the Simulated_Adapter, the Layout_Mapper, the Inventory_Service, and the Extension model (hall-model). administration keeps the `Storage` interface that hall-model defines and adds methods and tables to it (listed under "Backend, contract, and client changes" and "Data Models"); it does not reshape the existing methods. Also out of scope: all rendering and the Hall_Selector and Unavailable_Banner (hall-view); sign-in, the Roles, the Permission_Matrix, the Audit_Log itself, and the Cloud_Identity vault (access-and-audit); every Operation, the Operation_Service, and the use of the permission checks and Cloud_Identity credentials to submit Operations (vm-operations); the 2D Fallback_View (fallback-view); and the Network_Extension and Generic_Extension declarations (network-topology, generic-resources). administration provides the extension points those two Extensions plug into for Topology_Definitions and Production_Adapter reads.

## Architecture

### Component map

```mermaid
flowchart TB
  subgraph Client[Rackwalk_Client]
    ADMINUI[AdminPanel overlays: connections, layout files, topology files, records]
  end

  subgraph Backend[Rackwalk_Backend]
    AR[Admin routes /api/admin/* - gated by Permission_Matrix]
    ADMSVC[AdministrationService]
    SAVED[SavedConnectionStore - SQLite, encrypted credentials]
    DEFS[DefinitionStore - uploaded in memory, applied in SQLite]
    LP[Layout_Parser / Layout_Printer - pure]
    TP[Topology_Parser / Topology_Printer - pure]
    SR[SavedSecretResolver wraps SecretResolver]
    INV[Inventory_Service - hall-model]
    SYN[State_Sync - hall-model]
    SCH[RefreshScheduler - hall-model]
    AUD[AuditLog - access-and-audit]
    REG[Extension_Registry - hall-model]
    subgraph Adapters
      PA[ProductionAdapter - generic]
      AWSC[AwsClient]
      AZC[AzureClient]
      PS[Provider_Supports per Extension, Compute among them]
    end
    FLOWS[AWS + Azure CloudSignInFlows]
    VAULT[CloudIdentityVault - access-and-audit]
  end

  PROV[(AWS / Azure APIs)]
  IDP2[(IAM Identity Center / Microsoft Entra ID)]

  ADMINUI -->|HTTPS + Session cookie| AR --> ADMSVC
  ADMSVC --> SAVED
  ADMSVC --> DEFS
  ADMSVC --> LP
  ADMSVC --> TP
  ADMSVC --> AUD
  ADMSVC --> INV
  ADMSVC --> SYN
  ADMSVC --> SCH
  SAVED --> SR
  SR --> INV
  INV --> PA
  PA --> AWSC --> PROV
  PA --> AZC --> PROV
  PA --> PS
  DEFS --> INV
  DEFS --> SYN
  FLOWS --> IDP2
  FLOWS --> VAULT
  REG --> PA
```

### What administration adds to the existing flows

1. **Startup.** `createBackend` opens the `SavedConnectionStore` and the `DefinitionStore` over `Storage`, builds the `SavedSecretResolver` around the base `SecretResolver`, reads the saved Cloud_Connections, and passes them to `InventoryService.load` together with the Backend_Configuration's Cloud_Connections (Req 1.7). It wires the Inventory_Service's `topology(connectionId)` callback to the `DefinitionStore`, and seeds each Cloud_Connection's initial `WorldState` with the applied Layout_Definitions of its Data_Halls (Req 3.14, 5.14). The AWS and Azure adapter constructors and Cloud_Sign_In flows are passed through `adapterConstructors` and `cloudSignInFlows`, which `backend.ts` already forwards to the factory.

2. **A Cloud_Connection change.** An admin request reaches `AdministrationService`. For a create, change, or delete it writes the Audit_Entry first (Req 4.1), then changes the stores and the running components in this order (design choice 17 lists the new component methods this needs):
   - **Create:** `InventoryService.register` builds the adapter and reads its credentials; the `AdministrationService` seeds an initial `WorldState` and calls `StateSync.addConnection`, loads the Cloud_Connection into the `SearchService`, adds it to the `RefreshScheduler` (a new `addConnection`), and persists the saved row.
   - **Change:** when the change alters the adapter type, the endpoint, the credentials, or a Simulated_Adapter setting, the adapter is rebuilt: `InventoryService.register` replaces the entry (it already replaces a Cloud_Connection with the same identifier), and the `State_Sync` entry is replaced (`removeConnection` then `addConnection`) so the new adapter's Change_Event subscription and read gate take effect; when the change alters the Refresh_Interval, the scheduler's entry is replaced (a new `replaceConnection`). A change that alters only the name re-registers and renames the `WorldState`, and the `data-hall-list` diff carries the rename.
   - **Delete:** `AdministrationService.delete` calls a new `InventoryService.remove`, `StateSync.removeConnection`, and `RefreshScheduler.removeConnection`, drops the Cloud_Connection from the `SearchService`, and removes the saved row and the definitions of design choice 8.

   After a create or change, one refresh runs at once so the Data_Halls appear without waiting (Req 1.3; Dependencies, item 1): the `AdministrationService` calls `InventoryService.tick` and feeds the result to the pipeline, as the scheduler does. hall-model's existing `data-hall-list` diff sends the added, removed, or renamed Data_Halls to every client, and the `HallDataService` memo is dropped through `invalidateConnection` (Dependencies, items 1 and 4).

3. **Applying a Layout_Definition.** `AdministrationService` writes the Audit_Entry, persists the definition as in effect for its Data_Hall, and calls a new `State_Sync.applyDefinitions(connectionId)`, which re-maps the Cloud_Connection's Layout with the new applied definitions and emits one State_Sync update (Req 3.13). No provider read is needed, because the Layout is a pure function of the Inventory already held and the definitions.

4. **Applying a Topology_Definition.** `AdministrationService` writes the Audit_Entry, persists the definition as in effect, and triggers one immediate refresh of the Cloud_Connection. The refresh re-normalizes with the new Topology_Definition items (which the `topology` callback now returns), so the added entities, Components, Links, and memberships, the supersessions (Req 5.13), and the resulting Layout and health reach every client in one State_Sync update (Req 5.15).

### Request and apply flow (Layout_Definition)

```mermaid
sequenceDiagram
  participant C as Rackwalk_Client (Administrator)
  participant R as Admin routes
  participant A as AdministrationService
  participant AU as AuditLog
  participant D as DefinitionStore
  participant S as State_Sync
  C->>R: POST /api/admin/layout-definitions (file)
  R->>A: upload(file)
  A->>A: Layout_Parser: own-content checks, then Data_Hall check
  A-->>C: valid (with a token) or the errors (Req 3.1, 3.2-3.8, 3.18, 3.22-3.24, 3.19)
  C->>R: POST /api/admin/layout-definitions/{token}/apply
  R->>A: apply(token)
  A->>A: the Data_Hall must still exist (Req 3.19)
  A->>AU: write Audit_Entry (Accepted) first (Req 4.1)
  AU-->>A: ok, or failed -> reject, nothing changes (Req 4.2)
  A->>D: put in effect for the Data_Hall, persist (Req 3.14, 3.17)
  A->>S: applyDefinitions(connectionId)
  S-->>C: one State_Sync update with the new Layout (Req 3.13)
  Note over A,AU: a failure after the write -> the -failed event (outcome Failed) (Req 4.3)
```

### Design choices

These numbered choices are the points that `requirements.md` and `decisions.md` left to design. Later specs may cite them as "administration design.md, design choice N"; the numbers are stable.

1. **Saved Cloud_Connections and their credentials live in SQLite, credentials encrypted.** The `SavedConnectionStore` keeps one row per saved Cloud_Connection: the identifier, the name, the adapter type, the endpoint, the Simulated_Adapter settings, the Capability_Set removals, the excluded resource types, the Cloud_Sign_In options, and, for each credential and each Cloud_Sign_In secret, a ciphertext (Req 1.9). The values are encrypted with AES-256-GCM through `node:crypto` under a 32-byte key that the Secret_Reference `storage.credentialKey` names. A plain-text key aborts startup like every plain-text credential (hall-model Req 1.18). No row holds a credential value in clear, and no response holds one (Req 1.10): a response carries each credential only as its presence, never its value or ciphertext. The alternative, a separate secret store, was not taken because the Rackwalk_Backend already owns SQLite and one key suffices at the scale target.

2. **A saved credential is a `Secret_Reference` of a new `saved` form.** `SecretReference` gains a third variant `{ saved: string }`, whose handle names a ciphertext of the `SavedConnectionStore`. A saved `CloudConnection`'s `credentials` and `cloudSignIn.credentials` hold `saved` references, exactly as a configured one holds `env` or `store` references, so the Inventory_Service's `secrets.resolveAll(connection.credentials)` reaches the saved values through the `SavedSecretResolver` without a special case. The `SavedSecretResolver` resolves a `saved` reference by decrypting its row into a `SecretValue` and delegates every `env` and `store` reference to the base `SecretResolver`. An unreadable `storage.credentialKey`, a missing row, or a decryption that fails is a `secret-reference` `CloudConnectionError`, so the Cloud_Connection is marked Unavailable, as hall-model Req 1.23 states for every credential (Req 1.13).

3. **The identifier of a saved Cloud_Connection is a never-reused UUID.** `AdministrationService` draws a version-4 UUID for a new Cloud_Connection, records it in a `used_connection_id` table, and never gives an identifier that the table already holds, so a deleted Cloud_Connection's identifier is never reused (Req 1.17). So that freshness holds against the Backend_Configuration too, startup records every Backend_Configuration Cloud_Connection identifier in `used_connection_id` (an idempotent insert, so a restart adds nothing new). Where a Backend_Configuration identifier equals one a saved row already holds, the two name different Cloud_Connections under one identifier: startup aborts with an `id-collision` fault naming both the configured and the saved Cloud_Connection, so an Administrator resolves it rather than Rackwalk silently merging or shadowing. The identifier is shown in Cloud_Connection management and is the identifier that Layout_Definition and Topology_Definition files name (Req 1.17; Req 3.11; Req 5.2).

4. **Create and change validate against an admin request schema built from the contract's sub-schemas.** The Backend_Configuration's `cloudConnectionConfigSchema` cannot validate an admin request, because its `credentialConfigSchema` turns a bare string into the plain-text-credential marker and drops the value, and an Administrator types credential values. administration defines `adminConnectionRequestSchema` in `@rackwalk/contract`, which reuses `simulatedSettingsConfigSchema` for the Simulated_Adapter settings and the same `capabilityRemovals` and `excludedResourceTypes` sub-schemas as `connectionShape`, but replaces the credential fields with an `adminCredentialsSchema`: `credentials` and `cloudSignIn.credentials` are records of plaintext secret values (over TLS), not Secret_References. So one source still checks the shape and the Simulated_Adapter ranges (Req 1.2, 1.12), while credential values pass through for encryption. `AdministrationService` encrypts each value at once (design choice 1). The simulation counts are checked by the Extension_Registry's count check: `simulationCountFaults` in `extensions/validate-declarations.ts` is private today, so administration exports it (or a thin `checkSimulationCounts` wrapper around it) and reuses it, rather than re-implementing the range check (Req 1.12). A value outside a range is reported with the setting, or the Extension's name and the count's name, and the range (Req 1.12), and no saved Cloud_Connection changes.

5. **Test is an authentication that does not save.** `test` builds a transient `CloudAdapter`, calls `authenticate()`, reports success or the provider error, and discards the adapter, so no saved Cloud_Connection changes (Req 1.5). It takes two forms so that a configured or saved Cloud_Connection, whose stored secrets are Secret_References and not values, can be tested (decisions item 2):
   - **A new Cloud_Connection** (no identifier): the transient adapter is built from the request's plaintext values with a one-shot `CredentialSource` in memory.
   - **An existing Cloud_Connection** (a `connectionId`, with optional unsaved field overrides): `AdministrationService` resolves the credentials server-side — the Inventory_Service already holds the resolved values of a configured or saved Cloud_Connection — and applies any overridden values over them, so no secret travels from the client for a field the Administrator did not change. A configured Cloud_Connection can be tested but not changed or deleted (Req 1.8; decisions item 2).

6. **A valid uploaded definition waits in memory with a time-to-live.** An upload that passes every check returns an opaque token; the `DefinitionStore` keeps the parsed definition under the token for 30 minutes, at most 100 per kind, oldest dropped first, each belonging to the Session that uploaded it. Apply takes the token. Nothing durable changes until apply (Req 3.1, 5.1). The time-to-live and the Session binding keep stale or foreign uploads from being applied; an expired or unknown token at apply is an error that asks the Administrator to upload again.

7. **The definitions in effect are per Data_Hall, durable, and re-mappable.** The `DefinitionStore` holds, per Data_Hall, at most one applied Layout_Definition and at most one applied Topology_Definition, in SQLite, so they survive a restart (Req 3.14, 5.14). Applying one replaces the one in effect for that Data_Hall and keeps the others (Req 3.17, 5.11). `WorldSettings.layoutDefinition` (one per Cloud_Connection, null in hall-model) becomes `layoutDefinitions: readonly LayoutDefinition[]` (one per Data_Hall that has one), and `mapLayout` selects for each Data_Hall the definition that names it; hall-model passes `[]`. The State_Sync gains `applyDefinitions(connectionId)`, a step that swaps the entry's `WorldSettings` for one with the current applied Layout_Definitions and re-maps (Req 3.13). A Topology_Definition change reaches clients through one triggered refresh, because normalization, where supersession is decided (Req 5.13), runs on a full read.

8. **Deleting a Cloud_Connection removes everything that names its Data_Halls.** `AdministrationService.delete` removes the saved row and its encrypted credentials, calls `InventoryService` to drop the Cloud_Connection and `State_Sync.removeConnection`, deletes the stored Layouts of its Data_Halls through `Storage`, and removes from the `DefinitionStore` every uploaded and every in-effect Layout_Definition and Topology_Definition that names one of its Data_Halls (Req 1.6, 4.2 keep-on-reject; decisions items 14, 18, 35). A delete that the Audit_Log write fails keeps everything (Req 4.2).

9. **The admin HTTP routes declare the Permission_Matrix actions.** administration adds routes under `/api/admin/` that declare `{ kind: "action", action }` with the actions `manage-cloud-connections`, `manage-layout-definitions`, `manage-topology-definitions`, and `view-administrator-records`, which access-and-audit already defined in the Permission_Matrix and which its gate already protects (access-and-audit design choice 8; Dependencies item 5). administration adds no Role check of its own; the gate writes the one `authorization-error` Audit_Entry for a denied request.

10. **Superseded by keyless-connections design choice 1: the AWS Cloud_Sign_In is the device authorization grant of IAM Identity Center.** IAM Identity Center refuses a public authorization-code client whose redirect is not on the loopback interface, so the flow below cannot run on a server (keyless-connections bugfix.md, defect 1). keyless-connections design choice 1 registers a public client for the device-code and refresh-token grants without `redirectUris`, starts the device authorization with the `issuerUrl`, sends the popup to the verification URL with the user code filled in, shows the same user code in Rackwalk, and polls `CreateToken`; from the access token on, the role listing, the role choice, `GetRoleCredentials`, Req 2.21, Req 2.22, and renewal are as below. The original choice is kept for reference: **The AWS Cloud_Sign_In is IAM Identity Center's OAuth 2.0 authorization-code flow with PKCE.** This is the Cloud_Sign_In that Req 2.9 requires, in which the User signs in at the provider and enters no provider password, key, or token into Rackwalk. The flow registers a public client with the account's IAM Identity Center instance (`RegisterClient` with `clientType: public`, `grantTypes: [authorization_code, refresh_token]`, the Rackwalk callback in `redirectUris`), sends the popup to the returned authorization endpoint with PKCE (S256) and the Rackwalk pending identifier as `state`, and exchanges the code at the token endpoint for the access and refresh tokens, from which it fetches the roles the User holds for the account; the User picks one where several exist, and the flow uses `GetRoleCredentials` to mint the temporary credentials of that role ([IAM Identity Center OIDC `RegisterClient`](https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/API_RegisterClient.html) documents the public-client authorization-code-with-PKCE grant; content was rephrased for compliance with licensing restrictions). The Cloud_Identity name includes the role (Req 2.21; decisions item 50). No role for the account fails the Cloud_Sign_In with a message (Req 2.22). The refresh token renews the credentials without the User where it is present (access-and-audit vault renewal).

11. **The Azure Cloud_Sign_In is Microsoft Entra ID's authorization-code flow for Azure Resource Manager.** This is the Cloud_Sign_In that Req 2.9 requires, in which the User signs in at the provider and enters no provider password, key, or token into Rackwalk. The flow is the OpenID Connect / OAuth 2.0 authorization-code flow with PKCE against Microsoft Entra ID, requesting delegated access to Azure Resource Manager (`https://management.azure.com/.default`), and mints the User's ARM access and refresh tokens. The one Cloud_Identity reaches every API that a Provider_Support uses that speaks ARM; it does not reach the data-plane APIs of a resource's contents, which administration's Extensions do not touch (decisions item 43).

12. **A Production_Adapter reads with the Cloud_Connection's credentials and submits with the User's.** The provider client for reads is built from the `CredentialSource` of the Cloud_Connection (`adapters/factory.ts`), for read requests only (Req 2.7). A client for an Operation or a permission check is built from the `CloudCredentials` of the requesting User's Cloud_Identity (`ProviderOperationContext.client`), never the Cloud_Connection's (Req 2.8). The Provider_Support never sees a credential; it receives a ready client (contract `ProviderReadContext`, `ProviderOperationContext`). Until vm-operations submits Operations, only the read client is built.

13. **Neither Production_Adapter emits Change_Events; neither exposes Hosts or Host maintenance.** The AWS and Azure registrations set `changeEvents: false`, so `providerCapabilitySet` leaves Change_Events out and `productionAdapterConstructor` checks the adapter offers no `subscribeChangeEvents`; the full refreshes of hall-model keep the Inventory current (Req 2.11). The Compute_Extension's Provider_Supports declare a reader for the VM kind only (Components and Interfaces, "Compute_Extension Provider_Supports"), so they do not cover the `hosts` feature, whose part names the Host kind and the Hosting_Association: neither adapter's Capability_Set includes `hosts`, the Inventory holds no Host and no Hosting_Association, and the Data_Halls hold VM_Racks only (Req 2.4; product Assumption 2). The `host-maintenance` feature needs a change to the coverage rule. `extensions/compute.ts` declares it with no kind and no Operation (`{ id: hostMaintenance, kinds: [], operations: [] }`), and declares the `enter-maintenance` and `exit-maintenance` features and the six VM Operation features the same way until vm-operations assigns their Operations. The rule in `adapters/provider-support.ts` today treats such an empty feature as covered by any Provider_Support of the Extension, so `host-maintenance` would wrongly enter both Capability_Sets and contradict Req 2.3, Req 2.4, and the glossary definition of Maintenance_Mode. Giving `host-maintenance` the Host kind in the declaration is not a fix: `admits()` in `inventory/normalize.ts` lets an item in where any feature of its kind is in the Capability_Set, so a Cloud_Connection whose `capabilityRemovals` removes `hosts` but not `host-maintenance` would still admit Hosts, which changes hall-model's capability removal (hall-model Req 1.12). administration therefore leaves the Compute_Extension declaration and `normalize.ts` unchanged and makes the coverage rule explicit for empty features:
    - The contract `ProviderSupport` (`contract/src/extension.ts`) gains an optional `features?: FeatureId[]`, which lists the empty features that the Provider_Support claims.
    - A feature to which a declaration assigns no kind and no Operation is covered only where the Extension's Provider_Support for the adapter type lists it in `features`, instead of by any Provider_Support. A feature with kinds or Operations is covered by its readers and Operations as before; listing it in `features` changes nothing.
    - The AWS and Azure Compute_Extension Provider_Supports list none of `host-maintenance`, `enter-maintenance`, or `exit-maintenance`, so these features stay out of both Capability_Sets.
    - The six VM Operation features (Power_On..Resume) are empty until vm-operations declares their Operations, so they are also absent from the AWS and Azure Capability_Sets until then, which matches Operations taking effect only once vm-operations is built. After that, the six `run`/`checkPermission` entries of design choice 16 cover them through the existing Operation rule, and `features` stays empty.
    - A later Production_Adapter whose provider exposes Hosts, such as VMware vSphere, claims `host-maintenance` by listing it in `features`.

    The Simulated_Adapter is unaffected: its Capability_Set comes from `simulatedCapabilitySet` in `adapters/simulated/capabilities.ts`, which adds every feature of each enabled Extension that has a simulation definition and does not call `coversFeature` or `providerCapabilitySet`, so it keeps `host-maintenance` and the Operation features, and the client still shows the Maintenance_Mode field for it. No current behavior changes either: no Production_Adapter is registered yet (`DEFAULT_ADAPTER_CONSTRUCTORS` in `adapters/factory.ts` holds `simulated` only), the Compute_Extension has no Provider_Support yet (`providerSupports: {}`), and the fixture Extension declares no empty feature. Property 10 asserts that `hosts`, Change_Events, and every empty feature that the Provider_Support does not list, `host-maintenance` among them, are absent from a Production_Adapter's Capability_Set.

14. **The permission check is Permitted only when every request of the Operation is permitted.** A Provider_Support's `checkPermission` for an Operation returns Permitted only where the provider permits every request the Operation would make on the target, Refused where it refuses one, and the Production_Adapter reports Unknown where no `checkPermission` is given or the provider gives no answer (Req 2.10, 2.23; decisions item 51). On AWS the check is a dry-run of each request (EC2 `DryRun`, which answers `DryRunOperation` for permitted and `UnauthorizedOperation` for refused). On Azure the check reads the caller's permitted actions at the virtual machine's scope ([Azure `Permissions - List For Resource`](https://learn.microsoft.com/en-us/rest/api/authorization/permissions/list-for-resource) returns the `actions` and `notActions` the caller has; content was rephrased for compliance with licensing restrictions) and tests every action the Operation needs against them. These checks change no resource (Req 2; vm-operations Req 6.7).

15. **Records shown to Administrators are the recorded problems, gathered in one place, wrapped in one union.** A `GET /api/admin/records` route (action `view-administrator-records`) returns, per Cloud_Connection, the problems that the running components already hold. They do not all share the contract's `RecordedProblem` shape, so administration defines an `AdministratorRecord` union in the backend that wraps each source type, and a single `records()` collector reads them from their owners without re-deriving any:
   - the Inventory_Service's `recordedProblems` — the Unavailable authentication and Secret_Reference `CloudConnectionError`s, the `incomplete-data` records, and the skipped Components, Links, memberships, and pair relationships, every one a contract `RecordedProblem` (Req 1.11, 1.13, 1.15, 1.18; Req 2.25);
   - the unmatched Health_Signal values of every item, which the Health_Aggregator records as the contract `UnmatchedHealthSignals` problem and the WorldState carries in `health.unmatched` (Req 1.14);
   - the skipped Layout_Definition entries, which the WorldState carries in `problems.layout` as contract `SkippedEntry`/`LayoutEntrySkipped` records, and the unmatched Layout_Definition identifiers as `LayoutIdentifierUnmatched` (Req 3.15, 3.16, 3.25);
   - the superseded Topology_Definition entries. These are **not** a contract `RecordedProblem` today: the Inventory_Service returns them as `superseded: TopologyItem[]` on each `tick` result and they are not kept anywhere after the step. administration adds a new contract `RecordedProblem` member `topology-entry-superseded` (naming the entry key and the Data_Hall) and keeps the superseded entries of the last refresh per Cloud_Connection, so `records()` can serve them (Req 5.13);
   - the stored-Layout problems, which the backend holds as `StoredLayoutProblem` (`storage/storage.ts`), and the State_Sync store problems, which it holds as `StateSyncProblem` (`sync/state-sync.ts`). These are backend problem types, not contract `RecordedProblem`s, so the `AdministratorRecord` union wraps them.

   **Audit-write problems are not shown.** The requirements do not ask for audit-write failures in the Administrator records (Req 1.11, 1.13–1.15, 1.18; Req 3.15, 3.16, 3.25; Req 5.13), and a failed Audit_Log write already rejects the change that caused it (Req 4.2) and is reported there. The `AuditLogProblem` (`audit/audit-log.ts`) is therefore left out of `records()`; it reaches the server log through `onProblem` as before. AdministratorRecords and Property 18 agree with this.

   No field of any `AdministratorRecord` holds a credential value; a `secret-reference` error names its Secret_Reference only. administration collects and serves; it re-derives no problem (decisions item 39).

16. **administration designs the VM Operation entries; vm-operations wires them in.** Requirements 2.8, 2.10, 2.12, 2.16, 2.17, 2.18, and 2.23 state behaviour of the VM Operations at the provider, so administration writes and unit-tests the `run` and `checkPermission` of each AWS and Azure `ProviderOperationSupport` entry for Power_On, Power_Off, Force_Power_Off, Reboot, Suspend, and Resume, and vm-operations attaches them to the Compute_Extension's Operation features once it declares the Operations. The entries cover:
    - **The request identifier (Req 2.12).** `run` returns the provider's request identifier in `ProviderOperationResult.requestId` where the provider returns one (EC2 request id; the Azure async operation id), which the Operation_Service reads.
    - **Force_Power_Off on a Suspended VM (Req 2.16).** The `run` of Force_Power_Off rejects with the error that the provider powers off a suspended VM only after it is resumed, and sends no request to the provider, when the target's Power_State is Suspended.
    - **The Azure two-request Operations (Req 2.17).** Force_Power_Off and Suspend on Azure are two requests (power off without guest shutdown then deallocate; deallocate with hibernation). The `run` sends the second only after the provider completes the first, the Production_Adapter reports the Pending Power_State until the second ends, and `run` returns the provider's error where either request is refused or fails.
    - **Reboot completion (Req 2.18).** The AWS `run` reports Reboot as accepted (AWS reports only acceptance); the Azure `run` reports it as completed when the restart request completes, which the Production_Adapter passes to the Operation_Service (vm-operations Req 5.19).

    Until vm-operations declares these Operations in the features, the `operations` arrays of both Provider_Supports are empty and the Operation features carry no Operation, so they are empty features that neither Provider_Support lists in `features` and they stay out of both Capability_Sets (design choice 13). As soon as vm-operations declares Power_On..Resume, an entry must exist for exactly those Operations in each Provider_Support, or `coversFeature` fails and the Operation feature drops out of the Capability_Set; administration supplies exactly those six entries so coverage holds.

17. **Runtime add, change, and delete of Cloud_Connections need new methods on three components.** hall-model built the Inventory_Service, the State_Sync, and the `RefreshScheduler` for a fixed set of Cloud_Connections loaded at startup; administration adds and removes them while the backend runs ("What administration adds to the existing flows", item 2). The new methods:
    - **`InventoryService.register`** already replaces a Cloud_Connection of the same identifier, so a create and a credential/endpoint/adapter-type change reuse it. administration adds **`InventoryService.remove(connectionId)`**, which drops the entry so `tick` no longer serves it (today the service has no remove).
    - **`StateSync.addConnection`/`removeConnection`** already exist; a create calls `addConnection`, a delete calls `removeConnection`, and a change that rebuilds the adapter calls `removeConnection` then `addConnection` so the new Change_Event subscription and read gate take effect.
    - **`RefreshScheduler`** takes a fixed `connections` list in its constructor and has no add or remove today. administration adds **`addConnection(scheduled)`**, **`removeConnection(connectionId)`**, and **`replaceConnection(scheduled)`** (for a Refresh_Interval change), each starting or cancelling the Cloud_Connection's interval timer without disturbing the others.
    - The **`HallDataService.invalidateConnection`** that hall-model provides drops the memo of a Cloud_Connection whose WorldState was replaced outside a step. A change that alters only the name re-registers and renames the WorldState; the `data-hall-list` diff then carries the rename to clients.

18. **Each adapter type names its own read credentials, Cloud_Sign_In settings, and endpoint, and enumerates its Regions.** Req 1.1 saves "the credentials and the Cloud_Sign_In settings that the adapter type needs"; administration fixes the field names per adapter type, validated by `adminConnectionRequestSchema` (design choice 4):
    - **AWS read credentials** (`credentials`): either an IAM access key (`accessKeyId`, `secretAccessKey`, optional `sessionToken`) or a role to assume (`roleArn`); the `endpoint` is left unset, because the EC2 client derives the endpoint from the Region. **AWS Cloud_Sign_In settings** (`cloudSignIn.options` and `cloudSignIn.credentials`): the IAM Identity Center instance Region and `issuerUrl` (its start URL), the `accountId` of the Cloud_Connection, and the registered public client (design choice 10) — the client secret, where the instance issues one, is a Cloud_Sign_In secret. **Region enumeration:** the AWS reader lists the account's enabled Regions with EC2 `DescribeRegions` and reads VMs per Region, reporting a Region only where it reads at least one entity (Req 2.24) ([EC2 `DescribeRegions`](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeRegions.html) returns the Regions available to the account; content was rephrased for compliance with licensing restrictions).
    - **Azure read credentials** (`credentials`): a service principal — `tenantId`, `clientId`, `clientSecret` — with reader access, and the `subscriptionId`; the `endpoint` defaults to the public ARM endpoint and is set only for a sovereign cloud. **Azure Cloud_Sign_In settings**: the `tenantId` and the `clientId` of the Entra app registration used for the User sign-in (design choice 11), with the app's client secret as a Cloud_Sign_In secret where the registration uses one. **Region enumeration:** the Azure reader lists the subscription's virtual machines across all Regions in one call (ARM `Virtual Machines - List All` with `statusOnly=true` for the run-time status) and groups them by their `location`, reporting a Region only where it reads at least one entity (Req 2.24) ([ARM `Virtual Machines - List All`](https://learn.microsoft.com/en-us/rest/api/compute/virtual-machines/list-all) lists the subscription's virtual machines, with `statusOnly=true` fetching their run-time status; content was rephrased for compliance with licensing restrictions). Operation-related Simulated_Adapter settings are stored and range-checked now, used by vm-operations later.** Req 1.2 saves the Operation_Delay, the Operation_Failure_Percentage, and the Identity_Provider groups permitted to run Operations with a simulated Cloud_Connection, and Req 1.12 range-checks the first two; but `SimSettings` and `simulatedSettingsConfigSchema` carry none of them yet, and the strict schema would reject them. administration adds them to the contract now: `SimSettings` gains `operationDelay` (milliseconds), `operationFailurePercentage`, and `operationPermittedGroups` (group names), and `simulatedSettingsConfigSchema` gains `operationDelaySeconds` with the glossary range 0–600 s, `operationFailurePercentage` with 0–100, and `operationPermittedGroups` as a list of names, each added to `CORE_SETTING_RANGES` where a range applies. administration stores and validates them (Req 1.2, 1.12) but does not read them; vm-operations reads them when it builds the simulated Operation behaviour. Adding them now keeps the Backend_Configuration and the admin request schema one source and avoids a later breaking change to the stored shape.

### Backend, contract, and client changes this spec requires

Listed in one place, as the earlier specs do.

- **Contract.**
  - `connection.ts`: `SecretReference` gains the `{ saved: string }` variant (design choice 2). `SimSettings` gains `operationDelay`, `operationFailurePercentage`, and `operationPermittedGroups` (design choice 19). A compile-time check keeps `CloudConnection` and `CloudConnectionStatus` JSON.
  - `schemas/backend-config.ts`: `simulatedSettingsConfigSchema` gains `operationDelaySeconds` (range 0–600 s), `operationFailurePercentage` (0–100), and `operationPermittedGroups` (a list of Identity_Provider group names), stored and range-checked now though vm-operations uses them (design choice 19); new `storageConfigSchema.credentialKey` (a credential, so a plain-text key is a startup fault) and new `adminConnectionRequestSchema`/`adminCredentialsSchema` for admin create and change requests (design choice 4). `simulationCountFaults` is exported (or wrapped as `checkSimulationCounts`) from `extensions/validate-declarations.ts` for reuse (design choice 4).
  - `records.ts`: a new `RecordedProblem` member `topology-entry-superseded`, naming the superseded entry key and the Data_Hall (design choice 15).
  - `extension.ts`: `ProviderSupport` gains the optional `features?: FeatureId[]`, the features with no kind and no Operation that the Provider_Support claims, and its doc comment states the coverage rule for them (design choice 13).
  - `layout.ts`: the parsed Layout_Definition file is the existing `LayoutDefinition` interface, reused (Components and Interfaces, Layout_Parser); no second `LayoutDefinitionFile` type is added.
  - New `layout-definition-file.ts`: `layoutDefinitionFileSchema` (a strict Zod schema whose output is `LayoutDefinition`), `parseLayoutDefinitionFile`, `printLayoutDefinitionFile`, and `RACKWALK_LAYOUT_SCHEMA = z.toJSONSchema(layoutDefinitionFileSchema)`.
  - New `topology-definition-file.ts`: a function that builds `topologyDefinitionFileSchema` from the enabled `ExtensionDeclaration`s' `topologyEntries`, `parseTopologyDefinitionFile`, `printTopologyDefinitionFile`, and `rackwalkTopologySchema(declarations) = z.toJSONSchema(...)`. The duplicate-key check (Req 5.7) is **not** here, because key derivation lives in the backend (`core/keys.ts`); administration runs it in `AdministrationService` with `entityKey`/`componentKey`/`linkKey`, as it already runs the reference check of Req 5.9 (Components and Interfaces, Topology_Parser).
  - `index.ts` re-exports the new modules.
- **Backend.**
  - New `src/administration/`: `administration-service.ts`, `saved-connection-store.ts`, `definition-store.ts`, `credential-cipher.ts`, `saved-secret-resolver.ts`, `records.ts` (the `AdministratorRecord` union and the collector), `routes.ts`.
  - New `src/adapters/aws/` and `src/adapters/azure/`: `client.ts` (the provider client over the SDK, including Region enumeration of design choice 18), `adapter.ts` is the shared `src/adapters/production-adapter.ts`, `status.ts` and `power-state.ts` (pure mappings), `sign-in-flow.ts`, and the Compute_Extension Provider_Support in `compute-provider.ts` (the VM reader, and the VM Operation `run`/`checkPermission` entries of design choice 16).
  - `extensions/compute.ts`: `providerSupports.aws` and `providerSupports.azure`, each a `ProviderSupport` whose reader reports the VM kind only (design choice 13) and whose `operations` array is empty until vm-operations declares the Operations (design choice 16), and whose `features` lists no feature (design choice 13). The Compute_Extension declaration is unchanged.
  - `adapters/provider-support.ts`: `coversFeature` takes the feature's `id` with its `kinds` and `operations`, and covers a feature with no kind and no Operation only where the Provider_Support lists its `id` in `features` (design choice 13). The file comment's rule "A feature to which a declaration assigns no kind and no Operation is covered by any Provider_Support … and so is `host-maintenance`" is replaced by the new rule, and names `ProviderSupport.features` as the way a Provider_Support claims such a feature.
  - `adapters/provider-support.test.ts`: the `coversFeature` tests add an empty feature that is not covered by a Provider_Support without `features`, and is covered once the Provider_Support lists it; a `features` entry for a feature with kinds or Operations changes nothing. A `providerCapabilitySet` test registers the Compute_Extension with a stub `aws` Provider_Support that reads the VM kind and lists no `features`, and asserts the Capability_Set holds `virtual-machines` and none of `hosts`, `host-maintenance`, `enter-maintenance`, `exit-maintenance`, or the six VM Operation features. The existing expectations stay as they are, because the fixture Extension declares no empty feature.
  - `inventory/inventory-service.ts`: `remove(connectionId)`, and the retained superseded entries of the last refresh for the records collector (design choices 15, 17).
  - `sync/scheduler.ts`: `addConnection`, `removeConnection`, and `replaceConnection` (design choice 17).
  - `sync/world-state.ts` and `sync/state-sync.ts`: `WorldSettings.layoutDefinition` becomes `layoutDefinitions: readonly LayoutDefinition[]` and the new `applyDefinitions` step; `layout/map-layout.ts` selects per Data_Hall.
  - `audit/audit-entry.ts`: administration's success and `-failed` `AuditEventType`s and `AuditEvent` members (design choice 15 of audit / finding below), their `AUDIT_OUTCOME_BY_EVENT` entries (success → Accepted, `-failed` → Failed), their `ACTION_BY_EVENT` entries carrying the change type, the widened `ACTION_BY_EVENT` value type, and the new `data-hall` `AuditTarget` variant.
  - `storage/storage.ts` and `storage/sqlite-storage.ts`: the new tables and the save/load/delete methods; `deleteLayout(dataHallId)`.
  - `config/validate-config.ts`: the plain-text check over `storage.credentialKey`, and the `id-collision` startup fault of design choice 3.
  - `backend.ts`: the startup wiring (open the stores, build the `SavedSecretResolver`, load saved Cloud_Connections, record Backend_Configuration identifiers in `used_connection_id`, seed applied Layout_Definitions), and the admin routes through `createServer`'s `routes`.
  - `package.json`: `@aws-sdk/client-ec2`, `@aws-sdk/client-sso`, `@aws-sdk/client-sso-oidc`, `@azure/arm-compute`, `@azure/arm-resourcehealth`, `@azure/arm-authorization`, and `@azure/identity` in `dependencies`.
- **Client.** New `src/admin/`: the AdminPanel Overlay_Panels for Cloud_Connection management, Layout_Definition import/export, Topology_Definition import/export, and the records view, with the notice of Req 1.16; `app/Shell.tsx` adds the panels (Administrator-only, by `SessionInfo.permittedActions`); `transport/backend-client.ts` gains the admin requests.

## Components and Interfaces

All shared types live in `@rackwalk/contract`; implementations in `@rackwalk/backend` and `@rackwalk/client`. Types are branded as in hall-model.

### Layout_Parser and Layout_Printer (contract, pure)

The parsed Layout_Definition file is the existing contract `LayoutDefinition` (`layout.ts`), reused rather than duplicated: it already has `connectionId`, `regionName`, `options?: Partial<LayoutOptions>`, `rows`, `racks`, and `entries`, which is exactly the on-disk shape, and it is the type the Layout_Mapper reads, so no conversion is needed. `layoutDefinitionFileSchema` is a strict Zod schema whose output is `LayoutDefinition`.

```ts
function parseLayoutDefinitionFile(text: string): LayoutParseResult;
function printLayoutDefinitionFile(def: LayoutDefinition): string;        // conforms to the schema (Req 3.9)

type LayoutParseResult =
  | { ok: true; definition: LayoutDefinition }
  | { ok: false; errors: LayoutFileError[] };               // Req 3.2, 3.3, 3.18, 3.22
```

`parseLayoutDefinitionFile` reads JSON (comments tolerated, through the hall-model JSON reader), validates against `layoutDefinitionFileSchema`, and reports a not-well-formed file with line, column, and reason (Req 3.2), a schema violation with the field path and the rule (Req 3.3), a missing Cloud_Connection identifier or Region name (Req 3.18), and an undeclared Equipment_Kind or Rack_Kind with the field path and the name (Req 3.22). `AdministrationService` runs the remaining file-content checks (criteria 4 to 8, 23, 24) because they need the enabled Extension_Declarations (the Equipment_Kind heights and the Rack_Kinds that hold each Equipment_Kind) and the slot counts in effect; these are the pure functions `checkLayoutFile(definition, registry, options)` in `administration/records.ts`, which return the same `LayoutFileError[]`.

The round-trip property (Req 3.10) holds because `printLayoutDefinitionFile` writes exactly the fields `layoutDefinitionFileSchema` accepts and `parseLayoutDefinitionFile` reads them back; it is tested with declarations of every kind through the fixture Extension.

### Topology_Parser and Topology_Printer (contract, pure)

```ts
function topologyDefinitionFileSchema(declarations: readonly ExtensionDeclarationView[]): ZodType;
function parseTopologyDefinitionFile(text: string, declarations): TopologyParseResult;
function printTopologyDefinitionFile(def: TopologyDefinitionFile): string;
function rackwalkTopologySchema(declarations): JsonSchema;     // z.toJSONSchema (Req 5.16)

type TopologyParseResult =
  | { ok: true; definition: TopologyDefinitionFile }
  | { ok: false; errors: TopologyFileError[] };               // Req 5.3, 5.4, 5.5, 5.6, 5.8
```

The schema is built from the enabled declarations' `topologyEntries`: each entry kind accepts the declared fields with their `valueType`s (contract `TopologyEntryField`), plus the fixed fields of Req 5.2 (identifier, name, Region, Availability_Zone for an entity of an Equipment_Kind; identifier, name, entity identifier for a Component; identifier and two Component identifiers for a Link; Association_Kind, member and Group_Entity identifiers for a membership). `parseTopologyDefinitionFile` reports a not-well-formed file (Req 5.3), a schema or field-declaration violation (Req 5.4), a missing Cloud_Connection identifier or Region (Req 5.5), an entry of an undeclared kind or a kind no declaration lists as a Topology_Definition entry (Req 5.6), and an entity whose Region is not the file's Region (Req 5.8).

Two checks are not in the contract parser, because they need code or data the contract package does not hold:

- **The duplicate-key check (Req 5.7)** needs key derivation, and entities, Components, and Links share one key space derived in the backend (`core/keys.ts`, `entityKey`/`componentKey`/`linkKey` built from `${connectionId}:${providerId}`); the contract has no key derivation. `AdministrationService` runs this check, keying each entry and rejecting the file with the shared key and both field paths where two entries key the same.
- **The reference check (Req 5.9)** needs the reported Inventory of the named Data_Hall, which `AdministrationService` holds.
- **The derived-item check (beside Req 5.9; added by network-topology design choice 23, 2026-12-02).** `checkDerivedReferences(file)` in `administration/records.ts` gives one error for each entry identifier, Component entity identifier, Link Component identifier, membership member, and membership Group_Entity that the contract's `isDerivedProviderId` accepts, at that value's path, naming the entry and the identifier and saying that a Cloud_Adapter derives the item. The upload runs it with the reference check and rejects the file where either gives an error, reporting the errors of both in one result. It names no kind and reads no Inventory.

Both are part of the upload's reported result (Req 5.1), reported in the same response as the parser's own-content errors, not as a later failure (Error Handling, and finding on upload status below). The parser yields `TopologyItem[]` (contract `adapter.ts`) that the Inventory_Service merges. The round trip (Req 5.17) is tested with the fixture Extension's topology entries.

### ProductionAdapter (backend)

```ts
interface ProviderClient {
  authenticate(): Promise<AuthResult>;                       // Req 1.4, 2.2
  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>>; // hall-model Req 8.16, 8.17
  readonly regionsOfRequest: (kind: KindName | undefined) => string | undefined; // for incomplete-read records
}

class ProductionAdapter implements CloudAdapter {
  constructor(input: {
    connection: CloudConnection;
    context: ProductionAdapterContext;                       // capabilitySet, providerSupports, registry, credentials
    client: ProviderClient;                                  // AwsClient or AzureClient
    cloudSignIn: CloudSignInDescriptor;                      // provider
  });
  readonly capabilitySet: CapabilitySet;                     // the one the context gives (Req 2.3)
  authenticate(): Promise<AuthResult>;
  retrieveInventory(): Promise<AdapterResult<RawInventory>>; // Req 2.1-2.6, 2.19, 2.20, 2.24, 2.25
  readOne(key: ItemKey): Promise<AdapterResult<ReadResult>>; // hall-model Req 8.16, 8.17
  readonly cloudSignIn: CloudSignInDescriptor | null;        // the factory overrides this with the flow's
  // Operations are added to CloudAdapter by vm-operations; ProductionAdapter implements them there,
  // calling the ProviderSupport operation entries that administration designs (design choice 16).
}
```

**One VM read path.** The Compute_Extension's Provider_Support reader is the only reader of VMs; `ProviderClient` has no `readComputeEntities`. `retrieveInventory` runs the readers in a fixed order so each receives the right `ProviderReadContext.compute`:
1. The Compute_Extension's reader runs first, with an **empty** `ComputeItems` (the Regions, zones, and entities it needs are what it produces, not what it reads), and builds each VM as a `RawVm`: the Power_State from the provider's power state (Req 2.20, 2.6 Unknown for an unmatched one), the status from the table (Req 2.19), the Region and Availability_Zone (Req 2.5, 2.24), `canSuspend` from whether hibernation is enabled (Req 2.14), and no Hosting_Association (Req 2.4).
2. The adapter forms `ComputeItems` from those VMs and the Regions and zones they carry (Req 2.24).
3. Every other enabled Extension's reader then runs with that `ComputeItems` in its context, folding its `computeRelationships` into the VMs (contract `RawComputeRelationships`).

**`readOne` for any kind.** `ProviderKindReader` has no single-item read, so the adapter reads one item (hall-model Req 8.16, 8.17) by the kind of its key: a VM through the AWS/Azure client's `readOne` (an EC2 `DescribeInstances`/ARM get of the one resource), and an Extension Component or Link by re-reading its entity's kind through the owning Extension's reader and selecting the item, because an Extension item is reported only together with its entity. An item that only a Topology_Definition adds is never read this way (contract `CloudAdapter.readOne`; decisions item 39).

`retrieveInventory` (Req 2):
- Assembles the `RawInventory`: the Regions and Availability_Zones of the reported entities only (Req 2.24, so a Region with only Generic_Resources still gets a Data_Hall; decisions item 57), the entities, Components, Links, and fallback resources, and the `incompleteReads` of Req 2.25.
- Classifies a provider error into `AuthenticationFailure`, `ProviderFailure`, or `RateLimitFailure` (contract `AdapterFailure`). A read that the provider refuses for lack of permission is not a failure: the adapter reports the items it could read, completes the retrieval, and adds an `IncompleteRead` with the kind and, where the refused request reads one Region, the Region (Req 2.25; decisions item 58).

`AwsClient` and `AzureClient` implement `ProviderClient` over the AWS SDK v3 and the Azure SDK. They differ in the APIs (EC2 `DescribeInstances`/`DescribeInstanceStatus`; ARM `VirtualMachines`/Resource Health) and the mappings of `status.ts` and `power-state.ts`, pure functions tested against the provider's documented state names.

### Compute_Extension Provider_Supports (backend)

administration adds to `extensions/compute.ts`:

administration writes the VM reader and the six VM Operation entries for each adapter type; the entries sit in `compute-provider.ts` and vm-operations attaches them to the `operations` arrays when it declares the Operations (design choice 16). Until then the arrays are empty:

```ts
// administration ships readers now and the entry functions now; vm-operations fills `operations`.
const awsCompute: ProviderSupport<AwsClient> = {
  readers: [{ kinds: [COMPUTE_KINDS.vm], read: readAwsVms }],
  operations: [ /* empty until vm-operations declares Power_On..Resume; then exactly those six,
                   each with the run + checkPermission that administration designed (choice 16) */ ],
  // `features` is left out: no empty Compute feature is claimed, so `host-maintenance`,
  // `enter-maintenance`, and `exit-maintenance` stay out of the Capability_Set (choice 13).
};
const azureCompute: ProviderSupport<AzureClient> = {
  readers: [{ kinds: [COMPUTE_KINDS.vm], read: readAzureVms }],
  operations: [ /* same */ ],
};
```

`readers` reporting `[VM]` is what makes `providerCapabilitySet` include the Compute_Extension's `virtual-machines` feature (`coversFeature`), so `retrieveInventory` reports VMs (Req 2.2). The `hosts` feature stays uncovered (no reader reports Host), and the empty `host-maintenance`, `enter-maintenance`, and `exit-maintenance` features stay uncovered because neither Provider_Support lists them in `features`, so the Capability_Set excludes Hosts, the Hosting_Association, and Host maintenance (design choice 13). While vm-operations has not yet declared the Operations, the Compute_Extension's Operation features are empty features that neither Provider_Support lists, so they are absent from both Capability_Sets. The moment vm-operations declares Power_On..Resume, `coversFeature` requires an `operations` entry for exactly each of the six, or the feature drops out of the Capability_Set; administration's six entries per adapter make coverage hold (Req 2.3).

### CloudSignInFlow for AWS and Azure (backend)

Both implement access-and-audit's `CloudSignInFlow` (`auth/cloud-identity/flow.ts`): `descriptor` (`{ method: "provider", displayName }`), `begin`/`callback`/`choose` for the authorization-code flow (design choices 10, 11), and `renew`/`revoke` where the provider offers them. `begin` resolves the Cloud_Sign_In settings through `CloudSignInContext.settings` (never a credential of the read client), sends the popup to the provider, and returns `redirect`; `callback` exchanges the code; `choose` picks the AWS role (Req 2.21). `connected` carries the `CloudCredentials` (ARM tokens, or the AWS role's temporary keys) that vm-operations' Operation_Service and the permission checks use, and the Cloud_Identity name that includes the AWS role (Req 2.21). A Cloud_Sign_In that fails leaves the vault unchanged (access-and-audit Req 3.11). administration registers the flows through `cloudSignInFlows`.

### AdministrationService (backend)

```ts
interface AdministrationService {
  // Cloud_Connection management (Req 1)
  create(req: CreateConnectionRequest, actor: AdminActor): Promise<AdminResult<ConnectionView>>;
  change(id: ConnectionId, req: ChangeConnectionRequest, actor): Promise<AdminResult<ConnectionView>>;
  delete(id: ConnectionId, actor): Promise<AdminResult<void>>;
  test(req: TestConnectionRequest): Promise<{ ok: true } | { ok: false; providerError: string }>;
  connections(): ConnectionView[];                                   // Req 1.7, 1.17 (no credentials)

  // Layout_Definition files (Req 3)
  uploadLayout(file: string, session: SessionKey): UploadResult;
  applyLayout(token: string, session: SessionKey, actor): Promise<AdminResult<void>>;
  exportLayout(id: ConnectionId, regionName: string): string;        // Req 3.11

  // Topology_Definition files (Req 5)
  uploadTopology(file: string, session: SessionKey): Promise<UploadResult>;
  applyTopology(token: string, session: SessionKey, actor): Promise<AdminResult<void>>;
  exportTopology(id: ConnectionId, regionName: string): string;      // Req 5.18

  // Records shown to Administrators (Req 1.11, 1.13-1.15, 1.18, 3.15, 3.16, 3.25, 5.13)
  records(): AdministratorRecords;
}
```

`create`, `change`, `delete`, `applyLayout`, and `applyTopology` write the Audit_Entry first with the outcome Accepted (the success event of Req 4.1), reject when the write fails (Req 4.2), and, when the change fails after the write, write the `-failed` event with the reason (Req 4.3). `change` and `delete` of a Backend_Configuration Cloud_Connection are rejected with the error that the Cloud_Connection is defined in the Backend_Configuration (Req 1.8). The `AdminActor` carries the User identity, Role, and client IP for the Audit_Entry. A `ConnectionView` holds the identifier, the name, the adapter type, the endpoint, the Simulated_Adapter settings, the Capability_Set removals, the excluded resource types, the presence of each credential, and the Cloud_Sign_In options, and no credential value (Req 1.10).

- **The 30-second authentication bound (Req 1.4).** After a save, `create` and `change` authenticate with the provider and report success or the provider error within 30 seconds. `AdministrationService` races the adapter's `authenticate()` against a 30-second timer; when the timer wins, it reports a provider-timeout error ("the provider did not answer within 30 seconds") rather than waiting. The save itself has already persisted, so the Cloud_Connection exists and its next refresh retries; the bound is on the report to the Administrator, not on the retrieval. The same 30-second bound applies to `test` (Req 1.5).
- **A change that omits a credential keeps the stored one (Req 1.3).** `change` takes a partial request: a credential or Cloud_Sign_In secret the Administrator did not re-enter is absent from the request, and `AdministrationService` keeps the stored ciphertext for that field rather than clearing it; only a field present in the request is re-encrypted and replaced. So an Administrator can change the name or the endpoint without re-typing the secrets.

### SavedConnectionStore, DefinitionStore, and the cipher (backend)

`SavedConnectionStore` persists saved Cloud_Connections and their encrypted credentials over `Storage`, and holds the `used_connection_id` set (design choice 3). `credential-cipher.ts` is the pure AES-256-GCM encrypt/decrypt over a 32-byte key, each ciphertext carrying its random 12-byte IV and 16-byte tag; `encrypt` then `decrypt` returns the input (round-trip property). `DefinitionStore` keeps the uploaded (in memory, with the time-to-live of design choice 6) and the applied (in SQLite, per Data_Hall) definitions, and answers the Inventory_Service's `topology(connectionId)` with the `TopologyItem[]` of that Cloud_Connection's applied Topology_Definitions and the State_Sync's `layoutDefinitions(connectionId)` with the applied Layout_Definitions.

### State_Sync change (backend)

`StateSync.applyDefinitions(connectionId)` is a new step kind, `definitions`: it reads the current applied Layout_Definitions from the `DefinitionStore`, builds a new `WorldSettings` with them, and re-maps and recomputes as one step, emitting one update (Req 3.13). It is pure after the store read, like `updateStatus`. A Topology_Definition apply does not use it; it triggers `RefreshScheduler`/`InventoryService.tick` so normalization runs with the new topology (Req 5.15).

### Admin routes (backend)

Under `/api/admin/`, each declaring its Permission_Matrix action (design choice 9), registered through `createServer`'s `routes`. Every response carries `cache-control: no-store`. The routes are thin: they parse the request, call `AdministrationService`, and map the result to a status code and a fixed-message error body (`http-errors.ts`). An upload returns the token and the result; an apply returns 204 or the error; an export returns the file as `application/json` with a `Content-Disposition` download name.

## Data Models

Types below are the shared contract unless noted.

### SecretReference addition (contract)

```ts
type SecretReference =
  | { env: string; store?: never; saved?: never }
  | { store: string; env?: never; saved?: never }
  | { saved: string; env?: never; store?: never };          // a saved, encrypted credential (design choice 2)
```

### Layout_Definition file (contract)

The on-disk shape is the existing contract `LayoutDefinition` (`layout.ts`), reused rather than duplicated (Components and Interfaces, Layout_Parser). For reference, its shape is:

```ts
// contract/src/layout.ts, unchanged by administration:
interface LayoutDefinition {
  connectionId: ConnectionId;                                // the named Data_Hall (Req 3.18)
  regionName: string;
  options?: Partial<LayoutOptions>;                          // Req 3.11; absent values fall back (Req 3.22; hall-model Req 3.29)
  rows: LayoutDefinitionRow[];                               // position, availabilityZone (Req 3.11, 3.20, 3.24)
  racks: LayoutDefinitionRack[];                             // rowPosition, position, rackKind (Req 3.11, 3.22, 3.24)
  entries: LayoutDefinitionEntry[];                          // providerId, equipmentKind, row, rack, firstSlot (Req 3.21)
}
```

`layoutDefinitionFileSchema` parses a file straight to this type, so the Layout_Mapper reads the parsed object with no conversion. The export (`exportLayout`) builds a `LayoutDefinition` from a Data_Hall's current Layout and the options in effect, with every Row and Rack in order and one entry per entity, so the round trip of Req 3.12 holds through the Layout_Mapper.

### Topology_Definition file (contract)

```ts
interface TopologyDefinitionFile {
  connectionId: ConnectionId; regionName: string;            // Req 5.5, 5.8
  entities: TopologyEntityEntry[];                            // kind, identifier, name, region, availabilityZone?, fields
  components: TopologyComponentEntry[];                       // kind, identifier, name, entityId, fields
  links: TopologyLinkEntry[];                                 // kind, identifier, [componentId, componentId], fields
  memberships: TopologyMembershipEntry[];                     // associationKind, memberId, groupEntityId
}
```

`toTopologyItems(file)` yields the contract `TopologyItem[]` the Inventory_Service merges (`adapter.ts`). The export (`exportTopology`) writes every entry of the Topology_Definition in effect whose kind an enabled declaration declares, superseded entries included (Req 5.18), so the round trip of Req 5.19 holds through normalization.

### Audit_Entry additions (backend)

`audit-entry.ts` takes each event's Audit_Outcome from the fixed table `AUDIT_OUTCOME_BY_EVENT`, and access-and-audit already models a failure as its own event type (`sign-in-failed` → Failed). administration follows that pattern rather than adding an `outcome` field that overrides the table: each change type has a success event and a `-failed` event.

```ts
type AdminAuditEventType =
  | "cloud-connection-created"       | "cloud-connection-create-failed"
  | "cloud-connection-changed"       | "cloud-connection-change-failed"
  | "cloud-connection-deleted"       | "cloud-connection-delete-failed"
  | "layout-definition-applied"      | "layout-definition-apply-failed"
  | "topology-definition-applied"    | "topology-definition-apply-failed";
```

- **Outcome.** `AUDIT_OUTCOME_BY_EVENT` maps each success event to `Accepted` (the entry written before the change, Req 4.1) and each `-failed` event to `Failed` (the second entry of Req 4.3, which carries the reason). No event overrides the table.
- **Action is the change type (Req 4.1).** The entry's action is the change type, not the Permission_Matrix action: `create-cloud-connection`, `change-cloud-connection`, `delete-cloud-connection`, `apply-layout-definition`, `apply-topology-definition`. Today `ACTION_BY_EVENT` has the value type `"sign-in" | "sign-out" | "end-session" | RackwalkAction`; administration widens it to also allow these five change-type strings (`ACTION_BY_EVENT`'s value type becomes `"sign-in" | "sign-out" | "end-session" | AdminChangeAction | RackwalkAction`), and a success and its `-failed` event map to the same action string, so Req 4.3's "same action and target" holds without the access-and-audit rule changing. The Permission_Matrix action that the gate checks (`manage-cloud-connections`, `manage-layout-definitions`, `manage-topology-definitions`) stays with the route, not the Audit_Entry.
- **Target.** `AuditTarget` gains a `data-hall` variant; administration adds it:
  ```ts
  type AuditTarget =
    | { type: "cloud-connection"; id: ConnectionId; name: string }
    | { type: "data-hall"; id: DataHallId; connectionId: ConnectionId; regionName: string }  // new (Req 4.1)
    | { type: "route"; path: string; params: Record<string, string> };
  ```
  The three connection events carry the `cloud-connection` target; the two apply events carry the `data-hall` target, which holds the DataHallId and, for readability, the Cloud_Connection identifier and the Region name.
- No field is of a secret type; the compile-time `IsJson<AuditEvent>` and `IsJson<AuditEntry>` checks keep it so.

### AdministratorRecords (backend)

The records come from sources with different shapes (contract `RecordedProblem`s, the backend's `StoredLayoutProblem` and `StateSyncProblem`), so administration defines an `AdministratorRecord` union that wraps each, and groups them per Cloud_Connection (design choice 15):

```ts
// backend, administration/records.ts:
type AdministratorRecord =
  | { source: "inventory"; problem: RecordedProblem }        // includes the new topology-entry-superseded (Req 5.13)
  | { source: "health"; problem: UnmatchedHealthSignals }    // Req 1.14
  | { source: "layout"; problem: LayoutEntrySkipped | LayoutIdentifierUnmatched }  // Req 3.15, 3.16, 3.25
  | { source: "stored-layout"; problem: StoredLayoutProblem }     // backend type
  | { source: "state-sync"; problem: StateSyncProblem };          // backend type

interface AdministratorRecords {
  byConnection: { connectionId: ConnectionId; connectionName: string; records: AdministratorRecord[] }[];
}
```

The collector reads each source from its owner: the Inventory_Service's `recordedProblems` (which already returns contract `RecordedProblem`s, with the retained superseded entries added as `topology-entry-superseded`), the WorldState's `health.unmatched` and `problems.layout`, the backend's `StoredLayoutProblem`s, and the State_Sync's `recordedProblems`. **Audit-write problems (`AuditLogProblem`) are not included**, because the requirements do not ask for them and a failed audit write already rejects its change (Req 4.2); they reach the server log through `onProblem` (design choice 15). No field holds a credential value; a `secret-reference` error names its Secret_Reference only.

### SQLite tables (backend)

```sql
CREATE TABLE IF NOT EXISTS saved_connection (
  id TEXT PRIMARY KEY, connection_json TEXT NOT NULL, schema_version INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS saved_credential (
  connection_id TEXT NOT NULL, setting TEXT NOT NULL, scope TEXT NOT NULL, -- 'credential' | 'cloud-sign-in'
  iv BLOB NOT NULL, tag BLOB NOT NULL, ciphertext BLOB NOT NULL,
  PRIMARY KEY (connection_id, scope, setting));
CREATE TABLE IF NOT EXISTS used_connection_id (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS applied_layout_definition (
  data_hall_id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, definition_json TEXT NOT NULL, schema_version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS applied_topology_definition (
  data_hall_id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, definition_json TEXT NOT NULL, schema_version INTEGER NOT NULL);
```

`connection_json` holds a `ConnectionView` (no credential value); the credential presence is derived from `saved_credential`. A row whose schema version or JSON this build cannot use reads as not found with a problem, as the `stored_layout` rows do, so a restart never crashes on a stored row.

### Backend_Configuration addition (contract)

```jsonc
{ "storage": { "sqlitePath": "rackwalk.sqlite",
               "credentialKey": { "secretRef": { "env": "RACKWALK_CREDENTIAL_KEY" } } } }   // 32 bytes, base64; design choice 1
```

`storage.credentialKey` is a `credentialConfigSchema` value, so a plain-text key is a `plain-text-credential` startup fault. It is required only where a saved Cloud_Connection has a credential; `AdministrationService.create` reports a clear error where it is absent.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

administration's testable core is pure: the Layout_Parser/Printer, the Topology_Parser/Printer, the credential cipher, the credential-exclusion projection, the Simulated_Adapter range validation, the identifier allocator, the delete cleanup over the stores, the provider status and Power_State mappings, the RawInventory assembly, the refused-read partition, the permission-check aggregation, the record aggregation, and the Audit_Entry builder. These are tested directly with fast-check. The provider I/O, the SQLite store, the audit writes, the HTTP routes, and the apply-to-client delivery are covered by the example, integration, and smoke tests in the Testing Strategy.

### Property 1: Layout_Definition file round trip (parse then print then parse)

*For all* valid Layout_Definition files over any set of enabled Extension_Declarations, with entries of any declared Equipment_Kind and listed Racks of any declared Rack_Kind, parsing then printing then parsing produces an equivalent `LayoutDefinition`, and the printed file conforms to the published Rackwalk layout schema.

**Validates: Requirements 3.9, 3.10, 3.21**

### Property 2: Layout export applies back to the same Layout

*For all* Data_Halls, Inventories (with entities of any declared kind), Previous_Layouts, layout options, and enabled Extension_Declarations, applying the Layout_Definition exported from a Data_Hall to the same Data_Hall with the same Inventory and the same enabled Extension_Declarations produces a Layout identical to the Data_Hall's Layout at export time.

**Validates: Requirements 3.11, 3.12, 3.20**

### Property 3: Topology_Definition file round trip (parse then print then parse)

*For all* valid Topology_Definition files over any set of enabled Extension_Declarations, with entries of every declared Topology_Definition entry kind, parsing then printing then parsing produces an equivalent `TopologyDefinitionFile`, and the printed file conforms to the published Rackwalk topology schema.

**Validates: Requirements 5.2, 5.16, 5.17**

### Property 4: Topology export applies back to the same Inventory

*For all* Data_Halls, reported Inventories, and Topology_Definitions in effect, applying the Topology_Definition exported from a Data_Hall to the same Data_Hall with the same reported Inventory and the same enabled Extension_Declarations produces an Inventory identical to the Data_Hall's Inventory at export time, including the superseded entries that the export keeps.

**Validates: Requirements 5.18, 5.19**

### Property 5: Credential encryption round trip

*For all* credential values and 32-byte keys, decrypting the ciphertext of a value under the key that encrypted it returns the exact value; the stored ciphertext never equals the plaintext; and decrypting under any other key, or after any change to the ciphertext, IV, or tag, fails rather than returning a wrong value.

**Validates: Requirements 1.9**

### Property 6: No response carries a credential value

*For all* saved Cloud_Connections with arbitrary credential and Cloud_Sign_In secret values, every object that an admin route builds for the Rackwalk_Client — the `ConnectionView`, the connection list, and every other admin response — is JSON that contains none of those credential values and no ciphertext, and names each credential only by its presence.

**Validates: Requirements 1.10**

### Property 7: Simulated_Adapter settings are accepted exactly when in range

*For all* Simulated_Adapter settings and simulation counts in a create or change request, the request is accepted exactly when every value lies within its allowed range; a rejected request names the offending setting, or the Extension's name and the count's name, with its allowed range, and leaves every saved Cloud_Connection as before the request.

**Validates: Requirements 1.12**

### Property 8: Every Cloud_Connection identifier is fresh and stable

*For all* sequences of creates and deletes, the identifier of each created Cloud_Connection differs from every identifier that any Cloud_Connection — saved, deleted, or defined in the Backend_Configuration — has ever held, and a change of a saved Cloud_Connection keeps its identifier.

**Validates: Requirements 1.17**

### Property 9: Deleting a Cloud_Connection removes exactly its own state

*For all* sets of saved Cloud_Connections, uploaded and applied Layout_Definitions and Topology_Definitions, and stored Layouts, deleting one Cloud_Connection leaves no saved row, encrypted credential, stored Layout, uploaded definition, or in-effect definition that names it or any of its Data_Halls, and leaves every such item of every other Cloud_Connection unchanged.

**Validates: Requirements 1.6**

### Property 10: Production_Adapter reports no Host, no Hosting_Association, and no Host maintenance

*For all* mocked provider instance sets and enabled Extension sets, the `RawInventory` that a Production_Adapter assembles holds no entity of the Host kind and no `pairAssociations.Hosting_Association` on any VM, and its Capability_Set excludes the `hosts` feature, Change_Events, and every feature to which an enabled declaration assigns no kind and no Operation and that the declaring Extension's Provider_Support for the adapter type does not list in `features`: with the AWS and Azure Compute_Extension Provider_Supports, `host-maintenance`, `enter-maintenance`, `exit-maintenance`, and, until vm-operations declares their Operations, the six VM Operation features. An empty feature that the Provider_Support lists in `features` is included, unless the Cloud_Connection removes it.

**Validates: Requirements 2.3, 2.4, 2.11**

### Property 11: Availability_Zone defaulting

*For all* provider instances, the Availability_Zone that the Production_Adapter reports is the provider's zone of the instance where it has one, and otherwise one Availability_Zone named after the instance's Region.

**Validates: Requirements 2.5**

### Property 12: Power_State mapping is total and follows the table

*For all* provider power-state values, the Production_Adapter maps the value to exactly one Power_State following the table: Running, Stopped, Suspended (for a hibernated VM), or Pending for the listed states, and Unknown for every value that matches none of them.

**Validates: Requirements 2.6, 2.15, 2.20**

### Property 13: Status mapping follows the table

*For all* provider status inputs, the Production_Adapter maps the input to exactly one of ok, warning, or fault following the table for its provider (impaired or customer-independent unavailability to fault, a scheduled event or degraded availability to warning, everything else, including an undetermined status, to ok).

**Validates: Requirements 2.19**

### Property 14: A VM is suspendable exactly when hibernation is enabled

*For all* provider instances, the Production_Adapter reports the VM as a VM that can be suspended exactly when the provider reports hibernation as enabled for it.

**Validates: Requirements 2.14**

### Property 15: Reported Regions and zones are exactly those of the entities

*For all* entity sets that a Production_Adapter reports, the `RawInventory`'s Regions are exactly the distinct Regions of the reported entities and its Availability_Zones are exactly the distinct zones of the reported entities, with no Region and no zone that holds no entity.

**Validates: Requirements 2.24**

### Property 16: A refused read leaves out only its kind and records the gap

*For all* sets of readable and refused kinds, the Inventory that a Production_Adapter assembles holds every item of every readable kind, no item that only a refused request would give, and completes without a failure, and the report carries exactly one incomplete-data record per refused kind, naming the kind and, where the refused request reads one Region, that Region.

**Validates: Requirements 2.25**

### Property 17: The permission check is Permitted only when every request is permitted

*For all* sets of per-request permission answers for one Operation on one target, the aggregate Operation_Permission is Permitted exactly when every request is permitted, Refused when at least one request is refused, and Unknown when no request is refused and at least one gives no answer or no check is made.

**Validates: Requirements 2.10, 2.23**

### Property 18: Administrator records surface every recorded problem

*For all* sets of recorded problems across the Cloud_Connections — authentication and Secret_Reference errors, incomplete-data records, skipped Components, Links, memberships, and pair relationships, unmatched Health_Signal values, skipped and unmatched Layout_Definition entries, superseded Topology_Definition entries, and stored-Layout problems — the records that administration serves to Administrators hold exactly those problems, each with its keys and problem text and no credential value, grouped by Cloud_Connection.

**Validates: Requirements 1.11, 1.13, 1.14, 1.15, 1.18, 3.15, 3.16, 3.25, 5.13**

### Property 19: The Audit_Entry of an administration change records the action, target, and outcome

*For all* administration change events, the builder produces an Audit_Entry whose action is the change type and whose target is the affected Cloud_Connection or the named Data_Hall; a success event (created, changed, deleted, applied) yields the outcome Accepted, and the matching `-failed` event yields the outcome Failed with the reason and the same action and target as its success event. Every entry carries the User identity, Role, client IP, and timestamp, and its serialized line is one line of JSON holding no credential value.

**Validates: Requirements 4.1, 4.3**

## Error Handling

Errors fall into startup faults that stop the process, admin-request faults reported to the Administrator, and runtime faults the backend absorbs.

### Startup faults (abort and report)

Through the existing `validateConfig` and `startupFaultReport` (`config/validate-config.ts`, `backend.ts`), each a non-zero exit with a secret-free message:

- `storage.credentialKey` given as plain text — a `plain-text-credential` fault, as for every credential (design choice 1).
- The AWS or Azure adapter module not compiled into the build while a Cloud_Connection names its type — the existing `unregistered-adapter-type` fault of `adapters/factory.ts`.
- A Backend_Configuration Cloud_Connection identifier that equals one a saved row holds — an `id-collision` fault naming both, so an Administrator resolves the clash rather than Rackwalk merging or shadowing them (design choice 3).
- A stored row of the `SavedConnectionStore` or `DefinitionStore` whose schema version or JSON this build cannot use is not a startup fault: it reads as not found with a `stored-...-unreadable` problem reported through `onProblem` and kept for administration, so a restart never crashes on a stored row, and the Administrator re-saves or re-applies.

`storage.credentialKey` unreadable at startup is not a startup fault by itself: a saved Cloud_Connection whose credential needs it is marked Unavailable with a `secret-reference` error (runtime, below), so the other Cloud_Connections start.

### Admin-request faults (reject, report to the Administrator)

Every admin request that cannot proceed is answered with a fixed-message HTTP error (`http-errors.ts`) and leaves every store unchanged:

- A create or change with a Simulated_Adapter value or simulation count out of range (Req 1.12), a duplicate or missing field (schema), or an undeclared kind in a Layout_Definition (Req 3.22): a 400 whose body names the setting, count, field path, or kind and the allowed range or rule.
- A change or delete of a Backend_Configuration Cloud_Connection (Req 1.8): a 409 with the fixed message that the Cloud_Connection is defined in the Backend_Configuration.
- An **upload** is a validation request, not a change (Req 3.1, 5.1), so every check that the upload performs is reported in **one 200 result** that reports the file as valid (with a token) or lists the errors. That result holds: the file-content errors (Req 3.2 to 3.8, 3.18, 3.22 to 3.24; Req 5.3 to 5.8); the no-existing-Data_Hall error (Req 3.19, 5.10); and, for a Topology_Definition, the duplicate-key error (Req 5.7) and the reference error (Req 5.9, naming the entry and the missing identifier). The file-not-JSON and schema errors name the place without quoting the file, as the config loader does (`load-config.ts`).
- An **apply** naming no existing Data_Hall (the Data_Hall was deleted after upload; Req 3.19, 5.10): a 404 with the Cloud_Connection identifier and the Region name. The 404 is for apply only; an upload reports the same condition in its 200 result.
- An apply with an expired or unknown token, or a token of another Session (design choice 6): a 409 that asks the Administrator to upload the file again.
- An apply whose Audit_Log write fails (Req 4.2): a 503 with the fixed message that the Audit_Log could not record the change; nothing changes.

A test that the provider refuses reports the provider error, not a Rackwalk error, and saves nothing (Req 1.5).

### Runtime faults (absorb, record, keep serving)

- **A saved credential that cannot be read or decrypted.** An unreadable `storage.credentialKey`, a missing `saved_credential` row, or a decryption that fails is a `secret-reference` `CloudConnectionError`; the Inventory_Service marks the Cloud_Connection Unavailable and retries once per Refresh_Interval, as for every credential (hall-model Req 1.23, 1.24; Req 1.13). The error names the Secret_Reference, never a value.
- **A provider read that fails.** An authentication error marks the Cloud_Connection Unavailable; a provider error or a rate-limit response is a failed read that the scheduler retries (hall-model Req 6.1, 6.2). A read that the provider refuses for lack of permission is not a failure: the Production_Adapter reports the rest and records the incompleteness (Req 2.25; design choice 15).
- **An administration change that fails after its Audit_Entry.** A second Audit_Entry with the outcome Failed and the reason is written (Req 4.3); the change's effect, if any partial, is rolled back so the stores stay consistent.
- **A provider SDK call that throws.** Caught at the adapter boundary and turned into a `ProviderFailure` without the thrown message, which could hold anything (as the Inventory_Service does for a rejecting adapter).

### Secret handling

Saved credentials are encrypted at rest (design choice 1), held in memory only as `SecretValue`/`CloudCredentials` (which print redacted), used for reads or Operations only, and never written to a log, an error, an Audit_Entry, or a client response. A request body that carries plaintext secrets is validated and encrypted at once and never logged (the server logs no request body).

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run` (never watch mode), Biome for lint, `tsc --noEmit` for types. The pure core makes the properties above executable; the impure shell (provider SDKs, SQLite, audit output, HTTP, sockets) is covered by example, integration, and smoke tests.

### Property-based tests

Each correctness property is implemented by a single property-based test, at least 100 iterations, tagged `Feature: administration, Property {number}: {property text}`. The tests exercise the pure core directly. Shared fast-check generators live in `@rackwalk/backend` test support (`test/support/arb/`) and reuse the fixture Extension so that every declared kind, Equipment_Kind, Rack_Kind, Component_Kind, Link_Kind, Association_Kind, and Topology_Definition entry kind appears:

- `arbLayoutDefinitionFile` and `arbTopologyDefinitionFile` — valid files over a generated set of enabled declarations, for Properties 1, 3; `arbInventory` and `arbLayout` (from hall-model's support) feed Properties 2 and 4 through `mapLayout` and `normalize` as model oracles.
- `arbCredentialValue` and `arbKey` — for Property 5 (the cipher round trip), including wrong keys and tampered ciphertext.
- `arbSavedConnection` with arbitrary credential values — for Property 6 (no response holds a value): the test asserts the serialized response contains none of the generated values.
- `arbSimSettings` with in-range and out-of-range values — for Property 7, reusing hall-model's range tables.
- `arbCreateDeleteSequence` — for Property 8 (fresh identifiers) and Property 9 (delete cleanup), run against in-memory stores.
- `arbProviderInstances` with and without zones, hibernation, and arbitrary power-state and status strings — for Properties 10 to 15, against the pure mappings and the RawInventory assembly with a mocked `ProviderClient`.
- `arbReadOutcomes` (readable and refused kinds) — for Property 16.
- `arbPermissionAnswers` (permitted, refused, no-answer per request) — for Property 17.
- `arbRecordedProblems` — for Property 18 (record aggregation completeness).
- `arbAdminAuditEvent` — for Property 19 (the Audit_Entry builder), reusing access-and-audit's audit-event support.

Model-based oracles: Property 2 uses the hall-model Layout_Mapper as the oracle (apply the export, compare to the original Layout); Property 4 uses hall-model `normalize` (apply the export's items, compare to the original Inventory); Property 5 uses encrypt/decrypt inverse composition.

### Unit and example tests

For specific behaviours that do not vary meaningfully with input: the Cloud_Connection CRUD persistence (Req 1.1 to 1.3, 1.19), the change that omits a credential keeping the stored one (Req 1.3), the Backend_Configuration-connection rejection of change and delete and the test of a Backend_Configuration or saved Cloud_Connection by id with overrides (Req 1.5, 1.8; design choice 5), the test-does-not-save path and its 30-second bound (Req 1.4, 1.5), each parser error condition with its message shape (Req 3.2 to 3.8, 3.18, 3.22 to 3.24; Req 5.3 to 5.9), the per-Data_Hall replacement of an applied definition (Req 3.17, 5.11), the published-schema generation (`z.toJSONSchema`), the Capability_Set content of each provider — `virtual-machines` present; `hosts`, `host-maintenance`, `enter-maintenance`, `exit-maintenance`, the six VM Operation features (until vm-operations declares their Operations), and Change_Events absent (Req 2.3, 2.4, 2.11; design choice 13), the Cloud_Identity name including the AWS role (Req 2.21), and the audit-write-failure rejection (Req 4.2) and the `-failed` entry (Req 4.3). The VM Operation entries that administration designs (design choice 16) are unit-tested against mocked AWS and Azure clients: Force_Power_Off on a Suspended VM rejects with no request (Req 2.16), the Azure two-request Operations send the second only after the first and report Pending until it ends (Req 2.17), Reboot reports accepted on AWS and completed on Azure (Req 2.18), and `run` returns the provider's request identifier (Req 2.12).

### Integration tests (few, representative)

- **Saved Cloud_Connection end to end:** start the backend with a saved row and a Backend_Configuration Cloud_Connection, assert both are loaded and refreshed (Req 1.7); create one at runtime and assert `StateSync.addConnection`, the scheduler add, and the immediate refresh make its Data_Halls appear (Req 1.3; design choice 17); change one and assert the re-retrieval, including a change of the Refresh_Interval that replaces the scheduler entry (Req 1.3); delete one and assert the `InventoryService.remove`, the scheduler and State_Sync removal, the store cleanup (Req 1.6), and the Data_Hall-list update (Dependencies item 1); and start with a Backend_Configuration identifier equal to a saved one and assert the `id-collision` startup fault names both (design choice 3).
- **Production_Adapter read with a mocked SDK client:** retrieve the Inventory from a mocked AWS and a mocked Azure client, assert VMs with Regions and zones, no Hosts, the status and Power_State mappings, and an incomplete-read record for a refused read (Req 2.1 to 2.6, 2.19, 2.20, 2.24, 2.25).
- **Cloud_Sign_In flow with a fake provider:** run the AWS and Azure flows against an in-process fake authorization server, assert the redirect with PKCE, the role choice (Req 2.21), the no-role failure (Req 2.22), and that the connected `CloudCredentials` carry no value into any client response.
- **Apply delivers at the next update:** apply a Layout_Definition and assert one State_Sync update carries the new Layout (Req 3.13); apply a Topology_Definition and assert one update carries the added items and supersessions (Req 5.13, 5.15); restart and assert both stay in effect (Req 3.14, 5.14).
- **Audit ordering:** assert the Accepted entry precedes every store write and a failing audit output rejects the change with no store change (Req 4.1, 4.2).

### Smoke tests

- The factory constructs an `aws` and an `azure` Production_Adapter for the respective adapter types and rejects an unregistered type (Req 2.1).
- The admin routes are all registered with their Permission_Matrix actions, so the access gate's `onRoute` check passes at startup (design choice 9).

### Client tests

The AdminPanel overlays (Cloud_Connection management, Layout and Topology import/export, records) are covered by Preact component tests: the create/change panel shows the notice of Req 1.16, the connection list shows the identifier (Req 1.17) and no credential value (Req 1.10), the import panels show upload errors and the apply control, and the records view lists the recorded problems. Property-based testing does not apply to the overlay rendering; snapshot and example tests cover it, as hall-view does.

### Why not property-based everywhere

CRUD persistence, provider I/O, the Cloud_Sign_In flows, timing and delivery, the published-schema generation, and the overlay rendering do not vary meaningfully with generated input or exercise external services, so they are covered by example, integration, and smoke tests. Running them 100+ times would add cost without finding more faults. The parsers, printers, mappings, cipher, validation, allocator, aggregations, and the Audit_Entry builder do vary with input and are property-tested.
