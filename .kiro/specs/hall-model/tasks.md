# Implementation Plan: hall-model

## Overview

This plan builds the hall-model backend in TypeScript, in a new npm workspace with two packages: `@rackwalk/contract` (shared types, Zod schemas, and wire messages, with no I/O) and `@rackwalk/backend` (the Node service). The pure core comes first and is tested with fast-check before any I/O code: keys and the Extension_Registry, Inventory normalization, the Layout_Mapper, the Health_Aggregator, the State_Sync reducers, and the Simulated_Adapter. The I/O shell follows: SQLite storage, Backend_Configuration loading with Secret_Reference resolution, the Inventory_Service, the State_Sync scheduler and WebSocket transport, the hall data endpoints, and the Search_Service. The plan ends with an example Backend_Configuration that runs the Simulated_Adapter and a run-once benchmark for Requirement 7.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`). `npm run build` runs before `npm run typecheck` and `npm test`, because both use the build output of the workspace packages that a package imports. No task starts Vitest in watch mode, `tsc --watch`, or `node --watch`.

## Tasks

- [x] 1. Set up the npm workspace and the two packages
  - [x] 1.1 Create the root workspace files
    - Create `package.json` with `"private": true`, `"workspaces": ["packages/*"]`, `"type": "module"`, `engines.node` for the Node 26 line, the root scripts `build` = `tsc -b`, `typecheck` = `npm run typecheck --workspaces --if-present`, `test` = `vitest run`, and `lint` = `biome check`, and the dev dependencies that the root files and scripts use: `typescript`, `@biomejs/biome` 2, `vitest` 4, and `fast-check` 4
    - The `workspaces` field is the whole workspace definition, so the repository has no other workspace file
    - Create `tsconfig.json` as the solution file, with `"files": []` and a project reference to each package (`packages/contract` and `packages/backend`, which tasks 1.2 and 1.3 create), so that `tsc -b` builds every package in project-reference order
    - Create `tsconfig.base.json` with `strict`, `erasableSyntaxOnly`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax` (type-only imports), NodeNext module resolution, and `composite` builds
    - Create `biome.json` (Biome 2 formatter and linter) that leaves out `spikes/`, `dist/`, and `node_modules/` and turns on `noUndeclaredDependencies` (`"linter": { "rules": { "correctness": { "noUndeclaredDependencies": "error" } } }`); the rule checks each import against the closest `package.json`, so each package declares every package that its files import
    - Create the root `vitest.config.ts`, whose `test.projects` runs every package under `packages/` as a Vitest 4 project, and a shared setup file that sets the fast-check 4 global `numRuns` to at least 100
    - _Requirements: none directly; this is the tooling of `rackwalk-tech.md` that every later task uses_
  - [x] 1.2 Create the `@rackwalk/contract` package
    - Create `packages/contract/package.json` (runtime dependency `zod` 4 only, `exports` pointing at `dist/`, scripts `build` = `tsc -b`, `typecheck` = `tsc --noEmit -p tsconfig.typecheck.json`, `test` = `vitest run`), a `tsconfig.json` that extends the base, a `tsconfig.typecheck.json` that extends the base with `composite` off and `noEmit` on and includes `src/` with its test files, which the build leaves out, and an empty `src/index.ts`
    - Revised on 2026-11-26: `typecheck` was `tsc --noEmit` over the files of the build, which left the test files of both packages unchecked
    - The package holds types, Zod schemas, and wire messages, performs no I/O, and depends on no other workspace package
    - _Requirements: none directly; later contract tasks fill it_
  - [x] 1.3 Create the `@rackwalk/backend` package
    - Create `packages/backend/package.json` with the dependencies `"@rackwalk/contract": "*"` (the local package's version satisfies `*`, so npm links the local package instead of fetching it from the registry), `fastify` 5, `@fastify/websocket`, `better-sqlite3`, `zod` 4, and `pure-rand`, and the dev dependencies `vitest` 4, `fast-check` 4, `ws` 8 (the test client), and the matching type packages; scripts `build`, `typecheck`, and `test` as in the contract package
    - Create a `tsconfig.json` with a project reference to the contract package and `src/` as the only build input, so code under `test/` and `bench/` never reaches the build output, and a `tsconfig.typecheck.json` that includes `src/`, `test/`, and `bench/` with the Node.js types, so that `npm run typecheck` checks that code too
    - Create `test/support/` for test-only code and one sanity test that imports `@rackwalk/contract`
    - Run `npm install`, `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, and fix every failure
    - `npm install` writes `package-lock.json`, which is committed with the workspace files and not listed in `.gitignore`, so that `npm ci` installs exactly what it records
    - _Requirements: none directly; later backend tasks fill it_

- [x] 2. Define the shared contract in `@rackwalk/contract`
  - [x] 2.1 Define the key, Inventory, health, Layout, and recorded-problem types
    - `src/keys.ts`: a `Brand` helper and the branded `ConnectionId`, `EntityKey`, `ComponentKey`, `LinkKey`, `ItemKey`, `DataHallId`, `RowId`, `RackId`, `KindName`, and `HealthRuleId`
    - `src/inventory.ts`: `Inventory`, `Region`, `AvailabilityZone`, `Entity`, the typed views `VM` and `Host` with `VmFields` and `HostFields`, `Component`, `Link`, `HealthSignal`, `FieldValue`, `FieldValues`, `PowerState`, `HealthStatus`, and `STATUS_SIGNAL` as the design's Data Models section gives them (design choice 14); `COMPUTE_KINDS` with the kind names of the Compute_Extension; and the pure helpers `isVm`, `isHost`, and `hostKeyOf`
    - The Inventory holds one `entities` list for Hosts, VMs, and Extension entities, in which any kind may be missing (design choice 15); group memberships are carried per member in `groupEntities` and, on every entity and Component, `pairAssociations`: for each pair Association_Kind that the item holds, the keys of the related Hall_Items, with an Equipment item given by the key of its entity; the Hosting_Association of the Compute_Extension is the VM's `pairAssociations.Hosting_Association`
    - Revised on 2026-11-26 from separate `hosts`, `vms`, and `extensionEntities` lists and a VM `hostKey` to the shape above; `src/inventory.test.ts` covers the kind names of the Compute_Extension and the helpers; revised again on 2026-11-26 from `BUILT_IN_KINDS` to `COMPUTE_KINDS` (design choice 16)
    - `src/health.ts`: `HealthState`, `SEVERITY_ORDER`, and `HealthReason`
    - `src/layout.ts`: `Layout`, `DataHall`, `Row`, `Rack`, and `EquipmentPlacement`, and a `LayoutDefinition` input type for one Data_Hall (Cloud_Connection identifier and Region name) whose entries name an entity identifier, the Equipment_Kind, a Row, a Rack, and a first Rack_Slot, with optional values of Host_Slots_Per_Rack, VM_Slots_Per_Rack, Racks_Per_Row, and the slot count of each Rack_Kind of the other Extensions
    - `src/records.ts`: the problems recorded for Administrators (skipped Layout_Definition entries and unmatched identifiers, skipped Components, Links, and memberships, skipped pair relationships with their Association_Kind, items skipped for a repeated provider identifier, unmatched Health_Signal values, data that a Cloud_Adapter recorded as incomplete (added on 2026-11-26; design choice 17), and Cloud_Connection errors), each with the keys concerned and a problem text that never holds a credential value
    - Times are integer epoch milliseconds; export every module from `src/index.ts`
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.9, 2.10, 3.15, 3.16, 3.17, 3.31, 4.1, 4.10, 4.11, 9.12, 9.15, 9.16, 9.20, 9.24, 9.32_
  - [x] 2.2 Define the Extension_Declaration, Extension module, and Provider_Support types
    - `src/extension.ts`: `ExtensionDeclaration` with its entity kind, Equipment_Kind, Rack_Kind, Component_Kind, Link_Kind, and Association_Kind declarations; fields with a label, a display mark, and a search-field mark; default Health_Rules that name condition functions; settings with ranges and defaults; Operations; Capability_Set features with their kinds and Operations; Topology_Definition entries; and the optional fallback kind, simulation definition, and View_Layer
    - Put the row placement (`rows-without-availability-zone`, the default, or `rows-of-availability-zones`) and the no-data opt-out on the Equipment_Kind declaration (design choice 10), the Rack position (`first`, `middle`, or `last`; absent means last) on the Rack_Kind declaration, and the declared related Health_Signal inputs on the Component_Kind, Link_Kind, and entity kind declarations
    - Declare each Association_Kind either as a membership in a group entity (`membershipGroupEntityKind` and `memberKinds`) or as a pair Association_Kind with `holderKinds` and `otherEndKinds`, the kinds allowed at the holder end and at the other end, the Capability_Set feature that it belongs to, and the optional `atMostOneOtherEnd` (design choice 14)
    - `SimulationDefinition`: count settings with ranges and defaults, the Health_Signal values of Degraded and Critical faults per kind, a generator that receives the simulated `compute` items (the Regions, the Availability_Zones, and the Hosts and VMs of the Compute_Extension) and a seeded random-source interface (the backend implements it with `pure-rand`), and the data change of each declared Operation, which vm-operations runs
    - The raw entity shape `RawEntity`, used for Hosts, VMs, and Extension entities alike; `ComputeItems` with the Hosts and VMs as one `entities` list of `ComputeEntity`; `RawComputeRelationships`, through which the code of another Extension reports the memberships and pair relationships of Hosts and VMs; and the item's `fields` in the input of a Health_Rule condition, which the Compute_Extension's rule for a Stopped VM reads (design choice 14)
    - Revised on 2026-11-26 from `RawExtensionEntity`, `CoreHost`, `CoreVm`, and `RawCoreMembership` to the shapes above, and again on 2026-11-26 from `CoreItems`, `CoreEntity`, `RawCoreRelationships`, and the Rack positions `before` and `after` to the names above (design choice 16)
    - `ExtensionModule` (the declaration, its condition functions, its simulation generator, and one `ProviderSupport` per Production_Adapter type), `ProviderSupport` (how each kind is read, how each Operation is carried out, and an optional permission check), and `ExtensionDeclarationPublic` holding the parts that Requirement 8, criterion 23 lists
    - _Requirements: 1.26, 1.27, 3.27, 3.28, 3.32, 3.33, 4.17, 4.18, 4.19, 4.20, 4.21, 4.22, 8.23, 9.1, 9.21, 9.22, 9.25, 9.28, 9.29, 9.32_
  - [x] 2.3 Define the Cloud_Adapter and Cloud_Connection contract
    - `src/adapter.ts`: the design's `CloudAdapter` interface (`capabilitySet`, `authenticate`, `retrieveInventory`, `readOne`, optional `subscribeChangeEvents`, `cloudSignIn`); `RawInventory` with one `entities` list for Hosts, VMs, and Extension entities, built through the typed raw views `RawHost` and `RawVm` for the kinds of the Compute_Extension (design choice 14; revised on 2026-11-26 from separate `hosts`, `vms`, and `extensionEntities` lists and a VM `hostProviderId`), memberships carried per member, the fallback-kind resources with their provider type, and `incompleteReads`, the records that the Cloud_Adapter makes for Administrators where data of the read is or may be incomplete (added on 2026-11-26; design choice 17); `ChangeEvent` (the item, its new values or its removal, and a provider timestamp or sequence number); `ReadResult` (the current state with its Association_Kind relationships, or not-found); and results that tell authentication errors, provider errors, and rate-limit responses with an optional retry period apart
    - `src/capability.ts`: `CapabilitySet`, the feature `change-events`, which no Extension declares, and `COMPUTE_FEATURES`, the feature identifiers of the Compute_Extension: `virtual-machines`, `hosts`, `host-maintenance`, and one for each of its Operations (Power_On, Power_Off, Force_Power_Off, Reboot, Suspend, Resume, Enter_Maintenance, Exit_Maintenance); revised on 2026-11-26 from one list of core features (design choice 16)
    - `src/connection.ts`: `CloudConnection`, `SecretReference`, and `CloudConnectionStatus` as the design's Data Models section gives them
    - _Requirements: 1.2, 1.12, 1.13, 2.1, 5.2, 5.3, 6.2, 8.7, 8.16, 8.17, 9.9, 9.31_
  - [x] 2.4 Define the wire contract served to Rackwalk_Clients
    - `src/wire.ts`: `DataHallSummary`, the Data_Hall list response with `ExtensionDeclarationPublic[]`, `LayoutAndState`, `AssociationRel`, `HallChange`, and `SearchRecord`, and constants for the HTTP routes and the WebSocket path
    - `LayoutAndState` carries one `entities` list for the Hosts, VMs, and Extension entities of the Data_Hall (design choice 14)
    - The `associations` of `LayoutAndState` and the `associations.added` and `associations.removed` of each `hall` part hold relationships of pair Association_Kinds only, the Hosting_Associations among them, each an `AssociationRel` with the Association_Kind and the keys of both ends, the holder's key first and an Equipment item given by its entity's key; entity and Component records leave out `pairAssociations`, so each relationship travels once, and memberships travel per member in `groupEntities`; a VM without a Hosting_Association entry has no Host reported (8.3)
    - Export the pure helper `hostKeyIn(associations, vmKey)`, which returns the key of the Host in the Hosting_Association entry that has the VM's key at the holder end, or undefined where there is none (8.3); wire records carry no `pairAssociations`, so `hostKeyOf` returns undefined for every VM record of the wire, and its doc comment in `src/inventory.ts` is to say that it reads records of the normalized Inventory only
    - Define `StateSyncUpdate` as the Cloud_Connection identifier and a list of `StateSyncPart`s (`data-hall-list`, `hall`, and `critical-equipment`, as the design's wire contract gives them), so that the changes of one full refresh or one grouping window of a Cloud_Connection travel in one update even when the Cloud_Connection has several Data_Halls
    - Define the client-to-server message that reports the open Data_Halls, with a Zod schema that the server uses to validate it
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.8, 8.9, 8.10, 8.11, 8.12, 8.13, 8.14, 8.15, 8.19, 8.20, 8.21, 8.22, 8.24, 9.32_
  - [x] 2.5 Define the Backend_Configuration Zod schema
    - `src/schemas/backend-config.ts`: Cloud_Connections (identifier, name, adapter type, endpoint, credentials, Simulated_Adapter settings, Capability_Set removals, and excluded resource types, empty by default), Refresh_Interval, Host_Slots_Per_Rack, VM_Slots_Per_Rack, Racks_Per_Row, configured Health_Rules, enabled Extensions, Extension settings, Extension Rack_Kind slot counts, the server host and port, and the SQLite file path
    - Give each core setting its glossary range and default (Refresh_Interval 5 to 300 s, default 30; Host_Slots_Per_Rack 1 to 48, default 20; VM_Slots_Per_Rack 1 to 48, default 40; Racks_Per_Row 1 to 50, default 20; Migration_Rate and Fault_Rate 0 to 1,000 per minute; Fault_Duration 1 to 86,400 s; Read_Failure_Percentage 0 to 100; Rate_Limit_Rate 0 to 60 per minute; Authentication_Failure_Period start 0 to 86,400 s and length 1 to 86,400 s), with issue messages that name the setting and its range
    - Accept a credential as a `{ "secretRef": { "env": ... } }` or `{ "secretRef": { "store": ... } }` object or as a bare string, and leave identifier and name optional in the schema, so that the loader can report a plain-text credential, a missing name, or a missing identifier by name or position; no issue message echoes a credential value
    - Model a configured Health_Rule as an identifier, the kinds it applies to (design choice 9), all-of conditions on named input Health_Signals, and the resulting Health_State; keep the Extension sections as records that the Extension_Registry checks against the declarations
    - Simulated_Adapter settings: the seed, the hide-Hosts setting, the counts of Regions per Cloud_Connection, Availability_Zones per Region, and Hosts and VMs per Availability_Zone, the rates and periods above, and the simulation counts of each Extension; each count of Regions, Availability_Zones, Hosts, and VMs is a whole number from 0 with no upper bound, because the shared glossary gives it no range, so a simulated Cloud_Connection can have no Host and no VM (design choice 15)
    - _Requirements: 1.17, 1.18, 1.19, 1.21, 1.22, 1.29, 1.30, 4.12, 9.2, 9.7, 9.25, 9.31_

- [x] 3. Implement keys and the Extension_Registry with declaration validation
  - [x] 3.1 Implement key derivation
    - `packages/backend/src/core/keys.ts`: pure functions that derive `EntityKey`, `ComponentKey`, and `LinkKey` as `${connectionId}:${providerId}` and `DataHallId` as `${connectionId}:${regionName}`, percent-encoding `%` as `%25` and `:` as `%3A` inside the Cloud_Connection identifier, so that the first unencoded `:` separates the two parts and two different pairs never give the same key or the same `DataHallId`
    - Leave the provider identifier and the Region name unencoded, because a provider identifier may contain `:`, as AWS ARNs do
    - Derive `RowId` and `RackId` deterministically from the Data_Hall and the position at which the Row or Rack was created, so they stay stable in stored Layouts
    - _Requirements: 2.7_
  - [x] 3.2 Write property test for key derivation
    - **Property 7: Key uniqueness and stability**
    - **Validates: Requirements 2.7**
  - [x] 3.3 Define the Compute_Extension module
    - `src/extensions/compute.ts`: an `ExtensionModule` named Compute, enabled by default, whose declaration holds the kinds Host, VM, Host_Server, VM_Server (height 1), Host_Rack, VM_Rack, and Hosting_Association, named by the contract's `COMPUTE_KINDS`, with the Rack position `middle` and the declared slot counts 20 and 40 for Host_Rack and VM_Rack, in place of which the Backend_Configuration sets Host_Slots_Per_Rack and VM_Slots_Per_Rack (design choice 16)
    - Declare the fields of Host and VM as `HostFields` and `VmFields` give them, with labels and no search-field mark (Requirement 8, criterion 15 searches Hosts and VMs by name and identifier), and the Health_Signal `status` of both (design choice 14)
    - Declare the Hosting_Association as a pair Association_Kind with VM_Server as its holder kind, Host_Server as its other-end kind, `atMostOneOtherEnd`, and the feature `hosts`; declare the features of the contract's `COMPUTE_FEATURES`, with VM under `virtual-machines` and Host and the Hosting_Association under `hosts`, so that a Cloud_Adapter exposes Hosts exactly when its Capability_Set includes `hosts`; the Operation features list no Operation until vm-operations declares the Operations
    - Declare the default Health_Rules of Hosts and VMs in this order: status fault gives Critical, warning gives Degraded, ok gives Healthy, then a Stopped VM with no fault gives Healthy, whose condition reads `powerState` from the condition input's `fields`
    - Give the declaration a simulation definition with no counts and with the fault values of `status` for Host and VM (warning for Degraded, fault for Critical), and the module a generator that returns no items, because the Simulated_Adapter generates the Hosts and VMs itself (task 10.1)
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.9, 3.3, 3.36, 4.3, 4.23, 9.33_
  - [x] 3.4 Implement the declaration validator
    - `src/extensions/validate-declarations.ts`: a pure function over the enabled declarations and the configured slot counts, settings, and simulation counts that returns either the validated set or every startup fault it found
    - Check for: kind names repeated across all kinds of the enabled declarations (9.3); references to undeclared Equipment_Kinds, Rack_Kinds, Component_Kinds, Link_Kinds, or Association_Kinds, including in declared Health_Signal inputs (9.4); an Equipment_Kind and a Rack_Kind that disagree about holding each other (9.5); declared or configured slot counts outside 1 to 48 (9.6, 9.7); an Equipment_Kind taller than the in-effect slot count of every Rack_Kind that holds it, after configured values apply (9.8); a Rack position other than first, middle, or last (9.23); Extension settings and simulation counts outside their declared ranges (9.26, 1.28); more than one fallback kind among the enabled declarations (9.30); and a membership Association_Kind (one declared as membership in a group entity) named among the Health_Signal inputs of a Component_Kind or an entity kind, reported with the Extension, the kind, and the Association_Kind (9.37; decisions.md item 78); `src/extensions/validate-declarations.test.ts` checks this fault with the fixture Extension
    - Each fault message names the Extension, the kinds, and the value or the allowed range, and never holds a configuration secret
    - _Requirements: 1.28, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.23, 9.26, 9.30, 9.37_
  - [x] 3.5 Write the test-only fixture Extension
    - `packages/backend/test/support/fixture-extension.ts`: an `ExtensionModule` for tests and the benchmark only; it is never listed in `src/extensions/modules.ts` and never reaches the build output
    - Declare at least: an entity kind whose Equipment_Kind has height 2 and sits in a Rack_Kind that stands first in a Row; a fallback entity kind whose Equipment_Kind declares the no-data opt-out and sits in a second Rack_Kind with no stated position, using the `rows-of-availability-zones` placement; a rear Component_Kind on Host_Server and on the fixture Equipment that counts toward its Equipment and declares the no-data opt-out; a front Component_Kind on VM_Server that does not count; a Link_Kind between rear Components; a membership Association_Kind with its group entity kind and member kinds; a pair Association_Kind, Fixture_Dependency, with its Capability_Set feature, whose holder kinds are Fixture_Appliance_Unit, the Compute_Extension's VM_Server (every entity carries `pairAssociations`, design choice 14), and Fixture_Interface, and whose other-end kinds are both fixture Equipment_Kinds, Host_Server, VM_Server, and Fixture_Port, so that a Host's Fixture_Ports can be related to the Fixture_Interfaces of the Host's own VMs, which Req 4.6 and 4.18 leave out of the Host's inputs; display and search-field marks; one setting with a range and a default that a default Health_Rule names; and one disruptive Operation with a validity table, a pending value, and a feature
    - Declare derived health inputs: the Link_Kind Fixture_Cable takes the signals of its connected Components (4.17); the rear Component_Kind Fixture_Port takes the signals of the Hall_Items that Fixture_Cables and Fixture_Dependency relate to it (4.18); the entity kind Fixture_Appliance, with height-2 Equipment, takes the signals of its Fixture_Ports and of the Hall_Items that Fixture_Cables and Fixture_Dependency relate to them (4.19); and the group entity kind Fixture_Segment takes the signals of its members (4.20)
    - The membership Association_Kind Fixture_Segment_Membership is the Health_Signal input of no Component_Kind and no entity kind, because Req 9.37 stops startup for such an input (decisions.md item 78); revised on 2026-11-27 from inputs through the membership Association_Kind
    - Add a simulation definition whose count ranges reach the Introduction's scale target in one Data_Hall (20,500 Extension Equipment items, 4,000 entities without Equipment, 130,000 Components, 25,000 Links, and 500,000 memberships), with Degraded and Critical fault values, fallback-kind resources that carry provider types, relationships of its pair Association_Kind on the `pairAssociations` of the holders it generates and, for VM_Server holders, in `computeRelationships`, drawn from the seeded random source, and the data change of its Operation; add a fake `ProviderSupport` that covers only some of its features
    - _Requirements: 3.24, 3.27, 3.32, 3.33, 4.6, 4.17, 4.18, 4.19, 4.20, 4.21, 4.22, 9.21, 9.22, 9.25, 9.27, 9.28, 9.29, 9.32, 9.37_
  - [x] 3.6 Write fast-check arbitraries for Extension_Declarations
    - `test/support/arb/declarations.ts`: `arbExtensionDeclarations`, which builds valid declaration sets (random kind names, heights, slot counts, positions, placements, settings, and at most one fallback kind) and invalid sets that each inject one labeled fault: a kind name repeated within a declaration or across declarations, an undeclared reference, an Equipment_Kind and Rack_Kind that disagree, a declared or configured slot count outside 1 to 48, too-tall Equipment, a bad Rack position, a setting or simulation count out of range, or a second fallback kind
    - _Requirements: 1.28, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.23, 9.26, 9.30_
  - [x] 3.7 Write property test for declaration validation
    - **Property 30: Extension_Declaration validation error conditions**
    - Uses the arbitraries of task 3.6 and checks that each injected fault aborts with a message naming the Extension and the kinds or values, and that every valid set passes
    - **Validates: Requirements 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.23, 9.26, 9.30**
    - Does not cover Requirement 9.37: Property 30 in the design does not list it, and the arbitraries of task 3.6 inject no membership health input; the unit test named in task 3.4 checks it
  - [x] 3.8 Implement the Extension_Registry
    - `src/extensions/registry.ts`: build the design's `ExtensionRegistry` from the compiled modules and the Backend_Configuration: load the declaration of each enabled Extension, where an Extension that the Backend_Configuration does not mention is enabled exactly when its declaration states `enabledByDefault` (9.33), abort startup with the name of any enabled Extension that no compiled module provides, run the validator, and resolve cross-references into `ResolvedDeclaration`s
    - `rackKindSlots`: the configured slot count of each Extension Rack_Kind, else the declared count; read each Extension setting, else its declared default, and bind the values into that Extension's default Health_Rules (`healthRulesFor`)
    - Expose `kind`, `fallbackKind`, the kinds and Operations of each Capability_Set feature, and `publicParts`, which projects each enabled Extension to `ExtensionDeclarationPublic` without code references, Provider_Supports, or simulation definitions
    - `src/extensions/modules.ts`: the list of compiled Extension modules, which holds the Compute_Extension module of task 3.3 in this spec; network-topology and generic-resources add theirs
    - _Requirements: 3.29, 4.13, 8.23, 9.1, 9.2, 9.9, 9.22, 9.25, 9.27, 9.29, 9.30, 9.33_
  - [x] 3.9 Write unit tests for the Extension_Registry
    - With the fixture Extension: the default Health_Rules of an enabled Extension join the defaults (4.13); a configured slot count or setting wins over the declared one and the declared default applies where none is set (9.2, 9.25); a default Health_Rule receives the bound setting value (9.27); `publicParts` holds exactly the parts of Requirement 8, criterion 23 and no functions (8.23); a disabled Extension contributes no kind
    - _Requirements: 4.13, 8.23, 9.1, 9.2, 9.25, 9.27_

- [x] 4. Implement Inventory normalization and structure validation
  - [x] 4.1 Implement `normalize`
    - `src/inventory/normalize.ts`: a pure function from a `RawInventory`, a list of Topology_Definition items (empty until administration supplies them), the registry, the Capability_Set, the Cloud_Connection identifier, and the receipt time to an `Inventory` plus the recorded problems
    - Key every Host, VM, Extension entity, Component, and Link with the key functions of task 3.1 (2.7); every entity, of every kind, goes through the same code path, and Hosts and VMs report the Health_Signal `status` among their Health_Signals (2.9; design choice 14); stamp every Health_Signal with the receipt time (2.9); keep only the kinds that enabled declarations declare, so that no Host and no VM is kept while the Compute_Extension is disabled (9.11, 9.34) and, for a kind whose feature is missing from the Capability_Set, only Topology_Definition items (9.10); let a reported item supersede a Topology_Definition item with the same key
    - Add to the reported Regions and Availability_Zones the Region of every kept entity and the Availability_Zone of every kept entity that belongs to one, Topology_Definition entities included, each once, so that a Region whose entities are all Extension entities gets a Data_Hall; an Inventory without Hosts or VMs is valid (2.10; design choice 15)
    - Skip and record, with the key and the problem: each item whose provider identifier repeats one already in the Cloud_Connection's Inventory, apart from a Topology_Definition item that a reported item supersedes, so that a key never names two items (2.7); each Component without exactly one entity whose Equipment_Kind its Component_Kind lists (9.13, 9.15); each Link that names a missing or wrong-kind Component, connects a Component to itself, or connects Components of two Data_Halls, including a Link whose Component was skipped (9.14, 9.16); and each membership whose member kind, group entity, or group entity kind is wrong (9.24)
    - Key each related provider identifier in the `pairAssociations` of each holder. Skip and record, with the Association_Kind, the keys of both Hall_Items, and the problem, each pair relationship whose holder is not of a holder kind that the Association_Kind allows, whose other end is missing from the Cloud_Connection's Inventory (including an other end that normalization skipped), or whose other end is not of a kind that the Association_Kind allows at that end; keep a relationship whose other end lies in another Data_Hall of the same Cloud_Connection (9.32); the Hosting_Association goes through the same checks
    - Where a holder reports more than one relationship of an `atMostOneOtherEnd` Association_Kind, such as a VM that names two Hosts, skip and record all of them with the reason `more-than-one-other-end` (9.32; design choice 14), so that no VM keeps more than one Hosting_Association
    - Record each entry of the `RawInventory`'s `incompleteReads` as an `incomplete-data` problem with the Cloud_Connection identifier and, where the entry names them, the kind and the Region; these problems replace those of the normalization before, and the retrieval does not fail (design choice 17; administration Requirement 1, criterion 18)
    - _Requirements: 2.3, 2.7, 2.9, 2.10, 9.10, 9.11, 9.13, 9.14, 9.15, 9.16, 9.24, 9.32, 9.34_
  - [x] 4.2 Implement membership derivation
    - `src/inventory/memberships.ts`: a per-Data_Hall index from each group entity to its members, built from the per-member group lists
    - `packages/contract/src/memberships.ts`, exported from the contract's `src/index.ts`: a pure function that derives on demand the pairwise relationships of a membership Association_Kind from the members' `groupEntities`; it lives in `@rackwalk/contract` so that Rackwalk_Clients reuse it, because the backend sends memberships per member and each client derives the pairs
    - _Requirements: 9.21_
  - [x] 4.3 Implement the fallback-kind classifier
    - `src/adapters/fallback-classifier.ts`: a pure function that takes the resources a Cloud_Adapter read for the fallback kind (provider identifier and provider type), the provider identifiers that it already reports as Hosts, VMs, or items of other kinds, and the Cloud_Connection's excluded resource types, and returns the entities of the fallback kind
    - The Simulated_Adapter calls it in task 10.1; administration's Production_Adapters reuse it
    - _Requirements: 9.29, 9.31_
  - [x] 4.4 Write fast-check arbitraries for raw reports and Inventories
    - `test/support/arb/inventory.ts`: `arbRawInventory`, parameterized by a declaration set (the fixture or generated sets), with Regions, zones, Hosts, VMs, Hosting_Associations, Extension entities, Components, Links, memberships, and pair Association_Kind relationships on their holders, some with the other end in another Data_Hall of the same Cloud_Connection, provider identifiers unique within each Cloud_Connection, and an option to inject invalid items (dangling references, self-connections, cross-hall Links, wrong member kinds, missing or wrong-kind group entities, undeclared kinds, pair relationships with a missing other end, a wrong holder kind, or a wrong other-end kind, VMs that name more than one Host, and items that repeat a provider identifier already in the Cloud_Connection)
    - Include Cloud_Connections without Hosts, without VMs, and without either, and entities whose Region or Availability_Zone the raw report's lists leave out (design choice 15)
    - `arbInventory`: valid normalized Inventories of one or more Cloud_Connections, with pair relationships, some of them across Data_Halls, and some Cloud_Connections without Hosts or VMs, for the Layout and health properties
    - _Requirements: 2.7, 2.10, 9.11, 9.13, 9.14, 9.24, 9.32_
  - [x] 4.5 Write property test for Inventory structure
    - **Property 29: Inventory structure validity**
    - The generated raw reports carry `incompleteReads` entries with and without a kind and a Region, and the test checks that the recorded problems hold one `incomplete-data` problem for each
    - **Validates: Requirements 2.7, 2.10, 9.11, 9.13, 9.14, 9.15, 9.16, 9.24, 9.32**
  - [x] 4.6 Write property test for the fallback-kind partition
    - **Property 31: Fallback-kind partition**
    - **Validates: Requirements 9.29, 9.31**
  - [x] 4.7 Write property test for membership equivalence
    - **Property 32: Membership equivalence**
    - **Validates: Requirements 9.21**

- [x] 5. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order; the build comes first because typecheck and test use the build output of the workspace packages. Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement the Layout_Mapper
  - [x] 6.1 Implement the layout options and the allowed Rows
    - `src/layout/options.ts`: the in-effect slot count of each Rack_Kind and the in-effect Racks_Per_Row: the Layout_Definition's value, else the Backend_Configuration's value, else the declared default
    - `src/layout/allowed-rows.ts`: the allowed Rows of each entity: the Rows of its Availability_Zone or, for Extension Equipment of no single Availability_Zone, the Rows that hold no Availability_Zone (the default) or the Rows of the Availability_Zones, as the Equipment_Kind's placement field states (design choice 10)
    - _Requirements: 3.22, 3.26, 3.27, 3.28, 3.29_
  - [x] 6.2 Implement `mapLayout` without a Layout_Definition
    - `src/layout/map-layout.ts`: the design's pure `mapLayout`: one Data_Hall per Region per Cloud_Connection; each Row assigned to one Availability_Zone or to none; each Rack of one Rack_Kind holding only the Equipment_Kinds it lists; Equipment in as many consecutive Rack_Slots as its height, numbered within 1 to the in-effect slot count; at most the slot count per Rack and Racks_Per_Row per Row
    - Keep each Previous_Layout placement that lies in an allowed Row and within the in-effect slot count and Racks_Per_Row in its Rack_Slots; move out-of-zone Equipment to a Rack of the same Rack_Kind in an allowed Row; place Equipment beyond the in-effect ranges as if absent; keep empty Racks at their positions (design choice 5); drop the Racks of Rack_Kinds that are no longer declared and each Row that held only such Racks
    - `mapLayout` takes the Cloud_Connection's `hostsAbsent` input; while it is set, leave out every Host_Rack of the Cloud_Connection's Data_Halls (including Host_Racks that a Layout_Definition lists) and each Row that would hold only Host_Racks, and keep every other Rack at its position (design choice 5)
    - Place new and displaced Equipment in stable key order: first free fit in the existing Racks of an allowed Row, then new Racks after the last Rack of a Row, then new Rows after the last Row of the Data_Hall (design choice 6); among the new Racks of a Row, put the Rack_Kinds that stand first ahead of those that stand in the middle, and those ahead of the Rack_Kinds that stand last, each group in alphabetical order of Rack_Kind name, whichever Racks the Row holds
    - Ignore entities of undeclared kinds, so that the Layout holds no Rack, no Equipment, no Component, and no Link while no Extension is enabled (9.36)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.20, 3.23, 3.24, 3.25, 3.26, 3.27, 3.28, 3.30, 3.32, 3.33, 3.34, 3.35, 9.17, 9.19, 9.36_
  - [x] 6.3 Apply the Layout_Definition in `mapLayout`
    - `src/layout/layout-definition.ts`: check each entry against the Inventory and the in-effect values, and skip and record an entry whose entity is missing (recording the unmatched identifiers), whose Row is outside the entity's allowed Rows, whose Rack's Rack_Kind does not list the Equipment_Kind, whose Rack_Slots pass the last Rack_Slot, or whose Rack_Slots another entry also occupies; the entity of a skipped entry is placed as if the entry were absent
    - In `map-layout.ts`, place the valid entries first at their Row, Rack, and consecutive Rack_Slots, disregard the Previous_Layout for those entities and Rack_Slots, and use the Layout_Definition's option values
    - Return the skipped entries and unmatched identifiers with the Layout
    - _Requirements: 3.15, 3.16, 3.17, 3.21, 3.22, 3.31_
  - [x] 6.4 Write fast-check arbitraries for Layout inputs
    - `test/support/arb/layout.ts`: `arbLayoutOptions`, `arbPreviousLayout` (built from earlier mappings, with shrunk slot and Rack ranges and changed Availability_Zones), and `arbLayoutDefinition` (valid entries plus missing-entity, out-of-zone, wrong-kind, past-the-end, and overlapping entries)
    - _Requirements: 3.12, 3.15, 3.22, 3.23, 3.31_
  - [x] 6.5 Write property test for Data_Halls
    - **Property 8: One Data_Hall per Region**
    - **Validates: Requirements 3.1**
  - [x] 6.6 Write property test for placement validity
    - **Property 9: Layout placement validity**
    - **Validates: Requirements 3.3, 3.6, 3.7, 3.8, 3.10, 3.24, 3.25**
  - [x] 6.7 Write property test for zone containment
    - **Property 10: Zone containment**
    - **Validates: Requirements 3.2, 3.4, 3.5, 3.26, 3.27, 3.28**
  - [x] 6.8 Write property test for Layout determinism
    - **Property 11: Layout determinism**
    - Includes the `hostsAbsent` flag among the generated `mapLayout` inputs
    - **Validates: Requirements 3.11**
  - [x] 6.9 Write property test for Layout stability
    - **Property 12: Layout stability under non-structural change**
    - Generates changes to Hosting_Associations, memberships, Links, Power_States, and Health_Signals only, and checks that no Equipment item moves and every Rack and Row keeps its position
    - **Validates: Requirements 3.12, 3.13, 3.30**
  - [x] 6.10 Write property test for Availability_Zone changes
    - **Property 13: Availability_Zone change relocates Equipment**
    - **Validates: Requirements 3.14**
  - [x] 6.11 Write property test for Layout_Definition entries
    - **Property 14: Layout_Definition honored-or-skipped**
    - Compares the mapping of each invalid entry with the mapping where that entry is removed
    - **Validates: Requirements 3.15, 3.16, 3.17, 3.21, 3.31**
  - [x] 6.12 Write property test for option precedence
    - **Property 15: Slot-count and Racks_Per_Row precedence**
    - **Validates: Requirements 3.22, 3.29**
  - [x] 6.13 Write property test for Extension Rack ordering
    - **Property 16: Extension Rack ordering**
    - The generated Inventories include Rows without Host_Racks and VM_Racks, such as those of a Cloud_Connection without Hosts and VMs, and the declaration sets include Rack_Kinds of all three positions
    - **Validates: Requirements 3.32, 3.33, 3.34, 3.36**
  - [x] 6.14 Write unit tests for the Layout_Mapper
    - A Cloud_Connection without Hosts gets only VM_Racks among the Rack_Kinds of the Compute_Extension (3.9); Previous_Layout placements past a shrunk slot count or Racks_Per_Row are placed as new (3.23); a Rack that loses its last Equipment item keeps its position (design choice 5); a Cloud_Connection that had Hosts and then reports none loses its Host_Racks and each Row that held only Host_Racks while every other Rack keeps its position, and a later report with a Host brings Host_Racks back (3.35); a new Availability_Zone adds a Row after the last Row (design choice 6); a Rack_Kind with no stated position stands last (3.33)
    - _Requirements: 3.9, 3.23, 3.30, 3.33, 3.35_
  - [x] 6.15 Write property test for Host_Racks while no Host is reported
    - **Property 37: Host_Racks are left out while no Host is reported**
    - **Validates: Requirements 3.35**

- [x] 7. Implement the Health_Aggregator
  - [x] 7.1 Implement Health_Rule evaluation
    - `src/health/rules.ts`: for an item of a kind, assign Unknown when none of its input Health_Signals was received within the Staleness_Threshold (three times the Refresh_Interval, from the receipt stamps and a `now` passed in); otherwise evaluate the configured Health_Rules that list the kind, in Backend_Configuration order, then the default Health_Rules of the kind (each Extension's rules with bound settings), and assign the Health_State of the first match with its reason; pass each default rule's condition the item's input Health_Signals, its `fields`, its related signals, and its bound settings (design choice 14)
    - Assign Unknown and record the unmatched Health_Signal values when no rule matches
    - _Requirements: 4.2, 4.3, 4.9, 4.10, 4.11, 4.12, 4.13, 4.23, 9.27_
  - [x] 7.2 Assemble the input Health_Signals
    - `src/health/inputs.ts`: the input Health_Signals of each entity, Component, and Link: its own Health_Signals plus the own Health_Signals of the related Hall_Items that its kind declares (the connected Components of a Link; the Hall_Items related to a Component through the named Link_Kinds and Association_Kinds; an entity's Components of the named Component_Kinds and their related Hall_Items; a group entity's members), using the own Health_Signals of the entity of an Equipment item
    - Never include Health_States or derived inputs, and leave the Health_Signals of a Host's VMs and of their Components out of the inputs of the Host and of the Host's Components
    - _Requirements: 4.6, 4.17, 4.18, 4.19, 4.20_
  - [x] 7.3 Implement `computeHealth`
    - `src/health/compute-health.ts`: the design's pure `computeHealth`, which assigns one Health_State to every VM, Host, Extension entity, Component, Link, Equipment item, Rack, Row, and Data_Hall
    - Equipment item: the most severe, by Severity_Order, of its entity's Health_State and the Health_States of its counted Components, leaving out a Component under the no-data opt-out; Rack, Row, and Data_Hall: the most severe of their contents, leaving out Equipment under the no-data opt-out, and Healthy when nothing is included; Links count toward no Equipment, Rack, Row, or Data_Hall
    - Fold over `SEVERITY_ORDER` so the result does not depend on the processing order, and record a reason for every Degraded, Critical, or Unknown Health_State, naming the item that determined an aggregated Health_State
    - _Requirements: 4.1, 4.4, 4.5, 4.6, 4.7, 4.8, 4.11, 4.14, 4.15, 4.16, 4.21, 4.22, 9.18_
  - [x] 7.4 Write fast-check arbitraries for Health_Rules and signals
    - `test/support/arb/health.ts`: configured Health_Rules for generated kinds in random order, Health_Signal values that match, miss, or match several rules, and receipt times inside and outside the Staleness_Threshold
    - _Requirements: 4.9, 4.10, 4.12_
  - [x] 7.5 Write property test for health aggregation
    - **Property 18: Health aggregation (worst-wins, total, with reasons)**
    - **Validates: Requirements 4.1, 4.4, 4.5, 4.7, 4.11, 4.14, 4.16**
  - [x] 7.6 Write property test for order independence
    - **Property 19: Health order independence**
    - Shuffles the Components, Links, Equipment items, Racks, and Rows given to `computeHealth`
    - **Validates: Requirements 4.8**
  - [x] 7.7 Write property test for rule precedence
    - **Property 20: Health rule precedence**
    - **Validates: Requirements 4.2, 4.12, 4.23**
  - [x] 7.8 Write property test for Host health
    - **Property 21: Host health excludes VM health**
    - **Validates: Requirements 4.6**
  - [x] 7.9 Write property test for Unknown and the no-data opt-out
    - **Property 22: Unknown and the no-data opt-out**
    - **Validates: Requirements 4.9, 4.10, 4.21, 4.22**
  - [x] 7.10 Write property test for Link health
    - **Property 23: Links never affect Equipment or Rack health**
    - **Validates: Requirements 4.15**
  - [x] 7.11 Write property test for related-signal inputs
    - **Property 24: Related-signal inputs are own signals and acyclic**
    - **Validates: Requirements 4.17, 4.18, 4.19, 4.20**
  - [x] 7.12 Write property test for conservative extension
    - **Property 33: Conservative extension**
    - Oracles: `mapLayout` and `computeHealth` with the Compute_Extension as the only enabled Extension, `mapLayout` with no Extension enabled, which gives a Layout without Racks (9.36), and a projection that removes one Extension's Hall_Items, the Racks of its Rack_Kinds, and each Row that held only those Racks; the Layout with the Extension disabled is mapped with the Layout with the Extension enabled as its Previous_Layout
    - Disabling the Extension also removes the relationships of its pair Association_Kinds and every pair relationship with an end among its Hall_Items, so the projection deletes them from the `pairAssociations` of every remaining holder
    - **Validates: Requirements 9.17, 9.18, 9.19, 9.36**

- [x] 8. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order; the build comes first because typecheck and test use the build output of the workspace packages. Ensure all tests pass, ask the user if questions arise.

- [x] 9. Implement the State_Sync reducers
  - [x] 9.1 Define the `WorldState`
    - `src/sync/world-state.ts`: per Cloud_Connection, the Inventory, the Layout of each Data_Hall, the Health_States with their reasons, the provider timestamp or sequence number of the last applied value of each item, the Capability_Set, the Cloud_Connection_Status, the `hostsAbsent` flag, and the recorded problems
    - A reverse index from each key to the holders whose `pairAssociations` name it, kept current by every reducer step, so that a removal finds every holder that names the removed key, and the hall data and updates of a Data_Hall find the relationships whose holder lies in another Data_Hall of the same Cloud_Connection; the Hosting_Association of each VM is in the VM's `pairAssociations`, so the same index maps each Host to the VMs that it runs (design choice 14)
    - A pure `recompute` step, run after every reducer step, that calls `mapLayout` with the current Layout as the Previous_Layout and with the Cloud_Connection's `hostsAbsent` flag, and then recomputes the Health_States
    - _Requirements: 3.12, 3.35, 4.1, 5.1, 5.7, 8.7, 8.21_
  - [x] 9.2 Implement `applyRefresh` and cascading removal
    - `src/sync/cascade.ts`: remove an entity or a Component together with the entity's Components and the Links and memberships of every Hall_Item that the removal removes
    - In `cascade.ts`, remove with each Hall_Item that the removal removes the relationships it holds and, in the same step, delete its key from the `pairAssociations` of every holder that names it, found through the reverse index, and update the reverse index to match (Requirement 5, criterion 7); a removed Host thereby leaves each of its VMs without a Hosting_Association, through the same code as every other pair relationship
    - `src/sync/apply-refresh.ts`: replace the reported items with those of a full refresh, including the fields of Extension entities, Components, and Links, the Hosting_Associations, the memberships, and each holder's `pairAssociations`, and remove what the refresh no longer reports through the cascade
    - In `apply-refresh.ts`, set the per-Cloud_Connection `hostsAbsent` flag when a full refresh reports no entity of the kind Host, and clear it when a full refresh reports one; a full refresh that reports no VM needs no flag, because no rule removes VM_Racks (design choice 15)
    - _Requirements: 3.35, 5.1, 5.6, 5.7_
  - [x] 9.3 Implement `applyChangeEvent` and `applyReadResult`
    - `src/sync/apply-event.ts`: apply a Change_Event only when its provider timestamp or sequence number is newer than that of the item's last applied value, so that applying it again changes nothing; update Hosting_Associations and memberships; treat a removal and a not-found read result as a removal through the cascade
    - In `apply-event.ts`, a Change_Event of a holder replaces the holder's `pairAssociations` whole as part of its new value: a relationship that the Change_Event leaves out is removed, and a Change_Event that is not newer is discarded together with its relationships; update the reverse index to match (Requirement 5, criteria 4 to 6)
    - In `apply-event.ts`, clear the Cloud_Connection's `hostsAbsent` flag when an applied Change_Event reports a Host
    - Compare and store provider-reported values only; the pending values that vm-operations adds stay outside the reducers
    - _Requirements: 3.35, 5.3, 5.4, 5.5, 5.6, 5.7, 8.18_
  - [x] 9.4 Implement `diff` and the per-client projection
    - `src/sync/diff.ts`: compare two WorldStates and produce one `StateSyncUpdate` holding the Data_Hall list changes; every change to the Layout, the items, the relationships, the Health_States and reasons, and the Cloud_Connection_Status of each Data_Hall; and each change of an Equipment item to Critical with its Equipment_Kind, the entity name, the Data_Hall, the Rack, and the reason
    - In `diff.ts`, each `hall` part carries in `associations.added` and `associations.removed`, as `AssociationRel` pairs with the holder first, the pair relationships with an end in that Data_Hall that were added or removed, including those whose holder lies in another Data_Hall of the same Cloud_Connection, which the reverse index finds; a relationship goes out only while the state holds both of its ends (Requirement 8, criterion 21)
    - `src/sync/project.ts`: project an update for one client's open Data_Halls: every change of an open Data_Hall and of the Data_Hall list and, for every other Data_Hall, only changes of the Data_Hall's Health_State and changes of Equipment to Critical
    - _Requirements: 8.8, 8.9, 8.12, 8.13, 8.14, 8.21_
  - [x] 9.5 Write fast-check arbitraries for Change_Event sequences
    - `test/support/arb/change-events.ts`: `arbChangeEventSequence`, derived from a sequence of Inventory mutations, in order and shuffled, with duplicates, stale timestamps, removals of entities and Components, relationship changes, and not-found read results, returned together with the final Inventory for the full-refresh oracle
    - _Requirements: 5.3, 5.4, 5.5, 5.7, 8.18_
  - [x] 9.6 Write property test for Change_Event idempotence
    - **Property 25: Change_Event idempotence**
    - The generated sequences include changes of pair relationships, and the comparison covers every holder's `pairAssociations`
    - **Validates: Requirements 5.4**
  - [x] 9.7 Write property test for State_Sync convergence
    - **Property 26: State_Sync convergence**
    - The generated sequences include changes of pair relationships
    - Oracle: `applyRefresh` with the final Inventory of the generated sequence; compares provider-reported values and relationships, including the pair relationships, and ignores receipt stamps
    - **Validates: Requirements 5.5, 5.6, 8.16, 8.17, 8.18**
  - [x] 9.8 Write property test for stale Change_Events
    - **Property 27: Stale events are discarded (monotonicity)**
    - **Validates: Requirements 5.3**
  - [x] 9.9 Write property test for cascading removal
    - **Property 28: Cascading removal leaves no dangling dependents**
    - The generated sequences include changes of pair relationships and removals of their holders and of their other ends, including Hosts that VMs name in their Hosting_Association; after each step that removes Hall_Items, no holder's `pairAssociations` names the key of a removed Hall_Item, so no VM names a removed Host, and the reverse index names none of those keys, as a key or as a holder
    - **Validates: Requirements 5.7**
  - [x] 9.10 Write property test for update scoping
    - **Property 35: State_Sync scoping projection**
    - **Validates: Requirements 8.12, 8.13, 8.14**

- [x] 10. Implement the Simulated_Adapter
  - [x] 10.1 Implement the seeded world generator
    - `src/adapters/simulated/random.ts`: the contract's seeded random source over `pure-rand`, split by `jump` into independent sub-streams per Region, Availability_Zone, and generated kind; nothing in the simulation calls `Math.random` or `Date.now`
    - `src/adapters/simulated/generate.ts`: `generateWorld(settings, simulationDefinitions, seed)` creates the configured Regions and Availability_Zones and, while the Compute_Extension is enabled, the configured Hosts and VMs, as `RawHost` and `RawVm` entities, with every value of Requirement 2, criteria 2 to 6 and 9, assigns each VM to a Host of its Availability_Zone through the VM's Hosting_Association where the Availability_Zone has a Host, and reports `canSuspend` as true for every VM while Suspend is in the Capability_Set; every count may be 0, so a Region may hold no Host or no VM, and a VM in an Availability_Zone without Hosts has no Hosting_Association (design choice 15); it then generates each enabled Extension's items through its simulation definition, in the configured counts or the declared defaults, and passes the fallback-kind resources through the classifier of task 4.3 with the Cloud_Connection's excluded resource types
    - In `generate.ts`, after generating the items, call each enabled Extension's simulation generator for the relationships of the Extension's pair Association_Kinds, from the seeded sub-streams, and record each relationship in its holder's `pairAssociations`
    - Fold the `computeRelationships` that a simulation generator returns for a Host or VM, its `groupEntities` and its `pairAssociations`, into the `RawHost` or `RawVm` entity of the `SimWorld`, so that every later report of that Host or VM (full read, Change_Event, and read on request) carries them: the newest report of a holder replaces its relationships whole, so a report without them would remove them (design choice 14)
    - With the hide-Hosts setting enabled, generate no Hosts and report every VM without a Hosting_Association; the `compute` items passed to the simulation generators then hold no Hosts, so no Components of Hosts and no Links to them arise
    - Use the configured seed or, where none is configured, a seed chosen when the Cloud_Connection is loaded
    - _Requirements: 1.5, 1.6, 1.14, 1.26, 2.2, 2.3, 2.4, 2.5, 2.6, 2.9, 9.9, 9.12, 9.20, 9.29, 9.31, 9.34_
  - [x] 10.2 Implement the event schedule
    - `src/adapters/simulated/schedule.ts`: a pure `advance(world, toTime)` that makes migrations to another Host of the same Availability_Zone at the Migration_Rate, choosing only among VMs whose Availability_Zone has at least two Hosts and making no migration where no VM has, and faults at the Fault_Rate drawn from a pool weighted by the count of faultable items of each kind (design choice 12), 30% Critical and 70% Degraded (design choice 11), on items that have no fault at that moment; it ends each fault after the Fault_Duration by restoring the Health_Signal values from before the fault
    - Decide the answer to each read request from a per-request sub-stream: a simulated provider error at the Read_Failure_Percentage, a rate-limit response at the Rate_Limit_Rate, or an authentication error during the Authentication_Failure_Period, counted from the time the Cloud_Connection is loaded; authentication attempts during that period fail too
    - Return a Change_Event for every change to an entity, a Component, a Link, or a relationship
    - _Requirements: 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.13, 1.25_
  - [x] 10.3 Derive the Simulated_Adapter's Capability_Set
    - `src/adapters/simulated/capabilities.ts`: Change_Events and the features and Operations of each enabled Extension that has a simulation definition, the features of the Compute_Extension among them, without `hosts` while the hide-Hosts setting is enabled, minus the items that the Backend_Configuration removes for the Cloud_Connection, and no feature of a disabled Extension (9.35)
    - _Requirements: 1.12, 1.14, 9.35_
  - [x] 10.4 Implement the `SimulatedAdapter` class
    - `src/adapters/simulated/simulated-adapter.ts`: implement `CloudAdapter` over the generator and the schedule with an injected clock: `authenticate`; `retrieveInventory`, which reports Extension items only for the features in the Capability_Set and an empty `incompleteReads` list; `readOne`, which returns the current state with its relationships or not-found; `subscribeChangeEvents` while Change_Events are in the Capability_Set; and a simulated `cloudSignIn` descriptor
    - Answer rate-limited reads with a retry period and the reads of the Authentication_Failure_Period with an authentication error
    - _Requirements: 1.10, 1.11, 1.12, 1.13, 1.25, 8.16, 8.17, 9.9_
  - [x] 10.5 Write fast-check arbitraries for Simulated_Adapter settings
    - `test/support/arb/sim-settings.ts`: `arbSimSettings` within the glossary ranges, with counts of Regions, Availability_Zones, Hosts, and VMs that include 0 (design choice 15), seeds, hide-Hosts on and off, Capability_Set removals, the fixture Extension's counts within their declared ranges, and request sequences with request times
    - _Requirements: 1.5, 1.6, 1.12, 1.14, 1.26_
  - [x] 10.6 Write property test for simulation determinism
    - **Property 1: Simulated inventory determinism**
    - **Validates: Requirements 1.6**
  - [x] 10.7 Write property test for simulated counts and Capability_Set
    - **Property 2: Simulated counts and Capability_Set**
    - **Validates: Requirements 1.5, 1.12, 1.26, 9.34, 9.35**
  - [x] 10.8 Write property test for hidden Hosts
    - **Property 3: Hidden Hosts**
    - **Validates: Requirements 1.14**
  - [x] 10.9 Write property test for fault recovery
    - **Property 4: Fault recovery is a round trip**
    - **Validates: Requirements 1.8, 1.9**
  - [x] 10.10 Write property test for simulated migrations
    - **Property 5: Simulated migrations stay within the Availability_Zone**
    - **Validates: Requirements 1.7**
  - [x] 10.11 Write unit tests for the Simulated_Adapter
    - On fixed seeds: every VM and Host value of Requirement 2, criteria 2 to 6 and 9 is present, including `canSuspend` while Suspend is in the Capability_Set; settings with 0 VMs per Availability_Zone give Regions without VMs, and settings with 0 Hosts give VMs without a Hosting_Association; `readOne` returns not-found after a removal; reads and authentication attempts fail during the Authentication_Failure_Period; the Read_Failure_Percentage and the Rate_Limit_Rate give the configured shares of answers; one Change_Event is emitted per change
    - _Requirements: 1.10, 1.11, 1.13, 1.25, 2.2, 2.3, 2.4, 2.5, 2.6, 2.9, 8.16, 8.17_

- [x] 11. Checkpoint - Ensure all tests pass
  - The pure core is complete. Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order; the build comes first because typecheck and test use the build output of the workspace packages. Ensure all tests pass, ask the user if questions arise.

- [x] 12. Implement SQLite storage
  - [x] 12.1 Implement `Storage` and `SqliteStorage`
    - `src/storage/storage.ts`: the `Storage` interface (load every stored Layout, save the Layout of one Data_Hall, close)
    - `src/storage/sqlite-storage.ts`: the design's `stored_layout` table over `better-sqlite3`, created when the storage opens, with the schema version written on every row and checked on load
    - A Data_Hall without a stored row loads as an empty Previous_Layout
    - _Requirements: 3.18, 3.19, 3.20_
  - [x] 12.2 Write property test for Layout persistence
    - **Property 17: Layout persistence round trip**
    - Uses an in-memory SQLite database
    - **Validates: Requirements 3.18, 3.19, 3.20**
  - [x] 12.3 Write an integration test for SQLite durability
    - Map a Data_Hall, save its Layout to a SQLite file in a temporary directory, close and reopen the storage, and check that a mapping with the reloaded Previous_Layout keeps every placement
    - _Requirements: 3.18, 3.19_

- [x] 13. Implement Backend_Configuration loading, Secret_Reference resolution, and the Inventory_Service
  - [x] 13.1 Implement Backend_Configuration loading
    - `src/config/load-config.ts`: read the file that `--config` names (default `rackwalk.config.json` in the working directory), tolerate comments, parse the JSON, and validate it with the contract schema
    - `src/config/validate-config.ts`: a pure step that turns the schema result into startup faults: a plain-text credential, naming the Cloud_Connection and the credential's setting and never the value (1.18); a Cloud_Connection without a name, by its position (1.21); a missing or repeated identifier, naming each Cloud_Connection concerned (1.30); a core setting out of range, naming the setting and the range (1.22); then the Extension_Registry's checks of Extension settings, Rack_Kind slot counts, and simulation counts (1.28, 9.7, 9.26)
    - Convert the settings given in seconds to milliseconds
    - _Requirements: 1.18, 1.19, 1.21, 1.22, 1.28, 1.29, 1.30, 9.2, 9.7, 9.25, 9.26_
  - [x] 13.2 Implement Secret_Reference resolution
    - `src/config/secrets.ts`: a `SecretResolver` that reads `env` references from the environment and `store` references from the file they name; a failure returns an error that names the Secret_Reference and never a value; resolved values stay in memory and are never logged
    - _Requirements: 1.17, 1.23, 1.24_
  - [x] 13.3 Write property test for Backend_Configuration validation
    - **Property 6: Backend_Configuration validation error conditions**
    - Generates valid configurations and configurations with one injected fault each, runs the configuration checks and the registry checks with the fixture Extension, and checks every message for the offending name and range and for the absence of credential values
    - **Validates: Requirements 1.18, 1.21, 1.22, 1.28, 1.30**
  - [x] 13.4 Write unit tests for configuration loading and secrets
    - A file with comments loads; the messages for a plain-text credential, a missing name, and a repeated identifier read as specified and hold no credential value; `env` and `store` references resolve; a missing variable or file gives an error that names the reference and holds no value
    - _Requirements: 1.17, 1.18, 1.19, 1.21, 1.23, 1.30_
  - [x] 13.5 Implement the adapter factory and the read gate
    - `src/adapters/factory.ts`: create the Cloud_Adapter of each Cloud_Connection by adapter type; this spec registers only `simulated`, and an unregistered type aborts startup naming the Cloud_Connection and the type
    - `src/adapters/provider-support.ts`: for adapter types other than `simulated`, include an Extension feature in the Capability_Set only where the Extension's `ProviderSupport` for that adapter type covers every kind and Operation of the feature; administration's Production_Adapters register through this path
    - `src/adapters/read-gate.ts`: wrap the read requests of every adapter so that a rate-limit response pauses the reads of that Cloud_Connection for the retry period that the provider indicates, or 10 seconds without one; Operations are never held back
    - _Requirements: 6.2, 9.28_
  - [x] 13.6 Implement the Inventory_Service
    - `src/inventory/inventory-service.ts`: load every Cloud_Connection of the Backend_Configuration with its identifier, name, Simulated_Adapter settings, and Capability_Set through one registration path, which administration's saving reuses (1.1, 1.2, 1.3, 1.20, 1.29)
    - Resolve the credentials of each Cloud_Connection; on an unreadable Secret_Reference, mark that Cloud_Connection Unavailable with the error and continue with the others (1.23); on a failed authentication, or a read answered with an authentication error, mark it Unavailable and record the error (1.4)
    - `tick(connectionId)`: for an Unavailable Cloud_Connection, read its Secret_References again and try to authenticate, and on success clear the mark and retrieve the Inventory (1.15, 1.16, 1.24); for any other Cloud_Connection, retrieve and normalize the Inventory (2.1)
    - A failure of one Cloud_Connection never blocks another (2.8); expose the recorded problems of each Cloud_Connection for administration
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.15, 1.16, 1.20, 1.23, 1.24, 1.29, 2.1, 2.8_
  - [x] 13.7 Write unit tests for the Unavailable mark
    - With a fake clock and the Simulated_Adapter's Authentication_Failure_Period: the Cloud_Connection turns Unavailable with the recorded error (1.4), is tried once per Refresh_Interval (1.15) with its Secret_References read again before each attempt (1.24), and clears the mark and retrieves when the period ends (1.16); a missing environment variable marks only its Cloud_Connection Unavailable while the others load (1.23)
    - _Requirements: 1.4, 1.15, 1.16, 1.23, 1.24_
  - [x] 13.8 Write unit tests for the read gate and Provider_Support coverage
    - The read gate holds reads for the indicated retry period or 10 seconds and lets them resume afterwards (6.2); a feature enters the Capability_Set of a non-simulated adapter type only when the fixture's fake `ProviderSupport` covers all of it (9.28)
    - _Requirements: 6.2, 9.28_

- [x] 14. Implement the State_Sync shell and the WebSocket transport
  - [x] 14.1 Implement the State_Sync pipeline
    - `src/sync/state-sync.ts`: hold the WorldState of every Cloud_Connection; apply each full refresh as one step that yields one update (8.10); buffer the Change_Events of one Cloud_Connection for one second from the first buffered event and apply the window in order of receipt, each Change_Event with its own receipt time, as one step and one update that maps the Layout and computes the Health_States once (8.11, 7.2, 5.2); apply each on-request read result at once as its own step by the rules of a Change_Event (8.18)
    - A window that closes before the first full refresh of the Cloud_Connection has been applied is not applied but held, in order of receipt, up to 100,000 Change_Events; right after the first full refresh is applied, the held Change_Events are applied on top of it as one step, where each one that is not newer than the refresh is discarded (5.3); beyond the cap, the oldest held Change_Events are dropped and one `change-events-dropped` problem is recorded (decisions.md item 80)
    - Expose `requestCurrentState(itemKey)`, which calls the Cloud_Adapter's `readOne` and feeds the result in; vm-operations calls it later (8.16, 8.17)
    - After each step, save every Layout that changed through `Storage` (3.18), diff, and hand the update to an update sink; store no Layout before the first full refresh of the Cloud_Connection has been applied, so that no partial Data_Hall becomes the Previous_Layout (3.12, 3.19)
    - _Requirements: 3.12, 3.18, 3.19, 5.2, 5.3, 7.2, 8.8, 8.10, 8.11, 8.16, 8.17, 8.18_
  - [x] 14.2 Implement the refresh scheduler
    - `src/sync/scheduler.ts`: with an injected clock, one timer per Cloud_Connection at the Refresh_Interval that calls the Inventory_Service's `tick` and feeds the result to the pipeline (5.1); skip a refresh that falls due while the previous one still runs (5.8); retry a failed read with exponential backoff from 1 second, at most 5 attempts per Refresh_Interval (6.1); keep every other Cloud_Connection on its schedule (6.3)
    - Keep the Cloud_Connection_Status current (last successful full refresh, Refresh_Interval, whether read requests are failing, the Unavailable mark with its error), and recompute the Health_States on every tick, so that items turn Unknown past the Staleness_Threshold even when no data arrives
    - _Requirements: 1.15, 4.9, 5.1, 5.8, 6.1, 6.3, 8.7_
  - [x] 14.3 Implement the update hub
    - `src/sync/hub.ts`: keep the open Data_Halls of each connected client, project each update for each client (task 9.4), serialize each distinct projection once, and send it; every client receives every Data_Hall list change
    - _Requirements: 7.2, 8.9, 8.12, 8.13, 8.14_
  - [x] 14.4 Create the Fastify server and the State_Sync socket
    - `src/server/create-server.ts`: a Fastify 5 server with `@fastify/websocket` and permessage-deflate enabled
    - `src/server/state-sync-socket.ts`: the contract's WebSocket route, which validates each open-Data_Hall message with the contract's Zod schema, registers the client with the hub, updates its open Data_Halls, and removes it when the socket closes
    - Reply to each valid open-Data_Hall message with an `OpenDataHallsAck` (contract `src/wire.ts`) that lists the Data_Halls the client now has open, sent right after the hub's open set is updated, so that a client that waits for the acknowledgement before it requests the Layout and state misses no update of the Data_Halls it opened
    - _Requirements: 7.2, 8.12_
  - [x] 14.5 Write an integration test for scoped updates over the socket
    - Start the server on an ephemeral port with two seeded simulated Cloud_Connections, connect two `ws` clients with different open Data_Halls, cause changes, and check that each client receives exactly its projection
    - _Requirements: 8.9, 8.12, 8.13, 8.14_
  - [x] 14.6 Write integration tests for State_Sync timing
    - With a fake clock and a scripted adapter: one full refresh per Refresh_Interval (5.1); Change_Events applied within the 5 seconds of a Cloud_Connection within the compute scale (5.2) and grouped into one update per one-second window (8.11); one update per full refresh across several Data_Halls (8.10); an overlapping refresh skipped (5.8); retries after 1, 2, 4, and 8 seconds and no more than 5 attempts (6.1); a rate-limit response pausing reads (6.2)
    - _Requirements: 5.1, 5.2, 5.8, 6.1, 6.2, 8.10, 8.11_
  - [x] 14.7 Write an integration test for per-connection isolation
    - One Cloud_Connection fails authentication while another keeps refreshing and sending updates
    - _Requirements: 2.8, 6.3_

- [x] 15. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order; the build comes first because typecheck and test use the build output of the workspace packages. Ensure all tests pass, ask the user if questions arise.

- [x] 16. Implement the hall data endpoints and the Search_Service, and wire the entry point
  - [x] 16.1 Implement the HallDataService
    - `src/hall-data/hall-data-service.ts`: the Data_Hall list, with the identifier, Region name, Cloud_Connection identifier and name, and Health_State of each Data_Hall, plus the registry's `publicParts()` (8.1, 8.23)
    - The Layout and state of one Data_Hall: its Rows, Racks, and placements; its entities of every kind (Hosts, VMs, and Extension entities), Components, and Links with their values and declared fields; the Hosting_Associations among the pair relationships of `associations` (8.3); each member's `groupEntities` (memberships travel per member, not as pairs, Requirement 9, criterion 21) and the `associations` list of pair relationships with an end in the Data_Hall, including those whose other end lies in another Data_Hall of the same Cloud_Connection (Requirement 8, criterion 21), naming an Equipment item by its entity's key; every Health_State with its reason; and the Capability_Set and Cloud_Connection_Status of its Cloud_Connection (8.2 to 8.7, 8.19 to 8.22, 9.21)
    - Memoize the serialized response and a gzip copy per Data_Hall, built once after each change of the Data_Hall, so that later requests cost a copy (7.1); no credential or other secret enters any response
    - _Requirements: 7.1, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.19, 8.20, 8.21, 8.22, 8.23, 9.21_
  - [x] 16.2 Implement the Search_Service
    - `src/search/search-service.ts`: index one record per entity and per Component of every Data_Hall from the displayed state, with the kind, name, identifier, and Data_Hall, the Row, Rack, and Rack_Slots of an entity's Equipment, the entity key of a Component, and the values of the search fields that the declaration names; update the index after every State_Sync step
    - Answer a query with the records whose name, identifier, or search-field value contains the term, compared case-insensitively; hall-view adds its result order and paging
    - _Requirements: 8.15, 8.24, 9.22_
  - [x] 16.3 Add the HTTP routes
    - `src/server/hall-routes.ts`: the contract's routes for the Data_Hall list, the Layout and state of one Data_Hall (404 for an unknown identifier), and search, with the gzip copy served when the request accepts gzip; validate route parameters and query strings with Zod
    - Register the routes in `src/server/create-server.ts`
    - _Requirements: 7.1, 8.1, 8.2, 8.15, 8.24_
  - [x] 16.4 Wire the backend entry point
    - `src/backend.ts`: `createBackend(config, modules, clock)`, which builds the Extension_Registry, opens the storage and loads the stored Layouts as Previous_Layouts, loads the Cloud_Connections, starts the first retrieval of every Cloud_Connection at once, and starts the State_Sync pipeline, the scheduler, the hub, the Search_Service, and the server; it returns `start` and `stop` so that tests and the benchmark can run it in-process
    - `src/main.ts`: load the Backend_Configuration and call `createBackend` with the modules of `modules.ts` and the system clock; on a startup fault, write one secret-free message and exit with a non-zero code before accepting connections; on SIGINT or SIGTERM, stop the timers, close the sockets and the server, and close the storage
    - _Requirements: 1.1, 1.19, 2.1, 3.19, 9.1_
  - [x] 16.5 Write property test for hall-data consistency
    - **Property 34: Hall-data reference consistency**
    - Check that each `associations` entry has both ends in the state and at least one end in the Data_Hall
    - **Validates: Requirements 8.2, 8.3, 8.4, 8.5, 8.6, 8.19, 8.20, 8.21, 8.22**
  - [x] 16.6 Write property test for the search index
    - **Property 36: Search index completeness and currency**
    - **Validates: Requirements 8.15, 8.24**
  - [x] 16.7 Write unit tests for the hall data endpoints
    - With the fixture Extension: the Data_Hall list fields and the public declaration parts (8.1, 8.23); the Cloud_Connection_Status of a healthy, a failing, and an Unavailable Cloud_Connection (8.7); 404 for an unknown Data_Hall; the gzip copy for a request that accepts gzip; no resolved secret value in any response
    - _Requirements: 7.1, 8.1, 8.7, 8.23_
  - [x] 16.8 Write an end-to-end integration test with the Simulated_Adapter
    - Run a seeded Simulated_Adapter with the fixture Extension through `createBackend` twice, and check that both runs serve identical Layout-and-state responses that pass the checks of Property 34
    - _Requirements: 1.6, 2.1, 3.11, 8.2_

- [x] 17. Add the example Backend_Configuration and the benchmark
  - [x] 17.1 Add the example configuration and its start command
    - `packages/backend/config/example.simulated.json`: two simulated Cloud_Connections with fixed seeds and small counts, one with Hosts and one with the hide-Hosts setting enabled, moderate Migration_Rate, Fault_Rate, and Fault_Duration values, and the Compute_Extension enabled, which is the only Extension module compiled in so far; comments explain each setting
    - Bind the server to `127.0.0.1`, because sign-in arrives only with access-and-audit; put the SQLite file in `packages/backend/var/` and add that directory to `.gitignore`
    - Scripts: backend `start` = `node dist/main.js`; root `start:example`, which runs `npm run build` once and then starts the built backend with `--config` set to the example file, without watch mode
    - _Requirements: 1.1, 1.5, 1.14, 1.19_
  - [x] 17.2 Write a smoke test for the example configuration
    - Load `config/example.simulated.json`, start the backend in-process through `createBackend` on an ephemeral port with a temporary SQLite file, request the Data_Hall list and the Layout and state of each Data_Hall, open the State_Sync socket and report one open Data_Hall, then stop the backend; the test runs inside `npm test`
    - _Requirements: 1.1, 2.1, 8.1, 8.2, 8.12_
  - [x] 17.3 Write the Requirement 7 benchmark as a run-once script
    - `packages/backend/bench/hall-data.perf.ts` with its own `packages/backend/vitest.bench.config.ts`; backend script `bench` = `vitest run --config vitest.bench.config.ts` and root script `bench` = `npm run bench --workspace=@rackwalk/backend`; the root Vitest projects do not include `bench/`, so `npm test` never runs it
    - Build one scale-target Data_Hall with the Simulated_Adapter and the fixture Extension: 2,000 Hosts, 20,000 VMs, 20,500 Extension Equipment items, 4,000 Extension entities without Equipment, 130,000 Components, 25,000 Links, and 500,000 memberships
    - Measure the build, serialization, and gzip compression of its Layout-and-state response against the bound of 7.1 (8 seconds since `decisions.md` item 79), and the delivery of a State_Sync update with 1,000 changed Hall_Items to 50 `ws` clients that have the Data_Hall open against the bound of 7.2 (20 seconds since item 79), and the time from the receipt of the first full read at startup until the hub publishes its update against the bound of 7.3 (30 seconds since item 79), measured only until the update is ready to send, because no client is connected yet then; print the measured times and fail when a bound is exceeded
    - The benchmark does not measure the compute scale of 7.4 to 7.6
    - _Requirements: 7.1, 7.2, 7.3_

- [x] 18. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order; the build comes first because typecheck and test use the build output of the workspace packages. Ensure all tests pass, ask the user if questions arise.

- [x] 19. Derive the Racks_Per_Row in effect for a Data_Hall (design choice 18; `decisions.md` item 83)
  - [x] 19.1 Extract `layoutDefinitionFor` and add `racksPerRowOf`
    - `src/layout/map-layout.ts`: move the choice of the Layout_Definition in effect for a Data_Hall out of `mapLayout` into an exported pure `layoutDefinitionFor(definitions, connectionId, dataHallId)`, which returns the first Layout_Definition of the same Cloud_Connection whose Cloud_Connection identifier and Region name give the Data_Hall's identifier, or null; `mapLayout` calls it for each Data_Hall, so its result is unchanged and every existing Layout_Mapper test passes as it is
    - `src/layout/options.ts`: an exported pure `racksPerRowOf(settings, connectionId, dataHallId)` that returns `withLayoutDefinitionOptions(settings.layoutOptions, layoutDefinitionFor(settings.layoutDefinitions, connectionId, dataHallId), settings.declarations).racksPerRow`: the Layout_Definition's value where `isAllowedRacksPerRow` accepts it, else the Backend_Configuration's value, else the default 20 that `resolveLayoutOptions` gives; import `WorldSettings` as a type only, so `options.ts` gains no runtime dependency on `src/sync/`
    - Both the mapping and the served value go through `layoutDefinitionFor`, so they cannot disagree
    - _Requirements: 3.8, 3.22, 8.2_
  - [x] 19.2 Write unit tests for `racksPerRowOf`
    - `src/layout/options.racks-per-row.test.ts`: 20 with no Backend_Configuration value and no Layout_Definition; the Backend_Configuration's value without a Layout_Definition; the Layout_Definition's value over both; a Layout_Definition value of 0 or 51 counts as not set; a Layout_Definition of another Cloud_Connection and one that names another Data_Hall are ignored; of two Layout_Definitions that name the Data_Hall, the first wins; `layoutDefinitionFor` returns the definition that `mapLayout` uses, checked by the Racks_Per_Row of the mapped Rows
    - _Requirements: 3.22, 8.2_

- [x] 20. Serve the Racks_Per_Row in effect with the hall data and keep it current (design choice 18; Properties 38 and 39)
  - [x] 20.1 Extend the wire contract and fill the value in the hall data
    - `packages/contract/src/wire.ts`: add `racksPerRow: number` as the first property of `LayoutAndState`, documented as the Racks_Per_Row in effect for the Data_Hall, 1 to 50 (Req 8.2); add the `HallChange` kind `{ change: "racks-per-row"; racksPerRow: number }` as the last member of the union, and extend the doc comment of the fixed order so that it ends "then the Capability_Set, then the Racks_Per_Row", so every existing change kind keeps its place (Req 8.8)
    - `src/sync/diff.ts`: add `readonly racksPerRow: number` to `HallContents`, filled once per Data_Hall when `indexOf` builds the contents, from `racksPerRowOf(state.settings, state.connectionId, hall.id)` of task 19.1
    - `src/hall-data/hall-data-service.ts`: `layoutAndStateOf` builds the response with `racksPerRow: contents.racksPerRow` as its first property, so the serialized JSON begins with `{"racksPerRow":`; the HallDataService's kept response and gzip copy hold it with no change to the memo
    - The contract's `DataHall`, the Layout, the stored Previous_Layout, the `stored_layout` table, and `STORED_LAYOUT_SCHEMA_VERSION` keep their shape, and nothing is migrated
    - Add `racksPerRow` to every backend test fixture that builds a `LayoutAndState` literal, so that `npm run typecheck` passes for the backend package
    - The client's `RANK` table is an exhaustive `Record` of the change kinds, so client typecheck fails after this task until task 20.2 is done
    - _Requirements: 8.2_
  - [x] 20.2 Keep the client compiling with the new change kind
    - `packages/client/src/state/apply-hall-part.ts`: give `"racks-per-row"` the rank 16 in `RANK` and set `RANK_COUNT` to 17; add a `case "racks-per-row"` to `applyChange` that stores `change.racksPerRow` in the displayed state and sets `ctx.changes.hall = true`
    - `packages/client/src/state/displayed-state.ts`: add `racksPerRow: number` to `DisplayedState`, set from `response.racksPerRow` in `fromLayoutAndState`
    - Add the value to every client test fixture and helper that builds a `LayoutAndState` or `DisplayedState` literal, and add `"racks-per-row"` after `"capability-set"` in the change-kind order of `test/support/state-diff.ts`, whose oracle emits the change where the Racks_Per_Row of the two states differs, so that `npm run typecheck` and the existing client tests pass
    - This is the minimal follow-up for the contract change; the client draws nothing new from the value here. hall-view's zone-block tasks use it to fix the width of each side of the cross aisle (hall-view Requirement 11, criteria 20 to 22)
    - _Requirements: 8.2, 8.8_
  - [x] 20.3 Emit the `racks-per-row` change in `diff` and through the State_Sync
    - `src/sync/diff.ts`: in the `hall` part of each Data_Hall, push `{ change: "racks-per-row", racksPerRow: is.racksPerRow }` after the `capability-set` change exactly when the Data_Hall is new in `next` (`was === undefined`) or `was.racksPerRow !== is.racksPerRow`, so a step that leaves the value unchanged adds no change (Req 8.8)
    - `src/sync/state-sync.ts`: no new step is needed; the `definitions` step, which swaps the WorldSettings' `layoutDefinitions` and calls `recompute`, gives a `next` whose contents carry the new value, so the change travels in that step's one update; check that the HallDataService's kept response of a Data_Hall is dropped when its `hall` part carries the change, as it is for every other change
    - `src/sync/project.ts`: no change is expected; check that a client without the Data_Hall open keeps nothing of the part but its `data-hall-health` change, so it never receives `racks-per-row` (Req 8.12, 8.13)
    - Update the existing tests that expect the exact change list of a new Data_Hall's `hall` part (such as `src/sync/diff.test.ts`, `src/sync/state-sync.test.ts`, and the client-like replay of `src/hall-data/hall-data-service.test.ts`, which gains a `racks-per-row` case), so that they pass with the new change last
    - _Requirements: 8.8, 8.12, 8.13_
  - [x] 20.4 Extend the Layout_Definition generator
    - `test/support/arb/layout.ts`: `arbLayoutDefinition` also generates Racks_Per_Row values outside 1 to 50 (0, negative, 51, and larger), Layout_Definitions of another Cloud_Connection, and two Layout_Definitions that name one Data_Hall with different values; the existing Layout_Mapper properties keep their inputs, because a value outside the range counts as not set and the first definition of a Data_Hall is the one in effect
    - Extend `test/arb-layout.test.ts` so that it checks that each of these shapes is generated
    - _Requirements: 3.22, 8.2_
  - [x] 20.5 Write property test for the served Racks_Per_Row
    - **Property 38: The served Racks_Per_Row is the one in effect for the mapping**
    - `src/hall-data/hall-data-service.racks-per-row.property.test.ts`, tagged `Feature: hall-model, Property 38: The served Racks_Per_Row is the one in effect for the mapping`; generates Backend_Configuration values of Racks_Per_Row, set or absent, sets of Layout_Definitions from task 20.4, Inventories, and Previous_Layouts, builds the WorldState, and checks for every Data_Hall that `layoutAndStateOf(...).racksPerRow` equals the oracle (the first Layout_Definition of the same Cloud_Connection that names the Data_Hall where its value is a whole number from 1 to 50, else the configured value, else 20), computed in the test without `racksPerRowOf`, and that every Row of the Data_Hall's Layout holds at most that many Racks, each at a position from 1 to that number
    - **Validates: Requirements 8.2, 3.8, 3.22**
  - [x] 20.6 Write property test for the `racks-per-row` change
    - **Property 39: A change of the Racks_Per_Row in effect reaches the hall part**
    - `src/sync/diff.racks-per-row.property.test.ts`, tagged `Feature: hall-model, Property 39: A change of the Racks_Per_Row in effect reaches the hall part`; generates pairs of WorldStates of one Cloud_Connection related by a reducer step, the `definitions` step that replaces the Layout_Definitions among them, and checks that the `hall` part of each Data_Hall in `diff(prev, next)` holds a `racks-per-row` change exactly when the Data_Hall is new in `next` or its Racks_Per_Row in effect differs between the two states, that the change is the part's last change, and that the value it carries equals `layoutAndStateOf(next, id).racksPerRow`
    - **Validates: Requirements 8.8**
  - [x] 20.7 Extend the change generator of Property 35
    - **Property 35: State_Sync scoping projection**
    - `src/sync/project.property.test.ts` (task 9.10): `next` can also carry WorldSettings whose `layoutDefinitions` set another allowed Racks_Per_Row, an out-of-range one, or none for some Data_Halls, recomputed through `recompute`, so that the generated updates hold `racks-per-row` changes for open and for closed Data_Halls; the oracle is unchanged, and the test also checks that a client receives a `racks-per-row` change only in the `hall` part of a Data_Hall that it has open, and that some runs produce such a change
    - **Validates: Requirements 8.12, 8.13, 8.14**
  - [x] 20.8 Write example tests for the served value
    - `src/hall-data/hall-data-service.racks-per-row.test.ts`: the serialized Layout and state, plain and gunzipped, begins with `{"racksPerRow":`; it is 20 without a Backend_Configuration value, the configured value without a Layout_Definition, and the Layout_Definition's value over both; after a `definitions` step that applies a Layout_Definition with another value, the HallDataService serves the new value and the update's `hall` part carries one `racks-per-row` change with it
    - `src/storage/sqlite-storage.racks-per-row.test.ts`: a `stored_layout` row written in the form before this change, with the current schema version and no Racks_Per_Row, loads unchanged as the Previous_Layout, and the Layout and state served after it carries the Racks_Per_Row in effect
    - _Requirements: 8.2, 8.8_

- [x] 21. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order, with no watch mode; the build comes first because typecheck and test use the build output of the workspace packages, and typecheck covers the client package, which task 20.2 keeps compiling. Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP: every property, unit, and integration test, the test support those tests use (the fixture Extension in task 3.5 and the arbitraries in tasks 3.6, 4.4, 6.4, 7.4, 9.5, and 10.5), and the benchmark in task 17.3. An optional test needs the optional test-support tasks it builds on.
- Each property test implements one design property, runs at least 100 fast-check iterations, lives in its own file under `packages/backend/test/properties/`, and is tagged `Feature: hall-model, Property {number}: {property text}`.
- Test-only code (the fixture Extension and the arbitraries under `packages/backend/test/support/`, and the benchmark under `packages/backend/bench/`) never reaches the build output and is never listed in `src/extensions/modules.ts`.
- Every command runs once: `npm test` is `vitest run`, and `npm run bench` is `vitest run` with the benchmark configuration. Both use the build output of the workspace packages, so `npm run build` runs first. `npm run start:example` starts a long-running server; run it in your own terminal, not from an automated step.
- Requirement 1, criterion 27 is declared here (task 2.2 and the fixture Extension) and carried out by vm-operations, as the design states. Requirement 1, criterion 3 takes effect when administration adds saving, through the registration path of task 13.6.
- Each task references the requirement criteria it implements, and checkpoints run the commands of `rackwalk-tech.md` once each.
- Tasks 19 to 21 (added 2026-12-02) carry design choice 18 and Properties 38 and 39: the Racks_Per_Row in effect travels in the hall data (Requirement 8, criteria 2 and 8; `decisions.md` item 83). The value is derived from the WorldSettings and never stored. Task 20.2 is the client follow-up that the contract change needs for `npm run typecheck`; hall-view's zone-block tasks use the value that it stores in the client's hall state.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["2.1"] },
    { "id": 4, "tasks": ["2.2"] },
    { "id": 5, "tasks": ["2.3"] },
    { "id": 6, "tasks": ["2.4"] },
    { "id": 7, "tasks": ["2.5"] },
    { "id": 8, "tasks": ["3.1", "3.3", "3.5"] },
    { "id": 9, "tasks": ["3.2", "3.4", "3.6"] },
    { "id": 10, "tasks": ["3.7", "3.8"] },
    { "id": 11, "tasks": ["3.9", "4.1", "4.2", "4.3"] },
    { "id": 12, "tasks": ["4.4", "4.6"] },
    { "id": 13, "tasks": ["4.5", "4.7"] },
    { "id": 14, "tasks": ["5"] },
    { "id": 15, "tasks": ["6.1", "6.4"] },
    { "id": 16, "tasks": ["6.2"] },
    { "id": 17, "tasks": ["6.3"] },
    { "id": 18, "tasks": ["6.5", "6.6", "6.7", "6.8", "6.9", "6.10", "6.11", "6.12", "6.13", "6.14", "6.15"] },
    { "id": 19, "tasks": ["7.1", "7.2", "7.4"] },
    { "id": 20, "tasks": ["7.3"] },
    { "id": 21, "tasks": ["7.5", "7.6", "7.7", "7.8", "7.9", "7.10", "7.11", "7.12"] },
    { "id": 22, "tasks": ["8"] },
    { "id": 23, "tasks": ["9.1", "9.5"] },
    { "id": 24, "tasks": ["9.2", "9.4"] },
    { "id": 25, "tasks": ["9.3", "9.10"] },
    { "id": 26, "tasks": ["9.6", "9.7", "9.8", "9.9"] },
    { "id": 27, "tasks": ["10.1", "10.3", "10.5"] },
    { "id": 28, "tasks": ["10.2"] },
    { "id": 29, "tasks": ["10.4"] },
    { "id": 30, "tasks": ["10.6", "10.7", "10.8", "10.9", "10.10", "10.11"] },
    { "id": 31, "tasks": ["11"] },
    { "id": 32, "tasks": ["12.1", "13.1", "13.2"] },
    { "id": 33, "tasks": ["12.2", "12.3", "13.3", "13.4", "13.5"] },
    { "id": 34, "tasks": ["13.6", "13.8"] },
    { "id": 35, "tasks": ["13.7", "14.1"] },
    { "id": 36, "tasks": ["14.2", "14.3"] },
    { "id": 37, "tasks": ["14.4"] },
    { "id": 38, "tasks": ["14.5", "14.6", "14.7"] },
    { "id": 39, "tasks": ["15"] },
    { "id": 40, "tasks": ["16.1", "16.2"] },
    { "id": 41, "tasks": ["16.3", "16.5", "16.6"] },
    { "id": 42, "tasks": ["16.4"] },
    { "id": 43, "tasks": ["16.7", "16.8", "17.1"] },
    { "id": 44, "tasks": ["17.2", "17.3"] },
    { "id": 45, "tasks": ["18"] },
    { "id": 46, "tasks": ["19.1"] },
    { "id": 47, "tasks": ["19.2", "20.1"] },
    { "id": 48, "tasks": ["20.2", "20.3", "20.4"] },
    { "id": 49, "tasks": ["20.5", "20.6", "20.7", "20.8"] },
    { "id": 50, "tasks": ["21"] }
  ]
}
```
